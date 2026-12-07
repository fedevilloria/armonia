import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DataSource } from 'typeorm';
import { databaseEntities } from '../src/database/entities';
import { Profesional } from '../src/profesionales/entities/profesional.entity';
import { AvailabilityOrmEntity } from '../src/modules/availabilities/infrastructure/persistence/availability.orm-entity';
import * as v1 from './appointments-attendance-diagnostics';
import * as v2 from './appointments-attendance-v2-diagnostics';
import { attendanceProbe as probeV1 } from './appointments-attendance-probe';
import { attendanceProbe as probeV2 } from './appointments-attendance-v2-probe';
import { attendanceTarget as targetV1 } from './appointments-attendance-postgres.support';
import { attendanceTarget as targetV2 } from './appointments-attendance-v2-postgres.support';
import { ATTENDANCE_CASES } from './appointments-attendance-authorization';
import { ATTENDANCE_V2_CASES } from './appointments-attendance-v2-authorization';
const variants = [
  { name: 'V1', diagnostics: v1, probe: probeV1, target: targetV1 },
  { name: 'V2', diagnostics: v2, probe: probeV2, target: targetV2 },
];
class MetadataSource extends DataSource {
  async prepareMetadata(): Promise<void> {
    await this.buildMetadatas();
  }
}
const db = new MetadataSource({
  type: 'postgres',
  entities: databaseEntities,
  migrations: [],
  synchronize: false,
  migrationsRun: false,
  dropSchema: false,
  installExtensions: false,
});
let professionalSql: string, availabilitySql: string;
beforeAll(async () => {
  const connect = jest
    .spyOn(db, 'initialize')
    .mockRejectedValue(new Error('POSTGRES_NOT_AUTHORIZED'));
  await db.prepareMetadata();
  professionalSql = db
    .getRepository(Profesional)
    .createQueryBuilder('professional')
    .select(['professional.idProfesional', 'professional.fechaBaja'])
    .where('professional.idProfesional = :professionalId', {
      professionalId: 1,
    })
    .setLock('pessimistic_read', undefined, ['professional'])
    .getQuery();
  availabilitySql = db
    .getRepository(AvailabilityOrmEntity)
    .createQueryBuilder('availability')
    .where('availability.professional_id = :professionalId', {
      professionalId: 1,
    })
    .orderBy('availability.id', 'ASC')
    .setLock('pessimistic_read')
    .getQuery();
  expect(connect).not.toHaveBeenCalled();
  expect(db.isInitialized).toBe(false);
});
afterAll(() => jest.restoreAllMocks());
describe.each(variants)(
  '$name FOR SHARE classifier with real QueryBuilder SQL',
  ({ diagnostics, probe, target, name }) => {
    it('recognizes actual unquoted TypeORM OF professional', () => {
      expect(professionalSql).toMatch(/FOR SHARE OF professional$/);
      expect(diagnostics.classifyShareOrigin(professionalSql)).toBe(
        'professional',
      );
    });
    it('recognizes the equivalent quoted alias strictly', () =>
      expect(
        diagnostics.classifyShareOrigin(
          professionalSql.replace(/OF professional$/, 'OF "professional"'),
        ),
      ).toBe('professional'));
    it('recognizes actual availability lock without confusing its table with professional', () => {
      expect(availabilitySql).toMatch(/FOR SHARE$/);
      expect(diagnostics.classifyShareOrigin(availabilitySql)).toBe(
        'availability',
      );
    });
    it.each(['availability', '"availability"'])(
      'recognizes availability OF %s',
      (alias) =>
        expect(
          diagnostics.classifyShareOrigin(availabilitySql + ' OF ' + alias),
        ).toBe('availability'),
    );
    it.each([
      'unknown',
      '"unknown"',
      'availability',
      '"Professional"',
      'professional, availability',
      '"professional',
      'professional"',
      'public.professional',
      'professional NOWAIT',
    ])('rejects unexpected OF identifier %s', (alias) =>
      expect(
        diagnostics.classifyShareOrigin(
          professionalSql.replace(/OF professional$/, 'OF ' + alias),
        ),
      ).toBe('unknown'),
    );
    it('rejects known table with unknown FROM alias even if OF matches', () =>
      expect(
        diagnostics.classifyShareOrigin(
          professionalSql.replaceAll('professional', 'unexpected'),
        ),
      ).toBe('unknown'));
    it('rejects wrong table, wrong schema, and mismatched table-to-alias pair', () => {
      expect(
        diagnostics.classifyShareOrigin(
          professionalSql.replace('"profesionales"', '"patients"'),
        ),
      ).toBe('unknown');
      expect(
        diagnostics.classifyShareOrigin(
          professionalSql
            .replace('FROM "profesionales"', 'FROM "private"."profesionales"')
            .replace('FROM "public".', 'FROM "private".'),
        ),
      ).toBe('unknown');
      expect(
        diagnostics.classifyShareOrigin(
          professionalSql.replace('"profesionales"', '"availabilities"'),
        ),
      ).toBe('unknown');
    });
    it.each(['same', 'opposite', 'cancel', 'reschedule'] as const)(
      'preserves exact counts and connections for %s',
      async (kind) => {
        let pid = 10;
        const t = target();
        const source = {
          createQueryRunner: () => {
            const own = ++pid;
            return {
              query: jest.fn((sql: string) =>
                Promise.resolve(
                  sql.includes('pg_backend_pid()')
                    ? [{ pid: own, database: t.database, username: t.username }]
                    : [],
                ),
              ),
            };
          },
        } as unknown as DataSource;
        const p = probe(source, undefined, false);
        try {
          const first = source.createQueryRunner(),
            second = source.createQueryRunner();
          await first.query(professionalSql);
          await second.query(professionalSql);
          if (kind === 'reschedule') await second.query(availabilitySql);
          diagnostics.assertConcurrentShares(kind, p.state, [11, 12]);
          expect(p.state.shares).toBe(kind === 'reschedule' ? 3 : 2);
          expect(p.state.shareOrigins).toEqual({
            professional: 2,
            availability: kind === 'reschedule' ? 1 : 0,
            process: 0,
            unknown: 0,
          });
          p.state.shareSessions[0].pid = 99;
          expect(() =>
            diagnostics.assertConcurrentShares(kind, p.state, [11, 12]),
          ).toThrow();
        } finally {
          p.abort();
          p.restore();
        }
      },
    );
    it('retains all 22 cases including the five pending concurrency/blocking cases', () => {
      const cases = name === 'V1' ? ATTENDANCE_CASES : ATTENDANCE_V2_CASES;
      expect(cases).toHaveLength(22);
      for (const scenario of [
        'DOUBLE_SAME',
        'DOUBLE_OPPOSITE',
        'VS_CANCEL',
        'VS_RESCHEDULE',
        'BLOCKING_STATUSES',
      ])
        expect(cases).toContain(scenario);
      const source = readFileSync(
        join(
          __dirname,
          name === 'V1'
            ? 'appointments-attendance.postgres.e2e-spec.ts'
            : 'appointments-attendance-v2.postgres.e2e-spec.ts',
        ),
        'utf8',
      );
      expect(source).toContain(
        'assertConcurrentShares(kind, p.state, [first, second])',
      );
      expect(source).toContain('observeBlocking');
      expect(source).toContain('rollbackTransaction');
      expect(source).toContain('23P01');
      expect(source).toContain('refuseStoppedCase(stopped, record)');
    });
  },
);
