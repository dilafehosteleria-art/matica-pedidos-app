import { customerValid, type InvoiceCustomer } from "./manual-invoice";

export type RegisterHint = { customerId:string; period?:string; total?:string; evidence?:string; originalUrl?:string };
export type RegisterRow = { number: string; client: string; date: string; cents: number | null; note: string; issue: string; draft?:RegisterHint };
export type Register = { year: number; rows: RegisterRow[]; customers: InvoiceCustomer[] };

export function parseRegister(raw: string): Register | null {
  try {
    const data = JSON.parse(raw) as Register;
    if (data.year !== 2026 || !Array.isArray(data.rows) || !Array.isArray(data.customers)) return null;
    if (!data.customers.every(customerValid)) return null;
    if (!data.rows.every(r=>typeof r.number==="string" && typeof r.client==="string" && typeof r.date==="string" && typeof r.note==="string" && typeof r.issue==="string" && (r.cents===null || Number.isSafeInteger(r.cents)))) return null;
    return data;
  } catch { return null; }
}

export function registerTotals(rows: RegisterRow[]) {
  const valid = rows.filter(r=>!r.issue && r.cents!==null && !!r.date && !!r.client);
  return { complete:valid.length, pending:rows.length-valid.length, cents:valid.reduce((sum,r)=>sum+(r.cents??0),0) };
}
