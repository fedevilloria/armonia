import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
export const scenarioNames = [
  'reserved',
  'confirmed',
  'occupied',
  'rollback_update',
  'rollback_insert',
  'double',
  'cancel_reschedule_first',
  'booking_race',
  'chain',
  'foreign',
  'null_process',
  'closed_process',
  'cancel_cancel_first',
  'booking_target_race',
  'booking_reschedule_wins',
] as const;
export type Scenario = (typeof scenarioNames)[number];
export function placement(name: Scenario) {
  const i = scenarioNames.indexOf(name);
  if (i < 0) throw new Error('UNKNOWN_FIXTURE');
  const minute = 9 * 60 + (i % 12) * 30;
  const fmt = (n: number) =>
    String(Math.floor(n / 60)).padStart(2, '0') +
    ':' +
    String(n % 60).padStart(2, '0');
  return {
    date: i < 12 ? '2030-01-07' : '2030-01-21',
    startTime: fmt(minute),
    endTime: fmt(minute + 30),
  };
}
export interface Fixtures {
  users: number[];
  professionals: number[];
  patients: number[];
  processes: number[];
  originals: Record<Scenario, number>;
  occupiedTarget: number;
  speciality: number;
  availabilities: number[];
}
export async function seedReschedulingFixtures(
  source: DataSource,
): Promise<Fixtures> {
  const label = randomUUID().replaceAll('-', '');
  return source.transaction('READ COMMITTED', async (manager) => {
    const [role] = await manager.query<{ id: number }[]>(
      'SELECT "idRol" AS id FROM public.roles WHERE nombre=\'PROFESIONAL\'',
    );
    const [admin] = await manager.query<{ id: number }[]>(
      'SELECT "idRol" AS id FROM public.roles WHERE nombre=\'ADMINISTRADOR\'',
    );
    const [doc] = await manager.query<{ id: number }[]>(
      'SELECT "idTipoDocumento" AS id FROM public.tipos_documento WHERE descripcion=\'DNI\'',
    );
    if (!role || !admin || !doc) throw new Error('Catalogos HTTP incompletos');
    const users: number[] = [],
      professionals: number[] = [],
      patients: number[] = [],
      processes: number[] = [];
    const [speciality] = await manager.query<{ id: number }[]>(
      'INSERT INTO public.especialidades(nombre,descripcion) VALUES($1,$2) RETURNING "idEspecialidad" AS id',
      ['RESCHEDULE_' + label, 'Fixture ficticio RESCHEDULE'],
    );
    for (let i = 0; i < 3; i++) {
      const [user] = await manager.query<{ id: number }[]>(
        'INSERT INTO public.usuarios(nombre,apellido,"correoElectronico",contrasena,"idRol") VALUES($1,$2,$3,$4,$5) RETURNING "idUsuario" AS id',
        [
          'RESCHEDULE_FICTICIO',
          String(i),
          label + '-' + i + '@example.invalid',
          'NOT_A_USABLE_LOGIN_PASSWORD',
          i === 0 ? admin.id : role.id,
        ],
      );
      users.push(user.id);
    }
    for (const i of [1, 2]) {
      const [professional] = await manager.query<{ id: number }[]>(
        'INSERT INTO public.profesionales("nroDNI",matricula,telefono,"descripcionProfesional","idUsuario","idTipoDocumento","idEspecialidad","fechaBaja") VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING "idProfesional" AS id',
        [
          'RESCHEDULE_' + label + i,
          'RESCHEDULE_' + label + i,
          '000',
          'Fixture RESCHEDULE',
          users[i],
          doc.id,
          speciality.id,
          null,
        ],
      );
      professionals.push(professional.id);
    }
    for (let i = 0; i < 2; i++) {
      const [patient] = await manager.query<{ id: number }[]>(
        'INSERT INTO public.patients(nombre,apellido,telefono,"correoElectronico","idTipoDocumento","numeroDocumento","fechaNacimiento",direccion,pareja) VALUES($1,$2,$3,$4,$5,$6,$7,$8,false) RETURNING "idPaciente" AS id',
        [
          'RESCHEDULE_FICTICIO',
          String(i),
          '000',
          label + '-p' + i + '@example.invalid',
          doc.id,
          'RESCHEDULE_' + label + i,
          '1990-01-01',
          'Fixture RESCHEDULE',
        ],
      );
      patients.push(patient.id);
    }
    for (let i = 0; i < 2; i++) {
      const [process] = await manager.query<{ id: number }[]>(
        'INSERT INTO public.procesos_terapeuticos("idPaciente","idProfesional","idEstadoProcesoTerapeutico","fechaInicio") VALUES($1,$2,$3,$4) RETURNING "idProcesoTerapeutico" AS id',
        [patients[i], professionals[i === 1 ? 1 : 0], 1, '2029-01-01'],
      );
      processes.push(process.id);
    }
    const [availability] = await manager.query<{ id: number }[]>(
      "INSERT INTO public.availabilities(professional_id,day_of_week,start_time,end_time,duration,valid_from,valid_until) VALUES($1,'MONDAY','09:00','15:00',30,'2030-01-01','2030-01-31') RETURNING id",
      [professionals[0]],
    );

    const [longAvailability] = await manager.query<{ id: number }[]>(
      `INSERT INTO public.availabilities(professional_id,day_of_week,start_time,end_time,duration,valid_from,valid_until) VALUES($1,'TUESDAY','09:00','15:00',60,'2030-01-01','2030-01-31') RETURNING id`,
      [professionals[0]],
    );
    const ambiguityIds: number[] = [];
    for (const duration of [30, 60]) {
      const [row] = await manager.query<{ id: number }[]>(
        `INSERT INTO public.availabilities(professional_id,day_of_week,start_time,end_time,duration,valid_from,valid_until) VALUES($1,'WEDNESDAY','09:00','15:00',$2,'2030-01-01','2030-01-31') RETURNING id`,
        [professionals[0], duration],
      );
      ambiguityIds.push(row.id);
    }
    const [closed] = await manager.query<{ id: number }[]>(
      `INSERT INTO public.procesos_terapeuticos("idPaciente","idProfesional","idEstadoProcesoTerapeutico","fechaInicio","fechaFinalizacion") VALUES($1,$2,3,'2028-01-01','2028-12-31') RETURNING "idProcesoTerapeutico" AS id`,
      [patients[0], professionals[0]],
    );
    processes.push(closed.id);
    const originals = {} as Record<Scenario, number>;
    for (const name of scenarioNames) {
      const slot = placement(name),
        owner = name === 'foreign' ? 1 : 0;
      const [row] = await manager.query<{ id: number }[]>(
        `INSERT INTO public.appointments(professional_id,patient_id,therapeutic_process_id,date,start_time,end_time,status,created_by_user_id,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'2029-01-01T12:00Z','2029-01-01T12:00Z') RETURNING id`,
        [
          professionals[owner],
          patients[owner],
          name === 'null_process'
            ? null
            : name === 'closed_process'
              ? closed.id
              : processes[owner],
          slot.date,
          slot.startTime,
          slot.endTime,
          name === 'confirmed' ? 'CONFIRMED' : 'RESERVED',
          users[0],
        ],
      );
      originals[name] = row.id;
    }
    const [occupied] = await manager.query<{ id: number }[]>(
      `INSERT INTO public.appointments(professional_id,patient_id,therapeutic_process_id,date,start_time,end_time,created_by_user_id) VALUES($1,$2,$3,'2030-01-14','10:00','10:30',$4) RETURNING id`,
      [professionals[0], patients[0], processes[0], users[0]],
    );
    return {
      users,
      professionals,
      patients,
      processes,
      originals,
      occupiedTarget: occupied.id,
      speciality: speciality.id,
      availabilities: [availability.id, longAvailability.id, ...ambiguityIds],
    };
  });
}
