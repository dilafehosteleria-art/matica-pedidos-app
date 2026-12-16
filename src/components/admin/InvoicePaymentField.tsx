"use client";
import {useId} from "react";
import type {InvoicePaymentMethod} from "@/lib/invoice-payment";

export function InvoicePaymentField({method,iban,onChange}:{method:InvoicePaymentMethod;iban:string;onChange:(m:InvoicePaymentMethod)=>void}){
  const id=useId();
  return <div className="grid gap-1">
    <label htmlFor={id} className="text-sm font-bold">Forma de pago</label>
      <select id={id} value={method} onChange={e=>onChange(e.target.value as InvoicePaymentMethod)} className="min-h-11 w-full rounded-lg border border-matica-line bg-white px-3 text-sm text-matica-ink">
        <option value="transfer">Transferencia (Santander)</option>
        <option value="card">Tarjeta</option>
        <option value="cash">Contado</option>
      </select>
    {method==="transfer" && <p className="text-sm text-matica-ink/70">{iban ? <>IBAN de Santander: <span className="whitespace-nowrap">{iban}</span></> : "Abre Registro 2026 con su clave para cargar el IBAN en pruebas."}</p>}
  </div>;
}
