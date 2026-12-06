import { DataSource } from 'typeorm';
import {
  requested,
  options,
  evidence,
  preflight,
  postflight,
  read,
  exactHistory,
  close,
  need,
  safeFailure,
  verifyCode,
  schema19,
} from './appointments-rescheduling-postgres.support';
import { trace } from './appointments-rescheduling-probe';
import {
  seedReschedulingFixtures,
  Fixtures,
} from './appointments-rescheduling-fixtures';
import {
  snapshot,
  compareUpgrade,
  rows,
} from './appointments-rescheduling-audit';

jest.setTimeout(60000);
jest.retryTimes(0);
for (const mode of ['Fresh', 'Upgrade', 'HttpSchema'] as const) {
  const real = requested(mode) ? describe : describe.skip;
  real(
    'Rescheduling schema ' + mode + ' (explicit authorization, no cleanup)',
    () => {
      let source: DataSource | undefined,
        receipt: ReturnType<typeof evidence> | undefined,
        stopped = false;
      const record = (event: string, detail?: Record<string, unknown>) =>
        receipt?.record(event, detail);
      const guarded = (name: string, work: () => Promise<void>) => async () => {
        if (stopped) throw new Error('STOPPED_NO_RETRY');
        receipt?.scenario(name);
        try {
          verifyCode();
          record('CASE_STARTED');
          await work();
          record('CASE_VERIFIED');
        } catch (error) {
          stopped = true;
          receipt?.safe('CASE_FAILED', safeFailure(error));
          throw new Error('SCHEMA_TEST_FAILED_SEE_RECEIPT');
        }
      };
      beforeAll(async () => {
        let password = process.env.ARMONIA_RESCHEDULING_PASSWORD;
        delete process.env.ARMONIA_RESCHEDULING_PASSWORD;
        try {
          verifyCode();
          receipt = evidence(mode);
          need(password, 'PASSWORD_REQUIRED');
          source = new DataSource(options(mode, password));
          password = undefined;
          await source.initialize();
          await preflight(
            source,
            mode,
            mode === 'Upgrade' ? 19 : mode === 'HttpSchema' ? 20 : 0,
          );
          if (mode === 'Upgrade') await schema19(source);
          record('PREFLIGHT_VERIFIED');
        } catch (error) {
          stopped = true;
          receipt?.safe('SETUP_FAILED', safeFailure(error));
          throw new Error('SCHEMA_SETUP_FAILED_SEE_RECEIPT');
        } finally {
          password = undefined;
        }
      });
      afterAll(async () => {
        let failed = false;
        try {
          await close(source);
          receipt?.safe('CONNECTIONS_CLOSED');
        } catch (error) {
          failed = true;
          receipt?.safe('CLOSE_FAILED', safeFailure(error));
        }
        receipt?.safe(
          stopped || failed || receipt?.isBroken()
            ? 'RUN_FAILED'
            : 'RUN_VERIFIED',
        );
        if (failed || receipt?.isBroken())
          throw new Error('SCHEMA_CLOSE_OR_EVIDENCE_FAILED');
      });
      it(
        'installs only the authorized migration set and audits preservation',
        guarded('SCHEMA_INSTALL', async () => {
          need(source, 'SOURCE_REQUIRED');
          const db = source,
            probe = trace(db, mode, record);
          try {
            if (mode === 'Upgrade') {
              await schema19(db);
              await read(db, mode, async (r) => {
                await exactHistory(r, 19);
                const [col] = (await r.query(
                  "SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='appointments' AND column_name='rescheduled_from_id') AS present",
                )) as { present: boolean }[];
                need(!col.present, 'COLUMN_20_ALREADY_PRESENT');
              });
              record('INSTALL19_COMMITTED');
              const fixtures = await seedReschedulingFixtures(db);
              record('PRE20_FIXTURES_COMMITTED', { ids: fixtures });
              const before = await read(db, mode, (r) => snapshot(r));
              receipt?.artifact('baseline19', before);
              verifyCode();
              await read(db, mode, async (r) => {
                const [connections] = (await r.query(
                  'SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()',
                )) as { n: number }[];
                need(connections.n === 0, 'UNEXPECTED_CONNECTIONS');
                need(
                  JSON.stringify(await snapshot(r)) === JSON.stringify(before),
                  'PRE_UPGRADE_BASELINE_CHANGED',
                );
              });
              const migrated = await db.runMigrations({ transaction: 'all' });
              need(
                migrated.length === 1 &&
                  migrated[0].name ===
                    'AddAppointmentRescheduling1795132800000',
                'ONLY_MIGRATION_20_ALLOWED',
              );
              const after = await read(db, mode, (r) => snapshot(r, true));
              compareUpgrade(before, after);
              receipt?.artifact('audit20', after);
              await read(db, mode, async (r) => {
                const [count] = (await r.query(
                  'SELECT count(*)::int AS n FROM public.appointments WHERE rescheduled_from_id IS NOT NULL',
                )) as { n: number }[];
                need(count.n === 0, 'HISTORICAL_LINKS_NOT_NULL');
              });
              record('UPGRADE19_TO20_PRESERVATION_VERIFIED');
            } else if (mode === 'Fresh') {
              const installed = await db.runMigrations({ transaction: 'all' });
              need(installed.length === 20, 'INSTALL20_RESULT_MISMATCH');
              await read(db, mode, async (r) => {
                for (const table of [
                  'usuarios',
                  'profesionales',
                  'patients',
                  'procesos_terapeuticos',
                  'appointments',
                ]) {
                  const [count] = (await r.query(
                    `SELECT count(*)::int AS n FROM public."${table}"`,
                  )) as { n: number }[];
                  need(count.n === 0, 'UNEXPECTED_BUSINESS_DATA');
                }
              });
              record('CLEAN_INSTALL20_COMMITTED');
            }
            await postflight(db, mode);
            need(!probe.state.commitUnknown, 'COMMIT_NOT_CONFIRMED');
            record('SCHEMA_POSTFLIGHT_VERIFIED');
          } finally {
            try {
              record('TRANSACTION_STATE', { ...probe.state });
            } finally {
              probe.restore();
            }
          }
        }),
      );
      if (mode === 'Fresh')
        it(
          'enforces FK, UNIQUE, self CHECK and nullable history with actual PostgreSQL errors',
          guarded('REFERENTIAL_INTEGRITY', async () => {
            need(source, 'SOURCE_REQUIRED');
            const db = source;
            const seedProbe = trace(db, mode, record);
            let fixtures: Fixtures;
            try {
              fixtures = await seedReschedulingFixtures(db);
              record('INTEGRITY_FIXTURES_COMMITTED', { ids: fixtures });
            } finally {
              seedProbe.restore();
            }
            const before = await rows(db),
              r = db.createQueryRunner();
            // Se registran los ACK del runner real de esta transaccion.
            try {
              await r.connect();
              await r.startTransaction();
              record('INTEGRITY_TRANSACTION_STARTED');
              const child = async (time: string, parent: number | null) => {
                const [row] = (await r.query(
                  `INSERT INTO public.appointments(professional_id,patient_id,therapeutic_process_id,date,start_time,end_time,rescheduled_from_id) VALUES($1,$2,$3,'2030-01-28',$4,($4::time+interval '30 minutes')::time,$5) RETURNING id`,
                  [
                    fixtures.professionals[0],
                    fixtures.patients[0],
                    fixtures.processes[0],
                    time,
                    parent,
                  ],
                )) as { id: number }[];
                return row.id;
              };
              const id = await child('09:00', fixtures.originals.reserved);
              record('VALID_SELF_FK_INSERTED', { allocatedAppointmentId: id });
              const rejected = async (
                name: string,
                state: string,
                constraint: string,
                work: () => Promise<unknown>,
              ) => {
                await r.query('SAVEPOINT expected_violation');
                let caught: unknown;
                try {
                  await work();
                } catch (error) {
                  caught = error;
                }
                const failure = caught as
                  { code?: string; constraint?: string } | undefined;
                record('CONSTRAINT_RESULT', {
                  subcase: name,
                  expectedSqlstate: state,
                  observedSqlstate: safeFailure(caught).sqlstate ?? 'NONE',
                  expectedConstraint: constraint,
                  observedConstraint:
                    typeof failure?.constraint === 'string' &&
                    /^[a-zA-Z0-9_]{1,63}$/.test(failure.constraint)
                      ? failure.constraint
                      : 'UNAVAILABLE',
                });
                need(
                  failure?.code === state && failure.constraint === constraint,
                  'EXPECTED_CONSTRAINT_NOT_OBSERVED',
                );
                await r.query('ROLLBACK TO SAVEPOINT expected_violation');
                await r.query('RELEASE SAVEPOINT expected_violation');
                record('CONSTRAINT_REJECTION_VERIFIED', {
                  subcase: name,
                  expectedSqlstate: state,
                  observedSqlstate: failure.code,
                  constraint,
                });
              };
              await rejected(
                'FK_MISSING',
                '23503',
                'FK_appointments_rescheduled_from',
                () =>
                  r.query(
                    'UPDATE public.appointments SET rescheduled_from_id=2147483647 WHERE id=$1',
                    [id],
                  ),
              );
              await rejected(
                'UNIQUE_SUCCESSOR',
                '23505',
                'UQ_appointments_rescheduled_from',
                () => child('10:00', fixtures.originals.reserved),
              );
              await rejected(
                'DIRECT_SELF',
                '23514',
                'CK_appointments_rescheduled_from_not_self',
                () =>
                  r.query(
                    'UPDATE public.appointments SET rescheduled_from_id=id WHERE id=$1',
                    [id],
                  ),
              );
              await rejected(
                'DELETE_RESTRICT',
                '23001',
                'FK_appointments_rescheduled_from',
                () =>
                  r.query('DELETE FROM public.appointments WHERE id=$1', [
                    fixtures.originals.reserved,
                  ]),
              );
              await rejected(
                'UPDATE_NO_ACTION',
                '23503',
                'FK_appointments_rescheduled_from',
                () =>
                  r.query(
                    'UPDATE public.appointments SET id=2147483646 WHERE id=$1',
                    [fixtures.originals.reserved],
                  ),
              );
              await child('11:00', null);
              await child('11:30', null);
              record('MULTIPLE_NULL_LINKS_ACCEPTED');
              await r.rollbackTransaction();
              record('ROLLBACK_CONFIRMED');
            } finally {
              try {
                if (r.isTransactionActive) {
                  await r.rollbackTransaction();
                  record('ROLLBACK_CONFIRMED');
                }
              } finally {
                await r.release();
              }
            }
            need(
              JSON.stringify(await rows(db)) === JSON.stringify(before),
              'INTEGRITY_ROLLBACK_PRESERVATION_FAILED',
            );
            record('INTEGRITY_ROLLED_BACK_VERIFIED');
          }),
        );
    },
  );
}
