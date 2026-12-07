import { DataSource, type QueryRunner } from 'typeorm';
import {
  bookingProbe,
  bounded,
  observeBlocking,
  PROFESSIONAL_RACE_TARGET,
  RACE_OPT_IN,
  raceOptions,
  raceRequested,
} from './appointments-professional-race.support';

describe('Professional race runner controls WITHOUT PostgreSQL', () => {
  it('requires an explicit opt-in independent of HTTP tests', () => {
    expect(raceRequested({})).toBe(false);
    expect(
      raceRequested({
        ARMONIA_BOOKING_HTTP_POSTGRES: 'RUN_AUTHORIZED_BOOKING_HTTP_TESTS',
      }),
    ).toBe(false);
    expect(
      raceRequested({ ARMONIA_PROFESSIONAL_RACE_POSTGRES: RACE_OPT_IN }),
    ).toBe(true);
  });
  it('fixes a new database and limited role and disables all schema automation', () => {
    const options = raceOptions('offline-only');
    expect(options).toMatchObject({
      ...PROFESSIONAL_RACE_TARGET,
      schema: 'public',
      migrations: [],
      synchronize: false,
      migrationsRun: false,
      dropSchema: false,
      installExtensions: false,
      logging: false,
    });
    expect(options.database).not.toBe('armonia_booking_http_test');
    expect(options).not.toHaveProperty('url');
    expect(PROFESSIONAL_RACE_TARGET).toEqual({
      host: 'localhost',
      port: 5432,
      database: 'armonia_booking_professional_race_test',
      username: 'armonia_booking_professional_race_runner',
    });
  });
  it('rejects missing credentials without connecting', () =>
    expect(() => raceOptions('')).toThrow());
  it('observes a real-server lock result only with correct blocker and own sessions', async () => {
    const q = {
      query: jest.fn((sql: string) =>
        Promise.resolve(
          sql.includes('pg_stat_clear_snapshot')
            ? []
            : sql.includes('pg_blocking_pids')
              ? [{ blockers: [11], waiting: true }]
              : [{ pid: 11 }, { pid: 22 }, { pid: 33 }],
        ),
      ),
    };
    await observeBlocking(q as unknown as QueryRunner, 22, 11, [11, 22, 33]);
    expect(q.query).toHaveBeenCalledWith(
      expect.stringContaining('pg_blocking_pids'),
      [22],
    );
  });
  it('rejects an unexpected connection', async () => {
    const q = {
      query: jest.fn((sql: string) =>
        Promise.resolve(
          sql.includes('pg_stat_clear_snapshot') ? [] : [{ pid: 99 }],
        ),
      ),
    };
    await expect(
      observeBlocking(q as unknown as QueryRunner, 22, 11, [11, 22, 33]),
    ).rejects.toThrow('UNEXPECTED_CONNECTION');
  });
  it('does not accept a sleep, a wrong blocker or a non-lock wait as evidence', async () => {
    jest.useFakeTimers();
    try {
      const q = {
        query: jest.fn((sql: string) =>
          Promise.resolve(
            sql.includes('pg_stat_clear_snapshot')
              ? []
              : sql.includes('pg_blocking_pids')
                ? [{ blockers: [99], waiting: false }]
                : [{ pid: 11 }, { pid: 22 }, { pid: 33 }],
          ),
        ),
      };
      const rejected = expect(
        observeBlocking(q as unknown as QueryRunner, 22, 11, [11, 22, 33]),
      ).rejects.toThrow('BLOCK_NOT_OBSERVED');
      await jest.advanceTimersByTimeAsync(5100);
      await rejected;
    } finally {
      jest.useRealTimers();
    }
  });
  it('rejects equal or unapproved backend PIDs', async () => {
    const q = {} as QueryRunner;
    await expect(observeBlocking(q, 11, 11, [11, 22])).rejects.toThrow();
    await expect(observeBlocking(q, 22, 99, [11, 22])).rejects.toThrow();
  });
  it('bounds a stalled test without retrying work', async () => {
    jest.useFakeTimers();
    try {
      const p = bounded(new Promise<void>(() => {}), 100);
      const rejected = expect(p).rejects.toThrow('RACE_TIMEOUT');
      await jest.advanceTimersByTimeAsync(101);
      await rejected;
    } finally {
      jest.useRealTimers();
    }
  });
  it('pauses only after the actual query ACK, and preserves transaction methods and manager', async () => {
    const manager = {},
      q = {
        manager,
        startTransaction: jest.fn(() => Promise.resolve()),
        query: jest.fn((sql: string) =>
          Promise.resolve(
            sql.includes('pg_backend_pid') ? [{ pid: 11, safe: true }] : [],
          ),
        ),
      };
    const source = { createQueryRunner: () => q };
    const probe = bookingProbe(source as unknown as DataSource, true);
    const runner = source.createQueryRunner();
    await runner.startTransaction();
    expect(await probe.started).toBe(11);
    let complete = false;
    const query = runner
      .query(
        'SELECT "professional"."fechaBaja" FROM "profesionales" "professional" FOR SHARE OF professional',
      )
      .then(() => {
        complete = true;
      });
    await probe.locked;
    expect(complete).toBe(false);
    expect(runner.manager).toBe(manager);
    expect(probe.state.lockObserved).toBe(true);
    probe.proceed();
    await query;
    expect(complete).toBe(true);
    await runner.query('COMMIT');
    expect(probe.state.commit).toBe(true);
    probe.restore();
  });
  it('aborts the testing barrier instead of allowing a failed case to continue booking', async () => {
    const q = {
      startTransaction: jest.fn(() => Promise.resolve()),
      query: jest.fn((sql: string) => {
        void sql;
        return Promise.resolve([]);
      }),
    };
    const source = { createQueryRunner: () => q };
    const probe = bookingProbe(source as unknown as DataSource, true),
      runner = source.createQueryRunner();
    const pending = runner.query(
      'SELECT "professional"."fechaBaja" FROM "profesionales" "professional" FOR SHARE OF professional',
    );
    const rejected = expect(pending).rejects.toThrow('Ensayo abortado');
    await probe.locked;
    probe.abort();
    await rejected;
    expect(probe.state.commit).toBe(false);
    probe.restore();
  });
  it('never claims commit if the underlying COMMIT rejects', async () => {
    const q = {
      startTransaction: jest.fn(() => Promise.resolve()),
      query: jest.fn((sql: string) => {
        void sql;
        return Promise.reject(new Error('transport'));
      }),
    };
    const source = { createQueryRunner: () => q };
    const probe = bookingProbe(source as unknown as DataSource, false);
    await expect(source.createQueryRunner().query('COMMIT')).rejects.toThrow();
    expect(probe.state.commit).toBe(false);
    probe.restore();
  });
});
