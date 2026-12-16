export type InvoiceCustomer = {
  id: string;
  name: string;
  nif: string;
  address: string;
  city: string;
  template: string;
  secondaryTemplate?: string;
  payment: string;
};
export type InvoiceInput = {
  customer: InvoiceCustomer;
  issueDate: string;
  period: string;
  concept: string;
  total: string;
  vat: string;
  secondaryConcept?: string;
  secondaryTotal?: string;
  comment?: string;
  reference?: string;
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
  const month=validMonth.test(period)?new Date(period+"-01T00:00:00Z"):null;
  const previous=month?new Date(Date.UTC(month.getUTCFullYear(),month.getUTCMonth()-1,21)):null;
  const short=(d:Date|null)=>d?d.toISOString().slice(2,10).split("-").reverse().join("/"):"";
  const until=month?new Date(Date.UTC(month.getUTCFullYear(),month.getUTCMonth(),20)):null;
  const ready=template.replaceAll("{periodo}",periodLabel(period));
  if(!month && /\{desde\}|\{hasta\}/.test(ready)) return ready.replace(/ del \{desde\} al \{hasta\}/g,"").trim();
  return ready.replaceAll("{desde}",short(previous)).replaceAll("{hasta}",short(until)).trim();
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
    limit(item.template, 180) && (item.secondaryTemplate === undefined || limit(item.secondaryTemplate, 180)) && limit(item.payment, 120);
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

export const INVOICE_COMMENT_MAX = 220;
export function parseInvoiceComment(value: unknown): string | null {
  if (value === undefined) return "";
  if (typeof value !== "string" || value.length > INVOICE_COMMENT_MAX ||
    /[\x00-\x09\x0b\x0c\x0e-\x1f\x7f]/.test(value)) return null;
  const normalized=value.replace(/\r\n?/g,"\n").trim();
  return normalized.split("\n").length > 5 ? null : normalized;
}

export function parseInvoice(value: unknown) {
  if (!value || typeof value !== "object") return null;
  const { customer, issueDate, period, concept, total, vat, secondaryConcept, secondaryTotal, comment, reference } = value as InvoiceInput;
  if (!customerValid(customer) || typeof issueDate !== "string" || !validDate.test(issueDate) ||
      new Date(issueDate + "T00:00:00Z").toISOString().slice(0, 10) !== issueDate ||
      typeof period !== "string" || (period !== "" && !validMonth.test(period)) ||
      !limit(concept, 180) || !concept.trim() || typeof total !== "string" || total.length > 12 || typeof vat !== "string") return null;
  const notes = parseInvoiceComment(comment);
  if (notes === null || (reference !== undefined && (typeof reference !== "string" || !/^\d{1,5}-20\d{2}$/.test(reference)))) return null;
  const amounts = getInvoiceAmounts(total, vat);
  if (!amounts) return null;
  if (secondaryConcept !== undefined && !limit(secondaryConcept,180)) return null;
  if (secondaryTotal !== undefined && !limit(secondaryTotal,12)) return null;
  const primaryCode=3;
  const second=secondaryConcept?.trim()||secondaryTotal?.trim()?getInvoiceAmounts(secondaryTotal??"",vat):null;
  if ((secondaryConcept?.trim()||secondaryTotal?.trim()) && (!second||!secondaryConcept?.trim())) return null;
  const lines=second ? [
    {code:primaryCode,concept:concept.trim(),subtotal:amounts.base,gross:amounts.gross,rate:amounts.rate},
    {code:4,concept:secondaryConcept!.trim(),subtotal:second.base,gross:second.gross,rate:second.rate}
  ] : [{code:primaryCode,concept:concept.trim(),subtotal:amounts.base,gross:amounts.gross,rate:amounts.rate}];
  const add=(a:number,b:number)=>Math.round((a+b)*100)/100;
  const values=second?{...amounts,gross:add(amounts.gross,second.gross),base:add(amounts.base,second.base),tax:add(amounts.tax,second.tax)}:amounts;
  return { customer, issueDate, period, concept: concept.trim(), comment: notes, reference: reference ?? "", lines, ...values };
}
export type InvoicePreview = NonNullable<ReturnType<typeof parseInvoice>>;
