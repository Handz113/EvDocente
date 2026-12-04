import crypto from 'node:crypto';
import { Request, Response, Router } from 'express';
import { verificarRol, verificarToken, type AuthRequest } from '../middlewares/auth';
import {
  ejecutarLoteRecordatorios,
  obtenerEstadoServicioRecordatorios,
  obtenerHistorialEnvios,
  type EstadoEnvioCorreo,
} from '../services/recordatoriosService';
import type { TipoEnvioRecordatorio } from '../services/periodoEvaluacion';

const router = Router();

const ESTADOS_VALIDOS = new Set<EstadoEnvioCorreo>([
  'PENDIENTE',
  'ENVIADO',
  'FALLIDO',
  'SIMULADO',
]);

const TIPOS_ENVIO_VALIDOS = new Set<TipoEnvioRecordatorio>([
  'RECORDATORIO_7D',
  'RECORDATORIO_3D',
  'RECORDATORIO_0D',
]);

const MIN_CRON_SECRET_LENGTH = 16;

function compararSecretoTiempoConstante(esperado: string, recibido: string): boolean {
  if (!recibido) return false;
  const hashEsperado = crypto.createHash('sha256').update(esperado, 'utf8').digest();
  const hashRecibido = crypto.createHash('sha256').update(recibido, 'utf8').digest();
  return crypto.timingSafeEqual(hashEsperado, hashRecibido);
}

/**
 * GET /api/recordatorios/historial
 * Consulta paginada de EnvioCorreo + estado público del servicio de recordatorios.
 * Protegida exclusivamente para Administrador y Coordinador.
 */
router.get(
  '/historial',
  verificarToken,
  verificarRol(['Administrador', 'Coordinador']),
  async (req: AuthRequest, res: Response): Promise<void> => {
    const estadoServicio = obtenerEstadoServicioRecordatorios();

    const idCicloParam =
      typeof req.query.idCiclo === 'string' ? req.query.idCiclo.trim() : '';
    let idCiclo: number | undefined;
    if (idCicloParam) {
      const parsed = Number(idCicloParam);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        res.status(400).json({ mensaje: 'El parámetro idCiclo debe ser un entero positivo.' });
        return;
      }
      idCiclo = parsed;
    }

    const estadoParam =
      typeof req.query.estado === 'string' ? req.query.estado.trim().toUpperCase() : '';
    let estado: EstadoEnvioCorreo | undefined;
    if (estadoParam) {
      if (!ESTADOS_VALIDOS.has(estadoParam as EstadoEnvioCorreo)) {
        res.status(400).json({
          mensaje: 'El parámetro estado debe ser PENDIENTE, ENVIADO, FALLIDO o SIMULADO.',
        });
        return;
      }
      estado = estadoParam as EstadoEnvioCorreo;
    }

    const tipoEnvioParam =
      typeof req.query.tipoEnvio === 'string' ? req.query.tipoEnvio.trim().toUpperCase() : '';
    let tipoEnvio: TipoEnvioRecordatorio | undefined;
    if (tipoEnvioParam) {
      if (!TIPOS_ENVIO_VALIDOS.has(tipoEnvioParam as TipoEnvioRecordatorio)) {
        res.status(400).json({
          mensaje:
            'El parámetro tipoEnvio debe ser RECORDATORIO_7D, RECORDATORIO_3D o RECORDATORIO_0D.',
        });
        return;
      }
      tipoEnvio = tipoEnvioParam as TipoEnvioRecordatorio;
    }

    const busqueda =
      typeof req.query.busqueda === 'string' ? req.query.busqueda.trim() : '';

    const paginaRaw = Number(req.query.pagina);
    const pagina = Number.isInteger(paginaRaw) && paginaRaw >= 1 ? paginaRaw : 1;

    const limiteRaw = Number(req.query.limite);
    const limite =
      Number.isInteger(limiteRaw) && limiteRaw >= 1 ? Math.min(limiteRaw, 100) : 25;

    try {
      const historial = await obtenerHistorialEnvios({
        idCiclo,
        estado,
        tipoEnvio,
        busqueda: busqueda || undefined,
        pagina,
        limite,
      });

      res.status(200).json({
        ...historial,
        estadoServicio,
      });
    } catch (error: unknown) {
      const pgCode = (error as { code?: string } | null)?.code;
      if (pgCode === '42P01') {
        res.status(503).json({
          mensaje:
            'La tabla EnvioCorreo aún no existe en la base de datos. Ejecuta la migración sql/migracion_envio_correo.sql.',
          estadoServicio,
        });
        return;
      }
      console.error('Error al consultar el historial de recordatorios:', error);
      res.status(500).json({
        mensaje: 'Error interno del servidor al consultar el historial de recordatorios.',
      });
    }
  }
);

/**
 * POST /api/recordatorios/ejecutar-cron
 * Endpoint protegido por secreto compartido en tiempo constante (x-cron-secret vs CRON_SECRET)
 * para ser invocado por un programador externo gratuito (ej. GitHub Actions sobre Render Free).
 *
 * Seguridad:
 *  - Si CRON_SECRET no está configurado o mide menos de 16 caracteres, responde HTTP 503.
 *  - El cuerpo opcional { forzarDryRun: true } solo puede activar simulación, nunca desactivar
 *    el candado global SMTP_DRY_RUN.
 */
router.post('/ejecutar-cron', async (req: Request, res: Response): Promise<void> => {
  const cronSecret = process.env.CRON_SECRET?.trim() ?? '';

  if (cronSecret.length < MIN_CRON_SECRET_LENGTH) {
    res.status(503).json({
      mensaje:
        'La ejecución externa de recordatorios está deshabilitada (CRON_SECRET no configurado o menor a 16 caracteres).',
    });
    return;
  }

  const headerRaw = req.headers['x-cron-secret'];
  const secretoRecibido = (
    Array.isArray(headerRaw) ? (headerRaw[0] ?? '') : (headerRaw ?? '')
  ).trim();

  if (!compararSecretoTiempoConstante(cronSecret, secretoRecibido)) {
    res.status(401).json({
      mensaje: 'No autorizado para ejecutar el lote de recordatorios.',
    });
    return;
  }

  const body = (req.body ?? {}) as { forzarDryRun?: unknown; dryRun?: unknown };
  const forzarDryRun = body.forzarDryRun === true || body.dryRun === true;

  try {
    const resultado = await ejecutarLoteRecordatorios({
      forzarDryRun,
      origen: 'endpoint',
      req,
    });

    res.status(200).json({
      resultado,
      estadoServicio: obtenerEstadoServicioRecordatorios(),
    });
  } catch (error: unknown) {
    const pgCode = (error as { code?: string } | null)?.code;
    if (pgCode === '42P01') {
      res.status(503).json({
        mensaje:
          'La tabla EnvioCorreo aún no existe en la base de datos. Ejecuta la migración sql/migracion_envio_correo.sql.',
      });
      return;
    }
    console.error('Error al ejecutar el lote de recordatorios vía endpoint cron:', error);
    res.status(500).json({
      mensaje: 'Error interno del servidor al ejecutar el lote de recordatorios.',
    });
  }
});

export default router;
