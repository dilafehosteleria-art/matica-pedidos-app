import assert from "node:assert/strict";
import test from "node:test";
import {
  activeOnlinePaymentProvider,
  isOnlinePaymentProviderConfigured,
  paymentOptionsForCompany,
  publicCheckoutPaymentOptions,
  publicOnlinePaymentsEnabled,
  publicStripePaymentsEnabled,
  publicSumUpPaymentsEnabled,
  resolvePaymentReturnBaseUrl
} from "./payment.ts";

const MANAGED_ENV_KEYS = [
  "APP_URL",
  "NEXT_PUBLIC_APP_URL",
  "NODE_ENV",
  "ONLINE_PAYMENT_PROVIDER",
  "STRIPE_ALTERNATIVE_ENABLED",
  "STRIPE_SECRET_KEY",
  "SUMUP_ALLOW_SANDBOX_IN_PRODUCTION",
  "SUMUP_ENVIRONMENT",
  "SUMUP_SANDBOX_API_KEY",
  "SUMUP_SANDBOX_MERCHANT_CODE",
  "SUMUP_PRODUCTION_API_KEY",
  "SUMUP_PRODUCTION_MERCHANT_CODE",
  "SUMUP_PRODUCTION_API_BASE_URL",
  "SUMUP_API_KEY",
  "SUMUP_MERCHANT_CODE"
] as const;

function withCleanPaymentEnv(run: () => void) {
  const mutableEnv = process.env as Record<string, string | undefined>;
  const original = Object.fromEntries(MANAGED_ENV_KEYS.map((key) => [key, mutableEnv[key]]));

  try {
    for (const key of MANAGED_ENV_KEYS) {
      delete mutableEnv[key];
    }

    run();
  } finally {
    for (const key of MANAGED_ENV_KEYS) {
      const value = original[key];

      if (value === undefined) {
        delete mutableEnv[key];
      } else {
        mutableEnv[key] = value;
      }
    }
  }
}

test("mantiene Stripe por defecto y falla cerrado ante un proveedor desconocido", () => {
  withCleanPaymentEnv(() => {
    const env = process.env as Record<string, string | undefined>;
    assert.equal(activeOnlinePaymentProvider(), "stripe");

    env.ONLINE_PAYMENT_PROVIDER = "sumupp";
    assert.equal(activeOnlinePaymentProvider(), null);
    assert.equal(isOnlinePaymentProviderConfigured(), false);
    assert.deepEqual(
      paymentOptionsForCompany({
        allow_pay_on_delivery: false,
        allow_card_payment: true,
        allow_bizum_payment: false
      }),
      []
    );
  });
});

function configureBothProviders() {
  process.env.ONLINE_PAYMENT_PROVIDER = "sumup";
  process.env.STRIPE_ALTERNATIVE_ENABLED = "true";
  process.env.STRIPE_SECRET_KEY = "local-stripe-test-key";
  process.env.SUMUP_ENVIRONMENT = "production";
  process.env.SUMUP_PRODUCTION_API_KEY = "local-sumup-test-key";
  process.env.SUMUP_PRODUCTION_MERCHANT_CODE = "LOCALMERCHANT";
}

const onlineCompany = {
  allow_pay_on_delivery: false,
  allow_card_payment: true,
  allow_bizum_payment: true
};

test("activa ambas pasarelas solo con la alternativa explícita y SumUp como principal", () => {
  withCleanPaymentEnv(() => {
    configureBothProviders();
    assert.equal(activeOnlinePaymentProvider(), "sumup");
    assert.equal(publicStripePaymentsEnabled(), true);
    assert.equal(publicSumUpPaymentsEnabled(), true);
    assert.equal(publicOnlinePaymentsEnabled(), true);
    assert.deepEqual(paymentOptionsForCompany(onlineCompany).map((option) => option.method), ["sumup_card", "stripe_card"]);
    assert.deepEqual(publicCheckoutPaymentOptions().map((option) => option.method), ["sumup_card", "stripe_card"]);

    process.env.STRIPE_ALTERNATIVE_ENABLED = "false";
    assert.equal(publicStripePaymentsEnabled(), false);
    assert.deepEqual(paymentOptionsForCompany(onlineCompany).map((option) => option.method), ["sumup_card"]);
    delete process.env.STRIPE_ALTERNATIVE_ENABLED;
    assert.deepEqual(paymentOptionsForCompany(onlineCompany).map((option) => option.method), ["sumup_card"]);
  });
});

test("Stripe principal sigue ofreciendo solo Stripe aunque existan credenciales de SumUp", () => {
  withCleanPaymentEnv(() => {
    configureBothProviders();
    process.env.ONLINE_PAYMENT_PROVIDER = "stripe";
    assert.equal(publicSumUpPaymentsEnabled(), false);
    assert.deepEqual(paymentOptionsForCompany(onlineCompany).map((option) => option.method), ["stripe_card"]);
  });
});

test("proveedor desconocido y alternativa mal escrita no habilitan pagos inesperados", () => {
  withCleanPaymentEnv(() => {
    configureBothProviders();
    process.env.STRIPE_ALTERNATIVE_ENABLED = "yes";
    assert.equal(publicStripePaymentsEnabled(), false);
    process.env.STRIPE_ALTERNATIVE_ENABLED = "true";
    process.env.ONLINE_PAYMENT_PROVIDER = "both";
    assert.equal(publicOnlinePaymentsEnabled(), false);
    assert.deepEqual(paymentOptionsForCompany(onlineCompany), []);
  });
});

test("la disponibilidad exige las credenciales de cada pasarela y puede conservar la otra", () => {
  withCleanPaymentEnv(() => {
    configureBothProviders();
    delete process.env.STRIPE_SECRET_KEY;
    assert.deepEqual(paymentOptionsForCompany(onlineCompany).map((option) => option.method), ["sumup_card"]);
    process.env.STRIPE_SECRET_KEY = "local-stripe-test-key";
    delete process.env.SUMUP_PRODUCTION_API_KEY;
    assert.equal(publicOnlinePaymentsEnabled(), true);
    assert.deepEqual(paymentOptionsForCompany(onlineCompany).map((option) => option.method), ["stripe_card"]);
    delete process.env.STRIPE_SECRET_KEY;
    assert.deepEqual(paymentOptionsForCompany(onlineCompany), []);
  });
});

test("los flags públicos del cliente no pueden habilitar una pasarela desactivada en servidor", () => {
  withCleanPaymentEnv(() => {
    configureBothProviders();
    process.env.STRIPE_ALTERNATIVE_ENABLED = "false";
    assert.deepEqual(paymentOptionsForCompany({ ...onlineCompany, stripe_payments_enabled: true }).map((option) => option.method), ["sumup_card"]);
    assert.deepEqual(paymentOptionsForCompany({ ...onlineCompany, allow_card_payment: false }), []);
    assert.equal(paymentOptionsForCompany({ ...onlineCompany, allow_pay_on_delivery: true, billing_type: "company" })[0].method, "pay_on_delivery");
  });
});

test("no habilita pago a la entrega si la empresa lo tiene desactivado", () => {
  withCleanPaymentEnv(() => {
    const env = process.env as Record<string, string | undefined>;
    env.ONLINE_PAYMENT_PROVIDER = "stripe";

    assert.deepEqual(
      paymentOptionsForCompany({
        allow_pay_on_delivery: false,
        allow_card_payment: true,
        allow_bizum_payment: false
      }),
      []
    );
  });
});

test("bloquea SumUp sandbox en una compilacion de produccion salvo permiso explicito de preview", () => {
  withCleanPaymentEnv(() => {
    const env = process.env as Record<string, string | undefined>;
    env.NODE_ENV = "production";
    env.ONLINE_PAYMENT_PROVIDER = "sumup";
    env.SUMUP_ENVIRONMENT = "sandbox";
    env.SUMUP_SANDBOX_API_KEY = "sandbox-key";
    env.SUMUP_SANDBOX_MERCHANT_CODE = "sandbox-merchant";

    assert.equal(isOnlinePaymentProviderConfigured(), false);

    env.SUMUP_ALLOW_SANDBOX_IN_PRODUCTION = "true";
    assert.equal(isOnlinePaymentProviderConfigured(), true);
  });
});

test("ignora el host de la peticion como callback en produccion", () => {
  withCleanPaymentEnv(() => {
    const env = process.env as Record<string, string | undefined>;
    env.NODE_ENV = "production";

    assert.equal(
      resolvePaymentReturnBaseUrl("https://host-inyectado.example"),
      "https://matica-pedidos-app-production.up.railway.app"
    );
  });
});
