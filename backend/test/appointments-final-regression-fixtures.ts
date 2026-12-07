import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
export interface Fixtures {
  user: number;
  professional: number;
  patient: number;
  process: number;
  specialty: number;
  availability: number;
}
export async function seed(source: DataSource): Promise<Fixtures> {
  const label = 'FINAL_' + randomUUID().replaceAll('-', '');
  return source.transaction('READ COMMITTED', async (m) => {
    await m.query(
      'LOCK TABLE public.appointments,public.availabilities,public.especialidades,public.evoluciones_clinicas,public.historias_clinicas,public.patients,public.procesos_terapeuticos,public.profesionales,public.usuarios IN SHARE ROW EXCLUSIVE MODE',
    );
    const [guard] = await m.query<{ empty: boolean; others: number }[]>(
      'SELECT NOT EXISTS(SELECT 1 FROM public.usuarios UNION ALL SELECT 1 FROM public.profesionales UNION ALL SELECT 1 FROM public.especialidades UNION ALL SELECT 1 FROM public.patients UNION ALL SELECT 1 FROM public.procesos_terapeuticos UNION ALL SELECT 1 FROM public.availabilities UNION ALL SELECT 1 FROM public.appointments UNION ALL SELECT 1 FROM public.historias_clinicas UNION ALL SELECT 1 FROM public.evoluciones_clinicas) AS empty,(SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()) AS others',
    );
    if (!guard.empty || guard.others !== 0)
      throw new Error('SEED_STATE_CHANGED');
    const [role] = await m.query<{ id: number }[]>(
      `SELECT "idRol" AS id FROM public.roles WHERE nombre='PROFESIONAL'`,
    );
    const [doc] = await m.query<{ id: number }[]>(
      `SELECT "idTipoDocumento" AS id FROM public.tipos_documento WHERE descripcion='DNI'`,
    );
    if (!role || !doc) throw new Error('CATALOGS_INVALID');
    const [u] = await m.query<{ id: number }[]>(
      'INSERT INTO public.usuarios(nombre,apellido,"correoElectronico",contrasena,"idRol") VALUES($1,$2,$3,$4,$5) RETURNING "idUsuario" AS id',
      [
        label,
        'Ficticio',
        label + '@example.invalid',
        'NOT_A_USABLE_LOGIN_PASSWORD',
        role.id,
      ],
    );
    const [s] = await m.query<{ id: number }[]>(
      'INSERT INTO public.especialidades(nombre,descripcion) VALUES($1,$2) RETURNING "idEspecialidad" AS id',
      [label, 'Fixture ficticio'],
    );
    const [p] = await m.query<{ id: number }[]>(
      'INSERT INTO public.profesionales("nroDNI",matricula,telefono,"descripcionProfesional","idUsuario","idTipoDocumento","idEspecialidad","fechaBaja") VALUES($1,$2,$3,$4,$5,$6,$7,NULL) RETURNING "idProfesional" AS id',
      [label, label, '000', 'Fixture ficticio', u.id, doc.id, s.id],
    );
    const [patient] = await m.query<{ id: number }[]>(
      'INSERT INTO public.patients(nombre,apellido,telefono,"correoElectronico","idTipoDocumento","numeroDocumento","fechaNacimiento",direccion,pareja) VALUES($1,$2,$3,$4,$5,$6,$7,$8,false) RETURNING "idPaciente" AS id',
      [
        label,
        'Ficticio',
        '000',
        label + '-patient@example.invalid',
        doc.id,
        label,
        '1990-01-01',
        'Fixture ficticio',
      ],
    );
    const [process] = await m.query<{ id: number }[]>(
      'INSERT INTO public.procesos_terapeuticos("idPaciente","idProfesional","idEstadoProcesoTerapeutico","fechaInicio") VALUES($1,$2,1,$3) RETURNING "idProcesoTerapeutico" AS id',
      [patient.id, p.id, '2029-01-01'],
    );
    const [availability] = await m.query<{ id: number }[]>(
      `INSERT INTO public.availabilities(professional_id,day_of_week,start_time,end_time,duration,valid_from,valid_until) VALUES($1,'MONDAY','09:00','10:00',30,'2030-01-01','2030-01-31') RETURNING id`,
      [p.id],
    );
    return {
      user: u.id,
      professional: p.id,
      patient: patient.id,
      process: process.id,
      specialty: s.id,
      availability: availability.id,
    };
  });
}
