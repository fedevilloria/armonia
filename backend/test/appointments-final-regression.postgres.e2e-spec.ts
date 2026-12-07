import type { Server } from 'node:http';
import { appendFileSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import {
  Global,
  Module,
  ValidationPipe,
  type INestApplication,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { DataSource, type QueryRunner } from 'typeorm';
import request from 'supertest';
import { AuthModule } from '../src/auth/auth.module';
import { AppointmentsModule } from '../src/modules/appointments/appointments.module';
import { Clock } from '../src/modules/appointments/application/ports/clock';
import {
  verifyAttendanceCode,
  digest,
} from './appointments-final-regression-authorization';
import {
  attendanceTarget,
  attendanceRequested,
  attendanceOptions,
  attendancePreflight,
  closeAttendanceDatabase,
  safeAttendanceError,
} from './appointments-final-regression-postgres.support';
import {
  CASES,
  InsertClock,
  finalProbe,
  verifyCase,
} from './appointments-final-regression-probe';
import { seed, type Fixtures } from './appointments-final-regression-fixtures';
import {
  snapshot,
  appointments,
  verifyPreservation,
  verifySuccessfulRow,
  verifySessions,
  type Snapshot,
} from './appointments-final-regression-audit';
@Global()
@Module({})
class FinalPersistenceModule {}
const suite = attendanceRequested() ? describe : describe.skip;
jest.setTimeout(30000);
jest.retryTimes(0);
suite(
  'Final creation PostgreSQL regression: independent single attempt',
  () => {
    const id = process.env.ARMONIA_BOOKING_FINAL_REGRESSION_RUN_ID ?? '';
    const directory = join(tmpdir(), 'ArmoniaFinalRegressionEvidence', id);
    let source: DataSource | undefined,
      observer: DataSource | undefined,
      q: QueryRunner | undefined,
      app: INestApplication<Server> | undefined;
    let probe: ReturnType<typeof finalProbe> | undefined,
      fixtures: Fixtures,
      baseline: Snapshot;
    let jwt: JwtService,
      codeSha256: string,
      stopped = false,
      scenario = 'SETUP',
      phase = 'VALIDATION';
    let journal: string | undefined,
      lastId = 0,
      finalVerified = false;
    const completed: string[] = [],
      pids: number[] = [],
      clock = new InsertClock();
    let seedCommits = 0;
    const record = (event: string, detail: Record<string, unknown> = {}) => {
      if (phase === 'SEED' && event === 'COMMIT_CONFIRMED') seedCommits++;
      if (journal)
        appendFileSync(
          journal,
          JSON.stringify({ id, scenario, phase, event, ...detail }) + '\n',
          { mode: 0o600 },
        );
    };
    beforeAll(async () => {
      try {
        codeSha256 = verifyAttendanceCode();
        if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('RUN_ID_REQUIRED');
        const lock = JSON.parse(
          readFileSync(
            join(
              tmpdir(),
              'ArmoniaFinalRegressionEvidence',
              'final-regression.lock.json',
            ),
            'utf8',
          ),
        ) as {
          id: string;
          database: string;
          username: string;
          codeSha256: string;
        };
        const target = attendanceTarget();
        if (
          lock.id !== id ||
          lock.database !== target.database ||
          lock.username !== target.username ||
          lock.codeSha256 !== codeSha256
        )
          throw new Error('LOCK_OR_AUTHORIZATION_INVALID');
        journal = join(directory, 'execution.jsonl');
        writeFileSync(journal, '', { flag: 'wx', mode: 0o600 });
        record('RUN_STARTED', { codeSha256 });
        let password = process.env.ARMONIA_BOOKING_FINAL_REGRESSION_PASSWORD;
        delete process.env.ARMONIA_BOOKING_FINAL_REGRESSION_PASSWORD;
        try {
          if (!password) throw new Error('PASSWORD_REQUIRED');
          const options = attendanceOptions(target, password);
          source = new DataSource({
            ...options,
            extra: {
              ...(options.extra as Record<string, unknown>),
              max: 1,
              application_name: 'armonia_final_regression_application',
            },
          });
          await source.initialize();
          phase = 'PREFLIGHT';
          await attendancePreflight(source, target);
          record('PREFLIGHT_VERIFIED');
          probe = finalProbe(source, clock, record);
          phase = 'SEED';
          record('FIXTURES_STARTED');
          fixtures = await seed(source);
          if (seedCommits !== 1 || probe.live.size !== 0)
            throw new Error('FIXTURE_COMMIT_OR_RELEASE_NOT_CONFIRMED');
          record('FIXTURES_COMMITTED', { ids: fixtures });
          observer = new DataSource({
            ...options,
            extra: {
              max: 1,
              application_name: 'armonia_final_regression_observer',
              connectionTimeoutMillis: 5000,
              options:
                '-c search_path=public -c TimeZone=UTC -c default_transaction_read_only=on -c statement_timeout=15000',
            },
          });
          await observer.initialize();
          q = observer.createQueryRunner();
          await q.connect();
          const [observerPid] = (await q.query(
            'SELECT pg_backend_pid() AS pid',
          )) as { pid: number }[];
          const [sourcePid] = await source.query<{ pid: number }[]>(
            'SELECT pg_backend_pid() AS pid',
          );
          pids.push(sourcePid.pid, observerPid.pid);
          record('INDEPENDENT_CONNECTIONS_VERIFIED', { pids });
          await verifySessions(q, pids);
          baseline = await snapshot(q);
          for (const table of [
            'usuarios',
            'especialidades',
            'profesionales',
            'patients',
            'procesos_terapeuticos',
            'availabilities',
          ])
            if (baseline.tables[table].count !== 1)
              throw new Error('FIXTURE_COUNT_INVALID');
          if (
            baseline.tables.appointments.count !== 0 ||
            baseline.tables.historias_clinicas.count !== 0 ||
            baseline.tables.evoluciones_clinicas.count !== 0
          )
            throw new Error('UNEXPECTED_BUSINESS_ROWS');
          writeFileSync(
            join(directory, 'baseline.json'),
            JSON.stringify({
              id,
              codeSha256,
              fixtureIds: fixtures,
              ...baseline,
            }),
            { flag: 'wx', mode: 0o600 },
          );
          const module = await Test.createTestingModule({
            imports: [
              {
                module: FinalPersistenceModule,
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
            .useValue(clock)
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
        } finally {
          password = undefined;
        }
      } catch (error) {
        stopped = true;
        record('SETUP_FAILED', safeAttendanceError(error));
        throw new Error('FINAL_REGRESSION_SETUP_FAILED_SEE_RECEIPT');
      }
    });
    it.each(CASES)('%s', async (name) => {
      scenario = name;
      phase = 'NOT_STARTED';
      if (stopped) {
        record('CASE_NOT_EXECUTED');
        throw new Error('FINAL_REGRESSION_STOPPED_NO_RETRY');
      }
      record('CASE_STARTED');
      try {
        if (!app || !probe || !q) throw new Error('RESOURCES_NOT_READY');
        await verifySessions(q, pids);
        probe.begin(name);
        phase = 'HTTP';
        const response = await request(app.getHttpServer())
          .post('/appointments')
          .set(
            'Authorization',
            'Bearer ' + jwt.sign({ sub: fixtures.user, rol: 'PROFESIONAL' }),
          )
          .send({
            patientId: fixtures.patient,
            date: '2030-01-07',
            startTime: '09:30',
          });
        record('HTTP_RESULT', {
          expected: name === 'FUTURE_START_AFTER_INSERT' ? 201 : 400,
          observed: response.status,
        });
        phase = 'PERSISTENCE_AUDIT';
        const rows = await appointments(q);
        verifyCase(name, probe.state, response.status, rows);
        if (name === 'FUTURE_START_AFTER_INSERT') {
          verifySuccessfulRow(rows[0], fixtures);
          expect(response.body).toEqual({
            id: probe.state.id,
            patientId: fixtures.patient,
            date: '2030-01-07',
            startTime: '09:30',
            endTime: '10:00',
            status: 'RESERVED',
          });
        } else
          expect(response.body).toEqual({
            statusCode: 400,
            message: 'La fecha y hora de inicio deben ser futuras',
          });
        const insertedId = probe.state.id!;
        if (lastId && insertedId !== lastId + 1)
          throw new Error('UNEXPECTED_SEQUENCE_ADVANCE');
        lastId = insertedId;
        const current = await snapshot(q);
        verifyPreservation(baseline, current, insertedId);
        await verifySessions(q, pids);
        record('CASE_TRANSACTION_VERIFIED', {
          inserts: probe.state.inserts,
          commits: probe.state.commits,
          rollbacks: probe.state.rollbacks,
          appointmentId: insertedId,
          insertedRowSha256: digest(JSON.stringify(probe.state.inserted)),
          persistedRowsSha256: digest(JSON.stringify(rows)),
          sequences: current.sequences,
        });
        probe.end();
        completed.push(name);
        record('CASE_VERIFIED');
      } catch (error) {
        stopped = true;
        record('CASE_FAILED', safeAttendanceError(error));
        if (probe)
          record('TRANSACTION_STATE', {
            inserts: probe.state.inserts,
            commits: probe.state.commits,
            rollbacks: probe.state.rollbacks,
            commitUnknown: probe.state.commitUnknown,
            rollbackUnknown: probe.state.rollbackUnknown,
          });
        throw new Error('FINAL_REGRESSION_CASE_FAILED_SEE_RECEIPT');
      }
    });
    afterAll(async () => {
      scenario = 'FINAL';
      phase = 'FINAL_AUDIT';
      let closeFailed = false;
      try {
        if (!stopped && completed.length === 3 && q && probe) {
          const rows = await appointments(q);
          if (rows.length !== 1) throw new Error('FINAL_ROW_COUNT_INVALID');
          verifySuccessfulRow(rows[0], fixtures);
          verifyCase('FUTURE_START_AFTER_INSERT', probe.state, 201, rows);
          verifyPreservation(baseline, await snapshot(q), lastId);
          await verifySessions(q, pids);
          finalVerified = true;
          record('FINAL_DATA_VERIFIED');
        }
      } catch (error) {
        stopped = true;
        record('FINAL_AUDIT_FAILED', safeAttendanceError(error));
      }
      const close = async (resource: string, work: () => Promise<void>) => {
        try {
          await work();
          record('CONNECTION_CLOSED', { resource });
        } catch (error) {
          closeFailed = true;
          record('CLOSE_FAILED', { resource, ...safeAttendanceError(error) });
        }
      };
      if (q) await close('OBSERVER_QUERY_RUNNER', () => q!.release());
      if (app) await close('APPLICATION', () => app!.close());
      if (probe) {
        for (const runner of [...probe.live])
          await close('APPLICATION_QUERY_RUNNER', async () => {
            if (runner.isTransactionActive) await runner.rollbackTransaction();
            await runner.release();
          });
        try {
          probe.restore();
        } catch {
          closeFailed = true;
          record('CLOSE_FAILED', { resource: 'PROBE' });
        }
      }
      await close('SOURCE', () => closeAttendanceDatabase(source));
      await close('OBSERVER_SOURCE', () => closeAttendanceDatabase(observer));
      const verified =
        !stopped &&
        !closeFailed &&
        finalVerified &&
        completed.join(',') === CASES.join(',');
      if (!closeFailed) record('CONNECTIONS_CLOSED');
      if (journal)
        writeFileSync(
          join(directory, 'report.json'),
          JSON.stringify({
            id,
            codeSha256,
            database: attendanceTarget().database,
            verified,
            closed: !closeFailed,
            completed,
            finalVerified,
          }),
          { flag: 'wx', mode: 0o600 },
        );
      record(verified ? 'RUN_VERIFIED' : 'RUN_FAILED');
      if (!verified) throw new Error('FINAL_REGRESSION_FAILED_NO_RETRY');
    });
  },
);
