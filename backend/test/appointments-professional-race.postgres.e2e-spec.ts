import { DataSource, type QueryRunner } from 'typeorm';
import { CreateAppointmentService } from '../src/modules/appointments/application/services/create-appointment.service';
import { TypeOrmAppointmentTransaction } from '../src/modules/appointments/infrastructure/transactions/typeorm-appointment.transaction';
import { TypeOrmPatientAccessFactory } from '../src/modules/appointments/infrastructure/transactions/typeorm-patient-access.factory';
import {
  bookingProbe,
  bounded,
  closeRaceSource,
  observeBlocking,
  raceOptions,
  racePreflight,
  raceRequested,
  verifyRaceSession,
  type RaceBaseline,
} from './appointments-professional-race.support';
import {
  deactivateRaceProfessional,
  expectedRaceResult,
  expectedRaceSequences,
  raceRequire,
  readRaceRows,
  readRaceSequences,
  sameRaceRows,
} from './appointments-professional-race-fixtures';
import {
  earlyRaceCompletion,
  RaceDiagnostics,
  safeRaceFailure,
  type RaceOutcome,
} from './appointments-professional-race-diagnostics';
import { expectedHttpMigrations } from './appointments-http-postgres.support';

const realPostgres = raceRequested() ? describe : describe.skip;
jest.setTimeout(45000);
jest.retryTimes(0);

realPostgres('Professional race on VERIFIED EXISTING fixtures only', () => {
  let booking: DataSource | undefined,
    deactivation: DataSource | undefined,
    observer: DataSource | undefined,
    baseline: RaceBaseline;
  let stopped = false,
    firstFailure: RaceDiagnostics | undefined;
  const setup = new RaceDiagnostics('SETUP');
  beforeAll(async () => {
    try {
      const password = process.env.ARMONIA_PROFESSIONAL_RACE_PASSWORD;
      delete process.env.ARMONIA_PROFESSIONAL_RACE_PASSWORD;
      raceRequire(password, 'PASSWORD_REQUIRED');
      booking = new DataSource(raceOptions(password));
      setup.phase = 'BOOKING_SOURCE_INITIALIZE';
      await booking.initialize();
      setup.phase = 'PREFLIGHT_EXISTING_FIXTURES';
      baseline = await racePreflight(booking);
      deactivation = new DataSource(raceOptions(password));
      observer = new DataSource(raceOptions(password, true));
      setup.phase = 'DEACTIVATION_SOURCE_INITIALIZE';
      await deactivation.initialize();
      setup.phase = 'OBSERVER_SOURCE_INITIALIZE';
      await observer.initialize();
      console.info('PROFESSIONAL_RACE_EXISTING_FIXTURES_VERIFIED');
    } catch (e) {
      setup.capture(e);
      stopped = true;
      firstFailure = setup;
      throw setup.failure();
    }
  }, 30000);
  afterAll(async () => {
    const diagnostics = firstFailure ?? new RaceDiagnostics('FINALIZE');
    for (const [label, source] of [
      ['BOOKING_SOURCE', booking],
      ['DEACTIVATION_SOURCE', deactivation],
      ['OBSERVER_SOURCE', observer],
    ] as const) {
      try {
        await closeRaceSource(source);
        diagnostics.closed[label] = 'CONFIRMED';
      } catch (e) {
        diagnostics.closed[label] = 'FAILED';
        diagnostics.capture(e, 'SOURCE_CLOSE');
      }
    }
    console.info(
      'PROFESSIONAL_RACE_FINAL ' + JSON.stringify(diagnostics.summary()),
    );
    if (diagnostics.errors.length) throw diagnostics.failure();
  });

  async function verifyState(
    q: QueryRunner,
    scenario?: 'A' | 'B' | 'C',
    index?: number,
  ) {
    await q.startTransaction('REPEATABLE READ');
    await q.query('SET TRANSACTION READ ONLY');
    try {
      const history = (await q.query(
        'SELECT name,timestamp::text FROM public.migrations ORDER BY timestamp',
      )) as { name: string; timestamp: string }[];
      raceRequire(
        JSON.stringify(history) === JSON.stringify(expectedHttpMigrations()),
        'MIGRATIONS_CHANGED',
      );
      const rows = await readRaceRows(q),
        sequences = await readRaceSequences(q);
      if (scenario !== undefined && index !== undefined) {
        baseline = {
          ...baseline,
          rows: expectedRaceResult(
            baseline.rows,
            rows,
            baseline.fixtures[index],
            scenario,
          ),
          sequences: expectedRaceSequences(
            baseline.sequences,
            sequences,
            scenario !== 'A',
          ),
        };
      } else {
        raceRequire(
          sameRaceRows(rows, baseline.rows),
          'FIXTURES_CHANGED_BEFORE_WRITE',
        );
        raceRequire(
          JSON.stringify(sequences) === JSON.stringify(baseline.sequences),
          'SEQUENCES_CHANGED_BEFORE_WRITE',
        );
      }
    } finally {
      if (q.isTransactionActive) await q.rollbackTransaction();
    }
  }

  const run = (scenario: 'A' | 'B' | 'C', index: number) => async () => {
    if (stopped) throw new Error('PROFESSIONAL_RACE_STOPPED_NO_RETRY');
    const diagnostics = new RaceDiagnostics(scenario),
      abort = new AbortController();
    const baja = deactivation!.createQueryRunner(),
      watch = observer!.createQueryRunner();
    const fixture = baseline.fixtures[index];
    const probe = bookingProbe(booking!, scenario === 'B', (e) =>
      diagnostics.capture(e, 'BOOKING_QUERY_OR_BEGIN'),
    );
    let reservation: Promise<RaceOutcome> | undefined,
      update: Promise<{ ok: boolean }> | undefined,
      observing: Promise<void> | undefined;
    const controls = async (action: 'COMMIT' | 'ROLLBACK') => {
      diagnostics.controls['DEACTIVATION_' + action] = 'UNKNOWN';
      try {
        if (action === 'COMMIT') await baja.commitTransaction();
        else await baja.rollbackTransaction();
        diagnostics.controls['DEACTIVATION_' + action] = 'CONFIRMED';
      } catch (e) {
        diagnostics.capture(e, 'DEACTIVATION_' + action);
        throw e;
      }
    };
    const signal = async <T>(promise: Promise<T>) =>
      bounded(
        Promise.race([
          promise,
          probe.failed.then((): never => {
            throw Object.assign(new Error('BOOKING_QUERY_FAILED'), {
              safe: true,
            });
          }),
          reservation!.then(earlyRaceCompletion),
        ]),
      );
    const waitForBlock = async (
      waiting: number,
      blocking: number,
      allowed: number[],
    ) => {
      observing = observeBlocking(
        watch,
        waiting,
        blocking,
        allowed,
        abort.signal,
      );
      const contenders: Promise<unknown>[] = [
        observing,
        probe.failed.then((): never => {
          throw Object.assign(new Error('BOOKING_QUERY_FAILED'), {
            safe: true,
          });
        }),
        reservation!.then(earlyRaceCompletion),
      ];
      if (update)
        contenders.push(
          update.then((result) => {
            raceRequire(result.ok, 'DEACTIVATION_UPDATE_FAILED');
            raceRequire(false, 'DEACTIVATION_DID_NOT_WAIT');
          }),
        );
      await bounded(Promise.race(contenders));
    };
    try {
      diagnostics.phase = 'SESSION_IDENTITY';
      await baja.connect();
      await watch.connect();
      const bajaPid = await verifyRaceSession(baja),
        watchPid = await verifyRaceSession(watch);
      const [bookingClient] = await booking!.query<{ pid: number }[]>(
        'SELECT pg_backend_pid() AS pid',
      );
      const sessions = (await watch.query(
        'SELECT pid FROM pg_stat_activity WHERE datname=current_database()',
      )) as { pid: number }[];
      raceRequire(
        sessions.every((s) =>
          [bajaPid, watchPid, bookingClient.pid].includes(s.pid),
        ),
        'UNEXPECTED_CONNECTION',
      );
      diagnostics.phase = 'FIXTURES_BEFORE_WRITE';
      await verifyState(watch);
      const [active] = (await watch.query(
        'SELECT "fechaBaja" IS NULL AS active FROM public.profesionales WHERE "idProfesional"=$1',
        [fixture.professional],
      )) as { active: boolean }[];
      raceRequire(active?.active, 'PROFESSIONAL_NOT_ACTIVE_BEFORE_TEST');
      const service = new CreateAppointmentService(
        new TypeOrmAppointmentTransaction(
          booking!,
          new TypeOrmPatientAccessFactory(),
        ),
        { now: () => new Date('2030-01-01T12:00:00Z') },
      );
      if (scenario !== 'B') {
        diagnostics.phase = 'DEACTIVATION_BEGIN';
        await baja.startTransaction('READ COMMITTED');
        diagnostics.phase = 'DEACTIVATION_UPDATE';
        await deactivateRaceProfessional(baja, fixture.professional);
      }
      diagnostics.phase = 'BOOKING_BEGIN';
      reservation = service
        .execute(fixture.professional, fixture.user, {
          patientId: fixture.patient,
          date: '2030-01-07',
          startTime: '09:00',
        })
        .then<RaceOutcome, RaceOutcome>(
          (value) => ({ ok: true, value }),
          (error) => ({ ok: false, error }),
        );
      const bookingPid = await signal(probe.started),
        allowed = [bajaPid, watchPid, bookingPid];
      raceRequire(
        new Set(allowed).size === 3 && bookingPid === bookingClient.pid,
        'INDEPENDENT_CONNECTIONS_REQUIRED',
      );
      let outcome: RaceOutcome;
      if (scenario === 'B') {
        diagnostics.phase = 'BOOKING_LOCK';
        await signal(probe.locked);
        diagnostics.phase = 'DEACTIVATION_BEGIN';
        await baja.startTransaction('READ COMMITTED');
        diagnostics.phase = 'WAITING_DEACTIVATION_LOCK';
        update = deactivateRaceProfessional(baja, fixture.professional).then(
          () => ({ ok: true }),
          (e) => {
            diagnostics.capture(e, 'DEACTIVATION_UPDATE');
            return { ok: false };
          },
        );
        await waitForBlock(bajaPid, bookingPid, allowed);
        raceRequire(!probe.state.commit, 'BOOKING_COMMITTED_BEFORE_BARRIER');
        probe.proceed();
        diagnostics.phase = 'BOOKING_RESULT';
        outcome = await bounded(reservation);
        if (!outcome.ok) throw outcome.error;
        raceRequire(
          probe.state.commitState === 'CONFIRMED',
          'BOOKING_COMMIT_NOT_CONFIRMED',
        );
        raceRequire((await bounded(update)).ok, 'DEACTIVATION_UPDATE_FAILED');
        diagnostics.phase = 'DEACTIVATION_COMMIT';
        await controls('COMMIT');
      } else {
        diagnostics.phase = 'WAITING_BOOKING_LOCK';
        await waitForBlock(bookingPid, bajaPid, allowed);
        diagnostics.phase =
          scenario === 'A' ? 'DEACTIVATION_COMMIT' : 'DEACTIVATION_ROLLBACK';
        await controls(scenario === 'A' ? 'COMMIT' : 'ROLLBACK');
        diagnostics.phase = 'BOOKING_RESULT';
        outcome = await bounded(reservation);
        if (scenario === 'A') {
          raceRequire(!outcome.ok, 'UNEXPECTED_BOOKING_COMMIT');
          const error = outcome.error as { code?: string; message?: string };
          raceRequire(
            error?.code === 'professional-unavailable' &&
              error.message === 'No tiene un profesional habilitado asociado',
            'UNEXPECTED_BOOKING_REJECTION',
          );
          raceRequire(
            probe.state.rollbackState === 'CONFIRMED' && !probe.state.commit,
            'BOOKING_ROLLBACK_NOT_CONFIRMED',
          );
        } else {
          if (!outcome.ok) throw outcome.error;
          raceRequire(
            probe.state.commitState === 'CONFIRMED',
            'BOOKING_COMMIT_NOT_CONFIRMED',
          );
        }
      }
      diagnostics.phase = 'POSTFLIGHT';
      await verifyState(watch, scenario, index);
    } catch (e) {
      diagnostics.capture(e);
      firstFailure ??= diagnostics;
      stopped = true;
    } finally {
      abort.abort();
      probe.abort();
      if (baja.isTransactionActive) {
        try {
          await controls('ROLLBACK');
        } catch {
          /* Ya registrado; nunca sustituye el error inicial. */
        }
      }
      for (const [phase, promise] of [
        ['UPDATE_SETTLEMENT', update],
        ['BOOKING_SETTLEMENT', reservation],
        ['OBSERVATION_SETTLEMENT', observing],
      ] as const) {
        if (promise) {
          try {
            await bounded<unknown>(promise);
          } catch (e) {
            if (safeRaceFailure(e).code !== 'OBSERVATION_ABORTED')
              diagnostics.capture(e, phase);
          }
        }
      }
      diagnostics.controls.BOOKING_COMMIT = probe.state.commitState;
      diagnostics.controls.BOOKING_ROLLBACK = probe.state.rollbackState;
      probe.restore();
      for (const [label, q] of [
        ['DEACTIVATION_RUNNER', baja],
        ['OBSERVER_RUNNER', watch],
      ] as const) {
        try {
          if (q.isTransactionActive) await q.rollbackTransaction();
          await q.release();
          diagnostics.closed[label] = 'CONFIRMED';
        } catch (e) {
          diagnostics.closed[label] = 'FAILED';
          diagnostics.capture(e, 'RUNNER_CLOSE');
        }
      }
      console.info(
        'PROFESSIONAL_RACE_RESULT ' + JSON.stringify(diagnostics.summary()),
      );
    }
    if (diagnostics.errors.length) {
      stopped = true;
      firstFailure ??= diagnostics;
      throw diagnostics.failure();
    }
  };
  it('A: committed deactivation rejects the waiting booking', run('A', 0));
  it(
    'B: real FOR SHARE blocks deactivation until booking commits',
    run('B', 1),
  );
  it(
    'C: rolled-back deactivation lets the waiting booking commit',
    run('C', 2),
  );
});
