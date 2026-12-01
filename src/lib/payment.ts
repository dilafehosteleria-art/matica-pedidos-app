import { isSumUpConfigured } from "./sumup-hosted-checkout.ts";
import type { OnlinePaymentProvider, PaymentMethod } from "./types";
import { publicPaymentOptions, type PaymentCompany, type PaymentOption } from "./payment-options.ts";

export { operationalPaymentLabel, paymentMethodLabel, paymentStatusLabel } from "./payment-display.ts";

export type { PaymentOption } from "./payment-options.ts";

export type StripeCheckoutSession = {
  id: string;
  url: string;
};

type StripeCheckoutInput = {
  orderId: string;
  amount: number;
  customerEmail: string;
  companyName: string;
  companySlug: string;
  paymentMethod: PaymentMethod;
  allowBizumPayment: boolean;
  baseUrl: string;
};

const PRODUCTION_APP_URL = "https://matica-pedidos-app-production.up.railway.app";

export function isStripeConfigured() {
  return Boolean(process.env.STRIPE_SECRET_KEY);
}

export function activeOnlinePaymentProvider(): OnlinePaymentProvider | null {
  const configuredProvider = process.env.ONLINE_PAYMENT_PROVIDER?.trim().toLowerCase();

  if (!configuredProvider || configuredProvider === "stripe") {
    return "stripe";
  }

  if (configuredProvider === "sumup") {
    return "sumup";
  }

  return null;
}

export function isOnlinePaymentProviderConfigured(provider = activeOnlinePaymentProvider()) {
  if (!provider) {
    return false;
  }

  return provider === "sumup" ? isSumUpConfigured() : isStripeConfigured();
}

export function publicOnlinePaymentsEnabled() {
  return publicSumUpPaymentsEnabled() || publicStripePaymentsEnabled();
}

export function publicStripePaymentsEnabled() {
  const provider = activeOnlinePaymentProvider();
  const enabled = provider === "stripe" || (
    provider === "sumup" && process.env.STRIPE_ALTERNATIVE_ENABLED?.trim().toLowerCase() === "true"
  );

  return enabled && isStripeConfigured();
}

export function publicSumUpPaymentsEnabled() {
  return activeOnlinePaymentProvider() === "sumup" && isSumUpConfigured();
}

export function onlinePaymentMethodForProvider(provider: OnlinePaymentProvider): PaymentMethod {
  return provider === "sumup" ? "sumup_card" : "stripe_card";
}

export function paymentProviderForMethod(method: PaymentMethod): OnlinePaymentProvider | null {
  if (method === "sumup_card") {
    return "sumup";
  }

  if (method === "stripe_card" || method === "stripe_bizum") {
    return "stripe";
  }

  return null;
}

export function paymentOptionsForCompany(company: PaymentCompany): PaymentOption[] {
  // Ignore any caller-supplied public flags and derive availability on the server.
  return publicPaymentOptions({
    ...company,
    online_payment_provider: activeOnlinePaymentProvider(),
    online_payments_enabled: publicOnlinePaymentsEnabled(),
    stripe_payments_enabled: publicStripePaymentsEnabled(),
    sumup_payments_enabled: publicSumUpPaymentsEnabled()
  });
}

export function publicCheckoutPaymentOptions(): PaymentOption[] {
  return paymentOptionsForCompany({
    allow_pay_on_delivery: false,
    allow_card_payment: true,
    allow_bizum_payment: true
  });
}

export function isOnlinePaymentMethod(method: PaymentMethod) {
  return paymentProviderForMethod(method) !== null;
}

function amountToCents(amount: number) {
  return Math.max(0, Math.round(amount * 100));
}

function isLocalAppUrl(value: string) {
  try {
    const hostname = new URL(value).hostname;

    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
  } catch {
    return true;
  }
}

function normalizeBaseUrl(value: string | undefined) {
  if (!value) {
    return null;
  }

  try {
    const url = new URL(value);

    if (!["http:", "https:"].includes(url.protocol)) {
      return null;
    }

    if (process.env.NODE_ENV === "production" && isLocalAppUrl(url.toString())) {
      return null;
    }

    return url.origin;
  } catch {
    return null;
  }
}

export function resolvePaymentReturnBaseUrl(requestBaseUrl: string) {
  const configuredBaseUrl =
    normalizeBaseUrl(process.env.APP_URL) ??
    normalizeBaseUrl(process.env.NEXT_PUBLIC_APP_URL);

  if (configuredBaseUrl) {
    return configuredBaseUrl;
  }

  if (process.env.NODE_ENV === "production") {
    return PRODUCTION_APP_URL;
  }

  return normalizeBaseUrl(requestBaseUrl) ?? PRODUCTION_APP_URL;
}

export const resolveStripeReturnBaseUrl = resolvePaymentReturnBaseUrl;

function checkoutReturnUrl(baseUrl: string, status: "success" | "cancelled", orderId: string, companySlug: string) {
  const safeBaseUrl = resolvePaymentReturnBaseUrl(baseUrl);

  return `${safeBaseUrl}/empresa/${encodeURIComponent(companySlug)}?payment=${status}&order=${encodeURIComponent(orderId)}`;
}

function checkoutSuccessUrl(baseUrl: string, orderId: string, companySlug: string) {
  return checkoutReturnUrl(baseUrl, "success", orderId, companySlug);
}

function checkoutCancelUrl(baseUrl: string, orderId: string, companySlug: string) {
  return checkoutReturnUrl(baseUrl, "cancelled", orderId, companySlug);
}

export async function createStripeCheckoutSession({
  amount,
  companyName,
  companySlug,
  customerEmail,
  orderId,
  baseUrl,
  paymentMethod,
  allowBizumPayment
}: StripeCheckoutInput): Promise<StripeCheckoutSession> {
  const secretKey = process.env.STRIPE_SECRET_KEY;

  if (!secretKey) {
    throw new Error("Stripe no esta configurado.");
  }

  const params = new URLSearchParams();
  params.set("mode", "payment");
  params.set("success_url", checkoutSuccessUrl(baseUrl, orderId, companySlug));
  params.set("cancel_url", checkoutCancelUrl(baseUrl, orderId, companySlug));
  params.set("client_reference_id", orderId);
  params.set("customer_email", customerEmail);
  params.set("metadata[order_id]", orderId);
  params.set("metadata[payment_method]", paymentMethod);
  // Keep the account's dynamic methods, but honor the company's Bizum policy.
  // Do not explicitly enable Bizum: availability is decided by Stripe.
  if (!allowBizumPayment) {
    params.set("excluded_payment_method_types[0]", "bizum");
  }
  params.set("line_items[0][quantity]", "1");
  params.set("line_items[0][price_data][currency]", "eur");
  params.set("line_items[0][price_data][unit_amount]", String(amountToCents(amount)));
  params.set("line_items[0][price_data][product_data][name]", `Pedido Matica B2B - ${companyName}`);

  const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secretKey}`,
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: params
  });
  const payload = await response.json();

  if (!response.ok || typeof payload.url !== "string" || typeof payload.id !== "string") {
    throw new Error(payload.error?.message ?? "No se pudo crear la sesion de pago.");
  }

  return {
    id: payload.id,
    url: payload.url
  };
}
