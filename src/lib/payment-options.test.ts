import assert from "node:assert/strict";
import test from "node:test";
import { calculateCartTotals } from "./pricing.ts";
import {
  defaultPaymentMethod,
  publicPaymentOptions,
  reconcilePaymentMethod,
  type PaymentCompany
} from "./payment-options.ts";
import type { CartItem } from "./types";

const dual: PaymentCompany = {
  name: "Empresa de prueba",
  billing_type: "employee",
  allow_card_payment: true,
  allow_bizum_payment: true,
  allow_pay_on_delivery: false,
  online_payment_provider: "sumup",
  online_payments_enabled: true,
  stripe_payments_enabled: true,
  sumup_payments_enabled: true
};

test("dual: SumUp primero y seleccionado inicialmente; Stripe debajo para Edenred/Bizum", () => {
  const options = publicPaymentOptions(dual);
  assert.deepEqual(options.map((option) => option.method), ["sumup_card", "stripe_card"]);
  assert.equal(options[0].label, "Pagar con tarjeta");
  assert.match(options[0].description, /SumUp/);
  assert.equal(options[1].label, "Pagos Edenred y Bizum");
  assert.equal(defaultPaymentMethod(dual), "sumup_card");
  assert.equal(reconcilePaymentMethod(null, dual), "sumup_card");
});

test("una actualización conserva Stripe o un pago manual elegido explícitamente", () => {
  assert.equal(reconcilePaymentMethod("stripe_card", { ...dual }), "stripe_card");
  assert.equal(reconcilePaymentMethod("sumup_card", { ...dual }), "sumup_card");
  assert.equal(reconcilePaymentMethod("pay_on_delivery", { ...dual, allow_pay_on_delivery: true }), "pay_on_delivery");
  assert.equal(defaultPaymentMethod({ ...dual, allow_pay_on_delivery: true }), "sumup_card");
});

test("al retirar Stripe cambia la selección a SumUp y desaparece la indicación de Edenred", () => {
  const sumUpOnly = { ...dual, stripe_payments_enabled: false };
  assert.deepEqual(publicPaymentOptions(sumUpOnly).map((option) => option.method), ["sumup_card"]);
  assert.equal(reconcilePaymentMethod("stripe_card", sumUpOnly), "sumup_card");
  assert.doesNotMatch(publicPaymentOptions(sumUpOnly)[0].description, /Edenred/);
});

test("facturación a empresa conserva el predeterminado manual aunque haya pasarelas disponibles", () => {
  const companyBilled = { ...dual, billing_type: "company" as const, allow_pay_on_delivery: true };
  assert.equal(defaultPaymentMethod(companyBilled), "pay_on_delivery");
  assert.equal(publicPaymentOptions(companyBilled)[0].label, "Pago a cargo de la empresa");
  assert.equal(reconcilePaymentMethod("stripe_card", companyBilled), "stripe_card");
});

test("permisos por empresa: sin tarjeta no ofrece pasarelas; Bizum no permitido no se anuncia", () => {
  assert.deepEqual(publicPaymentOptions({ ...dual, allow_card_payment: false }), []);
  const noBizum = publicPaymentOptions({ ...dual, allow_bizum_payment: false });
  assert.equal(noBizum[1].label, "Pagos Edenred");
  assert.doesNotMatch(noBizum[1].description, /Bizum/);
});

test("sin métodos disponibles devuelve null y respeta el cierre global", () => {
  assert.deepEqual(publicPaymentOptions(null), []);
  assert.equal(defaultPaymentMethod(undefined), null);
  assert.equal(reconcilePaymentMethod("stripe_card", { ...dual, online_payments_enabled: false }), null);
});

test("admite el formato público anterior de una sola pasarela", () => {
  const legacy = { allow_pay_on_delivery: false, allow_card_payment: true, stripe_payments_enabled: true };
  assert.equal(defaultPaymentMethod(legacy), "stripe_card");
  assert.equal(defaultPaymentMethod({ ...legacy, stripe_payments_enabled: undefined, online_payments_enabled: true, online_payment_provider: "sumup" }), "sumup_card");
});

test("ambas selecciones conservan el precio, la subvención y el reparto de importes", () => {
  const items: CartItem[] = [{
    key: "menu", product_id: "menu", name: "Menú del día", product_type: "daily_menu",
    base_price: 13.5, customer_price: 9.5, quantity: 1
  }];
  const company = { billing_type: "subsidized" as const, subsidy_rules: [{ product_type: "daily_menu" as const, subsidy_amount: 4, active: true }] };
  const sumUp = calculateCartTotals(items, company, false, "sumup_card");
  assert.deepEqual(sumUp, calculateCartTotals(items, company, false, "stripe_card"));
  assert.equal(sumUp.employeeTotal, 9.5);
  assert.equal(sumUp.companyInvoiceTotal, 4);
  assert.equal(calculateCartTotals(items, company, true, "stripe_card").employeeTotal, 13.5);
  assert.deepEqual(calculateCartTotals(items, company, true, "stripe_card"), calculateCartTotals(items, company, true, "sumup_card"));

  const billed = calculateCartTotals(items, { billing_type: "company" }, false, "pay_on_delivery");
  assert.equal(billed.employeeTotal, 0);
  assert.equal(billed.companyInvoiceTotal, 13.5);
});
