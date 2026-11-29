import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';

/**
 * Parámetros de seguridad compartidos por el backend (SEG-14 / SEG-15).
 */

/** Longitud mínima de contraseña en todo el sistema (reset, alta y edición de usuarios). */
export const LONGITUD_MINIMA_CONTRASENA = 8;

/** Longitud mínima aceptada para JWT_SECRET. Un secreto corto se puede adivinar por fuerza bruta. */
export const LONGITUD_MINIMA_JWT_SECRET = 32;

/**
 * Devuelve un mensaje de error si la contraseña no cumple la política, o null si es válida.
 */
export const validarContrasena = (contrasena: unknown): string | null => {
  if (typeof contrasena !== 'string' || contrasena.trim().length < LONGITUD_MINIMA_CONTRASENA) {
    return `La contraseña debe tener al menos ${LONGITUD_MINIMA_CONTRASENA} caracteres.`;
  }
  return null;
};

/**
 * Lee JWT_SECRET y comprueba que exista y tenga la longitud mínima.
 * Devuelve el secreto o null si no es válido (el servidor no arranca sin uno válido).
 */
export const obtenerJwtSecret = (): string | null => {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < LONGITUD_MINIMA_JWT_SECRET) return null;
  return secret;
};

/**
 * Hash bcrypt de una contraseña aleatoria que nadie conoce, generado al arrancar. Se usa
 * para hacer un bcrypt.compare "de relleno" cuando el usuario no existe, de modo que el
 * tiempo de respuesta del login sea el mismo exista o no la cuenta (evita enumerar
 * usuarios). Costo 10, igual que los hashes reales del sistema.
 */
export const HASH_DUMMY = bcrypt.hashSync(crypto.randomBytes(32).toString('hex'), 10);
