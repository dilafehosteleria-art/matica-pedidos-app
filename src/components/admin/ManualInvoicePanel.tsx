"use client";

import { cloneElement, useEffect, useId, useRef, useState, type FormEvent, type ReactElement } from "react";
import { customerValid, parseInvoice, periodLabel, suggestConcept, templateFromConcept, type InvoiceCustomer, type InvoicePreview } from "@/lib/manual-invoice";
import { formatCurrency } from "@/lib/format";

const STORE = "matica:manual-invoice:preview:v1";
const EXAMPLES: InvoiceCustomer[] = [
  { id: "catering-demo", name: "Cliente catering (ejemplo)", nif: "DEMO001", address: "Calle de Ejemplo 1", city: "28108 Alcobendas", template: "Servicios de Catering {periodo}", payment: "" },
  { id: "restaurante-demo", name: "Cliente restaurante (ejemplo)", nif: "DEMO002", address: "Calle de Ejemplo 2", city: "28108 Alcobendas", template: "Servicios de Restaurante {periodo}", payment: "Transferencia (datos de prueba)" }
];
const blank = { name: "", nif: "", address: "", city: "", template: "", payment: "" };
const control = "matica-focus min-h-11 w-full rounded-lg border border-matica-line bg-white px-3 text-sm text-matica-ink";
const button = "matica-focus min-h-11 rounded-lg border border-matica-line bg-white px-3 text-sm font-bold";
const primary = "matica-focus min-h-11 rounded-lg bg-matica-green px-4 text-sm font-black text-white disabled:opacity-50";

function Field({ label, children }: { label: string; children: ReactElement<{ id?: string }> }) {
  const id = useId();
  return <div className="grid gap-1 text-sm font-bold"><label htmlFor={id}>{label}</label>{cloneElement(children, { id })}</div>;
}
function madridToday() {
  const values = new Intl.DateTimeFormat("en", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(new Date());
  return ["year", "month", "day"].map(type => values.find(part => part.type === type)?.value).join("-");
}
const dateLabel = (date: string) => date.split("-").reverse().join("/");

function printPreview(invoice: InvoicePreview) {
  const page = window.open("", "_blank");
  if (!page) return false;
  page.opener = null;
  const doc = page.document;
  doc.title = "Matica · Factura de prueba";
  doc.documentElement.lang = "es";
  const css = doc.createElement("style");
  css.textContent = "@page{size:A4;margin:20mm}body{max-width:750px;margin:32px auto;padding:16px;font:15px system-ui;color:#17221a} h1{color:#254d35} table{width:100%;border-collapse:collapse;margin:28px 0}th,td{text-align:left;padding:10px;border-bottom:1px solid #ccc;overflow-wrap:anywhere}dl{display:grid;grid-template-columns:1fr 1fr;gap:8px}dd{margin:0;text-align:right} @media print{body{margin:0;padding:0}}";
  doc.head.append(css);
  const el = (tag: string, value: string, parent: HTMLElement = doc.body) => {
    const node = doc.createElement(tag);
    node.textContent = value;
    parent.append(node);
    return node;
  };
  el("h1", "Factura de prueba · No emitida");
  el("p", "DILAFE HOSTELERIA, S.L. · NIF B87896429");
  el("p", "Av. de la Industria 37, 28108 Alcobendas, Madrid");
  el("h2", invoice.customer.name);
  el("p", `NIF ${invoice.customer.nif} · ${invoice.customer.address} · ${invoice.customer.city}`);
  el("p", `Fecha de emisión (prueba): ${dateLabel(invoice.issueDate)}`);
  if (invoice.period) el("p", `Período facturado: ${periodLabel(invoice.period)}`);
  el("h2", "Concepto");
  el("p", invoice.concept);
  const totals = el("dl", "");
  for (const [label, amount] of [["Base imponible", invoice.base], [`IVA (${Math.round(invoice.rate * 100)} %)`, invoice.tax], ["Total", invoice.gross]] as const) {
    el("dt", label, totals);
    el("dd", formatCurrency(amount), totals);
  }
  if (invoice.customer.payment) el("p", `Forma de pago: ${invoice.customer.payment}`);
  page.focus();
  page.print();
  return true;
}

export function ManualInvoicePanel({ authHeaders }: { authHeaders: Record<string, string> }) {
  const [customers, setCustomers] = useState<InvoiceCustomer[]>([]);
  const [seen, setSeen] = useState<string[]>([]);
  const [ready, setReady] = useState(false);
  const [customerId, setCustomerId] = useState("");
  const [customerForm, setCustomerForm] = useState<typeof blank | null>(null);
  const [issueDate, setIssueDate] = useState(madridToday);
  const [period, setPeriod] = useState("");
  const [override, setOverride] = useState<string | null>(null);
  const [total, setTotal] = useState("");
  const [vat, setVat] = useState("10");
  const [preview, setPreview] = useState<InvoicePreview | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(false);
  const previewRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const abort = new AbortController();
    fetch("/api/admin/orders/report?mode=manual_check", { method: "POST", headers: authHeaders, signal: abort.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("No disponible. Comprueba el PIN y que estás en el entorno de pruebas.");
        let local: { customers?: unknown; seen?: unknown } = {};
        try { local = JSON.parse(window.localStorage.getItem(STORE) || "{}") ?? {}; } catch { /* use clean test fixtures */ }
        setCustomers(Array.isArray(local.customers) ? local.customers.filter(customerValid) : EXAMPLES);
        setSeen(Array.isArray(local.seen) ? local.seen.filter((item): item is string => typeof item === "string") : []);
        setReady(true);
      })
      .catch((failure) => { if (!abort.signal.aborted) setError(failure instanceof Error ? failure.message : "No se pudo acceder a las pruebas."); });
    return () => abort.abort();
  }, [authHeaders]);

  useEffect(() => { if (preview) previewRef.current?.focus(); }, [preview]);

  function persist(nextCustomers: InvoiceCustomer[], nextSeen: string[]) {
    try {
      window.localStorage.setItem(STORE, JSON.stringify({ customers: nextCustomers, seen: nextSeen }));
      setCustomers(nextCustomers);
      setSeen(nextSeen);
      return true;
    } catch {
      setError("No se pudieron guardar los cambios en este navegador.");
      return false;
    }
  }

  const customer = customers.find(entry => entry.id === customerId);
  const suggestion = suggestConcept(customer?.template ?? "", period);
  const concept = override ?? suggestion;
  const key = period && customer ? `${customer.nif.toUpperCase()}:${period}` : "";
  function edit() { setPreview(null); setError(""); setNotice(""); }

  function saveCustomer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!customerForm) return;
    const c = { ...customerForm, id: crypto.randomUUID(), name: customerForm.name.trim(), nif: customerForm.nif.trim().toUpperCase(), address: customerForm.address.trim(), city: customerForm.city.trim(), template: customerForm.template.trim(), payment: customerForm.payment.trim() };
    if (!customerValid(c)) { setError("Completa la razón social, el NIF y el domicilio fiscal."); return; }
    if (customers.some(entry => entry.nif.toUpperCase() === c.nif)) { setError("Ya existe un cliente de pruebas con ese NIF."); return; }
    if (persist([...customers, c], seen)) {
      setCustomerId(c.id); setOverride(null); setTotal(""); setCustomerForm(null); edit();
    }
  }

  function saveTemplate() {
    if (!customer || !concept.trim()) return;
    if (persist(customers.map(c => c.id === customer.id ? { ...c, template: templateFromConcept(concept, period) } : c), seen)) {
      setOverride(null); setError(""); setNotice("Guardado como concepto habitual en este navegador.");
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = parseInvoice({ customer, issueDate, period, concept, total, vat });
    if (!data) { setError("Revisa el cliente, la fecha, el concepto y el importe (mayor que cero, con hasta dos decimales)."); return; }
    setError(""); setNotice(""); setPreview(data);
  }

  function rememberExport() {
    if (key && !seen.includes(key)) persist(customers, [...seen, key]);
  }

  async function excel() {
    if (!preview || loading) return;
    setLoading(true); setError("");
    try {
      const response = await fetch("/api/admin/orders/report?mode=manual_xlsx", {
        method: "POST", headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ customer, issueDate, period, concept, total, vat })
      });
      if (!response.ok) throw new Error("No se pudo descargar el Excel de prueba.");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url; link.download = "factura-manual-prueba.xlsx";
      document.body.append(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      rememberExport();
    } catch (failure) { setError(failure instanceof Error ? failure.message : "No se pudo descargar el Excel de prueba."); }
    finally { setLoading(false); }
  }

  return <div className="mt-4 grid gap-3">
    <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900"><strong>Solo pruebas.</strong> Usa datos ficticios. El alta se guarda únicamente en este navegador. No se asigna número ni se emite ninguna factura.</p>
    {!ready && !error ? <p role="status">Comprobando acceso…</p> : null}
    {ready && (customerForm ? <form onSubmit={saveCustomer} className="grid gap-3">
      <h4 className="font-black">Nuevo cliente de facturación</h4>
      <div className="grid gap-3 sm:grid-cols-2">
        {([["name", "Razón social", 100, true], ["nif", "NIF", 20, true], ["address", "Domicilio fiscal", 120, true], ["city", "Código postal y localidad", 80, true], ["template", "Concepto habitual", 180, false], ["payment", "Forma de pago", 120, false]] as const)
          .map(([field, label, max, required]) => <Field label={label} key={field}><input required={required} maxLength={max} className={control} value={customerForm[field]} onChange={event => setCustomerForm({ ...customerForm, [field]: event.target.value })} /></Field>)}
      </div>
      <p className="text-sm text-matica-ink/70">Si el texto debe actualizar el mes automáticamente, escribe <code>{"{periodo}"}</code> donde vaya el mes y el año.</p>
      <div className="flex flex-wrap gap-2"><button type="button" className={button} onClick={() => { setCustomerForm(null); edit(); }}>Volver a la factura</button><button type="submit" className={primary}>Guardar cliente de prueba</button></div>
    </form> : <form onSubmit={submit} className="grid gap-3">
      <div className="grid items-end gap-2 sm:grid-cols-[1fr_auto]">
        <Field label="Cliente"><select required className={control} value={customerId} onChange={e => { setCustomerId(e.target.value); setOverride(null); setTotal(""); edit(); }}>
          <option value="">Selecciona un cliente</option>
          {[...customers].sort((a, b) => a.name.localeCompare(b.name, "es")).map(c => <option value={c.id} key={c.id}>{c.name}</option>)}
        </select></Field>
        <button type="button" className={button} onClick={() => { setCustomerForm(blank); edit(); }}>Nuevo cliente</button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Fecha de emisión"><input className={control} type="date" required value={issueDate} onChange={e => { setIssueDate(e.target.value); edit(); }} /></Field>
        <Field label="Período facturado (mes)"><input className={control} type="month" value={period} onChange={e => { setPeriod(e.target.value); edit(); }} /></Field>
      </div>
      <Field label="Concepto"><input className={control} required maxLength={180} value={concept} onChange={e => { setOverride(e.target.value); edit(); }} /></Field>
      {customer && <div className="flex flex-wrap gap-2">
        {override !== null && <button type="button" className={button} onClick={() => { setOverride(null); edit(); }}>Restaurar concepto habitual</button>}
        <button type="button" className={button} disabled={!concept.trim()} onClick={saveTemplate}>Guardar como concepto habitual</button>
      </div>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Importe con IVA (€)"><input required inputMode="decimal" maxLength={12} placeholder="336,00" className={control} value={total} onChange={e => { setTotal(e.target.value); edit(); }} /></Field>
        <Field label="Tipo de IVA"><select className={control} value={vat} onChange={e => { setVat(e.target.value); edit(); }}>{["0", "4", "10", "21"].map(rate => <option key={rate} value={rate}>{rate} %</option>)}</select></Field>
      </div>
      {key && seen.includes(key) && <p role="status" className="text-sm font-bold text-amber-900">Ya preparaste una copia de prueba para este cliente y período en este navegador.</p>}
      <button type="submit" className={primary}>Ver vista previa</button>
    </form>)}
    {preview && <div tabIndex={-1} ref={previewRef} className="grid gap-2 rounded-lg border border-matica-line bg-matica-soft p-3">
      <h4 className="font-black">Factura de prueba · No emitida</h4>
      <p>{preview.customer.name} · {dateLabel(preview.issueDate)}{preview.period && ` · ${periodLabel(preview.period)}`}</p>
      <p className="break-words font-bold">{preview.concept}</p>
      <p>Base: {formatCurrency(preview.base)} · IVA: {formatCurrency(preview.tax)} · <strong>Total: {formatCurrency(preview.gross)}</strong></p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} onClick={excel} disabled={loading}>{loading ? "Preparando Excel…" : "Descargar Excel de prueba"}</button>
        <button type="button" className={button} onClick={() => { if (printPreview(preview)) rememberExport(); else setError("Permite ventanas emergentes para imprimir o guardar el PDF."); }}>Imprimir / guardar PDF</button>
      </div>
    </div>}
    {error && <p role="alert" className="text-sm font-bold text-red-700">{error}</p>}
    {notice && <p role="status" className="text-sm font-bold text-matica-green">{notice}</p>}
  </div>;
}
