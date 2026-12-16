import type {InvoiceCustomer} from "./manual-invoice";

export const paymentMethods = ["transfer", "card", "cash"] as const;
export type InvoicePaymentMethod = typeof paymentMethods[number];

export function getSantanderIban(customers: InvoiceCustomer[]) {
  // The protected register's own historic templates provide the approved company account.
  const values = new Set<string>();
  for (const customer of customers) {
    const match = customer.payment.match(/\bES\s*\d{2}\s*(?:\d\s*){20}\b/i)?.[0].replace(/\s/g,"").toUpperCase();
    if (!match || match.slice(4,8)!=="0049") continue;
    const reordered=match.slice(4)+match.slice(0,4).replace("ES","1428");
    let remainder=0;
    for(const n of reordered) remainder=(remainder*10+Number(n))%97;
    if(remainder===1) values.add(match);
  }
  return values.size===1?[...values][0].replace(/.{4}(?=.)/g,"$& "):"";
}
export function paymentMethodFromText(value:string|undefined):InvoicePaymentMethod {
  if(value?.trim().toLowerCase()==="tarjeta") return "card";
  if(value?.trim().toLowerCase()==="contado") return "cash";
  return "transfer";
}
export function invoicePaymentText(method:InvoicePaymentMethod,iban:string){
  if(method==="card")return "Tarjeta";
  if(method==="cash")return "Contado";
  return iban?"Transferencia bancaria al CCC · Santander "+iban:"Transferencia bancaria · Santander (IBAN no cargado en esta prueba)";
}
