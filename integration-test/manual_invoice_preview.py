"""Run with Playwright/Chromium against the app started in synthetic preview mode."""
import json
import os
import re
from pathlib import Path
import tempfile
import subprocess
from zipfile import ZipFile
from xml.etree import ElementTree as ET
from playwright.sync_api import sync_playwright, expect

URL = os.environ.get("TEST_URL", "http://127.0.0.1:3847")
PIN = os.environ["TEST_ADMIN_PIN"]
OUT = Path(os.environ.get("TEST_OUTPUT_DIR", tempfile.mkdtemp()))
OUT.mkdir(parents=True, exist_ok=True)
API = f"{URL}/api/admin/orders/report"
KEY = os.environ.get("TEST_REGISTER_KEY")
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
        comments=page.get_by_label("Comentarios (opcional)",exact=True)
        payment=page.get_by_role("combobox",name="Forma de pago",exact=True)
        expect(comments).to_have_value("")
        expect(payment).to_have_value("transfer")
        expect(page.get_by_text("Abre Registro 2026 con su clave",exact=False)).to_be_visible()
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
            assert cell("B3") == "FACTURA" and cell("C5") == "NO EMITIDA"
            assert cell("C14") == "Catering puntual <empresa> & Navidad"
            assert cell("F8") == "Comentarios" and cell("F9") == "" and cell("B7") == "Período: Noviembre-2026"
            assert cell("C6") == "5 de enero de 2027"
            assert [float(cell(ref)) for ref in ("I30", "I32", "H35")] == [305.45, 30.55, 336]
            assert not root.findall(".//m:f", ns)
        expect(page.get_by_text("Ya preparaste una copia", exact=False)).to_be_visible()
        with page.expect_download() as downloaded:
            page.get_by_role("button", name="Descargar PDF de prueba").click()
        pdf=OUT / f'manual_{viewport["width"]}.pdf'
        downloaded.value.save_as(pdf)
        txt=subprocess.check_output(["pdftotext","-layout",str(pdf),"-"],text=True)
        for expected in ("PRUEBA", "Noviembre-2026", "Catering puntual <empresa> & Navidad", "305,45", "336,00", "TOTAL FACTURA"):
            assert expected in txt, (expected,txt)
        assert "Comentarios" in txt and "Recepción principal" not in txt
        comments.fill("Entrega en recepción principal.\nAvisar a administración.")
        page.get_by_role("button", name="Ver vista previa").click()
        with page.expect_download() as downloaded:
            page.get_by_role("button",name="Descargar PDF de prueba").click()
        notes_pdf=OUT / f"manual-con-comentarios-{viewport['width']}.pdf"
        downloaded.value.save_as(notes_pdf)
        txt=subprocess.check_output(["pdftotext","-layout",str(notes_pdf),"-"],text=True)
        assert "Entrega en recepción principal." in txt and "Avisar a administración." in txt
        with page.expect_download() as downloaded:
            page.get_by_role("button",name="Descargar Excel de prueba").click()
        notes_xlsx=OUT / f"manual-con-comentarios-{viewport['width']}.xlsx"
        downloaded.value.save_as(notes_xlsx)
        with ZipFile(notes_xlsx) as workbook:
            root=ET.fromstring(workbook.read("xl/worksheets/sheet1.xml"))
            assert "Entrega en recepción principal.\nAvisar a administración." in cell("F9")
        page.get_by_label("Cliente",exact=True).select_option("restaurante-demo")
        expect(comments).to_have_value("")
        page.get_by_label("Cliente",exact=True).select_option("catering-demo")
        concept.fill("Catering puntual <empresa> & Navidad")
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
        page.get_by_role("button", name="Registro 2026").click()
        page.get_by_label("Clave del registro").fill("clave-incorrecta")
        page.get_by_role("button",name="Abrir registro").click()
        expect(page.get_by_text("La clave del registro no es válida.")).to_be_visible()
        if KEY:
            page.get_by_label("Clave del registro").fill(KEY)
            page.get_by_role("button",name="Abrir registro").click()
            expect(page.get_by_text("105 registros",exact=False)).to_be_visible()
            expect(page.get_by_text("95 completos",exact=False)).to_be_visible()
            page.get_by_label("Solo por revisar").check()
            expect(page.get_by_text("10 registros",exact=False)).to_be_visible()
            with page.expect_download() as reg:
                page.get_by_role("button",name="Exportar Excel").click()
            reg_path=OUT / f'registro_{viewport["width"]}.xlsx'
            reg.value.save_as(reg_path)
            with ZipFile(reg_path) as z:
                xml=z.read("xl/worksheets/sheet1.xml")
                assert b">99-2026<" in xml and b">01-2026<" not in xml
            page.get_by_role("button", name="Factura manual", exact=True).click()
            page.get_by_label("Cliente", exact=True).select_option("registro-hunter")
            page.get_by_label("Período facturado (mes)").fill("2026-11")
            expect(page.get_by_label("Concepto",exact=True)).to_have_value("Servicios de Restaurante Noviembre-2026")
            page.get_by_label("Cliente", exact=True).select_option("registro-icf")
            expect(page.get_by_label("Concepto",exact=True)).to_have_value("Servicios de Restaurante del 21/10/26 al 20/11/26")
            expect(page.get_by_label("Segundo concepto",exact=True)).to_have_value("Servicio Delivery del 21/10/26 al 20/11/26")
            page.get_by_label("Importe con IVA (€)",exact=True).fill("2673,90")
            page.get_by_label("Importe del segundo concepto con IVA (€)",exact=True).fill("1408,80")
            page.get_by_role("button",name="Ver vista previa").click()
            with page.expect_download() as downloaded:
                page.get_by_role("button",name="Descargar PDF de prueba").click()
            icf=OUT / f'icf_{viewport["width"]}.pdf'
            downloaded.value.save_as(icf)
            icf_text=subprocess.check_output(["pdftotext","-layout",str(icf),"-"],text=True)
            assert "Servicio Delivery del 21/10/26 al 20/11/26" in icf_text and "4082,70" in icf_text.replace(".", "").replace(" ", ""),icf_text
            page.get_by_role("button",name="Registro 2026").click()
            page.get_by_label("Filtrar por cliente").select_option("HUNTER DOUGLAS")
            expect(page.get_by_role("button",name="Abrir borrador 100-2026")).to_be_visible()
            assert not page.get_by_role("button",name="Abrir borrador 99-2026").count()
            page.get_by_role("button",name="Abrir borrador 100-2026").click()
            expect(page.get_by_text("Ficha de trabajo · 100-2026")).to_be_visible()
            expect(page.get_by_label("Importe con IVA (€)",exact=True)).to_have_value("272,80")
            expect(page.get_by_label("Concepto",exact=True)).to_have_value("Servicios de Restaurante Noviembre-2026")
            page.get_by_label("Importe con IVA (€)",exact=True).fill("275,70")
            page.get_by_label("Comentarios (opcional)",exact=True).fill("Nota local de Hunter.")
            expect(payment).to_have_value("transfer")
            expect(page.get_by_text("IBAN de Santander:",exact=False)).to_be_visible()
            with_transfer=page.get_by_role("button",name="Ver vista previa")
            with_transfer.click()
            with page.expect_download() as downloaded:
                page.get_by_role("button",name="Descargar PDF de prueba").click()
            transfer_pdf=OUT / f'transferencia_{viewport["width"]}.pdf'
            downloaded.value.save_as(transfer_pdf)
            payment_pdf=subprocess.check_output(["pdftotext","-layout",str(transfer_pdf),"-"],text=True)
            assert "Santander" in payment_pdf and re.search(r"ES\d{2}\s+0049",payment_pdf)
            payment.select_option("card")
            expect(page.get_by_text("IBAN de Santander:",exact=False)).to_have_count(0)
            page.get_by_role("button",name="Guardar borrador").click()
            expect(page.get_by_text("Borrador guardado en este navegador.",exact=False)).to_be_visible()
            assert not page.evaluate('JSON.stringify(localStorage).includes("Nota local de Hunter.")')
            page.reload()
            page.get_by_role("button",name="Generar facturas").click()
            page.get_by_role("button",name="Registro 2026").click()
            page.get_by_label("Clave del registro").fill(KEY)
            page.get_by_role("button",name="Abrir registro").click()
            page.get_by_role("button",name="Abrir borrador 100-2026").click()
            expect(page.get_by_label("Importe con IVA (€)",exact=True)).to_have_value("275,70")
            expect(page.get_by_label("Comentarios (opcional)",exact=True)).to_have_value("Nota local de Hunter.")
            expect(payment).to_have_value("card")
            page.get_by_role("button",name="Ver vista previa").click()
            with page.expect_download() as downloaded:
                page.get_by_role("button",name="Descargar PDF de prueba").click()
            assert downloaded.value.suggested_filename=="Borrador-100-2026.pdf"
            pth=OUT / f'borrador_{viewport["width"]}.pdf'
            downloaded.value.save_as(pth)
            txt=subprocess.check_output(["pdftotext","-layout",str(pth),"-"],text=True)
            assert all(t in txt for t in ("100-2026","Sin asignar","NO EMITIDA","275,70","Nota local de Hunter.","Tarjeta")),txt
            assert not re.search(r"ES\d{2}\s+0049",txt)
            page.get_by_role("button",name="Volver al registro").click()
            expect(page.get_by_role("link",name="Abrir PDF archivado")).to_have_attribute("href",re.compile(r"https://www.dropbox.com/preview/.*99-2026"))
            page.get_by_role("button",name="Abrir borrador 106-2026").click()
            expect(page.get_by_label("Importe con IVA (€)",exact=True)).to_have_value("")
            expect(page.get_by_label("Cliente",exact=True)).to_have_value("registro-emerson")
            assert "registro-hunter" not in page.evaluate("JSON.stringify(localStorage)")
        page.get_by_role("button",name="Desde pedidos").click()
        expect(comments).to_have_value("")
        comments.fill("Validar con administración.")
        payment.select_option("cash")
        with page.expect_download() as downloaded:
            page.get_by_role("button",name="Ver muestra Bureau Veritas (datos de prueba)").click()
        bv=OUT / f'bv_{viewport["width"]}.pdf'
        downloaded.value.save_as(bv)
        txt=subprocess.check_output(["pdftotext","-layout",str(bv),"-"],text=True)
        for expected in ("MEDIOS MENUS NOV-2026", "MENUS DIARIOS NOV-2026", "220,50", "200,45", "20,05", "Validar con administración.", "Contado"):
            assert expected in txt, (expected, txt)
        assert not re.search(r"ES\d{2}\s+(0049|0182)",txt)
        ctx.close()
        print(f"OK: flujo completo de factura manual, {viewport['width']} px")
    browser.close()
