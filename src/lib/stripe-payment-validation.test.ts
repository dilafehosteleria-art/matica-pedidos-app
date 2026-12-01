import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import ts from "typescript";
import { isMissingDatabaseColumn } from "./supabase/errors.ts";
import {
  assertStripeCheckoutMatches,
  stripeCheckoutOrderId,
  stripeCheckoutPaymentTransition,
  type StripePaymentOrder,
  type StripePaymentSession
} from "./stripe-payment-validation.ts";

const ORDER: StripePaymentOrder = {
  id: "order-1",
  total: "6.50",
  status: "pendiente_pago",
  payment_method: "stripe_card",
  payment_status: "pending",
  payment_provider: "stripe",
  payment_checkout_id: "cs_payment_1",
  stripe_checkout_session_id: "cs_payment_1"
};

const SESSION: StripePaymentSession = {
  id: "cs_payment_1",
  client_reference_id: "order-1",
  metadata: { order_id: "order-1", payment_method: "stripe_card" },
  payment_status: "paid",
  payment_intent: "pi_payment_1",
  amount_total: 650,
  currency: "eur"
};

test("confirma el importe que paga el empleado y admite referencias Stripe historicas", () => {
  assert.equal(stripeCheckoutPaymentTransition(SESSION, ORDER, "completed"), "paid");
  assert.doesNotThrow(() => assertStripeCheckoutMatches(SESSION, {
    ...ORDER,
    payment_checkout_id: undefined,
    payment_provider: null
  }));
  assert.doesNotThrow(() => assertStripeCheckoutMatches(SESSION, {
    ...ORDER,
    stripe_checkout_session_id: null
  }));
});

test("rechaza un webhook Stripe dirigido a un pedido SumUp o sin prueba de proveedor", () => {
  for (const outcome of ["completed", "failed"] as const) {
    assert.throws(() => stripeCheckoutPaymentTransition(SESSION, {
      ...ORDER,
      payment_provider: "sumup",
      payment_method: "sumup_card"
    }, outcome), /pasarela Stripe/);
  }

  assert.throws(() => assertStripeCheckoutMatches(SESSION, {
    ...ORDER,
    payment_provider: null,
    stripe_checkout_session_id: null
  }), /pasarela Stripe/);
  assert.throws(() => assertStripeCheckoutMatches(SESSION, {
    ...ORDER,
    payment_method: "pay_on_delivery"
  }), /pasarela Stripe/);
});

test("rechaza referencias discordantes aunque una referencia guardada coincida", () => {
  assert.throws(() => assertStripeCheckoutMatches(SESSION, {
    ...ORDER,
    payment_checkout_id: "cs_another"
  }), /referencia de pago/);
  assert.throws(() => assertStripeCheckoutMatches(SESSION, {
    ...ORDER,
    stripe_checkout_session_id: "cs_another"
  }), /referencia de pago/);
  assert.throws(() => assertStripeCheckoutMatches({ ...SESSION, id: "cs_another" }, ORDER), /referencia de pago/);
});

test("permite reintentar un webhook que llega antes de guardar el checkout", () => {
  assert.throws(() => assertStripeCheckoutMatches(SESSION, {
    ...ORDER,
    payment_checkout_id: null,
    stripe_checkout_session_id: null
  }), /aun no esta registrada/);
});

test("comprueba ambas referencias al pedido y admite el campo historico por separado", () => {
  assert.equal(stripeCheckoutOrderId({ metadata: { order_id: "order-1" } }), "order-1");
  assert.equal(stripeCheckoutOrderId({ client_reference_id: "order-1" }), "order-1");
  assert.throws(() => stripeCheckoutOrderId({}), /no incluye order_id/);
  assert.throws(() => stripeCheckoutOrderId({ ...SESSION, client_reference_id: "order-2" }), /no coinciden/);
  assert.throws(() => assertStripeCheckoutMatches(SESSION, { ...ORDER, id: "order-2" }), /este pedido/);
});

test("rechaza importe o moneda que no coinciden con el cobro esperado", () => {
  for (const amount of [1000, 649, 650.1, null, undefined]) {
    assert.throws(() => assertStripeCheckoutMatches({ ...SESSION, amount_total: amount }, ORDER), /importe/);
  }
  assert.throws(() => assertStripeCheckoutMatches({ ...SESSION, currency: "usd" }, ORDER), /moneda/);
  assert.throws(() => assertStripeCheckoutMatches({ ...SESSION, currency: null }, ORDER), /moneda/);
  assert.throws(() => assertStripeCheckoutMatches(SESSION, { ...ORDER, total: "invalido" }), /importe/);
});

test("repetir el evento o recibir un fallo tardio no modifica un pedido pagado", () => {
  const paidOrder = { ...ORDER, payment_status: "paid", status: "preparando" };
  assert.equal(stripeCheckoutPaymentTransition(SESSION, paidOrder, "completed"), null);
  assert.equal(stripeCheckoutPaymentTransition({ ...SESSION, payment_status: "unpaid" }, paidOrder, "failed"), null);
  assert.equal(stripeCheckoutPaymentTransition(SESSION, ORDER, "failed"), null);
});

test("espera confirmacion en pagos asincronos y no repite cancelaciones por fallo", () => {
  const pendingSession = { ...SESSION, payment_status: "unpaid" };
  assert.equal(stripeCheckoutPaymentTransition(pendingSession, ORDER, "completed"), null);
  assert.equal(stripeCheckoutPaymentTransition(pendingSession, ORDER, "failed"), "failed");
  assert.equal(stripeCheckoutPaymentTransition(pendingSession, {
    ...ORDER,
    payment_status: "failed",
    status: "cancelado"
  }, "failed"), null);
});

type MockRow = Record<string, unknown>;
type MockResult = { data: MockRow | null; error: { code: string; message: string } | null };

// Run the actual signed webhook route, replacing only database/email effects.
// Concurrent reads see the same pending row; updates apply their real filters
// atomically, as Postgres does. No Stripe requests or notification emails are sent.
function webhookHarness({
  initialOrder = ORDER,
  concurrentReads = false,
  legacySchema = false
}: {
  initialOrder?: StripePaymentOrder;
  concurrentReads?: boolean;
  legacySchema?: boolean;
} = {}) {
  const row: MockRow = { ...initialOrder };
  let writes = 0;
  let emails = 0;
  let pendingReads = 0;
  const readWaiters: Array<() => void> = [];
  const missingColumn = { code: "PGRST204", message: "Could not find the payment_checkout_id column" };

  function from() {
    let columns = "";
    let values: MockRow | null = null;
    const filters: Array<(candidate: MockRow) => boolean> = [];
    const query = {
      select(value: string) { columns = value; return query; },
      update(value: MockRow) { values = value; return query; },
      eq(key: string, value: unknown) { filters.push((candidate) => candidate[key] === value); return query; },
      neq(key: string, value: unknown) { filters.push((candidate) => candidate[key] !== value); return query; },
      is(key: string, value: null) { filters.push((candidate) => candidate[key] == value); return query; },
      async single(): Promise<MockResult> {
        if (legacySchema && columns.includes("payment_checkout_id")) {
          return { data: null, error: missingColumn };
        }

        const snapshot = { ...row };
        if (legacySchema) delete snapshot.payment_checkout_id;

        if (concurrentReads && columns !== "*" && !columns.startsWith("*,") && pendingReads < 2) {
          pendingReads += 1;
          await new Promise<void>((resolve) => {
            readWaiters.push(resolve);
            if (readWaiters.length === 2) readWaiters.forEach((release) => release());
          });
        }

        return { data: snapshot, error: null };
      },
      async maybeSingle(): Promise<MockResult> {
        assert.ok(values, "Expected the route to issue an update");
        if (legacySchema && "payment_checkout_id" in values) {
          return { data: null, error: missingColumn };
        }
        if (!filters.every((filter) => filter(row))) return { data: null, error: null };
        Object.assign(row, values);
        writes += 1;
        return { data: { id: row.id }, error: null };
      }
    };
    return query;
  }

  const require = createRequire(import.meta.url);
  const mocks: Record<string, unknown> = {
    "@/lib/order-email": { sendOrderNotificationEmail: async () => { emails += 1; return { matica_sent: true }; } },
    "@/lib/supabase/server": { getSupabaseAdminClient: () => ({ from }) },
    "@/lib/supabase/errors": { isMissingDatabaseColumn },
    "@/lib/stripe-payment-validation": { stripeCheckoutOrderId, stripeCheckoutPaymentTransition }
  };
  const module = { exports: {} as { POST: (request: Request) => Promise<Response> } };
  const routeSource = readFileSync(new URL("../app/api/stripe/webhook/route.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(routeSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }
  });
  const webhookSecret = "whsec_local_fixture_only";
  new Function("require", "module", "exports", "process", "console", compiled.outputText)(
    (specifier: string) => specifier in mocks ? mocks[specifier] : require(specifier),
    module,
    module.exports,
    { env: { STRIPE_WEBHOOK_SECRET: webhookSecret } },
    { warn: () => undefined }
  );

  return {
    row,
    counts: () => ({ writes, emails }),
    async send(session: StripePaymentSession, eventType = "checkout.session.completed") {
      const body = JSON.stringify({ id: "evt_fixture", type: eventType, data: { object: session } });
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signature = createHmac("sha256", webhookSecret).update(`${timestamp}.${body}`).digest("hex");
      return module.exports.POST(new Request("http://localhost/api/stripe/webhook", {
        method: "POST",
        headers: { "stripe-signature": `t=${timestamp},v1=${signature}` },
        body
      }));
    }
  };
}

test("webhook real: callbacks concurrentes confirman y notifican exactamente una vez", async () => {
  const harness = webhookHarness({ concurrentReads: true });
  const responses = await Promise.all([harness.send(SESSION), harness.send(SESSION)]);
  assert.deepEqual(responses.map((response) => response.status), [200, 200]);
  assert.deepEqual(harness.counts(), { writes: 1, emails: 1 });
  assert.equal(harness.row.payment_status, "paid");
  const lateFailure = await harness.send({ ...SESSION, payment_status: "unpaid" }, "checkout.session.async_payment_failed");
  assert.equal(lateFailure.status, 200);
  assert.deepEqual(harness.counts(), { writes: 1, emails: 1 });
});

test("webhook real: bloquea eventos de otra pasarela y reintenta referencias aun no guardadas", async () => {
  for (const eventType of ["checkout.session.completed", "checkout.session.expired"]) {
    const otherProvider = webhookHarness({ initialOrder: { ...ORDER, payment_provider: "sumup", payment_method: "sumup_card" } });
    assert.equal((await otherProvider.send(SESSION, eventType)).status, 500);
    assert.deepEqual(otherProvider.counts(), { writes: 0, emails: 0 });
  }

  const notPersisted = webhookHarness({ initialOrder: { ...ORDER, payment_checkout_id: null, stripe_checkout_session_id: null } });
  assert.equal((await notPersisted.send(SESSION)).status, 500);
  assert.deepEqual(notPersisted.counts(), { writes: 0, emails: 0 });
});

test("webhook real: conserva compatibilidad con referencias y columnas Stripe anteriores", async () => {
  const harness = webhookHarness({
    initialOrder: { ...ORDER, payment_provider: null, payment_checkout_id: undefined },
    legacySchema: true
  });
  assert.equal((await harness.send(SESSION)).status, 200);
  assert.deepEqual(harness.counts(), { writes: 1, emails: 1 });
  assert.equal(harness.row.payment_provider, "stripe");
  assert.equal(harness.row.stripe_checkout_session_id, SESSION.id);
  assert.equal((await harness.send(SESSION)).status, 200);
  assert.deepEqual(harness.counts(), { writes: 1, emails: 1 });
});
