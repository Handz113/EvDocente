import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import pool from '../config/db';
import { enviarCorreoRecuperacion } from '../services/mailer';
import { registrarAuditoria } from '../services/auditoriaService';
import { AuthRequest } from '../middlewares/auth';

// El frontend maneja las áreas en minúsculas; la BD usa los nombres de la tabla Rol.
const AREA_A_ROL: Record<string, string> = {
  alumno: 'Alumno',
  docente: 'Docente',
  coordinacion: 'Coordinador',
  administracion: 'Administrador',
};

/**
 * POST /api/auth/login
 * Body: { usuario, contrasena, area }
 *  - usuario: número de cuenta (ALU001, DOC001...) o correo institucional
 *  - area: 'alumno' | 'docente' | 'coordinacion' | 'administracion'
 * Responde con un JWT cuyo payload es el que ya esperan los middlewares:
 *   { id_usuario, id, rol, tv }  (id = id_alumno o id_docente según el rol;
 *   tv = Usuario.token_version, para poder revocar sesiones — SEG-05)
 */
export const login = async (req: Request, res: Response): Promise<void> => {
  const { usuario, contrasena, area } = req.body ?? {};

  if (!usuario || !contrasena || !area) {
    res.status(400).json({ mensaje: 'Se requieren usuario, contraseña y área.' });
    return;
  }

  const rolEsperado = AREA_A_ROL[String(area)];
  if (!rolEsperado) {
    res.status(400).json({ mensaje: 'Área no válida.' });
    return;
  }

  const secret = process.env.JWT_SECRET;
  if (!secret) {
    console.error('JWT_SECRET no está definido en las variables de entorno.');
    res.status(500).json({ mensaje: 'Error interno del servidor.' });
    return;
  }

  try {
    const cuentaIntentada = String(usuario).trim();
    const { rows } = await pool.query(
      `SELECT u.id_usuario, u.numero_cuenta, u.contrasena, u.activo, u.token_version, r.nombre AS rol,
              a.id_alumno, d.id_docente, d.nombre AS docente_nombre, d.apellido AS docente_apellido
       FROM Usuario u
       INNER JOIN Rol r ON r.id_rol = u.id_rol
       LEFT JOIN Alumno a ON a.id_usuario = u.id_usuario
       LEFT JOIN Docente d ON d.id_usuario = u.id_usuario
       WHERE LOWER(u.numero_cuenta) = LOWER($1) OR LOWER(u.correo_institucional) = LOWER($1)
       LIMIT 1`,
      [cuentaIntentada]
    );

    const user = rows[0];
    // Mismo mensaje para usuario inexistente o contraseña incorrecta (no revelar cuál falló)
    const valida = user ? await bcrypt.compare(String(contrasena), user.contrasena) : false;
    if (!user || !valida) {
      await registrarAuditoria({
        idUsuario: user?.id_usuario ?? null,
        numeroCuenta: user?.numero_cuenta ?? cuentaIntentada,
        rol: user?.rol ?? null,
        accion: 'LOGIN_FALLIDO',
        entidad: 'Sesion',
        idEntidad: user?.id_usuario ?? null,
        detalle: user
          ? `Intento fallido de inicio de sesión en área ${area} (credenciales incorrectas).`
          : `Intento fallido de inicio de sesión en área ${area} para cuenta no registrada.`,
        req,
      });
      res.status(401).json({ mensaje: 'Usuario o contraseña incorrectos.' });
      return;
    }

    if (!user.activo) {
      await registrarAuditoria({
        idUsuario: user.id_usuario,
        numeroCuenta: user.numero_cuenta,
        rol: user.rol,
        accion: 'LOGIN_FALLIDO',
        entidad: 'Sesion',
        idEntidad: user.id_usuario,
        detalle: `Intento fallido de inicio de sesión en área ${area}: cuenta desactivada.`,
        req,
      });
      res.status(403).json({ mensaje: 'La cuenta está desactivada. Contacta a administración.' });
      return;
    }

    if (user.rol !== rolEsperado) {
      await registrarAuditoria({
        idUsuario: user.id_usuario,
        numeroCuenta: user.numero_cuenta,
        rol: user.rol,
        accion: 'LOGIN_FALLIDO',
        entidad: 'Sesion',
        idEntidad: user.id_usuario,
        detalle: `Intento fallido de inicio de sesión: cuenta con rol ${user.rol} intentó acceder al área ${area}.`,
        req,
      });
      res.status(403).json({ mensaje: `Esta cuenta no pertenece al área de ${area}.` });
      return;
    }

    const id =
      user.rol === 'Alumno' ? user.id_alumno : user.rol === 'Docente' ? user.id_docente : user.id_usuario;

    const token = jwt.sign({ id_usuario: user.id_usuario, id, rol: user.rol, tv: user.token_version }, secret, {
      expiresIn: '2h',
    });

    const nombre =
      user.rol === 'Docente'
        ? `${user.docente_nombre} ${user.docente_apellido}`
        : user.rol === 'Alumno'
          ? 'Alumno'
          : user.rol === 'Coordinador'
            ? 'Coordinación Académica'
            : 'Administración';

    await registrarAuditoria({
      idUsuario: user.id_usuario,
      numeroCuenta: user.numero_cuenta,
      rol: user.rol,
      accion: 'LOGIN_EXITOSO',
      entidad: 'Sesion',
      idEntidad: user.id_usuario,
      detalle: `Inicio de sesión exitoso en el área de ${area}.`,
      req,
    });

    res.json({
      token,
      usuario: {
        rol: area,
        id,
        matricula: user.numero_cuenta,
        nombre,
        docenteId: user.rol === 'Docente' ? String(user.id_docente) : undefined,
      },
    });
  } catch (error) {
    console.error('Error en login:', error);
    res.status(500).json({ mensaje: 'Error interno del servidor al iniciar sesión.' });
  }
};

/**
 * POST /api/auth/recuperar-password
 * Body: { correo }
 * Extrae el correo, valida su existencia en la tabla Usuario de PostgreSQL.
 * Si no existe, devuelve HTTP 404.
 * Si existe, genera un JWT temporal con expiración de 15 minutos ({ expiresIn: '15m' }),
 * llama a enviarCorreoRecuperacion(correo, token) y devuelve HTTP 200.
 */
export const solicitarRecuperacion = async (req: Request, res: Response): Promise<void> => {
  const { correo } = req.body ?? {};

  if (!correo || typeof correo !== 'string' || !correo.trim()) {
    res.status(400).json({ mensaje: 'El correo electrónico es requerido.' });
    return;
  }

  const correoLimpio = correo.trim().toLowerCase();

  const secret = process.env.JWT_SECRET;
  if (!secret) {
    console.error('JWT_SECRET no está definido en las variables de entorno.');
    res.status(500).json({ mensaje: 'Error interno del servidor.' });
    return;
  }

  try {
    let user: any = null;

    try {
      const result = await pool.query(
        'SELECT id_usuario, correo_institucional, contrasena FROM Usuario WHERE LOWER(correo_institucional) = $1 LIMIT 1',
        [correoLimpio]
      );
      user = result.rows[0];
    } catch (dbErr: any) {
      // Fallback si la columna se llama correo en lugar de correo_institucional
      if (dbErr?.message && dbErr.message.includes('correo_institucional')) {
        const result = await pool.query(
          'SELECT id_usuario, correo, contrasena FROM Usuario WHERE LOWER(correo) = $1 LIMIT 1',
          [correoLimpio]
        );
        user = result.rows[0];
      } else {
        throw dbErr;
      }
    }

    if (!user) {
      await registrarAuditoria({
        idUsuario: null,
        numeroCuenta: correoLimpio,
        rol: null,
        accion: 'SOLICITUD_RESET_PASSWORD',
        entidad: 'Sesion',
        detalle: 'Solicitud de recuperación de contraseña para un correo no registrado.',
        req,
      });
      res.status(200).json({
        mensaje: 'Si el correo está registrado, recibirás un enlace de recuperación.',
      });
      return;
    }

    const resetSecret = secret + user.contrasena;
    const token = jwt.sign(
      {
        id_usuario: user.id_usuario,
        correo: user.correo_institucional || user.correo || correoLimpio,
        accion: 'recuperar-password',
      },
      resetSecret,
      { expiresIn: '15m', algorithm: 'HS256' }
    );

    await enviarCorreoRecuperacion(correoLimpio, token);

    await registrarAuditoria({
      idUsuario: user.id_usuario,
      accion: 'SOLICITUD_RESET_PASSWORD',
      entidad: 'Sesion',
      idEntidad: user.id_usuario,
      detalle: 'Solicitud de recuperación de contraseña procesada y enlace enviado por correo.',
      req,
    });

    res.status(200).json({
      mensaje: 'Si el correo está registrado, recibirás un enlace de recuperación.',
    });
  } catch (error) {
    console.error('Error en solicitarRecuperacion:', error);
    res.status(500).json({
      mensaje: 'Error interno del servidor al procesar la recuperación de contraseña.',
    });
  }
};

/**
 * POST /api/auth/reset-password
 * Body: { token, nuevaContrasena }
 * Valida el token JWT de recuperación (de un solo uso y alcance aislado), cifra la nueva contraseña con bcrypt
 * y actualiza el registro del usuario en la base de datos PostgreSQL.
 */
export const restablecerPassword = async (req: Request, res: Response): Promise<void> => {
  const { token, nuevaContrasena } = req.body ?? {};

  if (!token || typeof token !== 'string') {
    res.status(400).json({ mensaje: 'El token de recuperación es requerido.' });
    return;
  }

  if (!nuevaContrasena || typeof nuevaContrasena !== 'string' || nuevaContrasena.trim().length < 6) {
    res.status(400).json({
      mensaje: 'La nueva contraseña debe tener al menos 6 caracteres.',
    });
    return;
  }

  const secret = process.env.JWT_SECRET;
  if (!secret) {
    console.error('JWT_SECRET no está definido en las variables de entorno.');
    res.status(500).json({ mensaje: 'Error interno del servidor.' });
    return;
  }

  try {
    const preDecoded = jwt.decode(token) as { id_usuario?: number; accion?: string } | null;
    if (!preDecoded || !preDecoded.id_usuario || preDecoded.accion !== 'recuperar-password') {
      res.status(401).json({
        mensaje: 'El enlace de recuperación es inválido o está corrupto.',
      });
      return;
    }

    const userResult = await pool.query(
      'SELECT id_usuario, contrasena FROM Usuario WHERE id_usuario = $1 LIMIT 1',
      [preDecoded.id_usuario]
    );
    const user = userResult.rows[0];

    if (!user) {
      res.status(404).json({ mensaje: 'Usuario no encontrado.' });
      return;
    }

    const resetSecret = secret + user.contrasena;
    let decoded: any;
    try {
      decoded = jwt.verify(token, resetSecret, { algorithms: ['HS256'] });
    } catch (jwtErr: any) {
      if (jwtErr?.name === 'TokenExpiredError') {
        res.status(401).json({
          mensaje: 'El enlace de recuperación ha expirado. Por favor solicita uno nuevo.',
        });
        return;
      }
      res.status(401).json({
        mensaje: 'El enlace de recuperación es inválido, está corrupto o ya fue utilizado.',
      });
      return;
    }

    if (!decoded || !decoded.id_usuario || decoded.accion !== 'recuperar-password') {
      res.status(400).json({ mensaje: 'Token de recuperación no válido para este usuario.' });
      return;
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(nuevaContrasena, salt);

    const result = await pool.query(
      'UPDATE Usuario SET contrasena = $1, token_version = token_version + 1 WHERE id_usuario = $2 RETURNING id_usuario',
      [hashedPassword, decoded.id_usuario]
    );

    if (result.rowCount === 0) {
      res.status(404).json({ mensaje: 'Usuario no encontrado.' });
      return;
    }

    await registrarAuditoria({
      idUsuario: decoded.id_usuario,
      accion: 'RESET_PASSWORD',
      entidad: 'Sesion',
      idEntidad: decoded.id_usuario,
      detalle: 'Contraseña restablecida exitosamente mediante enlace de recuperación.',
      req,
    });

    res.status(200).json({ mensaje: 'Contraseña restablecida exitosamente.' });
  } catch (error) {
    console.error('Error en restablecerPassword:', error);
    res.status(500).json({
      mensaje: 'Error interno del servidor al restablecer la contraseña.',
    });
  }
};

/**
 * POST /api/auth/logout  (requiere token)
 * Incrementa Usuario.token_version: invalida este token y cualquier otro emitido
 * antes para la misma cuenta (otras pestañas o dispositivos) — SEG-05.
 */
export const cerrarSesion = async (req: AuthRequest, res: Response): Promise<void> => {
  const idUsuario = Number(req.user?.id_usuario);
  if (!Number.isInteger(idUsuario) || idUsuario <= 0) {
    res.status(401).json({ mensaje: 'Sesión no válida.' });
    return;
  }

  try {
    await pool.query('UPDATE Usuario SET token_version = token_version + 1 WHERE id_usuario = $1', [
      idUsuario,
    ]);

    await registrarAuditoria({
      idUsuario,
      accion: 'LOGOUT',
      entidad: 'Sesion',
      idEntidad: idUsuario,
      detalle: 'Cierre de sesión: sesiones anteriores de la cuenta invalidadas.',
      req,
    });

    res.status(200).json({ mensaje: 'Sesión cerrada correctamente.' });
  } catch (error) {
    console.error('Error en cerrarSesion:', error);
    res.status(500).json({ mensaje: 'Error interno del servidor al cerrar la sesión.' });
  }
};
