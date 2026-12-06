import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
export interface Fixtures {
  users: number[];
  professionals: number[];
  patients: number[];
  processes: number[];
  appointments: number[];
  speciality: number;
  availability: number;
}
export async function seedAttendanceFixtures(
  source: DataSource,
): Promise<Fixtures> {
  const label = randomUUID().replaceAll('-', '');
  return source.transaction('READ COMMITTED', async (manager) => {
    await manager.query(
      'LOCK TABLE public.appointments,public.availabilities,public.especialidades,public.evoluciones_clinicas,public.historias_clinicas,public.patients,public.procesos_terapeuticos,public.profesionales,public.usuarios IN SHARE ROW EXCLUSIVE MODE',
    );
    const [guard] = await manager.query<{ empty: boolean; others: number }[]>(
      'SELECT NOT EXISTS(SELECT 1 FROM public.usuarios UNION ALL SELECT 1 FROM public.profesionales UNION ALL SELECT 1 FROM public.especialidades UNION ALL SELECT 1 FROM public.patients UNION ALL SELECT 1 FROM public.procesos_terapeuticos UNION ALL SELECT 1 FROM public.availabilities UNION ALL SELECT 1 FROM public.appointments UNION ALL SELECT 1 FROM public.historias_clinicas UNION ALL SELECT 1 FROM public.evoluciones_clinicas) AS empty,(SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()) AS others',
    );
    if (!guard?.empty || guard.others !== 0)
      throw new Error('SEED_STATE_CHANGED_NO_RETRY');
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
      ['ATTENDANCE_V3_' + label, 'Fixture ficticio ATTENDANCE'],
    );
    for (let i = 0; i < 3; i++) {
      const [user] = await manager.query<{ id: number }[]>(
        'INSERT INTO public.usuarios(nombre,apellido,"correoElectronico",contrasena,"idRol") VALUES($1,$2,$3,$4,$5) RETURNING "idUsuario" AS id',
        [
          'ATTENDANCE_V3_FICTICIO',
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
          'ATTENDANCE_V3_' + label + i,
          'ATTENDANCE_V3_' + label + i,
          '000',
          'Fixture ATTENDANCE',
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
          'ATTENDANCE_V3_FICTICIO',
          String(i),
          '000',
          label + '-p' + i + '@example.invalid',
          doc.id,
          'ATTENDANCE_V3_' + label + i,
          '1990-01-01',
          'Fixture ATTENDANCE',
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
      "INSERT INTO public.availabilities(professional_id,day_of_week,start_time,end_time,duration,valid_from,valid_until) VALUES($1,'MONDAY','09:00','17:00',30,'2030-01-01','2030-01-31') RETURNING id",
      [professionals[0]],
    );
    const [closed] = await manager.query<{ id: number }[]>(
      `INSERT INTO public.procesos_terapeuticos("idPaciente","idProfesional","idEstadoProcesoTerapeutico","fechaInicio","fechaFinalizacion") VALUES($1,$2,2,'1999-01-01','2028-12-31') RETURNING "idProcesoTerapeutico" AS id`,
      [patients[0], professionals[0]],
    );
    processes.push(closed.id);
    const appointments: number[] = [];
    for (let i = 0; i < 16; i++) {
      const time = (n: number) =>
        String(9 + Math.floor(n / 2)).padStart(2, '0') +
        (n % 2 ? ':30' : ':00');
      const status =
        i === 6
          ? 'CANCELLED'
          : i === 7
            ? 'RESCHEDULED'
            : [1, 3, 5, 10, 12].includes(i)
              ? 'CONFIRMED'
              : 'RESERVED';
      const process =
        i === 3 ? null : i === 2 || i === 15 ? closed.id : processes[0];
      const [row] = await manager.query<{ id: number }[]>(
        `INSERT INTO public.appointments(professional_id,patient_id,therapeutic_process_id,date,start_time,end_time,status,created_by_user_id,created_at,updated_at,rescheduled_from_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'2029-01-01T12:00Z','2029-01-02T12:00Z',$9) RETURNING id`,
        [
          professionals[0],
          patients[0],
          process,
          i === 15 ? '2000-01-03' : '2030-01-07',
          time(i === 15 ? 0 : i),
          time(i === 15 ? 1 : i + 1),
          status,
          i === 3 ? null : users[1],
          i === 14 ? appointments[7] : null,
        ],
      );
      appointments.push(row.id);
    }
    return {
      users,
      professionals,
      patients,
      processes,
      appointments,
      speciality: speciality.id,
      availability: availability.id,
    };
  });
}
