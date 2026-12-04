import { Response } from 'express';
import type { PoolClient } from 'pg';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import pool from '../config/db';
import { AuthRequest } from '../middlewares/auth';
import { registrarAuditoria } from '../services/auditoriaService';
import { validarContrasena } from '../config/seguridad';

/** Cuenta del administrador principal: solo ella misma puede editar sus datos (SEG-17). */
const CUENTA_ADMIN_PRINCIPAL = 'ADMIN001';

/** Código de PostgreSQL para violación de índice/llave única. */
const PG_UNIQUE_VIOLATION = '23505';

/**
 * Candado de transacción para cambios del ciclo activo. Serializa a dos administradores
 * que cambian el ciclo a la vez: el segundo espera a que el primero haga COMMIT, en vez
 * de chocar (deadlock) y responder 500. Se libera solo al terminar la transacción.
 */
const bloquearCambioCicloActivo = (client: PoolClient) =>
  client.query("SELECT pg_advisory_xact_lock(hashtext('evdocente:ciclo_activo'));");

/**
 * Ejecuta fn dentro de una transacción (BEGIN/COMMIT, ROLLBACK si falla) usando
 * un cliente dedicado del pool (SEG-10 / SEG-11).
 */
async function enTransaccion<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const resultado = await fn(client);
    await client.query('COMMIT');
    return resultado;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

const NOMBRE_ROL_POR_ID: Record<number, string> = {
  1: 'Administrador',
  2: 'Coordinador',
  3: 'Docente',
  4: 'Alumno',
};

const ROL_POR_NOMBRE: Record<string, number> = {
  administrador: 1,
  administracion: 1,
  administración: 1,
  coordinador: 2,
  coordinacion: 2,
  coordinación: 2,
  docente: 3,
  alumno: 4,
};

function resolverIdRol(rolInput?: string | number, numeroCuenta?: string): number {
  if (typeof rolInput === 'number' && [1, 2, 3, 4].includes(rolInput)) {
    return rolInput;
  }
  if (typeof rolInput === 'string' && rolInput.trim()) {
    const num = Number(rolInput);
    if ([1, 2, 3, 4].includes(num)) return num;
    const encontrado = ROL_POR_NOMBRE[rolInput.trim().toLowerCase()];
    if (encontrado) return encontrado;
  }
  const cuenta = (numeroCuenta || '').toUpperCase();
  if (cuenta.startsWith('ADMIN')) return 1;
  if (cuenta.startsWith('COORD')) return 2;
  if (cuenta.startsWith('ALU')) return 4;
  return 3; // Por defecto Docente
}

// ============================================================================
// 1. CATÁLOGO DE USUARIOS (Usuario)
// ============================================================================

/**
 * GET /api/admin/usuarios
 * Lista todos los usuarios ordenados por fecha_creacion DESC (o id_usuario DESC si la columna no existe en la tabla).
 */
export const listarUsuarios = async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    try {
      const { rows } = await pool.query(
        `SELECT id_usuario, numero_cuenta, correo_institucional, activo, fecha_creacion
         FROM Usuario
         ORDER BY fecha_creacion DESC;`
      );
      res.status(200).json(rows);
      return;
    } catch (dbErr: any) {
      // Fallback si la tabla Usuario en la BD no tiene la columna fecha_creacion
      if (dbErr?.code === '42703' || dbErr?.message?.includes('fecha_creacion')) {
        const { rows } = await pool.query(
          `SELECT u.id_usuario,
                  u.numero_cuenta,
                  u.correo_institucional,
                  u.activo,
                  u.id_rol,
                  r.nombre AS rol,
                  COALESCE(d.nombre || ' ' || d.apellido, r.nombre) AS nombre,
                  CURRENT_TIMESTAMP AS fecha_creacion
           FROM Usuario u
           LEFT JOIN Rol r ON r.id_rol = u.id_rol
           LEFT JOIN Docente d ON d.id_usuario = u.id_usuario
           ORDER BY u.id_usuario DESC;`
        );
        res.status(200).json(rows);
        return;
      }
      throw dbErr;
    }
  } catch (error) {
    console.error('Error al listar usuarios:', error);
    res.status(500).json({ mensaje: 'Error interno del servidor al listar usuarios.' });
  }
};

/**
 * POST /api/admin/usuarios
 * Recibe numero_cuenta, correo_institucional y contrasena (encripta con bcrypt). Inserta en Usuario.
 */
export const crearUsuario = async (req: AuthRequest, res: Response): Promise<void> => {
  const { numero_cuenta, correo_institucional, contrasena, id_rol, rol, area } = req.body ?? {};

  if (!numero_cuenta || !correo_institucional || !contrasena) {
    res.status(400).json({
      mensaje: 'Los campos numero_cuenta, correo_institucional y contrasena son obligatorios.',
    });
    return;
  }

  const errorContrasena = validarContrasena(contrasena);
  if (errorContrasena) {
    res.status(400).json({ mensaje: errorContrasena });
    return;
  }

  try {
    const salt = await bcrypt.genSalt(10);
    const hashContrasena = await bcrypt.hash(String(contrasena), salt);
    const rolFinal = resolverIdRol(id_rol ?? rol ?? area, String(numero_cuenta));

    const { rows } = await pool.query(
      `INSERT INTO Usuario (numero_cuenta, correo_institucional, contrasena, id_rol, activo)
       VALUES ($1, $2, $3, $4, TRUE)
       RETURNING id_usuario, numero_cuenta, correo_institucional, id_rol, activo;`,
      [String(numero_cuenta).trim(), String(correo_institucional).trim().toLowerCase(), hashContrasena, rolFinal]
    );

    const usuarioCreado = rows[0];
    await registrarAuditoria({
      accion: 'CREAR',
      entidad: 'Usuario',
      idEntidad: usuarioCreado.id_usuario,
      detalle: `Usuario ${usuarioCreado.numero_cuenta} (${usuarioCreado.correo_institucional}) creado con rol ${NOMBRE_ROL_POR_ID[usuarioCreado.id_rol] || `ID ${usuarioCreado.id_rol}`}.`,
      req,
    });

    res.status(201).json(usuarioCreado);
  } catch (error: any) {
    if (error?.code === '23505') {
      res.status(409).json({
        mensaje: 'Ya existe un usuario con ese número de cuenta o correo institucional.',
      });
      return;
    }
    console.error('Error al crear usuario:', error);
    res.status(500).json({ mensaje: 'Error interno del servidor al crear el usuario.' });
  }
};

/**
 * PATCH /api/admin/usuarios/:id/activo
 * Recibe id por params y activo por body. UPDATE Usuario SET activo = $1 WHERE id_usuario = $2;
 */
export const toggleUsuarioActivo = async (req: AuthRequest, res: Response): Promise<void> => {
  const id = Number(req.params.id);
  const { activo } = req.body ?? {};

  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ mensaje: 'El id del usuario no es válido.' });
    return;
  }

  if (typeof activo !== 'boolean') {
    res.status(400).json({ mensaje: 'El campo activo (boolean) es obligatorio en el body.' });
    return;
  }

  try {
    const checkUser = await pool.query(
      'SELECT numero_cuenta FROM Usuario WHERE id_usuario = $1 LIMIT 1;',
      [id]
    );

    if (checkUser.rowCount === 0) {
      res.status(404).json({ mensaje: 'Usuario no encontrado.' });
      return;
    }

    if (checkUser.rows[0].numero_cuenta === 'ADMIN001') {
      res.status(403).json({
        mensaje:
          'Violación de seguridad: No se puede desactivar la cuenta del administrador principal del sistema.',
      });
      return;
    }

    const { rows, rowCount } = await pool.query(
      `UPDATE Usuario
       SET activo = $1,
           token_version = token_version + CASE WHEN $1::boolean THEN 0 ELSE 1 END
       WHERE id_usuario = $2
       RETURNING id_usuario, numero_cuenta, correo_institucional, id_rol, activo;`,
      [activo, id]
    );

    if (rowCount === 0) {
      res.status(404).json({ mensaje: 'Usuario no encontrado.' });
      return;
    }

    await registrarAuditoria({
      accion: activo ? 'ACTIVAR' : 'DESACTIVAR',
      entidad: 'Usuario',
      idEntidad: rows[0].id_usuario,
      detalle: `Cuenta ${rows[0].numero_cuenta} ${activo ? 'activada' : 'desactivada'}.`,
      req,
    });

    res.status(200).json(rows[0]);
  } catch (error) {
    console.error('Error al actualizar estado del usuario:', error);
    res.status(500).json({ mensaje: 'Error interno del servidor al actualizar el estado del usuario.' });
  }
};

// ============================================================================
// 2. CATÁLOGO DE DOCENTES (Docente y Usuario)
// ============================================================================

/**
 * PATCH /api/admin/usuarios/:id
 * Edita numero_cuenta, correo_institucional y/o contrasena (solo los campos enviados).
 * Compatibilidad: si el body solo trae { activo }, delega en toggleUsuarioActivo.
 */
export const editarUsuario = async (req: AuthRequest, res: Response): Promise<void> => {
  const body = req.body ?? {};
  const traeCuenta = body.numero_cuenta !== undefined;
  const traeCorreo = body.correo_institucional !== undefined;
  const traeContrasena = body.contrasena !== undefined && body.contrasena !== '';

  if (!traeCuenta && !traeCorreo && !traeContrasena) {
    await toggleUsuarioActivo(req, res);
    return;
  }

  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ mensaje: 'El id del usuario no es válido.' });
    return;
  }

  const numeroCuenta = traeCuenta ? String(body.numero_cuenta).trim() : null;
  const correo = traeCorreo ? String(body.correo_institucional).trim().toLowerCase() : null;

  if (traeCuenta && !numeroCuenta) {
    res.status(400).json({ mensaje: 'El número de cuenta no puede quedar vacío.' });
    return;
  }
  if (traeCorreo && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo as string)) {
    res.status(400).json({ mensaje: 'El correo institucional no tiene un formato válido.' });
    return;
  }
  if (traeContrasena) {
    const errorContrasena = validarContrasena(body.contrasena);
    if (errorContrasena) {
      res.status(400).json({ mensaje: errorContrasena });
      return;
    }
  }

  try {
    const checkUser = await pool.query(
      'SELECT numero_cuenta FROM Usuario WHERE id_usuario = $1 LIMIT 1;',
      [id]
    );
    if (checkUser.rowCount === 0) {
      res.status(404).json({ mensaje: 'Usuario no encontrado.' });
      return;
    }
    if (checkUser.rows[0].numero_cuenta === CUENTA_ADMIN_PRINCIPAL) {
      // SEG-17: ningún otro administrador puede cambiar correo ni contraseña de ADMIN001
      // (sería una toma de control de la cuenta principal). Solo ella misma puede hacerlo.
      if (Number(req.user?.id_usuario) !== id) {
        res.status(403).json({
          mensaje: 'Solo el administrador principal puede modificar los datos de su propia cuenta.',
        });
        return;
      }
      if (traeCuenta && numeroCuenta !== CUENTA_ADMIN_PRINCIPAL) {
        res.status(403).json({
          mensaje: 'No se puede cambiar el número de cuenta del administrador principal del sistema.',
        });
        return;
      }
    }

    const hashContrasena = traeContrasena
      ? await bcrypt.hash(String(body.contrasena), await bcrypt.genSalt(10))
      : null;

    const { rows, rowCount } = await pool.query(
      `UPDATE Usuario
       SET numero_cuenta = COALESCE($1, numero_cuenta),
           correo_institucional = COALESCE($2, correo_institucional),
           contrasena = COALESCE($3, contrasena),
           token_version = token_version + $5::int
       WHERE id_usuario = $4
       RETURNING id_usuario, numero_cuenta, correo_institucional, id_rol, activo;`,
      [numeroCuenta, correo, hashContrasena, id, traeContrasena ? 1 : 0]
    );

    if (rowCount === 0) {
      res.status(404).json({ mensaje: 'Usuario no encontrado.' });
      return;
    }

    const cambiosUsuario: string[] = [];
    if (traeCuenta) cambiosUsuario.push(`cuenta -> ${rows[0].numero_cuenta}`);
    if (traeCorreo) cambiosUsuario.push(`correo -> ${rows[0].correo_institucional}`);
    if (traeContrasena) cambiosUsuario.push('contraseña actualizada');

    await registrarAuditoria({
      accion: 'ACTUALIZAR',
      entidad: 'Usuario',
      idEntidad: rows[0].id_usuario,
      detalle: `Usuario ${rows[0].numero_cuenta} actualizado (${cambiosUsuario.join(', ')}).`,
      req,
    });

    res.status(200).json(rows[0]);
  } catch (error: any) {
    if (error?.code === '23505') {
      res.status(409).json({
        mensaje: 'Ya existe otro usuario con ese número de cuenta o correo institucional.',
      });
      return;
    }
    console.error('Error al editar usuario:', error);
    res.status(500).json({ mensaje: 'Error interno del servidor al editar el usuario.' });
  }
};

/**
 * GET /api/admin/docentes
 * INNER JOIN entre Docente y Usuario para devolver: id_docente, id_usuario,
 * nombre completo, departamento y estado activo del usuario.
 */
export const listarDocentesAdmin = async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { rows } = await pool.query(
      `SELECT d.id_docente,
              d.id_usuario,
              d.nombre,
              d.apellido,
              (d.nombre || ' ' || d.apellido) AS nombre_completo,
              d.departamento,
              u.numero_cuenta,
              u.correo_institucional,
              u.activo
       FROM Docente d
       INNER JOIN Usuario u ON u.id_usuario = d.id_usuario
       ORDER BY d.id_docente ASC;`
    );

    res.status(200).json(rows);
  } catch (error) {
    console.error('Error al listar docentes para administración:', error);
    res.status(500).json({ mensaje: 'Error interno del servidor al listar docentes.' });
  }
};

export const obtenerDocentesAdmin = listarDocentesAdmin;

/**
 * POST /api/admin/docentes
 * Recibe datos, verifica si el usuario existe o lo crea, y luego hace INSERT INTO Docente.
 */
export const crearDocente = async (req: AuthRequest, res: Response): Promise<void> => {
  const {
    id_usuario,
    numero_cuenta,
    correo_institucional,
    correo,
    contrasena,
    nombre,
    apellido,
    nombre_completo,
    departamento,
    area,
  } = req.body ?? {};

  const deptoFinal = String(departamento || area || '').trim();
  const nombreRaw = String(nombre_completo || nombre || '').trim();
  let nombreFinal = String(nombre || '').trim();
  let apellidoFinal = String(apellido || '').trim();

  if (!apellidoFinal && nombreRaw) {
    const partes = nombreRaw.split(/\s+/);
    if (partes.length > 1) {
      nombreFinal = partes[0];
      apellidoFinal = partes.slice(1).join(' ');
    } else {
      nombreFinal = partes[0];
      apellidoFinal = '-';
    }
  }

  if (!nombreFinal || !deptoFinal) {
    res.status(400).json({
      mensaje: 'El nombre del docente y el departamento son obligatorios.',
    });
    return;
  }

  if (contrasena) {
    const errorContrasena = validarContrasena(contrasena);
    if (errorContrasena) {
      res.status(400).json({ mensaje: errorContrasena });
      return;
    }
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    let contrasenaTemporal: string | null = null;
    let usuarioId: number | null = id_usuario ? Number(id_usuario) : null;
    const correoFinal = String(correo_institucional || correo || '').trim().toLowerCase();
    const cuentaFinal = String(numero_cuenta || '').trim();

    // 1. Verificar si el usuario ya existe
    if (usuarioId) {
      const userCheck = await client.query(
        'SELECT id_usuario FROM Usuario WHERE id_usuario = $1 LIMIT 1;',
        [usuarioId]
      );
      if (userCheck.rows.length === 0) {
        usuarioId = null;
      }
    }

    if (!usuarioId && (cuentaFinal || correoFinal)) {
      const userCheck = await client.query(
        `SELECT id_usuario
         FROM Usuario
         WHERE ($1 <> '' AND LOWER(numero_cuenta) = LOWER($1))
            OR ($2 <> '' AND LOWER(correo_institucional) = LOWER($2))
         LIMIT 1;`,
        [cuentaFinal, correoFinal]
      );
      if (userCheck.rows.length > 0) {
        usuarioId = userCheck.rows[0].id_usuario;
      }
    }

    // 2. Si el usuario no existe, crearlo con rol Docente (id_rol = 3)
    if (!usuarioId) {
      const nextSeq = await client.query('SELECT COALESCE(MAX(id_usuario), 0) + 1 AS prox FROM Usuario;');
      const proxNum = nextSeq.rows[0].prox;
      const cuentaGenerada = cuentaFinal || `DOC${String(proxNum).padStart(3, '0')}`;
      const correoGenerado =
        correoFinal || `${cuentaGenerada.toLowerCase()}@escuela.edu`;
      // SEG-06: sin contraseña por defecto. Si no se envía una, se genera una temporal aleatoria
      // que se devuelve una sola vez en la respuesta para que el administrador la entregue.
      contrasenaTemporal = contrasena ? null : crypto.randomBytes(12).toString('base64url');
      const passwordPlana = contrasena ? String(contrasena) : (contrasenaTemporal as string);
      const salt = await bcrypt.genSalt(10);
      const hashContrasena = await bcrypt.hash(passwordPlana, salt);

      const nuevoUsuario = await client.query(
        `INSERT INTO Usuario (numero_cuenta, correo_institucional, contrasena, id_rol, activo)
         VALUES ($1, $2, $3, 3, TRUE)
         RETURNING id_usuario;`,
        [cuentaGenerada, correoGenerado, hashContrasena]
      );
      usuarioId = nuevoUsuario.rows[0].id_usuario;
    }

    // 3. Insertar en Docente
    const docenteInsert = await client.query(
      `INSERT INTO Docente (id_usuario, nombre, apellido, departamento)
       VALUES ($1, $2, $3, $4)
       RETURNING id_docente, id_usuario, nombre, apellido, departamento;`,
      [usuarioId, nombreFinal, apellidoFinal, deptoFinal]
    );

    const usuarioDatos = await client.query(
      `SELECT numero_cuenta, correo_institucional, activo
       FROM Usuario
       WHERE id_usuario = $1;`,
      [usuarioId]
    );

    await client.query('COMMIT');

    const d = docenteInsert.rows[0];
    const u = usuarioDatos.rows[0] ?? {};

    await registrarAuditoria({
      accion: 'CREAR',
      entidad: 'Docente',
      idEntidad: d.id_docente,
      detalle: `Docente ${d.nombre} ${d.apellido} (${u.numero_cuenta || `usuario #${d.id_usuario}`}) registrado en departamento ${d.departamento}.`,
      req,
    });

    res.status(201).json({
      id_docente: d.id_docente,
      id_usuario: d.id_usuario,
      nombre: d.nombre,
      apellido: d.apellido,
      nombre_completo: `${d.nombre} ${d.apellido}`.trim(),
      departamento: d.departamento,
      numero_cuenta: u.numero_cuenta,
      correo_institucional: u.correo_institucional,
      activo: u.activo ?? true,
      // Solo presente si el sistema generó la contraseña; no se guarda en bitácora ni en logs.
      ...(contrasenaTemporal ? { contrasena_temporal: contrasenaTemporal } : {}),
    });
  } catch (error: any) {
    await client.query('ROLLBACK');
    if (error?.code === '23505') {
      res.status(409).json({
        mensaje: 'El usuario o docente ya se encuentra registrado.',
      });
      return;
    }
    console.error('Error al crear docente:', error);
    res.status(500).json({ mensaje: 'Error interno del servidor al crear el docente.' });
  } finally {
    client.release();
  }
};

/**
 * DELETE /api/admin/docentes/:id
 * Si el docente ya tiene CRNs o evaluaciones asociadas (error de llave foránea 23503),
 * desactiva su cuenta en Usuario (baja lógica) y responde HTTP 200;
 * si no tiene dependencias, realiza el borrado físico.
 */
export const eliminarDocente = async (req: AuthRequest, res: Response): Promise<void> => {
  const id = Number(req.params.id);

  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ mensaje: 'El id del docente no es válido.' });
    return;
  }

  try {
    const existe = await pool.query(
      `SELECT d.id_docente, d.id_usuario, d.nombre, d.apellido, u.numero_cuenta
       FROM Docente d
       LEFT JOIN Usuario u ON u.id_usuario = d.id_usuario
       WHERE d.id_docente = $1
       LIMIT 1;`,
      [id]
    );

    if (existe.rowCount === 0) {
      res.status(404).json({ mensaje: 'Docente no encontrado.' });
      return;
    }

    const docInfo = existe.rows[0];
    const etiquetaDocente = `${docInfo.nombre} ${docInfo.apellido}`.trim() +
      (docInfo.numero_cuenta ? ` (${docInfo.numero_cuenta})` : '');

    try {
      await pool.query('DELETE FROM Docente WHERE id_docente = $1;', [id]);
      await registrarAuditoria({
        accion: 'ELIMINAR',
        entidad: 'Docente',
        idEntidad: id,
        detalle: `Docente ${etiquetaDocente} eliminado del catálogo.`,
        req,
      });
      res.status(200).json({
        mensaje: 'Docente eliminado correctamente.',
        bajaLogica: false,
      });
      return;
    } catch (deleteErr: any) {
      if (deleteErr?.code === '23503') {
        await pool.query(
          'UPDATE Usuario SET activo = FALSE, token_version = token_version + 1 WHERE id_usuario = (SELECT id_usuario FROM Docente WHERE id_docente = $1);',
          [id]
        );
        await registrarAuditoria({
          accion: 'DESACTIVAR',
          entidad: 'Docente',
          idEntidad: id,
          detalle: `Baja lógica del docente ${etiquetaDocente} (cuenta desactivada por tener CRNs o evaluaciones asociadas).`,
          req,
        });
        res.status(200).json({
          mensaje:
            'El docente cuenta con CRNs o evaluaciones asociadas; se realizó la baja lógica desactivando su usuario.',
          bajaLogica: true,
        });
        return;
      }
      throw deleteErr;
    }
  } catch (error) {
    console.error('Error al eliminar docente:', error);
    res.status(500).json({ mensaje: 'Error interno del servidor al eliminar el docente.' });
  }
};

// ============================================================================
// 3. CATÁLOGO DE MATERIAS Y CRN (Materia, CRN, CicloEscolar)
// ============================================================================

/**
 * GET /api/admin/materias
 * JOIN múltiple para devolver la lista de CRNs con su nombre de materia,
 * docente asignado (si lo hay) y ciclo escolar.
 */
export const listarMateriasCRN = async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { rows } = await pool.query(
      `SELECT c.id_crn,
              c.crn,
              m.id_materia,
              m.clave,
              m.nombre AS nombre_materia,
              m.nombre,
              m.creditos,
              d.id_docente,
              CASE
                WHEN d.id_docente IS NOT NULL THEN (d.nombre || ' ' || d.apellido)
                ELSE NULL
              END AS docente_asignado,
              ce.id_ciclo,
              ce.nombre AS ciclo_escolar
       FROM Materia m
       LEFT JOIN CRN c ON c.id_materia = m.id_materia
       LEFT JOIN Docente d ON d.id_docente = c.id_docente
       LEFT JOIN CicloEscolar ce ON ce.id_ciclo = c.id_ciclo
       ORDER BY c.crn ASC NULLS LAST, m.id_materia ASC;`
    );

    res.status(200).json(rows);
  } catch (error) {
    console.error('Error al listar materias y CRN:', error);
    res.status(500).json({ mensaje: 'Error interno del servidor al listar materias y CRN.' });
  }
};

export const obtenerMateriasCRN = listarMateriasCRN;

/**
 * POST /api/admin/materias
 * Inserta en la tabla Materia (recibiendo clave, nombre, creditos).
 * Si opcionalmente se envía crn e id_docente, también registra la asignación en CRN.
 */
export const crearMateria = async (req: AuthRequest, res: Response): Promise<void> => {
  const { clave, nombre, creditos, crn, id_docente, id_ciclo } = req.body ?? {};

  if (!clave || !nombre || creditos === undefined || creditos === null || creditos === '') {
    res.status(400).json({
      mensaje: 'Los campos clave, nombre y creditos son obligatorios.',
    });
    return;
  }

  const creditosNum = Number(creditos);
  if (Number.isNaN(creditosNum) || creditosNum < 0) {
    res.status(400).json({ mensaje: 'El campo creditos debe ser un número válido.' });
    return;
  }

  try {
    // SEG-11: Materia y CRN se crean en una sola transacción; si falla el CRN
    // (p. ej. número duplicado) no queda una materia huérfana a medias.
    const resultado = await enTransaccion(async (client) => {
      const { rows } = await client.query(
        `INSERT INTO Materia (clave, nombre, creditos)
         VALUES ($1, $2, $3)
         RETURNING id_materia, clave, nombre, creditos;`,
        [String(clave).trim().toUpperCase(), String(nombre).trim(), creditosNum]
      );
      const materia = rows[0];

      if (!(crn && id_docente)) return { materia, crnCreado: null as any, cicloId: null as number | null };

      let cicloId = id_ciclo ? Number(id_ciclo) : null;
      if (!cicloId) {
        const cicloActivo = await client.query(
          'SELECT id_ciclo FROM CicloEscolar WHERE activo = TRUE ORDER BY id_ciclo DESC LIMIT 1;'
        );
        cicloId = cicloActivo.rows[0]?.id_ciclo ?? 1;
      }

      const crnInsert = await client.query(
        `INSERT INTO CRN (id_docente, id_materia, id_ciclo, crn)
         VALUES ($1, $2, $3, $4)
         RETURNING id_crn, crn, id_docente, id_ciclo;`,
        [Number(id_docente), materia.id_materia, cicloId, Number(crn)]
      );
      return { materia, crnCreado: crnInsert.rows[0], cicloId };
    });

    const { materia: materiaCreada, crnCreado, cicloId } = resultado;

    await registrarAuditoria({
      accion: 'CREAR',
      entidad: 'Materia',
      idEntidad: materiaCreada.id_materia,
      detalle: `Materia ${materiaCreada.clave} - ${materiaCreada.nombre} (${materiaCreada.creditos} créditos) creada.`,
      req,
    });

    if (crnCreado) {
      await registrarAuditoria({
        accion: 'CREAR',
        entidad: 'CRN',
        idEntidad: crnCreado.id_crn,
        detalle: `CRN ${crnCreado.crn} creado para materia ${materiaCreada.clave} - ${materiaCreada.nombre} (docente ID ${id_docente}, ciclo ID ${cicloId}).`,
        req,
      });

      res.status(201).json({
        ...materiaCreada,
        nombre_materia: materiaCreada.nombre,
        ...crnCreado,
      });
      return;
    }

    res.status(201).json({
      ...materiaCreada,
      nombre_materia: materiaCreada.nombre,
    });
  } catch (error: any) {
    if (error?.code === PG_UNIQUE_VIOLATION) {
      res.status(409).json({
        mensaje: 'Ya existe una materia con esa clave o CRN.',
      });
      return;
    }
    if (error?.code === '23503') {
      res.status(400).json({ mensaje: 'El docente o el ciclo indicado no existe.' });
      return;
    }
    console.error('Error al crear materia:', error);
    res.status(500).json({ mensaje: 'Error interno del servidor al crear la materia.' });
  }
};

/**
 * DELETE /api/admin/materias/:id
 * Permite eliminar el registro en CRN o Materia manejando errores de llave foránea (23503)
 * con HTTP 409 si ya cuenta con inscripciones o evaluaciones.
 */
export const eliminarMateriaCRN = async (req: AuthRequest, res: Response): Promise<void> => {
  const id = Number(req.params.id);

  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ mensaje: 'El identificador proporcionado no es válido.' });
    return;
  }

  try {
    // 1. Buscar si el identificador corresponde a un registro en CRN (por id_crn o número de crn)
    const crnCheck = await pool.query(
      `SELECT c.id_crn, c.crn, c.id_materia, m.clave, m.nombre
       FROM CRN c
       LEFT JOIN Materia m ON m.id_materia = c.id_materia
       WHERE c.id_crn = $1 OR c.crn = $1
       LIMIT 1;`,
      [id]
    );

    if (crnCheck.rowCount && crnCheck.rowCount > 0) {
      const { id_crn, crn, id_materia, clave, nombre } = crnCheck.rows[0];

      // SEG-11: borrar el CRN y, si queda sin CRNs, su Materia, de forma atómica.
      const eliminoMateria = await enTransaccion(async (client) => {
        await client.query('DELETE FROM CRN WHERE id_crn = $1;', [id_crn]);
        // Si la materia ya no tiene ningún otro CRN asociado, eliminar también la Materia
        const otrosCrn = await client.query('SELECT 1 FROM CRN WHERE id_materia = $1 LIMIT 1;', [
          id_materia,
        ]);
        if (otrosCrn.rowCount === 0) {
          await client.query('DELETE FROM Materia WHERE id_materia = $1;', [id_materia]);
          return true;
        }
        return false;
      });

      const etiquetaMat = clave && nombre ? `${clave} - ${nombre}` : `materia #${id_materia}`;
      await registrarAuditoria({
        accion: 'ELIMINAR',
        entidad: 'CRN',
        idEntidad: id_crn,
        detalle: `CRN ${crn} (${etiquetaMat}) eliminado${eliminoMateria ? ' junto con la materia sin asignaciones' : ''}.`,
        req,
      });

      res.status(200).json({ mensaje: 'Materia / CRN eliminado correctamente.' });
      return;
    }

    // 2. Si no era un CRN, intentar eliminar directamente de la tabla Materia por id_materia
    const materiaDel = await pool.query(
      'DELETE FROM Materia WHERE id_materia = $1 RETURNING id_materia, clave, nombre;',
      [id]
    );
    if (materiaDel.rowCount === 0) {
      res.status(404).json({ mensaje: 'Materia o CRN no encontrado.' });
      return;
    }

    const matEliminada = materiaDel.rows[0];
    await registrarAuditoria({
      accion: 'ELIMINAR',
      entidad: 'Materia',
      idEntidad: matEliminada.id_materia,
      detalle: `Materia ${matEliminada.clave} - ${matEliminada.nombre} eliminada.`,
      req,
    });

    res.status(200).json({ mensaje: 'Materia eliminada correctamente.' });
  } catch (error: any) {
    if (error?.code === '23503') {
      res.status(409).json({
        mensaje:
          'No se puede eliminar la materia o CRN porque ya cuenta con inscripciones o evaluaciones registradas.',
      });
      return;
    }
    console.error('Error al eliminar materia o CRN:', error);
    res.status(500).json({ mensaje: 'Error interno del servidor al eliminar la materia o CRN.' });
  }
};

// ============================================================================
// 4. CATÁLOGO DE PREGUNTAS DOCENTES (Pregunta)
// ============================================================================

/**
 * GET /api/admin/preguntas
 * SELECT * FROM Pregunta ORDER BY id_pregunta ASC;
 */
export const listarPreguntas = async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { rows } = await pool.query('SELECT * FROM Pregunta ORDER BY id_pregunta ASC;');

    const preguntasNormalizadas = rows.map((r) => ({
      ...r,
      texto: r.texto ?? r.texto_pregunta,
      texto_pregunta: r.texto_pregunta ?? r.texto,
      dimension: r.dimension ?? 'Evaluación Docente',
    }));

    res.status(200).json(preguntasNormalizadas);
  } catch (error) {
    console.error('Error al listar preguntas:', error);
    res.status(500).json({ mensaje: 'Error interno del servidor al listar las preguntas.' });
  }
};

/**
 * POST /api/admin/preguntas
 * INSERT INTO Pregunta (texto_pregunta, dimension) VALUES (...)
 * Con fallback automático al esquema (numero, texto, activa) de sql/carga_inicial.sql.
 */
export const crearPregunta = async (req: AuthRequest, res: Response): Promise<void> => {
  const { texto_pregunta, texto, dimension, categoria, numero } = req.body ?? {};
  const textoFinal = String(texto_pregunta ?? texto ?? '').trim();
  const dimensionFinal = String(dimension ?? categoria ?? 'General').trim();

  if (!textoFinal) {
    res.status(400).json({ mensaje: 'El texto de la pregunta es obligatorio.' });
    return;
  }

  try {
    try {
      const { rows } = await pool.query(
        `INSERT INTO Pregunta (texto_pregunta, dimension)
         VALUES ($1, $2)
         RETURNING *;`,
        [textoFinal, dimensionFinal]
      );
      const fila = rows[0];
      await registrarAuditoria({
        accion: 'CREAR',
        entidad: 'Pregunta',
        idEntidad: fila.id_pregunta,
        detalle: `Pregunta creada (${dimensionFinal}): "${textoFinal.slice(0, 120)}${textoFinal.length > 120 ? '…' : ''}".`,
        req,
      });
      res.status(201).json({
        ...fila,
        texto: fila.texto ?? fila.texto_pregunta,
        texto_pregunta: fila.texto_pregunta ?? fila.texto,
        dimension: fila.dimension ?? dimensionFinal,
      });
      return;
    } catch (dbErr: any) {
      // Fallback si la tabla Pregunta tiene las columnas (numero, texto, activa) de carga_inicial.sql
      if (dbErr?.code === '42703') {
        const numQuery = await pool.query(
          'SELECT COALESCE(MAX(numero), 0) + 1 AS siguiente FROM Pregunta;'
        );
        const numeroFinal = numero ? Number(numero) : Number(numQuery.rows[0].siguiente);

        const { rows } = await pool.query(
          `INSERT INTO Pregunta (numero, texto, activa)
           VALUES ($1, $2, TRUE)
           RETURNING *;`,
          [numeroFinal, textoFinal]
        );
        const fila = rows[0];
        await registrarAuditoria({
          accion: 'CREAR',
          entidad: 'Pregunta',
          idEntidad: fila.id_pregunta,
          detalle: `Pregunta #${numeroFinal} creada (${dimensionFinal}): "${textoFinal.slice(0, 120)}${textoFinal.length > 120 ? '…' : ''}".`,
          req,
        });
        res.status(201).json({
          ...fila,
          texto: fila.texto,
          texto_pregunta: fila.texto,
          dimension: dimensionFinal,
        });
        return;
      }
      throw dbErr;
    }
  } catch (error: any) {
    if (error?.code === '23505') {
      res.status(409).json({ mensaje: 'Ya existe una pregunta con ese número.' });
      return;
    }
    console.error('Error al crear pregunta:', error);
    res.status(500).json({ mensaje: 'Error interno del servidor al crear la pregunta.' });
  }
};

/**
 * DELETE /api/admin/preguntas/:id
 * DELETE FROM Pregunta WHERE id_pregunta = $1;
 * Maneja errores de llave foránea si la pregunta ya tiene respuestas asociadas.
 */
export const eliminarPregunta = async (req: AuthRequest, res: Response): Promise<void> => {
  const id = Number(req.params.id);

  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ mensaje: 'El id de la pregunta no es válido.' });
    return;
  }

  try {
    const { rows, rowCount } = await pool.query(
      'DELETE FROM Pregunta WHERE id_pregunta = $1 RETURNING *;',
      [id]
    );

    if (rowCount === 0) {
      res.status(404).json({ mensaje: 'Pregunta no encontrada.' });
      return;
    }

    const textoEliminado = String(rows[0]?.texto ?? rows[0]?.texto_pregunta ?? '').trim();
    await registrarAuditoria({
      accion: 'ELIMINAR',
      entidad: 'Pregunta',
      idEntidad: id,
      detalle: `Pregunta #${id} eliminada${textoEliminado ? `: "${textoEliminado.slice(0, 120)}${textoEliminado.length > 120 ? '…' : ''}"` : ''}.`,
      req,
    });

    res.status(200).json({ mensaje: 'Pregunta eliminada correctamente.' });
  } catch (error: any) {
    // 23503 = foreign_key_violation en PostgreSQL
    if (error?.code === '23503') {
      res.status(409).json({
        mensaje:
          'No se puede eliminar la pregunta porque ya cuenta con respuestas registradas en evaluaciones.',
      });
      return;
    }
    console.error('Error al eliminar pregunta:', error);
    res.status(500).json({ mensaje: 'Error interno del servidor al eliminar la pregunta.' });
  }
};

// ============================================================================
// 5. CATÁLOGO DE PERIODOS / CICLOS ESCOLARES (CicloEscolar)
// ============================================================================

/** Valida una fecha en formato AAAA-MM-DD y que exista en el calendario. */
const esFechaValida = (valor: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(valor)) return false;
  const [a, m, d] = valor.split('-').map(Number);
  const fecha = new Date(Date.UTC(a, m - 1, d));
  return fecha.getUTCFullYear() === a && fecha.getUTCMonth() === m - 1 && fecha.getUTCDate() === d;
};

/**
 * POST /api/admin/ciclos
 * INSERT INTO CicloEscolar (nombre, fecha_inicio_eval, fecha_cierre_eval, activo)
 */
export const crearCiclo = async (req: AuthRequest, res: Response): Promise<void> => {
  const { nombre, fecha_inicio_eval, fecha_cierre_eval, inicio, fin, activo } = req.body ?? {};

  const fechaInicio = fecha_inicio_eval || inicio;
  const fechaCierre = fecha_cierre_eval || fin;
  const esActivo = Boolean(activo ?? false);

  if (!nombre || !fechaInicio || !fechaCierre) {
    res.status(400).json({
      mensaje: 'Los campos nombre, fecha_inicio_eval y fecha_cierre_eval son obligatorios.',
    });
    return;
  }
  if (!esFechaValida(String(fechaInicio)) || !esFechaValida(String(fechaCierre))) {
    res.status(400).json({ mensaje: 'Las fechas deben tener el formato AAAA-MM-DD.' });
    return;
  }
  if (String(fechaCierre) < String(fechaInicio)) {
    res.status(400).json({ mensaje: 'La fecha de cierre no puede ser anterior a la fecha de apertura.' });
    return;
  }

  try {
    // SEG-10: desactivar el ciclo anterior y crear el nuevo es una sola operación.
    // Si el INSERT falla, el ROLLBACK deja activo el ciclo que ya estaba (antes quedaba
    // el sistema sin ningún ciclo activo).
    const rows = await enTransaccion(async (client) => {
      if (esActivo) {
        await bloquearCambioCicloActivo(client);
        await client.query('UPDATE CicloEscolar SET activo = FALSE WHERE activo = TRUE;');
      }
      const insert = await client.query(
        `INSERT INTO CicloEscolar (nombre, fecha_inicio_eval, fecha_cierre_eval, activo)
         VALUES ($1, $2, $3, $4)
         RETURNING id_ciclo, nombre, fecha_inicio_eval, fecha_cierre_eval, activo;`,
        [String(nombre).trim(), fechaInicio, fechaCierre, esActivo]
      );
      return insert.rows;
    });

    await registrarAuditoria({
      accion: 'CREAR',
      entidad: 'CicloEscolar',
      idEntidad: rows[0].id_ciclo,
      detalle: `Ciclo escolar "${rows[0].nombre}" creado (apertura: ${fechaInicio}, cierre: ${fechaCierre}, estado: ${esActivo ? 'Activo' : 'Cerrado'}).`,
      req,
    });

    res.status(201).json(rows[0]);
  } catch (error: any) {
    if (error?.code === PG_UNIQUE_VIOLATION) {
      // El índice único parcial uq_ciclo_unico_activo detectó otro ciclo activo (petición concurrente).
      res.status(409).json({ mensaje: 'Ya hay otro ciclo activo. Intenta de nuevo.' });
      return;
    }
    console.error('Error al crear ciclo escolar:', error);
    res.status(500).json({ mensaje: 'Error interno del servidor al crear el ciclo escolar.' });
  }
};

class CicloNoEncontrado extends Error {}

/**
 * PATCH /api/admin/ciclos/:id/activo
 * Al marcar un ciclo como activo = TRUE, primero hace UPDATE CicloEscolar SET activo = FALSE;
 * a toda la tabla para garantizar que solo exista un ciclo activo a la vez, y luego actualiza el específico.
 */
export const toggleCicloActivo = async (req: AuthRequest, res: Response): Promise<void> => {
  const id = Number(req.params.id);
  const activo = req.body?.activo !== undefined ? Boolean(req.body.activo) : true;

  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ mensaje: 'El id del ciclo escolar no es válido.' });
    return;
  }

  try {
    // SEG-10: desactivar los demás y activar este en una transacción. Si el ciclo no
    // existe se hace ROLLBACK, así un id inválido ya no deja el sistema sin ciclo activo.
    const rows = await enTransaccion(async (client) => {
      if (activo) {
        await bloquearCambioCicloActivo(client);
        await client.query(
          'UPDATE CicloEscolar SET activo = FALSE WHERE activo = TRUE AND id_ciclo <> $1;',
          [id]
        );
      }
      const upd = await client.query(
        `UPDATE CicloEscolar
         SET activo = $1
         WHERE id_ciclo = $2
         RETURNING id_ciclo, nombre, fecha_inicio_eval, fecha_cierre_eval, activo;`,
        [activo, id]
      );
      if (upd.rowCount === 0) throw new CicloNoEncontrado();
      return upd.rows;
    });

    await registrarAuditoria({
      accion: activo ? 'ACTIVAR' : 'DESACTIVAR',
      entidad: 'CicloEscolar',
      idEntidad: rows[0].id_ciclo,
      detalle: `Ciclo escolar "${rows[0].nombre}" ${activo ? 'habilitado como ciclo activo' : 'marcado como cerrado'}.`,
      req,
    });

    res.status(200).json(rows[0]);
  } catch (error: any) {
    if (error instanceof CicloNoEncontrado) {
      res.status(404).json({ mensaje: 'Ciclo escolar no encontrado.' });
      return;
    }
    if (error?.code === PG_UNIQUE_VIOLATION) {
      res.status(409).json({ mensaje: 'Ya hay otro ciclo activo. Intenta de nuevo.' });
      return;
    }
    console.error('Error al actualizar el estado del ciclo escolar:', error);
    res.status(500).json({ mensaje: 'Error interno del servidor al actualizar el ciclo escolar.' });
  }
};


/**
 * PATCH /api/admin/ciclos/:id y /api/admin/periodos/:id
 * Edita nombre, fecha_inicio_eval y/o fecha_cierre_eval (cualquier combinación).
 * Compatibilidad: si el body solo trae { activo }, delega en toggleCicloActivo.
 */
export const editarCiclo = async (req: AuthRequest, res: Response): Promise<void> => {
  const body = req.body ?? {};
  const traeNombre = body.nombre !== undefined;
  const traeInicio = body.fecha_inicio_eval !== undefined;
  const traeCierre = body.fecha_cierre_eval !== undefined;

  if (!traeNombre && !traeInicio && !traeCierre) {
    await toggleCicloActivo(req, res);
    return;
  }

  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ mensaje: 'El id del ciclo escolar no es válido.' });
    return;
  }

  const nombre = traeNombre ? String(body.nombre).trim() : null;
  const inicio = traeInicio ? String(body.fecha_inicio_eval).trim() : null;
  const cierre = traeCierre ? String(body.fecha_cierre_eval).trim() : null;

  if (traeNombre && !nombre) {
    res.status(400).json({ mensaje: 'El nombre del ciclo no puede quedar vacío.' });
    return;
  }
  if ((inicio !== null && !esFechaValida(inicio)) || (cierre !== null && !esFechaValida(cierre))) {
    res.status(400).json({ mensaje: 'Las fechas deben tener el formato AAAA-MM-DD.' });
    return;
  }

  try {
    const actual = await pool.query(
      `SELECT nombre,
              to_char(fecha_inicio_eval, 'YYYY-MM-DD') AS inicio,
              to_char(fecha_cierre_eval, 'YYYY-MM-DD') AS cierre
       FROM CicloEscolar
       WHERE id_ciclo = $1;`,
      [id]
    );
    if (actual.rowCount === 0) {
      res.status(404).json({ mensaje: 'Ciclo escolar no encontrado.' });
      return;
    }

    // Se compara con la combinación final (lo enviado + lo que ya estaba guardado)
    const inicioFinal = inicio ?? actual.rows[0].inicio;
    const cierreFinal = cierre ?? actual.rows[0].cierre;
    if (inicioFinal && cierreFinal && cierreFinal < inicioFinal) {
      res.status(400).json({
        mensaje: 'La fecha de cierre no puede ser anterior a la fecha de apertura.',
      });
      return;
    }

    const { rows, rowCount } = await pool.query(
      `UPDATE CicloEscolar
       SET nombre = COALESCE($1, nombre),
           fecha_inicio_eval = COALESCE($2::date, fecha_inicio_eval),
           fecha_cierre_eval = COALESCE($3::date, fecha_cierre_eval)
       WHERE id_ciclo = $4
       RETURNING id_ciclo, nombre, fecha_inicio_eval, fecha_cierre_eval, activo;`,
      [nombre, inicio, cierre, id]
    );

    if (rowCount === 0) {
      res.status(404).json({ mensaje: 'Ciclo escolar no encontrado.' });
      return;
    }

    const cambiosCiclo: string[] = [];
    if (traeNombre && rows[0].nombre !== actual.rows[0].nombre) {
      cambiosCiclo.push(`nombre: "${actual.rows[0].nombre}" -> "${rows[0].nombre}"`);
    }
    if (traeInicio && inicioFinal !== actual.rows[0].inicio) {
      cambiosCiclo.push(`apertura: ${actual.rows[0].inicio} -> ${inicioFinal}`);
    }
    if (traeCierre && cierreFinal !== actual.rows[0].cierre) {
      cambiosCiclo.push(`cierre: ${actual.rows[0].cierre} -> ${cierreFinal}`);
    }

    await registrarAuditoria({
      accion: 'ACTUALIZAR',
      entidad: 'CicloEscolar',
      idEntidad: rows[0].id_ciclo,
      detalle: `Ciclo escolar "${rows[0].nombre}" actualizado${
        cambiosCiclo.length > 0 ? ` (${cambiosCiclo.join(', ')})` : ''
      }.`,
      req,
    });

    res.status(200).json(rows[0]);
  } catch (error) {
    console.error('Error al editar el ciclo escolar:', error);
    res.status(500).json({ mensaje: 'Error interno del servidor al editar el ciclo escolar.' });
  }
};
