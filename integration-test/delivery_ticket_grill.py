"""Browser smoke test with synthetic delivery ticket and local seed catalog; never posts orders."""
import json, os, re, urllib.request
from datetime import datetime, timezone
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
origin=os.environ.get("TEST_URL","http://127.0.0.1:3856")
out=Path(os.environ.get("TEST_OUTPUT_DIR","/tmp/matica-delivery-check"))
out.mkdir(exist_ok=True,parents=True)
seed=json.load(urllib.request.urlopen(origin+"/api/public/companies/bureau-veritas"))
seed["operatingCalendarAvailable"]=True
seed["source"]="database"
seed["dailyMenu"]["date"]="2026-12-16"
def item(i,name,metadata,q=1):
 return dict(id=str(i),name=name,quantity=q,total_price=10,metadata=metadata)
order=dict(id="12345678-1234-4000-8000-123456789abc",created_at="2026-12-16T09:30:00Z",customer_name="Prueba",status="nuevo",fulfillment_type="delivery",payment_method="stripe_card",payment_status="paid",subtotal=27,subsidy_total=4,employee_total=23,company_invoice_total=4,companies={"name":"Empresa de prueba","delivery_address":"Calle del ensayo"},company_branches={"name":"Sucursal ficticia"},order_items=[
 item(1,"Escoge tu bebida",{"categoria":"Bebidas","drink":"Coca Cola Zero"}),
 item(2,"Menú del día",{"first_course":"Sopa","second_course":"Pollo","side":"Arroz","drink_or_dessert":"Flan","bread":"Sí","cutlery":"Si (+0,20 €)"}),
 item(3,"Escoge tu bebida",{"categoria":"Bebidas","drink":"Agua mineral"}),
 item(4,"Platos combinados Matica",{"main_protein":"Lomo","sides":"Arroz","bread":"No"}),
 item(5,"Escoge tu postre",{"categoria":"Postres","dessert":"Cookie"})
])
with sync_playwright() as p:
 browser=p.chromium.launch(executable_path=os.environ.get("CHROMIUM") or ("/usr/bin/chromium" if Path("/usr/bin/chromium").is_file() else None),args=["--no-sandbox"])
 for viewport in ({"width":1280,"height":920},{"width":390,"height":844}):
  ctx=browser.new_context(viewport=viewport)
  page=ctx.new_page()
  page.clock.set_fixed_time(datetime(2026,12,16,9,30,tzinfo=timezone.utc))
  page.route("**/api/public/companies/bureau-veritas",lambda route:route.fulfill(json=seed))
  page.route("**/api/public/daily-menu",lambda route:route.fulfill(json={"menu":seed["dailyMenu"]}))
  page.route("**/api/orders",lambda route:route.abort())
  page.goto(origin+"/empresa/bureau-veritas")
  page.get_by_role("button",name="Ver la carta").click(timeout=15000)
  categories=page.get_by_role("navigation",name="Categorías").get_by_role("link")
  expect(categories.nth(0)).to_have_text("Menús")
  expect(categories.nth(1)).to_have_text("Grill")
  grill=page.locator("#matica-grill")
  for answer in ("Sí","No"):
   grill.get_by_role("button",name="Elegir",exact=True).click()
   page.get_by_text("Lomo de cerdo a la parrilla",exact=True).click()
   page.get_by_text("Arroz jazmín",exact=True).click()
   expect(page.get_by_text("Elige una (doble ración) o dos diferentes.",exact=True)).to_be_visible()
   if answer == "No": page.get_by_text("Patata frita",exact=True).click()
   page.wait_for_timeout(350)
   if not page.locator('input[name="drink_or_dessert"]').count():
    try: page.get_by_role("button",name="Siguiente",exact=True).click(timeout=1500)
    except: raise AssertionError(page.locator("fieldset").inner_text())
   page.get_by_text("Agua mineral",exact=True).click(timeout=6000)
   page.wait_for_timeout(250)
   if not page.locator('input[name="bread"]').count(): page.get_by_role("button",name="Siguiente",exact=True).click(timeout=2500)
   expect(page.get_by_text("¿Quieres pan?",exact=True)).to_be_visible()
   expect(page.get_by_role("button",name="Añadir",exact=True)).to_be_disabled()
   page.get_by_text(answer,exact=True).click()
   expect(page.get_by_role("button",name="Añadir",exact=True)).to_be_enabled()
   page.get_by_role("button",name="Añadir",exact=True).click()
  page.get_by_role("button",name=re.compile("Ver carrito, 2 productos")).click()
  expect(page.get_by_text(re.compile(r"Pan:\s*Sí"),exact=False)).to_be_visible()
  expect(page.get_by_text(re.compile(r"Pan:\s*No"),exact=False)).to_be_visible()
  expect(page.get_by_text(re.compile(r"Guarnición doble:\s*Arroz jazmín"))).to_be_visible()
  page.add_init_script('localStorage.setItem("matica:admin:pin","pruebas")')
  page.route("**/api/admin/orders/"+order["id"],lambda route:route.fulfill(json={"order":order}))
  page.route("**/api/admin/orders",lambda route:route.fulfill(json={"orders":[order]}))
  page.goto(origin+"/admin/pedidos")
  extras=page.get_by_role("region",name="Complementos")
  expect(extras.get_by_role("listitem")).to_have_text(["Flan","Cookie","Coca Cola Zero","Agua mineral","Pan","Cubierto"])
  expect(page.get_by_text("Guarnición doble",exact=True)).to_be_visible()
  page.goto(origin+"/admin/pedidos/"+order["id"]+"/ticket")
  ticket=page.locator(".ticket-print-ticket")
  expect(ticket).to_be_visible()
  text=ticket.inner_text()
  assert re.search(r"COMPLEMENTOS\s+Flan\s+Cookie\s+Coca Cola Zero\s+Agua mineral\s+Pan\s+Cubierto",text),text
  assert "Escoge tu bebida" not in text and "NO" not in text.split("COMPLEMENTOS")[1].split("Subtotal")[0], text
  assert text.index("Lomo")<text.index("COMPLEMENTOS")
  page.pdf(path=str(out/f"ticket-{viewport['width']}.pdf"), width="80mm",height="310mm",print_background=True)
  print(f"OK: panel de pedido, pan Sí/No y ticket delivery a {viewport['width']} px",flush=True)
  ctx.close()
 browser.close()
