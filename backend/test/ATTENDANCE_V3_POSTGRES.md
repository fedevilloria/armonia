# Asistencia PostgreSQL V3

Destino fijo localhost:5432, PostgreSQL18.3 Windows, public: armonia_booking_attendance_v3_test / armonia_booking_attendance_v3_test_runner. No otros destinos ni evidencias V1/V2.

22 escenarios identicos a V2. Clasificador corregido y regresiones QueryBuilder/QueryRunner reales con transportes ficticios; offline no demuestra PostgreSQL real.

Runner run-attendance-v3-postgres.ps1: ValidateOnly por defecto; Http requiere -Authorize, confirmacion exacta y password oculta limitada (no postgres). Evidencia nueva %TEMP%/ArmoniaAttendanceV3Evidence, lock exclusivo, journal,baseline,report,process-exit. No reintentos ni limpieza; conservar COMMIT y fixtures aun si falla. No empezar backend.

Aprovisionador: C:\Users\fedeb\AppData\Local\Temp\armonia-attendance-v3-setup-fd7b937f-8837-44a2-9fee-3a309581a0dd\run-attendance-v3-setup.ps1

Orden manual, cada etapa por separado: ValidateOnly; InventoryReadOnly; PrepareDatabase -Authorize; InstallBtreeGist -Authorize; PrepareMigrations -Authorize; PreflightReadOnly; runner ValidateOnly; Http -Authorize. Ninguna etapa avanza automaticamente. Inspectar salida0 y recibo antes de la siguiente.

Preflight final verifica el estado ACTUAL20 con lectura consistente y los antecedentes propios de base/extension. No depende del marcador PrepareMigrations ni consume recibos externos arbitrarios: si otra herramienta instalo20, este preflight verifica nuevamente todo el esquema, huellas y negocio vacio. Su recibo prueba lectura actual; no fabrica ACK COMMIT de una instalacion externa. Conserva cualquier fallo/lock de PrepareMigrations.

Password nueva+confirmacion antes de reservar creacion; SCRAM-SHA-256 en memoria, sin psql password. Otros modos solicitan explicitamente la password EXISTENTE del rol limitado, no administrativa. Una credencial incorrecta puede producir28P01: detener y preservar evidencia, sin reintentar. Passwords no en archivos/argumentos/logs; sin .env/AppDataSource/AppModule.

Permisos minimos, SIDs explicitos ACL usuario+SYSTEM y verificacion en carpetas preexistentes. max1 durante aprovisionamiento y QueryRunner liberado antes de postchecks. Config synchronize/migrationsRun/dropSchema/installExtensions false. Solo instalacion autorizada de extension1.8 y20migraciones transaction all. TypeORM puede crear migrations fuera de transaccion global; fallo no equivale a base vacia. COMMIT incierto no se interpreta como rollback.

Checks iniciales: nombres libres,host/puerto/version/owner/permisos,extension,migraciones exactas,12metadatos,tablas/columnas/constraints/indices,diffORM0,negocio vacio,cero sesiones ajenas y transacciones preparadas.

Mantener base exclusiva sin otros clientes. No tocar armonia ni bases de evidencia. No modificar hashes historicos. Un cambio posterior invalida esta autorizacion V3. No instalar dependencias ni migraciones adicionales.
