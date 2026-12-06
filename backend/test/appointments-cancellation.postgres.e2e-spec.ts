import type { Server } from 'node:http';
import { appendFileSync, mkdtempSync } from 'node:fs';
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
  cancellationTarget,
  cancellationRequested,
  cancellationOptions,
  cancellationPreflight,
  closeCancellationDatabase,
  safeCancellationError,
  unchangedIdentity,
} from './appointments-cancellation-postgres.support';
import {
  seedCancellationFixtures,
  Fixtures,
} from './appointments-cancellation-fixtures';
import { cancellationProbe } from './appointments-cancellation-probe';
import {
  bounded,
  observeBlocking,
} from './appointments-professional-race.support';

@Global()
@Module({})
class CancellationPersistenceModule {}
const real = cancellationRequested() ? describe : describe.skip;
jest.setTimeout(30000);
jest.retryTimes(0);
real(
  'PATCH cancellation PostgreSQL: exclusive new destination, retained evidence',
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
    const id = randomUUID();
    const expectedAppointments = new Map<number, Record<string, unknown>>();
    let originalOtherRows: unknown;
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
      if (stopped) throw new Error('STOPPED_NO_RETRY');
      scenario = name;
      phase = 'CASE';
      record('CASE_STARTED');
      try {
        await work();
        record('CASE_VERIFIED');
      } catch (error) {
        stopped = true;
        record('CASE_FAILED', safeCancellationError(error));
        throw new Error('CANCELLATION_CASE_FAILED_SEE_RECEIPT');
      }
    };
    beforeAll(async () => {
      journal = join(
        mkdtempSync(join(tmpdir(), 'armonia-cancellation-')),
        'execution.jsonl',
      );
      console.info('CANCELLATION_RECEIPT ' + journal);
      record('RUN_STARTED');
      let password = process.env.ARMONIA_BOOKING_CANCELLATION_PASSWORD;
      delete process.env.ARMONIA_BOOKING_CANCELLATION_PASSWORD;
      try {
        if (!password) throw new Error('PASSWORD_REQUIRED');
        source = new DataSource(
          cancellationOptions(cancellationTarget(), password),
        );
        await source.initialize();
        phase = 'PREFLIGHT';
        await cancellationPreflight(source, cancellationTarget());
        record('PREFLIGHT_VERIFIED');
        phase = 'SEED';
        record('SEED_STARTED');
        const seedProbe = cancellationProbe(
          source,
          undefined,
          false,
          (event, detail) => record(event, detail),
        );
        try {
          fixtures = await seedCancellationFixtures(source);
        } finally {
          try {
            record('SEED_TRANSACTION_STATE', { ...seedProbe.state });
          } finally {
            seedProbe.restore();
          }
        }
        record('FIXTURES_COMMITTED', { ids: fixtures });
        observer = new DataSource({
          ...cancellationOptions(cancellationTarget(), password),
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
        for (const value of await allAppointments())
          expectedAppointments.set(value.id as number, value);
        originalOtherRows = await otherRows();
        const module = await Test.createTestingModule({
          imports: [
            {
              module: CancellationPersistenceModule,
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
          .useValue({ now: () => new Date('2030-01-01T12:00:00Z') })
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
        record('SETUP_FAILED', safeCancellationError(error));
        throw new Error('CANCELLATION_SETUP_FAILED_SEE_RECEIPT');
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
      scenario = 'FINALIZE';
      phase = 'FINAL_AUDIT';
      if (observation && originalOtherRows) {
        try {
          expect(await otherRows()).toEqual(originalOtherRows);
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
          finalRecord('FINAL_AUDIT_FAILED', safeCancellationError(error));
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
        ['SOURCE', () => closeCancellationDatabase(source)],
        ['OBSERVER_SOURCE', () => closeCancellationDatabase(observer)],
      ] as const) {
        try {
          await close();
          finalRecord('CONNECTION_CLOSED', { resource: name });
        } catch (error) {
          closeFailed = true;
          finalRecord('CLOSE_FAILED', {
            resource: name,
            ...safeCancellationError(error),
          });
        }
      }
      finalRecord(stopped || closeFailed ? 'RUN_FAILED' : 'RUN_VERIFIED');
      if (closeFailed || throwAfterClose)
        throw new Error('CONNECTION_CLOSE_FAILED');
    });
    const token = (foreign = false) =>
      jwt.sign({ sub: fixtures.users[foreign ? 2 : 1], rol: 'PROFESIONAL' });
    const cancel = (index: number, foreign = false) =>
      request(app!.getHttpServer())
        .patch(`/appointments/${fixtures.appointments[index]}/cancel`)
        .auth(token(foreign), { type: 'bearer' })
        .send({});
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
    for (const [index, status] of [
      [0, 'RESERVED'],
      [1, 'CONFIRMED'],
    ] as const) {
      it(
        `cancels ${status}, preserves identity, releases slot and is idempotent`,
        guarded(status, async () => {
          const before = await row(index);
          expect(before.status).toBe(status);
          if (index === 1) expect(before.therapeutic_process_id).toBeNull();
          const probe = cancellationProbe(
            source,
            undefined,
            false,
            (event, detail) => record(event, detail),
          );
          try {
            expect((await cancel(index)).status).toBe(200);
            const after = await row(index);
            expectedAppointments.set(fixtures.appointments[index], after);
            expect(after.status).toBe('CANCELLED');
            expect(unchangedIdentity(before, after)).toBe(true);
            expect(after.updated_at).not.toEqual(before.updated_at);
            expect((await cancel(index)).status).toBe(200);
            expect(await row(index)).toEqual(after);
            expect(probe.state.updates).toBe(1);
            expect(probe.state.commits).toBe(2);
            expect(probe.state.shares).toBe(2);
          } finally {
            probe.restore();
          }
          const time = index === 0 ? '09:00' : '09:30';
          const response = await slots();
          expect(response.status).toBe(200);
          expect(
            (response.body as { slots: { startTime: string }[] }).slots.some(
              (s) => s.startTime === time,
            ),
          ).toBe(true);
          const booked = await post(time);
          expect(booked.status).toBe(201);
          await remember((booked.body as { id: number }).id);
          record('REBOOK_COMMITTED', {
            appointmentId: (booked.body as { id: number }).id,
          });
        }),
      );
    }
    it(
      'rolls back an acknowledged UPDATE and keeps the original slot occupied',
      guarded('POST_UPDATE_ROLLBACK', async () => {
        const before = await row(2);
        const probe = cancellationProbe(
          source,
          undefined,
          true,
          (event, detail) => record(event, detail),
        );
        try {
          expect((await cancel(2)).status).toBe(503);
          expect(probe.state.updates).toBe(1);
          expect(probe.state.rollbacks).toBe(1);
          expect(probe.state.commits).toBe(0);
          expect(probe.state.rollbackUnknown).toBe(false);
          expect(await row(2)).toEqual(before);
          expect((await post('10:00')).status).toBe(409);
        } finally {
          probe.restore();
        }
      }),
    );
    it(
      'serializes two HTTP cancellations with real blocking and exactly one UPDATE',
      guarded('DOUBLE_CANCEL', async () => {
        const before = await row(3);
        const probe = cancellationProbe(
          source,
          'lock',
          false,
          (event, detail) => record(event, detail),
        );
        const pending: Promise<request.Response>[] = [];
        try {
          pending.push(cancel(3).then((r) => r));
          await probe.wait(probe.locked);
          const first = await probe.wait(probe.first);
          pending.push(cancel(3).then((r) => r));
          const second = await probe.wait(probe.second);
          expect(new Set([first, second, observerPid]).size).toBe(3);
          await probe.wait(
            observeBlocking(observation, second, first, [
              first,
              second,
              observerPid,
            ]),
          );
          record('BLOCK_OBSERVED');
          probe.proceed();
          const results = await bounded(Promise.all(pending));
          expect(results.map((r) => r.status)).toEqual([200, 200]);
          expect(probe.state.updates).toBe(1);
          expect(probe.state.commits).toBe(2);
          expect(probe.state.shares).toBe(2);
          const after = await row(3);
          expectedAppointments.set(fixtures.appointments[3], after);
          expect(after.status).toBe('CANCELLED');
          expect(unchangedIdentity(before, after)).toBe(true);
        } finally {
          probe.abort();
          await Promise.allSettled(pending);
          probe.restore();
        }
      }),
    );
    it(
      'rejects booking before cancellation COMMIT and permits it afterwards',
      guarded('CANCEL_VS_BOOK', async () => {
        const before = await row(4);
        const probe = cancellationProbe(
          source,
          'update',
          false,
          (event, detail) => record(event, detail),
        );
        let pending: Promise<request.Response> | undefined;
        try {
          pending = cancel(4).then((r) => r);
          await probe.wait(probe.updated);
          expect(await row(4)).toEqual(before);
          expect((await post('11:00')).status).toBe(409);
          expect(new Set([...probe.state.sharePids, observerPid]).size).toBe(3);
          record('INDEPENDENT_TRANSACTION_PIDS_VERIFIED', {
            pids: probe.state.sharePids,
            observerPid,
          });
          probe.proceed();
          expect((await bounded(pending)).status).toBe(200);
          expect(probe.state.commits).toBe(1);
          expect(unchangedIdentity(before, await row(4))).toBe(true);
          expect((await row(4)).status).toBe('CANCELLED');
          await remember(fixtures.appointments[4]);
        } finally {
          probe.abort();
          if (pending) await Promise.allSettled([pending]);
          probe.restore();
        }
        const response = await post('11:00');
        expect(response.status).toBe(201);
        await remember((response.body as { id: number }).id);
        record('REBOOK_COMMITTED', {
          appointmentId: (response.body as { id: number }).id,
        });
      }),
    );
    it(
      'returns the same generic 404 for foreign and missing appointments',
      guarded('OWNERSHIP', async () => {
        const before = await row(5);
        const foreign = await cancel(5, true);
        const missing = await request(app!.getHttpServer())
          .patch('/appointments/2147483647/cancel')
          .auth(token(), { type: 'bearer' })
          .send({});
        expect(foreign.status).toBe(404);
        expect(missing.status).toBe(404);
        expect(foreign.body).toEqual(missing.body);
        expect(await row(5)).toEqual(before);
      }),
    );
  },
);
