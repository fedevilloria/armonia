import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import {
  Global,
  INestApplication,
  Module,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { DataSource } from 'typeorm';
import request from 'supertest';
import { AuthModule } from '../src/auth/auth.module';
import { AppointmentsModule } from '../src/modules/appointments/appointments.module';
import { Clock } from '../src/modules/appointments/application/ports/clock';
import { PatientAccessFactory } from '../src/modules/appointments/infrastructure/transactions/patient-access.factory';
import { TypeOrmPatientAccessFactory } from '../src/modules/appointments/infrastructure/transactions/typeorm-patient-access.factory';
import {
  authorizedHttpDatabase,
  closeHttpDatabase,
  httpDatabaseOptions,
  httpPostgresRequested,
  preflightHttpDatabase,
  safeHttpDatabase,
} from './appointments-http-postgres.support';

// No AppModule, AppDataSource, dotenv, migraciones, synchronize ni destino implicito.
const target = authorizedHttpDatabase();
const requested = httpPostgresRequested();
const postgres = requested ? describe : describe.skip;

// Limites compatibles con lock_timeout/statement_timeout. Sin reintentos.
jest.setTimeout(30000);
jest.retryTimes(0);

// La transaccion ahora bloquea/revalida fechaBaja con el mismo manager antes
// de agenda/proceso. Esta suite HTTP no certifica la baja concurrente real;
// requiere una comprobacion posterior aislada sin reutilizar su evidencia.

@Global()
@Module({})
class HttpTestPersistenceModule {}

interface Fixtures {
  users: number[];
  professionals: number[];
  patients: number[];
  processes: number[];
}
postgres(
  'POST /appointments with real PostgreSQL (explicit authorization only)',
  () => {
    let source: DataSource | undefined,
      app: INestApplication<Server> | undefined,
      jwt: JwtService,
      fixtures: Fixtures;
    let failed = false;
    // No limpiar fixtures: un fallo impide continuar; el destino no puede reutilizarse.
    const check = (work: () => Promise<void>) => async () => {
      if (failed)
        throw new Error('Ensayo HTTP detenido; inspeccionar sin reintentar');
      try {
        await safeHttpDatabase(work);
      } catch (e) {
        failed = true;
        throw e;
      }
    };
    beforeAll(
      async () =>
        safeHttpDatabase(async () => {
          const password = process.env.ARMONIA_BOOKING_HTTP_TEST_PASSWORD;
          delete process.env.ARMONIA_BOOKING_HTTP_TEST_PASSWORD;
          if (!password) throw new Error('Credencial exclusiva HTTP requerida');
          source = new DataSource(httpDatabaseOptions(target, password));
          await source.initialize();
          await preflightHttpDatabase(source, target);
          fixtures = await seedHttpFixtures(source);
          const testing = await Test.createTestingModule({
            imports: [
              {
                module: HttpTestPersistenceModule,
                global: true,
                providers: [{ provide: DataSource, useValue: source }],
                exports: [DataSource],
              },
              ConfigModule.forRoot({
                isGlobal: true,
                ignoreEnvFile: true,
                ignoreEnvVars: true,
                load: [
                  () => ({ JWT_SECRET: 'booking-http-integration-test-only' }),
                ],
              }),
              AuthModule,
              AppointmentsModule,
            ],
          })
            .overrideProvider(PatientAccessFactory)
            .useClass(TypeOrmPatientAccessFactory)
            .overrideProvider(Clock)
            .useValue({ now: () => new Date('2030-01-01T12:00:00Z') })
            .compile();
          app = testing.createNestApplication();
          app.useGlobalPipes(
            new ValidationPipe({
              whitelist: true,
              forbidNonWhitelisted: true,
              transform: true,
            }),
          );
          await app.init();
          jwt = testing.get(JwtService);
        }),
      30000,
    );
    afterAll(async () =>
      safeHttpDatabase(async () => {
        try {
          await app?.close();
        } finally {
          await closeHttpDatabase(source);
        }
      }),
    );
    const token = (user = fixtures.users[1], rol = 'PROFESIONAL') =>
      jwt.sign({ sub: user, rol });
    const body = (patientId = fixtures.patients[0], startTime = '09:00') => ({
      patientId,
      date: '2030-01-07',
      startTime,
    });
    const post = (value: object, credential = token()) =>
      request(app!.getHttpServer())
        .post('/appointments')
        .auth(credential, { type: 'bearer' })
        .send(value);
    const count = async () => {
      const [row] = await source!.query<{ count: number }[]>(
        'SELECT count(*)::int AS count FROM public.appointments',
      );
      return row.count;
    };
    const rejectWithoutWrite = async (
      status: number,
      value: object,
      credential = token(),
    ) => {
      const before = await count();
      const response = await post(value, credential).expect(status);
      expect(await count()).toBe(before);
      return response;
    };
    it(
      '201 persists the server patient/professional/author/process and returns the public contract',
      check(async () => {
        const response = await post(body()).expect(201);
        const id = (response.body as { id: number }).id;
        expect(response.body).toEqual({
          id,
          patientId: fixtures.patients[0],
          date: '2030-01-07',
          startTime: '09:00',
          endTime: '09:30',
          status: 'RESERVED',
        });
        const [row] = await source!.query<Record<string, unknown>[]>(
          'SELECT patient_id,professional_id,created_by_user_id,therapeutic_process_id,status,created_at IS NOT NULL AS created,updated_at IS NOT NULL AS updated FROM public.appointments WHERE id=$1',
          [id],
        );
        expect(row).toEqual({
          patient_id: fixtures.patients[0],
          professional_id: fixtures.professionals[0],
          created_by_user_id: fixtures.users[1],
          therapeutic_process_id: fixtures.processes[0],
          status: 'RESERVED',
          created: true,
          updated: true,
        });
        expect(fixtures.users[1]).not.toBe(fixtures.professionals[0]);
      }),
    );
    it.each(['missing', 'foreign', 'closed', 'no-active'] as const)(
      '404 is identical for %s',
      (state) =>
        check(async () => {
          const patient =
            state === 'missing'
              ? 2147483647
              : fixtures.patients[
                  state === 'foreign' ? 1 : state === 'closed' ? 2 : 3
                ];
          const response = await rejectWithoutWrite(404, body(patient));
          expect(response.body).toEqual({
            statusCode: 404,
            message: 'Paciente no encontrado o no disponible',
          });
        })(),
    );
    it(
      '409 for an existing occupied interval',
      check(async () => {
        await rejectWithoutWrite(409, body(undefined, '10:00'));
      }),
    );
    it(
      '400 outside availability',
      check(async () => {
        await rejectWithoutWrite(400, body(undefined, '08:30'));
      }),
    );
    it.each([
      { patientId: 0 },
      { patientId: '1' },
      { date: '2030-02-30' },
      { startTime: '09:99' },
    ])('400 invalid body %p', (changes) =>
      check(async () => {
        await rejectWithoutWrite(400, { ...body(), ...changes });
      })(),
    );
    it(
      '401 for absent or invalid JWT',
      check(async () => {
        const before = await count();
        await request(app!.getHttpServer())
          .post('/appointments')
          .send(body())
          .expect(401);
        await post(body(), 'invalid.jwt.signature').expect(401);
        expect(await count()).toBe(before);
      }),
    );
    it(
      '403 for ADMINISTRADOR',
      check(async () => {
        await rejectWithoutWrite(
          403,
          body(),
          token(fixtures.users[0], 'ADMINISTRADOR'),
        );
      }),
    );
    it.each([3, 4])(
      '403 for unresolved/inactive professional user index %s',
      (index) =>
        check(async () => {
          await rejectWithoutWrite(403, body(), token(fixtures.users[index]));
        })(),
    );
    it.each([
      'professionalId',
      'therapeuticProcessId',
      'status',
      'duration',
      'endTime',
      'createdByUserId',
    ])('400 for forbidden client field %s', (field) =>
      check(async () => {
        await rejectWithoutWrite(400, { ...body(), [field]: 99 });
      })(),
    );
    it(
      'two simultaneous HTTP bookings produce one 201, one 409 and exactly one persisted row',
      check(async () => {
        const before = await count(),
          input = body(undefined, '11:00');
        const responses = await Promise.all([post(input), post(input)]);
        expect(responses.map((r) => r.status).sort()).toEqual([201, 409]);
        expect(await count()).toBe(before + 1);
        const [row] = await source!.query<{ count: number }[]>(
          "SELECT count(*)::int AS count FROM public.appointments WHERE professional_id=$1 AND date='2030-01-07' AND start_time='11:00' AND therapeutic_process_id=$2",
          [fixtures.professionals[0], fixtures.processes[0]],
        );
        expect(row.count).toBe(1);
      }),
    );
  },
);

async function seedHttpFixtures(source: DataSource): Promise<Fixtures> {
  const label = randomUUID().replaceAll('-', '');
  return source.transaction('READ COMMITTED', async (manager) => {
    const [role] = await manager.query<{ id: number }[]>(
      'SELECT "idRol" AS id FROM public.roles WHERE nombre=\'PROFESIONAL\'',
    );
    const [admin] = await manager.query<{ id: number }[]>(
      'SELECT "idRol" AS id FROM public.roles WHERE nombre=\'ADMINISTRADOR\'',
    );
    const [doc] = await manager.query<{ id: number }[]>(
      'SELECT "idTipoDocumento" AS id FROM public.tipos_documento WHERE descripcion=\'DNI\'',
    );
    if (!role || !admin || !doc) throw new Error('Catalogos HTTP incompletos');
    const users: number[] = [],
      professionals: number[] = [],
      patients: number[] = [],
      processes: number[] = [];
    const [speciality] = await manager.query<{ id: number }[]>(
      'INSERT INTO public.especialidades(nombre,descripcion) VALUES($1,$2) RETURNING "idEspecialidad" AS id',
      ['HTTP_' + label, 'Fixture ficticio HTTP'],
    );
    for (let i = 0; i < 5; i++) {
      const [user] = await manager.query<{ id: number }[]>(
        'INSERT INTO public.usuarios(nombre,apellido,"correoElectronico",contrasena,"idRol") VALUES($1,$2,$3,$4,$5) RETURNING "idUsuario" AS id',
        [
          'HTTP_FICTICIO',
          String(i),
          label + '-' + i + '@example.invalid',
          'NOT_A_USABLE_LOGIN_PASSWORD',
          i === 0 ? admin.id : role.id,
        ],
      );
      users.push(user.id);
    }
    for (const i of [1, 2, 4]) {
      const [professional] = await manager.query<{ id: number }[]>(
        'INSERT INTO public.profesionales("nroDNI",matricula,telefono,"descripcionProfesional","idUsuario","idTipoDocumento","idEspecialidad","fechaBaja") VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING "idProfesional" AS id',
        [
          'HTTP_' + label + i,
          'HTTP_' + label + i,
          '000',
          'Fixture HTTP',
          users[i],
          doc.id,
          speciality.id,
          i === 4 ? '2029-01-01' : null,
        ],
      );
      professionals.push(professional.id);
    }
    for (let i = 0; i < 4; i++) {
      const [patient] = await manager.query<{ id: number }[]>(
        'INSERT INTO public.patients(nombre,apellido,telefono,"correoElectronico","idTipoDocumento","numeroDocumento","fechaNacimiento",direccion,pareja) VALUES($1,$2,$3,$4,$5,$6,$7,$8,false) RETURNING "idPaciente" AS id',
        [
          'HTTP_FICTICIO',
          String(i),
          '000',
          label + '-p' + i + '@example.invalid',
          doc.id,
          'HTTP_' + label + i,
          '1990-01-01',
          'Fixture HTTP',
        ],
      );
      patients.push(patient.id);
    }
    for (let i = 0; i < 3; i++) {
      const [process] = await manager.query<{ id: number }[]>(
        'INSERT INTO public.procesos_terapeuticos("idPaciente","idProfesional","idEstadoProcesoTerapeutico","fechaInicio") VALUES($1,$2,$3,$4) RETURNING "idProcesoTerapeutico" AS id',
        [
          patients[i],
          professionals[i === 1 ? 1 : 0],
          i === 2 ? 3 : 1,
          '2029-01-01',
        ],
      );
      processes.push(process.id);
    }
    await manager.query(
      "INSERT INTO public.availabilities(professional_id,day_of_week,start_time,end_time,duration,valid_from,valid_until) VALUES($1,'MONDAY','09:00','12:00',30,'2030-01-01','2030-01-31')",
      [professionals[0]],
    );
    await manager.query(
      "INSERT INTO public.appointments(professional_id,patient_id,therapeutic_process_id,date,start_time,end_time,created_by_user_id) VALUES($1,$2,$3,'2030-01-07','10:00','10:30',$4)",
      [professionals[0], patients[0], processes[0], users[1]],
    );
    return { users, professionals, patients, processes };
  });
}
