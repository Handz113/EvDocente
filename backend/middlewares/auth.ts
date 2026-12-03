import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import pool from '../config/db';
import { obtenerJwtSecret } from '../config/seguridad';

// Extender la interfaz Request para incluir los datos del usuario decodificados del token
export interface AuthRequest extends Request {
  user?: any;
}

/**
 * Middleware para verificar la validez del token JWT en la cabecera de la solicitud.
 *
 * Además de la firma y la expiración, consulta la base de datos (SEG-05) para
 * comprobar que la cuenta sigue activa y que la versión del token (campo "tv")
 * coincide con Usuario.token_version. Así, desactivar una cuenta, restablecer su
 * contraseña o cerrar sesión invalida de inmediato los tokens ya emitidos.
 */
export const verificarToken = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  let decoded: any;
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ mensaje: 'No se proporcionó un token de autenticación o el formato es inválido.' });
      return;
    }

    const token = authHeader.split(' ')[1];
    const secret = obtenerJwtSecret();

    if (!secret) {
      console.error('JWT_SECRET no está definido o tiene menos de 32 caracteres.');
      res.status(500).json({ mensaje: 'Error interno del servidor.' });
      return;
    }

    decoded = jwt.verify(token, secret, { algorithms: ['HS256'] });
  } catch (error) {
    res.status(401).json({ mensaje: 'Token inválido o expirado.' });
    return;
  }

  try {
    const idUsuario = Number(decoded?.id_usuario);
    const versionToken = decoded?.tv;
    if (!Number.isInteger(idUsuario) || idUsuario <= 0 || !Number.isInteger(versionToken)) {
      // Tokens sin versión (emitidos antes de SEG-05) ya no se aceptan: hay que volver a iniciar sesión.
      res.status(401).json({ mensaje: 'Sesión no válida. Inicia sesión de nuevo.' });
      return;
    }

    const { rows } = await pool.query(
      'SELECT activo, token_version FROM Usuario WHERE id_usuario = $1 LIMIT 1',
      [idUsuario]
    );
    const usuario = rows[0];

    if (!usuario || usuario.activo !== true || usuario.token_version !== versionToken) {
      res.status(401).json({ mensaje: 'Sesión no válida. Inicia sesión de nuevo.' });
      return;
    }

    req.user = decoded; // Guardamos la info decodificada en req.user
    next();
  } catch (error) {
    // Si la base de datos falla, se deniega el acceso (fail-closed) en lugar de aceptar el token.
    console.error('Error al validar la sesión contra la base de datos:', error);
    res.status(500).json({ mensaje: 'Error interno del servidor.' });
  }
};

/**
 * Middleware para verificar si el usuario tiene uno de los roles permitidos.
 * Debe utilizarse después de verificarToken.
 * 
 * @param rolesPermitidos Arreglo de strings con los roles que tienen acceso (ej. ['admin', 'docente'])
 */
export const verificarRol = (rolesPermitidos: string[]) => {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    try {
      if (!req.user || !req.user.rol) {
        res.status(403).json({ mensaje: 'No se pudo identificar el rol del usuario.' });
        return;
      }

      if (!rolesPermitidos.includes(req.user.rol)) {
        res.status(403).json({ mensaje: 'No tienes los permisos necesarios para acceder a este recurso.' });
        return;
      }

      next();
    } catch (error) {
      res.status(500).json({ mensaje: 'Error al verificar los permisos del usuario.' });
    }
  };
};
