import { createHmac, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { sendOrderNotificationEmail } from "@/lib/order-email";
import {
  stripeCheckoutOrderId,
  stripeCheckoutPaymentTransition,
  type StripePaymentOrder,
  type StripePaymentSession
} from "@/lib/stripe-payment-validation";
import { isMissingDatabaseColumn } from "@/lib/supabase/errors";
import { getSupabaseAdminClient } from "@/lib/supabase/server";
import type { AdminOrder } from "@/lib/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type StripeEvent = {
  id: string;
  type: string;
  data: {
    object: StripePaymentSession;
  };
};

function jsonError(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

const GENERIC_PAYMENT_COLUMNS = ["payment_checkout_id", "payment_transaction_id"] as const;

function parseStripeSignature(header: string | null) {
  const parts = (header ?? "").split(",").map((part) => part.trim());
  const timestamp = parts.find((part) => part.startsWith("t="))?.slice(2) ?? "";
  const signature = parts.find((part) => part.startsWith("v1="))?.slice(3) ?? "";

  return { timestamp, signature };
}

function verifySignature(rawBody: string, signatureHeader: string | null) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;

  if (!secret) {
    throw new Error("STRIPE_WEBHOOK_SECRET no esta configurado.");
  }

  const { timestamp, signature } = parseStripeSignature(signatureHeader);

  if (!timestamp || !signature) {
    throw new Error("Firma Stripe incompleta.");
  }

  const signedPayload = `${timestamp}.${rawBody}`;
  const expected = createHmac("sha256", secret).update(signedPayload).digest("hex");
  const received = Buffer.from(signature, "hex");
  const expectedBuffer = Buffer.from(expected, "hex");

  if (received.length !== expectedBuffer.length || !timingSafeEqual(received, expectedBuffer)) {
    throw new Error("Firma Stripe no valida.");
  }
}

async function loadOrder(orderId: string) {
  const supabase = getSupabaseAdminClient();

  if (!supabase) {
    return null;
  }

  const { data, error } = await supabase
    .from("orders")
    .select("*,order_items(*),companies(name,delivery_address),company_branches(name)")
    .eq("id", orderId)
    .single();

  if (error || !data) {
    console.warn("[stripe-webhook] No se pudo cargar el pedido para email.", error?.message);
    return null;
  }

  return data as AdminOrder;
}

async function reconcileCheckout(session: StripePaymentSession, outcome: "completed" | "failed") {
  const supabase = getSupabaseAdminClient();

  if (!supabase) {
    throw new Error("Supabase no esta configurado.");
  }

  if (outcome === "completed" && session.payment_status !== "paid") {
    return;
  }

  const orderId = stripeCheckoutOrderId(session);
  const legacyColumns = "id,total,status,payment_method,payment_status,payment_provider,stripe_checkout_session_id";
  let { data: existingOrder, error: existingError } = await supabase
    .from("orders")
    .select(`${legacyColumns},payment_checkout_id`)
    .eq("id", orderId)
    .single<StripePaymentOrder>();

  if (isMissingDatabaseColumn(existingError, ["payment_checkout_id"])) {
    ({ data: existingOrder, error: existingError } = await supabase
      .from("orders")
      .select(legacyColumns)
      .eq("id", orderId)
      .single<StripePaymentOrder>());
  }

  if (existingError) {
    throw new Error(existingError.message);
  }

  if (!existingOrder) {
    throw new Error("El pedido de Stripe no existe.");
  }

  const paymentStatus = stripeCheckoutPaymentTransition(session, existingOrder, outcome);

  if (!paymentStatus) {
    return;
  }

  const order = existingOrder;
  const updateMatchingOrder = (values: Record<string, unknown>) => {
    let update = supabase
      .from("orders")
      .update(values)
      .eq("id", order.id)
      .eq("total", order.total)
      .eq("payment_method", order.payment_method)
      .neq("payment_status", "paid");

    update = order.payment_provider
      ? update.eq("payment_provider", order.payment_provider)
      : update.is("payment_provider", null);

    if ("payment_checkout_id" in order) {
      update = order.payment_checkout_id
        ? update.eq("payment_checkout_id", order.payment_checkout_id)
        : update.is("payment_checkout_id", null);
    }

    update = order.stripe_checkout_session_id
      ? update.eq("stripe_checkout_session_id", order.stripe_checkout_session_id)
      : update.is("stripe_checkout_session_id", null);

    return update.select("id").maybeSingle();
  };

  const timestamp = new Date().toISOString();
  const legacyValues = paymentStatus === "paid"
    ? {
        status: "nuevo",
        status_updated_at: timestamp,
        payment_status: "paid",
        payment_provider: "stripe",
        stripe_checkout_session_id: session.id,
        stripe_payment_intent_id: session.payment_intent ?? null,
        paid_at: timestamp
      }
    : {
        status: "cancelado",
        status_updated_at: timestamp,
        payment_status: "failed"
      };
  let { data: updatedOrder, error } = await updateMatchingOrder(paymentStatus === "paid"
    ? {
        ...legacyValues,
        payment_checkout_id: session.id,
        payment_transaction_id: session.payment_intent ?? null
      }
    : legacyValues);

  if (error && isMissingDatabaseColumn(error, GENERIC_PAYMENT_COLUMNS)) {
    ({ data: updatedOrder, error } = await updateMatchingOrder(legacyValues));
  }

  if (error) {
    throw new Error(error.message);
  }

  // Only the callback that changed pending/failed to paid sends a notification.
  // Concurrent or repeated callbacks cannot send another confirmation.
  if (updatedOrder && paymentStatus === "paid") {
    const fullOrder = await loadOrder(orderId);

    if (fullOrder) {
      await sendOrderNotificationEmail(fullOrder);
    }
  }
}

export async function POST(request: NextRequest) {
  const rawBody = await request.text();

  try {
    verifySignature(rawBody, request.headers.get("stripe-signature"));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Firma Stripe no valida.";

    return jsonError(message, 400);
  }

  let event: StripeEvent;

  try {
    event = JSON.parse(rawBody) as StripeEvent;
  } catch {
    return jsonError("Evento Stripe no valido.");
  }

  try {
    if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
      await reconcileCheckout(event.data.object, "completed");
    }

    if (event.type === "checkout.session.expired" || event.type === "checkout.session.async_payment_failed") {
      await reconcileCheckout(event.data.object, "failed");
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "No se pudo procesar el webhook.";

    console.warn("[stripe-webhook]", message);
    return jsonError(message, 500);
  }

  return NextResponse.json({ received: true });
}
