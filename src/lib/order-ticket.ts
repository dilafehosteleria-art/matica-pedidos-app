import { CATEGORIES, PRODUCTS } from "./constants.ts";
import { formatCurrency } from "./format.ts";
import { buildOrderItemOptionLines, normalizeOrderOptionValue } from "./order-metadata.ts";
import { operationalPaymentLabel } from "./payment-display.ts";
import type { AdminOrder, FulfillmentType, OrderItem, OrderStatus } from "./types.ts";

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  pendiente_pago: "Pendiente pago",
  nuevo: "Nuevo",
  preparando: "En preparación",
  listo: "Listo",
  entregado: "Entregado",
  cancelado: "Cancelado"
};

const METADATA_LABELS: Record<string, string> = {
  categoria: "Categoría",
  first_course: "Primer plato",
  second_course: "Segundo plato",
  side: "Guarnición",
  sides: "Guarniciones",
  drink_or_dessert: "Bebida o postre",
  plate: "Plato único",
  salad_size: "Tamaño ensalada",
  salad_base: "Base ensalada",
  protein: "Proteína",
  toppings: "Toppings",
  dressing: "Aliño",
  sandwich: "Bocadillo",
  filling: "Relleno/base",
  sauce: "Salsa",
  wrap_base: "Base",
  wrap_protein: "Proteína",
  wrap_toppings: "Toppings",
  wrap_sauces: "Salsas",
  main_protein: "Proteína principal",
  drink: "Bebida",
  dessert: "Postre",
  bread: "Pan",
  cutlery: "Cubiertos",
  suplementos: "Suplementos"
};

export type MetadataEntry = {
  key: string;
  label: string;
  value: string;
  values?: string[];
};

export function orderReference(orderId: string) {
  return orderId.slice(0, 8).toUpperCase();
}

export function formatOrderDateTime(value: string | Date) {
  const date = typeof value === "string" ? new Date(value) : value;

  return new Intl.DateTimeFormat("es-ES", {
    timeZone: "Europe/Madrid",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}

export function thermalTicketText(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\u00a0/g, " ")
    .replace(/\u20ac/g, "EUR")
    .replace(/[^\x20-\x7E\r\n]/g, "");
}

export function thermalOptionValue(key: string, value: string) {
  const text = thermalTicketText(value);
  return key === "bread" || key === "cutlery" ? text.toUpperCase() : text;
}

export function formatThermalCurrency(value: number) {
  return thermalTicketText(formatCurrency(value));
}

export function metadataEntries(metadata?: Record<string, string> | null): MetadataEntry[] {
  if (!metadata) {
    return [];
  }

  return Object.entries(metadata)
    .filter(([key, value]) => Boolean(value) && !key.startsWith("_") && key !== "display_name")
    .map(([key, value]) => ({
      key,
      label: METADATA_LABELS[key] ?? key.replaceAll("_", " ").replace(/^\w/, (letter) => letter.toUpperCase()),
      value: normalizeOrderOptionValue(key, value)
    }));
}

export function formatMetadataInline(metadata?: Record<string, string> | null) {
  return metadataEntries(metadata)
    .map((entry) => `${entry.label}: ${entry.value}`)
    .join(" · ");
}

export function metadataEntryValues(entry: Pick<MetadataEntry, "value" | "values">) {
  if (entry.values?.length) {
    return entry.values;
  }

  return entry.value
    .split(/\r?\n/)
    .map((value) => value.trim())
    .filter(Boolean);
}

export function orderItemOptionLines(metadata?: Record<string, string> | null): MetadataEntry[] {
  return buildOrderItemOptionLines(metadata).map((entry) =>
    entry.key === "sides" && entry.values.length === 1
      ? { ...entry, label: "Guarnición doble" }
      : entry
  );
}

const catalogCategory=new Map(CATEGORIES.map(c=>[c.id,c.slug]));
const catalogItem=new Map(PRODUCTS.map(p=>[p.id,{kind:p.product_type,category:catalogCategory.get(p.category_id)}]));
const normalizeTicketExtra=(value:string)=>value.trim().normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/\s+/g," ");
type ExtraGroup="dessert"|"drink"|"extra"|"bread"|"cutlery";
const extraOrder:Record<ExtraGroup,number>={dessert:0,drink:1,extra:2,bread:3,cutlery:4};
const optionalKeys:Record<string,ExtraGroup>={
  dessert:"dessert",additional_dessert:"dessert",extra_dessert:"dessert",drink:"drink",
  additional_drink:"drink",extra_drink:"drink",second_drink:"drink",drinks:"drink",bread:"bread",cutlery:"cutlery"
};
const notAnItem=/^(?:no(?: gracias| enviar pan| aplica)?|ningun[oa]?|sin (?:bebida|postre|pan|cubiertos?)|n\/a|[-–—]+)$/i;
const accepted=(value:string)=>/^(?:si(?:\s|$)|true$|1$|enviar pan$|incluir cubiertos$)/.test(normalizeTicketExtra(value));

function standaloneExtra(item:OrderItem):ExtraGroup|null {
  const idea=item.product_id?catalogItem.get(item.product_id):undefined;
  const category=normalizeTicketExtra(item.metadata?.categoria??"");
  const name=normalizeTicketExtra(item.name);
  if(/^pan(?:ecillo)?$/.test(name))return "bread";
  if(/^(?:set de )?cubiertos?$/.test(name))return "cutlery";
  if(idea?.kind==="drink"||category==="bebidas"||/^(?:escoge tu bebida|bebida adicional|agua(?: mineral| con gas)?|coca[- ]?cola(?: zero)?|nestea(?: de limon| limon)?|lipton(?: limon)?|aquarius|fanta(?: naranja| limon)?)$/.test(name))return "drink";
  if(idea?.kind==="dessert"||category==="postres"||/^(?:escoge tu postre|postre adicional|flan(?: de queso)?|natillas|cookie|gelatina|yogur(?: de frutas)?|manzana|platano)$/.test(name))return "dessert";
  if(idea?.category==="otros"||category==="otros")return "extra";
  return null;
}

export function thermalTicketProducts(order:Pick<AdminOrder,"order_items"|"fulfillment_type">) {
  const products:{item:OrderItem;options:MetadataEntry[]}[]=[];
  const complements=new Map<string,{name:string;quantity:number;group:ExtraGroup}>();
  const add=(name:string,quantity:number,group:ExtraGroup)=>{
    const trimmed=name.trim();
    if(!trimmed||notAnItem.test(normalizeTicketExtra(trimmed))||!Number.isInteger(quantity)||quantity<1)return;
    const k=group+":"+normalizeTicketExtra(trimmed);
    const prev=complements.get(k);
    if(prev) prev.quantity+=quantity;
    else complements.set(k,{name:trimmed,quantity,group});
  };
  if(isLocalOrder(order)) return {products:order.order_items.map(item=>({item,options:orderItemOptionLines(item.metadata)})),complements:[]};
  for(const item of order.order_items){
    const options=orderItemOptionLines(item.metadata);
    const standalone=standaloneExtra(item);
    const qty=Number(item.quantity);
    if(standalone==="bread"||standalone==="cutlery"){
      add(standalone==="bread"?"Pan":"Cubierto",qty,standalone);
      continue;
    }
    const retained:MetadataEntry[]=[];
    const selectedNames=new Set<string>();
    for(const entry of options){
      const group=entry.key==="drink_or_dessert"?(entry.label==="Postre"?"dessert":"drink"):optionalKeys[entry.key];
      if(!group){retained.push(entry);continue;}
      for(const value of metadataEntryValues(entry)){
        if(group==="bread"||group==="cutlery"){
          if(accepted(value))add(group==="bread"?"Pan":"Cubierto",qty,group);
        }else if(!notAnItem.test(normalizeTicketExtra(value))){
          selectedNames.add(normalizeTicketExtra(value));
          add(value,qty,group);
        }
      }
    }
    if(standalone && !retained.length){
      if(!selectedNames.size && !options.some(o=>o.key==="drink"||o.key==="dessert"||o.key==="drink_or_dessert"))add(item.name,qty,standalone);
    }else{
      products.push({item,options:retained});
    }
  }
  return {products,complements:[...complements.values()].sort((a,b)=>extraOrder[a.group]-extraOrder[b.group])};
}

export function thermalComplementLine(complement:{name:string;quantity:number}){
  return (complement.quantity>1?`${complement.quantity}x `:"")+thermalTicketText(complement.name);
}

function companyName(order: AdminOrder) {
  return order.companies?.name ?? "Cliente principal";
}

function companyAddress(order: AdminOrder) {
  return order.companies?.delivery_address?.trim() ?? "";
}

export function isLocalOrder(order: Pick<AdminOrder, "fulfillment_type">) {
  return order.fulfillment_type === "dine_in" || order.fulfillment_type === "pickup";
}

export function fulfillmentTypeLabel(value?: FulfillmentType | null) {
  if (value === "dine_in") return "Local · Comer aquí";
  if (value === "pickup") return "Local · Recoger";
  return "Entrega en empresa";
}

export function requestedTimeLabel(value?: string | null) {
  return value?.slice(0, 5) || "Sin hora indicada";
}

export function orderHasDeferredMenuSelection(order: Pick<AdminOrder, "menu_selection_mode">) {
  return order.menu_selection_mode === "on_arrival";
}

function branchName(order: AdminOrder) {
  return order.company_branches?.name ?? "Sin empresa interna";
}

function itemLine(item: OrderItem) {
  return `${item.quantity} x ${item.name}`;
}

function thermalItemLine(item: OrderItem) {
  return `${item.quantity}x ${thermalTicketText(item.name)} - ${formatThermalCurrency(Number(item.total_price))}`;
}

export function orderEmployeeTotal(order: Pick<AdminOrder, "employee_total" | "total">) {
  return Number(order.employee_total ?? order.total);
}

export function hasThermalTicketSubsidy(order: Pick<AdminOrder, "subsidy_total">) {
  const subsidy = Number(order.subsidy_total);
  return Number.isFinite(subsidy) && Math.round(subsidy * 100) > 0;
}

export function orderCompanyInvoiceTotal(order: Pick<AdminOrder, "company_invoice_total" | "subsidy_total">) {
  return Number(order.company_invoice_total ?? order.subsidy_total);
}

export function thermalPaymentLabel(
  order: Pick<AdminOrder, "payment_method" | "payment_status" | "employee_total" | "company_invoice_total">
) {
  if (Number(order.employee_total ?? 0) === 0 && Number(order.company_invoice_total ?? 0) > 0) {
    return "Pago a cargo de empresa";
  }

  if (order.payment_method && order.payment_method !== "pay_on_delivery") {
    return order.payment_status === "paid" ? "Pago online" : operationalPaymentLabel(order);
  }

  return "Pago a la entrega";
}

export function formatCompanyDisplayName(value: string) {
  const normalized = value.trim().replace(/\s+/g, " ");

  if (!normalized || normalized !== normalized.toUpperCase() || normalized.length <= 4) {
    return normalized;
  }

  return normalized
    .toLowerCase()
    .split(" ")
    .map((word) => {
      if (word.length <= 2) {
        return word.toUpperCase();
      }

      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}

export function buildOrderPlainText(order: AdminOrder) {
  const localOrder = isLocalOrder(order);
  const lines = [
    "MATICA FRESH FOOD",
    localOrder ? fulfillmentTypeLabel(order.fulfillment_type).toUpperCase() : "SERVICIO DE ENTREGA PARA EMPRESAS",
    "",
    `Referencia: ${orderReference(order.id)}`,
    `Fecha/hora: ${formatOrderDateTime(order.created_at)}`,
    "",
    "CLIENTE PRINCIPAL",
    companyName(order),
    "",
    "EMPRESA",
    formatCompanyDisplayName(branchName(order)),
    "",
    "MODALIDAD",
    fulfillmentTypeLabel(order.fulfillment_type),
    ...(localOrder ? [`Hora prevista de llegada: ${requestedTimeLabel(order.requested_time)}`] : []),
    ...(orderHasDeferredMenuSelection(order)
      ? ["", "PLATOS", "Se eligen al llegar según disponibilidad"]
      : []),
    ...(!localOrder && companyAddress(order) ? ["", "DIRECCIÓN DE ENTREGA", companyAddress(order)] : []),
    "",
    "DATOS CLIENTE",
    `Nombre: ${order.customer_name}`,
    `Teléfono: ${order.customer_phone}`,
    `Email: ${order.customer_email}`,
    "",
    "PRODUCTOS"
  ];

  for (const item of order.order_items) {
    lines.push(itemLine(item));
    for (const entry of orderItemOptionLines(item.metadata)) {
      lines.push("", entry.label.toUpperCase());
      for (const value of metadataEntryValues(entry)) {
        lines.push(`> ${value}`);
      }
    }
    lines.push("");
  }

  if (order.notes) {
    lines.push("", "OBSERVACIONES", order.notes);
  }

  lines.push(
    "",
    "TOTALES",
    `Subtotal: ${formatCurrency(Number(order.subtotal))}`,
    `Subvención: -${formatCurrency(Number(order.subsidy_total))}`,
    `Factura empresa: ${formatCurrency(orderCompanyInvoiceTotal(order))}`,
    `Total empleado: ${formatCurrency(orderEmployeeTotal(order))}`,
    "",
    "ESTADO DE PAGO",
    operationalPaymentLabel(order).toUpperCase(),
    "",
    ...(!localOrder ? [`Estado pedido: ${ORDER_STATUS_LABELS[order.status]}`, ""] : []),
    "Gracias por confiar en Matica."
  );

  return lines.join("\n");
}

export function buildThermalOrderPlainText(order: AdminOrder) {
  const localOrder = isLocalOrder(order);
  const lines = [
    thermalTicketText(companyName(order)).toUpperCase(),
    "------------------------------",
    `REF: ${orderReference(order.id)}`,
    `FECHA: ${thermalTicketText(formatOrderDateTime(order.created_at))}`,
    `CLIENTE: ${thermalTicketText(order.customer_name)}`,
    "",
    "EMPRESA",
    `> ${thermalTicketText(formatCompanyDisplayName(branchName(order)))}`,
    "",
    "MODALIDAD",
    `> ${thermalTicketText(fulfillmentTypeLabel(order.fulfillment_type)).toUpperCase()}`,
    ...(localOrder ? ["HORA PREVISTA", `> ${thermalTicketText(requestedTimeLabel(order.requested_time))}`] : []),
    ...(orderHasDeferredMenuSelection(order) ? ["PLATOS", "> ELEGIR AL LLEGAR SEGUN DISPONIBILIDAD"] : []),
    ...(!localOrder && companyAddress(order) ? ["", "DIRECCION", `> ${thermalTicketText(companyAddress(order))}`] : []),
    "------------------------------"
  ];

  const {products,complements}=thermalTicketProducts(order);
  if(products.length) lines.push("PRODUCTOS");
  for (const {item,options} of products) {
    lines.push(thermalItemLine(item));
    for (const entry of options) {
      lines.push(thermalTicketText(entry.label).toUpperCase());
      for (const value of metadataEntryValues(entry)) {
        lines.push(`> ${thermalOptionValue(entry.key, value)}`);
      }
    }
    lines.push("");
  }
  if(complements.length) lines.push("COMPLEMENTOS",...complements.map(thermalComplementLine),"");

  if (order.notes) {
    lines.push("------------------------------", `OBSERVACIONES: ${thermalTicketText(order.notes)}`);
  }

  lines.push(
    "------------------------------",
    `Subtotal: ${formatThermalCurrency(Number(order.subtotal))}`,
    ...(hasThermalTicketSubsidy(order) ? [`Subvencion: -${formatThermalCurrency(Number(order.subsidy_total))}`] : []),
    `Factura empresa: ${formatThermalCurrency(orderCompanyInvoiceTotal(order))}`,
    `Total empleado: ${formatThermalCurrency(orderEmployeeTotal(order))}`,
    "------------------------------",
    "ESTADO DE PAGO:",
    thermalTicketText(thermalPaymentLabel(order)).toUpperCase(),
    ...(!localOrder ? [`ESTADO PEDIDO: ${thermalTicketText(ORDER_STATUS_LABELS[order.status])}`] : []),
    "------------------------------",
    "Gracias por confiar en Matica."
  );

  return lines.join("\n").replace(/\n{3,}/g, "\n\n");
}
