import { RecordAppointmentAttendanceService } from './application/services/record-appointment-attendance.service';
import { AttendanceAppointmentTransaction } from './application/ports/attendance-appointment-transaction';
import { TypeOrmAttendanceAppointmentTransaction } from './infrastructure/transactions/typeorm-attendance-appointment.transaction';
import { RescheduleAppointmentService } from './application/services/reschedule-appointment.service';
import { RescheduleAppointmentTransaction } from './application/ports/reschedule-appointment-transaction';
import { TypeOrmRescheduleAppointmentTransaction } from './infrastructure/transactions/typeorm-reschedule-appointment.transaction';
import { CreateAppointmentService } from './application/services/create-appointment.service';
import { AppointmentTransaction } from './application/ports/appointment-transaction';
import { Clock } from './application/ports/clock';
import { SystemClock } from './infrastructure/system-clock';
import { TypeOrmAppointmentTransaction } from './infrastructure/transactions/typeorm-appointment.transaction';
import { PatientAccessFactory } from './infrastructure/transactions/patient-access.factory';
import { TypeOrmPatientAccessFactory } from './infrastructure/transactions/typeorm-patient-access.factory';
import { AuthModule } from '../../auth/auth.module';
import { AvailabilityModule } from '../availabilities/availability.module';
import { GetFreeSlotsService } from './application/services/get-free-slots.service';
import { AppointmentController } from './presentation/controllers/appointment.controller';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { APPOINTMENT_REPOSITORY } from './domain/repositories/appointment.repository';
import { AppointmentOrmEntity } from './infrastructure/persistence/appointment.orm-entity';
import { TypeOrmAppointmentRepository } from './infrastructure/repositories/typeorm-appointment.repository';
import { CancelAppointmentService } from './application/services/cancel-appointment.service';
import { CancelAppointmentTransaction } from './application/ports/cancel-appointment-transaction';
import { TypeOrmCancelAppointmentTransaction } from './infrastructure/transactions/typeorm-cancel-appointment.transaction';

@Module({
  imports: [
    AuthModule,
    AvailabilityModule,
    TypeOrmModule.forFeature([AppointmentOrmEntity]),
  ],
  controllers: [AppointmentController],
  providers: [
    GetFreeSlotsService,
    CreateAppointmentService,
    CancelAppointmentService,
    RecordAppointmentAttendanceService,
    {
      provide: AttendanceAppointmentTransaction,
      useClass: TypeOrmAttendanceAppointmentTransaction,
    },
    RescheduleAppointmentService,
    {
      provide: RescheduleAppointmentTransaction,
      useClass: TypeOrmRescheduleAppointmentTransaction,
    },
    {
      provide: CancelAppointmentTransaction,
      useClass: TypeOrmCancelAppointmentTransaction,
    },
    { provide: Clock, useClass: SystemClock },
    {
      provide: AppointmentTransaction,
      useClass: TypeOrmAppointmentTransaction,
    },
    {
      provide: PatientAccessFactory,
      useClass: TypeOrmPatientAccessFactory,
    },
    { provide: APPOINTMENT_REPOSITORY, useClass: TypeOrmAppointmentRepository },
  ],
  exports: [APPOINTMENT_REPOSITORY],
})
export class AppointmentsModule {}
