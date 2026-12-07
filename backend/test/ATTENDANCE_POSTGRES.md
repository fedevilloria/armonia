# Asistencia BACK 3: suite PostgreSQL independiente

Preparada sin conexiones. Destino unico localhost:5432, PostgreSQL18.3 Windows, public, armonia_booking_attendance_test; rol limitado/owner armonia_booking_attendance_test_runner. Ninguna base anterior permitida. No actualizar manifiestos historicos.

## Preparacion futura, cada escritura bajo autorizacion separada
1. Inventario administrativo BEGIN READ ONLY/ROLLBACK en postgres para nombres disponibles, version180003 y btree_gist1.8 trusted disponible; todavia no ejecutado.
2. Crear exclusivamente rol limitado LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS y base nueva TEMPLATE template0 UTF8. Contraseñas ocultas y diferentes, registrar ACK de rol y base; no reintentos ni limpieza. Aprovisionamiento no incluido ni autorizado en esta etapa.
3. Instalar btree_gist1.8 public y las20 migraciones existentes con transaction all, sin AppModule/AppDataSource/.env. Verificar historial exacto, metadatos12, restricciones/indices y negocio vacio. No usar synchronize. Esta suite no instala migraciones.
4. ValidateOnly sin conexion; revisar autorizacion de codigo nuevo.
5. Una sola ejecucion Http -Authorize. Confirmacion exacta y password oculto del rol limitado. No usar credenciales administrativas para la suite.

## Ejecucion manual futura
Desde PowerShell: $runner = Join-Path 'D:\UTN\Seminario\armonia\backend\test' 'run-attendance-postgres.ps1'
ValidateOnly: powershell.exe -NoProfile -ExecutionPolicy Bypass -File $runner -Mode ValidateOnly
Http, solamente tras aprobacion: powershell.exe -NoProfile -ExecutionPolicy Bypass -File $runner -Mode Http -Authorize

## Cobertura real preparada:22 casos
Matriz RESERVED/CONFIRMED a ATTENDED/NOT_ATTENDED; antes, exacto y despues del fin (America/Argentina/Buenos_Aires), idempotencia para ambos resultados, contradicciones, CANCELLED/RESCHEDULED, propiedad404, proceso cerrado/NULL, vinculo rescheduledFrom preservado, turno historico2000, rollback tras UPDATE reconocido, doble asistencia igual y opuesta, asistencia frente a cancelacion/reprogramacion y bloqueo de disponibilidad por ambos estados. La asistencia gana en los escenarios mixtos: los competidores esperan FOR UPDATE y luego reciben409; no se pretende que cancelacion/reprogramacion puedan modificar un turno ya finalizado.
Clock inyectado compartido, sin cambios de produccion. Repositorios/servicios/guards/JWT/controller reales via Nest TestingModule y Supertest. Persistencia real unicamente en modo autorizado. Utilidades de coordinacion y probe copiadas/adaptadas en archivos nuevos; no se invocan autorizaciones historicas. Dos conexiones worker max2 y observador separado max1; PIDs distintos, pg_blocking_pids y wait_event_type Lock. No aprobar concurrencia solo por pausas.

## Fixtures y preservacion
28 filas ficticias:3usuarios,1especialidad,2profesionales,2pacientes,3procesos (2activos y1cerrado),1disponibilidad,16turnos. UUID/etiqueta ATTENDANCE y example.invalid; password placeholder inutil, JWT solo memoria, sin datos clinicos. Autor NULL y no NULL; fechas conocidas; original RESCHEDULED enlazado a sucesor; fin horario sin superposiciones prohibidas. Sembrado unica transaccion, ACK observado y filas conservadas. Ocho turnos cambian a ATTENDED y cuatro a NOT_ATTENDED si toda la suite aprueba (revisar ledger del recibo, no inferir por cantidad).
Comparacion completa de cada fila antes/despues salvo status/updated_at, todas las filas esperadas por caso y al final, huellas del resto de tablas y secuencias completas estables tras seed. Los UPDATE de asistencia no consumen secuencias. El INSERT de prueba de exclusion usa ID explicito y rollback para no avanzar secuencias. No imprimir filas ni huellas en consola.

## Seguridad/evidencia
Preflight logico separado de verifyAttendanceCode. Validacion de destino estricto, owner/permisos limitados, 20 migraciones, btree_gist1.8, esquema public, restricciones validadas, indices validos/listos,12entidades, negocio vacio, sin otras conexiones. SchemaBuilder.log dentro de snapshotREADONLY, nunca ejecutar sus sentencias.
Manifiesto nuevo appointments-attendance-code.json incluye codigo actual y testing independiente; no autoriza codigo futuro ni reutilizar bases de evidencia. Cambio posterior debe detener, sin actualizar hashes automaticamente.
Windows ACL usuario actual y SYSTEM; bloqueo exclusivo %TEMP%/ArmoniaAttendanceEvidence/attendance.lock.json. UUID por intento, execution.jsonl,baseline.json,report.json,process-exit.json. No limpiar ni sobrescribir. COMMIT/ROLLBACK solo confirmados tras ACK; perdida de ACK incierta, conservar evidencia e investigar antes de otra accion. RUN_VERIFIED exige22casos, auditoria y cierre; recibo de exito requiere tambien salida0 real. STOPPED_NO_RETRY ante cualquier discrepancia.
Pruebas sin conexion usan simulaciones solo para instrumentacion/preflight; no constituyen evidencia PostgreSQL. ValidateOnly nunca habilita Http. No iniciar backend de produccion; solo aplicacion de testing en suite autorizada.