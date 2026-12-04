import express from 'express';
import helmet from 'helmet';
import path from 'node:path';
import fs from 'node:fs';
import 'dotenv/config';
import pool from './config/db';
import evaluacionRoutes from './routes/evaluacionRoutes';
import authRoutes from './routes/authRoutes';
import alumnoRoutes from './routes/alumnoRoutes';
import docenteRoutes from './routes/docenteRoutes';
import cicloRoutes from './routes/cicloRoutes';
import participacionRoutes from './routes/participacionRoutes';
import instalacionRoutes from './routes/instalacionRoutes';
import adminRoutes from './routes/adminRoutes';
import reporteRoutes from './routes/reporteRoutes';
import recordatoriosRoutes from './routes/recordatoriosRoutes';
import { iniciarCronRecordatorios } from './services/recordatoriosService';
import {
  limiteLogin,
  limiteRecuperarPassword,
  limiteResetPassword,
  limiteReportes,
} from './middlewares/rateLimit';
import { obtenerJwtSecret, LONGITUD_MINIMA_JWT_SECRET } from './config/seguridad';
import { auditarAccesosDenegados, manejadorErrores } from './middlewares/errores';

// SEG-15: el servidor no arranca sin un JWT_SECRET robusto (mínimo 32 caracteres).
// Genera uno con: node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
if (!obtenerJwtSecret()) {
  console.error(
    `Error crítico de seguridad: JWT_SECRET no está definido o tiene menos de ${LONGITUD_MINIMA_JWT_SECRET} caracteres.`
  );
  process.exit(1);
}

const app = express();
app.disable('x-powered-by');

// Confianza en el proxy inverso (Render, etc.) para que req.ip sea la IP real del cliente
// y los límites de peticiones se apliquen por usuario y no por proxy.
//  - TRUST_PROXY=<número de proxies>  (ej. 1 en Render). Nunca usar 'true'.
//  - Por defecto: 1 en producción y desactivado en local.
const trustProxyEnv = process.env.TRUST_PROXY;
const trustProxy: number | false =
  trustProxyEnv !== undefined && trustProxyEnv !== ''
    ? Number.isInteger(Number(trustProxyEnv)) && Number(trustProxyEnv) >= 0
      ? Number(trustProxyEnv)
      : false
    : process.env.NODE_ENV === 'production'
      ? 1
      : false;
app.set('trust proxy', trustProxy);

// Cabeceras de seguridad HTTP (CSP, HSTS, nosniff, frameguard, etc.)
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        // El index.html trae un script en línea para el tema oscuro, Tailwind usa estilos en línea
        // y src/index.css importa fuentes de Google Fonts.
        scriptSrc: ["'self'", "'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        imgSrc: ["'self'", 'data:'],
        fontSrc: ["'self'", 'data:', 'https://fonts.gstatic.com'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        // Solo en producción (HTTPS); en local http://localhost se rompería al forzar https.
        upgradeInsecureRequests: process.env.NODE_ENV === 'production' ? [] : null,
      },
    },
  })
);

// Middleware para poder recibir JSON en el body de las peticiones (acotado a 16kb)
app.use(express.json({ limit: '16kb' }));

// SEG-18: toda respuesta 403 de la API queda en la bitácora de auditoría
app.use(auditarAccesosDenegados);

// =========================
// RUTAS DE LA API
// =========================
// En desarrollo el frontend (Vite) reenvía /api a este servidor mediante el proxy
// de vite.config.ts, por eso no hace falta configurar CORS.

// Prueba rápida de que el servidor y la base de datos responden
app.get('/api/salud', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ servidor: 'ok', baseDeDatos: 'ok' });
  } catch (error) {
    console.error(error);
    res.status(503).json({ servidor: 'ok', baseDeDatos: 'sin conexión' });
  }
});

// Límites de peticiones diferenciados por ruta (deben ir antes de montar las rutas)
app.use('/api/auth/login', limiteLogin);
app.use('/api/auth/recuperar-password', limiteRecuperarPassword);
app.use('/api/auth/reset-password', limiteResetPassword);
app.use('/api/reportes', limiteReportes);

// Rutas de autenticación (login, recuperación de contraseñas)
app.use('/api/auth', authRoutes);
app.use('/api/alumno', alumnoRoutes);
app.use('/api/docentes', docenteRoutes);
app.use('/api/evaluaciones', evaluacionRoutes);
app.use('/api/ciclos', cicloRoutes);
app.use('/api/participacion', participacionRoutes);
app.use('/api/instalaciones', instalacionRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/reportes', reporteRoutes);
app.use('/api/recordatorios', recordatoriosRoutes);

// =========================
// FRONTEND COMPILADO (producción)
// =========================
// Si existe dist/ (npm run build), este mismo servidor entrega la app de React.
// Cualquier ruta que no empiece con /api devuelve index.html para que el router
// del frontend resuelva /alumno/inicio, /personal/..., etc. En local, sin dist/,
// no cambia nada: el frontend lo sirve Vite.
const carpetaDist = path.resolve(process.cwd(), 'dist');
const indexHtml = path.join(carpetaDist, 'index.html');
if (fs.existsSync(indexHtml)) {
    app.use(express.static(carpetaDist));
    // Express 5 ya no acepta '*': se usa una expresión regular que excluye /api
    app.get(/^(?!\/api).*/, (_req, res) => {
        res.sendFile(indexHtml);
    });
}

// Manejo de rutas no encontradas (404)
app.use((req, res) => {
    res.status(404).json({ mensaje: 'Ruta no encontrada' });
});

// SEG-17: manejador global de errores (siempre JSON, sin stack trace). Va al final.
app.use(manejadorErrores);

// =========================
// INICIO DEL SERVIDOR
// =========================
// BACKEND_PORT para no chocar con PORT, que Vite usa para el frontend en local.
// En Render no se define BACKEND_PORT y se usa el PORT que asigna la plataforma.
const PORT = process.env.BACKEND_PORT || process.env.PORT || 3000;

app.listen(PORT, () => {
    console.log(`Servidor Backend de Evaluación Docente corriendo en http://localhost:${PORT}`);
    iniciarCronRecordatorios();
});
