"use client";
import {useMemo,useState} from "react";
import {registerTotals, type Register} from "@/lib/invoice-register";
import {formatCurrency} from "@/lib/format";

const action="min-h-11 rounded-lg border border-matica-line px-3 text-sm font-bold";
const input="min-h-11 rounded-lg border border-matica-line px-3 text-sm";
function labelDate(s:string){return /^\d{4}-\d{2}-\d{2}$/.test(s)?s.split("-").reverse().join("/"):s||"—";}
const normalize=(s:string)=>s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();

export function InvoiceRegister({headers,data,setData}:{headers:Record<string,string>;data:Register|null;setData:(r:Register|null)=>void}){
  const [key,setKey]=useState(""), [working,setWorking]=useState(false), [error,setError]=useState("");
  const [search,setSearch]=useState(""),[pending,setPending]=useState(false);
  const rows=useMemo(()=>data?.rows.filter(r=>(!pending||!!r.issue)&&normalize(r.number+" "+r.client+" "+labelDate(r.date)).includes(normalize(search.trim())))??[],[data,search,pending]);
  const totals=registerTotals(rows);
  async function access(){
    setWorking(true);setError("");
    try{
      const r=await fetch("/api/admin/orders/report?mode=register",{method:"POST",headers:{...headers,"x-invoice-register-key":key.trim()},cache:"no-store"});
      if(!r.ok) throw new Error(r.status===401?"La clave del registro no es válida.":"El registro privado no está disponible en este entorno.");
      const d=(await r.json()) as Register;
      setData(d);setKey("");
    }catch(e){setError(e instanceof Error?e.message:"No se pudo consultar el registro.");}finally{setWorking(false);}
  }
  async function exportRows(){
    setWorking(true);setError("");
    try{
      const r=await fetch("/api/admin/orders/report?mode=register_xlsx",{method:"POST",headers:{...headers,"Content-Type":"application/json"},body:JSON.stringify({rows})});
      if(!r.ok) throw new Error("No se pudo exportar la lista visible.");
      const url=URL.createObjectURL(await r.blob()),a=document.createElement("a");
      a.href=url;a.download="Relacion-de-facturas-2026.xlsx";a.click();setTimeout(()=>URL.revokeObjectURL(url),1500);
    }catch(e){setError(e instanceof Error?e.message:"No se pudo exportar.");}finally{setWorking(false);}
  }
  return <section className="mt-4 grid gap-3">
    <h4 className="font-black">Registro de facturas · 2026</h4>
    {!data ? <form className="grid gap-2" onSubmit={e=>{e.preventDefault();void access();}}>
      <p className="text-sm">Copia privada de la relación de Dropbox. Introduce la clave del registro para consultar el histórico y cargar tus clientes habituales en la factura manual.</p>
      <label className="grid gap-1 text-sm font-bold">Clave del registro<input type="password" autoComplete="off" className={input} value={key} required onChange={e=>setKey(e.target.value)}/></label>
      <button className={action} disabled={working}>Abrir registro</button>
    </form>: <>
      <p className="text-sm">Copia de consulta del Excel. No emite ni numera facturas. Los huecos sin cliente ni datos no son facturas.</p>
      <div className="flex flex-wrap gap-2">
        <input aria-label="Buscar por número, cliente o fecha" className={input} placeholder="Buscar número, cliente o fecha" value={search} onChange={e=>setSearch(e.target.value)}/>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={pending} onChange={e=>setPending(e.target.checked)}/> Solo por revisar</label>
        <button className={action} onClick={exportRows} disabled={working || !rows.length}>Exportar Excel</button>
      </div>
      <p role="status" className="text-sm"><strong>{rows.length}</strong> registros · <strong>{totals.complete}</strong> completos · <strong>{totals.pending}</strong> por revisar · <strong>{formatCurrency(totals.cents/100)}</strong> en registros completos</p>
      {rows.length ? <div className="max-h-96 overflow-auto rounded-lg border border-matica-line">
        <table className="w-full text-left text-sm">
          <thead className="sticky top-0 bg-matica-soft"><tr>{["N.º factura","Cliente","Fecha","Total","Observaciones"].map(h=><th key={h} className="p-2">{h}</th>)}</tr></thead>
          <tbody>{rows.map((r,i)=><tr key={r.number+":"+i} className="border-t border-matica-line">
            <td className="whitespace-nowrap p-2">{r.number}</td><td className="p-2">{r.client||"—"}</td><td className="whitespace-nowrap p-2">{labelDate(r.date)}</td><td className="whitespace-nowrap p-2 text-right">{r.cents===null?"—":formatCurrency(r.cents/100)}</td><td className="p-2">{[r.note,r.issue].filter(Boolean).join(" · ")}</td>
          </tr>)}</tbody>
        </table>
      </div>:<p className="text-sm">Sin resultados con ese filtro.</p>}
    </>}
    {error&&<p role="alert" className="text-sm font-bold text-red-700">{error}</p>}
  </section>;
}
