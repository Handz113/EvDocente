import { PoolClient } from 'pg';
import pool from '../config/db';

export type DbQueryable = PoolClient | typeof pool;

export type DiasHitoRecordatorio = 7 | 3 | 0;

export type TipoEnvioRecordatorio =
  | 'RECORDATORIO_7D'
  | 'RECORDATORIO_3D'
  | 'RECORDATORIO_0D';

export interface CicloConHitoRecordatorio {
  id_ciclo: number;
  nombre: string;
  fecha_inicio_eval: string;
  fecha_cierre_eval: string;
  fecha_cierre_formateada: string;
  fecha_hoy: string;
  dias_restantes: number;
  es_hito: boolean;
  dias_antes_cierre: DiasHitoRecordatorio | null;
  tipo_envio: TipoEnvioRecordatorio | null;
}

export interface AlumnoConPendientes {
  id_usuario: number;
  nombre: string;
  correo_institucional: string;
  materias_pendientes: number;
}

export const DEFAULT_APP_TIMEZONE = 'America/Mexico_City';

const MAPA_HITO_A_TIPO: Record<DiasHitoRecordatorio, TipoEnvioRecordatorio> = {
  7: 'RECORDATORIO_7D',
  3: 'RECORDATORIO_3D',
  0: 'RECORDATORIO_0D',
};

/**
 * Resuelve la zona horaria institucional (APP_TIMEZONE) con respaldo seguro a America/Mexico_City.
 * Valida que sea un identificador IANA válido para evitar errores en PostgreSQL AT TIME ZONE.
 */
export function obtenerAppTimezone(): string {
  const raw = process.env.APP_TIMEZONE?.trim();
  const candidato = raw || DEFAULT_APP_TIMEZONE;
  try {
    Intl.DateTimeFormat('es-MX', { timeZone: candidato });
    return candidato;
  } catch {
    console.warn(
      `[PERIODO] APP_TIMEZONE inválida ("${candidato}"), usando respaldo "${DEFAULT_APP_TIMEZONE}".`
    );
    return DEFAULT_APP_TIMEZONE;
  }
}

export const APP_TIMEZONE = obtenerAppTimezone();

function esDiasHitoRecordatorio(valor: number): valor is DiasHitoRecordatorio {
  return valor === 7 || valor === 3 || valor === 0;
}

/**
 * Revisa si el periodo de evaluación del ciclo está abierto hoy en APP_TIMEZONE (SEG-20).
 * Devuelve null si el ciclo está activo y la fecha local en APP_TIMEZONE está entre
 * fecha_inicio_eval y fecha_cierre_eval (ambas incluidas). Si no, devuelve el motivo en español.
 */
export const motivoPeriodoCerrado = async (
  db: DbQueryable,
  idCiclo: number
): Promise<string | null> => {
  const timezone = obtenerAppTimezone();
  const { rows } = await db.query(
    `SELECT nombre,
            activo,
            (NOW() AT TIME ZONE $2)::date < fecha_inicio_eval AS antes_de_abrir,
            (NOW() AT TIME ZONE $2)::date > fecha_cierre_eval AS despues_de_cerrar,
            to_char(fecha_inicio_eval, 'DD/MM/YYYY') AS inicio,
            to_char(fecha_cierre_eval, 'DD/MM/YYYY') AS cierre
     FROM CicloEscolar
     WHERE id_ciclo = $1`,
    [idCiclo, timezone]
  );

  const ciclo = rows[0];
  if (!ciclo) return 'El ciclo escolar de esta evaluación no existe.';

  const nombre = String(ciclo.nombre ?? '').trim();
  const etiqueta = /^ciclo\b/i.test(nombre) ? nombre : `Ciclo ${nombre}`;

  if (!ciclo.activo) {
    return `El ${etiqueta} no está activo, por lo que no se pueden registrar evaluaciones.`;
  }
  if (ciclo.antes_de_abrir) {
    return `El periodo de evaluación del ${etiqueta} abre el ${ciclo.inicio}.`;
  }
  if (ciclo.despues_de_cerrar) {
    return `El periodo de evaluación del ${etiqueta} cerró el ${ciclo.cierre}.`;
  }
  return null;
};

/**
 * Consulta el ciclo escolar activo con fecha_cierre_eval definida, calcula los días restantes
 * respecto a la fecha actual en APP_TIMEZONE y determina si hoy corresponde a un hito {7, 3, 0}.
 */
export const obtenerCicloConHitoRecordatorio = async (
  db: DbQueryable
): Promise<CicloConHitoRecordatorio | null> => {
  const timezone = obtenerAppTimezone();
  const { rows } = await db.query(
    `SELECT id_ciclo,
            nombre,
            to_char(fecha_inicio_eval, 'YYYY-MM-DD') AS fecha_inicio_eval,
            to_char(fecha_cierre_eval, 'YYYY-MM-DD') AS fecha_cierre_eval,
            to_char(fecha_cierre_eval, 'DD/MM/YYYY') AS fecha_cierre_formateada,
            to_char((NOW() AT TIME ZONE $1)::date, 'YYYY-MM-DD') AS fecha_hoy,
            (fecha_cierre_eval - (NOW() AT TIME ZONE $1)::date)::int AS dias_restantes
     FROM CicloEscolar
     WHERE activo = TRUE
       AND fecha_cierre_eval IS NOT NULL
     ORDER BY id_ciclo DESC
     LIMIT 1`,
    [timezone]
  );

  const fila = rows[0];
  if (!fila) return null;

  const diasRestantes = Number(fila.dias_restantes);
  const esHito = esDiasHitoRecordatorio(diasRestantes);

  return {
    id_ciclo: Number(fila.id_ciclo),
    nombre: String(fila.nombre ?? '').trim(),
    fecha_inicio_eval: String(fila.fecha_inicio_eval),
    fecha_cierre_eval: String(fila.fecha_cierre_eval),
    fecha_cierre_formateada: String(fila.fecha_cierre_formateada),
    fecha_hoy: String(fila.fecha_hoy),
    dias_restantes: diasRestantes,
    es_hito: esHito,
    dias_antes_cierre: esHito ? diasRestantes : null,
    tipo_envio: esHito ? MAPA_HITO_A_TIPO[diasRestantes] : null,
  };
};

/**
 * Devuelve 1 fila por cada alumno activo (u.activo = TRUE) que tiene al menos 1 inscripción
 * en el ciclo escolar indicado sin registro correspondiente en Evaluacion.
 *
 * Anonimato garantizado: solo verifica existencia en Evaluacion mediante LEFT JOIN y
 * e.id_evaluacion IS NULL. Nunca lee promedio, comentarios, fecha ni la tabla Respuesta.
 */
export const obtenerAlumnosConPendientes = async (
  db: DbQueryable,
  idCiclo: number
): Promise<AlumnoConPendientes[]> => {
  const { rows } = await db.query(
    `SELECT u.id_usuario,
            CASE
              WHEN NULLIF(TRIM(u.numero_cuenta), '') IS NOT NULL
                THEN 'Estudiante ' || TRIM(u.numero_cuenta)
              ELSE 'Estudiante'
            END AS nombre,
            TRIM(u.correo_institucional) AS correo_institucional,
            COUNT(i.id_inscripcion)::int AS materias_pendientes
     FROM Inscripcion i
     INNER JOIN Alumno a ON a.id_alumno = i.id_alumno
     INNER JOIN Usuario u ON u.id_usuario = a.id_usuario
     INNER JOIN CRN c ON c.id_crn = i.id_crn
     LEFT JOIN Evaluacion e
       ON e.id_alumno = i.id_alumno
      AND e.id_crn = i.id_crn
     WHERE c.id_ciclo = $1
       AND u.activo = TRUE
       AND NULLIF(TRIM(u.correo_institucional), '') IS NOT NULL
       AND e.id_evaluacion IS NULL
     GROUP BY u.id_usuario, u.numero_cuenta, u.correo_institucional
     HAVING COUNT(i.id_inscripcion) > 0
     ORDER BY u.id_usuario ASC`,
    [idCiclo]
  );

  return rows.map((row) => ({
    id_usuario: Number(row.id_usuario),
    nombre: String(row.nombre),
    correo_institucional: String(row.correo_institucional),
    materias_pendientes: Number(row.materias_pendientes),
  }));
};
