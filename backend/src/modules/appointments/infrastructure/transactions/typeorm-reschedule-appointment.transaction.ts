import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  RescheduleAppointmentTransaction,
  RescheduleAppointmentContext,
} from '../../application/ports/reschedule-appointment-transaction';
import { Appointment } from '../../domain/entities/appointment.entity';
import { AppointmentException } from '../../domain/exceptions/appointment.exception';
import { dayOfWeek } from '../../domain/services/slot-calculator';
import { Profesional } from '../../../../profesionales/entities/profesional.entity';
import { AvailabilityOrmEntity } from '../../../availabilities/infrastructure/persistence/availability.orm-entity';
import { TypeOrmAvailabilityRepository } from '../../../availabilities/infrastructure/repositories/typeorm-availability.repository';
import { TherapeuticProcessOrmEntity } from '../../../therapeutic-processes/infrastructure/persistence/therapeutic-process.orm-entity';
import { AppointmentOrmEntity } from '../persistence/appointment.orm-entity';
import { TypeOrmAppointmentRepository } from '../repositories/typeorm-appointment.repository';
import { appointmentExclusionConstraint } from './typeorm-appointment.transaction';

@Injectable()
export class TypeOrmRescheduleAppointmentTransaction extends RescheduleAppointmentTransaction {
  constructor(private readonly source: DataSource) {
    super();
  }
  async run<T>(
    professionalId: number,
    appointmentId: number,
    date: string,
    work: (c: RescheduleAppointmentContext) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.source.transaction(
        'READ COMMITTED',
        async (manager) => {
          if (!manager.queryRunner?.isTransactionActive)
            throw new AppointmentException(
              'persistence',
              'No se pudo reprogramar el turno',
            );
          // Orden compartido: profesional -> original -> disponibilidades -> proceso.
          const professional = await manager
            .getRepository(Profesional)
            .createQueryBuilder('professional')
            .select(['professional.idProfesional', 'professional.fechaBaja'])
            .where('professional.idProfesional = :professionalId', {
              professionalId,
            })
            .setLock('pessimistic_read', undefined, ['professional'])
            .getOne();
          if (
            !professional ||
            professional.idProfesional !== professionalId ||
            professional.fechaBaja !== null
          )
            throw new AppointmentException(
              'professional-unavailable',
              'No tiene un profesional habilitado asociado',
            );
          const repository = new TypeOrmAppointmentRepository(
            manager.getRepository(AppointmentOrmEntity),
          );
          const original = await repository.findOwnedForReschedulingUpdate(
            appointmentId,
            professionalId,
          );
          if (original) {
            await manager
              .getRepository(AvailabilityOrmEntity)
              .createQueryBuilder('availability')
              .where('availability.professional_id = :professionalId', {
                professionalId,
              })
              .andWhere('availability.day_of_week = :day', {
                day: dayOfWeek(date),
              })
              .orderBy('availability.id', 'ASC')
              .setLock('pessimistic_read')
              .getMany();
          }
          let processVerified = false,
            marked: Appointment | undefined,
            created = false;
          const result = await work({
            appointment: original,
            appointments: repository,
            availabilities: new TypeOrmAvailabilityRepository(
              manager.getRepository(AvailabilityOrmEntity),
            ),
            requireOriginalActiveProcess: async () => {
              if (!original || original.therapeuticProcessId == null)
                throw new AppointmentException(
                  'process-conflict',
                  'El turno no admite reprogramaci\u00f3n',
                );
              const row = await manager
                .getRepository(TherapeuticProcessOrmEntity)
                .createQueryBuilder('process')
                .select('process.idProcesoTerapeutico', 'id')
                .addSelect('process.idPaciente', 'patientId')
                .addSelect('process.idProfesional', 'professionalId')
                .addSelect('process.idEstadoProcesoTerapeutico', 'state')
                .where('process.idProcesoTerapeutico = :id', {
                  id: original.therapeuticProcessId,
                })
                .andWhere('process.idPaciente = :patientId', {
                  patientId: original.patientId,
                })
                .andWhere('process.idProfesional = :professionalId', {
                  professionalId,
                })
                .andWhere('process.idEstadoProcesoTerapeutico = :active', {
                  active: 1,
                })
                .setLock('pessimistic_read', undefined, ['process'])
                .getRawOne<{
                  id: number;
                  patientId: number;
                  professionalId: number;
                  state: number;
                }>();
              if (
                !row ||
                row.id !== original.therapeuticProcessId ||
                row.patientId !== original.patientId ||
                row.professionalId !== professionalId ||
                row.state !== 1
              )
                throw new AppointmentException(
                  'process-conflict',
                  'El turno no admite reprogramaci\u00f3n',
                );
              processVerified = true;
            },
            markRescheduled: async () => {
              if (!original || !processVerified || marked)
                throw new AppointmentException(
                  'invalid-state',
                  'El turno no admite reprogramaci\u00f3n',
                );
              marked = await repository.markRescheduledLocked(original);
            },
            createReplacement: async (replacement) => {
              if (!marked || created)
                throw new AppointmentException(
                  'invalid-state',
                  'El turno no admite reprogramaci\u00f3n',
                );
              const saved = await repository.saveReplacement(
                replacement,
                marked,
              );
              created = true;
              return saved;
            },
          });
          if (!marked || !created)
            throw new AppointmentException(
              'persistence',
              'No se pudo completar la reprogramaci\u00f3n',
            );
          return result;
        },
      );
    } catch (error) {
      if (error instanceof AppointmentException) throw error;
      const failure = error as {
        code?: string;
        constraint?: string;
        driverError?: { code?: string; constraint?: string };
      };
      const driver = failure?.driverError ?? failure;
      if (
        driver?.code === '23P01' &&
        driver.constraint === appointmentExclusionConstraint
      )
        throw new AppointmentException(
          'occupied',
          'El horario solicitado ya no est\u00e1 disponible',
        );
      if (
        driver?.code === '23505' &&
        driver.constraint === 'UQ_appointments_rescheduled_from'
      )
        throw new AppointmentException(
          'invalid-state',
          'El turno ya fue reprogramado',
        );
      throw new AppointmentException(
        'persistence',
        'No se pudo reprogramar el turno. Intente nuevamente',
      );
    }
  }
}
