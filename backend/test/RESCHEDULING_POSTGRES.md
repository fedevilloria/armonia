# Ensayos PostgreSQL de reprogramacion (solo preparacion; no ejecutar sin autorizacion)

Destinos propuestos; su disponibilidad NO ha sido consultada:

- Fresh: armonia_booking_rescheduling_migrations_test / armonia_booking_rescheduling_migrations_test_runner.
- Upgrade: armonia_booking_rescheduling_upgrade_test / armonia_booking_rescheduling_upgrade_test_runner.
- HttpSchema y Http: armonia_booking_rescheduling_http_test / armonia_booking_rescheduling_http_test_runner.

Todos son exclusivos en localhost:5432, PostgreSQL 18.3 Windows y esquema public. Los roles deben ser propietarios limitados, LOGIN, sin SUPERUSER, CREATEDB, CREATEROLE, REPLICATION, BYPASSRLS ni membresias. El ejecutor no crea roles/bases ni instala extensiones: primero requieren inventario y aprovisionamiento autorizados, con btree_gist 1.8 ya instalada en public.

No usar ninguna base existente de evidencia ni armonia. No importar configuracion habitual, leer credenciales de desarrollo o activar sincronizacion. El destino no se recibe como argumento ni URL. Las contrasenas se solicitan ocultas por el lanzador y pasan solo en el entorno privado del proceso hijo; se eliminan referencias al finalizar. No se requiere ni acepta usuario administrativo.

Modos, cada uno con autorizacion independiente y sin avance automatico:

1. ValidateOnly (predeterminado): pruebas sin conexion, SHA-256/Git, inventario de 20 clases y 12 metadatos. Nunca conecta.
2. Fresh: requiere base vacia salvo extension. Instala las 20 migraciones reales con transaction all; comprueba esquema20 y tablas de negocio vacias. Luego confirma fixtures ficticios y prueba FK, UNIQUE, CHECK, multiples NULL, DELETE RESTRICT (23001), UPDATE NO ACTION (23503). Las pruebas de restricciones usan SAVEPOINT y ROLLBACK final; los fixtures iniciales quedan como evidencia. No desactiva restricciones.
3. Upgrade: requiere otra base con exactamente 19 migraciones auditadas, extension y sin datos de negocio; no reinstala las 19; inserta y confirma fixtures reales antes de existir rescheduled_from_id; captura linea base consistente; aplica solo la 20 y compara datos completos, IDs/nombres/timestamps originales, columnas originales y sus posiciones dentro de la misma base, restricciones, indices, enums, extension y secuencias. Solo acepta columna nullable, tres restricciones, un indice y fila20. La secuencia de migrations avanza exactamente uno; las demas se conservan. Todos los links previos deben quedar NULL.
4. HttpSchema: audita las 20 migraciones ya preparadas en el tercer destino sin datos de negocio. Se detiene sin insertar fixtures ni iniciar Nest de prueba.
5. Http: exige esquema20 compatible y tablas de negocio vacias. Usa Nest TestingModule, JWT/roles/identidad reales, controller, servicios y repositorios reales. No inicia main.ts ni AppModule. Confirma 31 fixtures ficticios identificados por UUID/correos example.invalid; conserva los commits del ensayo. Quince casos HTTP agrupan RESERVED/CONFIRMED, idempotencia rechazada, grilla exacta/ambiguedad, errores, cuatro fallos controlados de UPDATE/INSERT, doble reprogramacion, ambos ordenes frente a cancelacion y reserva, cadenas y regresiones. Las dos conexiones de trabajo y el observador tienen PID verificados; los bloqueos se prueban con pg_blocking_pids y wait_event_type=Lock, nunca solo con pausas.

Evidencia: %TEMP%\ArmoniaReschedulingEvidence\<RunID>\execution.jsonl y process-exit.json. El bloqueo exclusivo <base>-<modo>.lock.json evita repetir el modo, incluso despues de un error. No borrar ni modificar esos archivos para reintentar. El journal registra escenarios, operaciones reconocidas, IDs asignados, ACK de COMMIT/ROLLBACK y estados inciertos. El resultado definitivo exige tambien codigo de salida 0 y numero exacto de casos verificados en PowerShell. No se guardan SQL, parametros, claves, tokens, datos personales ni filas completas.

Los escenarios reales se omiten por defecto. La ejecucion comienza solo con -Authorize y confirmacion exacta de la base. Los modos de escritura deben ejecutarse UNA SOLA VEZ y revisarse por separado:

    powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\test\run-rescheduling-postgres.ps1 -Mode ValidateOnly
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\test\run-rescheduling-postgres.ps1 -Mode Fresh -Authorize
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\test\run-rescheduling-postgres.ps1 -Mode Upgrade -Authorize
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\test\run-rescheduling-postgres.ps1 -Mode HttpSchema -Authorize
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\test\run-rescheduling-postgres.ps1 -Mode Http -Authorize

Ejecutar desde backend. No pegar juntos los comandos autorizados para fases distintas. Fresh termina con dos casos, Upgrade/HttpSchema con uno cada uno y Http con quince. El resultado esperado es salida 0, RESCHEDULING_PROCESS_EXIT_0 y process-exit.json verified=true. ValidateOnly no crea evidencia de PostgreSQL.

Ante fallos: detenerse sin limpiar, restaurar, reintentar ni ejecutar revert. Conservar fixtures y todos los recibos. Un error de conexion no prueba rollback: si falta el ACK del COMMIT queda incertidumbre. TypeORM puede crear migrations antes de la transaccion global. Un INSERT revertido puede consumir secuencia sin dejar fila; esto se contempla en HTTP y en las pruebas negativas. La prueba de preservacion durante migration20 no inserta turnos y por ello exige secuencias de negocio identicas. Consultas autenticadas de solo lectura para diagnosticar requeriran una etapa posterior.

Los mocks de la suite safety verifican control de flujo, formatos y fallos: no sustituyen ninguna comprobacion PostgreSQL real. Los ejecutores/suites anteriores se conservan intactos. Cualquier cambio de codigo invalida las huellas y requiere nueva revision, no actualizacion automatica de pins.
