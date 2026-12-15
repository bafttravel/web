# Administración BAFT: operaciones y reportes

## Accesos

- `/admin/hoteles`: catálogo, estado activo, contacto y comisiones por efectivo, depósito/transferencia y tarjeta.
- `/admin/proveedores`: catálogo de proveedores. `/admin/prestadores` conserva compatibilidad mediante redirección.
- Editor de excursiones: condiciones hoteleras heredadas o particulares y costos de proveedor por pasajero, reserva o porcentaje.
- Alta manual de reservas: correo y fichas de pasajeros opcionales. El hotel de retiro aporta su dirección del catálogo si existe; se puede guardar sin dirección. El estado inicial se elige al crear. Con seña o Confirmada requieren un cobro real (parcial o total) con importe, medio y fecha, salvo una cortesía de total cero. Reservado sin pago y Cancelada no registran cobros.
- Detalle de reservas: edición operativa y demográfica, vista previa para cambiar fecha y pasajeros, PDF del voucher y envío de un enlace de consulta. BAFT identifica la venta sin vendedor referido.
- `/admin/pagos`: Pagos a proveedores, Cuentas de hoteles y Liquidaciones BAFT. Proveedores reúne las reservas y sus saldos en una lista; se puede registrar un pago individual o el saldo completo de hasta 50 filas por lote. Cuentas de hoteles muestra cuánto debe cada parte por moneda, con saldo neto a cobrar menos a pagar y filtros por hotel y excursión que se aplican al detalle y al Excel. Desde cada cuenta se registran pagos, recepciones y compensaciones vinculados a reservas. El alias de pago se edita en `/admin/hoteles`. Liquidaciones BAFT muestra el informe de excursiones, proveedores y recaudación. Caja, cierres e historial general no se ofrecen; sus registros históricos se conservan sin alteraciones. `/admin/finanzas` redirige a `/admin/pagos`.
- `/admin` (Dashboard): análisis integrado con fechas de venta/salida/cobro, excursión, nacionalidad, edad, vendedor, hotel, proveedor, canal, medio, estado y moneda. Exporta todos los resultados a `.xlsx` con criterios de cálculo. La ruta anterior `/admin/reportes` redirige al Dashboard.

No hay importación ni migración del sistema antiguo.

## Reglas monetarias

Los importes operativos se almacenan en centavos enteros. Los valores de tarifas fijas en formularios se expresan en unidades de moneda y se convierten al calcular. Nunca se suman ARS, USD, BRL y EUR. Una tarifa fija en otra moneda impide afirmar un margen hasta resolver la condición; no se aplica un tipo de cambio implícito.

En Pagos, el panel y sus Excel muestran centavos solo cuando existen. Los pagos y recepciones de un hotel admiten hasta 250 reservas de la misma moneda por registro. Se pueden seleccionar las reservas visibles o ampliar a todas las excursiones del hotel. Cada reserva admite un importe parcial y conserva su propio movimiento; la fecha, el medio y el comprobante se comparten. Si cambia el saldo de una reserva seleccionada, se rechaza el lote completo antes de registrar movimientos.

La comisión hotelera se calcula sobre la base de la excursión de la reserva —sin adicionales—, sin depender de cuánto haya pagado el pasajero. Las reservas canceladas no generan comisión; sus cobros y entregas previos siguen pudiendo liquidarse. Descuentos y devoluciones ajustan la base. El medio indicado en la reserva selecciona la regla: efectivo/pesos, depósito/transferencia o tarjeta. Las tarifas fijas deben estar en la moneda de la reserva. Las condiciones antiguas con una única regla bancaria se conservan como respaldo para depósito y tarjeta.

Las reservas abiertas sin movimientos con esa contraparte usan la condición vigente del catálogo, salvo una tarifa particular de la reserva. En hoteles se resuelve primero la condición de la excursión para el medio correspondiente y después la del directorio; los costos de proveedores se configuran por excursión. Al registrar el primer pago, entrega o compensación, se guarda la condición aplicada. Un cobro del pasajero no la congela. El retiro no genera comisión. Para corregir el vendedor, usá **Ventas → Editar operación**, elegí quién realizó la venta y guardá. La vista previa conserva los cobros de BAFT por defecto y permite indicar cuáles recibió el hotel. Los pagos a proveedores no impiden la corrección; si ya hay movimientos vigentes con un hotel, se revisan primero en Pagos.

En **Pagos → Recalcular tarifas históricas** se comparan las condiciones guardadas y las vigentes para las reservas operativas, incluidas las liquidadas. Los casos con datos insuficientes quedan en revisión; las condiciones particulares solo se reemplazan si se marca esa opción antes de generar la vista previa. Para aplicar los cambios se exige un motivo. Cada lote se valida y registra en la auditoría; si cambia una reserva, la tarifa o el saldo, se solicita una nueva vista previa para las correcciones pendientes. Los movimientos de dinero y compensaciones se conservan. Un excedente queda visible para revisión y no se convierte en un reintegro ni en una compensación automática.

El estado comercial se calcula con los cobros acreditados: Reservado sin pago, Reservado pendiente con seña, Confirmada o Cancelada. El estado **Realizada** se registra por separado y habilita el pago a proveedores con las validaciones habituales. Cancelar una reserva cuyo servicio se realizó no elimina la deuda con su proveedor.

En **Excursiones → editar excursión → Operación y costos**, se puede cargar la hora local de inicio y ajustar cuántas horas después se marca el servicio como realizado (3 horas por defecto). Si la excursión no tiene horario, se usa el inicio o la salida confiable de la reserva, nunca el retiro. Si tampoco hay horario, se esperan 24 horas desde las 00:00 de la fecha de excursión en la zona de la reserva (Argentina por defecto). Las reservas sin fecha válida, canceladas, en estado `pending` o ya realizadas quedan excluidas.

GitHub Actions tiene programado `cron-reservation-services.yml` cada 5 minutos con `APP_URL` y `CRON_SECRET`. El marcado sucede en la siguiente ejecución efectiva, que puede demorarse. Además del recorrido de fechas recientes, se recorre el historial completo por lotes, sin límite de antigüedad. Cada recorrido guarda su posición en `systemJobs`; el histórico vuelve a comenzar 24 horas después de finalizar.

Para adelantar la revisión, ir a **Pagos → Pagos a proveedores → Verificar servicios pendientes**. La vista previa cuenta reservas de todas las monedas, independientemente de los filtros. **Actualizar** vuelve a comprobar la fecha, el horario y el estado de cada reserva antes de marcar el servicio y registrar la auditoría. No genera pagos. Si el proceso se interrumpe, se puede repetir sin duplicar el marcado.

Los cobros nuevos se asignan automáticamente: venta directa cobra BAFT; venta de hotel cobra el hotel en efectivo y BAFT por transferencia o tarjeta. La atribución confirmada durante una corrección prevalece sobre esa regla. En un reintegro en efectivo de una venta de hotel se puede indicar quién devuelve el dinero. El hotel entrega a BAFT lo que recibió, descontando la comisión en efectivo que retiene. BAFT puede pagar la comisión hotelera completa sobre la venta aunque el pasajero aún no haya pagado. Los pagos y recepciones de hoteles no dependen del estado de la reserva ni de `Servicio realizado`. Las confirmaciones y vouchers se gestionan automáticamente. Las compensaciones no mueven caja y pueden vincular dos reservas del mismo hotel y moneda. Los costos se reconocen una vez; pagar al proveedor no vuelve a descontarlos del margen. Los gastos vinculados a una reserva sí reducen su margen; gastos generales no se distribuyen automáticamente.

Los registros antiguos pueden tener monedas o comisiones incompletas. Una comisión de vendedor sin moneda no bloquea Dashboard: su comisión y margen quedan sin calcular. No se asigna ARS por defecto ni se modifican datos guardados. Reservas, cobros y movimientos sin moneda válida se excluyen de importes por moneda con una advertencia visible en Dashboard, Pagos y sus exportaciones. Los movimientos de moneda desconocida bloquean solo los saldos que podrían modificar: un cobro de pasajero incompleto no impide liquidar la comisión hotelera, calculada sobre la venta.

Margen operativo no es ganancia contable neta. Se calcula con los costos de proveedor registrados, las comisiones y los gastos asociados. Si no se registró ningún costo de proveedor, se indica «Sin costo de proveedor cargado» y no se supone costo cero. El margen también queda sin calcular si faltan otros datos necesarios, como la moneda de un movimiento. Los filtros demográficos seleccionan reservas con al menos un pasajero coincidente: sus ventas corresponden a la reserva completa, pero los conteos demográficos incluyen solo pasajeros coincidentes. Nacionalidades y edades ausentes no se infieren.

## Datos y permisos

Colecciones nuevas: `counterparties`, `packageOperations`, `operationsLedger` y `cashClosures` (esta última puede conservar cierres históricos, pero ya no se consulta ni modifica desde Pagos). Las condiciones comerciales no se guardan en el catálogo público `paquetes`. Las APIs nuevas verifican al administrador y usan Firebase Admin.

Antes de publicar, revisar las reglas desplegadas de Firestore: estas cuatro colecciones deben quedar fuera de cualquier regla pública o comodín permisivo, y accederse por las APIs administrativas. No hay archivo de reglas ni configuración Firebase CLI en este repositorio; no se desplegaron reglas. Las reglas permisivas existentes, si las hubiera, pueden invalidar la protección que ofrece la API. Revisar también la lectura directa de reservas, que contienen datos personales y las condiciones aplicadas.

Requiere las credenciales Firebase Admin existentes (`FIREBASE_SERVICE_ACCOUNT` o variables equivalentes). No se agregan secretos al repositorio.

Comprobantes de pagos: PDF/JPG/PNG hasta 4 MB, validación básica de firma, claves aleatorias y protección contra sobrescritura/eliminación desde los endpoints genéricos del proyecto. Se usa la infraestructura R2 existente. **El almacenamiento actual sirve URLs públicas a quien conozca el enlace**; para documentación contable sensible, configurar almacenamiento privado y descarga autenticada antes de uso productivo. No enviar comprobantes con secretos ni publicar sus enlaces.

## Correos

En `/admin/emails`, la cola se separa de los correos con problema, enviados y cancelados. Buscá por código de reserva o email para encontrar sus mensajes. Se pueden cancelar los pendientes o con reintentos de a uno, por selección o para toda la reserva; la cancelación queda en el historial y no se deshace al reprogramar la salida. Los correos en proceso de envío y los enviados no se pueden cancelar desde el panel.

Configurar `NEXT_PUBLIC_SITE_URL` con el dominio público y `RESERVATION_STATUS_LINK_SECRET` con 32 bytes aleatorios en base64url (`node -p "require('crypto').randomBytes(32).toString('base64url')"`). Usar la misma clave en el proceso que envía y el que verifica. El enlace vence al año; un cambio de email o de clave anterior lo invalida. La consulta con código y email/documento se conserva para correos viejos.

La confirmación y el voucher se envían en correos separados. El voucher se programa para las 08:00 (hora argentina) del día anterior, independientemente del horario de retiro. Altas manuales usan la misma cola; sin fecha no se programa el voucher. Si se confirma después de esa hora y la salida todavía es futura, queda listo para la próxima ejecución de la cola. El contenido operativo se vuelve a leer al enviar para no usar direcciones antiguas.

El aviso de venta al vendedor usa un ID de trabajo estable por reserva. Los envíos incorporan clave de idempotencia de Resend. Los callbacks de MP/WeTravel y la cola preparan los avisos sin reemplazar los avisos existentes a cliente/administrador. Requiere Resend y el cron existente funcionando; poner un trabajo en cola no acredita entrega.

**Ventas → Comunicación** muestra los correos registrados para la reserva. «Enviado» indica aceptación por Resend. Para registrar entrega o rebote, configurar el webhook de Resend en `/api/resend/webhook` con los eventos `email.delivered`, `email.bounced` y `email.failed`, y guardar su secreto de firma en `RESEND_WEBHOOK_SECRET`. Restringir `reservationEmailReceipts` a acceso de servidor en Firestore. Los correos históricos sin evento de entrega conservan el estado registrado.

El cron de correos procesa hasta tres tandas por ejecución y reserva parte de cada tanda para vouchers de salidas dentro de 24 horas. Los correos fallidos pasan a revisión manual después de seis intentos fallidos. GitHub Actions avisa si falta el índice de despacho y registra un error si detecta correos listos o en envío desde hace 15 minutos. **Correos** muestra también la última ejecución y avisa cuando no hay una reciente. Si un trabajo queda en `sending`, verificar el historial de Resend antes de reencolarlo: el proveedor puede haber aceptado el mensaje aunque Firestore no haya registrado el resultado.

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
