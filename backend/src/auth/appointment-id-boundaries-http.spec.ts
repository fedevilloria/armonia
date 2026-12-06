import type { Server } from 'node:http';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RolesGuard } from './guards/roles.guard';
import { ProfessionalIdentityGuard } from './guards/professional-identity.guard';
import { ProfessionalIdentityResolver } from './professional-identity.resolver';
import { AppointmentController } from '../modules/appointments/presentation/controllers/appointment.controller';
import { CreateAppointmentService } from '../modules/appointments/application/services/create-appointment.service';
import { CancelAppointmentService } from '../modules/appointments/application/services/cancel-appointment.service';
import { RescheduleAppointmentService } from '../modules/appointments/application/services/reschedule-appointment.service';
import { RecordAppointmentAttendanceService } from '../modules/appointments/application/services/record-appointment-attendance.service';
import { GetFreeSlotsService } from '../modules/appointments/application/services/get-free-slots.service';
import { AppointmentException } from '../modules/appointments/domain/exceptions/appointment.exception';

describe('Appointment identifier HTTP boundaries without PostgreSQL', () => {
  let app: INestApplication<Server>, jwt: JwtService;
  const create = { execute: jest.fn() },
    cancel = { execute: jest.fn() },
    reschedule = { execute: jest.fn() },
    attendance = { execute: jest.fn() };
  const resolver = { resolve: jest.fn() };
  const actions = [
    { path: 'cancel', body: {}, service: cancel },
    {
      path: 'reschedule',
      body: { date: '2029-01-01', startTime: '09:00' },
      service: reschedule,
    },
    { path: 'attendance', body: { status: 'ATTENDED' }, service: attendance },
  ];
  const auth = () => 'Bearer ' + jwt.sign({ sub: 7, rol: 'PROFESIONAL' });
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [JwtModule.register({ secret: 'boundary-offline-test-secret' })],
      controllers: [AppointmentController],
      providers: [
        ProfessionalIdentityGuard,
        { provide: ProfessionalIdentityResolver, useValue: resolver },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: APP_GUARD, useClass: RolesGuard },
        { provide: CreateAppointmentService, useValue: create },
        { provide: CancelAppointmentService, useValue: cancel },
        { provide: RescheduleAppointmentService, useValue: reschedule },
        { provide: RecordAppointmentAttendanceService, useValue: attendance },
        { provide: GetFreeSlotsService, useValue: { execute: jest.fn() } },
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
    jest.resetAllMocks();
    resolver.resolve.mockResolvedValue(42);
    for (const service of [create, cancel, reschedule, attendance])
      service.execute.mockResolvedValue({ id: 1 });
  });
  const invalid = [
    '0',
    '-1',
    '+1',
    ' 1',
    '1 ',
    '1.5',
    '1e2',
    'text',
    '1\n',
    '\t1',
    '2147483648',
    '9007199254740991',
    '9999999999999999999999999',
  ];
  describe.each(actions)('$path', ({ path, body, service }) => {
    it.each(invalid)(
      'returns 400 before invoking service for %s',
      async (id) => {
        await request(app.getHttpServer())
          .patch('/appointments/' + encodeURIComponent(id) + '/' + path)
          .set('Authorization', auth())
          .send(body)
          .expect(400);
        expect(service.execute).not.toHaveBeenCalled();
      },
    );
    it.each(['1', '2147483647', '0001', '0002147483647'])(
      'accepts valid parameter %s',
      async (id) => {
        await request(app.getHttpServer())
          .patch('/appointments/' + id + '/' + path)
          .set('Authorization', auth())
          .send(body)
          .expect(200);
        const args: unknown[] = service.execute.mock.calls[0] as unknown[];
        expect(args[path === 'reschedule' ? 2 : 1]).toBe(Number(id));
      },
    );
    it('preserves the generic 404 for valid unavailable IDs', async () => {
      service.execute.mockRejectedValue(
        new AppointmentException(
          'appointment-not-found',
          'Turno no encontrado o no disponible',
        ),
      );
      const result = await request(app.getHttpServer())
        .patch('/appointments/2147483647/' + path)
        .set('Authorization', auth())
        .send(body)
        .expect(404);
      expect(result.body).toEqual({
        statusCode: 404,
        message: 'Turno no encontrado o no disponible',
      });
    });
    it('preserves forbidden-body rejection', async () => {
      await request(app.getHttpServer())
        .patch('/appointments/1/' + path)
        .set('Authorization', auth())
        .send({ ...body, patientId: 25 })
        .expect(400);
      expect(service.execute).not.toHaveBeenCalled();
    });
    it('preserves 401 and 403', async () => {
      const url = '/appointments/1/' + path;
      await request(app.getHttpServer()).patch(url).send(body).expect(401);
      await request(app.getHttpServer())
        .patch(url)
        .set('Authorization', 'Bearer invalid')
        .send(body)
        .expect(401);
      await request(app.getHttpServer())
        .patch(url)
        .set(
          'Authorization',
          'Bearer ' + jwt.sign({ sub: 7, rol: 'ADMINISTRADOR' }),
        )
        .send(body)
        .expect(403);
      resolver.resolve.mockResolvedValue(null);
      await request(app.getHttpServer())
        .patch(url)
        .set('Authorization', auth())
        .send(body)
        .expect(403);
      expect(service.execute).not.toHaveBeenCalled();
    });
  });
  it.each([0, -1, 1.5, 2147483648, Number.MAX_SAFE_INTEGER, '1', '2147483647'])(
    'rejects invalid patient %s before invoking service',
    async (patientId) => {
      await request(app.getHttpServer())
        .post('/appointments')
        .set('Authorization', auth())
        .send({ patientId, date: '2029-01-01', startTime: '09:00' })
        .expect(400);
      expect(create.execute).not.toHaveBeenCalled();
    },
  );
  it.each([1, 2147483647])('accepts valid patient %s', async (patientId) => {
    await request(app.getHttpServer())
      .post('/appointments')
      .set('Authorization', auth())
      .send({ patientId, date: '2029-01-01', startTime: '09:00' })
      .expect(201);
    expect(create.execute).toHaveBeenCalledWith(42, 7, {
      patientId,
      date: '2029-01-01',
      startTime: '09:00',
    });
  });
  it.each([
    ['occupied', 409],
    ['invalid', 400],
  ] as const)('preserves %s as HTTP %s', async (code, status) => {
    create.execute.mockRejectedValue(
      new AppointmentException(
        code,
        'El horario solicitado ya no est\u00e1 disponible',
      ),
    );
    await request(app.getHttpServer())
      .post('/appointments')
      .set('Authorization', auth())
      .send({ patientId: 1, date: '2029-01-01', startTime: '09:00' })
      .expect(status);
  });
});
