import { DataSource, type EntityManager } from 'typeorm';
import { databaseEntities } from '../../../../database/entities';
import { TherapeuticProcessOrmEntity } from '../../../therapeutic-processes/infrastructure/persistence/therapeutic-process.orm-entity';
import { TypeOrmPatientAccessFactory } from './typeorm-patient-access.factory';

const active = {
  therapeuticProcessId: 31,
  patientId: 25,
  professionalId: 42,
  stateId: 1,
};

describe('Transactional therapeutic process resolution', () => {
  const builder = {
    select: jest.fn().mockReturnThis(),
    addSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    setLock: jest.fn().mockReturnThis(),
    getRawMany: jest.fn(),
  };
  const repository = { createQueryBuilder: jest.fn(() => builder) };
  const runner = { isTransactionActive: true };
  const manager = {
    queryRunner: runner,
    getRepository: jest.fn(() => repository),
  };
  const factory = new TypeOrmPatientAccessFactory();
  const access = factory.create(manager as unknown as EntityManager);
  beforeEach(() => {
    jest.clearAllMocks();
    runner.isTransactionActive = true;
    builder.getRawMany.mockResolvedValue([{ ...active }]);
  });

  it('returns only the minimal own active process and uses the supplied manager', async () => {
    const result = await access.resolveForBooking(25, 42);
    expect(result).toEqual({
      therapeuticProcessId: 31,
      patientId: 25,
      professionalId: 42,
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(manager.getRepository).toHaveBeenCalledWith(
      TherapeuticProcessOrmEntity,
    );
    expect(manager.getRepository).toHaveBeenCalledTimes(1);
    expect(builder.where).toHaveBeenCalledWith(
      'process.idPaciente = :patientId',
      { patientId: 25 },
    );
    expect(builder.andWhere).toHaveBeenCalledWith(
      'process.idProfesional = :professionalId',
      { professionalId: 42 },
    );
    expect(builder.andWhere).toHaveBeenCalledWith(
      'process.idEstadoProcesoTerapeutico = :activeState',
      { activeState: 1 },
    );
    expect(builder.limit).toHaveBeenCalledWith(2);
    expect(builder.setLock).toHaveBeenCalledWith(
      'pessimistic_read',
      undefined,
      ['process'],
    );
  });

  it.each([
    'foreign-patient',
    'missing-patient',
    'no-process',
    'closed-process',
  ])('returns the same unavailable result for %s', async () => {
    builder.getRawMany.mockResolvedValue([]);
    await expect(access.resolveForBooking(25, 42)).resolves.toBeNull();
  });

  it('keeps historical processes out of the candidate set', async () => {
    // El mock verifica el filtro construido; no reproduce la ejecucion de SQL.
    expect(await access.resolveForBooking(25, 42)).toMatchObject({
      therapeuticProcessId: 31,
    });
    expect(builder.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('idEstadoProcesoTerapeutico'),
      { activeState: 1 },
    );
  });

  it.each([2, 3, 4])(
    'revalidates closed state %s after a lock wait',
    async (stateId) => {
      let release!: (rows: (typeof active)[]) => void;
      builder.getRawMany.mockReturnValue(
        new Promise<(typeof active)[]>((resolve) => {
          release = resolve;
        }),
      );
      const result = access.resolveForBooking(25, 42);
      release([{ ...active, stateId }]);
      await expect(result).resolves.toBeNull();
    },
  );

  it('does not arbitrarily choose among multiple candidates', async () => {
    builder.getRawMany.mockResolvedValue([
      active,
      { ...active, therapeuticProcessId: 32 },
    ]);
    await expect(access.resolveForBooking(25, 42)).rejects.toMatchObject({
      code: 'process-conflict',
      message: 'No se pudo determinar un proceso terapéutico disponible',
    });
  });

  it.each([
    { therapeuticProcessId: 0 },
    { therapeuticProcessId: '31' },
    { patientId: 99 },
    { professionalId: 99 },
    { stateId: 9 },
  ])(
    'rejects inconsistent data %p without exposing identifiers',
    async (changes) => {
      builder.getRawMany.mockResolvedValue([{ ...active, ...changes }]);
      await expect(access.resolveForBooking(25, 42)).rejects.toMatchObject({
        code: 'process-conflict',
        message: 'No se pudo determinar un proceso terapéutico disponible',
      });
    },
  );

  it('rejects a manager without an active transaction', async () => {
    runner.isTransactionActive = false;
    await expect(access.resolveForBooking(25, 42)).rejects.toMatchObject({
      code: 'persistence',
    });
    expect(manager.getRepository).not.toHaveBeenCalled();
  });

  it('rechecks that the transaction remains active after awaiting the row', async () => {
    builder.getRawMany.mockImplementation(() => {
      runner.isTransactionActive = false;
      return Promise.resolve([active]);
    });
    await expect(access.resolveForBooking(25, 42)).rejects.toMatchObject({
      code: 'persistence',
    });
  });

  it.each([
    [0, 42],
    [25, 0],
    [1.5, 42],
  ])('rejects invalid input %s %s', async (patientId, professionalId) => {
    await expect(
      access.resolveForBooking(patientId, professionalId),
    ).rejects.toMatchObject({ code: 'invalid' });
    expect(manager.getRepository).not.toHaveBeenCalled();
  });
});

class ProcessMetadataSource extends DataSource {
  async inspect() {
    await this.buildMetadatas();
  }
}

describe('PostgreSQL lock query shape without a connection', () => {
  it('generates a scoped FOR SHARE query without joins, DISTINCT or skipped locks', async () => {
    const source = new ProcessMetadataSource({
      type: 'postgres',
      entities: databaseEntities,
      synchronize: false,
    });
    await source.inspect();
    const runner = source.createQueryRunner();
    // Solo generacion de SQL: no se inicia una transaccion ni se abre conexion.
    Object.defineProperty(runner, 'isTransactionActive', {
      value: true,
      writable: true,
      configurable: true,
    });
    const repository = runner.manager.getRepository(
      TherapeuticProcessOrmEntity,
    );
    const builder = repository.createQueryBuilder('process');
    jest.spyOn(repository, 'createQueryBuilder').mockReturnValue(builder);
    jest.spyOn(builder, 'getRawMany').mockResolvedValue([]);
    await new TypeOrmPatientAccessFactory()
      .create(runner.manager)
      .resolveForBooking(25, 42);
    const [sql, parameters] = builder.getQueryAndParameters();
    expect(sql).toContain('FOR SHARE');
    expect(sql).toContain('LIMIT 2');
    expect(sql).toContain('"idPaciente"');
    expect(sql).toContain('"idProfesional"');
    expect(sql).toContain('"idEstadoProcesoTerapeutico"');
    expect(sql).not.toMatch(/\bJOIN\b|\bDISTINCT\b|SKIP LOCKED|NOWAIT/);
    expect(parameters).toEqual([25, 42, 1]);
    expect(source.isInitialized).toBe(false);
    Object.defineProperty(runner, 'isTransactionActive', { value: false });
    await runner.release();
  });
});
