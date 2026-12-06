import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type {
  AuthorizedTherapeuticProcess,
  PatientAccess,
} from '../../application/ports/patient-access';
import { AppointmentException } from '../../domain/exceptions/appointment.exception';
import { TherapeuticProcessOrmEntity } from '../../../therapeutic-processes/infrastructure/persistence/therapeutic-process.orm-entity';
import { PatientAccessFactory } from './patient-access.factory';

interface ProcessCandidate {
  therapeuticProcessId: unknown;
  patientId: unknown;
  professionalId: unknown;
  stateId: unknown;
}

// No se registra en AppointmentsModule hasta completar migracion y pruebas reales.
@Injectable()
export class TypeOrmPatientAccessFactory extends PatientAccessFactory {
  create(manager: EntityManager): PatientAccess {
    return {
      resolveForBooking: async (
        patientId: number,
        professionalId: number,
      ): Promise<AuthorizedTherapeuticProcess | null> => {
        const requireTransaction = () => {
          if (!manager.queryRunner?.isTransactionActive)
            throw new AppointmentException(
              'persistence',
              'No se pudo verificar el proceso terapéutico',
            );
        };
        requireTransaction();
        if (
          !Number.isSafeInteger(patientId) ||
          patientId <= 0 ||
          !Number.isSafeInteger(professionalId) ||
          professionalId <= 0
        )
          throw new AppointmentException(
            'invalid',
            'Identidad de reserva inválida',
          );

        const rows = await manager
          .getRepository(TherapeuticProcessOrmEntity)
          .createQueryBuilder('process')
          .select('process.idProcesoTerapeutico', 'therapeuticProcessId')
          .addSelect('process.idPaciente', 'patientId')
          .addSelect('process.idProfesional', 'professionalId')
          .addSelect('process.idEstadoProcesoTerapeutico', 'stateId')
          .where('process.idPaciente = :patientId', { patientId })
          .andWhere('process.idProfesional = :professionalId', {
            professionalId,
          })
          // Activo = 1 esta definido por la migracion del catalogo y su indice.
          .andWhere('process.idEstadoProcesoTerapeutico = :activeState', {
            activeState: 1,
          })
          .orderBy('process.idProcesoTerapeutico', 'ASC')
          .limit(2)
          .setLock('pessimistic_read', undefined, ['process'])
          .getRawMany<ProcessCandidate>();

        requireTransaction();
        if (rows.length === 0) return null;
        if (rows.length !== 1)
          throw new AppointmentException(
            'process-conflict',
            'No se pudo determinar un proceso terapéutico disponible',
          );
        const row = rows[0];
        // READ COMMITTED reevalua el predicado al adquirir la fila tras una espera.
        // Se valida tambien el resultado recibido despues de esperar el bloqueo.
        if ([2, 3, 4].includes(row.stateId as number)) return null;
        if (
          !Number.isSafeInteger(row.therapeuticProcessId) ||
          (row.therapeuticProcessId as number) <= 0 ||
          row.patientId !== patientId ||
          row.professionalId !== professionalId ||
          row.stateId !== 1
        )
          throw new AppointmentException(
            'process-conflict',
            'No se pudo determinar un proceso terapéutico disponible',
          );
        return Object.freeze({
          therapeuticProcessId: row.therapeuticProcessId as number,
          patientId,
          professionalId,
        });
      },
    };
  }
}
