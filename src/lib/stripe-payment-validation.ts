export type StripePaymentSession = {
  id?: string;
  client_reference_id?: string | null;
  metadata?: Record<string, string> | null;
  payment_status?: string | null;
  payment_intent?: string | null;
  amount_total?: number | null;
  currency?: string | null;
};

export type StripePaymentOrder = {
  id: string;
  total: number | string;
  status: string;
  payment_method: string | null;
  payment_status: string | null;
  payment_provider: string | null;
  payment_checkout_id?: string | null;
  stripe_checkout_session_id?: string | null;
};

export function stripeCheckoutOrderId(session: StripePaymentSession) {
  const metadataOrderId = session.metadata?.order_id?.trim();
  const referenceOrderId = session.client_reference_id?.trim();

  if (metadataOrderId && referenceOrderId && metadataOrderId !== referenceOrderId) {
    throw new Error("Las referencias del pedido de Stripe no coinciden.");
  }

  const orderId = metadataOrderId || referenceOrderId;

  if (!orderId) {
    throw new Error("La sesion de Stripe no incluye order_id.");
  }

  return orderId;
}

export function assertStripeCheckoutMatches(session: StripePaymentSession, order: StripePaymentOrder) {
  if (stripeCheckoutOrderId(session) !== order.id) {
    throw new Error("La sesion de Stripe no corresponde a este pedido.");
  }

  const stripeMethod = order.payment_method === "stripe_card" || order.payment_method === "stripe_bizum";
  const legacyCheckoutId = order.stripe_checkout_session_id;
  const legacyStripeOrder = !order.payment_provider && stripeMethod && Boolean(legacyCheckoutId);

  if ((order.payment_provider !== "stripe" && !legacyStripeOrder) || !stripeMethod) {
    throw new Error("El pedido no corresponde a la pasarela Stripe.");
  }

  if (!session.id) {
    throw new Error("La sesion de Stripe no incluye su identificador.");
  }

  const storedCheckoutIds = [order.payment_checkout_id, legacyCheckoutId].filter(Boolean);

  if (!storedCheckoutIds.length) {
    // Checkout creation persists this reference before redirecting the customer.
    // Return a retryable error if the webhook happens to arrive first.
    throw new Error("La referencia de pago Stripe aun no esta registrada en el pedido.");
  }

  if (storedCheckoutIds.some((checkoutId) => checkoutId !== session.id)) {
    throw new Error("La sesion de Stripe no coincide con la referencia de pago del pedido.");
  }

  const expectedAmount = Number(order.total);

  if (
    !Number.isFinite(expectedAmount) ||
    expectedAmount < 0 ||
    !Number.isInteger(session.amount_total) ||
    session.amount_total !== Math.round(expectedAmount * 100)
  ) {
    throw new Error("El importe de Stripe no coincide con el importe del pedido.");
  }

  if (session.currency?.toUpperCase() !== "EUR") {
    throw new Error("La moneda del pago Stripe no corresponde a EUR.");
  }
}

export function stripeCheckoutPaymentTransition(
  session: StripePaymentSession,
  order: StripePaymentOrder,
  outcome: "completed" | "failed"
): "paid" | "failed" | null {
  assertStripeCheckoutMatches(session, order);

  if (order.payment_status === "paid") {
    return null;
  }

  if (outcome === "completed") {
    return session.payment_status === "paid" ? "paid" : null;
  }

  // An old failure notification must never downgrade a confirmed payment.
  if (session.payment_status === "paid" || (order.payment_status === "failed" && order.status === "cancelado")) {
    return null;
  }

  return "failed";
}
