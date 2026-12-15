"""Run with Playwright/Chromium against the app started in synthetic preview mode."""
import json
import os
from pathlib import Path
import tempfile
from zipfile import ZipFile
from xml.etree import ElementTree as ET
from playwright.sync_api import sync_playwright, expect

URL = os.environ.get("TEST_URL", "http://127.0.0.1:3847")
PIN = os.environ["TEST_ADMIN_PIN"]
OUT = Path(os.environ.get("TEST_OUTPUT_DIR", tempfile.mkdtemp()))
OUT.mkdir(parents=True, exist_ok=True)
API = f"{URL}/api/admin/orders/report"
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.environ.get("CHROMIUM", "/usr/bin/chromium"), args=["--no-sandbox"])
    for viewport in ({"width": 1280, "height": 1050}, {"width": 390, "height": 844}):
        ctx = browser.new_context(viewport=viewport, accept_downloads=True)
        page = ctx.new_page()
        unauthorized = page.request.post(f"{API}?mode=manual_check")
        assert unauthorized.status == 401
        assert page.request.post(f"{API}?mode=manual_xlsx", headers={"x-admin-pin": PIN}, data={}).status == 400
        assert page.request.post(f"{API}?mode=options", headers={"x-admin-pin": PIN}).status == 404
        # The report list would normally use Supabase. Only this read is mocked.
        page.route("**/api/admin/orders/report?mode=options", lambda route: route.fulfill(json={
            "companies": [], "branches": [], "defaults": {"dateFrom": "2026-11-01", "dateTo": "2026-11-30", "billingType": "all"},
            "statuses": []
        }))
        page.goto(f"{URL}/admin/informes")
        page.get_by_label("PIN", exact=True).fill(PIN)
        page.get_by_role("button", name="Entrar").click()
        page.get_by_role("button", name="Generar facturas").click()
        expect(page.get_by_text("Usa los filtros actuales del informe.")).to_be_visible()
        page.get_by_role("button", name="Factura manual", exact=True).click()
        page.get_by_label("Cliente", exact=True).select_option("catering-demo")
        page.get_by_label("Fecha de emisión").fill("2026-12-15")
        page.get_by_label("Período facturado (mes)").fill("2026-11")
        concept = page.get_by_label("Concepto", exact=True)
        expect(concept).to_have_value("Servicios de Catering Noviembre-2026")
        page.get_by_label("Fecha de emisión").fill("2027-01-05")
        expect(concept).to_have_value("Servicios de Catering Noviembre-2026")
        page.get_by_label("Período facturado (mes)").fill("2026-12")
        expect(concept).to_have_value("Servicios de Catering Diciembre-2026")
        concept.fill("Catering puntual <empresa> & Navidad")
        page.get_by_label("Período facturado (mes)").fill("2026-11")
        expect(concept).to_have_value("Catering puntual <empresa> & Navidad")
        page.get_by_label("Importe con IVA (€)").fill("336,00")
        page.get_by_role("button", name="Ver vista previa").click()
        expect(page.get_by_text("Factura de prueba · No emitida")).to_be_visible()
        expect(page.get_by_text("305,45", exact=False)).to_be_visible()
        with page.expect_download() as downloaded:
            page.get_by_role("button", name="Descargar Excel de prueba").click()
        file_name = OUT / f'Factura_manual_prueba_{viewport["width"]}.xlsx'
        downloaded.value.save_as(file_name)
        with ZipFile(file_name) as workbook:
            root = ET.fromstring(workbook.read("xl/worksheets/sheet1.xml"))
            ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
            def cell(ref):
                return "".join(root.find(f".//m:c[@r='{ref}']", ns).itertext())
            assert cell("B3") == "PRUEBA" and cell("C5") == "NO EMITIDA"
            assert cell("C14") == "Catering puntual <empresa> & Navidad"
            assert cell("F9") == "Noviembre-2026" and cell("C6") == "5 de enero de 2027"
            assert [float(cell(ref)) for ref in ("I30", "I32", "H35")] == [305.45, 30.55, 336]
            assert not root.findall(".//m:f", ns)
        expect(page.get_by_text("Ya preparaste una copia", exact=False)).to_be_visible()
        if viewport["width"] == 1280:
            with page.expect_popup() as popup_info:
                page.get_by_role("button", name="Imprimir / guardar PDF").click()
            popup = popup_info.value
            expect(popup.get_by_text("Catering puntual <empresa> & Navidad")).to_be_visible()
            popup.pdf(path=OUT / "Matica_Factura_manual_ejemplo.pdf")
            popup.close()
            page.get_by_role("dialog").screenshot(path=OUT / "Matica_factura_manual_pruebas.png")
        page.get_by_role("button", name="Restaurar concepto habitual").click()
        expect(concept).to_have_value("Servicios de Catering Noviembre-2026")
        concept.fill("Comidas de empresa Noviembre-2026")
        page.get_by_role("button", name="Guardar como concepto habitual").click()
        page.get_by_label("Período facturado (mes)").fill("2027-01")
        expect(concept).to_have_value("Comidas de empresa Enero-2027")
        page.get_by_role("button", name="Nuevo cliente", exact=True).click()
        page.get_by_label("Razón social").fill("Empresa ficticia nueva")
        page.get_by_label("NIF", exact=True).fill("DEMO003")
        page.get_by_label("Domicilio fiscal").fill("Calle de prueba 3")
        page.get_by_label("Código postal y localidad").fill("28001 Madrid")
        page.get_by_role("button", name="Guardar cliente de prueba").click()
        expect(concept).to_have_value("")
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
        page.reload()
        page.get_by_role("button", name="Generar facturas").click()
        page.get_by_role("button", name="Factura manual", exact=True).click()
        page.get_by_label("Cliente", exact=True).select_option(label="Empresa ficticia nueva")
        expect(concept).to_have_value("")
        ctx.close()
        print(f"OK: flujo completo de factura manual, {viewport['width']} px")
    browser.close()
