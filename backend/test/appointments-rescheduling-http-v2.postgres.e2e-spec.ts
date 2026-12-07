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
import { DataSource, QueryRunner } from 'typeorm';
import request from 'supertest';
import { AuthModule } from '../src/auth/auth.module';
import { AppointmentsModule } from '../src/modules/appointments/appointments.module';
import { Clock } from '../src/modules/appointments/application/ports/clock';
import {
  requested,
  options,
  evidence,
  preflight,
  session,
  close,
  need,
  safeFailure,
  verifyCode,
} from './appointments-rescheduling-http-v2-postgres.support';
import { trace, Fault } from './appointments-rescheduling-http-v2-probe';
import {
  seedReschedulingFixtures,
  Fixtures,
  placement,
} from './appointments-rescheduling-fixtures';
import {
  snapshot,
  Snapshot,
  unchangedExceptCancellation,
} from './appointments-rescheduling-http-v2-audit';
import {
  bounded,
  observeBlocking,
} from './appointments-professional-race.support';

@Global()
@Module({})
class ReschedulingPersistenceModule {}
type Probe = ReturnType<typeof trace>;
type Row = Record<string, unknown>;
interface ReschedulingResponse {
  originalAppointmentId: number;
  appointment: {
    id: number;
    patientId: number;
    date: string;
    startTime: string;
    endTime: string;
    status: string;
  };
}
const real = requested('Http') ? describe : describe.skip;
jest.setTimeout(45000);
jest.retryTimes(0);
real(
  'Real rescheduling HTTP: dedicated empty schema20 only, retained fixtures',
  () => {
    let source: DataSource | undefined,
      observer: DataSource | undefined,
      observation: QueryRunner | undefined,
      app: INestApplication<Server> | undefined,
      jwt: JwtService,
      fixtures: Fixtures,
      baseline: Snapshot,
      observerPid: number,
      receipt: ReturnType<typeof evidence> | undefined;
    let stopped = false;
    const expected = new Map<number, Row>();
    const record = (event: string, detail?: Record<string, unknown>) =>
      receipt?.record(event, detail);
    const observe = async <T>(work: (r: QueryRunner) => Promise<T>) => {
      need(observation, 'OBSERVER_REQUIRED');
      await observation.startTransaction('REPEATABLE READ');
      try {
        await observation.query('SET TRANSACTION READ ONLY');
        return await work(observation);
      } finally {
        if (observation.isTransactionActive)
          await observation.rollbackTransaction();
      }
    };
    const row = async (id: number) => {
      need(observation, 'OBSERVER_REQUIRED');
      const [row] = (await observation.query(
        'SELECT to_jsonb(t) AS value FROM public.appointments t WHERE id=$1',
        [id],
      )) as { value: Row }[];
      need(row, 'EXPECTED_ROW_MISSING');
      return row.value;
    };
    const allRows = async () => {
      need(observation, 'OBSERVER_REQUIRED');
      const result = (await observation.query(
        'SELECT to_jsonb(t) AS value FROM public.appointments t ORDER BY id',
      )) as { value: Row }[];
      return result.map((row) => row.value);
    };
    const audit = async () => {
      const actual = await allRows();
      need(
        JSON.stringify(actual) ===
          JSON.stringify(
            [...expected.values()].sort((a, b) => Number(a.id) - Number(b.id)),
          ),
        'UNEXPECTED_APPOINTMENT_CHANGE',
      );
      const current = await observe((r) => snapshot(r));
      for (const table of Object.keys(baseline.data).filter(
        (t) => t !== 'appointments',
      ))
        need(
          current.data[table] === baseline.data[table],
          'UNRELATED_ROWS_CHANGED',
        );
      for (const name of [
        'columns',
        'constraints',
        'indexes',
        'enums',
        'extensions',
        'history',
      ] as const)
        need(
          JSON.stringify(current[name]) === JSON.stringify(baseline[name]),
          'SCHEMA_OR_HISTORY_CHANGED',
        );
      for (const [name, state] of Object.entries(baseline.sequences))
        if (name !== 'appointments_id_seq')
          need(
            JSON.stringify(current.sequences[name]) === JSON.stringify(state),
            'UNRELATED_SEQUENCE_CHANGED',
          );
      record('PERSISTED_STATE_VERIFIED');
    };
    const guarded =
      (
        name: string,
        work: (p: Probe) => Promise<void>,
        pause?: 'lock' | 'update' | 'insert',
        fault?: Fault,
      ) =>
      async () => {
        if (stopped) throw new Error('STOPPED_NO_RETRY');
        receipt?.scenario(name);
        let p: Probe | undefined;
        try {
          verifyCode();
          need(source, 'SOURCE_REQUIRED');
          record('CASE_STARTED');
          p = trace(source, 'Http', record, pause, fault);
          await work(p);
          await audit();
          record('CASE_VERIFIED');
        } catch (error) {
          stopped = true;
          receipt?.safe('CASE_FAILED', safeFailure(error));
          throw new Error('RESCHEDULING_CASE_FAILED_SEE_RECEIPT');
        } finally {
          p?.abort();
          if (p) receipt?.safe('TRANSACTION_STATE', { ...p.state });
          p?.restore();
        }
      };
    beforeAll(async () => {
      let password = process.env.ARMONIA_RESCHEDULING_HTTP_V2_PASSWORD;
      delete process.env.ARMONIA_RESCHEDULING_HTTP_V2_PASSWORD;
      try {
        verifyCode();
        receipt = evidence('Http');
        need(password, 'PASSWORD_REQUIRED');
        source = new DataSource(options('Http', password));
        await source.initialize();
        await preflight(source, 'Http', 20);
        record('PREFLIGHT_VERIFIED');
        const p = trace(source, 'Http', record);
        try {
          fixtures = await seedReschedulingFixtures(source);
          record('FIXTURES_COMMITTED', { ids: fixtures });
        } finally {
          receipt.safe('SEED_TRANSACTION_STATE', { ...p.state });
          p.restore();
        }
        observer = new DataSource(options('Http', password, 20, true));
        password = undefined;
        await observer.initialize();
        observation = observer.createQueryRunner();
        await observation.connect();
        observerPid = await session(observation, 'Http', true);
        for (const value of await allRows())
          expected.set(value.id as number, value);
        baseline = await observe((r) => snapshot(r));
        receipt.artifact('baseline20', baseline);
        const testing = await Test.createTestingModule({
          imports: [
            {
              module: ReschedulingPersistenceModule,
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
          .useValue({ now: () => new Date('2030-01-01T12:00Z') })
          .compile();
        app = testing.createNestApplication({ logger: false });
        app.useGlobalPipes(
          new ValidationPipe({
            whitelist: true,
            forbidNonWhitelisted: true,
            transform: true,
          }),
        );
        await app.init();
        jwt = testing.get(JwtService);
      } catch (error) {
        stopped = true;
        receipt?.safe('SETUP_FAILED', safeFailure(error));
        throw new Error('RESCHEDULING_SETUP_FAILED_SEE_RECEIPT');
      } finally {
        password = undefined;
      }
    });
    afterAll(async () => {
      let failed = false;
      const closeAction = async (
        name: string,
        action: () => Promise<unknown>,
      ) => {
        try {
          await action();
          receipt?.safe('RESOURCE_CLOSED', { resource: name });
        } catch (error) {
          failed = true;
          receipt?.safe('CLOSE_FAILED', {
            resource: name,
            ...safeFailure(error),
          });
        }
      };
      if (baseline && !stopped)
        try {
          await audit();
        } catch (error) {
          failed = true;
          receipt?.safe('FINAL_AUDIT_FAILED', safeFailure(error));
        }
      await closeAction('OBSERVER_RUNNER', async () => {
        await observation?.release();
      });
      await closeAction('NEST_TEST_APP', async () => {
        await app?.close();
      });
      await closeAction('HTTP_SOURCE', () => close(source));
      await closeAction('OBSERVER_SOURCE', () => close(observer));
      receipt?.safe('CONNECTIONS_CLOSED');
      receipt?.safe(
        stopped || failed || receipt?.isBroken()
          ? 'RUN_FAILED'
          : 'RUN_VERIFIED',
      );
      if (failed || receipt?.isBroken())
        throw new Error('CLOSE_OR_EVIDENCE_FAILED');
    });
    const token = (foreign = false, role = 'PROFESIONAL') =>
      jwt.sign({ sub: fixtures.users[foreign ? 2 : 1], rol: role });
    const reschedule = (id: number, dest: object, credential = token()) =>
      request(app!.getHttpServer())
        .patch(`/appointments/${id}/reschedule`)
        .auth(credential, { type: 'bearer' })
        .send(dest);
    const cancel = (id: number) =>
      request(app!.getHttpServer())
        .patch(`/appointments/${id}/cancel`)
        .auth(token(), { type: 'bearer' })
        .send({});
    const book = (date: string, startTime: string) =>
      request(app!.getHttpServer())
        .post('/appointments')
        .auth(token(), { type: 'bearer' })
        .send({ patientId: fixtures.patients[0], date, startTime });
    const free = (date: string) =>
      request(app!.getHttpServer())
        .get('/appointments/free-slots')
        .auth(token(), { type: 'bearer' })
        .query({ date });
    const dest = (startTime: string) => ({ date: '2030-01-14', startTime });
    const safeHttp = (response: request.Response, status: number) => {
      record('HTTP_RESULT', {
        expectedStatus: status,
        observedStatus: response.status,
      });
      need(response.status === status, 'HTTP_STATUS_MISMATCH');
      if (status >= 400) {
        const error = response.body as {
          statusCode?: number;
          message?: unknown;
        };
        need(
          error &&
            typeof error === 'object' &&
            error.statusCode === status &&
            Object.keys(error).every((key) =>
              ['statusCode', 'message', 'error'].includes(key),
            ),
          'HTTP_ERROR_SHAPE_NOT_SANITIZED',
        );
        if (status === 404)
          need(
            error.message === 'Turno no encontrado o no disponible',
            'GENERIC_NOT_FOUND_CHANGED',
          );
        if (status === 503)
          need(
            error.message ===
              'No se pudo reprogramar el turno. Intente nuevamente',
            'PERSISTENCE_ERROR_NOT_SANITIZED',
          );
        const body = JSON.stringify(response.body);
        need(
          !/SELECT |INSERT |UPDATE |constraint|driverError|parameters|stack|password/i.test(
            body,
          ),
          'HTTP_ERROR_NOT_SANITIZED',
        );
      }
    };
    const minutes = (value: unknown) => {
      const parts = String(value).split(':');
      return Number(parts[0]) * 60 + Number(parts[1]);
    };
    const success = async (
      id: number,
      response: request.Response,
      before: Row,
      destination: { date: string; startTime: string },
    ) => {
      safeHttp(response, 200);
      const body = response.body as ReschedulingResponse;
      need(
        body.originalAppointmentId === id &&
          Number.isSafeInteger(body.appointment.id),
        'RESPONSE_ID_MISMATCH',
      );
      const old = await row(id),
        child = await row(body.appointment.id);
      need(
        body.appointment.patientId === child.patient_id &&
          body.appointment.status === child.status &&
          body.appointment.date === child.date &&
          body.appointment.startTime === String(child.start_time).slice(0, 5) &&
          body.appointment.endTime === String(child.end_time).slice(0, 5) &&
          child.date === destination.date &&
          String(child.start_time).slice(0, 5) === destination.startTime,
        'HTTP_RESPONSE_OR_DESTINATION_MISMATCH',
      );
      need(
        unchangedExceptCancellation(before, old) &&
          old.status === 'RESCHEDULED' &&
          JSON.stringify(old.updated_at) !== JSON.stringify(before.updated_at),
        'ORIGINAL_NOT_PRESERVED',
      );
      need(
        child.rescheduled_from_id === id &&
          child.status === 'RESERVED' &&
          child.professional_id === before.professional_id &&
          child.patient_id === before.patient_id &&
          child.therapeutic_process_id === before.therapeutic_process_id &&
          child.created_by_user_id === fixtures.users[1] &&
          minutes(child.end_time) - minutes(child.start_time) ===
            minutes(before.end_time) - minutes(before.start_time),
        'SUCCESSOR_IDENTITY_OR_DURATION_MISMATCH',
      );
      expected.set(id, old);
      expected.set(body.appointment.id, child);
      record('COMMITTED_SUCCESSOR_VERIFIED', {
        originalId: id,
        successorId: body.appointment.id,
      });
      return body.appointment.id;
    };
    const rememberBooking = async (
      response: request.Response,
      date: string,
      startTime: string,
    ) => {
      safeHttp(response, 201);
      const id = (response.body as { id: number }).id;
      need(
        Number.isSafeInteger(id) && !expected.has(id),
        'NEW_BOOKING_ID_NOT_NEW',
      );
      const value = await row(id);
      need(
        value.date === date &&
          String(value.start_time).slice(0, 5) === startTime &&
          value.status === 'RESERVED',
        'BOOKING_DESTINATION_MISMATCH',
      );
      need(
        value.rescheduled_from_id === null &&
          value.professional_id === fixtures.professionals[0] &&
          value.patient_id === fixtures.patients[0] &&
          value.therapeutic_process_id === fixtures.processes[0] &&
          value.created_by_user_id === fixtures.users[1],
        'ORDINARY_BOOKING_IDENTITY_CHANGED',
      );
      expected.set(id, value);
      record('ORDINARY_BOOKING_COMMITTED', { appointmentId: id });
      return id;
    };
    const progress = async <T>(
      p: Probe,
      signal: Promise<T>,
      pending: Promise<request.Response>,
    ) =>
      p.wait(
        Promise.race([
          signal,
          pending.then((response) => {
            throw new Error('HTTP_EARLY_COMPLETION_' + response.status);
          }),
        ]),
      );
    for (const name of ['reserved', 'confirmed'] as const)
      it(
        'reprograms ' + name + ' and frees old slot only after COMMIT',
        guarded(name.toUpperCase(), async (p) => {
          const id = fixtures.originals[name],
            before = await row(id),
            time = name === 'reserved' ? '09:00' : '09:30';
          need(
            before.status === (name === 'reserved' ? 'RESERVED' : 'CONFIRMED'),
            'FIXTURE_STATE_MISMATCH',
          );
          await success(
            id,
            await reschedule(id, dest(time)),
            before,
            dest(time),
          );
          need(
            p.state.commits === 1 && !p.state.commitUnknown,
            'COMMIT_NOT_CONFIRMED',
          );
          const slot = placement(name);
          const response = await free(slot.date);
          safeHttp(response, 200);
          need(
            (response.body as { slots: { startTime: string }[] }).slots.some(
              (s) => s.startTime === slot.startTime,
            ),
            'OLD_SLOT_NOT_FREED',
          );
          await rememberBooking(
            await book(slot.date, slot.startTime),
            slot.date,
            slot.startTime,
          );
        }),
      );
    it(
      'rejects occupied, off-grid, invalid, same interval and different duration destinations',
      guarded('INVALID_DESTINATIONS', async () => {
        const id = fixtures.originals.occupied;
        for (const [value, status] of [
          [dest('10:00'), 409],
          [dest('09:15'), 409],
          [{ date: '2030-01-08', startTime: '09:00' }, 409],
          [{ date: '2030-01-09', startTime: '09:00' }, 409],
          [{ date: '2030-02-30', startTime: '09:00' }, 400],
          [{ date: '2030-01-07', startTime: '10:00' }, 409],
        ] as [object, number][])
          safeHttp(await reschedule(id, value), status);
      }),
    );
    for (const fault of [
      'before-update',
      'after-update',
      'before-insert',
      'after-insert',
    ] as const)
      it(
        'rolls back both records on controlled ' + fault,
        guarded(
          'ROLLBACK_' + fault.replaceAll('-', '_').toUpperCase(),
          async (p) => {
            const before = await allRows(),
              id =
                fixtures.originals[
                  fault.includes('update')
                    ? 'rollback_update'
                    : 'rollback_insert'
                ];
            safeHttp(await reschedule(id, dest('10:30')), 503);
            need(
              p.state.rollbacks === 1 &&
                !p.state.rollbackUnknown &&
                p.state.commits === 0,
              'ROLLBACK_NOT_CONFIRMED',
            );
            need(
              p.state.updates === (fault === 'before-update' ? 0 : 1),
              'UPDATE_FAULT_NOT_REACHED',
            );
            need(
              p.state.inserts === (fault === 'after-insert' ? 1 : 0),
              'INSERT_FAULT_NOT_REACHED',
            );
            need(
              JSON.stringify(await allRows()) === JSON.stringify(before),
              'ROLLBACK_LEFT_ROWS_CHANGED',
            );
            const slots = await free('2030-01-14');
            safeHttp(slots, 200);
            need(
              (slots.body as { slots: { startTime: string }[] }).slots.some(
                (s) => s.startTime === '10:30',
              ),
              'ROLLED_BACK_SLOT_OCCUPIED',
            );
          },
          undefined,
          fault,
        ),
      );
    it(
      'serializes two reschedulings and rejects the repeated request with 409',
      guarded(
        'DOUBLE_RESCHEDULE',
        async (p) => {
          const id = fixtures.originals.double,
            before = await row(id),
            pending: Promise<request.Response>[] = [];
          try {
            pending.push(reschedule(id, dest('11:30')).then((r) => r));
            await progress(p, p.locked, pending[0]);
            const first = await p.first;
            pending.push(reschedule(id, dest('11:30')).then((r) => r));
            const second = await progress(p, p.second, pending[1]);
            need(
              new Set([first, second, observerPid]).size === 3,
              'INDEPENDENT_PIDS_REQUIRED',
            );
            need(observation, 'OBSERVER_REQUIRED');
            await p.wait(
              observeBlocking(observation, second, first, [
                first,
                second,
                observerPid,
              ]),
            );
            record('BLOCK_OBSERVED');
            p.proceed();
            const results = await bounded(Promise.all(pending));
            await success(id, results[0], before, dest('11:30'));
            safeHttp(results[1], 409);
            need(
              p.state.updates === 1 &&
                p.state.inserts === 1 &&
                p.state.commits === 1 &&
                p.state.rollbacks === 1,
              'DOUBLE_REPROGRAMMING_RESULT_MISMATCH',
            );
          } finally {
            p.abort();
            await Promise.allSettled(pending);
          }
        },
        'lock',
      ),
    );
    for (const reschedulingFirst of [true, false])
      it(
        'serializes cancellation and rescheduling: ' +
          (reschedulingFirst ? 'rescheduling first' : 'cancellation first'),
        guarded(
          reschedulingFirst
            ? 'RESCHEDULE_THEN_CANCEL'
            : 'CANCEL_THEN_RESCHEDULE',
          async (p) => {
            const id =
                fixtures.originals[
                  reschedulingFirst
                    ? 'cancel_reschedule_first'
                    : 'cancel_cancel_first'
                ],
              before = await row(id),
              pending: Promise<request.Response>[] = [];
            try {
              pending.push(
                (reschedulingFirst
                  ? reschedule(id, dest('12:00'))
                  : cancel(id)
                ).then((r) => r),
              );
              await progress(p, p.locked, pending[0]);
              const first = await p.first;
              pending.push(
                (reschedulingFirst
                  ? cancel(id)
                  : reschedule(id, dest('13:00'))
                ).then((r) => r),
              );
              const second = await progress(p, p.second, pending[1]);
              need(
                new Set([first, second, observerPid]).size === 3,
                'INDEPENDENT_PIDS_REQUIRED',
              );
              need(observation, 'OBSERVER_REQUIRED');
              await p.wait(
                observeBlocking(observation, second, first, [
                  first,
                  second,
                  observerPid,
                ]),
              );
              record('BLOCK_OBSERVED');
              p.proceed();
              const result = await bounded(Promise.all(pending));
              safeHttp(result[1], 409);
              if (reschedulingFirst)
                await success(id, result[0], before, dest('12:00'));
              else {
                safeHttp(result[0], 200);
                const after = await row(id);
                need(
                  unchangedExceptCancellation(before, after) &&
                    after.status === 'CANCELLED',
                  'CANCELLATION_PRESERVATION_FAILED',
                );
                expected.set(id, after);
              }
              need(
                p.state.updates === 1 &&
                  p.state.commits === 1 &&
                  p.state.rollbacks === 1,
                'CONCURRENT_CANCEL_RESULT_MISMATCH',
              );
            } finally {
              p.abort();
              await Promise.allSettled(pending);
            }
          },
          'lock',
        ),
      );
    it(
      'keeps the old slot occupied until COMMIT, then accepts ordinary booking',
      guarded(
        'BOOKING_OLD_SLOT',
        async (p) => {
          const id = fixtures.originals.booking_race,
            before = await row(id),
            slot = placement('booking_race');
          let pending: Promise<request.Response> | undefined;
          try {
            pending = reschedule(id, dest('12:30')).then((r) => r);
            await progress(p, p.updated, pending);
            safeHttp(await book(slot.date, slot.startTime), 409);
            need(
              new Set([...p.state.transactionPids, observerPid]).size === 3,
              'INDEPENDENT_PIDS_REQUIRED',
            );
            p.proceed();
            await success(id, await bounded(pending), before, dest('12:30'));
            await rememberBooking(
              await book(slot.date, slot.startTime),
              slot.date,
              slot.startTime,
            );
            safeHttp(await book('2030-01-14', '12:30'), 409);
          } finally {
            p.abort();
            if (pending) await Promise.allSettled([pending]);
          }
        },
        'update',
      ),
    );
    it(
      'rolls back original if another booking wins the target after availability was checked',
      guarded(
        'BOOKING_WINS_TARGET',
        async (p) => {
          const id = fixtures.originals.booking_target_race,
            before = await row(id);
          let pending: Promise<request.Response> | undefined;
          try {
            pending = reschedule(id, dest('13:30')).then((r) => r);
            await progress(p, p.updated, pending);
            await rememberBooking(
              await book('2030-01-14', '13:30'),
              '2030-01-14',
              '13:30',
            );
            need(
              new Set([...p.state.transactionPids, observerPid]).size === 3,
              'INDEPENDENT_PIDS_REQUIRED',
            );
            p.proceed();
            safeHttp(await bounded(pending), 409);
            need(
              JSON.stringify(await row(id)) === JSON.stringify(before),
              'LOSING_RESCHEDULE_CHANGED_ORIGINAL',
            );
            need(
              p.state.commits === 1 && p.state.rollbacks === 1,
              'TARGET_RACE_RESULT_MISMATCH',
            );
          } finally {
            p.abort();
            if (pending) await Promise.allSettled([pending]);
          }
        },
        'update',
      ),
    );
    it(
      'observes exclusion blocking when rescheduling inserts the target first',
      guarded(
        'RESCHEDULING_WINS_TARGET',
        async (p) => {
          const id = fixtures.originals.booking_reschedule_wins,
            before = await row(id),
            pending: Promise<request.Response>[] = [];
          try {
            pending.push(reschedule(id, dest('14:30')).then((r) => r));
            await progress(p, p.inserted, pending[0]);
            const first = await p.first;
            pending.push(book('2030-01-14', '14:30').then((r) => r));
            const second = await progress(p, p.secondTransaction, pending[1]);
            need(
              new Set([first, second, observerPid]).size === 3,
              'INDEPENDENT_PIDS_REQUIRED',
            );
            need(observation, 'OBSERVER_REQUIRED');
            await p.wait(
              observeBlocking(observation, second, first, [
                first,
                second,
                observerPid,
              ]),
            );
            record('EXCLUSION_BLOCK_OBSERVED');
            p.proceed();
            const results = await bounded(Promise.all(pending));
            await success(id, results[0], before, dest('14:30'));
            safeHttp(results[1], 409);
            need(
              p.state.commits === 1 && p.state.rollbacks === 1,
              'EXCLUSION_RACE_RESULT_MISMATCH',
            );
          } finally {
            p.abort();
            await Promise.allSettled(pending);
          }
        },
        'insert',
      ),
    );
    it(
      'preserves A to B to C and the links when cancelling the last successor',
      guarded('CHAIN_AND_CANCEL_REGRESSION', async () => {
        const a = fixtures.originals.chain,
          beforeA = await row(a),
          b = await success(
            a,
            await reschedule(a, dest('14:00')),
            beforeA,
            dest('14:00'),
          );
        const beforeB = await row(b),
          c = await success(
            b,
            await reschedule(b, { date: '2030-01-28', startTime: '09:00' }),
            beforeB,
            { date: '2030-01-28', startTime: '09:00' },
          );
        need(
          (await row(b)).rescheduled_from_id === a &&
            (await row(c)).rescheduled_from_id === b,
          'CHAIN_LINK_CHANGED',
        );
        const beforeC = await row(c);
        safeHttp(await cancel(c), 200);
        const afterC = await row(c);
        need(
          unchangedExceptCancellation(beforeC, afterC) &&
            afterC.status === 'CANCELLED' &&
            afterC.rescheduled_from_id === b,
          'CANCELLATION_CHANGED_CHAIN',
        );
        expected.set(c, afterC);
      }),
    );
    it(
      'protects foreign, missing, NULL and closed originals and rejects untrusted identity fields',
      guarded('HTTP_SECURITY', async () => {
        const foreign = await reschedule(
            fixtures.originals.foreign,
            dest('09:00'),
          ),
          missing = await reschedule(2147483647, dest('09:00'));
        safeHttp(foreign, 404);
        safeHttp(missing, 404);
        need(
          JSON.stringify(foreign.body) === JSON.stringify(missing.body),
          'RESOURCE_DISCLOSURE',
        );
        for (const name of ['null_process', 'closed_process'] as const)
          safeHttp(
            await reschedule(fixtures.originals[name], dest('09:00')),
            409,
          );
        for (const field of [
          'patientId',
          'professionalId',
          'therapeuticProcessId',
          'duration',
          'status',
          'createdByUserId',
          'rescheduledFromId',
        ])
          safeHttp(
            await reschedule(fixtures.originals.occupied, {
              ...dest('09:00'),
              [field]: 7,
            }),
            400,
          );
        safeHttp(
          await request(app!.getHttpServer())
            .patch(
              '/appointments/' + fixtures.originals.occupied + '/reschedule',
            )
            .send(dest('09:00')),
          401,
        );
        safeHttp(
          await reschedule(
            fixtures.originals.occupied,
            dest('09:00'),
            'invalid',
          ),
          401,
        );
        safeHttp(
          await reschedule(
            fixtures.originals.occupied,
            dest('09:00'),
            token(false, 'ADMINISTRADOR'),
          ),
          403,
        );
      }),
    );
  },
);
