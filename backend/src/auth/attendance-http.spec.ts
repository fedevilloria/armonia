import type { Server } from 'node:http';
import {
  INestApplication,
  ValidationPipe,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RolesGuard } from './guards/roles.guard';
import { ProfessionalIdentityGuard } from './guards/professional-identity.guard';
import { ProfessionalIdentityResolver } from './professional-identity.resolver';
import { AppointmentController } from '../modules/appointments/presentation/controllers/appointment.controller';
import { RecordAppointmentAttendanceService } from '../modules/appointments/application/services/record-appointment-attendance.service';
import { CreateAppointmentService } from '../modules/appointments/application/services/create-appointment.service';
import { CancelAppointmentService } from '../modules/appointments/application/services/cancel-appointment.service';
import { RescheduleAppointmentService } from '../modules/appointments/application/services/reschedule-appointment.service';
import { GetFreeSlotsService } from '../modules/appointments/application/services/get-free-slots.service';
import {
  AttendanceAppointmentTransaction,
  AttendanceAppointmentContext,
} from '../modules/appointments/application/ports/attendance-appointment-transaction';
import { Clock } from '../modules/appointments/application/ports/clock';
import { Appointment } from '../modules/appointments/domain/entities/appointment.entity';
import { AppointmentStatus as S } from '../modules/appointments/domain/enums/appointment-status.enum';
import type { AttendanceStatus } from '../modules/appointments/domain/policies/attendance-policy';

describe('Attendance HTTP without PostgreSQL', () => {
  let app: INestApplication<Server>,
    jwt: JwtService,
    current: Appointment,
    now: Date;
  const resolver = { resolve: jest.fn() },
    record = jest.fn<Promise<Appointment>, [AttendanceStatus]>(),
    transaction = { run: jest.fn() };
  const make = (status: S = S.RESERVED) =>
    new Appointment(
      3,
      42,
      25,
      new Date('2026-10-19T00:00Z'),
      '09:00',
      '09:30',
      status,
      new Date('2026-01-01'),
      new Date('2026-01-02'),
      7,
      null,
      2,
    );
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [JwtModule.register({ secret: 'attendance-unit-test-secret' })],
      controllers: [AppointmentController],
      providers: [
        RecordAppointmentAttendanceService,
        { provide: AttendanceAppointmentTransaction, useValue: transaction },
        { provide: Clock, useValue: { now: () => now } },
        ProfessionalIdentityGuard,
        { provide: ProfessionalIdentityResolver, useValue: resolver },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: APP_GUARD, useClass: RolesGuard },
        ...[
          CreateAppointmentService,
          CancelAppointmentService,
          RescheduleAppointmentService,
          GetFreeSlotsService,
        ].map((provide) => ({ provide, useValue: { execute: jest.fn() } })),
      ],
    }).compile();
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
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    jest.clearAllMocks();
    current = make();
    now = new Date('2026-10-19T12:30:00Z');
    resolver.resolve.mockResolvedValue(42);
    record.mockImplementation((status) => {
      current = make(status);
      return Promise.resolve(current);
    });
    transaction.run.mockImplementation(
      (
        professional: number,
        id: number,
        work: (c: AttendanceAppointmentContext) => Promise<unknown>,
      ) =>
        work({
          appointment: id === 3 && professional === 42 ? current : null,
          endTime: '09:30:00',
          record,
        }),
    );
  });
  const token = (rol = 'PROFESIONAL') => jwt.sign({ sub: 7, rol });
  function patch(
    body: unknown = { status: S.ATTENDED },
    id = '3',
    auth = token(),
  ) {
    return request(app.getHttpServer())
      .patch('/appointments/' + id + '/attendance')
      .set('Authorization', 'Bearer ' + auth)
      .send(body as object);
  }
  it.each([S.ATTENDED, S.NOT_ATTENDED])('200 %s', async (status) => {
    const r = await patch({ status });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      id: 3,
      patientId: 25,
      date: '2026-10-19',
      startTime: '09:00',
      endTime: '09:30',
      status,
    });
    expect(resolver.resolve).toHaveBeenCalledWith(7);
    expect(transaction.run).toHaveBeenCalledWith(42, 3, expect.any(Function));
  });
  it('401 missing JWT', async () => {
    await request(app.getHttpServer())
      .patch('/appointments/3/attendance')
      .send({ status: S.ATTENDED })
      .expect(401);
    expect(transaction.run).not.toHaveBeenCalled();
  });
  it('401 invalid JWT', async () => {
    await patch(undefined, '3', 'invalid').expect(401);
  });
  it('403 wrong role', async () => {
    await patch(undefined, '3', token('ADMINISTRADOR')).expect(403);
    expect(transaction.run).not.toHaveBeenCalled();
  });
  it('403 unresolved or deactivated professional', async () => {
    resolver.resolve.mockResolvedValue(null);
    await patch().expect(403);
    expect(transaction.run).not.toHaveBeenCalled();
  });
  it('503 identity lookup failure sanitized', async () => {
    resolver.resolve.mockRejectedValue(
      new ServiceUnavailableException(
        'No se pudo verificar la identidad profesional',
      ),
    );
    const r = await patch();
    expect(r.status).toBe(503);
    expect(transaction.run).not.toHaveBeenCalled();
  });
  it.each(['0', '-1', '1.2', 'x', '9007199254740992'])(
    '400 invalid id %s',
    async (id) => {
      await patch(undefined, id).expect(400);
      expect(transaction.run).not.toHaveBeenCalled();
    },
  );
  it.each([
    {},
    { status: S.RESERVED },
    { status: S.CANCELLED },
    { status: 'attended' },
    { status: null },
    { status: [] },
    { status: 42 },
  ])('400 invalid body %p', async (body) => {
    await patch(body).expect(400);
    expect(transaction.run).not.toHaveBeenCalled();
  });
  it.each([
    'patientId',
    'professionalId',
    'therapeuticProcessId',
    'date',
    'startTime',
    'endTime',
    'rescheduledFromId',
    'createdAt',
    'createdByUserId',
    'updatedAt',
  ])('400 forbidden %s', async (key) => {
    await patch({ status: S.ATTENDED, [key]: 1 }).expect(400);
    expect(transaction.run).not.toHaveBeenCalled();
  });
  it('same 404 for missing and foreign', async () => {
    const missing = await patch(undefined, '99');
    resolver.resolve.mockResolvedValue(99);
    const foreign = await patch();
    expect(missing.status).toBe(404);
    expect(foreign.status).toBe(404);
    expect(missing.body).toEqual(foreign.body);
    expect(record).not.toHaveBeenCalled();
  });
  it('idempotence does not update', async () => {
    current = make(S.ATTENDED);
    const before = current;
    await patch().expect(200);
    expect(record).not.toHaveBeenCalled();
    expect(current).toBe(before);
  });
  it.each([S.NOT_ATTENDED, S.CANCELLED, S.RESCHEDULED])(
    '409 incompatible %s',
    async (status) => {
      current = make(status);
      await patch().expect(409);
      expect(record).not.toHaveBeenCalled();
    },
  );
  it('409 before end', async () => {
    now = new Date('2026-10-19T12:29:59.999Z');
    await patch().expect(409);
    expect(record).not.toHaveBeenCalled();
  });
});
