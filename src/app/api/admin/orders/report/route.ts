import { createDecipheriv, createHash } from "node:crypto";
import { buildInvoicePdf, type InvoiceDocument } from "@/lib/invoice-document";
import { parseRegister, registerTotals } from "@/lib/invoice-register";
import { parseInvoice, parseInvoiceComment, periodLabel } from "@/lib/manual-invoice";
import { deflateRawSync, gunzipSync } from "node:zlib";
import { NextRequest, NextResponse } from "next/server";
import { operationalPaymentLabel, paymentMethodLabel, paymentStatusLabel } from "@/lib/payment-display";
import { formatOrderMetadataForReport } from "@/lib/order-metadata";
import { orderCompanyInvoiceTotal, orderEmployeeTotal } from "@/lib/order-ticket";
import { isBillableOrder } from "@/lib/order-validity";
import {
  buildInvoiceRecipientGroups,
  isBureauVeritasInvoiceCandidate,
  type InvoiceBranch
} from "@/lib/invoice-consolidation";
import { getSupabaseAdminClient } from "@/lib/supabase/server";
import type { AdminOrder, CompanyBranch, OrderStatus, Company } from "@/lib/types";
import { buildStyledWorksheetXml } from "@/lib/xlsx-worksheet";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const TIME_ZONE = "Europe/Madrid";
const VALID_STATUSES: OrderStatus[] = ["nuevo", "preparando", "listo", "entregado"];

const DETAIL_HEADERS = [
  "Fecha",
  "Pedido",
  "Cliente principal",
  "Empresa interna",
  "Nombre",
  "Email",
  "Telefono",
  "Estado",
  "Metodo de pago",
  "Estado de pago",
  "Tipo facturación",
  "Producto",
  "Detalles",
  "Cantidad",
  "Precio unidad",
  "Subvencion linea",
  "Total linea",
  "Subtotal facturable",
  "Subvención facturable",
  "Total cobrar empleado",
  "Total facturar empresa",
  "Observaciones"
];

const SUMMARY_HEADERS = [
  "Cliente principal",
  "Empresa interna",
  "Numero pedidos",
  "Nº menus",
  "Nº medios menus",
  "Subtotal acumulado",
  "Subvencion acumulada",
  "Importe subvencionado total",
  "Total cobrar empleado",
  "Total facturar empresa"
];

const BILLING_TYPES = ["all", "subsidized", "non_subsidized", "company_billed", "employee_billed"] as const;

type BillingType = (typeof BILLING_TYPES)[number];

type ReportFilters = {
  dateFrom: string;
  dateTo: string;
  companyId: string;
  branchId: string;
  status: string;
  paymentMethod: string;
  paymentStatus: string;
  billingType: BillingType;
  onlyCompanyBillable: boolean;
  excludeCancelled: boolean;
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

type ReportOrder = AdminOrder & {
  companies?: { id?: string; name: string } | null;
  company_branches?: {
    id?: string;
    name: string;
    fiscal_name?: string | null;
    tax_id?: string | null;
    fiscal_address?: string | null;
    fiscal_city?: string | null;
    fiscal_postal_code?: string | null;
  } | null;
};

const REPORT_ORDER_SELECT_WITH_FISCAL_DATA =
  "*,order_items(*),companies(id,name),company_branches(id,name,fiscal_name,tax_id,fiscal_address,fiscal_city,fiscal_postal_code)";
const REPORT_ORDER_SELECT_LEGACY =
  "*,order_items(*),companies(id,name),company_branches(id,name)";

function isMissingFiscalBranchColumnError(error: { message?: string } | null) {
  const message = error?.message?.toLowerCase() ?? "";
  return [
    "fiscal_name",
    "tax_id",
    "fiscal_address",
    "fiscal_city",
    "fiscal_postal_code"
  ].some((column) => message.includes(column));
}

type ReportLine = {
  order: ReportOrder;
  item: ReportOrder["order_items"][number] | null;
  lineSubtotal: number;
  lineSubsidy: number;
  lineTotal: number;
  lineEmployeeTotal: number;
  lineCompanyInvoiceTotal: number;
  billingType: "Subvencionado" | "Paga empresa" | "Paga empleado";
  menuCount: number;
  halfMenuCount: number;
};

type ReportAuth =
  | { kind: "admin" }
  | { kind: "client"; company: Company };

type DynamicSheet = {
  invoiceTemplate?: boolean;
  manualPreview?: boolean;
  name: string;
  rows: unknown[][];
  moneyColumns?: number[];
  percentColumns?: number[];
  headerRows?: number[];
  totalRows?: number[];
  widths?: number[];
  merges?: string[];
  printArea?: string;
  rowHeights?: number[];
};

type InvoiceInput = {
  invoiceDate: string;
  invoiceNumber: string;
  comment?: string;
  payment?: string;
};

const INVOICE_VAT_RATE = 0.1;
const SHORT_REPORT_DEFAULT_TYPES = ["1/2 MENU", "MENU DEL DIA"];

function currentMadridDate() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    day: "2-digit",
    month: "2-digit",
    timeZone: TIME_ZONE,
    year: "numeric"
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";

  return `${get("year")}-${get("month")}-${get("day")}`;
}

function defaultDateRange() {
  const today = currentMadridDate();
  const [year, month] = today.split("-").map(Number);
  const firstDay = `${year}-${String(month).padStart(2, "0")}-01`;
  const lastDay = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);

  return { dateFrom: firstDay, dateTo: lastDay };
}

function isDateInput(value: string | null) {
  return Boolean(value && /^\d{4}-\d{2}-\d{2}$/.test(value));
}

function getTimeZoneOffsetMs(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
    minute: "2-digit",
    month: "2-digit",
    second: "2-digit",
    timeZone,
    year: "numeric"
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const asUtc = Date.UTC(
    Number(values.year),
    Number(values.month) - 1,
    Number(values.day),
    Number(values.hour),
    Number(values.minute),
    Number(values.second)
  );

  return asUtc - date.getTime();
}

function addDays(date: string, days: number) {
  const [year, month, day] = date.split("-").map(Number);

  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function madridDateToUtcIso(date: string) {
  const [year, month, day] = date.split("-").map(Number);
  const utcGuess = new Date(Date.UTC(year, month - 1, day, 0, 0, 0));
  const offset = getTimeZoneOffsetMs(utcGuess, TIME_ZONE);

  return new Date(utcGuess.getTime() - offset).toISOString();
}

function readFilters(request: NextRequest): ReportFilters {
  const defaults = defaultDateRange();
  const params = request.nextUrl.searchParams;
  const dateFrom = params.get("date_from");
  const dateTo = params.get("date_to");
  const status = params.get("status")?.trim() ?? "";
  const billingType = params.get("billing_type")?.trim() ?? "";

  return {
    dateFrom: isDateInput(dateFrom) ? dateFrom! : defaults.dateFrom,
    dateTo: isDateInput(dateTo) ? dateTo! : defaults.dateTo,
    companyId: params.get("company_id")?.trim() ?? "",
    branchId: params.get("company_branch_id")?.trim() ?? "",
    status: VALID_STATUSES.includes(status as OrderStatus) ? status : "",
    paymentMethod: params.get("payment_method")?.trim() ?? "",
    paymentStatus: params.get("payment_status")?.trim() ?? "",
    billingType: BILLING_TYPES.includes(billingType as BillingType) ? (billingType as BillingType) : "all",
    onlyCompanyBillable: params.get("only_company_billable") === "true",
    excludeCancelled: params.get("exclude_cancelled") !== "false"
  };
}

function defaultBillingType(
  company?: Pick<Company, "billing_type" | "allow_pay_on_delivery" | "allow_card_payment"> | null
): BillingType {
  if (company?.allow_pay_on_delivery && company.allow_card_payment) {
    return "all";
  }

  return company?.billing_type === "subsidized"
    ? "subsidized"
    : company?.billing_type === "company"
      ? "company_billed"
      : "all";
}

function reportPinEnvName(slug: string) {
  return `${slug.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").toUpperCase()}_REPORT_PIN`;
}

async function authorizeReportRequest(
  request: NextRequest,
  supabase: NonNullable<ReturnType<typeof getSupabaseAdminClient>>
): Promise<{ auth: ReportAuth } | { error: NextResponse }> {
  const requestedAdminPin = request.headers.get("x-admin-pin") ?? "";

  if (requestedAdminPin) {
    const configuredAdminPin = process.env.ADMIN_PIN;

    if (!configuredAdminPin) {
      return {
        error: NextResponse.json({ error: "ADMIN_PIN no está configurado en el entorno." }, { status: 500 })
      };
    }

    if (requestedAdminPin === configuredAdminPin) {
      return { auth: { kind: "admin" } };
    }
  }

  const clientSlug = request.nextUrl.searchParams.get("client_slug")?.trim() ?? "";
  const requestedClientPin = request.headers.get("x-client-report-pin") ?? "";

  if (!clientSlug || !requestedClientPin) {
    return { error: NextResponse.json({ error: "PIN no válido." }, { status: 401 }) };
  }

  const envName = reportPinEnvName(clientSlug);
  const configuredClientPin = process.env[envName];

  if (!configuredClientPin) {
    return {
      error: NextResponse.json({ error: `${envName} no está configurado en el entorno.` }, { status: 500 })
    };
  }

  if (configuredClientPin === process.env.ADMIN_PIN) {
    return {
      error: NextResponse.json({ error: `${envName} debe ser distinto de ADMIN_PIN.` }, { status: 500 })
    };
  }

  if (requestedClientPin !== configuredClientPin) {
    return { error: NextResponse.json({ error: "Clave de informes no válida." }, { status: 401 }) };
  }

  const { data, error } = await supabase
    .from("companies")
    .select("*")
    .eq("slug", clientSlug)
    .eq("active", true)
    .limit(1)
    .single();

  if (error || !data) {
    return { error: NextResponse.json({ error: "Cliente no disponible para informes." }, { status: 401 }) };
  }

  return { auth: { kind: "client", company: data as Company } };
}

function roundMoney(value: number) {
  return Number(value.toFixed(2));
}

function addMoney(a: number, b: number) {
  return roundMoney(a + Number(b ?? 0));
}

function formatDateTime(value: string) {
  return new Date(value).toLocaleString("es-ES", { timeZone: TIME_ZONE });
}

function formatMetadata(metadata?: Record<string, string> | null) {
  return formatOrderMetadataForReport(metadata);
}

function normalizeText(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function menuCounters(item: ReportLine["item"], quantity: number, lineSubsidy: number) {
  const normalizedName = normalizeText(`${item?.name ?? ""} ${item?.metadata?.display_name ?? ""}`);
  const isHalfMenu = normalizedName.includes("medio") && normalizedName.includes("menu");
  const isDailyMenu =
    normalizedName.includes("menu") &&
    normalizedName.includes("dia") &&
    !isHalfMenu &&
    !normalizedName.includes("ensalada");

  if (!isDailyMenu && !isHalfMenu && lineSubsidy > 0) {
    return {
      menuCount: Math.abs(lineSubsidy - 3.5) < 0.01 ? 0 : quantity,
      halfMenuCount: Math.abs(lineSubsidy - 3.5) < 0.01 ? quantity : 0
    };
  }

  return {
    menuCount: isDailyMenu ? quantity : 0,
    halfMenuCount: isHalfMenu ? quantity : 0
  };
}

function buildReportLines(orders: ReportOrder[], billingType: BillingType): ReportLine[] {
  return orders.flatMap((order) => {
    const items = order.order_items.length ? order.order_items : [null];

    return items.flatMap((item): ReportLine[] => {
      const quantity = item ? Number(item.quantity) : 1;
      const lineSubsidy = item ? Number(item.subsidy_amount) : Number(order.subsidy_total);
      const lineTotal = item ? Number(item.total_price) : Number(order.total);
      const lineSubtotal = item ? roundMoney(Number(item.unit_price) * quantity) : Number(order.subtotal);
      const isSubsidized = lineSubsidy > 0;
      const companyPaysAll = orderCompanyInvoiceTotal(order) >= Number(order.subtotal) - 0.01 && orderEmployeeTotal(order) === 0;
      const lineEmployeeTotal = companyPaysAll ? 0 : lineTotal;
      const lineCompanyInvoiceTotal = companyPaysAll ? lineSubtotal : lineSubsidy;
      const lineBillingType = companyPaysAll ? "Paga empresa" : isSubsidized ? "Subvencionado" : "Paga empleado";

      if (billingType === "subsidized" && !isSubsidized) {
        return [];
      }

      if (billingType === "non_subsidized" && isSubsidized) {
        return [];
      }

      if (billingType === "company_billed" && lineCompanyInvoiceTotal <= 0) {
        return [];
      }

      if (billingType === "employee_billed" && lineEmployeeTotal <= 0) {
        return [];
      }

      const counters = menuCounters(item, quantity, lineSubsidy);

      return [
        {
          order,
          item,
          lineSubtotal,
          lineSubsidy,
          lineTotal,
          lineEmployeeTotal,
          lineCompanyInvoiceTotal,
          billingType: lineBillingType,
          ...counters
        }
      ];
    });
  });
}

function summarizeLines(lines: ReportLine[]): { summary: ReportSummary; byBranch: ReportSummaryRow[] } {
  const orderIds = new Set<string>();
  const summary: ReportSummary = {
    orderCount: 0,
    subtotal: 0,
    subsidyTotal: 0,
    employeeTotal: 0,
    companyInvoiceTotal: 0,
    menuCount: 0,
    halfMenuCount: 0,
    subsidizedAmountTotal: 0
  };
  const byBranch = new Map<string, ReportSummaryRow & { orderIds: Set<string> }>();

  for (const line of lines) {
    const order = line.order;
    const companyName = order.companies?.name ?? "Sin cliente principal";
    const branchName = order.company_branches?.name ?? "Sin empresa interna";
    const key = `${companyName}::${branchName}`;
    const row =
      byBranch.get(key) ??
      {
        key,
        companyName,
        branchName,
        orderCount: 0,
        subtotal: 0,
        subsidyTotal: 0,
        employeeTotal: 0,
        companyInvoiceTotal: 0,
        menuCount: 0,
        halfMenuCount: 0,
        subsidizedAmountTotal: 0,
        orderIds: new Set<string>()
      };

    orderIds.add(order.id);
    row.orderIds.add(order.id);

    summary.subtotal = addMoney(summary.subtotal, line.lineSubtotal);
    summary.subsidyTotal = addMoney(summary.subsidyTotal, line.lineSubsidy);
    summary.employeeTotal = addMoney(summary.employeeTotal, line.lineEmployeeTotal);
    summary.companyInvoiceTotal = addMoney(summary.companyInvoiceTotal, line.lineCompanyInvoiceTotal);
    summary.menuCount += line.menuCount;
    summary.halfMenuCount += line.halfMenuCount;
    summary.subsidizedAmountTotal = addMoney(summary.subsidizedAmountTotal, line.lineSubsidy > 0 ? line.lineSubtotal : 0);

    row.subtotal = addMoney(row.subtotal, line.lineSubtotal);
    row.subsidyTotal = addMoney(row.subsidyTotal, line.lineSubsidy);
    row.employeeTotal = addMoney(row.employeeTotal, line.lineEmployeeTotal);
    row.companyInvoiceTotal = addMoney(row.companyInvoiceTotal, line.lineCompanyInvoiceTotal);
    row.menuCount += line.menuCount;
    row.halfMenuCount += line.halfMenuCount;
    row.subsidizedAmountTotal = addMoney(row.subsidizedAmountTotal, line.lineSubsidy > 0 ? line.lineSubtotal : 0);
    byBranch.set(key, row);
  }

  summary.orderCount = orderIds.size;

  return {
    summary,
    byBranch: Array.from(byBranch.values())
      .map(({ orderIds: branchOrderIds, ...row }) => ({
        ...row,
        orderCount: branchOrderIds.size
      }))
      .sort((a, b) => a.branchName.localeCompare(b.branchName, "es"))
  };
}

function detailRows(lines: ReportLine[]) {
  return lines.map((line) => {
    const order = line.order;

    return [
      formatDateTime(order.created_at),
      order.id,
      order.companies?.name ?? "",
      order.company_branches?.name ?? "",
      order.customer_name,
      order.customer_email,
      order.customer_phone,
      order.status,
      paymentMethodLabel(order.payment_method),
      order.payment_method === "pay_on_delivery" ? operationalPaymentLabel(order) : paymentStatusLabel(order.payment_status),
      line.billingType,
      line.item?.name ?? "",
      formatMetadata(line.item?.metadata),
      line.item?.quantity ?? "",
      line.item ? Number(line.item.unit_price) : "",
      line.lineSubsidy,
      line.lineTotal,
      line.lineSubtotal,
      line.lineSubsidy,
      line.lineEmployeeTotal,
      line.lineCompanyInvoiceTotal,
      order.notes ?? ""
    ];
  });
}

function summaryRows(rows: ReportSummaryRow[]) {
  return rows.map((row) => [
    row.companyName,
    row.branchName,
    row.orderCount,
    row.menuCount,
    row.halfMenuCount,
    row.subtotal,
    row.subsidyTotal,
    row.subsidizedAmountTotal,
    row.employeeTotal,
    row.companyInvoiceTotal
  ]);
}

function escapeXml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function columnName(index: number) {
  let column = "";
  let value = index + 1;

  while (value > 0) {
    const remainder = (value - 1) % 26;
    column = String.fromCharCode(65 + remainder) + column;
    value = Math.floor((value - 1) / 26);
  }

  return column;
}

function worksheetXml(rows: unknown[][], moneyColumns: number[] = []) {
  const moneyColumnSet = new Set(moneyColumns);
  const body = rows
    .map((row, rowIndex) => {
      const cells = row
        .map((value, columnIndex) => {
          const cellRef = `${columnName(columnIndex)}${rowIndex + 1}`;

          if (typeof value === "number" && Number.isFinite(value)) {
            const style = moneyColumnSet.has(columnIndex) ? ' s="1"' : "";

            return `<c r="${cellRef}"${style}><v>${value}</v></c>`;
          }

          return `<c r="${cellRef}" t="inlineStr"><is><t>${escapeXml(String(value ?? ""))}</t></is></c>`;
        })
        .join("");

      return `<row r="${rowIndex + 1}">${cells}</row>`;
    })
    .join("");

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${body}</sheetData>
</worksheet>`;
}

function crc32(buffer: Buffer) {
  let crc = -1;

  for (const byte of buffer) {
    crc ^= byte;
    for (let index = 0; index < 8; index += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }

  return (crc ^ -1) >>> 0;
}

function dosDateTime(date = new Date()) {
  const time =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    (Math.floor(date.getSeconds() / 2) & 0x1f);
  const day =
    (((date.getFullYear() - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);

  return { day, time };
}

function createZip(files: { name: string; content: string | Buffer }[]) {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  const { day, time } = dosDateTime();

  for (const file of files) {
    const name = Buffer.from(file.name);
    const content = Buffer.isBuffer(file.content) ? file.content : Buffer.from(file.content);
    const compressed = deflateRawSync(content);
    const crc = crc32(content);
    const localHeader = Buffer.alloc(30);

    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(time, 10);
    localHeader.writeUInt16LE(day, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(content.length, 22);
    localHeader.writeUInt16LE(name.length, 26);
    localHeader.writeUInt16LE(0, 28);
    localParts.push(localHeader, name, compressed);

    const centralHeader = Buffer.alloc(46);

    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(time, 12);
    centralHeader.writeUInt16LE(day, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(content.length, 24);
    centralHeader.writeUInt16LE(name.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    centralParts.push(centralHeader, name);
    offset += localHeader.length + name.length + compressed.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);

  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirectory, end]);
}

function workbookXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Detalle pedidos" sheetId="1" r:id="rId1"/>
    <sheet name="Resumen por empresa" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`;
}

function workbookRelsXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;
}

function rootRelsXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;
}

function contentTypesXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;
}

function stylesXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00 €"/></numFmts>
  <fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>
  <fills count="1"><fill><patternFill patternType="none"/></fill></fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
}

function createWorkbook(lines: ReportLine[], byBranch: ReportSummaryRow[]) {
  const detail = [DETAIL_HEADERS, ...detailRows(lines)];
  const summary = [SUMMARY_HEADERS, ...summaryRows(byBranch)];

  return createZip([
    { name: "[Content_Types].xml", content: contentTypesXml() },
    { name: "_rels/.rels", content: rootRelsXml() },
    { name: "xl/workbook.xml", content: workbookXml() },
    { name: "xl/_rels/workbook.xml.rels", content: workbookRelsXml() },
    { name: "xl/styles.xml", content: stylesXml() },
    { name: "xl/worksheets/sheet1.xml", content: worksheetXml(detail, [14, 15, 16, 17, 18, 19, 20]) },
    { name: "xl/worksheets/sheet2.xml", content: worksheetXml(summary, [5, 6, 7, 8, 9]) }
  ]);
}

function dynamicStylesXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0.00 €"/><numFmt numFmtId="165" formatCode="0.00%"/></numFmts>
  <fonts count="3">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="14"/><name val="Calibri"/></font>
  </fonts>
  <fills count="4">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFA6A6A6"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border><left style="thin"><color rgb="FF000000"/></left><right style="thin"><color rgb="FF000000"/></right><top style="thin"><color rgb="FF000000"/></top><bottom style="thin"><color rgb="FF000000"/></bottom><diagonal/></border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="11">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyFont="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"><alignment vertical="center"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyNumberFormat="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="164" fontId="1" fillId="2" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyFont="1" applyNumberFormat="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyFont="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="1" fillId="3" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyFont="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="164" fontId="1" fillId="3" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyFont="1" applyNumberFormat="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="1" fillId="3" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyFont="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyNumberFormat="1"><alignment horizontal="center" vertical="center"/></xf>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
}

function invoiceStylesXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="3">
    <numFmt numFmtId="164" formatCode="#,##0.00 €"/>
    <numFmt numFmtId="165" formatCode="0.00%"/>
    <numFmt numFmtId="166" formatCode="0"/>
  </numFmts>
  <fonts count="7">
    <font><sz val="12"/><name val="Calibri"/></font>
    <font><b/><sz val="36"/><color rgb="FFC0C0C0"/><name val="Calibri"/></font>
    <font><sz val="12"/><color rgb="FF808080"/><name val="Calibri"/></font>
    <font><b/><sz val="12"/><color rgb="FF990033"/><name val="Calibri"/></font>
    <font><b/><sz val="12"/><name val="Calibri"/></font>
    <font><sz val="9"/><name val="Verdana"/></font>
    <font><b/><sz val="16"/><color rgb="FF990033"/><name val="Calibri"/></font>
  </fonts>
  <fills count="4">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFA6A6A6"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFC0C0C0"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border><left style="thin"><color rgb="FF000000"/></left><right style="thin"><color rgb="FF000000"/></right><top style="thin"><color rgb="FF000000"/></top><bottom style="thin"><color rgb="FF000000"/></bottom><diagonal/></border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="20">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="3" fillId="2" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyFont="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="3" fillId="2" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyFont="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="166" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyNumberFormat="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyNumberFormat="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyNumberFormat="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/>
    <xf numFmtId="0" fontId="4" fillId="0" borderId="1" xfId="0" applyBorder="1" applyFont="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="0" fontId="5" fillId="0" borderId="1" xfId="0" applyBorder="1" applyFont="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="0" fontId="6" fillId="3" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyFont="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="164" fontId="6" fillId="3" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyFont="1" applyNumberFormat="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="1" xfId="0" applyBorder="1" applyFont="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
}

function escapeXmlAttribute(value: string) {
  return escapeXml(value).replaceAll("\n", " ");
}

function styleIdForCell(rowIndex: number, columnIndex: number, sheet: DynamicSheet) {
  if (sheet.headerRows?.includes(rowIndex)) {
    return 2;
  }

  if (sheet.totalRows?.includes(rowIndex)) {
    return sheet.moneyColumns?.includes(columnIndex) ? 5 : 6;
  }

  if (sheet.percentColumns?.includes(columnIndex)) {
    return 10;
  }

  return sheet.moneyColumns?.includes(columnIndex) ? 4 : 3;
}

function invoiceStyleIdForCell(rowIndex: number, columnIndex: number, manualPreview = false) {
  if (manualPreview && (rowIndex === 13 || rowIndex === 14) && columnIndex >= 2 && columnIndex <= 3) return 19;
  if (rowIndex === 8 && columnIndex === 5) return 19;
  if (manualPreview && rowIndex === 6 && columnIndex === 1) return 3;
  if (rowIndex === 2) {
    if (columnIndex === 1) return 1;
    if (columnIndex >= 4) return 4;
  }

  if (rowIndex === 3 && columnIndex >= 4) return 4;

  if (rowIndex === 4) {
    if (columnIndex === 1) return 2;
    if (columnIndex >= 2 && columnIndex <= 3) return 3;
    if (columnIndex >= 4) return 4;
  }

  if (rowIndex === 5) {
    if (columnIndex === 1 || columnIndex === 7) return 2;
    if (columnIndex >= 2 && columnIndex <= 3) return 3;
    if (columnIndex === 8) return 4;
  }

  if (rowIndex >= 7 && rowIndex <= 10) {
    if (columnIndex === 1 || (rowIndex === 7 && columnIndex === 5)) return 18;
    if (columnIndex >= 2 && columnIndex <= 4) return 8;
    return 11;
  }

  if (rowIndex === 12) {
    return columnIndex >= 2 && columnIndex <= 3 ? 6 : 5;
  }

  if (rowIndex >= 13 && rowIndex <= 26) {
    if (columnIndex >= 2 && columnIndex <= 3) return 8;
    if (columnIndex === 5 || columnIndex === 6 || columnIndex === 8) return 9;
    if (columnIndex === 7) return 10;
    return 7;
  }

  if (rowIndex === 27) {
    if (columnIndex <= 2) return 12;
    if (columnIndex === 8) return 9;
    return 14;
  }

  if (rowIndex >= 28 && rowIndex <= 32) {
    if (columnIndex <= 2) return 13;
    if (rowIndex === 30 && columnIndex === 6) return 10;
    if ((rowIndex === 31 && (columnIndex === 4 || columnIndex === 5 || columnIndex === 6 || columnIndex === 8))
      || columnIndex === 8) return 9;
    return 14;
  }

  if (rowIndex === 33 && columnIndex <= 2) return 13;

  if (rowIndex === 34) {
    if (columnIndex <= 2) return 13;
    if (columnIndex >= 3 && columnIndex <= 6) return 15;
    if (columnIndex >= 7) return 16;
  }

  return 0;
}

function styledWorksheetXml(sheet: DynamicSheet) {
  const widths = sheet.widths?.length
    ? `<cols>${sheet.widths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join("")}</cols>`
    : "";
  const merges = sheet.merges?.length
    ? `<mergeCells count="${sheet.merges.length}">${sheet.merges.map((ref) => `<mergeCell ref="${escapeXmlAttribute(ref)}"/>`).join("")}</mergeCells>`
    : "";
  const body = sheet.rows
    .map((row, rowIndex) => {
      const cells = row
        .map((value, columnIndex) => {
          if (sheet.invoiceTemplate && (rowIndex < 2 || rowIndex > 34 || columnIndex < 1 || columnIndex > 8)) {
            return "";
          }

          const cellRef = `${columnName(columnIndex)}${rowIndex + 1}`;
          const styleId = sheet.invoiceTemplate
            ? invoiceStyleIdForCell(rowIndex, columnIndex, sheet.manualPreview)
            : styleIdForCell(rowIndex, columnIndex, sheet);
          const style = ` s="${styleId}"`;

          if (typeof value === "number" && Number.isFinite(value)) {
            return `<c r="${cellRef}"${style}><v>${value}</v></c>`;
          }

          return `<c r="${cellRef}"${style} t="inlineStr"><is><t>${escapeXml(String(value ?? ""))}</t></is></c>`;
        })
        .join("");
      const height = sheet.rowHeights?.[rowIndex];
      const rowHeight = height ? ` ht="${height}" customHeight="1"` : "";

      return `<row r="${rowIndex + 1}"${rowHeight}>${cells}</row>`;
    })
    .join("");

  if (!sheet.invoiceTemplate) {
    return buildStyledWorksheetXml({ columnsXml: widths, rowsXml: body, mergesXml: merges });
  }

  return buildStyledWorksheetXml({
    sheetPropertiesXml: '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>',
    dimensionXml: '<dimension ref="B3:I35"/>',
    sheetViewsXml: '<sheetViews><sheetView showGridLines="0" workbookViewId="0"/></sheetViews>',
    sheetFormatPropertiesXml: '<sheetFormatPr defaultRowHeight="15"/>',
    columnsXml: widths,
    rowsXml: body,
    mergesXml: merges,
    printOptionsXml: '<printOptions horizontalCentered="0" verticalCentered="0"/>',
    pageMarginsXml: '<pageMargins left="0.71" right="0.71" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>',
    pageSetupXml: '<pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="1" horizontalDpi="600" verticalDpi="600"/>'
  });
}

function dynamicWorkbookXml(sheets: DynamicSheet[]) {
  const printAreas = sheets
    .map((sheet, index) => sheet.printArea
      ? `<definedName name="_xlnm.Print_Area" localSheetId="${index}">'${escapeXmlAttribute(sheet.name.replaceAll("'", "''"))}'!${sheet.printArea.replace(/([A-Z]+)(\d+)/g, (_, column, row) => `$${column}$${row}`)}</definedName>`
      : "")
    .filter(Boolean)
    .join("");

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    ${sheets.map((sheet, index) => `<sheet name="${escapeXmlAttribute(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}
  </sheets>
  ${printAreas ? `<definedNames>${printAreas}</definedNames>` : ""}
</workbook>`;
}

function dynamicWorkbookRelsXml(sheets: DynamicSheet[]) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${sheets.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join("")}
  <Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;
}

function dynamicContentTypesXml(sheets: DynamicSheet[]) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  ${sheets.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;
}

function createDynamicWorkbook(sheets: DynamicSheet[]) {
  const styles = sheets.some((sheet) => sheet.invoiceTemplate) ? invoiceStylesXml() : dynamicStylesXml();

  return createZip([
    { name: "[Content_Types].xml", content: dynamicContentTypesXml(sheets) },
    { name: "_rels/.rels", content: rootRelsXml() },
    { name: "xl/workbook.xml", content: dynamicWorkbookXml(sheets) },
    { name: "xl/_rels/workbook.xml.rels", content: dynamicWorkbookRelsXml(sheets) },
    { name: "xl/styles.xml", content: styles },
    ...sheets.map((sheet, index) => ({
      name: `xl/worksheets/sheet${index + 1}.xml`,
      content: styledWorksheetXml(sheet)
    }))
  ]);
}

function productReportType(line: ReportLine) {
  if (line.halfMenuCount > 0 || Math.abs(line.lineSubsidy - 3.5) < 0.01) {
    return "1/2 MENU";
  }

  if (line.menuCount > 0 || Math.abs(line.lineSubsidy - 4) < 0.01) {
    return "MENU DEL DIA";
  }

  return (line.item?.metadata?.display_name || line.item?.name || "OTROS").toUpperCase();
}

function createShortReportWorkbook(lines: ReportLine[]) {
  const branchRows = new Map<string, { branch: string; rows: Map<string, { quantity: number; amount: number }> }>();

  for (const line of lines.filter((candidate) => candidate.lineCompanyInvoiceTotal > 0)) {
    const branch = line.order.company_branches?.name ?? "Sin empresa interna";
    const type = productReportType(line);
    const key = branch;
    const currentBranch = branchRows.get(key) ?? { branch, rows: new Map<string, { quantity: number; amount: number }>() };
    const currentType = currentBranch.rows.get(type) ?? { quantity: 0, amount: 0 };

    currentType.quantity += Number(line.item?.quantity ?? 1);
    currentType.amount = addMoney(currentType.amount, line.lineCompanyInvoiceTotal);
    currentBranch.rows.set(type, currentType);
    branchRows.set(key, currentBranch);
  }

  const summaryRowsData: unknown[][] = [];
  const summaryMerges: string[] = [];

  for (const branch of Array.from(branchRows.values()).sort((a, b) => a.branch.localeCompare(b.branch, "es"))) {
    const total = Array.from(branch.rows.values()).reduce((sum, row) => addMoney(sum, row.amount), 0);
    const extraTypes = Array.from(branch.rows.keys())
      .filter((type) => !SHORT_REPORT_DEFAULT_TYPES.includes(type))
      .sort((a, b) => a.localeCompare(b, "es"));
    const sortedTypes = [...SHORT_REPORT_DEFAULT_TYPES, ...extraTypes];
    const firstSheetRow = summaryRowsData.length + 2;

    sortedTypes.forEach((type, index) => {
      const row = branch.rows.get(type) ?? { quantity: 0, amount: 0 };
      summaryRowsData.push([branch.branch, type, row.quantity, row.amount, index === 0 ? total : ""]);
    });

    const lastSheetRow = summaryRowsData.length + 1;

    if (lastSheetRow > firstSheetRow) {
      summaryMerges.push(`A${firstSheetRow}:A${lastSheetRow}`, `E${firstSheetRow}:E${lastSheetRow}`);
    }
  }

  const detailRowsData = lines
    .filter((line) => line.lineCompanyInvoiceTotal > 0)
    .sort((a, b) => {
      const branchCompare = (a.order.company_branches?.name ?? "").localeCompare(b.order.company_branches?.name ?? "", "es");
      if (branchCompare) return branchCompare;
      const productCompare = productReportType(a).localeCompare(productReportType(b), "es");
      if (productCompare) return productCompare;
      const dateCompare = a.order.created_at.localeCompare(b.order.created_at);
      if (dateCompare) return dateCompare;
      return a.order.customer_name.localeCompare(b.order.customer_name, "es");
    })
    .map((line) => [
      formatDateTime(line.order.created_at),
      line.order.id,
      line.order.company_branches?.name ?? "",
      line.order.customer_name,
      line.order.customer_email,
      line.item?.name ?? "",
      line.item?.quantity ?? "",
      line.item ? Number(line.item.unit_price) : "",
      line.lineCompanyInvoiceTotal
    ]);

  return createDynamicWorkbook([
    {
      name: "Resumen por empresa",
      rows: [["SOCIEDAD", "TIPO DE MENU", "CANTIDAD", "IMPORTE", "TOTAL FACTURA"], ...summaryRowsData],
      moneyColumns: [3, 4],
      headerRows: [0],
      widths: [34, 22, 12, 14, 16],
      merges: summaryMerges
    },
    {
      name: "Detalle pedidos",
      rows: [
        ["Fecha", "Pedido", "Empresa interna", "Nombre del empleado", "Email", "Producto", "Cantidad", "Precio unidad", "Subvención facturable"],
        ...detailRowsData
      ],
      moneyColumns: [7, 8],
      headerRows: [0],
      widths: [20, 38, 34, 26, 34, 30, 12, 14, 20]
    }
  ]);
}

function sanitizeSheetName(value: string, fallback: string) {
  const normalized = value.replace(/[\[\]\*\/\\\?:]/g, " ").replace(/\s+/g, " ").trim();

  return (normalized || fallback).slice(0, 31);
}

function invoiceConcept(filters: ReportFilters) {
  return filters.dateFrom === filters.dateTo
    ? `Pedidos/comidas del ${filters.dateFrom}`
    : `Pedidos/comidas del ${filters.dateFrom} al ${filters.dateTo}`;
}

function createInvoicesWorkbook(lines: ReportLine[], filters: ReportFilters, input: InvoiceInput) {
  const byBranch = new Map<string, { branch: NonNullable<ReportOrder["company_branches"]>; amount: number }>();

  for (const line of lines.filter((candidate) => candidate.lineCompanyInvoiceTotal > 0)) {
    const branch = line.order.company_branches;

    if (!branch?.id) {
      continue;
    }

    const current = byBranch.get(branch.id) ?? { branch, amount: 0 };
    current.amount = addMoney(current.amount, line.lineCompanyInvoiceTotal);
    byBranch.set(branch.id, current);
  }

  const sheets: DynamicSheet[] = Array.from(byBranch.values())
    .filter((entry) => entry.amount > 0)
    .sort((a, b) => a.branch.name.localeCompare(b.branch.name, "es"))
    .map((entry, index) => {
      const base = roundMoney(entry.amount);
      const vat = roundMoney(base * INVOICE_VAT_RATE);
      const total = roundMoney(base + vat);
      const branch = entry.branch;
      const fiscalName = branch.fiscal_name?.trim() || branch.name;
      const rows: unknown[][] = [
        ["MATICA FRESH FOOD", "", "", "FACTURA"],
        ["", "", "Número", input.invoiceNumber],
        ["", "", "Fecha", input.invoiceDate],
        [],
        ["FACTURAR A"],
        ["Razón social", fiscalName],
        ["CIF/NIF", branch.tax_id ?? ""],
        ["Dirección", branch.fiscal_address ?? ""],
        ["Población", branch.fiscal_city ?? ""],
        ["Código postal", branch.fiscal_postal_code ?? ""],
        [],
        ["Concepto", "Unidades", "Base imponible", "Importe"],
        [invoiceConcept(filters), 1, base, base],
        [],
        ["", "", "Base imponible", base],
        ["", "", `IVA ${Math.round(INVOICE_VAT_RATE * 100)}%`, vat],
        ["", "", "TOTAL FACTURA", total]
      ];

      return {
        name: sanitizeSheetName(branch.name, `Factura ${index + 1}`),
        rows,
        moneyColumns: [2, 3],
        headerRows: [0, 4, 11],
        totalRows: [14, 15, 16],
        widths: [28, 14, 18, 18]
      };
    });

  return createDynamicWorkbook(sheets.length ? sheets : [{
    name: "Sin facturas",
    rows: [["No hay sociedades con importe facturable a empresa mayor que 0."]],
    headerRows: [0],
    widths: [70]
  }]);
}

function invoiceDateLabel(value: string) {
  const [year, month, day] = value.split("-").map(Number);
  const monthName = [
    "enero",
    "febrero",
    "marzo",
    "abril",
    "mayo",
    "junio",
    "julio",
    "agosto",
    "septiembre",
    "octubre",
    "noviembre",
    "diciembre"
  ][month - 1] ?? "";

  return `${day} de ${monthName} de ${year}`;
}

function invoicePeriodSuffix(filters: ReportFilters) {
  const [year, month] = filters.dateFrom.split("-").map(Number);
  const monthCode = ["ENE", "FEB", "MAR", "ABR", "MAY", "JUN", "JUL", "AGO", "SEP", "OCT", "NOV", "DIC"][month - 1] ?? "PER";

  return `${monthCode}-${year}`;
}

function invoiceArticle(type: string, filters: ReportFilters) {
  const suffix = invoicePeriodSuffix(filters);

  if (type === "1/2 MENU") {
    return `MEDIOS MENUS ${suffix}`;
  }

  if (type === "MENU DEL DIA") {
    return `MENUS DIARIOS ${suffix}`;
  }

  return `${type} ${suffix}`;
}

function fiscalCityLine(branch: NonNullable<ReportOrder["company_branches"]>) {
  const city = branch.fiscal_city?.trim() ?? "";
  const postalCode = branch.fiscal_postal_code?.trim() ?? "";
  const line = [postalCode, city].filter(Boolean).join(", ");

  return line ? `${line}.` : "";
}

function createTemplateInvoicesWorkbook(
  lines: ReportLine[],
  filters: ReportFilters,
  input: InvoiceInput,
  availableBranches: InvoiceBranch[] = []
) {
  const recipients = buildInvoiceRecipientGroups(
    lines
      .filter((line) => line.lineCompanyInvoiceTotal > 0 && line.order.company_branches?.id)
      .map((line) => ({
        amount: line.lineCompanyInvoiceTotal,
        branch: line.order.company_branches as NonNullable<ReportOrder["company_branches"]>,
        companyName: line.order.companies?.name,
        quantity: Number(line.item?.quantity ?? 1),
        type: productReportType(line)
      })),
    availableBranches
  );

  const sheets: DynamicSheet[] = recipients
    .filter((entry) => Array.from(entry.groups.values()).some((group) => group.amount > 0))
    .sort((a, b) => a.branch.name.localeCompare(b.branch.name, "es"))
    .map((entry, index) => {
      const totalWithVat = roundMoney(Array.from(entry.groups.values()).reduce((sum, group) => addMoney(sum, group.amount), 0));
      const taxableBase = roundMoney(totalWithVat / (1 + INVOICE_VAT_RATE));
      const vat = roundMoney(totalWithVat - taxableBase);
      const branch = entry.branch as NonNullable<ReportOrder["company_branches"]>;
      const fiscalName = branch.fiscal_name?.trim() || branch.name;
      const invoiceGroups = Array.from(entry.groups.values())
        .filter((group) => group.amount > 0)
        .sort((a, b) => a.type.localeCompare(b.type, "es"));
      const detailRows = invoiceGroups
        .map((group, detailIndex) => {
          const unitPrice = group.quantity > 0 ? roundMoney(group.amount / group.quantity) : group.amount;

          return ["", detailIndex + 1, invoiceArticle(group.type, filters), "", group.quantity, unitPrice, "", INVOICE_VAT_RATE, group.amount];
        });
      const emptyDetailRows = Array.from({ length: Math.max(0, 14 - detailRows.length) }, () => ["", "", "", "", "", "", "", "", ""]);
      const rows: unknown[][] = [
        ["", "", "", "", "", "", "", "", ""],
        ["", "", "", "", "", "", "", "", ""],
        ["", "FACTURA", "", "", "DILAFE HOSTELERIA, S.L.", "", "", "", ""],
        ["", "", "", "", "Ave. De la Industria 37", "", "", "", ""],
        ["", "Número:", input.invoiceNumber, "", "28108, Alcobendas, Madrid", "", "", "", ""],
        ["", "Fecha:", invoiceDateLabel(input.invoiceDate), "", "", "", "", "NIF", "B87896429"],
        ["", "", "", "", "", "", "", "", ""],
        ["", "Cliente:", fiscalName, "", "", "Comentarios", "", "", ""],
        ["", "Domicilio:", branch.fiscal_address ?? "", "", "", input.comment ?? "", "", "", ""],
        ["", "Ciudad:", [branch.fiscal_postal_code?.trim(), branch.fiscal_city?.trim()].filter(Boolean).join(", "), "", "", "", "", "", ""],
        ["", "N.I.F.:", branch.tax_id ? `CIF: ${branch.tax_id}` : "", "", "", "", "", "", ""],
        ["", "", "", "", "", "", "", "", ""],
        ["", "Código", "Artículo", "", "Unidades", "Precio Un.", "Subtotal", "% IVA", "Total con IVA"],
        ...detailRows,
        ...emptyDetailRows,
        ["", "Forma de pago", "", "Subtotal", "", "", "", "", totalWithVat],
        ["", input.payment ?? "Transferencia bancaria a la CCC ES30 0182 1832 01 0201674299.", "", "Descuento", "", "", "", "", 0],
        ["", "", "", "Base Imponible", "", "", "", "", taxableBase],
        ["", "", "", "I.V.A.", "", "", INVOICE_VAT_RATE, "", ""],
        ["", "", "", "", 0, 0, vat, "", vat],
        ["", "", "", "Recargo Equivalencia", "", "", "", "", 0],
        ["", "", "", "", "", "", "", "", ""],
        ["", "", "", "TOTAL FACTURA", "", "", "", totalWithVat, ""]
      ];
      const sheet=invoiceTemplateSheet(recipients.length === 1 ? "Factura" : sanitizeSheetName(branch.name, `Factura ${index + 1}`), rows);
      if(input.comment && sheet.rowHeights) sheet.rowHeights[8]=47;
      return sheet;
    });

  return createDynamicWorkbook(sheets.length ? sheets : [{
    name: "Sin facturas",
    rows: [["No hay sociedades con importe facturable a empresa mayor que 0."]],
    headerRows: [0],
    widths: [70]
  }]);
}

function invoiceTemplateSheet(name: string, rows: unknown[][]): DynamicSheet {
  const detailMerges = Array.from({ length: 14 }, (_, detailIndex) => `C${detailIndex + 14}:D${detailIndex + 14}`);

  return {
    invoiceTemplate: true,
    name,
    rows,
    widths: [10.5, 10.5, 10.5, 23, 10.5, 10.5, 10.5, 10.5, 12.3, 10.5],
    merges: [
      "B3:D4",
      "E3:I3",
      "E4:I4",
      "C5:D5",
      "E5:I5",
      "C6:D6",
      "C8:E8",
      "C9:D9",
      "F9:I11",
      "C10:D10",
      "C11:D11",
      "C13:D13",
      ...detailMerges,
      "B28:C28",
      "B29:C35",
      "D35:G35",
      "H35:I35"
    ],
    printArea: "B3:I35",
    rowHeights: [
      24.8, 17.5, 17.5, 17.5, 17.5, 17.5, 21, 17.5, 17.5, 17.5, 17.5, 12.8,
      ...Array.from({ length: 22 }, () => 15.5),
      21
    ]
  };
}

function slugify(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "informe";
}

async function getReportOptions(supabase: NonNullable<ReturnType<typeof getSupabaseAdminClient>>, companyId = "") {
  let companiesQuery = supabase.from("companies").select("*").order("name", { ascending: true });
  let branchesQuery = supabase.from("company_branches").select("*").order("name", { ascending: true });

  if (companyId) {
    companiesQuery = companiesQuery.eq("id", companyId);
    branchesQuery = branchesQuery.eq("company_id", companyId);
  }

  const [companies, branches] = await Promise.all([
    companiesQuery,
    branchesQuery
  ]);

  if (companies.error || branches.error) {
    return {
      error: companies.error?.message ?? branches.error?.message ?? "No se pudieron cargar los filtros."
    };
  }

  return {
    companies: (companies.data ?? []) as Company[],
    branches: (branches.data ?? []) as CompanyBranch[]
  };
}

async function getReportOrders(supabase: NonNullable<ReturnType<typeof getSupabaseAdminClient>>, filters: ReportFilters) {
  const start = madridDateToUtcIso(filters.dateFrom);
  const end = madridDateToUtcIso(addDays(filters.dateTo, 1));

  const buildQuery = (selectFields: string) => {
    let query = supabase
      .from("orders")
      .select(selectFields)
      .gte("created_at", start)
      .lt("created_at", end)
      .order("created_at", { ascending: true });

    if (filters.companyId) {
      query = query.eq("company_id", filters.companyId);
    }

    if (filters.branchId) {
      query = query.eq("company_branch_id", filters.branchId);
    }

    if (filters.status) {
      query = query.eq("status", filters.status);
    } else if (filters.excludeCancelled) {
      query = query.neq("status", "cancelado");
    }

    if (filters.paymentMethod) {
      query = query.eq("payment_method", filters.paymentMethod);
    }

    if (filters.paymentStatus) {
      query = query.eq("payment_status", filters.paymentStatus);
    }

    return query;
  };

  let { data, error } = await buildQuery(REPORT_ORDER_SELECT_WITH_FISCAL_DATA);

  if (error && isMissingFiscalBranchColumnError(error)) {
    const legacyResult = await buildQuery(REPORT_ORDER_SELECT_LEGACY);
    data = legacyResult.data;
    error = legacyResult.error;
  }

  return {
    orders: ((data as ReportOrder[] | null) ?? [])
      .filter(isBillableOrder)
      .map((order) => ({
        ...order,
        order_items: [...(order.order_items ?? [])].sort((a, b) => a.name.localeCompare(b.name, "es"))
      })),
    error
  };
}

function manualPreviewAccess(request: NextRequest) {
  if (process.env.MANUAL_INVOICE_PREVIEW !== "1" || process.env.NEXT_PUBLIC_MANUAL_INVOICE_PREVIEW !== "1") {
    return NextResponse.json({ error: "No disponible." }, { status: 404 });
  }
  if (!process.env.ADMIN_PIN || request.headers.get("x-admin-pin") !== process.env.ADMIN_PIN) {
    return NextResponse.json({ error: "No autorizado." }, { status: 401 });
  }
  return null;
}

function download(bytes: Uint8Array, filename: string, type: string) {
  return new NextResponse(new Uint8Array(bytes), { headers: {
    "Content-Type": type, "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control":"private, no-store"
  } });
}
const xlsxType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const bvPayment = "Transferencia bancaria al CCC ES30 0182 1832 01 0201674299";
function bureauDocument(input: InvoiceInput, c: InvoiceDocument, groups: {type:string,quantity:number,amount:number}[], filters: ReportFilters) {
  const cents = (n:number) => Math.round(n*100);
  const gross = cents(groups.reduce((sum,g)=>sum+g.amount,0));
  const base = Math.round(gross*100/110);
  let cumulative=0, allocated=0;
  const lines=groups.map((g,i)=>{
    const amount=cents(g.amount);
    cumulative+=amount;
    const updated=Math.round(cumulative*100/110);
    const subtotal=(updated-allocated)/100;
    allocated=updated;
    return {code:String(i+1),concept:invoiceArticle(g.type,filters),quantity:g.quantity,
      unit:g.quantity>0?roundMoney(g.amount/g.quantity):undefined,subtotal,rate:INVOICE_VAT_RATE,gross:amount/100};
  });
  return {...c,number:input.invoiceNumber,date:invoiceDateLabel(input.invoiceDate),comment:input.comment,
    payment:input.payment??c.payment,period:`Período: ${filters.dateFrom.split("-").reverse().join("/")} a ${filters.dateTo.split("-").reverse().join("/")}`,
    priceIncludesVat:true,lines,gross:gross/100,base:base/100,tax:(gross-base)/100,rate:INVOICE_VAT_RATE};
}
function paymentOverride(value:unknown){
  if(typeof value!=="string" || value.length>115 || /[\x00-\x1f\x7f]/.test(value)) return undefined;
  return value.trim()||undefined;
}
function openRegister(encrypted:string, secret:string) {
  if (!/^[a-zA-Z0-9_-]{24,64}$/.test(secret)) return null;
  try {
    const bytes=Buffer.from(encrypted,"base64");
    const key=createHash("sha256").update(secret).digest();
    const decoder=createDecipheriv("aes-256-gcm",key,bytes.subarray(0,12));
    decoder.setAuthTag(bytes.subarray(12,28));
    const plain=Buffer.concat([decoder.update(bytes.subarray(28)),decoder.final()]);
    return parseRegister(gunzipSync(plain,{maxOutputLength:1_000_000}).toString("utf8"));
  } catch { return null; }
}

export async function POST(request: NextRequest) {
  const denied = manualPreviewAccess(request);
  if (denied) return denied;
  const mode=request.nextUrl.searchParams.get("mode");
  if (mode === "register") {
    const encrypted=process.env.MATICA_REGISTER_ENCRYPTED;
    if(!encrypted) return NextResponse.json({error:"Registro no cargado."},{status:404,headers:{"Cache-Control":"no-store"}});
    const register=openRegister(encrypted,request.headers.get("x-invoice-register-key")??"");
    return register ? NextResponse.json(register,{headers:{"Cache-Control":"private, no-store"}}) : NextResponse.json({error:"No autorizado."},{status:401,headers:{"Cache-Control":"no-store"}});
  }
  if (mode === "register_xlsx") {
    const payload = await request.json().catch(()=>null);
    const rows = Array.isArray(payload?.rows) && payload.rows.length<=500 ? parseRegister(JSON.stringify({year:2026,customers:[],rows:payload.rows}))?.rows : null;
    if (!rows) return NextResponse.json({error:"Lista inválida."},{status:400});
    const counts=registerTotals(rows);
    return download(createDynamicWorkbook([{name:"2026",rows:[
      ["NÚMERO DE FACTURA","CLIENTE","FECHA","TOTAL","OBSERVACIONES","REVISIÓN"],
      ...rows.map(r=>[r.number,r.client,r.date.match(/^\d{4}-\d{2}-\d{2}$/)?r.date.split("-").reverse().join("/"):r.date,r.cents===null?"":r.cents/100,r.note,r.issue]),
      ["",`${counts.complete} completos; ${counts.pending} por revisar`,"",counts.cents/100,"Total solo de registros completos"]
    ],headerRows:[0],totalRows:[rows.length+1],moneyColumns:[3],widths:[22,47,19,16,40,44]}]),"Relacion-de-facturas-2026.xlsx",xlsxType);
  }
  if (mode === "bureau_pdf_demo") {
    const payload=await request.json().catch(()=>({}));
    const comment=parseInvoiceComment(payload?.comment);
    if(comment===null) return NextResponse.json({error:"Revisa los comentarios: máximo cinco líneas."},{status:400});
    const input={invoiceDate:"2026-12-01",invoiceNumber:"DEMO-BV",comment,payment:paymentOverride(payload?.payment)};
    const d: InvoiceDocument={number:"",date:"",name:"Bureau Veritas (ejemplo de pruebas)",nif:"DEMO003",address:"Domicilio de ejemplo",city:"Madrid",period:"",payment:"Transferencia (datos ficticios)",test:true,lines:[],base:0,tax:0,rate:.1,gross:0};
    const doc=bureauDocument(input,d,[{type:"1/2 MENU",quantity:15,amount:52.5},{type:"MENU DEL DIA",quantity:42,amount:168}],{dateFrom:"2026-11-01",dateTo:"2026-11-30"} as ReportFilters);
    return download(await buildInvoicePdf(doc),"Factura-Bureau-Veritas-prueba.pdf","application/pdf");
  }
  if (mode === "manual_check") {
    return NextResponse.json({ available: true }, { headers: { "Cache-Control": "no-store" } });
  }
  if (mode !== "manual_xlsx" && mode !== "manual_pdf") {
    return NextResponse.json({ error: "Operación no disponible." }, { status: 404 });
  }
  const input = parseInvoice(await request.json().catch(() => null));
  if (!input) return NextResponse.json({ error: "Revisa los datos de la factura." }, { status: 400 });
  const { customer, issueDate, period, gross, base, tax, rate, lines, comment, reference } = input;
  if (mode === "manual_pdf") {
    return download(await buildInvoicePdf({number:"",date:invoiceDateLabel(issueDate),name:customer.name,nif:customer.nif,address:customer.address,city:customer.city,
      period:period?"Período: "+periodLabel(period):"",reference,comment,payment:customer.payment,test:true,
      lines:lines.map(l=>({...l,code:String(l.code)})),base,tax,rate,gross
    }),"Factura-manual-prueba.pdf","application/pdf");
  }
  const emptyRow = () => ["", "", "", "", "", "", "", "", ""];
  const rows: unknown[][] = [
    emptyRow(), emptyRow(),
    ["", "FACTURA", "", "", "DILAFE HOSTELERIA, S.L."],
    ["", "", "", "", "Av. de la Industria 37"],
    ["", "Número:", reference?"NO EMITIDA · REF. "+reference:"NO EMITIDA", "", "28108 Alcobendas, Madrid"],
    ["", "Fecha:", invoiceDateLabel(issueDate), "", "", "", "", "NIF", "B87896429"],
    ["", period ? "Período: "+periodLabel(period) : ""],
    ["", "Cliente:", customer.name, "", "", "Comentarios"],
    ["", "Domicilio:", customer.address, "", "", comment],
    ["", "Ciudad:", customer.city],
    ["", "N.I.F.:", customer.nif],
    emptyRow(),
    ["", "Código", "Artículo", "", "Unidades", "Precio Un.", "Subtotal", "% IVA", "Total con IVA"],
    ...lines.map(l=>["",l.code,l.concept,"","","",l.subtotal,l.rate,l.gross]),
    ...Array.from({ length: 14-lines.length }, emptyRow),
    ["", "Forma de pago", "", "Subtotal", "", "", "", "", base],
    ["", customer.payment, "", "Entrega a cuenta", "", "", "", "", ""],
    ["", "", "", "Base Imponible", "", "", "", "", base],
    ["", "", "", "I.V.A.", "", "", rate, "", ""],
    ["", "", "", "", 0, 0, tax, "", tax],
    ["", "", "", "Recargo Equivalencia", "", "", "", "", 0],
    emptyRow(),
    ["", "", "", "TOTAL FACTURA", "", "", "", gross, ""]
  ];
  const sheet = invoiceTemplateSheet("Factura de prueba", rows);
  sheet.manualPreview = true;
  sheet.merges?.push("B7:D7");
  if (sheet.rowHeights) {
    if(comment) sheet.rowHeights[8]=47;
    lines.forEach((_line,i)=>{sheet.rowHeights![i+13]=44;});
  }
  return new NextResponse(new Uint8Array(createDynamicWorkbook([sheet])), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": 'attachment; filename="factura-manual-prueba.xlsx"',
      "Cache-Control": "no-store"
    }
  });
}

export async function GET(request: NextRequest) {
  const mode = request.nextUrl.searchParams.get("mode") ?? "xlsx";
  const adminOnlyModes = new Set(["short_xlsx", "invoices_xlsx", "invoices_pdf"]);
  if (mode==="invoices_pdf" && (process.env.MANUAL_INVOICE_PREVIEW!=="1" || process.env.NEXT_PUBLIC_MANUAL_INVOICE_PREVIEW!=="1")) {
    return NextResponse.json({error:"No disponible."},{status:404});
  }

  if (adminOnlyModes.has(mode)) {
    const configuredAdminPin = process.env.ADMIN_PIN;
    const requestedAdminPin = request.headers.get("x-admin-pin") ?? "";

    if (!configuredAdminPin || requestedAdminPin !== configuredAdminPin) {
      return NextResponse.json({ error: "No autorizado." }, { status: 401 });
    }
  }

  const supabase = getSupabaseAdminClient();

  if (!supabase) {
    return NextResponse.json({ error: "Configura Supabase para usar el panel." }, { status: 503 });
  }

  const authorization = await authorizeReportRequest(request, supabase);

  if ("error" in authorization) {
    return authorization.error;
  }

  const auth = authorization.auth;
  const restrictedCompanyId = auth.kind === "client" ? auth.company.id : "";

  if (auth.kind !== "admin" && adminOnlyModes.has(mode)) {
    return NextResponse.json({ error: "No autorizado." }, { status: 401 });
  }

  if (mode === "options") {
    const options = await getReportOptions(supabase, restrictedCompanyId);

    if ("error" in options) {
      return NextResponse.json({ error: options.error }, { status: 400 });
    }

    return NextResponse.json({
      ...options,
      defaults: {
        ...defaultDateRange(),
        billingType: defaultBillingType(auth.kind === "client" ? auth.company : null),
        excludeCancelled: true
      },
      statuses: VALID_STATUSES
    });
  }

  const hasBillingTypeParam = request.nextUrl.searchParams.has("billing_type");
  const filters = readFilters(request);

  if (auth.kind === "client") {
    filters.companyId = restrictedCompanyId;
    filters.billingType = hasBillingTypeParam ? filters.billingType : defaultBillingType(auth.company);
  }
  const { orders, error } = await getReportOrders(supabase, filters);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }

  const lines = buildReportLines(orders, filters.billingType)
    .filter((line) => !filters.onlyCompanyBillable || line.lineCompanyInvoiceTotal > 0);
  const { summary, byBranch } = summarizeLines(lines);

  if (mode === "summary") {
    return NextResponse.json({
      filters,
      summary,
      byBranch,
      previewOrders: Array.from(new Map(lines.map((line) => [line.order.id, line.order])).values()).slice(0, 12).map((order) => ({
        id: order.id,
        created_at: order.created_at,
        customer_name: order.customer_name,
        company_name: order.companies?.name ?? "",
        branch_name: order.company_branches?.name ?? "",
        status: order.status,
        subtotal: Number(order.subtotal),
        subsidy_total: Number(order.subsidy_total),
        employee_total: orderEmployeeTotal(order),
        company_invoice_total: orderCompanyInvoiceTotal(order),
        total: Number(order.total)
      }))
    });
  }

  if (mode === "short_xlsx") {
    const filename = `informe-abreviado-${filters.dateFrom}_${filters.dateTo}.xlsx`;
    const workbook = createShortReportWorkbook(lines);

    return new NextResponse(workbook, {
      headers: {
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      }
    });
  }

  let comment = "";
  let payment: string | undefined;
  if (mode === "invoices_pdf" || mode === "invoices_xlsx") {
    try {
      const value=parseInvoiceComment(decodeURIComponent(request.headers.get("x-invoice-comment")??""));
      if(value===null) throw new Error();
      comment=value;
      if(process.env.MANUAL_INVOICE_PREVIEW==="1" && process.env.NEXT_PUBLIC_MANUAL_INVOICE_PREVIEW==="1") {
        payment=paymentOverride(decodeURIComponent(request.headers.get("x-invoice-payment")??""));
      }
    } catch { return NextResponse.json({error:"Revisa los comentarios: máximo cinco líneas."},{status:400}); }
  }
  if (mode === "invoices_pdf") {
    const invoiceDate=request.nextUrl.searchParams.get("invoice_date")??"";
    const invoiceNumber=request.nextUrl.searchParams.get("invoice_number")?.trim()??"";
    if(!isDateInput(invoiceDate)||!(/^[a-z0-9][a-z0-9 ._/-]{0,39}$/i.test(invoiceNumber))) return NextResponse.json({error:"Revisa la fecha y el número."},{status:400});
    const options=await getReportOptions(supabase, filters.companyId);
    if ("error" in options) return NextResponse.json({error:"No se pudieron verificar los destinatarios fiscales."},{status:503});
    const input=lines.filter(l=>l.lineCompanyInvoiceTotal>0 && l.order.company_branches?.id).map(l=>({
      amount:l.lineCompanyInvoiceTotal,branch:l.order.company_branches as NonNullable<ReportOrder["company_branches"]>,
      companyName:l.order.companies?.name,quantity:Number(l.item?.quantity??1),type:productReportType(l)
    }));
    if(!input.length || !input.every(isBureauVeritasInvoiceCandidate)) return NextResponse.json({error:"Filtra por Bureau Veritas y un período con pedidos facturables."},{status:400});
    const recipients=buildInvoiceRecipientGroups(input,options.branches);
    if(recipients.length!==1) return NextResponse.json({error:"Selecciona un único destinatario fiscal."},{status:400});
    const entry=recipients[0], b=entry.branch;
    if(!b.fiscal_name || !b.tax_id || !b.fiscal_address || !b.fiscal_city || !b.fiscal_postal_code) return NextResponse.json({error:"El destinatario no tiene todos sus datos fiscales."},{status:400});
    const groups=Array.from(entry.groups.values()).filter(g=>g.amount>0).sort((a,b)=>a.type.localeCompare(b.type,"es"));
    const c:InvoiceDocument={number:"",date:"",name:b.fiscal_name,nif:b.tax_id,address:b.fiscal_address,city:[b.fiscal_postal_code,b.fiscal_city].join(" "),
      payment:bvPayment,period:"",test:true,lines:[],base:0,tax:0,rate:.1,gross:0};
    return download(await buildInvoicePdf(bureauDocument({invoiceDate,invoiceNumber,comment,payment},c,groups,filters)),"Factura-Bureau-Veritas-prueba.pdf","application/pdf");
  }

  if (mode === "invoices_xlsx") {
    const invoiceDate = request.nextUrl.searchParams.get("invoice_date")?.trim() ?? "";
    const invoiceNumber = request.nextUrl.searchParams.get("invoice_number")?.trim() ?? "";

    if (!isDateInput(invoiceDate) || !invoiceNumber) {
      return NextResponse.json({ error: "Fecha y numero de factura son obligatorios." }, { status: 400 });
    }

    const invoiceLines = lines.filter((line) => line.lineCompanyInvoiceTotal > 0 && line.order.company_branches);
    const containsOnlyBureauVeritas = invoiceLines.length > 0 && invoiceLines.every((line) => isBureauVeritasInvoiceCandidate({
      branch: line.order.company_branches as NonNullable<ReportOrder["company_branches"]>,
      companyName: line.order.companies?.name
    }));
    const filename = containsOnlyBureauVeritas
      ? `factura-bureau-veritas-inversiones-${filters.dateFrom}_${filters.dateTo}.xlsx`
      : `facturas-${filters.dateFrom}_${filters.dateTo}.xlsx`;
    const options = await getReportOptions(supabase, filters.companyId);
    const availableBranches = "error" in options ? [] : options.branches;
    const workbook = createTemplateInvoicesWorkbook(lines, filters, { invoiceDate, invoiceNumber, comment, payment }, availableBranches);

    return new NextResponse(workbook, {
      headers: {
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      }
    });
  }

  let companyName = auth.kind === "client" ? auth.company.name : "todos-clientes";

  if (auth.kind === "admin" && filters.companyId) {
    const options = await getReportOptions(supabase);
    companyName = !("error" in options) ? options.companies.find((company) => company.id === filters.companyId)?.name ?? "cliente" : "cliente";
  }

  const filename = `informe-${slugify(companyName)}-${filters.dateFrom}_${filters.dateTo}.xlsx`;
  const workbook = createWorkbook(lines, byBranch);

  return new NextResponse(workbook, {
    headers: {
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    }
  });
}
