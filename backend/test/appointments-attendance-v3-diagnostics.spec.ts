import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DataSource } from 'typeorm';
import { attendanceProbe } from './appointments-attendance-v3-probe';
import { attendanceTarget } from './appointments-attendance-v3-postgres.support';
import {
  assertConcurrentShares,
  classifyShareOrigin,
  technicalEqual,
  technicalDiagnostic,
  refuseStoppedCase,
} from './appointments-attendance-v3-diagnostics';
const professional = (pid: number) => ({
  pid,
  origin: 'professional' as const,
});
const state = (reschedule = false) => ({
  shares: reschedule ? 3 : 2,
  shareOrigins: {
    professional: 2,
    availability: reschedule ? 1 : 0,
    process: 0,
    unknown: 0,
  },
  shareSessions: [
    professional(11),
    professional(12),
    ...(reschedule ? [{ pid: 12, origin: 'availability' as const }] : []),
  ],
});
describe('Attendance concurrency diagnostics without PostgreSQL', () => {
  it('instruments the two independent query runners and classifies confirmed shares', async () => {
    let pid = 10;
    const target = attendanceTarget();
    const source = {
      createQueryRunner: () => {
        const ownPid = ++pid;
        return {
          query: jest.fn((sql: string) =>
            Promise.resolve(
              sql.includes('pg_backend_pid()')
                ? [
                    {
                      pid: ownPid,
                      database: target.database,
                      username: target.username,
                    },
                  ]
                : [],
            ),
          ),
        };
      },
    } as unknown as DataSource;
    const events = jest.fn<void, [string, Record<string, unknown>?]>();
    const p = attendanceProbe(source, undefined, false, events);
    try {
      const first = source.createQueryRunner(),
        second = source.createQueryRunner();
      await first.query(
        'SELECT * FROM "public"."profesionales" "professional" FOR SHARE OF "professional"',
      );
      await second.query(
        'SELECT * FROM "public"."profesionales" "professional" FOR SHARE OF "professional"',
      );
      await second.query(
        'SELECT * FROM "public"."availabilities" "availability" FOR SHARE',
      );
      assertConcurrentShares('reschedule', p.state, [11, 12]);
      expect(events.mock.calls.map((c) => c[1]?.origin)).toEqual([
        'professional',
        'professional',
        'availability',
      ]);
    } finally {
      p.abort();
      p.restore();
    }
  });
  it('requires three shares for VS_RESCHEDULE, two professional and one destination availability', () => {
    expect(() =>
      assertConcurrentShares('reschedule', state(true), [11, 12]),
    ).not.toThrow();
    expect(() =>
      assertConcurrentShares('reschedule', state(), [11, 12]),
    ).toThrow('ATTENDANCE_V3_TECHNICAL_EXPECTATION_FAILED');
  });
  it.each(['same', 'opposite', 'cancel'] as const)(
    'retains exactly two professional shares for %s',
    (kind) => {
      expect(() =>
        assertConcurrentShares(kind, state(), [11, 12]),
      ).not.toThrow();
      expect(() =>
        assertConcurrentShares(kind, state(true), [11, 12]),
      ).toThrow();
    },
  );
  it('rejects wrong origin and wrong availability connection', () => {
    const s = state(true);
    s.shareOrigins.professional = 1;
    expect(() => assertConcurrentShares('reschedule', s, [11, 12])).toThrow();
    const t = state(true);
    t.shareSessions[2].pid = 11;
    expect(() => assertConcurrentShares('reschedule', t, [11, 12])).toThrow();
  });
  it.each([
    ['profesionales', 'professional'],
    ['availabilities', 'availability'],
    ['procesos_terapeuticos', 'process'],
  ])('classifies %s without retaining SQL', (table, expected) => {
    expect(
      classifyShareOrigin(
        `SELECT "${expected}"."id" FROM "public"."${table}" "${expected}" WHERE "${expected}"."id" = $1 FOR SHARE OF "${expected}"`,
      ),
    ).toBe(expected);
  });
  it.each([
    'SELECT * FROM "other" "p" FOR SHARE',
    'SELECT * FROM "profesionales" "p" FOR SHARE OF "wrong"',
    'SELECT * FROM "profesionales" "p" JOIN "availabilities" "a" ON true FOR SHARE',
  ])('rejects ambiguous or unexpected lock SQL', (sql) =>
    expect(classifyShareOrigin(sql)).toBe('unknown'),
  );
  it('records only safe technical expected and observed values', () => {
    try {
      technicalEqual('SHARES_TOTAL', 3, 2);
    } catch (error) {
      expect(technicalDiagnostic(error)).toEqual({
        check: 'SHARES_TOTAL',
        expected: 3,
        observed: 2,
      });
    }
    expect(
      technicalDiagnostic(new Error('private driver SQL password')),
    ).toEqual({});
  });
  it('distinguishes STOPPED cases without executing them or reporting CASE_FAILED', () => {
    const record = jest.fn();
    expect(() => refuseStoppedCase(true, record)).toThrow('STOPPED_NO_RETRY');
    expect(record.mock.calls).toEqual([
      ['CASE_NOT_EXECUTED', { reason: 'STOPPED_NO_RETRY' }],
    ]);
    record.mockClear();
    refuseStoppedCase(false, record);
    expect(record).not.toHaveBeenCalled();
  });
  it('keeps BLOCKING_STATUSES and exclusion/rollback assertions prepared', () => {
    const s = readFileSync(
      join(__dirname, 'appointments-attendance-v3.postgres.e2e-spec.ts'),
      'utf8',
    );
    expect(s).toMatch(/it\(\s*'BLOCKING_STATUSES'/);
    expect(s).toContain('23P01');
    expect(s).toContain('rollbackTransaction');
    expect(s).toContain(
      'assertConcurrentShares(kind, p.state, [first, second])',
    );
  });
});
