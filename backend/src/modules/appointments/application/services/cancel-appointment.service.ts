import { isPostgresPositiveInteger } from '../../../../common/validation/postgres-integer';
import { Injectable } from '@nestjs/common';
import { CancelAppointmentTransaction } from '../ports/cancel-appointment-transaction';
import { Clock } from '../ports/clock';
import { AppointmentResponseDto } from '../dto/appointment-response.dto';
import { AppointmentStatus } from '../../domain/enums/appointment-status.enum';
import { AppointmentException } from '../../domain/exceptions/appointment.exception';
import { civilDate } from '../../domain/services/slot-calculator';
import { isFutureStart } from '../../domain/services/center-time';

@Injectable()
export class CancelAppointmentService {
  constructor(
    private readonly transaction: CancelAppointmentTransaction,
    private readonly clock: Clock,
  ) {}

  async execute(
    professionalId: number,
    appointmentId: number,
  ): Promise<AppointmentResponseDto> {
    if (
      !Number.isSafeInteger(professionalId) ||
      professionalId <= 0 ||
      !isPostgresPositiveInteger(appointmentId)
    ) {
      throw new AppointmentException(
        'invalid',
        'Identificador de turno inválido',
      );
    }
    return this.transaction.run(
      professionalId,
      appointmentId,
      async (context) => {
        const appointment = context.appointment;
        if (
          !appointment ||
          appointment.id !== appointmentId ||
          appointment.professionalId !== professionalId
        ) {
          throw new AppointmentException(
            'appointment-not-found',
            'Turno no encontrado o no disponible',
          );
        }
        // La repeticion autorizada no cambia estado ni auditoria, aun en el pasado.
        let result = appointment;
        if (appointment.status !== AppointmentStatus.CANCELLED) {
          if (
            ![AppointmentStatus.RESERVED, AppointmentStatus.CONFIRMED].includes(
              appointment.status,
            ) ||
            !isFutureStart(
              civilDate(appointment.date),
              appointment.startTime,
              this.clock.now(),
            )
          ) {
            throw new AppointmentException(
              'invalid-state',
              'El turno no admite cancelación',
            );
          }
          result = await context.cancel();
        }
        return {
          id: result.id!,
          patientId: result.patientId,
          date: civilDate(result.date),
          startTime: result.startTime,
          endTime: result.endTime,
          status: result.status,
        };
      },
    );
  }
}
