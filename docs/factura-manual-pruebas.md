# Factura manual de Matica · Entorno de pruebas

**Entrada:** Admin → Informes → Generar facturas → Factura manual. La opción «Desde pedidos» sigue funcionando como antes. El portal de empresas no tiene acceso a la opción manual.

1. Elegir un cliente de ejemplo o pulsar «Nuevo cliente». Usar únicamente datos ficticios.
2. Introducir fecha de emisión, mes de facturación (opcional), importe total con IVA y tipo de IVA.
3. El concepto habitual rellena el mes usando el marcador `{periodo}`. Cambiar la fecha de emisión no modifica ese mes. Editar el concepto manualmente lo fija solo para la factura actual, incluso si luego cambia el período. «Restaurar concepto habitual» vuelve al texto propuesto. «Guardar como concepto habitual» es explícito; conserva el marcador dinámico si el texto contiene el mes y año actual (por ejemplo, Noviembre-2026).
4. Revisar los importes y descargar el Excel de prueba o elegir «Guardar como PDF» desde el diálogo de impresión.

Esta variante utiliza almacenamiento local solo para datos ficticios y aviso de una copia previa del mismo cliente y mes. No es un registro de facturas ni comparte clientes entre navegadores. No reserva número, emite, contabiliza, modifica pedidos, ni envía documentos. El Excel y la impresión se identifican como pruebas. El endpoint de exportación exige el PIN de administración y que las dos variables de pruebas estén activadas.

## Arranque aislado

```sh
npm ci
ADMIN_PIN=351824 NEXT_PUBLIC_MANUAL_INVOICE_PREVIEW=1 MANUAL_INVOICE_PREVIEW=1 npm run dev -- --hostname 127.0.0.1 --port 3847
```

Entrar en http://127.0.0.1:3847/admin/informes con ese PIN ficticio. No conectar con Supabase real; el resto de informes indicará que falta configurar Supabase, pero el flujo manual funciona. El PIN de arriba no se debe usar en un servicio público. No configurar las variables de pruebas en producción.

```sh
npm test
npm run typecheck
npm run build
TEST_ADMIN_PIN=351824 CHROMIUM=/ruta/a/chromium python integration-test/manual_invoice_preview.py
```

Para pasar a un uso ordinario: registro de clientes en servidor con permisos, numeración coordinada y registro inmutable de emisión, cotejo con las facturas simplificadas de Ágora y validación del tratamiento contable y fiscal. No conectar esta versión directamente al proceso de emisión.

## Formato y registro privado de 2026

- La factura manual descarga un PDF A4 con el mismo diseño de la muestra de Hunter Douglas, además del Excel editable. «Desde pedidos» permite obtener la muestra de Bureau Veritas sin conexión a la base real. La salida PDF por pedidos utiliza la consolidación vigente y requiere un único destinatario fiscal; no emite ni altera pedidos.
- «Registro 2026» consulta una copia de la hoja de 2026 con PIN y clave independiente. Los datos se almacenan cifrados en la configuración privada del servicio aislado; no se incluyen en el repositorio ni se guardan en localStorage. La lista se filtra por número, cliente y fecha, y el Excel descarga las filas visibles. Las filas con datos incompletos o fecha fuera del ejercicio siguen visibles, separadas del total de registros completos.
- Cargar el registro habilita el selector de clientes habituales en la pestaña manual. Los conceptos autocompletados se pueden sobrescribir; los cambios a los conceptos importados no persisten entre sesiones de prueba. El registro es una instantánea, no reemplaza el Excel original, no asigna numeración ni modifica el histórico.

«Comentarios (opcional)» empieza vacío y no forma parte del concepto ni del período. Si se rellena, aparece en el recuadro de comentarios del PDF y el Excel. Cambiar de cliente empieza sin comentarios anteriores. El registro privado de la demo sigue requiriendo su clave; no se ha cambiado el acceso de la app real.

## Edición desde el registro

Las filas de trabajo de la 99 a la 106 se abren por cliente y número. Mantienen los datos de origen y permiten guardar un borrador independiente, cifrado en el navegador; se recupera aquí mismo al volver a abrir el registro con su clave. El PDF y Excel dicen «NO EMITIDA» y usan el número histórico como referencia, sin sustituir el PDF archivado ni modificar el libro original. El guardado de prueba no sincroniza entre dispositivos. No se asigna ni reutiliza un número fiscal.

Forma de pago: Transferencia (Santander) es la opción inicial. La cuenta se carga desde el registro privado, solo tras desbloquearlo, y se verifica su dígito de control. Tarjeta o Contado ocultan el IBAN, no causan un cobro y se recuerdan al reabrir el borrador local. Los PDF archivados no cambian.
