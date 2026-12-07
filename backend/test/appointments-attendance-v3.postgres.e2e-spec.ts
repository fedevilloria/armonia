import {
  assertConcurrentShares,
  technicalEqual,
  technicalDiagnostic,
  refuseStoppedCase,
} from './appointments-attendance-v3-diagnostics';
import { digest as requireDigest } from './appointments-attendance-v3-authorization';
import {
  verifyAttendanceCode,
  ATTENDANCE_V3_CASES,
} from './appointments-attendance-v3-authorization';
import type { Server } from 'node:http';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
import { DataSource, QueryRunner } from 'typeorm';
import request from 'supertest';
import { AuthModule } from '../src/auth/auth.module';
import { AppointmentsModule } from '../src/modules/appointments/appointments.module';
import { Clock } from '../src/modules/appointments/application/ports/clock';
import {
  attendanceTarget,
  attendanceRequested,
  attendanceOptions,
  attendancePreflight,
  closeAttendanceDatabase,
  safeAttendanceError,
  unchangedIdentity,
} from './appointments-attendance-v3-postgres.support';
import {
  seedAttendanceFixtures,
  Fixtures,
} from './appointments-attendance-v3-fixtures';
import { attendanceProbe } from './appointments-attendance-v3-probe';
import {
  bounded,
  observeBlocking,
} from './appointments-attendance-v3-coordination';

@Global()
@Module({})
class AttendancePersistenceModule {}
const real = attendanceRequested() ? describe : describe.skip;
jest.setTimeout(30000);
jest.retryTimes(0);
real(
  'PATCH attendance PostgreSQL: exclusive new destination, retained evidence',
  () => {
    let source: DataSource,
      observer: DataSource,
      observation: QueryRunner,
      app: INestApplication<Server> | undefined,
      jwt: JwtService,
      fixtures: Fixtures;
    let stopped = false,
      phase = 'SETUP',
      scenario = 'SETUP',
      journal: string,
      observerPid: number;
    const id = process.env.ARMONIA_BOOKING_ATTENDANCE_V3_RUN_ID ?? '';
    let now = new Date('2030-01-08T12:00:00Z');
    const expectedAppointments = new Map<number, Record<string, unknown>>();
    const completedScenarios = new Set<string>();
    let originalOtherRows: unknown, baselineSequences: unknown;
    const sequences = async () => {
      const names = (await observation.query(
        "SELECT sequencename FROM pg_sequences WHERE schemaname='public' ORDER BY sequencename",
      )) as { sequencename: string }[];
      const values: { name: string; value: unknown }[] = [];
      for (const { sequencename } of names) {
        if (!/^[A-Za-z_0-9]+$/.test(sequencename))
          throw new Error('UNEXPECTED_SEQUENCE_NAME');
        values.push({
          name: sequencename,
          value: await observation.query(
            'SELECT last_value::text,is_called FROM public."' +
              sequencename +
              '"',
          ),
        });
      }
      return values;
    };
    const digestRows = (rows: unknown) => requireDigest(JSON.stringify(rows));
    const otherRows = async () => {
      const result: Record<string, unknown> = {};
      for (const table of [
        'usuarios',
        'profesionales',
        'especialidades',
        'patients',
        'procesos_terapeuticos',
        'availabilities',
        'historias_clinicas',
        'evoluciones_clinicas',
        'roles',
        'tipos_documento',
        'estados_proceso_terapeutico',
      ]) {
        result[table] = await observation.query(
          `SELECT md5(coalesce(string_agg(row_to_json(t)::text,'' ORDER BY row_to_json(t)::text),'')) AS digest FROM public."${table}" t`,
        );
      }
      return result;
    };
    const allAppointments = () =>
      observation.query(
        'SELECT * FROM public.appointments ORDER BY id',
      ) as Promise<Record<string, unknown>[]>;
    const remember = async (appointmentId: number) => {
      const [value] = (await observation.query(
        'SELECT * FROM public.appointments WHERE id=$1',
        [appointmentId],
      )) as Record<string, unknown>[];
      if (!value) throw new Error('EXPECTED_APPOINTMENT_MISSING');
      expectedAppointments.set(appointmentId, value);
    };
    const record = (event: string, extra: Record<string, unknown> = {}) => {
      if (journal)
        appendFileSync(
          journal,
          JSON.stringify({ run: id, scenario, phase, event, ...extra }) + '\n',
          { mode: 0o600 },
        );
    };
    const guarded = (name: string, work: () => Promise<void>) => async () => {
      scenario = name;
      phase = 'NOT_STARTED';
      refuseStoppedCase(stopped, record);
      if (
        !(ATTENDANCE_V3_CASES as readonly string[]).includes(name) ||
        completedScenarios.has(name)
      )
        throw new Error('CASE_ID_INVALID');
      scenario = name;
      phase = 'CASE';
      record('CASE_STARTED');
      try {
        await work();
        expect(await allAppointments()).toEqual(
          [...expectedAppointments.values()].sort(
            (a, b) => Number(a.id) - Number(b.id),
          ),
        );
        expect(await otherRows()).toEqual(originalOtherRows);
        expect(await sequences()).toEqual(baselineSequences);
        completedScenarios.add(name);
        record('CASE_VERIFIED');
      } catch (error) {
        stopped = true;
        record('CASE_FAILED', {
          ...safeAttendanceError(error),
          ...technicalDiagnostic(error),
        });
        throw new Error('ATTENDANCE_V3_CASE_FAILED_SEE_RECEIPT');
      } finally {
        now = new Date('2030-01-08T12:00:00Z');
      }
    };
    beforeAll(async () => {
      const codeSha256 = verifyAttendanceCode();
      if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('RUN_ID_REQUIRED');
      const base = join(tmpdir(), 'ArmoniaAttendanceV3Evidence');
      const lock = JSON.parse(
        readFileSync(join(base, 'attendance.lock.json'), 'utf8'),
      ) as { id: string; database: string; codeSha256: string };
      if (
        lock.id !== id ||
        lock.database !== attendanceTarget().database ||
        lock.codeSha256 !== codeSha256
      )
        throw new Error('EXECUTION_LOCK_MISMATCH');
      journal = join(base, id, 'execution.jsonl');
      writeFileSync(journal, '', { flag: 'wx', mode: 0o600 });
      record('RUN_STARTED', { codeSha256 });
      let password = process.env.ARMONIA_BOOKING_ATTENDANCE_V3_PASSWORD;
      delete process.env.ARMONIA_BOOKING_ATTENDANCE_V3_PASSWORD;
      try {
        if (!password) throw new Error('PASSWORD_REQUIRED');
        source = new DataSource(
          attendanceOptions(attendanceTarget(), password),
        );
        await source.initialize();
        phase = 'PREFLIGHT';
        await attendancePreflight(source, attendanceTarget());
        record('PREFLIGHT_VERIFIED');
        phase = 'SEED';
        record('SEED_STARTED');
        const seedProbe = attendanceProbe(
          source,
          undefined,
          false,
          (event, detail) => record(event, detail),
        );
        try {
          fixtures = await seedAttendanceFixtures(source);
        } finally {
          try {
            record('SEED_TRANSACTION_STATE', { ...seedProbe.state });
          } finally {
            seedProbe.restore();
          }
        }
        record('FIXTURES_COMMITTED', { ids: fixtures });
        observer = new DataSource({
          ...attendanceOptions(attendanceTarget(), password),
          extra: {
            max: 1,
            options:
              '-c search_path=public -c TimeZone=UTC -c default_transaction_read_only=on -c statement_timeout=10000',
          },
        });
        await observer.initialize();
        observation = observer.createQueryRunner();
        await observation.connect();
        const [pid] = (await observation.query(
          'SELECT pg_backend_pid() AS pid',
        )) as { pid: number }[];
        observerPid = pid.pid;
        const seededRows = await allAppointments();
        expect(
          seededRows.map((r) => r.id).sort((a, b) => Number(a) - Number(b)),
        ).toEqual([...fixtures.appointments].sort((a, b) => a - b));
        for (const [table, count] of [
          ['usuarios', 3],
          ['especialidades', 1],
          ['profesionales', 2],
          ['patients', 2],
          ['procesos_terapeuticos', 3],
          ['availabilities', 1],
          ['appointments', 16],
          ['historias_clinicas', 0],
          ['evoluciones_clinicas', 0],
        ] as const) {
          const [actual] = (await observation.query(
            'SELECT count(*)::int AS n FROM public."' + table + '"',
          )) as { n: number }[];
          expect(actual.n).toBe(count);
        }
        for (const value of seededRows)
          expectedAppointments.set(value.id as number, value);
        originalOtherRows = await otherRows();
        baselineSequences = await sequences();
        writeFileSync(
          join(tmpdir(), 'ArmoniaAttendanceV3Evidence', id, 'baseline.json'),
          JSON.stringify({
            id,
            codeSha256,
            fixtureIds: fixtures,
            appointmentsSha256: digestRows(await allAppointments()),
            otherRows: originalOtherRows,
            sequences: baselineSequences,
          }),
          { flag: 'wx', mode: 0o600 },
        );
        const module = await Test.createTestingModule({
          imports: [
            {
              module: AttendancePersistenceModule,
              global: true,
              providers: [{ provide: DataSource, useValue: source }],
              exports: [DataSource],
            },
            ConfigModule.forRoot({
              isGlobal: true,
              ignoreEnvFile: true,
              ignoreEnvVars: true,
              load: [() => ({ JWT_SECRET: randomUUID() })],
            }),
            AuthModule,
            AppointmentsModule,
          ],
        })
          .overrideProvider(Clock)
          .useValue({ now: () => now })
          .compile();
        app = module.createNestApplication();
        app.useGlobalPipes(
          new ValidationPipe({
            whitelist: true,
            forbidNonWhitelisted: true,
            transform: true,
          }),
        );
        await app.init();
        jwt = module.get(JwtService);
      } catch (error) {
        stopped = true;
        record('SETUP_FAILED', safeAttendanceError(error));
        throw new Error('ATTENDANCE_V3_SETUP_FAILED_SEE_RECEIPT');
      } finally {
        password = undefined;
      }
    });
    afterAll(async () => {
      let throwAfterClose = false,
        closeFailed = false;
      const finalRecord = (
        event: string,
        extra: Record<string, unknown> = {},
      ) => {
        try {
          record(event, extra);
        } catch {
          closeFailed = true;
        }
      };
      if (completedScenarios.size !== ATTENDANCE_V3_CASES.length)
        stopped = true;
      scenario = 'FINALIZE';
      phase = 'FINAL_AUDIT';
      if (observation && originalOtherRows) {
        try {
          expect(await otherRows()).toEqual(originalOtherRows);
          expect(await sequences()).toEqual(baselineSequences);
          if (!stopped)
            expect(await allAppointments()).toEqual(
              [...expectedAppointments.values()].sort(
                (a, b) => Number(a.id) - Number(b.id),
              ),
            );
          finalRecord(
            stopped ? 'NON_APPOINTMENT_ROWS_VERIFIED' : 'FINAL_DATA_VERIFIED',
          );
        } catch (error) {
          stopped = true;
          finalRecord('FINAL_AUDIT_FAILED', safeAttendanceError(error));
          throwAfterClose = true;
        }
      }
      phase = 'CLOSE';

      for (const [name, close] of [
        [
          'OBSERVER_RUNNER',
          async () => {
            await observation?.release();
          },
        ],
        [
          'APPLICATION',
          async () => {
            await app?.close();
          },
        ],
        ['SOURCE', () => closeAttendanceDatabase(source)],
        ['OBSERVER_SOURCE', () => closeAttendanceDatabase(observer)],
      ] as const) {
        try {
          await bounded(close(), 10000);
          finalRecord('CONNECTION_CLOSED', { resource: name });
        } catch (error) {
          closeFailed = true;
          finalRecord('CLOSE_FAILED', {
            resource: name,
            ...safeAttendanceError(error),
          });
        }
      }
      if (journal)
        writeFileSync(
          join(tmpdir(), 'ArmoniaAttendanceV3Evidence', id, 'report.json'),
          JSON.stringify({
            id,
            completedScenarios: [...completedScenarios],
            fixtureIds: fixtures,
            closed: !closeFailed,
            verified: !stopped && !closeFailed,
          }),
          { flag: 'wx', mode: 0o600 },
        );
      if (!closeFailed) finalRecord('CONNECTIONS_CLOSED');
      finalRecord(stopped || closeFailed ? 'RUN_FAILED' : 'RUN_VERIFIED');
      if (closeFailed || throwAfterClose)
        throw new Error('CONNECTION_CLOSE_FAILED');
    });
    const token = (foreign = false) =>
      jwt.sign({ sub: fixtures.users[foreign ? 2 : 1], rol: 'PROFESIONAL' });
    const attendance = (
      index: number,
      status: 'ATTENDED' | 'NOT_ATTENDED' = 'ATTENDED',
      foreign = false,
    ) =>
      request(app!.getHttpServer())
        .patch(`/appointments/${fixtures.appointments[index]}/attendance`)
        .auth(token(foreign), { type: 'bearer' })
        .send({ status });
    const post = (time: string) =>
      request(app!.getHttpServer())
        .post('/appointments')
        .auth(token(), { type: 'bearer' })
        .send({
          patientId: fixtures.patients[0],
          date: '2030-01-07',
          startTime: time,
        });
    const row = async (index: number) => {
      const [value] = (await observation.query(
        'SELECT * FROM public.appointments WHERE id=$1',
        [fixtures.appointments[index]],
      )) as Record<string, unknown>[];
      return value;
    };
    const slots = () =>
      request(app!.getHttpServer())
        .get('/appointments/free-slots')
        .query({ date: '2030-01-07' })
        .auth(token(), { type: 'bearer' });
    async function change(index: number, status: 'ATTENDED' | 'NOT_ATTENDED') {
      const before = await row(index);
      const p = attendanceProbe(source, undefined, false, (e, d) =>
        record(e, d),
      );
      try {
        phase = 'HTTP_AND_COMMIT';
        expect((await attendance(index, status)).status).toBe(200);
        expect(p.state.updates).toBe(1);
        expect(p.state.commits).toBe(1);
        expect(p.state.rollbacks).toBe(0);
        expect(p.state.commitUnknown).toBe(false);
        const after = await row(index);
        expect(after.status).toBe(status);
        expect(unchangedIdentity(before, after)).toBe(true);
        expect(after.updated_at).not.toEqual(before.updated_at);
        expect(after.updated_at).toBeInstanceOf(Date);
        await remember(fixtures.appointments[index]);
      } finally {
        p.abort();
        p.restore();
      }
    }
    for (const [name, index, status] of [
      ['MATRIX_R_A', 0, 'ATTENDED'],
      ['MATRIX_C_N', 1, 'NOT_ATTENDED'],
      ['MATRIX_R_N_CLOSED', 2, 'NOT_ATTENDED'],
      ['MATRIX_C_A_NULL', 3, 'ATTENDED'],
    ] as const)
      it(
        name,
        guarded(name, async () => {
          await change(index, status);
          if (index === 2)
            expect((await row(index)).therapeutic_process_id).toBe(
              fixtures.processes[2],
            );
          if (index === 3)
            expect((await row(index)).therapeutic_process_id).toBeNull();
        }),
      );
    it(
      'BEFORE_END',
      guarded('BEFORE_END', async () => {
        now = new Date('2030-01-07T14:29:59.999Z');
        const before = await row(4);
        const p = attendanceProbe(source, undefined, false, (e, d) =>
          record(e, d),
        );
        try {
          expect((await attendance(4)).status).toBe(409);
          expect(p.state.updates).toBe(0);
          expect(p.state.rollbacks).toBe(1);
          expect(await row(4)).toEqual(before);
        } finally {
          p.abort();
          p.restore();
        }
      }),
    );
    it(
      'EXACT_END',
      guarded('EXACT_END', async () => {
        now = new Date('2030-01-07T14:30:00Z');
        await change(4, 'ATTENDED');
      }),
    );
    it(
      'AFTER_END',
      guarded('AFTER_END', async () => {
        now = new Date('2030-01-07T15:00:00.001Z');
        await change(5, 'NOT_ATTENDED');
      }),
    );
    for (const [name, index, status] of [
      ['IDEMPOTENT_A', 0, 'ATTENDED'],
      ['IDEMPOTENT_N', 1, 'NOT_ATTENDED'],
    ] as const)
      it(
        name,
        guarded(name, async () => {
          const before = await row(index);
          const p = attendanceProbe(source, undefined, false, (e, d) =>
            record(e, d),
          );
          try {
            expect((await attendance(index, status)).status).toBe(200);
            expect(p.state.updates).toBe(0);
            expect(p.state.commits).toBe(1);
            expect(await row(index)).toEqual(before);
          } finally {
            p.abort();
            p.restore();
          }
        }),
      );
    for (const [name, index, status] of [
      ['CONTRADICT_A', 0, 'NOT_ATTENDED'],
      ['CONTRADICT_N', 1, 'ATTENDED'],
      ['CANCELLED', 6, 'ATTENDED'],
      ['RESCHEDULED', 7, 'NOT_ATTENDED'],
    ] as const)
      it(
        name,
        guarded(name, async () => {
          const p = attendanceProbe(source, undefined, false, (e, d) =>
            record(e, d),
          );
          try {
            expect((await attendance(index, status)).status).toBe(409);
            expect(p.state.updates).toBe(0);
            expect(p.state.rollbacks).toBe(1);
          } finally {
            p.abort();
            p.restore();
          }
        }),
      );
    it(
      'OWNERSHIP',
      guarded('OWNERSHIP', async () => {
        const foreign = await attendance(13, 'ATTENDED', true);
        const missing = await request(app!.getHttpServer())
          .patch('/appointments/2147483647/attendance')
          .auth(token(), { type: 'bearer' })
          .send({ status: 'ATTENDED' });
        expect(foreign.status).toBe(404);
        expect(missing.status).toBe(404);
        expect(foreign.body).toEqual(missing.body);
      }),
    );
    it(
      'LINK_PRESERVATION',
      guarded('LINK_PRESERVATION', async () => {
        await change(14, 'ATTENDED');
        expect((await row(14)).rescheduled_from_id).toBe(
          fixtures.appointments[7],
        );
      }),
    );
    it(
      'HISTORICAL',
      guarded('HISTORICAL', async () => {
        await change(15, 'NOT_ATTENDED');
      }),
    );
    it(
      'POST_UPDATE_ROLLBACK',
      guarded('POST_UPDATE_ROLLBACK', async () => {
        const before = await row(8);
        const p = attendanceProbe(source, undefined, true, (e, d) =>
          record(e, d),
        );
        try {
          expect((await attendance(8)).status).toBe(503);
          expect(p.state.updates).toBe(1);
          expect(p.state.rollbacks).toBe(1);
          expect(p.state.commits).toBe(0);
          expect(p.state.rollbackUnknown).toBe(false);
          expect(await row(8)).toEqual(before);
        } finally {
          p.abort();
          p.restore();
        }
      }),
    );
    async function concurrent(
      index: number,
      kind: 'same' | 'opposite' | 'cancel' | 'reschedule',
    ) {
      const before = await row(index),
        p = attendanceProbe(source, 'lock', false, (e, d) => record(e, d)),
        pending: Promise<request.Response>[] = [];
      let primaryFailure: unknown;
      try {
        pending.push(attendance(index).then((r) => r));
        await p.wait(p.locked);
        const first = await p.wait(p.first);
        if (kind === 'same' || kind === 'opposite')
          pending.push(
            attendance(
              index,
              kind === 'same' ? 'ATTENDED' : 'NOT_ATTENDED',
            ).then((r) => r),
          );
        else
          pending.push(
            request(app!.getHttpServer())
              .patch(`/appointments/${fixtures.appointments[index]}/${kind}`)
              .auth(token(), { type: 'bearer' })
              .send(
                kind === 'cancel'
                  ? {}
                  : { date: '2030-01-14', startTime: '09:00' },
              )
              .then((r) => r),
          );
        const second = await p.wait(p.second);
        expect(new Set([first, second, observerPid]).size).toBe(3);
        await p.wait(
          observeBlocking(observation, second, first, [
            first,
            second,
            observerPid,
          ]),
        );
        record('FOR_UPDATE_BLOCK_OBSERVED', { first, second, observerPid });
        p.proceed();
        const results = await p.wait(Promise.all(pending));
        phase = 'POST_COMMIT_CONCURRENCY_ASSERTIONS';
        technicalEqual(
          'HTTP_RESULTS',
          [200, kind === 'same' ? 200 : 409],
          results.map((r) => r.status),
        );
        expect(p.state.updates).toBe(1);
        technicalEqual(
          'COMMIT_COUNT',
          kind === 'same' ? 2 : 1,
          p.state.commits,
        );
        technicalEqual(
          'ROLLBACK_COUNT',
          kind === 'same' ? 0 : 1,
          p.state.rollbacks,
        );
        expect(p.state.commitUnknown).toBe(false);
        expect(p.state.rollbackUnknown).toBe(false);
        phase = 'POST_COMMIT_CONCURRENCY_ASSERTIONS';
        assertConcurrentShares(kind, p.state, [first, second]);
        const after = await row(index);
        expect(after.status).toBe('ATTENDED');
        expect(unchangedIdentity(before, after)).toBe(true);
        await remember(fixtures.appointments[index]);
      } catch (error) {
        primaryFailure = error;
      } finally {
        p.abort();
        try {
          await bounded(Promise.allSettled(pending));
        } catch (error) {
          record('PENDING_CLOSE_FAILED', safeAttendanceError(error));
          primaryFailure ??= error;
        } finally {
          p.restore();
        }
      }
      if (primaryFailure instanceof Error) throw primaryFailure;
      if (primaryFailure) throw new Error('CONCURRENCY_OPERATION_FAILED');
    }
    for (const [name, index, kind] of [
      ['DOUBLE_SAME', 9, 'same'],
      ['DOUBLE_OPPOSITE', 10, 'opposite'],
      ['VS_CANCEL', 11, 'cancel'],
      ['VS_RESCHEDULE', 12, 'reschedule'],
    ] as const)
      it(
        name,
        guarded(name, () => concurrent(index, kind)),
      );
    it(
      'BLOCKING_STATUSES',
      guarded('BLOCKING_STATUSES', async () => {
        const response = await slots();
        expect(response.status).toBe(200);
        const available = (response.body as { slots: { startTime: string }[] })
          .slots;
        for (const time of ['09:00', '09:30'])
          expect(available.some((s) => s.startTime === time)).toBe(false);
        now = new Date('2030-01-01T12:00Z');
        for (const time of ['09:00', '09:30'])
          expect((await post(time)).status).toBe(409);
        const q = source.createQueryRunner();
        await q.connect();
        try {
          await q.startTransaction();
          let code: unknown, constraint: unknown;
          try {
            await q.query(
              `INSERT INTO public.appointments(id,professional_id,patient_id,therapeutic_process_id,date,start_time,end_time,status) VALUES(2147483647,$1,$2,$3,'2030-01-07','09:30','10:00','RESERVED')`,
              [
                fixtures.professionals[0],
                fixtures.patients[0],
                fixtures.processes[0],
              ],
            );
          } catch (error) {
            const e = error as {
              driverError?: { code?: string; constraint?: string };
              code?: string;
              constraint?: string;
            };
            code = (e.driverError ?? e).code;
            constraint = (e.driverError ?? e).constraint;
          }
          expect(code).toBe('23P01');
          expect(constraint).toBe('EX_appointments_professional_time');
        } finally {
          if (q.isTransactionActive) {
            await q.rollbackTransaction();
            record('DIRECT_EXCLUSION_ROLLBACK_CONFIRMED');
          }
          await q.release();
        }
      }),
    );
  },
);
