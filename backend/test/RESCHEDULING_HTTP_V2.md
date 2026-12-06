# HTTP V2 de reprogramacion - preparacion sin conexiones

Destino UNICO: localhost:5432, PostgreSQL18.3 Windows, public, armonia_booking_rescheduling_http_v2_test, propietario/rol armonia_booking_rescheduling_http_v2_test_runner.
Las bases anteriores quedan fuera del destino permitido. No se cambio su soporte ni sus ejecutores ni sus evidencias.

El lanzador run-rescheduling-http-v2.ps1 tiene ValidateOnly predeterminado y Http -Authorize. No expone otros destinos ni Fresh/Upgrade/HttpSchema. La autorizacion usa variables propias (ARMONIA_RESCHEDULING_HTTP_V2_*), sin aceptar la autorizacion anterior.

Primero inventario autorizado, provision de rol limitado/base nueva, extension btree_gist1.8 public y20 migraciones con transaction all. Cada fase se ejecuta separadamente mediante el auxiliar externo, requiere confirmacion exacta y NO avanza a otra fase automaticamente. Sin sincronizacion, dropSchema, migraciones automaticas ni credenciales administrativas durante la suite.

Luego una sola ejecucion Http, con confirmacion exacta de base y clave oculta. Exige identidad/owner/rol limitado,20 migraciones exactas,12 metadatos,esquema sin diferencias,restricciones validadas y negocio vacio. Crea31 fixtures ficticios UUID/example.invalid confirmados como evidencia, luego15 casos reales. El codigo de los15 casos es identico a la suite corregida salvo imports/variables de su infraestructura V2; una prueba sin conexion exige esa igualdad. Los IDs se obtienen del nuevo sembrado y no del intento previo. Reserva,cancelacion y reprogramacion usan componentes reales. Dos conexiones de trabajo y observador verifican PIDs y pg_blocking_pids/wait_event_type Lock.

Evidencia NUEVA: %TEMP%/ArmoniaReschedulingHttpV2Evidence/<RunID>/execution.jsonl,baseline20.json,process-exit.json. Lock exclusivo <base>-Http.lock.json. Sin reintentos,limpieza,restauracion ni eliminacion de fixtures. COMMIT confirmado conserva evidencia; ACK perdido mantiene incertidumbre. Un rollback puede consumir secuencias. Si algo falla, detenerse y auditar; no borrar locks.

El resultado exitoso exige15 CASE_VERIFIED,RUN_VERIFIED,cierre y salida real0. Las contrasenas no se escriben en archivos ni argumentos; solo entorno privado hijo,retirado de memoria del lanzador. No se muestran errores originales ni datos privados. No se carga .env,AppModule ni AppDataSource.

Pendientes: disponibilidad real de nombres,aprovisionamiento y pruebas PostgreSQL requieren autorizaciones futuras. Las pruebas sin conexion no prueban PostgreSQL. Los ejecutores viejos no deben reutilizarse. Cambios posteriores de codigo invalidan huellas y requieren revision, nunca actualizacion automatica.
