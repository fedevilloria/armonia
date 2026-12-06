# Asistencia PostgreSQL V2

Destino exclusivo localhost:5432 / armonia_booking_attendance_v2_test / armonia_booking_attendance_v2_test_runner; PostgreSQL 18.3 y public.

22 casos; nuevas autorizaciones y evidencias en %TEMP%/ArmoniaAttendanceV2Evidence. No reutilizar V1. Se conservan COMMIT y fixtures; sin limpieza ni reintentos.

Runner: run-attendance-v2-postgres.ps1 -Mode ValidateOnly; Http requiere -Authorize, confirmacion exacta y contrase?a oculta del rol limitado.

Aprovisionador: C:\Users\fedeb\AppData\Local\Temp\armonia-attendance-v2-setup-3e83488d-9de3-4e63-98b1-7793e4d79d24\run-attendance-v2-setup.ps1

Orden de modos: ValidateOnly, InventoryReadOnly, PrepareDatabase, InstallBtreeGist, PrepareMigrations, PreflightReadOnly; luego runner Http. Cada escritura exige autorizacion independiente y recibos previos verificados.

Ante fallo: detener y conservar evidencia; no borrar bloqueos ni repetir. No ejecutar PostgreSQL durante la preparacion.
