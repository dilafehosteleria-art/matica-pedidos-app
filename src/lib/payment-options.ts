import type { Company, PaymentMethod } from "./types";

export type PaymentOption = {
  method: PaymentMethod;
  label: string;
  description: string;
  online: boolean;
};

export type PaymentCompany = Pick<
  Company,
  | "allow_pay_on_delivery"
  | "allow_card_payment"
  | "allow_bizum_payment"
  | "billing_type"
  | "online_payment_provider"
  | "online_payments_enabled"
  | "stripe_payments_enabled"
  | "sumup_payments_enabled"
> & Partial<Pick<Company, "name">>;

// Shared by the browser and the order API. Provider flags describe availability;
// online_payment_provider is only the preferred provider, not an exclusive gate.
export function publicPaymentOptions(company: PaymentCompany | null | undefined): PaymentOption[] {
  if (!company) return [];

  const legacyOnlineEnabled = Boolean(company.online_payments_enabled ?? company.stripe_payments_enabled);
  const primary = company.online_payment_provider ?? (company.stripe_payments_enabled ? "stripe" : null);
  const onlineEnabled = company.online_payments_enabled !== false;
  const sumUpEnabled = onlineEnabled && Boolean(
    company.sumup_payments_enabled ?? (legacyOnlineEnabled && primary === "sumup")
  );
  const stripeEnabled = onlineEnabled && Boolean(
    company.stripe_payments_enabled ?? (legacyOnlineEnabled && primary === "stripe")
  );
  const allowCard = company.allow_card_payment ?? false;
  const allowBizum = company.allow_bizum_payment ?? false;
  const dualProvider = sumUpEnabled && stripeEnabled && allowCard;
  const options: PaymentOption[] = [];

  if (sumUpEnabled && allowCard) {
    options.push({
      method: "sumup_card",
      label: "Pagar con tarjeta",
      description: dualProvider
        ? "Pago seguro a través de SumUp. Si utilizas Edenred, selecciona la opción de abajo."
        : "Pago seguro a través de SumUp.",
      online: true
    });
  }

  if (stripeEnabled && allowCard) {
    options.push({
      method: "stripe_card",
      label: dualProvider ? (allowBizum ? "Pagos Edenred y Bizum" : "Pagos Edenred") : "Pago online con Stripe",
      description: dualProvider
        ? (allowBizum
          ? "Paga con tu tarjeta Edenred a través de Stripe. Bizum aparecerá si está disponible."
          : "Paga con tu tarjeta Edenred a través de Stripe.")
        : (allowBizum
          ? "Pago seguro a través de Stripe. Bizum aparecerá si está disponible."
          : "Pago seguro con tarjeta a través de Stripe."),
      online: true
    });
  }

  if (company.allow_pay_on_delivery ?? true) {
    const companyBilled = company.billing_type === "company";
    const manual: PaymentOption = {
      method: "pay_on_delivery",
      label: companyBilled ? "Pago a cargo de la empresa" : "Pago a la entrega",
      description: companyBilled
        ? `Este pedido será facturado a ${company.name ?? "tu empresa"}. No necesitas pagar online.`
        : "Confirmas ahora y pagas en el punto de entrega.",
      online: false
    };

    // Choosing an online provider must never turn a company-billed default into
    // an employee charge. Other customers start with the preferred online option.
    if (companyBilled) options.unshift(manual);
    else options.push(manual);
  }

  return options;
}

export function defaultPaymentMethod(company: PaymentCompany | null | undefined): PaymentMethod | null {
  return publicPaymentOptions(company)[0]?.method ?? null;
}

export function reconcilePaymentMethod(
  current: PaymentMethod | null,
  company: PaymentCompany | null | undefined
): PaymentMethod | null {
  const options = publicPaymentOptions(company);
  return options.some((option) => option.method === current) ? current : options[0]?.method ?? null;
}
