# Regresion final BACK 3: tres escenarios, una ejecucion

Destino unico: localhost:5432 / armonia_booking_final_regression_test / armonia_booking_final_regression_runner. PostgreSQL 18.3 Windows, public, btree_gist 1.8, veinte migraciones y doce entidades. No se utiliza AppModule, AppDataSource ni .env.

Las bases propuestas aun no fueron inventariadas. Ninguna etapa PostgreSQL fue ejecutada durante la preparacion.

## Etapas independientes (PowerShell local)

Desde D:\UTN\Seminario\armonia:

    $setup = 'D:\UTN\Seminario\armonia\backend\test\final-regression-setup\run-final-regression-setup.ps1'
    $http = 'D:\UTN\Seminario\armonia\backend\test\run-final-regression-postgres.ps1'
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File $setup -Mode ValidateOnly
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File $http -Mode ValidateOnly

Solo despues de revisar los resultados y autorizar cada etapa:

    powershell.exe -NoProfile -ExecutionPolicy Bypass -File $setup -Mode InventoryReadOnly
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File $setup -Mode PrepareDatabase -Authorize
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File $setup -Mode InstallBtreeGist -Authorize
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File $setup -Mode PrepareMigrations -Authorize
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File $setup -Mode PreflightReadOnly
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File $http -Mode Http -Authorize
    Write-Host "Codigo de salida: $LASTEXITCODE"

Cada comando es independiente: no ejecutarlos como cadena desatendida. Los modos de escritura exigen confirmacion exacta de la base y -Authorize. InventoryReadOnly y PrepareDatabase solicitan la clave de postgres para postgres; PrepareDatabase solicita ademas clave NUEVA del rol limitado y confirmacion, ambas ocultas (ASCII imprimible sin espacios, 16 a 128 caracteres, distinta de la administrativa). La validacion ocurre antes de reservar un intento de escritura. Las demas etapas solicitan la clave EXISTENTE del rol limitado. Secretos solo en memoria y entorno privado del hijo, nunca argumentos o archivos. SCRAM-SHA-256 y guardia de logging para la creacion del rol.

Evidencia de setup: %TEMP%\ArmoniaFinalRegressionSetupEvidence. Evidencia HTTP: %TEMP%\ArmoniaFinalRegressionEvidence. ACL protegidas para el usuario actual y SYSTEM, verificadas tambien en directorios existentes. No incorporar estos directorios a Git. Conservar dumps, datos y credenciales fuera del repositorio.

PreflightReadOnly verifica el estado actual y no requiere PrepareMigrations.verified.json: si se autorizara otra instalacion independiente, no se acepta su recibo arbitrario ni se inventa uno; se revalida el esquema actual, manteniendo recibos de aprovisionamiento y extension propios.

## Tres casos exactos

1. EXACT_START_AFTER_INSERT: ACK de INSERT, Clock al inicio, HTTP 400, rollback, cero filas.
2. PAST_START_AFTER_INSERT: ACK de INSERT, Clock +1ms, HTTP 400, rollback, cero filas.
3. FUTURE_START_AFTER_INSERT: ACK de INSERT, Clock -1ms, HTTP 201, commit, una fila.

Se usa el lunes 2030-01-07 09:30-10:00 del centro America/Argentina/Buenos_Aires. El Clock inicial es 09:00. No hay sleeps, temporizadores de coordinacion ni cambios al reloj del sistema. El ACK del INSERT se registra antes de cambiar Clock; se captura la fila completa dentro de la misma transaccion. QueryRunner.connect conserva su implementacion real y el resultado original del INSERT se devuelve intacto.

Se crean seis fixtures ficticios: usuario, especialidad, profesional activo, paciente, proceso activo y disponibilidad. Se conservan cat?logos y todos los fixtures, y al terminar exitosamente hay exactamente un turno. Las filas completas se auditan internamente y solo se guardan IDs ficticios, conteos y hashes en evidencia. No registrar passwords, hashes de passwords, SQL o parametros. Los dos rollbacks pueden consumir IDs: se comprueban las trece secuencias, sin reiniciarlas. El setup aplica migraciones existentes transaction:all (TypeORM puede crear migrations antes de la transaccion). No iniciar el backend habitual; la aplicacion Nest de testing solo atiende Supertest durante la suite.

El journal separa fixtures, cada caso y auditoria final; registra INSERT_CONFIRMED, COMMIT/ROLLBACK_STARTED y CONFIRMED/UNKNOWN, CASE_VERIFIED/FAILED/NOT_EXECUTED y cierres. Una conexion observadora read-only con PID independiente comprueba persistencia. Ambas conexiones son las unicas admitidas despues del seed. No se permiten UPDATE, DELETE, compensaciones ni DDL durante los casos.

El marcador final se publica solo con tres casos distintos y ordenados, auditoria final, cierres y salida real cero. Ante cualquier fallo se conserva todo y STOPPED_NO_RETRY; nunca repetir, limpiar, recrear ni restaurar automaticamente. Un commit desconocido requiere inspeccion posterior autenticada read-only, no se interpreta como rollback.

## Limites

La ultima lectura de Clock no garantiza un ACK de COMMIT anterior al inicio. El ensayo valida la rama temporal posterior al INSERT con PostgreSQL real, no reproduce una espera fisica de bloqueo ni repite los ensayos anteriores. Las autorizaciones quedan fijadas al HEAD y hashes actuales: despues de editar o consolidar commits pueden rechazar el nuevo codigo; nunca actualizar las autorizaciones historicas.
