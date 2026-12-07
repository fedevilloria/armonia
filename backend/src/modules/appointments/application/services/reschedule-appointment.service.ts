import { isPostgresPositiveInteger } from '../../../../common/validation/postgres-integer';
import { Injectable } from '@nestjs/common';
import { Appointment } from '../../domain/entities/appointment.entity';
import { AppointmentStatus } from '../../domain/enums/appointment-status.enum';
import { AppointmentException } from '../../domain/exceptions/appointment.exception';
import {
  assertReschedulable,
  selectReschedulingSlot,
} from '../../domain/policies/rescheduling-policy';
import { blockingAppointmentStatuses } from '../../domain/policies/blocking-appointment-statuses';
import {
  buildSlots,
  civilDate,
  dayOfWeek,
  excludeOccupiedSlots,
} from '../../domain/services/slot-calculator';
import { isCivilDate } from '../../domain/value-objects/civil-date';
import { RescheduleAppointmentDto } from '../dto/reschedule-appointment.dto';
import { RescheduleAppointmentResponseDto } from '../dto/reschedule-appointment-response.dto';
import { Clock } from '../ports/clock';
import { RescheduleAppointmentTransaction } from '../ports/reschedule-appointment-transaction';

@Injectable()
export class RescheduleAppointmentService {
  constructor(
    private readonly transaction: RescheduleAppointmentTransaction,
    private readonly clock: Clock,
  ) {}
  async execute(
    professionalId: number,
    userId: number,
    appointmentId: number,
    dto: RescheduleAppointmentDto,
  ): Promise<RescheduleAppointmentResponseDto> {
    if (
      [professionalId, userId].some(
        (id) => !Number.isSafeInteger(id) || id <= 0,
      ) ||
      !isPostgresPositiveInteger(appointmentId) ||
      !isCivilDate(dto.date) ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(dto.startTime)
    )
      throw new AppointmentException(
        'invalid',
        'Los datos de reprogramaci\u00f3n no son v\u00e1lidos',
      );
    return this.transaction.run(
      professionalId,
      appointmentId,
      dto.date,
      async (context) => {
        const original = context.appointment;
        if (
          !original ||
          original.id !== appointmentId ||
          original.professionalId !== professionalId
        )
          throw new AppointmentException(
            'appointment-not-found',
            'Turno no encontrado o no disponible',
          );
        assertReschedulable(
          original,
          dto.date,
          dto.startTime,
          this.clock.now(),
        );
        await context.requireOriginalActiveProcess();
        const blocks = await context.availabilities.findByProfessionalAndDay(
          professionalId,
          dayOfWeek(dto.date),
        );
        const slot = selectReschedulingSlot(
          original,
          dto.startTime,
          buildSlots(professionalId, dto.date, blocks),
        );
        const date = new Date(dto.date + 'T00:00:00.000Z');
        const occupied = await context.appointments.findByProfessionalAndDate(
          professionalId,
          date,
          [...blockingAppointmentStatuses],
        );
        if (
          !excludeOccupiedSlots(
            professionalId,
            dto.date,
            [slot],
            occupied.filter((a) => a.id !== original.id),
          ).length
        )
          throw new AppointmentException(
            'occupied',
            'El horario solicitado ya no est\u00e1 disponible',
          );
        assertReschedulable(
          original,
          dto.date,
          dto.startTime,
          this.clock.now(),
        );
        await context.markRescheduled();
        const saved = await context.createReplacement(
          new Appointment(
            null,
            professionalId,
            original.patientId,
            date,
            slot.startTime,
            slot.endTime,
            AppointmentStatus.RESERVED,
            null,
            null,
            userId,
            original.therapeuticProcessId,
            original.id,
          ),
        );
        // Tambien verificar despues de posibles esperas del INSERT antes del COMMIT.
        assertReschedulable(
          original,
          dto.date,
          dto.startTime,
          this.clock.now(),
        );
        return {
          originalAppointmentId: original.id,
          appointment: {
            id: saved.id!,
            patientId: saved.patientId,
            date: civilDate(saved.date),
            startTime: saved.startTime,
            endTime: saved.endTime,
            status: saved.status,
          },
        };
      },
    );
  }
}
