import test from "node:test";
import assert from "node:assert/strict";
import { customerValid, getInvoiceAmounts, parseInvoice, periodLabel, suggestConcept, templateFromConcept } from "./manual-invoice.ts";

const standard = {
  customer: { id: "demo", name: "Empresa de prueba S.L.", nif: "DEMO003", address: "Calle de test 3", city: "28108 Alcobendas", template: "Servicios de Catering {periodo}", payment: "" },
  issueDate: "2026-12-15",
  period: "2026-11",
  concept: "Servicios de Catering Noviembre-2026",
  total: "336,00",
  vat: "10"
};
test("preloads the billing month, never the invoice date", () => {
  assert.equal(suggestConcept(standard.customer.template, "2026-11"), standard.concept);
  assert.equal(suggestConcept(standard.customer.template, "2027-01"), "Servicios de Catering Enero-2027");
  assert.equal(suggestConcept("", "2026-12"), "");
  assert.equal(periodLabel("2026-13"), "");
  assert.equal(parseInvoice(standard)?.issueDate, "2026-12-15");
});
test("one-off text stays exact; saving the habitual concept can keep the billing month dynamic", () => {
  const adHoc = "Catering especial de Navidad";
  assert.equal(parseInvoice({ ...standard, concept: adHoc })?.concept, adHoc);
  assert.equal(templateFromConcept("Servicio privado noviembre-2026", "2026-11"), "Servicio privado {periodo}");
  assert.equal(templateFromConcept(adHoc, "2026-11"), adHoc);
  assert.equal(suggestConcept(templateFromConcept(standard.concept, "2026-11"), "2026-12"), "Servicios de Catering Diciembre-2026");
});
test("invoice-level VAT remains exact to a cent for each gross amount", () => {
  assert.deepEqual(getInvoiceAmounts("336,00", "10"), { gross: 336, base: 305.45, tax: 30.55, rate: .1 });
  assert.deepEqual(getInvoiceAmounts("272.80", "10"), { gross: 272.8, base: 248, tax: 24.8, rate: .1 });
  assert.deepEqual(getInvoiceAmounts("0.01", "21"), { gross: .01, base: .01, tax: 0, rate: .21 });
  for (const invalid of ["0", "-1", "2e4", "1.200,00", "12,649", "90000000", "Infinity"]) assert.equal(getInvoiceAmounts(invalid, "10"), null, invalid);
  assert.equal(getInvoiceAmounts("10", "9"), null);
});
test("rejects malformed or incomplete invoices, and accepts a missing period", () => {
  for (const override of [{ issueDate: "2026-02-29" }, { period: "2026-00" }, { concept: "" }, { concept: "a\u0000b" }, { customer: null }]) assert.equal(parseInvoice({ ...standard, ...override }), null);
  assert.equal(parseInvoice({ ...standard, period: "" })?.period, "");
  assert.equal(customerValid({ ...standard.customer, template: "x".repeat(181) }), false);
});
