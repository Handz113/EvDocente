import rateLimit from 'express-rate-limit';

/**
 * Límites de peticiones por IP (SEG-04 / SEG-12).
 *
 * Requieren que app.set('trust proxy', ...) esté bien configurado en server.ts,
 * de lo contrario detrás de Render/Neon todas las peticiones compartirían la IP
 * del proxy y el límite se aplicaría a todos los usuarios a la vez.
 *
 * Las respuestas incluyen las cabeceras estándar RateLimit-* y Retry-After.
 */
const responder = (mensaje: string) => ({ mensaje });

/** POST /api/auth/login — frena la fuerza bruta de contraseñas. Los logins correctos no cuentan. */
export const limiteLogin = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: responder('Demasiados intentos de inicio de sesión. Intenta de nuevo en 15 minutos.'),
});

/** POST /api/auth/recuperar-password — evita el abuso de envío de correos. */
export const limiteRecuperarPassword = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: responder('Demasiadas solicitudes de recuperación. Intenta de nuevo en una hora.'),
});

/** POST /api/auth/reset-password — evita adivinar o reutilizar tokens por fuerza bruta. */
export const limiteResetPassword = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: responder('Demasiados intentos de restablecimiento. Intenta de nuevo en 15 minutos.'),
});

/** /api/reportes/* — la generación de PDF/Excel/CSV es costosa; se limita por IP. */
export const limiteReportes = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: responder('Demasiadas descargas de reportes. Intenta de nuevo en unos minutos.'),
});
