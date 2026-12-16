import {
  formatCompanyDisplayName,
  formatOrderDateTime,
  formatThermalCurrency,
  fulfillmentTypeLabel,
  hasThermalTicketSubsidy,
  isLocalOrder,
  metadataEntryValues,
  ORDER_STATUS_LABELS,
  orderHasDeferredMenuSelection,
  orderCompanyInvoiceTotal,
  orderEmployeeTotal,
  thermalTicketProducts,
  thermalComplementLine,
  orderReference,
  requestedTimeLabel,
  thermalOptionValue,
  thermalPaymentLabel,
  thermalTicketText
} from "@/lib/order-ticket";
import type { AdminOrder } from "@/lib/types";

type ThermalTicketProps = {
  className?: string;
  order: AdminOrder;
};

export function ThermalTicket({ className = "hidden print:block thermal-ticket", order }: ThermalTicketProps) {
  const companyName = order.companies?.name ?? "Cliente principal";
  const branchName = formatCompanyDisplayName(order.company_branches?.name ?? "Sin empresa interna");
  const localOrder = isLocalOrder(order);
  const {products,complements}=thermalTicketProducts(order);

  return (
    <section className={className}>
      <header className="ticket-center">
        <h1 className="ticket-primary-client">{thermalTicketText(companyName).toUpperCase()}</h1>
      </header>
      <div className="ticket-separator" />
      <p className="ticket-highlight">REF: {orderReference(order.id)}</p>
      <p>FECHA: {formatOrderDateTime(order.created_at)}</p>
      <p>CLIENTE: {thermalTicketText(order.customer_name)}</p>
      <div className="ticket-field-block">
        <p className="ticket-field-label">EMPRESA</p>
        <p className="ticket-field-value">&gt; {thermalTicketText(branchName)}</p>
      </div>
      <div className="ticket-field-block">
        <p className="ticket-field-label">MODALIDAD</p>
        <p className="ticket-field-value">&gt; {thermalTicketText(fulfillmentTypeLabel(order.fulfillment_type)).toUpperCase()}</p>
      </div>
      {localOrder ? (
        <div className="ticket-field-block">
          <p className="ticket-field-label">HORA PREVISTA</p>
          <p className="ticket-field-value">&gt; {thermalTicketText(requestedTimeLabel(order.requested_time))}</p>
        </div>
      ) : null}
      {orderHasDeferredMenuSelection(order) ? (
        <div className="ticket-field-block">
          <p className="ticket-field-label">PLATOS</p>
          <p className="ticket-field-value">&gt; ELEGIR AL LLEGAR SEGUN DISPONIBILIDAD</p>
        </div>
      ) : null}
      {!localOrder && order.companies?.delivery_address ? (
        <div className="ticket-field-block">
          <p className="ticket-field-label">DIRECCION</p>
          <p className="ticket-field-value">&gt; {thermalTicketText(order.companies.delivery_address)}</p>
        </div>
      ) : null}
      <div className="ticket-separator" />
      {products.length>0 && <p className="ticket-section-title">PRODUCTOS</p>}
      {products.map(({item,options}) => (
        <div key={item.id} className="ticket-item">
          <div className="ticket-item-main">
            <span>{item.quantity}x</span>
            <span className="ticket-item-name">{thermalTicketText(item.name)}</span>
            <span className="ticket-item-price">{formatThermalCurrency(Number(item.total_price))}</span>
          </div>
          {options.map((entry) => (
            <div key={`${item.id}-${entry.key}`} className="ticket-option-block">
              <p className="ticket-option-label">{thermalTicketText(entry.label).toUpperCase()}</p>
              {metadataEntryValues(entry).map((value) => (
                <p key={`${item.id}-${entry.key}-${value}`} className="ticket-option">
                  &gt; {thermalOptionValue(entry.key, value)}
                </p>
              ))}
            </div>
          ))}
        </div>
      ))}
      {complements.length>0 && <div className="ticket-field-block">
        {products.length>0 && <div className="ticket-separator" />}
        <p className="ticket-section-title">COMPLEMENTOS</p>
        {complements.map((c,index)=><p key={index} className="ticket-field-value">{thermalComplementLine(c)}</p>)}
      </div>}
      {order.notes ? (
        <>
          <div className="ticket-separator" />
          <p className="ticket-note">OBSERVACIONES: {thermalTicketText(order.notes)}</p>
        </>
      ) : null}
      <div className="ticket-separator" />
      <div className="ticket-total"><span>Subtotal</span><span>{formatThermalCurrency(Number(order.subtotal))}</span></div>
      {hasThermalTicketSubsidy(order) ? (
        <div className="ticket-total"><span>Subvencion</span><span>-{formatThermalCurrency(Number(order.subsidy_total))}</span></div>
      ) : null}
      <div className="ticket-total"><span>Factura empresa</span><span>{formatThermalCurrency(orderCompanyInvoiceTotal(order))}</span></div>
      <div className="ticket-total ticket-total-strong"><span>Total empleado</span><span>{formatThermalCurrency(orderEmployeeTotal(order))}</span></div>
      <div className="ticket-separator" />
      <p className="ticket-highlight">ESTADO DE PAGO:</p>
      <p className="ticket-payment-status">{thermalTicketText(thermalPaymentLabel(order)).toUpperCase()}</p>
      {!localOrder ? <p>ESTADO PEDIDO: {thermalTicketText(ORDER_STATUS_LABELS[order.status])}</p> : null}
      <div className="ticket-separator" />
      <p className="ticket-center">Gracias por confiar en Matica.</p>
      <div className="ticket-cut-mark" aria-hidden="true" />
    </section>
  );
}
