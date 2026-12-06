import { DataSource, QueryRunner } from 'typeorm';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  cancellationTarget,
  cancellationRequested,
  CANCELLATION_OPT_IN,
  cancellationOptions,
  validateCancellationTarget,
  safeCancellationError,
  unchangedIdentity,
} from './appointments-cancellation-postgres.support';
import { cancellationProbe } from './appointments-cancellation-probe';
import { expectedHttpMigrations } from './appointments-http-postgres.support';

describe('Cancellation runner offline safeguards (not PostgreSQL evidence)', () => {
  it('requires explicit authorization; disabled by default', () => {
    expect(cancellationRequested({})).toBe(false);
    expect(
      cancellationRequested({ ARMONIA_BOOKING_CANCELLATION_POSTGRES: 'true' }),
    ).toBe(false);
    expect(
      cancellationRequested({
        ARMONIA_BOOKING_CANCELLATION_POSTGRES: CANCELLATION_OPT_IN,
      }),
    ).toBe(true);
  });
  it.each(['database', 'username', 'host', 'port'] as const)(
    'rejects altered %s',
    (key) => {
      const target = { ...cancellationTarget(), [key]: 'wrong' };
      expect(() => validateCancellationTarget(target)).toThrow();
    },
  );
  it('rejects extra destination options', () =>
    expect(() =>
      validateCancellationTarget({
        ...cancellationTarget(),
        url: 'unexpected',
      } as ReturnType<typeof cancellationTarget>),
    ).toThrow());
  it('fixes target and disables all schema-changing startup features', () => {
    const options = cancellationOptions(cancellationTarget(), 'offline-secret');
    expect(options).toMatchObject({
      database: 'armonia_booking_cancellation_test',
      username: 'armonia_booking_cancellation_runner',
      host: 'localhost',
      port: 5432,
      schema: 'public',
      synchronize: false,
      migrationsRun: false,
      dropSchema: false,
      installExtensions: false,
      migrations: [],
      logging: false,
    });
    expect((options as { extra: { max: number } }).extra.max).toBe(2);
    expect(expectedHttpMigrations()).toHaveLength(19);
  });
  it.each(['', 'bad\nvalue', 'bad\0value'])(
    'rejects invalid password',
    (password) =>
      expect(() =>
        cancellationOptions(cancellationTarget(), password),
      ).toThrow(),
  );
  it('diagnostics omit raw messages and parameters', () =>
    expect(
      safeCancellationError({
        message: 'password secret SQL personal',
        driverError: { code: '23503' },
        parameters: ['secret'],
      }),
    ).toEqual({ code: 'CANCELLATION_CHECK_FAILED', sqlstate: '23503' }));
  it('preservation compares every other column, including unknown future columns', () => {
    const before = {
      id: 1,
      status: 'RESERVED',
      updated_at: 'old',
      patient_id: 2,
      professional_id: 3,
      therapeutic_process_id: null,
      created_at: 'original',
      created_by_user_id: 9,
      extra: 'keep',
    };
    const after = { ...before, status: 'CANCELLED', updated_at: 'new' };
    expect(unchangedIdentity(before, after)).toBe(true);
    for (const key of [
      'patient_id',
      'professional_id',
      'therapeutic_process_id',
      'created_at',
      'created_by_user_id',
      'extra',
    ])
      expect(unchangedIdentity(before, { ...after, [key]: 'changed' })).toBe(
        false,
      );
  });
  function probeFixture(failCommit = false) {
    const commands: string[] = [];
    const query = jest.fn(
      (sql: string, _params?: unknown[], structured?: boolean) => {
        commands.push(sql);
        if (sql === 'COMMIT' && failCommit)
          return Promise.reject(new Error('connection lost'));
        if (sql.startsWith('SELECT status'))
          return Promise.resolve([
            { status: 'CANCELLED', therapeutic_process_id: 4 },
          ]);
        return Promise.resolve(
          structured
            ? { affected: 1, records: [{ updated_at: new Date() }] }
            : [],
        );
      },
    );
    const q = { query } as unknown as QueryRunner;
    const source = { createQueryRunner: () => q } as unknown as DataSource;
    return { source, q, commands };
  }
  const sql =
    'UPDATE "appointments" SET "status"=$1,"updated_at"=CURRENT_TIMESTAMP WHERE id = $2 RETURNING "updated_at"';
  it('preserves structured UPDATE results and observes confirmed rollback after a controlled failure', async () => {
    const f = probeFixture(),
      probe = cancellationProbe(f.source, undefined, true);
    const q = f.source.createQueryRunner();
    try {
      await expect(q.query(sql, ['CANCELLED', 1], true)).rejects.toThrow(
        'CONTROLLED_POST_UPDATE_FAILURE',
      );
      await q.query('ROLLBACK');
      expect(probe.state).toMatchObject({
        updates: 1,
        commits: 0,
        rollbacks: 1,
        rollbackUnknown: false,
      });
      expect(f.commands.some((c) => c.startsWith('SELECT status'))).toBe(true);
    } finally {
      probe.restore();
    }
  });
  it('does not label a lost COMMIT acknowledgement as committed or rolled back', async () => {
    const f = probeFixture(true),
      probe = cancellationProbe(f.source, undefined);
    const q = f.source.createQueryRunner();
    try {
      await expect(q.query('COMMIT')).rejects.toThrow();
      expect(probe.state).toMatchObject({
        commits: 0,
        rollbacks: 0,
        commitUnknown: true,
      });
    } finally {
      probe.restore();
    }
  });
  it('records successful COMMIT only after acknowledgement', async () => {
    const f = probeFixture(),
      events: string[] = [],
      probe = cancellationProbe(f.source, undefined, false, (e) =>
        events.push(e),
      );
    try {
      await f.source.createQueryRunner().query('COMMIT');
      expect(events).toEqual(['COMMIT_STARTED', 'COMMIT_CONFIRMED']);
      expect(probe.state.commits).toBe(1);
    } finally {
      probe.restore();
    }
  });
  it('does not import application startup or migration data source', () => {
    const code = readFileSync(
      join(__dirname, 'appointments-cancellation.postgres.e2e-spec.ts'),
      'utf8',
    );
    expect(code).not.toMatch(
      /AppModule|AppDataSource|dotenv|runMigrations|\.synchronize\(/,
    );
    expect(code).toContain('jest.retryTimes(0)');
    expect(code).toMatch(
      /cancellationRequested\(\)\s*\?\s*describe\s*:\s*describe\.skip/,
    );
  });
});
// Identity parsing is tested without opening a driver connection.
import { validateCancellationIdentity } from './appointments-cancellation-postgres.support';
describe('Cancellation identity checks without PostgreSQL', () => {
  const valid = {
    ...cancellationTarget(),
    database: 'armonia_booking_cancellation_test',
    username: 'armonia_booking_cancellation_runner',
    owner: 'armonia_booking_cancellation_runner',
    address: '::1',
    port: 5432,
    version: '180003',
    schema: 'public',
    path: 'public',
    schemas: ['public'],
    readonly: 'on',
    rolsuper: false,
    rolcreatedb: false,
    rolcreaterole: false,
    rolreplication: false,
    rolbypassrls: false,
    rolcanlogin: true,
    memberships: 0,
    others: 0,
  };
  it('accepts only the limited local owner and authorized schema', () =>
    expect(() =>
      validateCancellationIdentity(valid, cancellationTarget()),
    ).not.toThrow());
  it.each([
    ['database', 'armonia'],
    ['username', 'postgres'],
    ['owner', 'postgres'],
    ['address', '192.168.1.1'],
    ['port', 5433],
    ['version', '180002'],
    ['schema', 'other'],
    ['path', 'public, other'],
    ['schemas', ['public', 'other']],
    ['readonly', 'off'],
    ['rolsuper', true],
    ['rolcreatedb', true],
    ['rolcreaterole', true],
    ['rolreplication', true],
    ['rolbypassrls', true],
    ['rolcanlogin', false],
    ['memberships', 1],
    ['others', 1],
  ])('rejects unsafe identity %s', (key, value) =>
    expect(() =>
      validateCancellationIdentity(
        { ...valid, [key]: value },
        cancellationTarget(),
      ),
    ).toThrow(),
  );
});
import { EntityManager } from 'typeorm';
import {
  seedCancellationFixtures,
  Fixtures,
} from './appointments-cancellation-fixtures';
describe('Cancellation fixture preparation without PostgreSQL', () => {
  it('prepares exactly 17 fictitious records with six distinct appointment slots in one manager', async () => {
    const writes: { sql: string; parameters: unknown[] }[] = [];
    let id = 0;
    const manager = {
      query: (sql: string, parameters: unknown[] = []) => {
        if (sql.startsWith('INSERT')) writes.push({ sql, parameters });
        return Promise.resolve([{ id: ++id }]);
      },
    } as unknown as EntityManager;
    const transaction = jest.fn(
      (_isolation: string, work: (m: EntityManager) => Promise<Fixtures>) =>
        work(manager),
    );
    const fixture = await seedCancellationFixtures({
      transaction,
    } as unknown as DataSource);
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(writes).toHaveLength(17);
    expect(fixture.users).toHaveLength(3);
    expect(fixture.professionals).toHaveLength(2);
    expect(fixture.appointments).toHaveLength(6);
    const appointments = writes.filter((w) =>
      w.sql.includes('public.appointments'),
    );
    expect(appointments.map((a) => a.parameters[3])).toEqual([
      '09:00',
      '09:30',
      '10:00',
      '10:30',
      '11:00',
      '11:30',
    ]);
    expect(appointments[1].parameters[2]).toBeNull();
    expect(appointments[1].parameters[5]).toBe('CONFIRMED');
    expect(
      writes
        .filter((w) => w.sql.includes('public.usuarios'))
        .every((w) => String(w.parameters[2]).endsWith('@example.invalid')),
    ).toBe(true);
  });
});
import { databaseEntities } from '../src/database/entities';
import { AppointmentOrmEntity } from '../src/modules/appointments/infrastructure/persistence/appointment.orm-entity';
describe('Probe compatibility with actual TypeORM SQL without PostgreSQL', () => {
  class MetadataSource extends DataSource {
    async inspect() {
      await this.buildMetadatas();
    }
  }
  it('recognizes the quoted identifier and parameter order generated by the installed ORM', async () => {
    const metadata = new MetadataSource({
      type: 'postgres',
      entities: databaseEntities,
      schema: 'public',
      synchronize: false,
      migrationsRun: false,
      installExtensions: false,
    });
    await metadata.inspect();
    const [sql, parameters] = metadata
      .createQueryBuilder()
      .update(AppointmentOrmEntity)
      .set({
        status: 'CANCELLED' as AppointmentOrmEntity['status'],
        updatedAt: () => 'CURRENT_TIMESTAMP',
      })
      .where(
        'id = :id AND professional_id = :professionalId AND status = :status',
        { id: 321, professionalId: 654, status: 'RESERVED' },
      )
      .returning(['updatedAt'])
      .getQueryAndParameters();
    let readbackId: unknown;
    const q = {
      query: (text: string, values?: unknown[], structured?: boolean) => {
        if (text.startsWith('SELECT status')) {
          readbackId = values?.[0];
          return Promise.resolve([
            { status: 'CANCELLED', therapeutic_process_id: 9 },
          ]);
        }
        return Promise.resolve(
          structured
            ? { affected: 1, records: [{ updated_at: new Date() }] }
            : [],
        );
      },
    } as unknown as QueryRunner;
    const source = { createQueryRunner: () => q } as unknown as DataSource;
    const probe = cancellationProbe(source, undefined);
    try {
      await source.createQueryRunner().query(sql, parameters, true);
      expect(probe.state.updates).toBe(1);
      expect(readbackId).toBe(321);
    } finally {
      probe.restore();
    }
  });
});
