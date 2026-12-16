"use client";

import { AlertCircle, BarChart3, Building2, CalendarDays, ClipboardList, Clock, Clock3, Eye, FileSpreadsheet, Loader2, Package, Printer, RefreshCw, Send, X, Utensils } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AdminGate } from "./AdminGate";
import { DailyOrdersSummary } from "./DailyOrdersSummary";
import { NewOrdersPrintBatch, printIndividualKitchenTicket } from "./NewOrdersPrintBatch";
import { ReportsPanel } from "./ReportsPanel";
import { ThermalTicket } from "./ThermalTicket";
import { hasCutlery } from "@/lib/cutlery";
import { groupDeliveryOrders, MANUAL_ORDER_STATUSES, partitionDailyOrders, type ManualOrderStatus } from "@/lib/admin-order-board";
import { formatCurrency, formatTime } from "@/lib/format";
import { summarizeDeliveryNoticeCandidates, type DeliveryNoticeSummary } from "@/lib/delivery-notice";
import {
  formatCompanyDisplayName,
  formatOrderDateTime,
  fulfillmentTypeLabel,
  isLocalOrder,
  metadataEntryValues,
  ORDER_STATUS_LABELS,
  orderCompanyInvoiceTotal,
  orderEmployeeTotal,
  orderHasDeferredMenuSelection,
  thermalTicketProducts,
  orderReference,
  requestedTimeLabel
} from "@/lib/order-ticket";
import { operationalPaymentLabel } from "@/lib/payment-display";
import type { AdminOrder, OrderStatus } from "@/lib/types";
import type { DailyOrderSummary } from "@/lib/admin-daily-summary";

const DAILY_TITLES: Record<ManualOrderStatus, string> = {
  nuevo: "Nuevos",
  preparando: "En preparación",
  cancelado: "Cancelados"
};

const HISTORY_STATUSES: OrderStatus[] = ["nuevo", "preparando", "listo", "entregado", "cancelado"];

type OrdersView = "daily" | "history";

type HistoryFilters = {
  date_from: string;
  date_to: string;
  status: string;
  customer: string;
  branch: string;
  reference: string;
};

type DeliveryNoticeAction = {
  companyId: string;
  label: string;
  pending: number;
};

const STATUS_THEME: Record<OrderStatus, { card: string; panel: string; badge: string; count: string }> = {
  pendiente_pago: {
    card: "border-l-4 border-l-matica-green",
    panel: "border-matica-line bg-matica-soft",
    badge: "bg-matica-mint text-matica-green",
    count: "bg-matica-mint text-matica-green"
  },
  nuevo: {
    card: "border-l-4 border-l-matica-green",
    panel: "border-matica-line bg-matica-soft",
    badge: "bg-matica-mint text-matica-green",
    count: "bg-matica-mint text-matica-green"
  },
  preparando: {
    card: "border-l-4 border-l-amber-500",
    panel: "border-amber-200 bg-amber-50",
    badge: "bg-amber-100 text-amber-800",
    count: "bg-amber-100 text-amber-800"
  },
  listo: {
    card: "border-l-4 border-l-emerald-600",
    panel: "border-emerald-200 bg-emerald-50",
    badge: "bg-emerald-600 text-white",
    count: "bg-emerald-600 text-white"
  },
  entregado: {
    card: "border-l-4 border-l-slate-400",
    panel: "border-slate-200 bg-slate-50",
    badge: "bg-slate-200 text-slate-700",
    count: "bg-slate-200 text-slate-700"
  },
  cancelado: {
    card: "border-l-4 border-l-red-500",
    panel: "border-red-200 bg-red-50",
    badge: "bg-red-100 text-red-700",
    count: "bg-red-100 text-red-700"
  }
};

function todayInputValue() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    day: "2-digit",
    month: "2-digit",
    timeZone: "Europe/Madrid",
    year: "numeric"
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";

  return `${get("year")}-${get("month")}-${get("day")}`;
}

function emptyHistoryFilters(): HistoryFilters {
  const today = todayInputValue();
  const [year, month] = today.split("-");

  return {
    date_from: `${year}-${month}-01`,
    date_to: today,
    status: "",
    customer: "",
    branch: "",
    reference: ""
  };
}

const DASHBOARD_LINKS = [
  {
    href: "/admin/pedidos",
    title: "Pedidos",
    description: "Operativa diaria, estados y preparación.",
    icon: ClipboardList
  },
  {
    href: "/admin/dashboard",
    title: "Dashboard",
    description: "KPIs, evolución y rankings globales.",
    icon: BarChart3
  },
  {
    href: "/admin/informes",
    title: "Informes",
    description: "Facturación, resumen y Excel por rango.",
    icon: FileSpreadsheet
  },
  {
    href: "/admin/empresas",
    title: "Empresas",
    description: "Altas, direcciones y formas de pago.",
    icon: Building2
  },
  {
    href: "/admin/configuracion",
    title: "Configuración",
    description: "Días y horario global de pedidos y entrega.",
    icon: Clock3
  },
  {
    href: "/admin/menu",
    title: "Menú del día",
    description: "4 primeros y 3 segundos para menú y medio menú.",
    icon: Utensils
  },
  {
    href: "/admin/products",
    title: "Productos",
    description: "Carta, precios, imágenes y disponibilidad.",
    icon: Package
  }
];

export function AdminDashboardClient() {
  return (
    <AdminGate title="Panel de administración" subtitle="Accesos separados para operar, facturar y mantener la carta.">
      {() => <AdminHome />}
    </AdminGate>
  );
}

export function AdminOrdersClient() {
  return (
    <AdminGate title="Pedidos" subtitle="Operativa diaria por estado, con refresco automático.">
      {(pin, clearPin) => <OrdersBoard pin={pin} clearPin={clearPin} />}
    </AdminGate>
  );
}

export function AdminReportsClient() {
  return (
    <AdminGate title="Informes" subtitle="Facturación por rango de fechas, cliente y empresa interna.">
      {(pin, clearPin) => <AdminReportsContent pin={pin} clearPin={clearPin} />}
    </AdminGate>
  );
}

function AdminReportsContent({ pin, clearPin }: { pin: string; clearPin: () => void }) {
  const headers = useMemo(() => ({ "x-admin-pin": pin }), [pin]);

  return (
    <div className="mx-auto max-w-7xl px-4 py-5 sm:px-6 lg:px-8">
      <ReportsPanel endpoint="/api/admin/orders/report" authHeaders={headers} onUnauthorized={clearPin} />
    </div>
  );
}

function AdminHome() {
  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      <div className="rounded-lg border border-matica-line bg-white p-5 shadow-sm">
        <div className="flex items-start gap-3">
          <div className="grid h-12 w-12 place-items-center rounded-lg bg-matica-mint text-matica-green">
            <CalendarDays className="h-6 w-6" />
          </div>
          <div>
            <h2 className="text-2xl font-black text-matica-ink">Elige una sección</h2>
            <p className="mt-1 max-w-3xl text-sm font-semibold leading-6 text-matica-ink/60">
              Pedidos e informes quedan separados para evitar mezclar la operativa diaria con la facturación.
            </p>
          </div>
        </div>
      </div>

      <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {DASHBOARD_LINKS.map((item) => {
          const Icon = item.icon;

          return (
            <Link
              key={item.href}
              className="matica-focus rounded-lg border border-matica-line bg-white p-5 shadow-sm transition hover:border-matica-green hover:-translate-y-0.5"
              href={item.href}
            >
              <div className="grid h-11 w-11 place-items-center rounded-lg bg-matica-mint text-matica-green">
                <Icon className="h-5 w-5" />
              </div>
              <h3 className="mt-4 text-xl font-black text-matica-ink">{item.title}</h3>
              <p className="mt-1 text-sm font-semibold leading-6 text-matica-ink/60">{item.description}</p>
            </Link>
          );
        })}
      </div>
    </div>
  );
}

function OrdersBoard({ pin, clearPin }: { pin: string; clearPin: () => void }) {
  const [orders, setOrders] = useState<AdminOrder[]>([]);
  const [dailySummary, setDailySummary] = useState<DailyOrderSummary | null>(null);
  const [view, setView] = useState<OrdersView>("daily");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [updatingId, setUpdatingId] = useState("");
  const [selectedOrder, setSelectedOrder] = useState<AdminOrder | null>(null);
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null);
  const [historyFilters, setHistoryFilters] = useState<HistoryFilters>(() => emptyHistoryFilters());
  const [historyOrders, setHistoryOrders] = useState<AdminOrder[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historySearched, setHistorySearched] = useState(false);
  const [deliveryNoticeSending, setDeliveryNoticeSending] = useState("");
  const [deliveryNoticeSummary, setDeliveryNoticeSummary] = useState<DeliveryNoticeSummary | null>(null);

  const loadOrders = useCallback(async () => {
    try {
      const response = await fetch("/api/admin/orders", {
        headers: { "x-admin-pin": pin }
      });
      const payload = await response.json();

      if (response.status === 401) {
        clearPin();
        return;
      }

      if (!response.ok) {
        setError(payload.error ?? "No se pudieron cargar los pedidos.");
        setLoading(false);
        return;
      }

      setOrders(payload.orders ?? []);
      setDailySummary(payload.dailySummary ?? null);
      setError("");
      setLoading(false);
      setLastRefresh(new Date());
    } catch {
      setError("No se pudieron cargar los pedidos. Vuelve a intentarlo en unos segundos.");
      setLoading(false);
    }
  }, [clearPin, pin]);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    const params = new URLSearchParams({ mode: "history" });

    Object.entries(historyFilters).forEach(([key, value]) => {
      if (value.trim()) {
        params.set(key, value.trim());
      }
    });

    const response = await fetch(`/api/admin/orders?${params.toString()}`, {
      headers: { "x-admin-pin": pin }
    });
    const payload = await response.json();
    setHistoryLoading(false);

    if (response.status === 401) {
      clearPin();
      return;
    }

    if (!response.ok) {
      setError(payload.error ?? "No se pudo cargar el histórico.");
      setHistorySearched(false);
      return;
    }

    setHistoryOrders(payload.orders ?? []);
    setHistorySearched(true);
    setError("");
  }, [clearPin, historyFilters, pin]);

  useEffect(() => {
    loadOrders();
    const timer = window.setInterval(loadOrders, 5000);

    return () => window.clearInterval(timer);
  }, [loadOrders]);

  async function updateStatus(orderId: string, status: OrderStatus) {
    const order = orders.find((item) => item.id === orderId) ?? historyOrders.find((item) => item.id === orderId);
    if (status === "cancelado" && order?.payment_status === "paid" && order.payment_method !== "pay_on_delivery") {
      const provider = order.payment_provider || order.payment_method?.split("_")[0];
      const gateways: Record<string, string> = { sumup: "SumUp", stripe: "Stripe" };
      const gateway = gateways[provider ?? ""] ?? "la pasarela de pago";
      if (!window.confirm(`Este pedido está pagado. Para devolver el importe, tramita el reembolso en ${gateway}. ¿Cancelar el pedido?`)) {
        return;
      }
    }
    setUpdatingId(orderId);
    const response = await fetch(`/api/admin/orders/${orderId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        "x-admin-pin": pin
      },
      body: JSON.stringify({ status })
    });
    const payload = await response.json();
    setUpdatingId("");

    if (!response.ok) {
      setError(payload.error ?? "No se pudo actualizar el pedido.");
      return;
    }

    setOrders((current) => current.map((order) => (order.id === orderId ? payload.order : order)));
    setHistoryOrders((current) => current.map((order) => (order.id === orderId ? payload.order : order)));
    setSelectedOrder((current) => (current?.id === orderId ? payload.order : current));
    await loadOrders();
  }

  const { deliveryOrders, localOrders } = useMemo(() => partitionDailyOrders(orders), [orders]);

  const groupsByStatus = useMemo(() => ({
    nuevo: groupDeliveryOrders(deliveryOrders.filter((order) => order.status === "nuevo")),
    preparando: groupDeliveryOrders(deliveryOrders.filter((order) => order.status === "preparando")),
    cancelado: groupDeliveryOrders(deliveryOrders.filter((order) => order.status === "cancelado"))
  }), [deliveryOrders]);

  const deliveryNoticeActions = useMemo(() => {
    const byCompany = new Map<string, DeliveryNoticeAction>();

    for (const order of deliveryOrders) {
      const { summary } = summarizeDeliveryNoticeCandidates([order]);

      if (!summary.eligible) {
        continue;
      }

      const current = byCompany.get(order.company_id);
      const label = order.companies?.name?.trim() || "Cliente principal";

      byCompany.set(order.company_id, {
        companyId: order.company_id,
        label: current?.label ?? label,
        pending: (current?.pending ?? 0) + summary.eligible
      });
    }

    return Array.from(byCompany.values()).sort((a, b) => a.label.localeCompare(b.label, "es"));
  }, [deliveryOrders]);

  const totalDeliveryNoticePending = useMemo(
    () => deliveryNoticeActions.reduce((total, action) => total + action.pending, 0),
    [deliveryNoticeActions]
  );

  async function sendDeliveryNotice(scope: "all" | "company", company?: DeliveryNoticeAction) {
    const pending = scope === "all" ? totalDeliveryNoticePending : company?.pending ?? 0;
    const target = scope === "all" ? "todas las empresas con pedidos pendientes" : `empresa ${company?.label ?? "seleccionada"}`;

    if (!pending) {
      return;
    }

    const confirmed = window.confirm(
      `Se enviarán emails reales de aviso de salida.\n\nÁmbito: ${target}\nPedidos afectados: ${pending}\n\n¿Continuar?`
    );

    if (!confirmed) {
      return;
    }

    const sendingKey = scope === "all" ? "all" : company?.companyId ?? "";
    setDeliveryNoticeSending(sendingKey);
    setDeliveryNoticeSummary(null);

    const response = await fetch("/api/admin/orders/delivery-notice", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-admin-pin": pin
      },
      body: JSON.stringify(scope === "all" ? { scope: "all" } : { scope: "company", company_id: company?.companyId })
    });
    const payload = await response.json().catch(() => ({}));
    setDeliveryNoticeSending("");

    if (response.status === 401) {
      clearPin();
      return;
    }

    if (payload.summary) {
      setDeliveryNoticeSummary(payload.summary);
    }

    if (!response.ok) {
      setError(payload.error ?? "No se pudieron enviar los avisos de salida.");
      return;
    }

    setError("");
    await loadOrders();
  }

  function renderDeliverySection(status: ManualOrderStatus) {
    const groups = groupsByStatus[status];
    const sectionOrders = groups.flatMap((group) => group.orders);

    return (
      <section className="rounded-lg border border-matica-line bg-white p-3 sm:p-4">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="text-lg font-black">{DAILY_TITLES[status]}</h2>
          <span className={`rounded-lg px-2 py-1 text-sm font-black ${STATUS_THEME[status].count}`}>
            {sectionOrders.length}
          </span>
        </div>
        {status === "nuevo" ? (
          <NewOrdersPrintBatch orders={sectionOrders} pin={pin} onUnauthorized={clearPin} onUpdated={loadOrders} />
        ) : null}
        {groups.map((group) => (
          <div key={group.id} className="mt-3">
            <h3 className="mb-2 text-sm font-black text-matica-green">{group.name} ({group.orders.length})</h3>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {group.orders.map((order) => (
                <OrderCard
                  key={order.id}
                  order={order}
                  updating={updatingId === order.id}
                  onStatusChange={(next) => updateStatus(order.id, next)}
                  onOpen={() => setSelectedOrder(order)}
                />
              ))}
            </div>
          </div>
        ))}
        {!groups.length ? (
          <div className="rounded-lg border border-dashed border-matica-line bg-matica-soft p-5 text-center text-sm font-bold text-matica-ink/45">
            Sin pedidos
          </div>
        ) : null}
      </section>
    );
  }

  return (
    <div className="mx-auto max-w-7xl px-4 py-5 sm:px-6 lg:px-8">
      <DailyOrdersSummary summary={dailySummary} loading={loading} visible={view === "daily"}>
        <div>
          <div className="flex items-center gap-2 text-sm font-bold text-matica-ink/60">
            <RefreshCw className="h-4 w-4 text-matica-green" />
            Refresco automático cada 5 segundos
          </div>
          {lastRefresh ? (
            <p className="mt-1 text-sm font-semibold text-matica-ink/55">Última actualización: {formatTime(lastRefresh)}</p>
          ) : null}
        </div>
        <button
          className="matica-focus flex min-h-11 items-center justify-center gap-2 rounded-lg bg-matica-green px-4 font-black text-white"
          onClick={loadOrders}
          type="button"
        >
          <RefreshCw className="h-4 w-4" />
          Actualizar
        </button>
      </DailyOrdersSummary>

      {error ? (
        <div className="mb-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-4 text-sm font-bold text-red-700">
          <AlertCircle className="mt-0.5 h-5 w-5" />
          {error}
        </div>
      ) : null}

      <div className="mb-4 flex flex-wrap gap-2">
        <button
          className={`matica-focus min-h-11 rounded-lg px-4 text-sm font-black ${
            view === "daily" ? "bg-matica-green text-white" : "border border-matica-line bg-white text-matica-ink"
          }`}
          onClick={() => setView("daily")}
          type="button"
        >
          Operativa diaria
        </button>
        <button
          className={`matica-focus min-h-11 rounded-lg px-4 text-sm font-black ${
            view === "history" ? "bg-matica-green text-white" : "border border-matica-line bg-white text-matica-ink"
          }`}
          onClick={() => setView("history")}
          type="button"
        >
          Histórico
        </button>
      </div>

      {view === "daily" && loading ? (
        <div className="grid min-h-72 place-items-center rounded-lg border border-matica-line bg-white">
          <Loader2 className="h-7 w-7 animate-spin text-matica-green" />
        </div>
      ) : null}

      {view === "daily" && !loading ? (
        <div className="space-y-5">
          <section className="rounded-lg border border-matica-line bg-white p-4 shadow-sm">
            <div className="flex flex-col gap-1">
              <h2 className="text-lg font-black text-matica-ink">Acciones de reparto</h2>
              <p className="text-sm font-semibold text-matica-ink/55">
                Envía un email a los clientes cuyos pedidos están en preparación para avisarles de que el pedido ha salido del restaurante.
              </p>
            </div>

            <div className="mt-3 flex flex-wrap gap-2">
              <button
                className="matica-focus inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-matica-green px-4 text-sm font-black text-white disabled:cursor-not-allowed disabled:opacity-50"
                disabled={!totalDeliveryNoticePending || Boolean(deliveryNoticeSending)}
                onClick={() => sendDeliveryNotice("all")}
                type="button"
              >
                {deliveryNoticeSending === "all" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                Avisar salida a todos
              </button>

              {deliveryNoticeActions.map((action) => (
                <button
                  key={action.companyId}
                  className="matica-focus inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-matica-line bg-white px-4 text-sm font-black text-matica-ink disabled:cursor-wait disabled:opacity-60"
                  disabled={Boolean(deliveryNoticeSending)}
                  onClick={() => sendDeliveryNotice("company", action)}
                  type="button"
                >
                  {deliveryNoticeSending === action.companyId ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4 text-matica-green" />}
                  {action.label}: {action.pending} pendientes
                </button>
              ))}
            </div>

            {!totalDeliveryNoticePending ? (
              <p className="mt-3 text-sm font-bold text-matica-ink/45">No hay pedidos pendientes de aviso de salida.</p>
            ) : null}

            {deliveryNoticeSummary ? (
              <div className="mt-3 grid gap-2 text-sm font-black text-matica-ink sm:grid-cols-4">
                <div className="rounded-lg bg-matica-mint px-3 py-2 text-matica-green">Avisos enviados: {deliveryNoticeSummary.sent}</div>
                <div className="rounded-lg bg-matica-soft px-3 py-2">Omitidos ya avisados: {deliveryNoticeSummary.omitted_already_notified}</div>
                <div className="rounded-lg bg-matica-soft px-3 py-2">Sin email: {deliveryNoticeSummary.omitted_no_email}</div>
                <div className="rounded-lg bg-matica-soft px-3 py-2">Errores: {deliveryNoticeSummary.errors}</div>
              </div>
            ) : null}
          </section>

          {renderDeliverySection("nuevo")}

          <section className="rounded-lg border border-matica-green/30 bg-matica-mint/40 p-3 sm:p-4">
            <div className="mb-3 flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-black text-matica-ink">Comer en el restaurante</h2>
                <p className="mt-1 text-sm font-semibold text-matica-ink/55">
                  Pedidos para comer aquí o recoger, por hora prevista de llegada.
                </p>
              </div>
              <span className="shrink-0 rounded-lg bg-matica-green px-2 py-1 text-sm font-black text-white">
                {localOrders.length}
              </span>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {localOrders.map((order) => (
                <OrderCard
                  key={order.id}
                  order={order}
                  readOnly
                  updating={false}
                  onOpen={() => setSelectedOrder(order)}
                />
              ))}
              {!localOrders.length ? (
                <div className="col-span-full rounded-lg border border-dashed border-matica-green/25 bg-white/70 p-5 text-center text-sm font-bold text-matica-ink/45">
                  Nadie ha indicado todavía que vendrá al restaurante.
                </div>
              ) : null}
            </div>
          </section>

          {renderDeliverySection("preparando")}
          {renderDeliverySection("cancelado")}
        </div>
      ) : null}

      {view === "history" ? (
        <section className="rounded-lg border border-matica-line bg-white p-4 shadow-sm">
          <div className="flex flex-col gap-1">
            <h2 className="text-xl font-black text-matica-ink">Histórico de pedidos</h2>
            <p className="text-sm font-semibold text-matica-ink/55">
              Busca entregados y pedidos antiguos sin llenar la pantalla operativa diaria.
            </p>
          </div>

          <div className="mt-4 grid gap-3 md:grid-cols-3 xl:grid-cols-6">
            <HistoryInput
              label="Fecha desde"
              type="date"
              value={historyFilters.date_from}
              onChange={(value) => setHistoryFilters((current) => ({ ...current, date_from: value }))}
            />
            <HistoryInput
              label="Fecha hasta"
              type="date"
              value={historyFilters.date_to}
              onChange={(value) => setHistoryFilters((current) => ({ ...current, date_to: value }))}
            />
            <label className="space-y-1">
              <span className="text-xs font-black uppercase text-matica-ink/45">Estado</span>
              <select
                className="matica-focus w-full rounded-lg border border-matica-line bg-white px-3 py-3 text-sm font-bold"
                value={historyFilters.status}
                onChange={(event) => setHistoryFilters((current) => ({ ...current, status: event.target.value }))}
              >
                <option value="">Todos</option>
                {HISTORY_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {ORDER_STATUS_LABELS[status]}
                  </option>
                ))}
              </select>
            </label>
            <HistoryInput
              label="Cliente"
              value={historyFilters.customer}
              onChange={(value) => setHistoryFilters((current) => ({ ...current, customer: value }))}
            />
            <HistoryInput
              label="Empresa interna"
              value={historyFilters.branch}
              onChange={(value) => setHistoryFilters((current) => ({ ...current, branch: value }))}
            />
            <HistoryInput
              label="Referencia"
              value={historyFilters.reference}
              onChange={(value) => setHistoryFilters((current) => ({ ...current, reference: value }))}
            />
          </div>

          <div className="mt-4 flex flex-wrap gap-2">
            <button
              className="matica-focus inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-matica-green px-4 text-sm font-black text-white disabled:cursor-wait disabled:opacity-60"
              onClick={loadHistory}
              disabled={historyLoading}
              type="button"
            >
              {historyLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              Buscar
            </button>
            <button
              className="matica-focus min-h-11 rounded-lg border border-matica-line bg-white px-4 text-sm font-black text-matica-ink"
              onClick={() => {
                setHistoryFilters(emptyHistoryFilters());
                setHistoryOrders([]);
                setHistorySearched(false);
              }}
              type="button"
            >
              Limpiar
            </button>
          </div>

          <div className="mt-5">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-lg font-black">Resultados</h3>
              <span className="rounded-lg bg-matica-mint px-2 py-1 text-sm font-black text-matica-green">
                {historyOrders.length}
              </span>
            </div>
            {historySearched && !historyOrders.length && !historyLoading ? (
              <div className="rounded-lg border border-dashed border-matica-line bg-matica-soft p-5 text-center text-sm font-bold text-matica-ink/45">
                No hay pedidos con esos filtros.
              </div>
            ) : null}
            {historyOrders.length ? (
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                {historyOrders.map((order) => (
                  <OrderCard
                    key={order.id}
                    order={order}
                    readOnly={isLocalOrder(order)}
                    updating={updatingId === order.id}
                    onStatusChange={(status) => updateStatus(order.id, status)}
                    onOpen={() => setSelectedOrder(order)}
                  />
                ))}
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {selectedOrder ? (
        <OrderDetailModal
          daily={view === "daily"}
          order={selectedOrder}
          updating={updatingId === selectedOrder.id}
          onClose={() => setSelectedOrder(null)}
          onStatusChange={(status) => updateStatus(selectedOrder.id, status)}
        />
      ) : null}
    </div>
  );
}

function ManualStatusOptions({ current }: { current: OrderStatus }) {
  return (
    <>
      {!MANUAL_ORDER_STATUSES.some((status) => status === current) ? (
        <option value={current} disabled>{ORDER_STATUS_LABELS[current]}</option>
      ) : null}
      {MANUAL_ORDER_STATUSES.map((status) => (
        <option key={status} value={status}>{ORDER_STATUS_LABELS[status]}</option>
      ))}
    </>
  );
}

function HistoryInput({
  label,
  onChange,
  type = "text",
  value
}: {
  label: string;
  onChange: (value: string) => void;
  type?: "date" | "text";
  value: string;
}) {
  return (
    <label className="space-y-1">
      <span className="text-xs font-black uppercase text-matica-ink/45">{label}</span>
      <input
        className="matica-focus w-full rounded-lg border border-matica-line bg-white px-3 py-3 text-sm font-bold"
        type={type}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

function OrderCard({
  order,
  readOnly = false,
  updating,
  onStatusChange,
  onOpen
}: {
  order: AdminOrder;
  readOnly?: boolean;
  updating: boolean;
  onStatusChange?: (status: OrderStatus) => void;
  onOpen: () => void;
}) {
  const branchName = formatCompanyDisplayName(order.company_branches?.name ?? "Sin empresa interna");
  const theme = STATUS_THEME[order.status] ?? STATUS_THEME.nuevo;
  const localOrder = isLocalOrder(order);
  const orderHasCutlery = localOrder && order.order_items.some((item) => hasCutlery(item.metadata));
  const { products, complements } = thermalTicketProducts(order);

  return (
    <article className={`rounded-lg border border-matica-line bg-white p-3 shadow-sm ${theme.card}`}>
      <div className={`rounded-lg border border-dashed p-3 ${theme.panel}`}>
        <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] font-black uppercase tracking-wide text-matica-ink/45">REF #{orderReference(order.id)}</p>
          <h3 className="mt-1 text-lg font-black leading-tight text-matica-ink">{order.customer_name}</h3>
          <p className="mt-1 truncate text-sm font-black text-matica-green">{branchName}</p>
        </div>
        <span className="flex shrink-0 items-center gap-1 rounded-lg bg-white px-2 py-1 text-sm font-black text-matica-ink">
          <Clock className="h-4 w-4 text-matica-green" />
          {formatTime(order.created_at)}
        </span>
      </div>

      <div className="mt-3 space-y-1 text-sm font-bold leading-5 text-matica-ink/70">
        <p>{order.customer_phone}</p>
        <p className="break-all">{order.customer_email}</p>
        <p className="font-black text-matica-ink">{operationalPaymentLabel(order)}</p>
      </div>

      {localOrder ? (
        <div className="mt-3 rounded-lg border border-matica-green/30 bg-matica-mint p-2 text-xs font-black uppercase text-matica-green">
          {fulfillmentTypeLabel(order.fulfillment_type)} · {requestedTimeLabel(order.requested_time)}
          {orderHasDeferredMenuSelection(order) ? <span className="mt-1 block">Platos al llegar</span> : null}
        </div>
      ) : null}

      {orderHasCutlery ? (
        <div className="mt-3 inline-flex rounded-lg bg-amber-100 px-3 py-1 text-xs font-black uppercase text-amber-900">
          🍴 CUBIERTOS
        </div>
      ) : null}

      <div className="my-3 border-t border-dashed border-matica-line" />

      <div className="space-y-3 font-mono text-[13px] leading-5 text-matica-ink">
        {products.map(({ item, options: entries }) => {
          return (
            <div key={item.id}>
              <div className="flex justify-between gap-3 font-black">
                <span className="min-w-0">
                  {item.quantity}x {item.name}
                </span>
                <span className="shrink-0">{formatCurrency(Number(item.total_price))}</span>
              </div>
              {entries.length ? (
                <div className="mt-2 space-y-2">
                  {entries.map((entry) => (
                    <div key={`${item.id}-${entry.key}`} className="pl-3 font-bold text-matica-ink/70">
                      <p className="font-black uppercase text-matica-ink">{entry.label}</p>
                      {metadataEntryValues(entry).map((value) => (
                        <p key={`${item.id}-${entry.key}-${value}`}>&gt; {value}</p>
                      ))}
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
        </div>
        <OrderComplements items={complements} />

      {order.notes ? (
        <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-2 text-sm font-black leading-5 text-amber-950">
          <p className="text-[11px] uppercase tracking-wide">Observaciones</p>
          <p className="mt-1">{order.notes}</p>
        </div>
      ) : null}

        <div className="my-3 border-t border-dashed border-matica-line" />

        <div className="space-y-1 text-sm font-black">
          <div className="flex justify-between gap-3">
            <span>Total empleado</span>
            <span>{formatCurrency(orderEmployeeTotal(order))}</span>
          </div>
          <div className="flex justify-between gap-3 text-matica-green">
            <span>Factura empresa</span>
            <span>{formatCurrency(orderCompanyInvoiceTotal(order))}</span>
          </div>
        </div>
      </div>

      <div className="mt-3 flex items-center justify-between gap-2">
        {readOnly ? (
          <span className="rounded-lg bg-matica-mint px-2 py-1 text-xs font-black text-matica-green">Solo registro</span>
        ) : (
          <span className={`rounded-lg px-2 py-1 text-xs font-black ${theme.badge}`}>
            {ORDER_STATUS_LABELS[order.status]}
          </span>
        )}
        <button
          className="matica-focus inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-matica-green px-3 text-sm font-black text-white"
          onClick={onOpen}
          type="button"
        >
          <Eye className="h-4 w-4" />
          Ver pedido
        </button>
      </div>

      {!readOnly && onStatusChange ? (
        <>
          <label className="mt-3 block space-y-1">
            <span className="text-xs font-black uppercase text-matica-ink/45">Estado</span>
            <select
              className="matica-focus w-full rounded-lg border border-matica-line bg-white px-3 py-3 text-sm font-black disabled:cursor-wait disabled:bg-matica-ink/10"
              value={order.status}
              disabled={updating}
              onChange={(event) => onStatusChange(event.target.value as OrderStatus)}
            >
              <ManualStatusOptions current={order.status} />
            </select>
          </label>
          {updating ? <p className="mt-2 text-xs font-bold text-matica-ink/50">Actualizando estado...</p> : null}
        </>
      ) : null}
    </article>
  );
}

function OrderDetailModal({
  daily,
  order,
  updating,
  onClose,
  onStatusChange
}: {
  daily: boolean;
  order: AdminOrder;
  updating: boolean;
  onClose: () => void;
  onStatusChange: (status: OrderStatus) => void;
}) {
  const companyName = order.companies?.name ?? "Cliente principal";
  const branchName = formatCompanyDisplayName(order.company_branches?.name ?? "Sin empresa interna");
  const localOrder = isLocalOrder(order);
  const orderHasCutlery = localOrder && order.order_items.some((item) => hasCutlery(item.metadata));
  const { products, complements } = thermalTicketProducts(order);

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-matica-ink/55 px-3 py-5 print:static print:bg-white print:p-0">
      <div className="mx-auto max-w-5xl rounded-lg bg-white shadow-2xl print:max-w-none print:rounded-none print:shadow-none">
        <div className="flex items-start justify-between gap-3 border-b border-matica-line p-4 print:hidden">
          <div>
            <p className="text-xs font-black uppercase text-matica-green">Pedido #{orderReference(order.id)}</p>
            <h2 className="text-2xl font-black text-matica-ink">{order.customer_name}</h2>
            <p className="mt-1 text-sm font-semibold text-matica-ink/55">{formatOrderDateTime(order.created_at)}</p>
          </div>
          <button
            className="matica-focus grid h-11 w-11 place-items-center rounded-lg border border-matica-line bg-white text-matica-ink"
            onClick={onClose}
            type="button"
            aria-label="Cerrar"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="grid gap-5 p-4 lg:grid-cols-[1fr_320px] print:block print:p-0">
          <div className="space-y-4 print:hidden">
            <section className="rounded-lg border border-matica-line p-4">
              <h3 className="text-lg font-black">Datos del pedido</h3>
              <div className="mt-3 grid gap-3 text-sm font-semibold text-matica-ink/70 sm:grid-cols-2">
                <InfoRow label="Referencia" value={orderReference(order.id)} />
                <InfoRow label="Fecha y hora" value={formatOrderDateTime(order.created_at)} />
                <InfoRow label="Cliente principal" value={companyName} />
                <InfoRow label="Empresa interna" value={branchName} />
                <InfoRow label="Modalidad" value={fulfillmentTypeLabel(order.fulfillment_type)} />
                {localOrder ? <InfoRow label="Hora prevista de llegada" value={requestedTimeLabel(order.requested_time)} /> : null}
                {!localOrder && order.companies?.delivery_address ? (
                  <InfoRow label="Dirección de entrega" value={order.companies.delivery_address} />
                ) : null}
                <InfoRow label="Nombre" value={order.customer_name} />
                <InfoRow label="Teléfono" value={order.customer_phone} />
                <InfoRow label="Email" value={order.customer_email} />
                <InfoRow label="Estado pago" value={operationalPaymentLabel(order)} />
              </div>
            </section>

            <section className="rounded-lg border border-matica-line p-4">
              <h3 className="text-lg font-black">Productos</h3>
              {orderHasDeferredMenuSelection(order) ? (
                <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm font-black text-amber-950">
                  PLATOS AL LLEGAR · Elegir según disponibilidad
                </div>
              ) : null}
              {orderHasCutlery ? (
                <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm font-black text-amber-950">
                  <p className="uppercase">CUBIERTOS</p>
                  <p className="mt-1">&gt; Sí</p>
                </div>
              ) : null}
              <div className="mt-3 space-y-3">
                {products.map(({ item, options }) => (
                  <div key={item.id} className="rounded-lg bg-matica-soft p-3">
                    <div className="flex justify-between gap-3 text-sm font-black">
                      <span>
                        {item.quantity}x {item.name}
                      </span>
                      <span>{formatCurrency(Number(item.total_price))}</span>
                    </div>
                    {options.length ? (
                      <div className="mt-3 space-y-3 text-sm font-semibold text-matica-ink/65">
                        {options.map((entry) => (
                          <div key={`${item.id}-${entry.key}`}>
                            <p className="font-black uppercase text-matica-ink">{entry.label}</p>
                            <div className="mt-1 space-y-1">
                              {metadataEntryValues(entry).map((value) => (
                                <p key={`${item.id}-${entry.key}-${value}`}>&gt; {value}</p>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
              <OrderComplements items={complements} />
            </section>

            {order.notes ? (
              <section className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-amber-950">
                <h3 className="text-lg font-black">Observaciones</h3>
                <p className="mt-2 text-sm font-bold leading-6">{order.notes}</p>
              </section>
            ) : null}
          </div>

          <aside className="space-y-4 print:hidden">
            <section className="rounded-lg border border-matica-line p-4">
              <h3 className="text-lg font-black">Importes</h3>
              <div className="mt-3 space-y-2 text-sm font-bold">
                <TotalRow label="Subtotal" value={Number(order.subtotal)} />
                <TotalRow label="Subvención" value={-Number(order.subsidy_total)} highlight />
                <TotalRow label="Factura empresa" value={orderCompanyInvoiceTotal(order)} />
                <TotalRow label="Total empleado" value={orderEmployeeTotal(order)} strong />
              </div>
            </section>

            {!localOrder ? (
              <section className="rounded-lg border border-matica-line p-4">
                <label className="block space-y-1">
                  <span className="text-xs font-black uppercase text-matica-ink/45">Estado actual</span>
                  <select
                    className="matica-focus w-full rounded-lg border border-matica-line bg-white px-3 py-3 text-sm font-black disabled:cursor-wait disabled:bg-matica-ink/10"
                    value={order.status}
                    disabled={updating}
                    onChange={(event) => onStatusChange(event.target.value as OrderStatus)}
                  >
                    <ManualStatusOptions current={order.status} />
                  </select>
                </label>
              </section>
            ) : null}

            <div className="flex flex-col gap-2">
              <button
                className="matica-focus flex min-h-12 items-center justify-center gap-2 rounded-lg bg-matica-green px-4 font-black text-white"
                onClick={() => printIndividualKitchenTicket(order, daily)}
                type="button"
              >
                <Printer className="h-5 w-5" />
                Imprimir ticket
              </button>
              <button
                className="matica-focus flex min-h-12 items-center justify-center rounded-lg border border-matica-line bg-white px-4 font-black text-matica-ink"
                onClick={onClose}
                type="button"
              >
                Cerrar
              </button>
            </div>
          </aside>

          <ThermalTicket order={order} />
        </div>
      </div>
    </div>
  );
}

function OrderComplements({ items }: { items: ReturnType<typeof thermalTicketProducts>["complements"] }) {
  if (!items.length) return null;
  return (
    <section aria-label="Complementos" className="mt-3 rounded-lg border-2 border-matica-green/35 bg-white p-3 text-matica-ink">
      <h4 className="text-xs font-black uppercase tracking-wide text-matica-green">Complementos</h4>
      <ul className="mt-1 divide-y divide-matica-line text-base font-black leading-snug">
        {items.map(({ name, quantity, group }) => (
          <li key={`${group}-${name}`} className="py-1">{quantity > 1 ? `${quantity}x ` : ""}{name}</li>
        ))}
      </ul>
    </section>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs font-black uppercase text-matica-ink/45">{label}</p>
      <p className="break-words font-black text-matica-ink">{value}</p>
    </div>
  );
}

function TotalRow({ label, value, highlight = false, strong = false }: { label: string; value: number; highlight?: boolean; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-3 ${strong ? "border-t border-matica-line pt-2 text-base font-black" : ""} ${highlight ? "text-matica-green" : ""}`}>
      <span>{label}</span>
      <span>{formatCurrency(value)}</span>
    </div>
  );
}
