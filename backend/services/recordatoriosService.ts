import { Request } from 'express';
import {
  schedule as programarCron,
  validate as validarExpresionCron,
  type ScheduledTask,
} from 'node-cron';
import pool from '../config/db';
import { AuthRequest } from '../middlewares/auth';
import { registrarAuditoria } from './auditoriaService';
import {
  enviarCorreoRecordatorio,
  esSmtpDryRun,
  obtenerDominiosBloqueados,
} from './mailer';
import {
  obtenerAlumnosConPendientes,
  obtenerAppTimezone,
  obtenerCicloConHitoRecordatorio,
  type TipoEnvioRecordatorio,
} from './periodoEvaluacion';

export type OrigenEjecucionRecordatorios = 'cron' | 'endpoint';
export type EstadoEnvioCorreo = 'PENDIENTE' | 'ENVIADO' | 'FALLIDO' | 'SIMULADO';

export interface ParametrosEjecutarLote {
  forzarDryRun?: boolean;
  origen: OrigenEjecucionRecordatorios;
  req?: Request | AuthRequest;
}

export interface ResultadoLoteRecordatorios {
  ejecutado: boolean;
  origen: OrigenEjecucionRecordatorios;
  dryRun: boolean;
  timezone: string;
  motivo: string;
  ciclo?: {
    id_ciclo: number;
    nombre: string;
    fecha_cierre_eval: string;
    dias_restantes: number;
    tipo_envio: TipoEnvioRecordatorio | null;
  };
  metricas: {
    topeDiario: number;
    enviadosPreviosHoy: number;
    alumnosPendientes: number;
    enviados: number;
    simulados: number;
    fallidos: number;
    omitidosPorIdempotencia: number;
    omitidosPorTope: number;
  };
}

export interface EstadoServicioRecordatorios {
  cronActivo: boolean;
  cronProgramadoEnProceso: boolean;
  expresionCron: string;
  dryRun: boolean;
  timezone: string;
  topeDiario: number;
  dominiosBloqueados: string[];
}

export interface FiltrosHistorialEnvios {
  idCiclo?: number;
  estado?: EstadoEnvioCorreo;
  tipoEnvio?: TipoEnvioRecordatorio;
  busqueda?: string;
  pagina?: number;
  limite?: number;
}

export interface RegistroHistorialEnvio {
  id_envio: number;
  id_ciclo: number;
  ciclo_nombre: string | null;
  id_usuario: number;
  numero_cuenta: string | null;
  correo_destino: string;
  tipo_envio: TipoEnvioRecordatorio;
  dias_antes_cierre: number;
  fecha_cierre_referencia: string;
  estado: EstadoEnvioCorreo;
  intentos: number;
  message_id: string | null;
  mensaje_error: string | null;
  fecha_envio: string;
}

export interface ResultadoHistorialEnvios {
  registros: RegistroHistorialEnvio[];
  total: number;
  pagina: number;
  limite: number;
  totalPaginas: number;
  resumen: {
    enviados: number;
    simulados: number;
    fallidos: number;
    pendientes: number;
  };
}

const DEFAULT_CRON_SCHEDULE = '0 8 * * *';
const DEFAULT_DAILY_REMINDER_CAP = 250;

// Llave determinística de advisory lock de PostgreSQL (namespace + key de 32 bits)
const ADVISORY_LOCK_NAMESPACE = 70511;
const ADVISORY_LOCK_KEY = 1;

let tareaCronActiva: ScheduledTask | null = null;

/**
 * Obtiene el tope diario de recordatorios (SMTP_DAILY_REMINDER_CAP, default 250).
 */
export function obtenerTopeDiarioRecordatorios(): number {
  const raw = process.env.SMTP_DAILY_REMINDER_CAP?.trim();
  if (!raw) return DEFAULT_DAILY_REMINDER_CAP;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 0) {
    return DEFAULT_DAILY_REMINDER_CAP;
  }
  return parsed;
}

/**
 * Devuelve el estado público de configuración del módulo de recordatorios
 * sin exponer contraseñas, tokens ni secretos.
 */
export function obtenerEstadoServicioRecordatorios(): EstadoServicioRecordatorios {
  return {
    cronActivo: process.env.ENABLE_REMINDER_CRON === 'true',
    cronProgramadoEnProceso: tareaCronActiva !== null,
    expresionCron: process.env.REMINDER_CRON_SCHEDULE?.trim() || DEFAULT_CRON_SCHEDULE,
    dryRun: esSmtpDryRun(),
    timezone: obtenerAppTimezone(),
    topeDiario: obtenerTopeDiarioRecordatorios(),
    dominiosBloqueados: obtenerDominiosBloqueados(),
  };
}

function sanitizarMensajeError(error: unknown): string {
  const texto = error instanceof Error ? error.message : String(error ?? 'Error desconocido');
  return texto.replace(/[\r\n]+/g, ' ').trim().slice(0, 1000) || 'Error desconocido';
}

/**
 * Orquesta un lote idempotente de recordatorios para el ciclo activo cuando hoy
 * (en APP_TIMEZONE) coincide con alguno de los hitos {7, 3, 0} días antes del cierre.
 *
 * Garantías:
 *  - Exclusión mutua distribuida con pg_try_advisory_lock en una conexión dedicada.
 *  - Idempotencia atómica con INSERT ... ON CONFLICT DO NOTHING RETURNING id_envio.
 *  - Tope diario SMTP_DAILY_REMINDER_CAP sobre envíos 'ENVIADO' del día actual.
 *  - Cero lectura de respuestas, promedios o comentarios de evaluación.
 *  - Un único registro agregado en BitacoraAuditoria al finalizar el lote.
 */
export async function ejecutarLoteRecordatorios({
  forzarDryRun = false,
  origen,
  req,
}: ParametrosEjecutarLote): Promise<ResultadoLoteRecordatorios> {
  const dryRun = esSmtpDryRun(forzarDryRun);
  const timezone = obtenerAppTimezone();
  const topeDiario = obtenerTopeDiarioRecordatorios();

  const metricas = {
    topeDiario,
    enviadosPreviosHoy: 0,
    alumnosPendientes: 0,
    enviados: 0,
    simulados: 0,
    fallidos: 0,
    omitidosPorIdempotencia: 0,
    omitidosPorTope: 0,
  };

  const lockClient = await pool.connect();
  let lockAdquirido = false;

  try {
    const lockRes = await lockClient.query<{ adquirido: boolean }>(
      'SELECT pg_try_advisory_lock($1, $2) AS adquirido',
      [ADVISORY_LOCK_NAMESPACE, ADVISORY_LOCK_KEY]
    );
    lockAdquirido = Boolean(lockRes.rows[0]?.adquirido);

    if (!lockAdquirido) {
      return {
        ejecutado: false,
        origen,
        dryRun,
        timezone,
        motivo: 'Ya existe un lote de recordatorios en ejecución concurrente.',
        metricas,
      };
    }

    const ciclo = await obtenerCicloConHitoRecordatorio(pool);
    if (!ciclo) {
      return {
        ejecutado: false,
        origen,
        dryRun,
        timezone,
        motivo: 'No existe un ciclo escolar activo con fecha de cierre configurada.',
        metricas,
      };
    }

    const resumenCiclo = {
      id_ciclo: ciclo.id_ciclo,
      nombre: ciclo.nombre,
      fecha_cierre_eval: ciclo.fecha_cierre_eval,
      dias_restantes: ciclo.dias_restantes,
      tipo_envio: ciclo.tipo_envio,
    };

    if (!ciclo.es_hito || !ciclo.tipo_envio || ciclo.dias_antes_cierre === null) {
      return {
        ejecutado: false,
        origen,
        dryRun,
        timezone,
        motivo: `El ciclo activo "${ciclo.nombre}" no corresponde a un hito de recordatorio ({7, 3, 0} días; faltan ${ciclo.dias_restantes} días para el cierre el ${ciclo.fecha_cierre_formateada}).`,
        ciclo: resumenCiclo,
        metricas,
      };
    }

    const conteoHoyRes = await pool.query<{ enviados_hoy: number }>(
      `SELECT COUNT(*)::int AS enviados_hoy
       FROM EnvioCorreo
       WHERE estado = 'ENVIADO'
         AND (fecha_envio AT TIME ZONE $1)::date = (NOW() AT TIME ZONE $1)::date`,
      [timezone]
    );
    metricas.enviadosPreviosHoy = Number(conteoHoyRes.rows[0]?.enviados_hoy ?? 0);

    const alumnosPendientes = await obtenerAlumnosConPendientes(pool, ciclo.id_ciclo);
    metricas.alumnosPendientes = alumnosPendientes.length;

    for (const alumno of alumnosPendientes) {
      const enviadosAcumuladosHoy =
        metricas.enviadosPreviosHoy + (dryRun ? metricas.simulados : metricas.enviados);

      if (enviadosAcumuladosHoy >= topeDiario) {
        metricas.omitidosPorTope += 1;
        continue;
      }

      const insercionRes = await pool.query<{ id_envio: number }>(
        `INSERT INTO EnvioCorreo (
           id_ciclo,
           id_usuario,
           correo_destino,
           tipo_envio,
           dias_antes_cierre,
           fecha_cierre_referencia,
           estado,
           intentos
         )
         VALUES ($1, $2, $3, $4, $5, $6::date, 'PENDIENTE', 1)
         ON CONFLICT (id_ciclo, id_usuario, tipo_envio, fecha_cierre_referencia)
         DO NOTHING
         RETURNING id_envio`,
        [
          ciclo.id_ciclo,
          alumno.id_usuario,
          alumno.correo_institucional,
          ciclo.tipo_envio,
          ciclo.dias_antes_cierre,
          ciclo.fecha_cierre_eval,
        ]
      );

      if (insercionRes.rowCount === 0 || !insercionRes.rows[0]) {
        metricas.omitidosPorIdempotencia += 1;
        continue;
      }

      const idEnvio = Number(insercionRes.rows[0].id_envio);

      try {
        const resultadoEnvio = await enviarCorreoRecordatorio({
          destinatario: alumno.correo_institucional,
          nombreAlumno: alumno.nombre,
          nombreCiclo: ciclo.nombre,
          materiasPendientes: alumno.materias_pendientes,
          diasRestantes: ciclo.dias_antes_cierre,
          fechaCierre: ciclo.fecha_cierre_formateada,
          forzarDryRun: dryRun,
        });

        const estadoFinal: EstadoEnvioCorreo = resultadoEnvio.simulado ? 'SIMULADO' : 'ENVIADO';

        await pool.query(
          `UPDATE EnvioCorreo
           SET estado = $1,
               message_id = $2,
               mensaje_error = NULL,
               fecha_envio = NOW()
           WHERE id_envio = $3`,
          [estadoFinal, resultadoEnvio.messageId.slice(0, 255), idEnvio]
        );

        if (resultadoEnvio.simulado) {
          metricas.simulados += 1;
        } else {
          metricas.enviados += 1;
        }
      } catch (errorEnvio) {
        const mensajeError = sanitizarMensajeError(errorEnvio);
        await pool.query(
          `UPDATE EnvioCorreo
           SET estado = 'FALLIDO',
               mensaje_error = $1,
               fecha_envio = NOW()
           WHERE id_envio = $2`,
          [mensajeError, idEnvio]
        );
        metricas.fallidos += 1;
        console.error(
          `[RECORDATORIOS] Fallo al enviar recordatorio (id_envio=${idEnvio}, id_usuario=${alumno.id_usuario}): ${mensajeError}`
        );
      }
    }

    const modoTexto = dryRun ? 'dry-run' : 'smtp';
    const detalleAuditoria =
      `Lote ${ciclo.tipo_envio} (${origen}, modo=${modoTexto}) para ${ciclo.nombre} ` +
      `(cierre ${ciclo.fecha_cierre_eval}): pendientes=${metricas.alumnosPendientes}, ` +
      `enviados=${metricas.enviados}, simulados=${metricas.simulados}, ` +
      `fallidos=${metricas.fallidos}, omitidos_duplicados=${metricas.omitidosPorIdempotencia}, ` +
      `omitidos_tope=${metricas.omitidosPorTope}, tope_diario=${metricas.topeDiario}.`;

    await registrarAuditoria({
      idUsuario: null,
      numeroCuenta: origen === 'cron' ? 'SISTEMA_CRON' : 'CRON_ENDPOINT',
      rol: 'Sistema',
      accion: 'ENVIO_RECORDATORIOS',
      entidad: 'EnvioCorreo',
      idEntidad: ciclo.id_ciclo,
      detalle: detalleAuditoria,
      req,
    });

    return {
      ejecutado: true,
      origen,
      dryRun,
      timezone,
      motivo: `Lote ${ciclo.tipo_envio} completado en modo ${modoTexto}.`,
      ciclo: resumenCiclo,
      metricas,
    };
  } finally {
    if (lockAdquirido) {
      try {
        await lockClient.query('SELECT pg_advisory_unlock($1, $2)', [
          ADVISORY_LOCK_NAMESPACE,
          ADVISORY_LOCK_KEY,
        ]);
      } catch (unlockError) {
        console.error(
          '[RECORDATORIOS] Error al liberar pg_advisory_unlock:',
          sanitizarMensajeError(unlockError)
        );
      }
    }
    lockClient.release();
  }
}

/**
 * Inicializa opcionalmente el cron interno de recordatorios usando node-cron.
 * Permanece 100% apagado por defecto mientras ENABLE_REMINDER_CRON !== 'true'.
 */
export function iniciarCronRecordatorios(): ScheduledTask | null {
  if (process.env.ENABLE_REMINDER_CRON !== 'true') {
    console.log('[RECORDATORIOS] Cron desactivado (ENABLE_REMINDER_CRON != true)');
    return null;
  }

  if (tareaCronActiva) {
    return tareaCronActiva;
  }

  const expresion = process.env.REMINDER_CRON_SCHEDULE?.trim() || DEFAULT_CRON_SCHEDULE;
  if (!validarExpresionCron(expresion)) {
    console.error(
      `[RECORDATORIOS] Expresión REMINDER_CRON_SCHEDULE inválida ("${expresion}"). El cron no fue iniciado.`
    );
    return null;
  }

  const timezone = obtenerAppTimezone();
  const modo = esSmtpDryRun() ? 'DRY-RUN' : 'SMTP REAL';

  tareaCronActiva = programarCron(
    expresion,
    async () => {
      try {
        const resultado = await ejecutarLoteRecordatorios({ origen: 'cron' });
        console.log(
          `[RECORDATORIOS] Ejecución cron finalizada (ejecutado=${resultado.ejecutado}): ${resultado.motivo}`
        );
      } catch (error) {
        console.error(
          '[RECORDATORIOS] Error no controlado en ejecución cron:',
          sanitizarMensajeError(error)
        );
      }
    },
    { timezone }
  );

  console.log(
    `[RECORDATORIOS] Cron programado (${expresion}, timezone=${timezone}, modo=${modo}).`
  );

  return tareaCronActiva;
}

/**
 * Consulta paginada del historial de EnvioCorreo con información de Usuario y CicloEscolar.
 */
export async function obtenerHistorialEnvios(
  filtros: FiltrosHistorialEnvios = {}
): Promise<ResultadoHistorialEnvios> {
  const pagina =
    Number.isInteger(filtros.pagina) && (filtros.pagina as number) >= 1
      ? (filtros.pagina as number)
      : 1;
  const limite =
    Number.isInteger(filtros.limite) && (filtros.limite as number) >= 1
      ? Math.min(filtros.limite as number, 100)
      : 25;
  const offset = (pagina - 1) * limite;

  const condiciones: string[] = [];
  const params: unknown[] = [];

  if (filtros.idCiclo !== undefined) {
    params.push(filtros.idCiclo);
    condiciones.push(`ec.id_ciclo = $${params.length}`);
  }

  if (filtros.estado) {
    params.push(filtros.estado);
    condiciones.push(`ec.estado = $${params.length}`);
  }

  if (filtros.tipoEnvio) {
    params.push(filtros.tipoEnvio);
    condiciones.push(`ec.tipo_envio = $${params.length}`);
  }

  if (filtros.busqueda) {
    params.push(`%${filtros.busqueda}%`);
    const idx = params.length;
    condiciones.push(`(
      ec.correo_destino ILIKE $${idx}
      OR COALESCE(u.numero_cuenta, '') ILIKE $${idx}
      OR COALESCE(ce.nombre, '') ILIKE $${idx}
    )`);
  }

  const whereClause = condiciones.length > 0 ? `WHERE ${condiciones.join(' AND ')}` : '';
  const joinsClause = `
    FROM EnvioCorreo ec
    LEFT JOIN Usuario u ON u.id_usuario = ec.id_usuario
    LEFT JOIN CicloEscolar ce ON ce.id_ciclo = ec.id_ciclo
  `;

  const limitIdx = params.length + 1;
  const offsetIdx = params.length + 2;

  const [registrosRes, resumenRes] = await Promise.all([
    pool.query(
      `SELECT ec.id_envio,
              ec.id_ciclo,
              ce.nombre AS ciclo_nombre,
              ec.id_usuario,
              u.numero_cuenta,
              ec.correo_destino,
              ec.tipo_envio,
              ec.dias_antes_cierre,
              to_char(ec.fecha_cierre_referencia, 'YYYY-MM-DD') AS fecha_cierre_referencia,
              ec.estado,
              ec.intentos,
              ec.message_id,
              ec.mensaje_error,
              ec.fecha_envio
       ${joinsClause}
       ${whereClause}
       ORDER BY ec.fecha_envio DESC, ec.id_envio DESC
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      [...params, limite, offset]
    ),
    pool.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE ec.estado = 'ENVIADO')::int AS enviados,
              COUNT(*) FILTER (WHERE ec.estado = 'SIMULADO')::int AS simulados,
              COUNT(*) FILTER (WHERE ec.estado = 'FALLIDO')::int AS fallidos,
              COUNT(*) FILTER (WHERE ec.estado = 'PENDIENTE')::int AS pendientes
       ${joinsClause}
       ${whereClause}`,
      params
    ),
  ]);

  const filaResumen = resumenRes.rows[0] ?? {};
  const total = Number(filaResumen.total ?? 0);
  const totalPaginas = total > 0 ? Math.ceil(total / limite) : 0;

  return {
    registros: registrosRes.rows.map((row) => ({
      id_envio: Number(row.id_envio),
      id_ciclo: Number(row.id_ciclo),
      ciclo_nombre: row.ciclo_nombre ? String(row.ciclo_nombre) : null,
      id_usuario: Number(row.id_usuario),
      numero_cuenta: row.numero_cuenta ? String(row.numero_cuenta) : null,
      correo_destino: String(row.correo_destino),
      tipo_envio: row.tipo_envio as TipoEnvioRecordatorio,
      dias_antes_cierre: Number(row.dias_antes_cierre),
      fecha_cierre_referencia: String(row.fecha_cierre_referencia),
      estado: row.estado as EstadoEnvioCorreo,
      intentos: Number(row.intentos),
      message_id: row.message_id ? String(row.message_id) : null,
      mensaje_error: row.mensaje_error ? String(row.mensaje_error) : null,
      fecha_envio:
        row.fecha_envio instanceof Date
          ? row.fecha_envio.toISOString()
          : String(row.fecha_envio),
    })),
    total,
    pagina,
    limite,
    totalPaginas,
    resumen: {
      enviados: Number(filaResumen.enviados ?? 0),
      simulados: Number(filaResumen.simulados ?? 0),
      fallidos: Number(filaResumen.fallidos ?? 0),
      pendientes: Number(filaResumen.pendientes ?? 0),
    },
  };
}
