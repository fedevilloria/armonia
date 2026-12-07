import {
  authorizedHttpDatabase,
  expectedHttpMigrations,
  HTTP_POSTGRES_OPT_IN,
  httpDatabaseOptions,
  httpPostgresRequested,
  validateHttpTarget,
  type HttpDatabaseTarget,
} from './appointments-http-postgres.support';
const target = authorizedHttpDatabase();
describe('HTTP PostgreSQL isolation without connections', () => {
  it('authorizes exactly the dedicated HTTP target without connecting', () => {
    expect(target).toEqual({
      host: 'localhost',
      port: 5432,
      database: 'armonia_booking_http_test',
      username: 'armonia_booking_http_runner',
    });
    expect(() => validateHttpTarget(target)).not.toThrow();
  });
  it('never opts in implicitly', () => {
    expect(httpPostgresRequested({})).toBe(false);
    expect(httpPostgresRequested({ DB_DATABASE: 'armonia' })).toBe(false);
    expect(
      httpPostgresRequested({
        ARMONIA_BOOKING_HTTP_POSTGRES: HTTP_POSTGRES_OPT_IN,
      }),
    ).toBe(true);
  });
  it.each([
    'armonia',
    'armonia_booking_history_test',
    'armonia_booking_concurrency_test',
    'armonia_booking_upgrade_test',
    'armonia_booking_migrations_test',
    'armonia_clinical_upgrade_test',
    'armonia_migrations_test',
    'armonia_upgrade_test',
    'armonia_appointments_test',
    'armonia_clinical_migrations_test',
    'armonia_booking_http_test_0123456789abcdef0123456789abcdef',
  ])('rejects protected/existing destination %s', (database) =>
    expect(() => validateHttpTarget({ ...target, database })).toThrow(),
  );
  it('rejects a mismatched role', () =>
    expect(() =>
      validateHttpTarget({ ...target, username: 'postgres' }),
    ).toThrow());
  it.each([
    { host: '127.0.0.1' },
    { host: 'remote.invalid' },
    { port: 5433 },
    { username: 'armonia_booking_http_runner_other' },
    { url: 'postgresql://remote.invalid/other' },
    { schema: 'other' },
  ])(
    'rejects alternate destinations and injected connection options %p',
    (changes) => {
      expect(() =>
        validateHttpTarget({ ...target, ...changes } as HttpDatabaseTarget),
      ).toThrow();
    },
  );
  it('disables every automatic schema operation', () => {
    const options = httpDatabaseOptions(target, 'offline-test-only');
    expect(options).toMatchObject({
      host: 'localhost',
      port: 5432,
      schema: 'public',
      synchronize: false,
      migrationsRun: false,
      dropSchema: false,
      installExtensions: false,
      logging: false,
      migrations: [],
    });
    expect(options).not.toHaveProperty('url');
  });
  it('checks 19 source migrations without loading dotenv or connecting', () =>
    expect(expectedHttpMigrations()).toHaveLength(19));
});
