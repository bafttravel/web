# Administración BAFT: operaciones y reportes

## Accesos

- `/admin/hoteles`: catálogo, estado activo, contacto y comisiones por efectivo, depósito/transferencia y tarjeta.
- `/admin/proveedores`: catálogo de proveedores. `/admin/prestadores` conserva compatibilidad mediante redirección.
- Editor de excursiones: condiciones hoteleras heredadas o particulares y comisión que retiene BAFT con cada proveedor, por pasajero, reserva o porcentaje.
- Alta manual de reservas: correo y fichas de pasajeros opcionales. El hotel de retiro aporta su dirección del catálogo si existe; se puede guardar sin dirección. El estado inicial se elige al crear. Con seña o Confirmada requieren un cobro real (parcial o total) con importe, medio y fecha, salvo una cortesía de total cero. Reservado sin pago y Cancelada no registran cobros.
- Detalle de reservas: edición operativa y demográfica, vista previa para cambiar fecha y pasajeros, PDF del voucher y envío de un enlace de consulta. BAFT identifica la venta sin vendedor referido.
- `/admin/pagos`: **Proveedores**, **Hoteles** y **Liquidaciones**. En las tres secciones, **Fecha de excursión desde** y **Fecha de excursión hasta** aceptan uno o ambos límites e incluyen los días elegidos. El rango se aplica a las salidas, aunque el pago se haya registrado otro día. Los saldos y el Excel reflejan ese filtro. Para volver a incluir reservas sin fecha, usá **Limpiar fecha** en ambos calendarios.
  - **Proveedores** permite alternar entre **Por reserva** y **Por proveedor**. **Venta neta** usa el mismo total que Liquidaciones. **Monto** muestra lo pagado en verde y lo pendiente en rojo. El reloj identifica servicios sin realizar y el aviso ámbar indica saldos por revisar. Desplegá un proveedor para ver sus reservas. Podés registrar pagos individuales o lotes de hasta 50 saldos habilitados.
  - **Hoteles** permite alternar entre **Por hotel** y **Por reserva**. El saldo neto es lo que corresponde cobrar menos lo que corresponde pagar. Usá **Cobrar**, **Pagar**, **Compensar** o **Ver detalle** según el saldo. Al operar por reserva, el formulario empieza con esa reserva seleccionada. El alias de pago se edita en `/admin/hoteles`.
  - **Liquidaciones** resume los saldos de las reservas listadas. Seleccioná **Por pagar ahora**, **Por cobrar a hoteles** o **Reservas por revisar** para filtrar por ese estado. Volvé a pulsar la misma tarjeta para quitar solo ese filtro. **Limpiar filtros** restablece todos los campos y la moneda ARS. En la columna **Hotel**, la flecha roja ↗ indica cuánto debe pagar BAFT y la verde ↙ cuánto debe cobrar. Abrí **Desglose** para consultar las comisiones, los pagos y los estados de cada parte.
    - **Resultado BAFT** descuenta de la venta neta el costo del proveedor y las comisiones del hotel y del vendedor. Si no hay proveedor u hotel asignado, su costo es cero. El costo del proveedor figura en rojo mientras quede saldo, incluso antes de realizar el servicio, y en verde cuando se salda. Los pagos parciales se detallan en **Desglose** y no cambian el resultado.
  - Caja, cierres e historial general no se ofrecen; sus registros históricos se conservan sin alteraciones. `/admin/finanzas` redirige a `/admin/pagos`.
- `/admin` (Dashboard): análisis integrado con fechas de venta/salida/cobro, excursión, nacionalidad, edad, vendedor, hotel, proveedor, canal, medio, estado y moneda. Exporta todos los resultados a `.xlsx` con criterios de cálculo. La ruta anterior `/admin/reportes` redirige al Dashboard.

No hay importación ni migración del sistema antiguo.

## Reglas monetarias

Los importes operativos se almacenan en centavos enteros. Los valores de tarifas fijas en formularios se expresan en unidades de moneda y se convierten al calcular. Nunca se suman ARS, USD, BRL y EUR. Una tarifa fija en otra moneda impide afirmar un margen hasta resolver la condición; no se aplica un tipo de cambio implícito.

En Pagos, el panel y sus Excel muestran centavos solo cuando existen. Los pagos y recepciones de un hotel admiten hasta 250 reservas de la misma moneda por registro. Se pueden seleccionar las reservas visibles o ampliar a todas las excursiones del hotel. Cada reserva admite un importe parcial y conserva su propio movimiento; la fecha, el medio y el comprobante se comparten. Si cambia el saldo de una reserva seleccionada, se rechaza el lote completo antes de registrar movimientos.

La comisión hotelera se calcula sobre la base de la excursión de la reserva —sin adicionales—, sin depender de cuánto haya pagado el pasajero. Las reservas canceladas no generan comisión; sus cobros y entregas previos siguen pudiendo liquidarse. Descuentos y devoluciones ajustan la base. El medio indicado en la reserva selecciona la regla: efectivo/pesos, depósito/transferencia o tarjeta. Las tarifas fijas deben estar en la moneda de la reserva. Las condiciones antiguas con una única regla bancaria se conservan como respaldo para depósito y tarjeta.

En **Proveedores y comisión de BAFT**, el valor configurado es lo que retiene BAFT. El costo del proveedor es la base sin adicionales, ajustada por descuentos y devoluciones, menos esa comisión. Por ejemplo, con una base de $100.000 y una comisión del 20%, BAFT retiene $20.000 y al proveedor le corresponden $80.000. Si ya se pagaron $30.000, quedan $50.000. La comisión de BAFT es bruta: el resultado también considera las comisiones del hotel y del vendedor. Un 0% confirmado deja toda la base al proveedor; un 100% deja su costo en cero. Si la comisión fija supera la base, falta confirmar un cero o hay varios proveedores asignados, el saldo queda en revisión. En **Ventas → Editar operación** elegí el único proveedor que realizó el servicio.

Las reservas abiertas sin movimientos con esa contraparte usan la condición vigente del catálogo, salvo una tarifa particular de la reserva. En hoteles se resuelve primero la condición de la excursión para el medio correspondiente y después la del directorio. Al registrar el primer pago, entrega o compensación, se guarda la condición aplicada. Un cobro del pasajero no la congela. El retiro no genera comisión. Para corregir el vendedor, usá **Ventas → Editar operación**, elegí quién realizó la venta y guardá. La vista previa conserva los cobros de BAFT por defecto y permite indicar cuáles recibió el hotel. Los pagos a proveedores no impiden la corrección; si ya hay movimientos vigentes con un hotel, se revisan primero en Pagos.

En **Pagos → Recalcular tarifas históricas → Solo proveedores**, generá la vista previa para todas las reservas, incluidas las liquidadas. La primera vez se compara el costo según la fórmula anterior con el nuevo, incluso si el valor configurado es idéntico. Al aplicar el recálculo se guarda la comisión vigente de la excursión, reemplazando también las tarifas manuales del proveedor. Para recalcular hoteles, elegí **Solo hoteles** o **Proveedores y hoteles**; las condiciones particulares de hoteles se reemplazan solo si marcás la opción correspondiente.

Los casos con datos insuficientes quedan en revisión. Para aplicar los cambios se exige un motivo. Cada lote se valida y registra en la auditoría; si cambia una reserva, la tarifa o el saldo, se solicita una nueva vista previa para las correcciones pendientes. Los movimientos de dinero y compensaciones se conservan. Un excedente queda visible para revisión y no se convierte en un reintegro ni en una compensación automática.

El estado comercial se calcula con los cobros acreditados: Reservado sin pago, Reservado pendiente con seña, Confirmada o Cancelada. El estado **Realizada** se registra por separado y habilita el pago a proveedores con las validaciones habituales. Cancelar una reserva cuyo servicio se realizó no elimina la deuda con su proveedor.

En **Excursiones → editar excursión → Operación y costos**, se puede cargar la hora local de inicio y ajustar cuántas horas después se marca el servicio como realizado (3 horas por defecto). Si la excursión no tiene horario, se usa el inicio o la salida confiable de la reserva, nunca el retiro. Si tampoco hay horario, se esperan 24 horas desde las 00:00 de la fecha de excursión en la zona de la reserva (Argentina por defecto). Las reservas sin fecha válida, canceladas, en estado `pending` o ya realizadas quedan excluidas.

GitHub Actions tiene programado `cron-reservation-services.yml` cada 5 minutos con `APP_URL` y `CRON_SECRET`. El marcado sucede en la siguiente ejecución efectiva, que puede demorarse. Además del recorrido de fechas recientes, se recorre el historial completo por lotes, sin límite de antigüedad. Cada recorrido guarda su posición en `systemJobs`; el histórico vuelve a comenzar 24 horas después de finalizar.

Para adelantar la revisión, ir a **Pagos → Proveedores → Verificar servicios pendientes**. La vista previa cuenta reservas de todas las monedas, independientemente de los filtros. **Actualizar** vuelve a comprobar la fecha, el horario y el estado de cada reserva antes de marcar el servicio y registrar la auditoría. No genera pagos. Si el proceso se interrumpe, se puede repetir sin duplicar el marcado.

Los cobros nuevos se asignan automáticamente: venta directa cobra BAFT; venta de hotel cobra el hotel en efectivo y BAFT por transferencia o tarjeta. La atribución confirmada durante una corrección prevalece sobre esa regla. En un reintegro en efectivo de una venta de hotel se puede indicar quién devuelve el dinero. El hotel entrega a BAFT lo que recibió, descontando la comisión en efectivo que retiene. BAFT puede pagar la comisión hotelera completa sobre la venta aunque el pasajero aún no haya pagado. Los pagos y recepciones de hoteles no dependen del estado de la reserva ni de `Servicio realizado`. Las confirmaciones y vouchers se gestionan automáticamente. Las compensaciones no mueven caja y pueden vincular dos reservas del mismo hotel y moneda. Los costos se reconocen una vez; pagar al proveedor no vuelve a descontarlos del margen. Los gastos vinculados a una reserva sí reducen su margen; gastos generales no se distribuyen automáticamente.

Los registros antiguos pueden tener monedas o comisiones incompletas. Una comisión de vendedor sin moneda no bloquea Dashboard: su comisión y margen quedan sin calcular. No se asigna ARS por defecto ni se modifican datos guardados. Reservas, cobros y movimientos sin moneda válida se excluyen de importes por moneda con una advertencia visible en Dashboard, Pagos y sus exportaciones. Los movimientos de moneda desconocida bloquean solo los saldos que podrían modificar: un cobro de pasajero incompleto no impide liquidar la comisión hotelera, calculada sobre la venta.

Margen operativo no es ganancia contable neta. Se calcula con los costos de proveedor registrados, las comisiones y los gastos asociados. Si no se registró ningún costo de proveedor, se indica «Sin costo de proveedor cargado» y no se supone costo cero. El margen también queda sin calcular si faltan otros datos necesarios, como la moneda de un movimiento. Los filtros demográficos seleccionan reservas con al menos un pasajero coincidente: sus ventas corresponden a la reserva completa, pero los conteos demográficos incluyen solo pasajeros coincidentes. Nacionalidades y edades ausentes no se infieren.

## Datos y permisos

Colecciones nuevas: `counterparties`, `packageOperations`, `operationsLedger` y `cashClosures` (esta última puede conservar cierres históricos, pero ya no se consulta ni modifica desde Pagos). Las condiciones comerciales no se guardan en el catálogo público `paquetes`. Las APIs nuevas verifican al administrador y usan Firebase Admin.

Antes de publicar, revisar las reglas desplegadas de Firestore: estas cuatro colecciones deben quedar fuera de cualquier regla pública o comodín permisivo, y accederse por las APIs administrativas. No hay archivo de reglas ni configuración Firebase CLI en este repositorio; no se desplegaron reglas. Las reglas permisivas existentes, si las hubiera, pueden invalidar la protección que ofrece la API. Revisar también la lectura directa de reservas, que contienen datos personales y las condiciones aplicadas.

Requiere las credenciales Firebase Admin existentes (`FIREBASE_SERVICE_ACCOUNT` o variables equivalentes). No se agregan secretos al repositorio.

Comprobantes de pagos: PDF/JPG/PNG hasta 4 MB, validación básica de firma, claves aleatorias y protección contra sobrescritura/eliminación desde los endpoints genéricos del proyecto. Se usa la infraestructura R2 existente. **El almacenamiento actual sirve URLs públicas a quien conozca el enlace**; para documentación contable sensible, configurar almacenamiento privado y descarga autenticada antes de uso productivo. No enviar comprobantes con secretos ni publicar sus enlaces.

## Correos

En `/admin/emails`, los indicadores abren los registros correspondientes. **Aceptados hoy** compara la cantidad aceptada por Resend desde medianoche en Argentina con el día anterior completo. **Entregados hoy** muestra cuántos de esos mensajes ya tienen acuse de entrega. Las incidencias del proveedor se muestran aparte de los fallos de envío. Si se supera la muestra de 500 correos del día, el panel lo indica.

- **Bandeja:** buscá por reserva, pasajero, dirección, teléfono o excursión. Los filtros combinan canal de venta, origen (manual, vendedor o web), destinatario, tipo, acuse y fecha de compra, salida o envío. El código de seis dígitos consulta la reserva exacta; las coincidencias parciales se buscan en tramos. Si aparece **Buscar en más correos**, quedan registros por revisar. Alterná entre agrupación por fecha o reserva. **Vista compacta** oculta los indicadores y conserva las prioridades.
- **Calendario:** elegí un día del mes o semana para ver pendientes y reintentos con horario asignado. Si aparece **Agenda parcial**, cargá más envíos al final de la lista para completar los conteos. Los horarios se expresan en hora argentina. **Resumen** permite abrir cualquier día de los últimos 7, 15 o 30 días desde el gráfico de aceptados.
- **Detalle:** seleccioná una fila para consultar el mensaje sin enlaces activos, historial y, para vouchers, el PDF generado con los datos actuales. En mensajes ya enviados al pasajero se muestra el texto registrado, no una reconstrucción del PDF histórico. **Reprogramar** permite cambiar el horario de un pendiente vigente sin intentos previos. Se vuelve a comprobar la vigencia al confirmar y al despachar.
- **Acciones:** usá `⋯` o seleccioná correos visibles para gestionar varios. Se pueden cancelar los pendientes o con reintentos de a uno, por selección o para toda la reserva; la cancelación queda en el historial y no se deshace al reprogramar la salida. Los correos en proceso de envío y los enviados no se pueden cancelar desde el panel.
- **Estado del sistema:** desplegá el indicador junto al título para ver el remitente, webhook, índices, recuperación y última ejecución automática. Una ejecución antigua no implica necesariamente que haya correos atrasados: se cuentan las esperas reales superiores a 15 minutos.

Configurar `NEXT_PUBLIC_SITE_URL` con el dominio público y `RESERVATION_STATUS_LINK_SECRET` con 32 bytes aleatorios en base64url (`node -p "require('crypto').randomBytes(32).toString('base64url')"`). Usar la misma clave en el proceso que envía y el que verifica. El enlace vence al año; un cambio de email o de clave anterior lo invalida. La consulta con código y email/documento se conserva para correos viejos.

### Activación del dominio transaccional

1. En Resend → Domains comprobar que `baftravel.com` figura como **Verified** para envío. Conservar los registros MX y SPF corporativos y la recepción en el proveedor de correo de la empresa. Mantener desactivada la recepción en Resend.
2. En Vercel establecer `RESEND_FROM_EMAIL=reservas@baftravel.com` y `BRAND_NAME=BAFT`. Confirmar que `reservas@baftravel.com` recibe respuestas. Mantener desactivado el seguimiento de aperturas y clics.
3. En Resend → Webhooks registrar `https://www.baftravel.com/api/resend/webhook` con `email.delivered`, `email.bounced`, `email.failed`, `email.delivery_delayed`, `email.complained` y `email.suppressed`. Copiar el secreto de firma a `RESEND_WEBHOOK_SECRET` de producción en Vercel y desplegar. Para la verificación de acceso emitida directamente por Firebase Auth, revisar por separado el dominio de sus plantillas en Firebase.
4. Enviar una reserva de prueba a una casilla propia. En el mensaje original comprobar `Authentication-Results`: DKIM y DMARC deben pasar con el dominio de BAFT y SPF debe pasar para el dominio de retorno. Verificar el PDF, enlaces y respuesta. «Entregado» indica aceptación por el servidor destinatario; la ubicación en spam solo se comprueba en la casilla. Ante problemas, conservar las cabeceras completas sin compartir enlaces privados de pasajeros.

### Envíos y recuperación

Tras guardar la venta se inicia el primer intento sin esperar al cron. La confirmación y el voucher son correos separados. Al confirmar el pago completo o una cortesía, si la excursión es hoy o mañana en la zona de la reserva y aún no ocurrió, el voucher es inmediato incluso antes de las 08:00. Las compras anticipadas conservan las 08:00 de Argentina del día anterior. Se revisan contacto, vigencia, pago y horario antes de generar el PDF. Sin fecha no se programa. Un cambio de fecha actualiza la programación y, si ya se envió la confirmación, genera una notificación de la nueva fecha. Una cancelación desde Administración o Vendedores invalida el voucher y genera un aviso al titular con email.

Los envíos se registran en Firestore antes de contactar a Resend. Cada intento reclama el registro en una transacción y conserva su clave de idempotencia. Los fallos temporales habilitan reintentos tras 1, 3, 10, 30 y 60 minutos respectivamente, en la siguiente ejecución disponible. Los rechazos permanentes y los problemas de configuración requieren intervención. Un rebote permanente, queja o supresión notificado bloquea futuros envíos a esa dirección. Corregir el correo desde la ficha de la reserva.

**Ventas → Comunicación** y **Correos → Ver detalle** distinguen la aceptación por Resend de la entrega. El webhook firmado registra el resultado. Como respaldo, con una clave con permiso de lectura, el cron consulta los últimos 100 mensajes de Resend y solo cruza IDs y destinatarios de trabajos locales. «Verificar entrega» permite consultar un envío específico sin reenviarlo. La hora de consulta no es la hora de entrega. Restringir `reservationEmailReceipts`, `emailAcknowledgements` y `emailSuppressions` a acceso de servidor.

GitHub Actions solicita el cron cada cinco minutos, con hasta cinco llamadas si queda trabajo. Vercel añade un respaldo a las 11:00 UTC; la hora efectiva puede variar. Se priorizan salidas dentro de 48 horas. **Procesar urgentes y pendientes** toma hasta ocho envíos listos. **Recuperar bloqueados** revisa intentos de más de 15 minutos: si hay acuse se reconcilia, si es seguro reintentar se reprograma y los inciertos quedan para revisión. **Revisar reservas** recorre el historial sin enviar. El cron también revisa salidas próximas y recupera avisos inequívocamente ausentes de reservas pagadas de menos de 48 horas, sin recrear envíos cancelados por un administrador.

### Revisión de contactos

En **Correos → Revisar reservas** buscá por código o filtrá por **Hoy o mañana**, **Sin email** o **Email de BAFT**. La prioridad usa la fecha local de la excursión. Una entrega a una casilla corporativa no confirma que el pasajero recibió el voucher.

- **Pedir email por WhatsApp** abre un borrador sin datos de la reserva. Verificá el destinatario antes de enviarlo. Si el número está incompleto, usá **Corregir contacto**, guardá el teléfono con código de país y volvé a abrir el chat.
- **Entregada por WhatsApp** registra una entrega manual ya realizada, con fecha, hora y responsable. No envía mensajes ni cancela el correo. Los fallos y posibles duplicados siguen visibles en las prioridades. La marca deja de aplicarse si cambia la salida, el lugar de encuentro, la cantidad de pasajeros o el contacto. El historial se conserva en Auditoría. Restringir `reservationHandovers` a acceso de servidor.
- **Guardar y preparar envíos** cambia el destinatario solo para esa reserva, invalida los enlaces anteriores, cancela pendientes del contacto anterior y prepara la confirmación y el voucher según pago y fecha. Si la ficha cambió durante la edición, recargá la revisión. Guardar solo el teléfono desde la revisión no reenvía el correo.
- En ventas manuales, dejá el email vacío y marcá **Cliente sin email · Solo WhatsApp** si acordaste ese canal y tenés un teléfono válido. Compartí la documentación manualmente. Podés volver a habilitar los correos ingresando el email del titular desde Ventas.
- El cron cancela duplicados pendientes sin intentar cuando existe un voucher vigente programado para la fecha correcta con el mismo correo y versión. Conserva el historial y registra la cancelación en Auditoría. Los casos ambiguos requieren revisión.

## Ventas y conciliación

Ventas pagina en el servidor. Código de reserva usa búsqueda exacta; nombres, emails y demás coincidencias parciales se revisan en tramos acotados. **Siguiente** sigue buscando si un tramo no tiene coincidencias. El resumen diario considera reservas activas con salida hoy en horario argentino, toma el total vigente de cada reserva y lo muestra por moneda.

El workflow `cron-wetravel-reconcile.yml` consulta Mercado Pago y WeeTravel cada diez minutos. Recorre los checkouts abiertos y revisa cobros completados en una lista separada. Recupera pagos aprobados con referencia, importe y moneda coincidentes; discrepancias, devoluciones y disputas detectadas por la consulta periódica aparecen en **Ventas → Conciliación de pagos** para revisión. **Marcar revisado** conserva el registro y no modifica importes. Los webhooks siguen procesando las notificaciones de cada pasarela.

Antes de activar el workflow en un entorno, crear los índices de `firestore.indexes.json` sin reemplazar los índices existentes, verificar que `paymentReconciliationReviews` y `systemJobs` no sean accesibles públicamente y confirmar `APP_URL`, `CRON_SECRET` y las credenciales de las pasarelas. Con `PAYMENT_RECONCILIATION_OBSERVE_ONLY=1`, el cron verifica y registra diferencias sin aplicar pagos. Comparar los resultados de prueba antes de habilitar la aplicación automática; medir con GitHub Actions la demora de los vouchers antes de fijar un SLA de entrega.

## Registros históricos de caja

Los cierres y movimientos históricos no se borran ni se alteran. Pagos ya no permite consultar ni crear cierres, y las fechas que tengan un cierre antiguo no bloquean el registro de nuevos movimientos.

## Verificación

Las comprobaciones automatizadas existentes cubren edad al viajar, pagos mixtos, comisiones fijas/porcentuales, señas, descuentos/devoluciones, deuda hotelera, compensaciones, filtros, más de 200 reservas y lectura del Excel generado.

`npm run test:e2e:admin` verifica que las APIs no expongan datos ni acepten escrituras sin autenticación. No crea registros reales y guarda sus artefactos en una carpeta independiente.

Antes de usar en producción, verificar con una cuenta autorizada: alta de hotel/proveedor, configuración de excursión, reserva con retiro distinto del vendedor, cobros mixtos/parciales, rendición, pago, compensación cruzada, anulación y descarga de reportes. Probar entrega real de correos únicamente a direcciones de prueba.

El registro de pagos en lote no envía dinero. Las tarifas planas compartidas por salida (distintas del costo fijo por reserva) y la conciliación explícita de movimientos bancarios no están incluidas. El reporte lee todos los registros paginados sin truncar totales; con grandes volúmenes conviene evolucionar a agregados materializados para reducir lecturas y latencia.

La auditoría npm detecta vulnerabilidades en dependencias existentes, incluidas críticas. No se aplicaron actualizaciones mayores ni `npm audit fix --force`; esa remediación debe probarse por separado antes de publicar.
