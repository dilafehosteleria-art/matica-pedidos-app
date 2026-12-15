export type InvoiceCustomer = {
  id: string;
  name: string;
  nif: string;
  address: string;
  city: string;
  template: string;
  payment: string;
};
export type InvoiceInput = {
  customer: InvoiceCustomer;
  issueDate: string;
  period: string;
  concept: string;
  total: string;
  vat: string;
};

const months = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];
const validMonth = /^20\d{2}-(0[1-9]|1[0-2])$/;
const validDate = /^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export function periodLabel(period: string) {
  if (!validMonth.test(period)) return "";
  const [year, month] = period.split("-");
  return `${months[Number(month) - 1]}-${year}`;
}

export function suggestConcept(template: string, period: string) {
  return template.replaceAll("{periodo}", periodLabel(period)).trim();
}

export function templateFromConcept(concept: string, period: string) {
  const label = periodLabel(period);
  const position = label ? concept.toLocaleLowerCase("es").lastIndexOf(label.toLocaleLowerCase("es")) : -1;
  return position < 0 ? concept.trim() : (concept.slice(0, position) + "{periodo}" + concept.slice(position + label.length)).trim();
}

const limit = (s: unknown, max: number) => typeof s === "string" && s.length <= max && !/[\x00-\x1f\x7f]/.test(s);
export function customerValid(c: unknown): c is InvoiceCustomer {
  if (!c || typeof c !== "object") return false;
  const item = c as InvoiceCustomer;
  return limit(item.id, 80) && !!item.id &&
    limit(item.name, 100) && !!item.name.trim() &&
    limit(item.nif, 20) && /^[A-Z0-9][A-Z0-9-]{4,19}$/i.test(item.nif) &&
    limit(item.address, 120) && !!item.address.trim() &&
    limit(item.city, 80) && !!item.city.trim() &&
    limit(item.template, 180) && limit(item.payment, 120);
}

export function getInvoiceAmounts(total: string, vat: string) {
  const clean = total.trim().replace(",", ".");
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(clean) || !["0", "4", "10", "21"].includes(vat)) return null;
  const [whole, fraction = ""] = clean.split(".");
  const gross = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (gross <= 0) return null;
  const base = Math.round(gross * 100 / (100 + Number(vat)));
  return { gross: gross / 100, base: base / 100, tax: (gross - base) / 100, rate: Number(vat) / 100 };
}

export function parseInvoice(value: unknown) {
  if (!value || typeof value !== "object") return null;
  const { customer, issueDate, period, concept, total, vat } = value as InvoiceInput;
  if (!customerValid(customer) || typeof issueDate !== "string" || !validDate.test(issueDate) ||
      new Date(issueDate + "T00:00:00Z").toISOString().slice(0, 10) !== issueDate ||
      typeof period !== "string" || (period !== "" && !validMonth.test(period)) ||
      !limit(concept, 180) || !concept.trim() || typeof total !== "string" || total.length > 12 || typeof vat !== "string") return null;
  const amounts = getInvoiceAmounts(total, vat);
  if (!amounts) return null;
  return { customer, issueDate, period, concept: concept.trim(), ...amounts };
}
export type InvoicePreview = NonNullable<ReturnType<typeof parseInvoice>>;
