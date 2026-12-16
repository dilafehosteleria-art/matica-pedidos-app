"use client";

import { InvoicePaymentField } from "./InvoicePaymentField";
import { getSantanderIban, invoicePaymentText, type InvoicePaymentMethod } from "@/lib/invoice-payment";
import { INVOICE_COMMENT_MAX } from "@/lib/manual-invoice";
import { InvoiceRegister } from "./InvoiceRegister";
import type {RegisterDraft} from "@/lib/register-drafts";
import type { Register } from "@/lib/invoice-register";
import { AlertCircle, Download, FileText, Loader2, ReceiptText, RefreshCw, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { formatCurrency } from "@/lib/format";
import type { OrderStatus } from "@/lib/types";
import { ManualInvoicePanel } from "./ManualInvoicePanel";

const STATUS_OPTIONS: { status: OrderStatus; label: string }[] = [
  { status: "nuevo", label: "Nuevo" },
  { status: "preparando", label: "En preparación" },
  { status: "listo", label: "Listo" },
  { status: "entregado", label: "Entregado" },
];

type BillingType = "all" | "subsidized" | "non_subsidized" | "company_billed" | "employee_billed";

const BILLING_TYPE_OPTIONS: { value: BillingType; label: string }[] = [
  { value: "all", label: "Todos los pedidos" },
  { value: "subsidized", label: "Solo pedidos subvencionados" },
  { value: "non_subsidized", label: "Solo pedidos no subvencionados" },
  { value: "company_billed", label: "Con importe a facturar a empresa" },
  { value: "employee_billed", label: "Con importe a cobrar al empleado" }
];

const EMPTY_REPORT_FILTERS = {
  date_from: "",
  date_to: "",
  company_id: "",
  company_branch_id: "",
  status: "",
  payment_method: "",
  payment_status: "",
  billing_type: "all" as BillingType,
  only_company_billable: false,
  exclude_cancelled: true
};

type ReportFilters = typeof EMPTY_REPORT_FILTERS;

type ReportOptionCompany = {
  id: string;
  name: string;
  slug?: string;
  billing_type?: "employee" | "subsidized" | "company";
  allow_pay_on_delivery?: boolean;
  allow_card_payment?: boolean;
};

type ReportOptionBranch = {
  id: string;
  company_id: string;
  name: string;
};

type ReportSummary = {
  orderCount: number;
  subtotal: number;
  subsidyTotal: number;
  employeeTotal: number;
  companyInvoiceTotal: number;
  menuCount: number;
  halfMenuCount: number;
  subsidizedAmountTotal: number;
};

type ReportSummaryRow = ReportSummary & {
  key: string;
  companyName: string;
  branchName: string;
};

type ReportSummaryResponse = {
  summary: ReportSummary;
  byBranch: ReportSummaryRow[];
  previewOrders: {
    id: string;
    created_at: string;
    customer_name: string;
    company_name: string;
    branch_name: string;
    status: OrderStatus;
    subtotal: number;
    subsidy_total: number;
    total: number;
  }[];
};

type ReportOptionsResponse = {
  companies: ReportOptionCompany[];
  branches: ReportOptionBranch[];
  defaults: {
    dateFrom: string;
    dateTo: string;
    billingType: BillingType;
    excludeCancelled: boolean;
  };
  statuses: OrderStatus[];
};

type ReportsPanelProps = {
  endpoint: string;
  authHeaders: Record<string, string>;
  onUnauthorized: () => void;
  showCompanyFilter?: boolean;
  showAdminActions?: boolean;
  intro?: string;
};

function buildReportParams(filters: ReportFilters, mode: "summary" | "xlsx" | "short_xlsx" | "invoices_xlsx" | "invoices_pdf") {
  const params = new URLSearchParams({
    mode,
    date_from: filters.date_from,
    date_to: filters.date_to,
    billing_type: filters.billing_type,
    only_company_billable: String(filters.only_company_billable),
    exclude_cancelled: String(filters.exclude_cancelled)
  });

  if (filters.company_id) {
    params.set("company_id", filters.company_id);
  }

  if (filters.company_branch_id) {
    params.set("company_branch_id", filters.company_branch_id);
  }

  if (filters.status) {
    params.set("status", filters.status);
  }

  if (filters.payment_method) {
    params.set("payment_method", filters.payment_method);
  }

  if (filters.payment_status) {
    params.set("payment_status", filters.payment_status);
  }

  return params;
}

function reportUrl(endpoint: string, params: URLSearchParams) {
  const url = new URL(endpoint, window.location.origin);

  params.forEach((value, key) => {
    url.searchParams.set(key, value);
  });

  return `${url.pathname}${url.search}`;
}

function filenameFromDisposition(disposition: string | null) {
  const match = disposition?.match(/filename="?([^"]+)"?/);

  return match?.[1] ?? `informe-${new Date().toISOString().slice(0, 10)}.xlsx`;
}

function companyDefaultBillingType(company?: ReportOptionCompany | null): BillingType {
  if (company?.allow_pay_on_delivery && company.allow_card_payment) {
    return "all";
  }

  return company?.billing_type === "subsidized"
    ? "subsidized"
    : company?.billing_type === "company"
      ? "company_billed"
      : "all";
}

function billingSummaryLabels(type: BillingType) {
  if (type === "subsidized") {
    return {
      orders: "Pedidos subvencionados",
      subtotal: "Subtotal subvencionables"
    };
  }

  if (type === "non_subsidized") {
    return {
      orders: "Pedidos no subvencionados",
      subtotal: "Subtotal no subvencionado"
    };
  }

  if (type === "company_billed") {
    return { orders: "Pedidos facturables a empresa", subtotal: "Subtotal facturable" };
  }

  if (type === "employee_billed") {
    return { orders: "Pedidos cobrados a empleados", subtotal: "Subtotal" };
  }

  return {
    orders: "Pedidos",
    subtotal: "Subtotal"
  };
}

export function ReportsPanel({
  endpoint,
  authHeaders,
  onUnauthorized,
  showCompanyFilter = true,
  showAdminActions = true,
  intro = "Filtra los pedidos por rango, cliente, empresa interna y estado antes de descargar el Excel de facturación."
}: ReportsPanelProps) {
  const [reportOptions, setReportOptions] = useState<ReportOptionsResponse>({
    companies: [],
    branches: [],
    defaults: { dateFrom: "", dateTo: "", billingType: "all", excludeCancelled: true },
    statuses: []
  });
  const [reportFilters, setReportFilters] = useState<ReportFilters>(EMPTY_REPORT_FILTERS);
  const [reportSummary, setReportSummary] = useState<ReportSummaryResponse | null>(null);
  const [loadingOptions, setLoadingOptions] = useState(true);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportDownloading, setReportDownloading] = useState(false);
  const [shortReportDownloading, setShortReportDownloading] = useState(false);
  const [invoiceDownloading, setInvoiceDownloading] = useState(false);
  const [invoiceModalOpen, setInvoiceModalOpen] = useState(false);
  const [invoiceMode, setInvoiceMode] = useState<"orders" | "manual" | "register">("orders");
  const [register,setRegister]=useState<Register|null>(null);
  const [draftsKey,setDraftsKey]=useState<CryptoKey|null>(null);
  const [registerDraft,setRegisterDraft]=useState<RegisterDraft|null>(null);
  const allowManual = showAdminActions && process.env.NEXT_PUBLIC_MANUAL_INVOICE_PREVIEW === "1";
  const [invoiceDate, setInvoiceDate] = useState("");
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceComment,setInvoiceComment]=useState("");
  const [orderInvoicePayment,setOrderInvoicePayment]=useState<InvoicePaymentMethod>("transfer");
  const invoiceIban=getSantanderIban(register?.customers??[]);
  const orderPaymentLabel=invoicePaymentText(orderInvoicePayment,invoiceIban);
  const [error, setError] = useState("");

  const loadReportOptions = useCallback(async () => {
    setLoadingOptions(true);
    const response = await fetch(reportUrl(endpoint, new URLSearchParams({ mode: "options" })), {
      headers: authHeaders
    });
    const payload = await response.json();

    if (response.status === 401) {
      onUnauthorized();
      return;
    }

    if (!response.ok) {
      setError(payload.error ?? "No se pudieron cargar los filtros de informes.");
      setLoadingOptions(false);
      return;
    }

    setReportOptions(payload);
    setReportFilters((current) => ({
      ...current,
      date_from: current.date_from || payload.defaults?.dateFrom || "",
      date_to: current.date_to || payload.defaults?.dateTo || "",
      company_id: showCompanyFilter ? current.company_id : payload.companies?.[0]?.id ?? "",
      billing_type:
        current.billing_type === EMPTY_REPORT_FILTERS.billing_type
          ? payload.defaults?.billingType || current.billing_type
          : current.billing_type,
      exclude_cancelled: payload.defaults?.excludeCancelled ?? true
    }));
    setError("");
    setLoadingOptions(false);
  }, [authHeaders, endpoint, onUnauthorized, showCompanyFilter]);

  useEffect(() => {
    loadReportOptions();
  }, [loadReportOptions]);

  function updateReportFilter<Key extends keyof ReportFilters>(key: Key, value: ReportFilters[Key]) {
    setReportFilters((current) => {
      const next = { ...current, [key]: value };

      if (key === "company_id") {
        const selectedCompanyId = typeof value === "string" ? value : "";
        next.company_branch_id = "";
        next.billing_type = companyDefaultBillingType(
          reportOptions.companies.find((company) => company.id === selectedCompanyId)
        );
      }

      return next;
    });
    setReportSummary(null);
  }

  async function previewReport() {
    setReportLoading(true);
    const response = await fetch(reportUrl(endpoint, buildReportParams(reportFilters, "summary")), {
      headers: authHeaders
    });

    if (response.status === 401) {
      setReportLoading(false);
      onUnauthorized();
      return;
    }

    const payload = await response.json();

    if (!response.ok) {
      setError(payload.error ?? "No se pudo generar el resumen del informe.");
      setReportLoading(false);
      return;
    }

    setReportSummary(payload);
    setError("");
    setReportLoading(false);
  }

  async function downloadBlob(params: URLSearchParams, fallbackError: string, extraHeaders:Record<string,string>={}) {
    const response = await fetch(reportUrl(endpoint, params), {
      headers: {...authHeaders,...extraHeaders}
    });

    if (response.status === 401) {
      onUnauthorized();
      return false;
    }

    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      setError(payload.error ?? fallbackError);
      return false;
    }

    const blob = await response.blob();
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement("a");

    link.href = url;
    link.download = filenameFromDisposition(response.headers.get("Content-Disposition"));
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.URL.revokeObjectURL(url);
    setError("");
    return true;
  }

  async function downloadReport() {
    setReportDownloading(true);
    await downloadBlob(buildReportParams(reportFilters, "xlsx"), "No se pudo descargar el informe.");
    setReportDownloading(false);
  }

  async function downloadShortReport() {
    setShortReportDownloading(true);
    await downloadBlob(buildReportParams(reportFilters, "short_xlsx"), "No se pudo descargar el informe abreviado.");
    setShortReportDownloading(false);
  }

  async function downloadInvoices(format:"xlsx"|"pdf"="xlsx") {
    if (!invoiceDate || !invoiceNumber.trim()) {
      setError("Indica fecha y numero de factura.");
      return;
    }

    setInvoiceDownloading(true);
    const params = buildReportParams(reportFilters, format === "pdf" ? "invoices_pdf" : "invoices_xlsx");

    params.set("invoice_date", invoiceDate);
    params.set("invoice_number", invoiceNumber.trim());
    const ok = await downloadBlob(params, "No se pudieron generar las facturas.", {
      ...(invoiceComment.trim()?{"x-invoice-comment":encodeURIComponent(invoiceComment)}:{}),
      ...(allowManual?{"x-invoice-payment":encodeURIComponent(orderPaymentLabel)}:{})
    });
    setInvoiceDownloading(false);

    if (ok) {
      setInvoiceModalOpen(false);
    }
  }

  async function bureauDemo(){
    const r=await fetch("/api/admin/orders/report?mode=bureau_pdf_demo",{method:"POST",headers:{...authHeaders,"Content-Type":"application/json"},body:JSON.stringify({comment:invoiceComment,payment:orderPaymentLabel})}).catch(()=>null);
    if(!r?.ok){setError("No se pudo descargar la muestra de Bureau Veritas.");return;}
    const link=document.createElement("a"),url=URL.createObjectURL(await r.blob());
    link.href=url;link.download="Factura-Bureau-Veritas-prueba.pdf";link.click();setTimeout(()=>URL.revokeObjectURL(url),1500);
  }

  const reportBranches = useMemo(
    () => reportOptions.branches.filter((branch) => !reportFilters.company_id || branch.company_id === reportFilters.company_id),
    [reportFilters.company_id, reportOptions.branches]
  );
  const reportCanRun = Boolean(reportFilters.date_from && reportFilters.date_to);
  const selectedCompany = reportOptions.companies.find((company) => company.id === reportFilters.company_id) ?? reportOptions.companies[0];
  const summaryLabels = billingSummaryLabels(reportFilters.billing_type);

  return (
    <section className="rounded-lg border border-matica-line bg-white p-4 shadow-sm">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-2xl font-black text-matica-ink">Informes</h2>
          <p className="mt-1 max-w-3xl text-sm font-semibold leading-6 text-matica-ink/60">{intro}</p>
        </div>
        <span className="w-fit rounded-lg bg-matica-mint px-3 py-1 text-xs font-black uppercase text-matica-green">
          Excel .xlsx
        </span>
      </div>

      {error ? (
        <div className="mt-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-4 text-sm font-bold text-red-700">
          <AlertCircle className="mt-0.5 h-5 w-5" />
          {error}
        </div>
      ) : null}

      <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        <label className="space-y-1">
          <span className="text-xs font-black uppercase text-matica-ink/45">Fecha desde</span>
          <input
            className="matica-focus min-h-11 w-full rounded-lg border border-matica-line bg-white px-3 text-sm font-bold text-matica-ink"
            type="date"
            value={reportFilters.date_from}
            onChange={(event) => updateReportFilter("date_from", event.target.value)}
            disabled={loadingOptions}
          />
        </label>
        <label className="space-y-1">
          <span className="text-xs font-black uppercase text-matica-ink/45">Fecha hasta</span>
          <input
            className="matica-focus min-h-11 w-full rounded-lg border border-matica-line bg-white px-3 text-sm font-bold text-matica-ink"
            type="date"
            value={reportFilters.date_to}
            onChange={(event) => updateReportFilter("date_to", event.target.value)}
            disabled={loadingOptions}
          />
        </label>
        {showCompanyFilter ? (
          <label className="space-y-1">
            <span className="text-xs font-black uppercase text-matica-ink/45">Cliente principal</span>
            <select
              className="matica-focus min-h-11 w-full rounded-lg border border-matica-line bg-white px-3 text-sm font-bold text-matica-ink"
              value={reportFilters.company_id}
              onChange={(event) => updateReportFilter("company_id", event.target.value)}
              disabled={loadingOptions}
            >
              <option value="">Todos los clientes</option>
              {reportOptions.companies.map((company) => (
                <option key={company.id} value={company.id}>
                  {company.name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <div className="space-y-1">
            <span className="text-xs font-black uppercase text-matica-ink/45">Cliente principal</span>
            <div className="flex min-h-11 items-center rounded-lg border border-matica-line bg-matica-soft px-3 text-sm font-black text-matica-ink">
              {selectedCompany?.name ?? "Cliente"}
            </div>
          </div>
        )}
        <label className="space-y-1">
          <span className="text-xs font-black uppercase text-matica-ink/45">Empresa interna</span>
          <select
            className="matica-focus min-h-11 w-full rounded-lg border border-matica-line bg-white px-3 text-sm font-bold text-matica-ink"
            value={reportFilters.company_branch_id}
            onChange={(event) => updateReportFilter("company_branch_id", event.target.value)}
            disabled={loadingOptions}
          >
            <option value="">Todas las empresas internas</option>
            {reportBranches.map((branch) => (
              <option key={branch.id} value={branch.id}>
                {branch.name}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1">
          <span className="text-xs font-black uppercase text-matica-ink/45">Estado del pedido</span>
          <select
            className="matica-focus min-h-11 w-full rounded-lg border border-matica-line bg-white px-3 text-sm font-bold text-matica-ink"
            value={reportFilters.status}
            onChange={(event) => updateReportFilter("status", event.target.value)}
            disabled={loadingOptions}
          >
            <option value="">Todos los estados</option>
            {STATUS_OPTIONS.map((option) => (
              <option key={option.status} value={option.status}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1">
          <span className="text-xs font-black uppercase text-matica-ink/45">Tipo de facturación</span>
          <select
            className="matica-focus min-h-11 w-full rounded-lg border border-matica-line bg-white px-3 text-sm font-bold text-matica-ink"
            value={reportFilters.billing_type}
            onChange={(event) => updateReportFilter("billing_type", event.target.value as BillingType)}
            disabled={loadingOptions}
          >
            {BILLING_TYPE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1">
          <span className="text-xs font-black uppercase text-matica-ink/45">Método de pago</span>
          <select
            className="matica-focus min-h-11 w-full rounded-lg border border-matica-line bg-white px-3 text-sm font-bold text-matica-ink"
            value={reportFilters.payment_method}
            onChange={(event) => updateReportFilter("payment_method", event.target.value)}
            disabled={loadingOptions}
          >
            <option value="">Todos</option>
            <option value="stripe_card">Stripe</option>
            <option value="sumup_card">SumUp</option>
            <option value="pay_on_delivery">Pago empresa / entrega</option>
          </select>
        </label>
        <label className="space-y-1">
          <span className="text-xs font-black uppercase text-matica-ink/45">Estado de pago</span>
          <select
            className="matica-focus min-h-11 w-full rounded-lg border border-matica-line bg-white px-3 text-sm font-bold text-matica-ink"
            value={reportFilters.payment_status}
            onChange={(event) => updateReportFilter("payment_status", event.target.value)}
            disabled={loadingOptions}
          >
            <option value="">Todos</option>
            <option value="pending">Pendiente</option>
            <option value="paid">Pagado</option>
            <option value="failed">Fallido</option>
            <option value="cancelled">Cancelado</option>
          </select>
        </label>
      </div>

      <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-2">
          <label className="flex items-center gap-2 text-sm font-bold text-matica-ink/65">
            <input
              className="h-4 w-4 accent-matica-green"
              type="checkbox"
              checked={reportFilters.exclude_cancelled}
              onChange={(event) => updateReportFilter("exclude_cancelled", event.target.checked)}
              disabled={Boolean(reportFilters.status) || loadingOptions}
            />
            Excluir cancelados para facturación
          </label>
          <label className="flex items-center gap-2 text-sm font-bold text-matica-ink/65">
            <input
              className="h-4 w-4 accent-matica-green"
              type="checkbox"
              checked={reportFilters.only_company_billable}
              onChange={(event) => updateReportFilter("only_company_billable", event.target.checked)}
              disabled={loadingOptions}
            />
            Solo facturable a empresa
          </label>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <button
            className="matica-focus flex min-h-11 items-center justify-center gap-2 rounded-lg border border-matica-line bg-white px-4 font-black text-matica-ink disabled:cursor-not-allowed disabled:opacity-60"
            onClick={previewReport}
            disabled={!reportCanRun || reportLoading || loadingOptions}
            type="button"
          >
            {reportLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4 text-matica-green" />}
            Ver resumen
          </button>
          <button
            className="matica-focus flex min-h-11 items-center justify-center gap-2 rounded-lg bg-matica-green px-4 font-black text-white disabled:cursor-not-allowed disabled:opacity-60"
            onClick={downloadReport}
            disabled={!reportCanRun || reportDownloading || loadingOptions}
            type="button"
          >
            {reportDownloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            Descargar Excel
          </button>
          {showAdminActions ? (
            <>
              <button
                className="matica-focus flex min-h-11 items-center justify-center gap-2 rounded-lg border border-matica-line bg-white px-4 font-black text-matica-ink disabled:cursor-not-allowed disabled:opacity-60"
                onClick={downloadShortReport}
                disabled={!reportCanRun || shortReportDownloading || loadingOptions}
                type="button"
              >
                {shortReportDownloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4 text-matica-green" />}
                Descargar informe abreviado
              </button>
              <button
                className="matica-focus flex min-h-11 items-center justify-center gap-2 rounded-lg border border-matica-green bg-matica-mint px-4 font-black text-matica-green disabled:cursor-not-allowed disabled:opacity-60"
                onClick={() => { setInvoiceMode("orders"); setInvoiceComment(""); setOrderInvoicePayment("transfer"); setInvoiceModalOpen(true); }}
                disabled={!allowManual && (!reportCanRun || loadingOptions)}
                type="button"
              >
                <ReceiptText className="h-4 w-4" />
                Generar facturas
              </button>
            </>
          ) : null}
        </div>
      </div>

      {reportFilters.status ? (
        <p className="mt-2 text-xs font-bold text-matica-ink/45">
          Al filtrar por estado se respeta exactamente el estado elegido, incluidos los cancelados si se seleccionan.
        </p>
      ) : null}

      {reportSummary ? (
        <div className="mt-5 space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <SummaryMetric label={summaryLabels.orders} value={String(reportSummary.summary.orderCount)} />
            <SummaryMetric label={summaryLabels.subtotal} value={formatCurrency(reportSummary.summary.subtotal)} />
            <SummaryMetric label="Total subvención empresa" value={formatCurrency(reportSummary.summary.subsidyTotal)} highlight />
            <SummaryMetric label="Total a cobrar empleados" value={formatCurrency(reportSummary.summary.employeeTotal)} />
          </div>

          <div className="overflow-x-auto rounded-lg border border-matica-line">
            <table className="min-w-full divide-y divide-matica-line text-sm">
              <thead className="bg-matica-soft text-left text-xs font-black uppercase text-matica-ink/45">
                <tr>
                  <th className="px-3 py-2">Cliente principal</th>
                  <th className="px-3 py-2">Empresa interna</th>
                  <th className="px-3 py-2 text-right">Pedidos</th>
                  <th className="px-3 py-2 text-right">Nº menús</th>
                  <th className="px-3 py-2 text-right">Nº medios menús</th>
                  <th className="px-3 py-2 text-right">Subtotal</th>
                  <th className="px-3 py-2 text-right">Subvención</th>
                  <th className="px-3 py-2 text-right">Importe subvencionado</th>
                  <th className="px-3 py-2 text-right">Cobra empleado</th>
                  <th className="px-3 py-2 text-right">Factura empresa</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-matica-line bg-white">
                {reportSummary.byBranch.map((row) => (
                  <tr key={row.key}>
                    <td className="px-3 py-2 font-bold">{row.companyName}</td>
                    <td className="px-3 py-2 font-bold text-matica-green">{row.branchName}</td>
                    <td className="px-3 py-2 text-right font-bold">{row.orderCount}</td>
                    <td className="px-3 py-2 text-right font-semibold">{row.menuCount}</td>
                    <td className="px-3 py-2 text-right font-semibold">{row.halfMenuCount}</td>
                    <td className="px-3 py-2 text-right font-semibold">{formatCurrency(row.subtotal)}</td>
                    <td className="px-3 py-2 text-right font-semibold">{formatCurrency(row.subsidyTotal)}</td>
                    <td className="px-3 py-2 text-right font-semibold">{formatCurrency(row.subsidizedAmountTotal)}</td>
                    <td className="px-3 py-2 text-right font-semibold">{formatCurrency(row.employeeTotal)}</td>
                    <td className="px-3 py-2 text-right font-semibold">{formatCurrency(row.companyInvoiceTotal)}</td>
                  </tr>
                ))}
                {!reportSummary.byBranch.length ? (
                  <tr>
                    <td className="px-3 py-6 text-center font-bold text-matica-ink/45" colSpan={10}>
                      No hay pedidos con estos filtros.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {invoiceModalOpen ? (
        <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-matica-ink/50 px-4 py-4">
          <div role="dialog" aria-modal="true" aria-labelledby="invoice-modal-title" onKeyDown={e => { if (e.key === "Escape") setInvoiceModalOpen(false); }} className={`w-full rounded-lg bg-white p-5 shadow-2xl ${invoiceMode === "register" ? "max-w-5xl" : invoiceMode === "manual" ? "max-w-2xl" : "max-w-md"}`}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 id="invoice-modal-title" className="text-xl font-black text-matica-ink">Generar facturas</h3>
                <p className="mt-1 text-sm font-semibold text-matica-ink/55">{invoiceMode === "orders" ? "Usa los filtros actuales del informe." : invoiceMode === "manual" ? "Para servicios que no vienen de los pedidos B2B." : "Consulta la relación importada de Dropbox."}</p>
              </div>
              <button
                className="matica-focus grid h-10 w-10 place-items-center rounded-lg border border-matica-line bg-white"
                type="button"
                onClick={() => setInvoiceModalOpen(false)}
                aria-label="Cerrar"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            {allowManual && <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Tipo de factura">
              <button type="button" aria-pressed={invoiceMode === "orders"} onClick={() => setInvoiceMode("orders")} className="min-h-11 rounded-lg border border-matica-line px-3 text-sm font-bold aria-pressed:bg-matica-mint">Desde pedidos</button>
              <button type="button" aria-pressed={invoiceMode === "manual"} onClick={() => {setRegisterDraft(null);setInvoiceMode("manual");}} className="min-h-11 rounded-lg border border-matica-line px-3 text-sm font-bold aria-pressed:bg-matica-mint">Factura manual</button>
              <button type="button" aria-pressed={invoiceMode === "register"} onClick={() => setInvoiceMode("register")} className="min-h-11 rounded-lg border border-matica-line px-3 text-sm font-bold aria-pressed:bg-matica-mint">Registro 2026</button>
            </div>}
            {allowManual && invoiceMode === "register" ? <InvoiceRegister headers={authHeaders} data={register} setData={setRegister} draftsKey={draftsKey} setDraftsKey={setDraftsKey} onDraft={d=>{setRegisterDraft(d);setInvoiceMode("manual");}} /> : allowManual && invoiceMode === "manual" ? <ManualInvoicePanel key={registerDraft?.row.number??"manual-new"} authHeaders={authHeaders} imported={register?.customers} draft={registerDraft} draftsKey={draftsKey} onBack={()=>{setRegisterDraft(null);setInvoiceMode("register");}} /> : <>
            <div className="mt-4 grid gap-3">
              <label className="space-y-1">
                <span className="text-xs font-black uppercase text-matica-ink/45">Fecha de factura</span>
                <input
                  className="matica-focus min-h-11 w-full rounded-lg border border-matica-line bg-white px-3 text-sm font-bold text-matica-ink"
                  type="date"
                  value={invoiceDate}
                  onChange={(event) => setInvoiceDate(event.target.value)}
                />
              </label>
              <label className="space-y-1">
                <span className="text-xs font-black uppercase text-matica-ink/45">Numero de factura</span>
                <input
                  className="matica-focus min-h-11 w-full rounded-lg border border-matica-line bg-white px-3 text-sm font-bold text-matica-ink"
                  value={invoiceNumber}
                  onChange={(event) => setInvoiceNumber(event.target.value)}
                />
              </label>
            </div>
            {allowManual && <div className="mt-3"><InvoicePaymentField method={orderInvoicePayment} iban={invoiceIban} onChange={setOrderInvoicePayment}/></div>}
            {allowManual && <label className="mt-3 grid gap-1 text-sm font-bold">Comentarios (opcional)<textarea className="w-full rounded-lg border border-matica-line px-3 py-2" rows={2} maxLength={INVOICE_COMMENT_MAX} value={invoiceComment} onChange={e=>setInvoiceComment(e.target.value)} /></label>}
            <div className="mt-5 flex justify-end gap-2">
              <button
                className="matica-focus min-h-11 rounded-lg border border-matica-line bg-white px-4 text-sm font-black text-matica-ink"
                type="button"
                onClick={() => setInvoiceModalOpen(false)}
              >
                Cancelar
              </button>
              <button
                className="matica-focus inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-matica-green px-4 text-sm font-black text-white disabled:cursor-not-allowed disabled:opacity-60"
                type="button"
                disabled={invoiceDownloading || !reportCanRun || loadingOptions}
                onClick={()=>downloadInvoices()}
              >
                {invoiceDownloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                Descargar Excel
              </button>
              {allowManual && <button type="button" disabled={invoiceDownloading || !reportCanRun || loadingOptions} className="min-h-11 rounded-lg border border-matica-line px-3 text-sm font-bold disabled:opacity-50" onClick={()=>downloadInvoices("pdf")}>PDF Bureau Veritas</button>}
            </div>
            {allowManual && <button type="button" className="mt-3 min-h-11 rounded-lg border border-matica-line px-3 text-sm font-bold" onClick={bureauDemo}>Ver muestra Bureau Veritas (datos de prueba)</button>}
            </>}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function SummaryMetric({ label, value, highlight = false }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className="rounded-lg bg-matica-soft p-3">
      <p className="text-xs font-black uppercase text-matica-ink/45">{label}</p>
      <p className={`mt-1 text-xl font-black ${highlight ? "text-matica-green" : "text-matica-ink"}`}>{value}</p>
    </div>
  );
}
