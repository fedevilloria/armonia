import { DataSource } from 'typeorm';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  target,
  options,
  requested,
  validateIdentity,
  Identity,
  migrations,
  verifyCode,
  preflight,
  identitySql,
  ReschedulingMode,
} from './appointments-rescheduling-http-v2-postgres.support';
const read = (name: string) => readFileSync(join(__dirname, name), 'utf8');
const fixed = {
  host: 'localhost',
  port: 5432,
  schema: 'public',
  database: 'armonia_booking_rescheduling_http_v2_test',
  username: 'armonia_booking_rescheduling_http_v2_test_runner',
};
const identity: Identity = {
  ...fixed,
  owner: fixed.username,
  address: '::1',
  version: '180003',
  build: 'PostgreSQL Windows',
  path: 'public',
  schemas: ['public'],
  readonly: 'on',
  login: true,
  superuser: false,
  createdb: false,
  createrole: false,
  replication: false,
  bypassrls: false,
  memberships: 0,
  canCreate: true,
  pid: 123,
};
describe('HTTP V2 independent target safeguards without PostgreSQL', () => {
  it('verifies authorized code and 20 actual migrations without connecting', () => {
    verifyCode();
    expect(migrations()).toHaveLength(20);
    expect(migrations()[19].name).toBe(
      'AddAppointmentRescheduling1795132800000',
    );
  });
  it.each(['Http', 'HttpSchema'] as const)('fixes %s to V2 only', (mode) =>
    expect(target(mode)).toEqual(fixed),
  );
  it.each(['Fresh', 'Upgrade', 'Other'])(
    'rejects unsupported mode %s',
    (mode) => expect(() => target(mode as ReschedulingMode)).toThrow(),
  );
  it('requires independent explicit V2 authorization', () => {
    expect(requested('Http', {})).toBe(false);
    expect(
      requested('Http', {
        ARMONIA_RESCHEDULING_MODE: 'Http',
        ARMONIA_RESCHEDULING_AUTHORIZATION:
          'RUN_AUTHORIZED_RESCHEDULING_HTTP_ONCE',
      }),
    ).toBe(false);
    expect(
      requested('Http', {
        ARMONIA_RESCHEDULING_HTTP_V2_MODE: 'Http',
        ARMONIA_RESCHEDULING_HTTP_V2_AUTHORIZATION:
          'RUN_AUTHORIZED_RESCHEDULING_HTTP_V2_HTTP_ONCE',
      }),
    ).toBe(true);
  });
  it('keeps fixed connection options and disables every automatic schema action', async () => {
    const o = options('Http', 'offline-only');
    expect(o).toMatchObject({
      ...fixed,
      synchronize: false,
      migrationsRun: false,
      dropSchema: false,
      installExtensions: false,
      logging: false,
    });
    const db = new DataSource(o);
    await (
      db as unknown as { buildMetadatas(): Promise<void> }
    ).buildMetadatas();
    expect(db.entityMetadatas).toHaveLength(12);
    const observer = options('Http', 'offline-only', 20, true);
    expect(observer.extra).toMatchObject({ max: 1 });
    expect(String((observer.extra as { options: string }).options)).toContain(
      'default_transaction_read_only=on',
    );
  });
  it('accepts only the verified local limited owner in read-only sessions', () =>
    expect(() => validateIdentity(identity, 'Http', true)).not.toThrow());
  it.each([
    'armonia',
    'armonia_booking_rescheduling_http_test',
    'armonia_booking_history_test',
    'armonia_booking_rescheduling_upgrade_test',
  ])('rejects database %s', (database) =>
    expect(() =>
      validateIdentity({ ...identity, database }, 'Http', true),
    ).toThrow(),
  );
  it.each([
    { username: 'postgres' },
    { username: 'armonia_booking_rescheduling_http_test_runner' },
    { owner: 'postgres' },
    { address: '192.0.2.1' },
    { port: 5433 },
    { version: '180002' },
    { schema: 'other' },
    { path: 'public,other' },
    { schemas: ['public', 'other'] },
    { readonly: 'off' },
    { superuser: true },
    { createdb: true },
    { createrole: true },
    { replication: true },
    { bypassrls: true },
    { memberships: 1 },
    { canCreate: false },
  ])('rejects unsafe identity %p', (bad) =>
    expect(() =>
      validateIdentity({ ...identity, ...bad }, 'Http', true),
    ).toThrow(),
  );
  it('reuses the corrected 15-case HTTP implementation unchanged apart from infrastructure imports', () => {
    let expected = read('appointments-rescheduling-http.postgres.e2e-spec.ts');
    for (const part of ['postgres.support', 'probe', 'audit'])
      expected = expected.replaceAll(
        "'./appointments-rescheduling-" + part + "'",
        "'./appointments-rescheduling-http-v2-" + part + "'",
      );
    expected = expected
      .replaceAll('ARMONIA_RESCHEDULING_', 'ARMONIA_RESCHEDULING_HTTP_V2_')
      .replaceAll(
        'RUN_AUTHORIZED_RESCHEDULING_',
        'RUN_AUTHORIZED_RESCHEDULING_HTTP_V2_',
      );
    expect(read('appointments-rescheduling-http-v2.postgres.e2e-spec.ts')).toBe(
      expected,
    );
  });
  it('does not weaken transaction probes, blocking or fail-stop controls', () => {
    const original = read('appointments-rescheduling-probe.ts')
      .replaceAll(
        "'./appointments-rescheduling-postgres.support'",
        "'./appointments-rescheduling-http-v2-postgres.support'",
      )
      .replaceAll(
        "'./appointments-rescheduling-audit'",
        "'./appointments-rescheduling-http-v2-audit'",
      );
    expect(read('appointments-rescheduling-http-v2-probe.ts')).toBe(original);
    const http = read('appointments-rescheduling-http-v2.postgres.e2e-spec.ts');
    for (const token of [
      'STOPPED_NO_RETRY',
      'observeBlocking',
      'INDEPENDENT_PIDS_REQUIRED',
      'EXCLUSION_BLOCK_OBSERVED',
      'p.abort()',
      'jest.retryTimes(0)',
    ])
      expect(http).toContain(token);
    expect(http).not.toContain('841cad22');
    expect(http).toContain('seedReschedulingFixtures(source)');
  });
  it('uses independent evidence and refuses overwrites', () => {
    const support = read(
      'appointments-rescheduling-http-v2-postgres.support.ts',
    );
    expect(support).toContain('ArmoniaReschedulingHttpV2Evidence');
    expect(support).toContain("flag: 'wx'");
    const runner = read('run-rescheduling-http-v2.ps1');
    expect(runner).toContain("'ValidateOnly','Http'");
    expect(runner).toContain('-AsSecureString');
    expect(runner).toContain('ZeroFreeBSTR');
    expect(runner).toContain('CreateNew');
    expect(runner).toContain('15');
    expect(runner).toContain('ArmoniaReschedulingHttpV2Evidence');
    expect(runner).not.toContain("'armonia_booking_rescheduling_http_test'");
  });
  function fake(
    overrides: Partial<{
      others: number;
      version: string;
      schema: string;
      extra_schemas: number;
      history: boolean;
      n: number;
    }> = {},
  ) {
    const state = {
        others: 0,
        version: '1.8',
        schema: 'public',
        extra_schemas: 0,
        history: true,
        n: 0,
        ...overrides,
      },
      sqls: string[] = [];
    const q = {
      isTransactionActive: false,
      connect: () => Promise.resolve(),
      startTransaction: () => {
        q.isTransactionActive = true;
        return Promise.resolve();
      },
      rollbackTransaction: jest.fn(() => {
        q.isTransactionActive = false;
        return Promise.resolve();
      }),
      release: jest.fn(() => Promise.resolve()),
      query: (sql: string) => {
        sqls.push(sql);
        if (sql === identitySql) return Promise.resolve([identity]);
        if (sql.startsWith('SET TRANSACTION')) return Promise.resolve([]);
        if (sql.includes('AS others')) return Promise.resolve([state]);
        if (sql.includes('ORDER BY timestamp'))
          return Promise.resolve(
            migrations().map((m, i) => ({
              id: i + 1,
              name: m.name,
              timestamp: m.timestamp,
            })),
          );
        if (sql.startsWith('SELECT count(*)'))
          return Promise.resolve([{ n: state.n }]);
        return Promise.reject(new Error('UNEXPECTED_FAKE_QUERY'));
      },
    };
    return {
      db: { createQueryRunner: () => q } as unknown as DataSource,
      q,
      sqls,
    };
  }
  it.each([
    { others: 1 },
    { version: '1.7' },
    { schema: 'other' },
    { extra_schemas: 1 },
    { n: 1 },
  ])('rejects unsafe preflight before writing %p', async (bad) => {
    const f = fake(bad);
    await expect(preflight(f.db, 'Http', 20)).rejects.toThrow();
    expect(f.q.rollbackTransaction).toHaveBeenCalledTimes(1);
    expect(f.q.release).toHaveBeenCalledTimes(1);
    expect(
      f.sqls.some((sql) => /^(INSERT|UPDATE|CREATE|ALTER|DROP)/.test(sql)),
    ).toBe(false);
  });
});
