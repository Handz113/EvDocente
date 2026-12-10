import { Router } from 'express';
import {
  login,
  solicitarRecuperacion,
  restablecerPassword,
  cerrarSesion,
} from '../controllers/authController';
import { verificarToken } from '../middlewares/auth';

const router = Router();

/** POST /api/auth/login — pública, devuelve el JWT */
router.post('/login', login);

/** POST /api/auth/recuperar-password — pública, solicita enlace de recuperación */
router.post('/recuperar-password', solicitarRecuperacion);

/** POST /api/auth/reset-password — pública, restablece la contraseña con token */
router.post('/reset-password', restablecerPassword);

/** POST /api/auth/logout — requiere token, invalida las sesiones de la cuenta (SEG-05) */
router.post('/logout', verificarToken, cerrarSesion);

export default router;
