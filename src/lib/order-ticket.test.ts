import assert from "node:assert/strict";
import test from "node:test";
import type { AdminOrder } from "@/lib/types";

const ticketModulePath = "./order-ticket.ts";
const { buildOrderPlainText, buildThermalOrderPlainText, formatCompanyDisplayName, thermalTicketText } =
  await import(ticketModulePath);

function baseOrder(overrides: Partial<AdminOrder> = {}): AdminOrder {
  return {
    id: "12345678-1234-4000-8000-123456789abc",
    created_at: "2026-06-25T10:30:00.000Z",
    status_updated_at: null,
    customer_id: null,
    company_id: "company-id",
    company_branch_id: "branch-id",
    customer_name: "Cliente Test",
    customer_email: "cliente@example.com",
    customer_phone: "600000000",
    status: "nuevo",
    payment_method: "pay_on_delivery",
    payment_status: "paid",
    subtotal: 7.5,
    subsidy_total: 1,
    employee_total: 6.5,
    company_invoice_total: 1,
    total: 6.5,
    notes: null,
    delivery_window: "13:00 - 14:00",
    companies: { name: "Bureau Veritas", delivery_address: "Calle Test 1" },
    company_branches: { name: "BUREAU VERITAS IBERIA" },
    order_items: [
      {
        id: "item-id",
        order_id: "12345678-1234-4000-8000-123456789abc",
        product_id: "product-id",
        name: "Diseña tu wrap",
        quantity: 1,
        unit_price: 7.5,
        base_price: 7.5,
        subsidy_amount: 1,
        total_price: 7.5,
        metadata: {
          wrap_base: "Tortilla trigo",
          wrap_protein: "Pollo",
          wrap_toppings: "Tomate, Queso fresco, Zanahoria",
          wrap_sauces: "Yogur"
        }
      }
    ],
    ...overrides
  };
}

test("formatea nombres de empresa largos sin forzar mayúsculas compactas", () => {
  assert.equal(formatCompanyDisplayName("BUREAU VERITAS IBERIA"), "Bureau Veritas Iberia");
  assert.equal(formatCompanyDisplayName("ICF"), "ICF");
});

test("el texto plano de email usa bloques de ticket y una línea por selección", () => {
  const plainText = buildOrderPlainText(baseOrder());

  assert.match(plainText, /EMPRESA\nBureau Veritas Iberia/);
  assert.match(plainText, /BASE\n> Tortilla trigo/);
  assert.match(plainText, /PROTEÍNA\n> Pollo/);
  assert.match(plainText, /INGREDIENTES\n> Tomate\n> Queso fresco\n> Zanahoria/);
  assert.doesNotMatch(plainText, /> Ingredientes: Tomate, Queso fresco, Zanahoria/);
  assert.doesNotMatch(plainText, /Guarnición:/);
});

test("el ticket termico usa EUR y texto compatible con impresoras termicas", () => {
  const ticket = buildThermalOrderPlainText(baseOrder());

  assert.match(ticket, /7,50 EUR/);
  assert.match(ticket, /EMPRESA\n> Bureau Veritas Iberia/);
  assert.match(ticket, /DIRECCION\n> Calle Test 1/);
  assert.doesNotMatch(ticket, /\u20ac/);
  assert.doesNotMatch(ticket, /[^\x20-\x7E\r\n]/);
  assert.equal(thermalTicketText("Menú del día · 10,00 €"), "Menu del dia  10,00 EUR");
});

test("el pan de pedidos nuevos y antiguos se lee en el panel y se imprime en ASCII", () => {
  for (const [bread, plain, thermal] of [["Sí", "Sí", "SI"], ["S\u00c3\u00ad", "Sí", "SI"], ["No", "No", "NO"]]) {
    const order = baseOrder();
    order.order_items[0].metadata = { bread };
    assert.ok(buildOrderPlainText(order).includes(`PAN\n> ${plain}\n`));
    const ticket=buildThermalOrderPlainText(order);
    if(thermal==="SI") assert.match(ticket,/COMPLEMENTOS\nPan\n/);
    else assert.doesNotMatch(ticket,/COMPLEMENTOS|\nPAN\n|\nPan\n/);
  }
});

test("el ticket termico imprime pago online para Stripe pagado", () => {
  const ticket = buildThermalOrderPlainText(
    baseOrder({
      payment_method: "stripe_card",
      payment_status: "paid"
    })
  );

  assert.match(ticket, /PAGO ONLINE/);
  assert.doesNotMatch(ticket, /PAGADO ONLINE/);
});

test("el ticket termico conserva pago a la entrega cuando aplica", () => {
  const ticket = buildThermalOrderPlainText(
    baseOrder({
      payment_method: "pay_on_delivery",
      payment_status: "paid"
    })
  );

  assert.match(ticket, /PAGO A LA ENTREGA/);
});

test("los pedidos locales destacan modalidad, hora y platos al llegar sin direccion de reparto", () => {
  const localOrder = baseOrder({
    fulfillment_type: "dine_in",
    requested_time: "14:15",
    menu_selection_mode: "on_arrival"
  });
  const plainText = buildOrderPlainText(localOrder);
  const ticket = buildThermalOrderPlainText(localOrder);

  assert.match(plainText, /MODALIDAD\nLocal · Comer aquí/);
  assert.match(plainText, /Hora prevista de llegada: 14:15/);
  assert.match(plainText, /Se eligen al llegar según disponibilidad/);
  assert.doesNotMatch(plainText, /DIRECCIÓN DE ENTREGA/);
  assert.doesNotMatch(plainText, /Estado pedido:/);
  assert.match(ticket, /LOCAL +COMER AQUI/);
  assert.match(ticket, /HORA PREVISTA\n> 14:15/);
  assert.match(ticket, /ELEGIR AL LLEGAR SEGUN DISPONIBILIDAD/);
  assert.doesNotMatch(ticket, /DIRECCION\n/);
  assert.doesNotMatch(ticket, /ESTADO PEDIDO:/);
});

test("el ticket termico mantiene guarnicion debajo del segundo plato", () => {
  const ticket = buildThermalOrderPlainText(
    baseOrder({
      order_items: [
        {
          id: "daily-menu-item",
          order_id: "12345678-1234-4000-8000-123456789abc",
          product_id: "daily-menu",
          name: "Menú del día",
          quantity: 1,
          unit_price: 13,
          base_price: 13,
          subsidy_amount: 4,
          total_price: 13,
          metadata: {
            display_name: "Menú del día",
            first_course: "Crema de verduras",
            second_course: "Pollo al horno",
            side: "Patatas panaderas",
            drink_or_dessert: "Agua mineral",
            bread: "Sí"
          }
        }
      ],
      subtotal: 13,
      subsidy_total: 4,
      employee_total: 9,
      company_invoice_total: 4,
      total: 9
    })
  );

  assert.ok(ticket.indexOf("SEGUNDO\n> Pollo al horno") < ticket.indexOf("GUARNICION\n> Patatas panaderas"));
  assert.ok(ticket.indexOf("GUARNICION\n> Patatas panaderas") < ticket.indexOf("COMPLEMENTOS\nAgua mineral\nPan"));
});

test("el ticket termico coloca ingredientes de ensalada debajo del primero en menu del dia", () => {
  const ticket = buildThermalOrderPlainText(
    baseOrder({
      order_items: [
        {
          id: "daily-menu-salad-item",
          order_id: "12345678-1234-4000-8000-123456789abc",
          product_id: "daily-menu",
          name: "Menú del día",
          quantity: 1,
          unit_price: 13,
          base_price: 13,
          subsidy_amount: 4,
          total_price: 13,
          metadata: {
            display_name: "Menú del día",
            first_course: "Ensalada a tu manera",
            salad_size: "Tamaño Pequeño 750ML",
            salad_base: "Quinoa",
            protein: "Atún",
            toppings: "Huevo, Maíz, Tomate",
            dressing: "Sal y Vinagre",
            second_course: "Pollo al teriyaki",
            side: "Verduritas asadas",
            drink_or_dessert: "Lipton Limón",
            bread: "No"
          }
        }
      ],
      subtotal: 13,
      subsidy_total: 4,
      employee_total: 9,
      company_invoice_total: 4,
      total: 9
    })
  );

  assert.ok(ticket.indexOf("PRIMERO\n> Ensalada a tu manera") < ticket.indexOf("TAMANO\n> Tamano Pequeno 750ML"));
  assert.ok(ticket.indexOf("TAMANO\n> Tamano Pequeno 750ML") < ticket.indexOf("BASES\n> Quinoa"));
  assert.ok(ticket.indexOf("TOPPINGS\n> Huevo\n> Maiz\n> Tomate") < ticket.indexOf("SEGUNDO\n> Pollo al teriyaki"));
  assert.ok(ticket.indexOf("SEGUNDO\n> Pollo al teriyaki") < ticket.indexOf("GUARNICION\n> Verduritas asadas"));
});

test("el ticket termico de medio menu muestra ensalada 1000 ml por bloques", () => {
  const ticket = buildThermalOrderPlainText(
    baseOrder({
      order_items: [
        {
          id: "half-menu-item",
          order_id: "12345678-1234-4000-8000-123456789abc",
          product_id: "half-menu",
          name: "Medio menú",
          quantity: 1,
          unit_price: 10,
          base_price: 10,
          subsidy_amount: 3.5,
          total_price: 10,
          metadata: {
            display_name: "Medio menú",
            plate: "Ensalada a tu manera",
            salad_size: "Tamaño Mediano 1000ML",
            salad_base: "Arroz integral, Mézclum",
            protein: "Pollo",
            toppings: "Tomate, Pepino, Maíz",
            dressing: "Vinagreta balsámica",
            drink_or_dessert: "Agua mineral",
            bread: "No"
          }
        }
      ],
      subtotal: 10,
      subsidy_total: 3.5,
      employee_total: 6.5,
      company_invoice_total: 3.5,
      total: 6.5
    })
  );

  assert.match(ticket, /TAMANO\n> Tamano Mediano 1000ML/);
  assert.match(ticket, /BASES\n> Arroz integral\n> Mezclum/);
  assert.match(ticket, /TOPPINGS\n> Tomate\n> Pepino\n> Maiz/);
});

test("el ticket termico ICF muestra precio real y pago a cargo de empresa", () => {
  const ticket = buildThermalOrderPlainText(
    baseOrder({
      companies: { name: "ICF", delivery_address: "Calle ICF 1" },
      company_branches: { name: "ICF" },
      payment_method: "pay_on_delivery",
      payment_status: "paid",
      subtotal: 13,
      subsidy_total: 0,
      employee_total: 0,
      company_invoice_total: 13,
      total: 0,
      order_items: [
        {
          id: "icf-item",
          order_id: "12345678-1234-4000-8000-123456789abc",
          product_id: "daily-menu",
          name: "Menú del día",
          quantity: 1,
          unit_price: 13,
          base_price: 13,
          subsidy_amount: 0,
          total_price: 13,
          metadata: {
            display_name: "Menú del día",
            first_course: "Crema de verduras",
            second_course: "Pollo al horno",
            side: "Patatas panaderas",
            drink_or_dessert: "Agua mineral",
            bread: "Sí"
          }
        }
      ]
    })
  );

  assert.match(ticket, /1x Menu del dia - 13,00 EUR/);
  assert.match(ticket, /Factura empresa: 13,00 EUR/);
  assert.match(ticket, /Total empleado: 0,00 EUR/);
  assert.match(ticket, /PAGO A CARGO DE EMPRESA/);
  assert.doesNotMatch(ticket, /^Subvencion:/m);
});

test("el ticket termico destaca cubiertos sin emoji y con suplemento", () => {
  const ticket = buildThermalOrderPlainText(
    baseOrder({
      subtotal: 13.2,
      subsidy_total: 4,
      employee_total: 9.2,
      company_invoice_total: 4,
      total: 9.2,
      order_items: [
        {
          id: "daily-menu-cutlery-item",
          order_id: "12345678-1234-4000-8000-123456789abc",
          product_id: "daily-menu",
          name: "MenÃº del dÃ­a",
          quantity: 1,
          unit_price: 13.2,
          base_price: 13,
          subsidy_amount: 4,
          total_price: 9.2,
          metadata: {
            display_name: "MenÃº del dÃ­a",
            first_course: "Crema de verduras",
            second_course: "Pollo al horno",
            side: "Patatas panaderas",
            drink_or_dessert: "Agua mineral",
            bread: "No",
            cutlery: "Si (+0,20 €)"
          }
        }
      ]
    })
  );

  assert.match(ticket, /COMPLEMENTOS\nAgua mineral\nCubierto/);
  assert.doesNotMatch(ticket, /🍴/);
  assert.doesNotMatch(ticket, /[^\x20-\x7E\r\n]/);
});


test("delivery junta postres, bebidas extra, pan y cubiertos tras todos los platos",()=>{
  const order=baseOrder({fulfillment_type:"delivery"});
  const template=order.order_items[0];
  order.order_items=[
    {...template,id:"drink-zero",name:"Escoge tu bebida",metadata:{categoria:"Bebidas",drink:"Coca Cola Zero"}},
    {...template,id:"menu",name:"Menú del día",metadata:{first_course:"Lentejas",second_course:"Pollo",side:"Arroz",drink_or_dessert:"Flan",bread:"Sí",cutlery:"Si (+0,20 €)"}},
    {...template,id:"drink-water",name:"Escoge tu bebida",metadata:{categoria:"Bebidas",drink:"Agua"}},
    {...template,id:"second-menu",quantity:2,name:"Medio menú",metadata:{plate:"Ternera",drink_or_dessert:"Agua",bread:"No",cutlery:"No"}}
  ];
  const ticket=buildThermalOrderPlainText(order);
  assert.match(ticket,/PRIMERO\n> Lentejas[\s\S]*SEGUNDO\n> Pollo[\s\S]*GUARNICION\n> Arroz[\s\S]*PLATO\n> Ternera[\s\S]*COMPLEMENTOS\nFlan\nCoca Cola Zero\n3x Agua\nPan\nCubierto/);
  assert.doesNotMatch(ticket,/Escoge tu bebida|PAN\n>|CUBIERTOS\n>|> NO/);
});

test("delivery sin complementos no muestra sección y local mantiene el formato anterior",()=>{
  const order=baseOrder({fulfillment_type:"delivery"});
  order.order_items[0].metadata={wrap_protein:"Pollo",bread:"No",cutlery:"No",drink_or_dessert:"Sin bebida"};
  assert.doesNotMatch(buildThermalOrderPlainText(order),/COMPLEMENTOS|PAN\n>|CUBIERTOS\n>|Sin bebida/);
  order.fulfillment_type="pickup";
  assert.match(buildThermalOrderPlainText(order),/PAN\n> NO/);
});

test("pedido solo de bebidas conserva cantidades y el nombre elegido",()=>{
  const order=baseOrder({fulfillment_type:"delivery"});
  order.order_items[0]={...order.order_items[0],name:"Escoge tu bebida",quantity:2,metadata:{categoria:"Bebidas",drink:"Naranja"}};
  const ticket=buildThermalOrderPlainText(order);
  assert.match(ticket,/COMPLEMENTOS\n2x Naranja/);
  assert.doesNotMatch(ticket,/Escoge tu bebida|PRODUCTOS/);
});

test("combinados: una guarnición es doble y dos distintas se conservan; los dos postres van juntos", () => {
  const order = baseOrder({ fulfillment_type: "delivery" });
  const template = order.order_items[0];
  order.order_items = [
    { ...template, id: "single-side", name: "Platos combinados Matica",
      metadata: { main_protein: "Lomo", sides: "Arroz jazmín", drink_or_dessert: "Plátano", bread: "No" } },
    { ...template, id: "double-side", name: "Platos combinados Matica",
      metadata: { main_protein: "Pollo", sides: "Arroz jazmín, Verduras", bread: "Sí" } },
    { ...template, id: "extra-dessert", name: "Escoge tu postre",
      metadata: { categoria: "Postres", dessert: "Cookie" } }
  ];
  const ticket = buildThermalOrderPlainText(order);
  assert.match(ticket, /GUARNICION DOBLE\n> Arroz jazmin[\s\S]*GUARNICIONES\n> Arroz jazmin\n> Verduras/);
  assert.match(ticket, /COMPLEMENTOS\nPlatano\nCookie\nPan/);
  assert.doesNotMatch(ticket, /Escoge tu postre|PAN\n>|> No/);
});

test("la comanda muestra subvención solo si el importe aplicado no es cero", () => {
  const withoutSubsidy = buildThermalOrderPlainText(baseOrder({ subsidy_total: 0, company_invoice_total: 0 }));
  assert.doesNotMatch(withoutSubsidy, /^Subvencion:/m);
  assert.match(withoutSubsidy, /^Total empleado: 6,50 EUR$/m);

  const withSubsidy = buildThermalOrderPlainText(baseOrder({ subsidy_total: 3.5, company_invoice_total: 3.5 }));
  assert.match(withSubsidy, /^Subvencion: -3,50 EUR$/m);
});
