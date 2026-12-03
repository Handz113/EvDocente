import { Request, Response, NextFunction } from 'express';
import { AuthRequest } from './auth';
import { registrarAuditoria } from '../services/auditoriaService';

/**
 * SEG-18: registra en la bitácora toda respuesta HTTP 403 de la API (intentos de
 * entrar a un recurso de otro rol, de modificar la cuenta ADMIN001, etc.).
 *
 * Se engancha al evento 'finish' de la respuesta, así cubre cualquier 403 sin tener
 * que tocar cada controlador. Se excluye /api/auth/login porque ese controlador ya
 * registra sus rechazos como LOGIN_FALLIDO con más detalle.
 */
export const auditarAccesosDenegados = (req: Request, res: Response, next: NextFunction): void => {
  res.on('finish', () => {
    if (res.statusCode !== 403) return;
    const ruta = (req.originalUrl || req.url || '').split('?')[0];
    if (!ruta.startsWith('/api/') || ruta.startsWith('/api/auth/login')) return;

    const usuario = (req as AuthRequest).user;
    void registrarAuditoria({
      accion: 'ACCESO_DENEGADO',
      entidad: 'Autorizacion',
      idEntidad: null,
      detalle: `HTTP 403 en ${req.method} ${ruta.slice(0, 200)}${
        usuario?.rol ? ` (rol del token: ${usuario.rol})` : ''
      }.`,
      req,
    });
  });
  next();
};

/**
 * SEG-17: manejador global de errores. Cualquier excepción no atrapada en una ruta
 * (Express 5 también reenvía aquí las promesas rechazadas) responde JSON con un
 * mensaje genérico, sin la página HTML ni el stack trace por defecto de Express.
 * Debe registrarse al final, después de todas las rutas.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export const manejadorErrores = (err: any, req: Request, res: Response, _next: NextFunction): void => {
  // JSON mal formado en el body
  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({ mensaje: 'El cuerpo de la petición no es un JSON válido.' });
    return;
  }
  // Body mayor al límite de express.json (16kb)
  if (err?.type === 'entity.too.large') {
    res.status(413).json({ mensaje: 'El cuerpo de la petición es demasiado grande.' });
    return;
  }

  console.error(`Error no controlado en ${req.method} ${req.originalUrl}:`, err);

  if (res.headersSent) {
    // La respuesta ya empezó a enviarse: solo se puede cortar la conexión.
    res.end();
    return;
  }
  res.status(500).json({ mensaje: 'Error interno del servidor.' });
};
