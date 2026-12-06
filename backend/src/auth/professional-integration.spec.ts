import type { Server } from 'node:http';
import {
  Global,
  INestApplication,
  Module,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { DataSource, type EntityManager } from 'typeorm';
import request from 'supertest';
import { AuthModule } from './auth.module';
import { AvailabilityModule } from '../modules/availabilities/availability.module';
import { AppointmentsModule } from '../modules/appointments/appointments.module';
import { Clock } from '../modules/appointments/application/ports/clock';
import { Profesional } from '../profesionales/entities/profesional.entity';
import { AvailabilityOrmEntity } from '../modules/availabilities/infrastructure/persistence/availability.orm-entity';
import { AppointmentOrmEntity } from '../modules/appointments/infrastructure/persistence/appointment.orm-entity';
import { DayOfWeek } from '../modules/availabilities/domain/enums/day-of-week.enum';
import { PatientAccessFactory } from '../modules/appointments/infrastructure/transactions/patient-access.factory';
import { TypeOrmPatientAccessFactory } from '../modules/appointments/infrastructure/transactions/typeorm-patient-access.factory';
import { TherapeuticProcessOrmEntity } from '../modules/therapeutic-processes/infrastructure/persistence/therapeutic-process.orm-entity';

interface Candidate {
  therapeuticProcessId: number;
  patientId: number;
  professionalId: number;
  stateId: number;
}
let processRows: Candidate[] = [];
let processParameters: Record<string, number> = {};
interface ProcessBuilder {
  select: jest.Mock;
  addSelect: jest.Mock;
  where: jest.Mock;
  andWhere: jest.Mock;
  orderBy: jest.Mock;
  limit: jest.Mock;
  setLock: jest.Mock;
  getRawMany: jest.Mock<Promise<Candidate[]>, []>;
  getRawOne: jest.Mock;
}
const processBuilder: ProcessBuilder = {
  select: jest.fn().mockReturnThis(),
  addSelect: jest.fn().mockReturnThis(),
  where: jest.fn((_sql: string, parameters: Record<string, number>) => {
    processParameters = { ...parameters };
    return processBuilder;
  }),
  andWhere: jest.fn((_sql: string, parameters: Record<string, number>) => {
    Object.assign(processParameters, parameters);
    return processBuilder;
  }),
  orderBy: jest.fn().mockReturnThis(),
  limit: jest.fn().mockReturnThis(),
  setLock: jest.fn().mockReturnThis(),
  getRawOne: jest.fn(),
  getRawMany: jest.fn(() =>
    Promise.resolve(
      processRows.filter(
        (row) =>
          row.patientId === processParameters.patientId &&
          row.professionalId === processParameters.professionalId &&
          row.stateId === processParameters.activeState,
      ),
    ),
  ),
};
const processRepository = { createQueryBuilder: () => processBuilder };
const professionalBuilder = {
  select: jest.fn().mockReturnThis(),
  where: jest.fn().mockReturnThis(),
  setLock: jest.fn().mockReturnThis(),
  getOne: jest.fn(),
};
const professionalRepository = {
  findOne: jest.fn(),
  createQueryBuilder: () => professionalBuilder,
};
const builder = {
  where: jest.fn().mockReturnThis(),
  andWhere: jest.fn().mockReturnThis(),
  orderBy: jest.fn().mockReturnThis(),
  setLock: jest.fn().mockReturnThis(),
  getMany: jest.fn().mockResolvedValue([]),
};
const availabilityRepository = {
  find: jest.fn(),
  create: (value: Partial<AvailabilityOrmEntity>) => value,
  save: jest.fn(),
  createQueryBuilder: () => builder,
};
let cancellationRow: AppointmentOrmEntity;
let cancellationParameters: Record<string, number> = {};
const cancellationRead: {
  addSelect: jest.Mock;
  where: jest.Mock;
  setLock: jest.Mock;
  getOne: jest.Mock<Promise<AppointmentOrmEntity | null>, []>;
} = {
  addSelect: jest.fn().mockReturnThis(),
  where: jest.fn((_sql: string, parameters: Record<string, number>) => {
    cancellationParameters = parameters;
    return cancellationRead;
  }),
  setLock: jest.fn().mockReturnThis(),
  getOne: jest.fn<Promise<AppointmentOrmEntity | null>, []>(),
};
const cancellationUpdate = {
  update: jest.fn().mockReturnThis(),
  set: jest
    .fn<
      unknown,
      [{ status: AppointmentOrmEntity['status']; updatedAt: () => string }]
    >()
    .mockReturnThis(),
  where: jest.fn().mockReturnThis(),
  returning: jest.fn().mockReturnThis(),
  execute: jest.fn(),
};
const appointmentRepository = {
  get manager(): { queryRunner: { isTransactionActive: boolean } } {
    return manager;
  },
  find: jest.fn(),
  save: jest.fn(),
  createQueryBuilder: (alias?: string) =>
    alias ? cancellationRead : cancellationUpdate,
};
function getRepository(entity: unknown) {
  if (entity === TherapeuticProcessOrmEntity) return processRepository;
  if (entity === Profesional) return professionalRepository;
  if (entity === AvailabilityOrmEntity) return availabilityRepository;
  if (entity === AppointmentOrmEntity) return appointmentRepository;
  return {};
}
const manager = { getRepository, queryRunner: { isTransactionActive: true } };
const testDataSource = {
  options: { type: 'postgres' },
  entityMetadatas: [],
  getRepository,
  transaction: jest.fn(),
};
@Global()
@Module({
  providers: [{ provide: DataSource, useValue: testDataSource }],
  exports: [DataSource],
})
class TestPersistenceModule {}

// Se usan los modulos, resolver y guards reales, con persistencia simulada y sin .env.
describe('Professional integration across scheduling modules', () => {
  let app: INestApplication<Server>;
  let jwt: JwtService;
  const body = {
    dayOfWeek: 'MONDAY',
    startTime: '09:00',
    endTime: '10:00',
    duration: 30,
    validFrom: '2026-10-19',
    validUntil: '2026-10-26',
  };
  const row = Object.assign(new AvailabilityOrmEntity(), {
    id: 11,
    professionalId: 42,
    dayOfWeek: DayOfWeek.MONDAY,
    startTime: '09:00:00',
    endTime: '10:00:00',
    duration: 30,
    validFrom: '2026-10-19',
    validUntil: '2026-10-26',
  });
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [
        TestPersistenceModule,
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          ignoreEnvVars: true,
          load: [
            () => ({ JWT_SECRET: 'professional-integration-test-only-secret' }),
          ],
        }),
        AuthModule,
        AvailabilityModule,
        AppointmentsModule,
      ],
    })
      .overrideProvider(Clock)
      .useValue({ now: () => new Date('2026-10-18T12:00:00Z') })
      .compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    jwt = module.get(JwtService);
  });
  beforeEach(() => {
    jest.clearAllMocks();
    processParameters = {};
    processBuilder.getRawOne.mockImplementation(() => {
      const candidate = processRows.find(
        (row) =>
          row.therapeuticProcessId === processParameters.id &&
          row.patientId === processParameters.patientId &&
          row.professionalId === processParameters.professionalId &&
          row.stateId === processParameters.active,
      );
      return Promise.resolve(
        candidate
          ? {
              id: candidate.therapeuticProcessId,
              patientId: candidate.patientId,
              professionalId: candidate.professionalId,
              state: candidate.stateId,
            }
          : undefined,
      );
    });
    processRows = [
      {
        therapeuticProcessId: 31,
        patientId: 25,
        professionalId: 42,
        stateId: 1,
      },
    ];
    manager.queryRunner.isTransactionActive = true;
    cancellationParameters = {};
    cancellationRow = Object.assign(new AppointmentOrmEntity(), {
      id: 3,
      professionalId: 42,
      patientId: 25,
      therapeuticProcessId: 31,
      date: '2026-10-19',
      startTime: '09:00:00',
      endTime: '09:30:00',
      status: 'RESERVED',
      rescheduledFromId: 1,
      createdAt: new Date('2026-10-01T10:00Z'),
      updatedAt: new Date('2026-10-01T10:00Z'),
      createdByUserId: 7,
    });
    cancellationRead.getOne.mockImplementation(() =>
      Promise.resolve(
        cancellationRow.id === cancellationParameters.id &&
          cancellationRow.professionalId ===
            cancellationParameters.professionalId
          ? { ...cancellationRow }
          : null,
      ),
    );
    cancellationUpdate.execute.mockImplementation(() => {
      const change = cancellationUpdate.set.mock.calls.at(-1)?.[0];
      if (!change) throw new Error('UPDATE_SET_MISSING');
      cancellationRow.status = change.status;
      cancellationRow.updatedAt = new Date('2026-10-18T12:00Z');
      return Promise.resolve({
        affected: 1,
        raw: [{ updated_at: cancellationRow.updatedAt }],
      });
    });
    appointmentRepository.save.mockImplementation(
      (value: Partial<AppointmentOrmEntity>) =>
        Promise.resolve({ ...value, id: 77 }),
    );
    professionalBuilder.getOne.mockResolvedValue({
      idProfesional: 42,
      fechaBaja: null,
    });
    professionalRepository.findOne.mockResolvedValue({
      idProfesional: 42,
      fechaBaja: null,
    });
    availabilityRepository.find.mockResolvedValue([]);
    availabilityRepository.save.mockImplementation(
      (value: Partial<AvailabilityOrmEntity>) =>
        Promise.resolve({ ...value, id: 11 }),
    );
    appointmentRepository.find.mockResolvedValue([]);
    testDataSource.transaction.mockImplementation(
      (_level: string, work: (manager: EntityManager) => Promise<unknown>) =>
        work(manager as unknown as EntityManager),
    );
  });
  afterAll(async () => {
    await app?.close();
  });
  const token = (userId = 7, role = 'PROFESIONAL') =>
    jwt.sign({ sub: userId, rol: role });

  const reschedule = (id: string | number = 3) =>
    request(app.getHttpServer()).patch('/appointments/' + id + '/reschedule');
  const newTime = { date: '2026-10-19', startTime: '09:30' };
  it('reschedules with real modules, guards, service and adapter but simulated persistence', async () => {
    cancellationRow.createdByUserId = 5;
    const before = { ...cancellationRow };
    availabilityRepository.find.mockResolvedValue([row]);
    const response = await reschedule()
      .auth(token(), { type: 'bearer' })
      .send(newTime)
      .expect(200);
    expect(response.body).toEqual({
      originalAppointmentId: 3,
      appointment: {
        id: 77,
        patientId: 25,
        date: '2026-10-19',
        startTime: '09:30',
        endTime: '10:00',
        status: 'RESERVED',
      },
    });
    expect(cancellationRow).toEqual({
      ...before,
      status: 'RESCHEDULED',
      updatedAt: new Date('2026-10-18T12:00Z'),
    });
    expect(appointmentRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        professionalId: 42,
        patientId: 25,
        therapeuticProcessId: 31,
        rescheduledFromId: 3,
        createdByUserId: 7,
        status: 'RESERVED',
      }),
    );
    await reschedule()
      .auth(token(), { type: 'bearer' })
      .send(newTime)
      .expect(409);
    expect(appointmentRepository.save).toHaveBeenCalledTimes(1);
  });
  it.each(['missing', 'invalid', 'expired'])(
    'rejects %s rescheduling JWT',
    async (kind) => {
      const req = reschedule();
      if (kind !== 'missing')
        req.auth(
          kind === 'expired'
            ? jwt.sign({ sub: 7, rol: 'PROFESIONAL' }, { expiresIn: -1 })
            : 'invalid',
          { type: 'bearer' },
        );
      await req.send(newTime).expect(401);
      expect(testDataSource.transaction).not.toHaveBeenCalled();
    },
  );
  it('rejects rescheduling by administrative role', async () => {
    await reschedule()
      .auth(token(7, 'ADMINISTRADOR'), { type: 'bearer' })
      .send(newTime)
      .expect(403);
    expect(testDataSource.transaction).not.toHaveBeenCalled();
  });
  it.each([null, { idProfesional: 42, fechaBaja: new Date() }])(
    'rejects unresolved professional for rescheduling %#',
    async (professional) => {
      professionalRepository.findOne.mockResolvedValue(professional);
      await reschedule()
        .auth(token(), { type: 'bearer' })
        .send(newTime)
        .expect(403);
      expect(testDataSource.transaction).not.toHaveBeenCalled();
    },
  );
  it('revalidates professional inside the rescheduling transaction', async () => {
    professionalBuilder.getOne.mockResolvedValue({
      idProfesional: 42,
      fechaBaja: new Date(),
    });
    await reschedule()
      .auth(token(), { type: 'bearer' })
      .send(newTime)
      .expect(403);
    expect(cancellationUpdate.execute).not.toHaveBeenCalled();
  });
  it.each(['0', '-1', '1e2', '1.5', 'bad', '9007199254740992'])(
    'rejects rescheduling ID %s',
    async (id) => {
      await reschedule(id)
        .auth(token(), { type: 'bearer' })
        .send(newTime)
        .expect(400);
      expect(testDataSource.transaction).not.toHaveBeenCalled();
    },
  );
  it.each([
    'patientId',
    'professionalId',
    'therapeuticProcessId',
    'status',
    'duration',
    'endTime',
    'createdByUserId',
    'createdAt',
    'updatedAt',
    'rescheduledFromId',
    'rescheduled_from_id',
  ])('rejects rescheduling client field %s', async (key) => {
    await reschedule()
      .auth(token(), { type: 'bearer' })
      .send({ ...newTime, [key]: 7 })
      .expect(400);
    expect(testDataSource.transaction).not.toHaveBeenCalled();
  });
  it.each([
    {},
    { date: '2026-02-30', startTime: '09:30' },
    { date: '2026-10-19', startTime: '24:00' },
  ])('rejects invalid rescheduling body %p', async (value) => {
    await reschedule()
      .auth(token(), { type: 'bearer' })
      .send(value)
      .expect(400);
    expect(testDataSource.transaction).not.toHaveBeenCalled();
  });
  it('returns identical generic rescheduling 404 for foreign and absent originals', async () => {
    const missing = await reschedule(999)
      .auth(token(), { type: 'bearer' })
      .send(newTime)
      .expect(404);
    cancellationRow.professionalId = 99;
    const foreign = await reschedule()
      .auth(token(), { type: 'bearer' })
      .send(newTime)
      .expect(404);
    expect(missing.body).toEqual(foreign.body);
    expect(processBuilder.getRawOne).not.toHaveBeenCalled();
  });
  it.each(['CANCELLED', 'ATTENDED', 'NOT_ATTENDED', 'RESCHEDULED'])(
    'rejects rescheduling state %s',
    async (status) => {
      cancellationRow.status = status as AppointmentOrmEntity['status'];
      await reschedule()
        .auth(token(), { type: 'bearer' })
        .send(newTime)
        .expect(409);
      expect(appointmentRepository.save).not.toHaveBeenCalled();
    },
  );
  it('rejects the original interval', async () => {
    await reschedule()
      .auth(token(), { type: 'bearer' })
      .send({ ...newTime, startTime: '09:00' })
      .expect(409);
    expect(cancellationUpdate.execute).not.toHaveBeenCalled();
  });
  it('rejects historical NULL and never reassigns a process', async () => {
    cancellationRow.therapeuticProcessId = null;
    await reschedule()
      .auth(token(), { type: 'bearer' })
      .send(newTime)
      .expect(409);
    expect(processBuilder.getRawOne).not.toHaveBeenCalled();
  });
  it.each([2, 3, 4])(
    'rejects closed original process state %s',
    async (state) => {
      processRows[0].stateId = state;
      await reschedule()
        .auth(token(), { type: 'bearer' })
        .send(newTime)
        .expect(409);
      expect(cancellationUpdate.execute).not.toHaveBeenCalled();
    },
  );
  it('rejects a different active process instead of moving the appointment to it', async () => {
    processRows[0].therapeuticProcessId = 99;
    await reschedule()
      .auth(token(), { type: 'bearer' })
      .send(newTime)
      .expect(409);
    expect(cancellationUpdate.execute).not.toHaveBeenCalled();
  });
  it('rejects duration mismatch without changing original', async () => {
    availabilityRepository.find.mockResolvedValue([{ ...row, duration: 15 }]);
    await reschedule()
      .auth(token(), { type: 'bearer' })
      .send(newTime)
      .expect(409);
    expect(cancellationUpdate.execute).not.toHaveBeenCalled();
  });

  it.each(['null', '[]'])(
    'rejects non-object JSON rescheduling body %s',
    async (body) => {
      await reschedule()
        .auth(token(), { type: 'bearer' })
        .set('Content-Type', 'application/json')
        .send(body)
        .expect(400);
      expect(testDataSource.transaction).not.toHaveBeenCalled();
    },
  );
  const cancellation = (id: string | number = 3) =>
    request(app.getHttpServer()).patch(`/appointments/${id}/cancel`);
  it('cancels with actual guards, service, transaction adapter and repository mapping', async () => {
    const before = { ...cancellationRow };
    const response = await cancellation()
      .auth(token(), { type: 'bearer' })
      .send({})
      .expect(200);
    expect(response.body).toEqual({
      id: 3,
      patientId: 25,
      date: '2026-10-19',
      startTime: '09:00',
      endTime: '09:30',
      status: 'CANCELLED',
    });
    expect(cancellationRow).toEqual({
      ...before,
      status: 'CANCELLED',
      updatedAt: new Date('2026-10-18T12:00Z'),
    });
    expect(cancellationRead.setLock).toHaveBeenCalledWith(
      'pessimistic_write',
      undefined,
      ['appointment'],
    );
    expect(processBuilder.getRawMany).not.toHaveBeenCalled();
    expect(availabilityRepository.find).not.toHaveBeenCalled();
  });
  it('does not write audit twice when cancelling repeatedly', async () => {
    await cancellation().auth(token(), { type: 'bearer' }).expect(200);
    const updated = cancellationRow.updatedAt;
    await cancellation().auth(token(), { type: 'bearer' }).expect(200);
    expect(cancellationUpdate.execute).toHaveBeenCalledTimes(1);
    expect(cancellationRow.updatedAt).toBe(updated);
  });
  it.each([null, 31])(
    'cancels existing own process %s without requiring an active process',
    async (process) => {
      cancellationRow.therapeuticProcessId = process;
      processRows = [];
      await cancellation().auth(token(), { type: 'bearer' }).expect(200);
      expect(cancellationRow.therapeuticProcessId).toBe(process);
      expect(processBuilder.getRawMany).not.toHaveBeenCalled();
    },
  );
  it('uses an identical generic 404 for foreign and missing appointments', async () => {
    const foreign = await cancellation(999)
      .auth(token(), { type: 'bearer' })
      .expect(404);
    cancellationRow.professionalId = 99;
    const missing = await cancellation()
      .auth(token(), { type: 'bearer' })
      .expect(404);
    expect(foreign.body).toEqual(missing.body);
    expect(missing.body).toEqual({
      statusCode: 404,
      message: 'Turno no encontrado o no disponible',
    });
    expect(cancellationUpdate.execute).not.toHaveBeenCalled();
  });
  it.each(['ATTENDED', 'NOT_ATTENDED', 'RESCHEDULED'])(
    'rejects cancellation state %s',
    async (status) => {
      cancellationRow.status = status as AppointmentOrmEntity['status'];
      await cancellation().auth(token(), { type: 'bearer' }).expect(409);
      expect(cancellationUpdate.execute).not.toHaveBeenCalled();
    },
  );
  it('rejects a past un-cancelled appointment', async () => {
    cancellationRow.date = '2026-10-17';
    await cancellation().auth(token(), { type: 'bearer' }).expect(409);
    expect(cancellationUpdate.execute).not.toHaveBeenCalled();
  });
  it.each(['0', '-1', '1.2', '1e2', 'not-an-id', '9007199254740992'])(
    'rejects cancellation ID %s',
    async (id) => {
      await cancellation(id).auth(token(), { type: 'bearer' }).expect(400);
      expect(testDataSource.transaction).not.toHaveBeenCalled();
    },
  );
  it.each([
    'status',
    'professionalId',
    'patientId',
    'therapeuticProcessId',
    'createdByUserId',
    'reason',
  ])('rejects cancellation body field %s', async (key) => {
    await cancellation()
      .auth(token(), { type: 'bearer' })
      .send({ [key]: 'untrusted' })
      .expect(400);
    expect(testDataSource.transaction).not.toHaveBeenCalled();
  });
  it('rejects nonempty unparsed text instead of silently ignoring its body', async () => {
    await cancellation()
      .auth(token(), { type: 'bearer' })
      .set('Content-Type', 'text/plain')
      .send('untrusted')
      .expect(400);
    expect(testDataSource.transaction).not.toHaveBeenCalled();
  });
  it.each(['missing', 'invalid', 'expired'])(
    'rejects %s cancellation JWT',
    async (kind) => {
      const req = cancellation();
      if (kind !== 'missing')
        req.auth(
          kind === 'expired'
            ? jwt.sign({ sub: 7, rol: 'PROFESIONAL' }, { expiresIn: -1 })
            : 'invalid',
          { type: 'bearer' },
        );
      await req.expect(401);
      expect(testDataSource.transaction).not.toHaveBeenCalled();
    },
  );
  it('rejects administrative role without implicit agenda permission', async () => {
    await cancellation()
      .auth(token(7, 'ADMINISTRADOR'), { type: 'bearer' })
      .expect(403);
    expect(testDataSource.transaction).not.toHaveBeenCalled();
  });
  it.each([null, { idProfesional: 42, fechaBaja: new Date() }])(
    'rejects unresolved cancellation professional %p',
    async (professional) => {
      professionalRepository.findOne.mockResolvedValue(professional);
      await cancellation().auth(token(), { type: 'bearer' }).expect(403);
      expect(testDataSource.transaction).not.toHaveBeenCalled();
    },
  );
  it('revalidates professional deactivation inside the cancellation transaction', async () => {
    professionalBuilder.getOne.mockResolvedValue({
      idProfesional: 42,
      fechaBaja: new Date(),
    });
    await cancellation().auth(token(), { type: 'bearer' }).expect(403);
    expect(cancellationRead.getOne).not.toHaveBeenCalled();
    expect(cancellationUpdate.execute).not.toHaveBeenCalled();
  });
  it('sanitizes cancellation persistence errors over HTTP', async () => {
    cancellationUpdate.execute.mockRejectedValueOnce(
      new Error('private SQL and data'),
    );
    const response = await cancellation()
      .auth(token(), { type: 'bearer' })
      .expect(503);
    expect(response.body).toEqual({
      statusCode: 503,
      message: 'No se pudo cancelar el turno. Intente nuevamente',
    });
  });
  it('resolves once from user 7 to professional 42 when registering availability', async () => {
    const response = await request(app.getHttpServer())
      .post('/availabilities')
      .auth(token(), { type: 'bearer' })
      .send(body)
      .expect(201);
    expect((response.body as { professionalId: number }).professionalId).toBe(
      42,
    );
    expect(professionalRepository.findOne).toHaveBeenCalledTimes(1);
    expect(professionalRepository.findOne).toHaveBeenCalledWith(
      expect.objectContaining({ where: { usuario: { idUsuario: 7 } } }),
    );
    expect(availabilityRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({ professionalId: 42 }),
    );
  });
  it('uses the same resolved owner for free slots without patient information', async () => {
    availabilityRepository.find.mockResolvedValue([row]);
    const response = await request(app.getHttpServer())
      .get('/appointments/free-slots')
      .auth(token(), { type: 'bearer' })
      .query({ date: '2026-10-19' })
      .expect(200);
    expect(response.body).toEqual({
      date: '2026-10-19',
      slots: [
        { startTime: '09:00', endTime: '09:30', duration: 30 },
        { startTime: '09:30', endTime: '10:00', duration: 30 },
      ],
    });
    expect(professionalRepository.findOne).toHaveBeenCalledTimes(1);
    expect(availabilityRepository.find).toHaveBeenCalledWith({
      where: { professionalId: 42, dayOfWeek: 'MONDAY' },
    });
    expect(appointmentRepository.find).toHaveBeenCalledTimes(1);
    const [query] = appointmentRepository.find.mock.calls[0] as [
      { where: { professionalId: number; date: string } },
    ];
    expect(query.where).toMatchObject({
      professionalId: 42,
      date: '2026-10-19',
    });
  });
  it.each(['missing', 'inactive'])(
    'rejects a %s professional for all scheduling endpoints',
    async (state) => {
      professionalRepository.findOne.mockResolvedValue(
        state === 'missing'
          ? null
          : { idProfesional: 42, fechaBaja: new Date('2026-10-01') },
      );
      await request(app.getHttpServer())
        .post('/availabilities')
        .auth(token(), { type: 'bearer' })
        .send(body)
        .expect(403);
      await request(app.getHttpServer())
        .get('/appointments/free-slots')
        .auth(token(), { type: 'bearer' })
        .query({ date: '2026-10-19' })
        .expect(403);
      await request(app.getHttpServer())
        .post('/appointments')
        .auth(token(), { type: 'bearer' })
        .send({ patientId: 25, date: '2026-10-19', startTime: '09:00' })
        .expect(403);
      expect(testDataSource.transaction).not.toHaveBeenCalled();
      expect(availabilityRepository.save).not.toHaveBeenCalled();
    },
  );
  it('uses the real factory registered by AppointmentsModule without an override and persists server identity', async () => {
    expect(app.get(PatientAccessFactory)).toBeInstanceOf(
      TypeOrmPatientAccessFactory,
    );
    availabilityRepository.find.mockResolvedValue([row]);
    const response = await request(app.getHttpServer())
      .post('/appointments')
      .auth(token(), { type: 'bearer' })
      .send({ patientId: 25, date: '2026-10-19', startTime: '09:00' })
      .expect(201);
    expect(response.body).toEqual({
      id: 77,
      patientId: 25,
      date: '2026-10-19',
      startTime: '09:00',
      endTime: '09:30',
      status: 'RESERVED',
    });
    expect(appointmentRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        patientId: 25,
        professionalId: 42,
        createdByUserId: 7,
        therapeuticProcessId: 31,
      }),
    );
    expect(processParameters).toEqual({
      patientId: 25,
      professionalId: 42,
      activeState: 1,
    });
    expect(processBuilder.setLock).toHaveBeenCalledWith(
      'pessimistic_read',
      undefined,
      ['process'],
    );
    expect(testDataSource.transaction).toHaveBeenCalledTimes(1);
  });
  it.each(['missing', 'foreign', 'closed', 'no-active'] as const)(
    'returns the same generic 404 for %s with the real resolver',
    async (state) => {
      processRows =
        state === 'foreign'
          ? [
              {
                therapeuticProcessId: 32,
                patientId: 25,
                professionalId: 99,
                stateId: 1,
              },
            ]
          : state === 'closed'
            ? [
                {
                  therapeuticProcessId: 31,
                  patientId: 25,
                  professionalId: 42,
                  stateId: 3,
                },
              ]
            : [];
      const response = await request(app.getHttpServer())
        .post('/appointments')
        .auth(token(), { type: 'bearer' })
        .send({ patientId: 25, date: '2026-10-19', startTime: '09:00' })
        .expect(404);
      expect(response.body).toEqual({
        statusCode: 404,
        message: 'Paciente no encontrado o no disponible',
      });
      expect(appointmentRepository.save).not.toHaveBeenCalled();
    },
  );
  it('403 when the guard resolved an active professional but the transaction sees deactivation', async () => {
    professionalBuilder.getOne.mockResolvedValue({
      idProfesional: 42,
      fechaBaja: new Date('2026-11-01'),
    });
    const response = await request(app.getHttpServer())
      .post('/appointments')
      .auth(token(), { type: 'bearer' })
      .send({ patientId: 25, date: '2026-10-19', startTime: '09:00' })
      .expect(403);
    expect(response.body).toEqual({
      statusCode: 403,
      message: 'No tiene un profesional habilitado asociado',
    });
    expect(professionalRepository.findOne).toHaveBeenCalledTimes(1);
    expect(professionalBuilder.setLock).toHaveBeenCalledWith(
      'pessimistic_read',
      undefined,
      ['professional'],
    );
    expect(processBuilder.getRawMany).not.toHaveBeenCalled();
    expect(appointmentRepository.save).not.toHaveBeenCalled();
  });
  it('sanitizes a transactional process lookup error over HTTP', async () => {
    processBuilder.getRawMany.mockRejectedValueOnce(
      new Error('private SQL details'),
    );
    const response = await request(app.getHttpServer())
      .post('/appointments')
      .auth(token(), { type: 'bearer' })
      .send({ patientId: 25, date: '2026-10-19', startTime: '09:00' })
      .expect(503);
    expect(JSON.stringify(response.body)).not.toContain('private SQL');
    expect(appointmentRepository.save).not.toHaveBeenCalled();
  });
  it('rejects a client-supplied therapeutic process before booking', async () => {
    await request(app.getHttpServer())
      .post('/appointments')
      .auth(token(), { type: 'bearer' })
      .send({
        patientId: 25,
        therapeuticProcessId: 31,
        date: '2026-10-19',
        startTime: '09:00',
      })
      .expect(400);
    expect(appointmentRepository.save).not.toHaveBeenCalled();
  });
  it('does not allow a client to select another professional', async () => {
    await request(app.getHttpServer())
      .post('/availabilities')
      .auth(token(), { type: 'bearer' })
      .send({ ...body, professionalId: 99 })
      .expect(400);
    await request(app.getHttpServer())
      .get('/appointments/free-slots')
      .auth(token(), { type: 'bearer' })
      .query({ date: '2026-10-19', professionalId: 99 })
      .expect(400);
    expect(availabilityRepository.find).not.toHaveBeenCalled();
    expect(availabilityRepository.save).not.toHaveBeenCalled();
  });
  it('retains global JWT validation before reading professional persistence', async () => {
    await request(app.getHttpServer())
      .get('/appointments/free-slots')
      .expect(401);
    await request(app.getHttpServer())
      .get('/appointments/free-slots')
      .auth(jwt.sign({ sub: '7', rol: 'PROFESIONAL' }), { type: 'bearer' })
      .expect(401);
    expect(professionalRepository.findOne).not.toHaveBeenCalled();
  });
  it('retains the role guard before resolving a professional', async () => {
    await request(app.getHttpServer())
      .post('/availabilities')
      .auth(token(7, 'ADMINISTRADOR'), { type: 'bearer' })
      .send(body)
      .expect(403);
    expect(professionalRepository.findOne).not.toHaveBeenCalled();
  });
});
