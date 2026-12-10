import crypto from 'node:crypto';
import nodemailer, { Transporter } from 'nodemailer';
import type SMTPPool from 'nodemailer/lib/smtp-pool';

export interface ResultadoEnvioCorreo {
  messageId: string;
  simulado: boolean;
  previewUrl?: string;
}

export interface ResultadoVerificacionSmtp {
  ok: boolean;
  modo: 'dry-run' | 'smtp';
  detalle: string;
}

export interface ParametrosCorreoRecordatorio {
  destinatario: string;
  nombreAlumno: string;
  nombreCiclo: string;
  materiasPendientes: number;
  diasRestantes: number;
  fechaCierre: string;
  forzarDryRun?: boolean;
}

const ETHEREAL_HOST = 'smtp.ethereal.email';
const DEFAULT_BLOCKED_DOMAINS = 'escuela.edu';
const DEFAULT_LOCAL_FRONTEND_URL = 'http://localhost:8443';
const DEFAULT_FALLBACK_FROM =
  '"Sistema de Evaluación Docente" <noreply@evaluaciondocente.local>';

let transporterCache: Transporter<SMTPPool.SentMessageInfo> | null = null;
let transporterConfigHash: string | null = null;

/**
 * Escapa caracteres especiales de HTML para prevenir inyección HTML/XSS
 * en cualquier cadena interpolada dentro de plantillas de correo.
 */
export function escapeHtml(texto: string): string {
  return String(texto)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Determina si el servicio opera en modo simulación (dry-run).
 * Por seguridad, es true por defecto y solo se desactiva cuando
 * process.env.SMTP_DRY_RUN === 'false' (y no se fuerza dry-run en la llamada).
 */
export function esSmtpDryRun(forzarDryRun = false): boolean {
  return forzarDryRun || process.env.SMTP_DRY_RUN !== 'false';
}

/**
 * Devuelve la lista normalizada de dominios bloqueados para envíos SMTP reales.
 * Por defecto incluye 'escuela.edu' para evitar rebotes duros contra cuentas semilla.
 */
export function obtenerDominiosBloqueados(): string[] {
  const raw =
    process.env.SMTP_BLOCKED_DOMAINS === undefined
      ? DEFAULT_BLOCKED_DOMAINS
      : process.env.SMTP_BLOCKED_DOMAINS;

  return raw
    .split(',')
    .map((dominio) => dominio.trim().toLowerCase().replace(/^@+/, ''))
    .filter(Boolean);
}

/**
 * Indica si se permite explícitamente usar smtp.ethereal.email en producción
 * (solo para demostraciones temporales; requiere SMTP_ALLOW_ETHEREAL=true).
 */
export function permiteEtherealEnProduccion(): boolean {
  return process.env.SMTP_ALLOW_ETHEREAL === 'true';
}

function esHostEthereal(host: string): boolean {
  return host.trim().toLowerCase() === ETHEREAL_HOST;
}

function contieneHostLocal(valor: string): boolean {
  const normalizado = valor.trim().toLowerCase();
  return (
    normalizado.includes('localhost') ||
    normalizado.includes('127.0.0.1') ||
    normalizado.includes('[::1]')
  );
}

function contieneHostEthereal(valor: string): boolean {
  const normalizado = valor.trim().toLowerCase();
  return (
    normalizado.includes(ETHEREAL_HOST) ||
    normalizado.includes('ethereal.email')
  );
}

function contieneHostLocalOPrueba(valor: string): boolean {
  return contieneHostLocal(valor) || contieneHostEthereal(valor);
}

function validarDestinatario(destinatario: string): string {
  const limpio = String(destinatario ?? '').trim();
  if (!limpio || /[\r\n]/.test(limpio) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(limpio)) {
    throw new Error('La dirección de correo destinataria no es válida.');
  }
  return limpio;
}

export function validarDominioDestinatarioPermitido(destinatario: string, smtpHost: string): void {
  if (esHostEthereal(smtpHost)) {
    return;
  }

  const partes = destinatario.toLowerCase().split('@');
  const dominioDestino = partes[partes.length - 1]?.trim() ?? '';
  const bloqueados = obtenerDominiosBloqueados();

  const estaBloqueado = bloqueados.some(
    (bloqueado) =>
      dominioDestino === bloqueado || dominioDestino.endsWith(`.${bloqueado}`)
  );

  if (estaBloqueado) {
    throw new Error(
      `Envío bloqueado por seguridad (SMTP_BLOCKED_DOMAINS): el dominio "${dominioDestino}" no está permitido con el servidor SMTP "${smtpHost}".`
    );
  }
}

function obtenerPuertoSmtp(): number {
  const raw = process.env.SMTP_PORT?.trim();
  if (!raw) return 587;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
    throw new Error(`SMTP_PORT inválido: "${raw}".`);
  }
  return parsed;
}

export function validarConfiguracionSmtpReal(): {
  host: string;
  port: number;
  secure: boolean;
  requireTLS: boolean;
  user: string;
  pass: string;
  from: string;
  frontendUrl: string;
} {
  const esProduccion = process.env.NODE_ENV === 'production';
  const host = (process.env.SMTP_HOST ?? '').trim();
  const port = obtenerPuertoSmtp();
  const secure = process.env.SMTP_SECURE === 'true' || port === 465;
  const requireTLS = process.env.SMTP_REQUIRE_TLS !== 'false';
  const user = (process.env.SMTP_USER ?? '').trim();
  const pass = process.env.SMTP_PASS ?? '';
  const fromEnv = (process.env.SMTP_FROM ?? '').trim();
  const frontendEnv = (process.env.FRONTEND_URL ?? '').trim();
  const permitirEtherealEnProduccion = permiteEtherealEnProduccion();
  const usandoEtherealPermitido = permitirEtherealEnProduccion && esHostEthereal(host);

  if (esProduccion) {
    if (!frontendEnv) {
      throw new Error(
        'Configuración insegura en producción: falta FRONTEND_URL para enviar correos.'
      );
    }
    if (contieneHostLocalOPrueba(frontendEnv)) {
      throw new Error(
        'Configuración insegura en producción: FRONTEND_URL no puede apuntar a localhost ni a smtp.ethereal.email.'
      );
    }
    if (!host || contieneHostLocal(host) || (contieneHostEthereal(host) && !usandoEtherealPermitido)) {
      throw new Error(
        'Configuración insegura en producción: SMTP_HOST es obligatorio y no puede apuntar a localhost ni a smtp.ethereal.email.'
      );
    }
    if (!fromEnv) {
      throw new Error(
        'Configuración insegura en producción: falta SMTP_FROM para enviar correos.'
      );
    }
    if (contieneHostLocal(fromEnv) || (contieneHostEthereal(fromEnv) && !usandoEtherealPermitido)) {
      throw new Error(
        'Configuración insegura en producción: SMTP_FROM no puede apuntar a localhost ni a ethereal.email.'
      );
    }
  }

  if (!host) {
    throw new Error('SMTP_HOST no está configurado para realizar envíos SMTP reales.');
  }
  if (!user || !pass) {
    throw new Error('SMTP_USER y SMTP_PASS son obligatorios para realizar envíos SMTP reales.');
  }

  const from = fromEnv || user || DEFAULT_FALLBACK_FROM;
  const frontendUrl = (frontendEnv || DEFAULT_LOCAL_FRONTEND_URL).replace(/\/+$/, '');

  return { host, port, secure, requireTLS, user, pass, from, frontendUrl };
}

function obtenerFrontendUrlParaPlantilla(dryRun: boolean): string {
  const frontendEnv = (process.env.FRONTEND_URL ?? '').trim();
  if (!dryRun && process.env.NODE_ENV === 'production') {
    if (!frontendEnv || contieneHostLocalOPrueba(frontendEnv)) {
      throw new Error(
        'Configuración insegura en producción: FRONTEND_URL debe estar definido y no puede apuntar a localhost ni a smtp.ethereal.email.'
      );
    }
  }
  return (frontendEnv || DEFAULT_LOCAL_FRONTEND_URL).replace(/\/+$/, '');
}

/**
 * Obtiene (o inicializa de forma lazy) el transporter SMTP con pool y timeouts estrictos.
 * Nunca se instancia al importar el módulo y no debe invocarse cuando SMTP_DRY_RUN está activo.
 */
export function obtenerTransporter(): Transporter<SMTPPool.SentMessageInfo> {
  if (esSmtpDryRun()) {
    throw new Error(
      'No se puede abrir un transporter SMTP mientras SMTP_DRY_RUN esté activo.'
    );
  }

  const config = validarConfiguracionSmtpReal();
  const fingerprint = JSON.stringify({
    host: config.host,
    port: config.port,
    secure: config.secure,
    requireTLS: config.requireTLS,
    user: config.user,
  });

  if (transporterCache && transporterConfigHash === fingerprint) {
    return transporterCache;
  }

  if (transporterCache) {
    transporterCache.close();
  }

  const poolOptions: SMTPPool.Options = {
    pool: true,
    host: config.host,
    port: config.port,
    secure: config.secure,
    requireTLS: config.requireTLS,
    maxConnections: 3,
    rateDelta: 1000,
    rateLimit: 5,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    auth: {
      user: config.user,
      pass: config.pass,
    },
    tls: {
      minVersion: 'TLSv1.2',
      rejectUnauthorized: true,
    },
  };

  transporterCache = nodemailer.createTransport(poolOptions);
  transporterConfigHash = fingerprint;
  return transporterCache;
}

/**
 * Verifica el estado de conectividad SMTP sin exponer credenciales.
 * En modo dry-run responde inmediatamente sin abrir sockets externos.
 */
export async function verificarSmtp(): Promise<ResultadoVerificacionSmtp> {
  if (esSmtpDryRun()) {
    return {
      ok: true,
      modo: 'dry-run',
      detalle:
        'Modo seguro activo (SMTP_DRY_RUN != false). No se abre conexión SMTP ni se envían correos reales.',
    };
  }

  try {
    const config = validarConfiguracionSmtpReal();
    const transporter = obtenerTransporter();
    await transporter.verify();
    return {
      ok: true,
      modo: 'smtp',
      detalle: `Conexión SMTP verificada correctamente contra ${config.host}:${config.port}.`,
    };
  } catch (error) {
    const mensaje = error instanceof Error ? error.message : 'Error desconocido al verificar SMTP.';
    return {
      ok: false,
      modo: 'smtp',
      detalle: mensaje,
    };
  }
}

async function enviarMensajeSeguro(params: {
  destinatario: string;
  subject: string;
  text: string;
  html: string;
  etiquetaLog: string;
  forzarDryRun?: boolean;
}): Promise<ResultadoEnvioCorreo> {
  const destinatarioLimpio = validarDestinatario(params.destinatario);
  const asuntoLimpio = String(params.subject ?? '').replace(/[\r\n]+/g, ' ').trim();
  const dryRun = esSmtpDryRun(params.forzarDryRun);

  if (dryRun) {
    const messageId = `dry-run-${crypto.randomUUID()}`;
    console.log(
      `[MAILER DRY-RUN] (${params.etiquetaLog}) para=${destinatarioLimpio} | asunto="${asuntoLimpio}" | messageId=${messageId}`
    );
    return {
      messageId,
      simulado: true,
    };
  }

  const config = validarConfiguracionSmtpReal();
  validarDominioDestinatarioPermitido(destinatarioLimpio, config.host);

  const transporter = obtenerTransporter();
  const info = await transporter.sendMail({
    from: config.from,
    to: destinatarioLimpio,
    subject: asuntoLimpio,
    text: params.text,
    html: params.html,
  });

  let previewUrl: string | undefined;
  const permitirPreviewEthereal =
    process.env.NODE_ENV !== 'production' || permiteEtherealEnProduccion();
  if (esHostEthereal(config.host) && permitirPreviewEthereal) {
    const urlPrueba = nodemailer.getTestMessageUrl(info);
    if (urlPrueba) {
      previewUrl = urlPrueba;
      console.log(`[MAILER ETHEREAL] Vista previa (${params.etiquetaLog}): ${urlPrueba}`);
    }
  }

  return {
    messageId: info.messageId,
    simulado: false,
    ...(previewUrl ? { previewUrl } : {}),
  };
}

/**
 * Envía un correo con el enlace estructurado para restablecer la contraseña.
 * Vigencia del enlace: 15 minutos.
 * Mantiene compatibilidad exacta de firma con authController.ts.
 *
 * @param destinatario Correo electrónico del usuario
 * @param token Token JWT con expiración de 15 minutos
 */
export const enviarCorreoRecuperacion = async (
  destinatario: string,
  token: string
): Promise<ResultadoEnvioCorreo> => {
  const dryRun = esSmtpDryRun();
  const baseUrl = obtenerFrontendUrlParaPlantilla(dryRun);
  const resetUrl = `${baseUrl}/reset-password?token=${encodeURIComponent(token)}`;
  const resetUrlHtml = escapeHtml(resetUrl);

  return enviarMensajeSeguro({
    destinatario,
    etiquetaLog: 'recuperacion-password',
    subject: 'Recuperación de contraseña - Sistema de Evaluación Docente',
    text: [
      'Has solicitado restablecer tu contraseña en el Sistema de Evaluación Docente.',
      '',
      'Puedes continuar mediante el siguiente enlace:',
      resetUrl,
      '',
      'Vigencia: Este enlace expira en 15 minutos. Si no solicitaste este cambio, puedes ignorar este mensaje.',
    ].join('\n'),
    html: `
      <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333333; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 8px;">
        <h2 style="color: #2b6cb0; margin-top: 0;">Recuperación de Contraseña</h2>
        <p>Has solicitado restablecer tu contraseña para acceder al Sistema de Evaluación Docente.</p>
        <p>Para continuar con el proceso, haz clic en el siguiente botón:</p>
        <p style="text-align: center; margin: 30px 0;">
          <a href="${resetUrlHtml}" style="background-color: #2b6cb0; color: #ffffff; padding: 12px 24px; text-decoration: none; border-radius: 5px; font-weight: bold; display: inline-block;">Restablecer contraseña</a>
        </p>
        <p>O copia y pega el siguiente enlace en tu navegador:</p>
        <p style="word-break: break-all;"><a href="${resetUrlHtml}">${resetUrlHtml}</a></p>
        <p style="margin-top: 25px; padding: 10px 14px; background-color: #f7fafc; border-left: 4px solid #ed8936; font-size: 0.9em; color: #4a5568;">
          <strong>Vigencia:</strong> Este enlace tiene una vigencia de 15 minutos. Si no solicitaste este cambio, puedes ignorar este correo con total tranquilidad.
        </p>
      </div>
    `,
  });
};

/**
 * Envía un correo individual de recordatorio a un estudiante con evaluaciones docentes pendientes
 * para los hitos de 7, 3 o 0 días antes del cierre del periodo.
 */
export const enviarCorreoRecordatorio = async ({
  destinatario,
  nombreAlumno,
  nombreCiclo,
  materiasPendientes,
  diasRestantes,
  fechaCierre,
  forzarDryRun = false,
}: ParametrosCorreoRecordatorio): Promise<ResultadoEnvioCorreo> => {
  const dryRun = esSmtpDryRun(forzarDryRun);
  const baseUrl = obtenerFrontendUrlParaPlantilla(dryRun);
  const urlPortal = `${baseUrl}/alumno`;

  const alumnoSeguro = escapeHtml(nombreAlumno.trim() || 'Estudiante');
  const cicloSeguro = escapeHtml(nombreCiclo.trim() || 'Ciclo escolar activo');
  const fechaCierreSegura = escapeHtml(fechaCierre.trim());
  const urlPortalHtml = escapeHtml(urlPortal);

  const totalPendientes = Math.max(1, Math.trunc(materiasPendientes));
  const etiquetaMaterias =
    totalPendientes === 1 ? '1 materia pendiente' : `${totalPendientes} materias pendientes`;

  let asunto: string;
  let encabezado: string;
  let mensajeUrgencia: string;
  let colorAcento: string;
  let fondoAviso: string;

  if (diasRestantes <= 0) {
    asunto = `Último día: cierra hoy la Evaluación Docente (${nombreCiclo})`;
    encabezado = 'Último día para completar tu Evaluación Docente';
    mensajeUrgencia = `Hoy (${fechaCierre}) cierra el periodo de evaluación docente.`;
    colorAcento = '#c53030';
    fondoAviso = '#fff5f5';
  } else if (diasRestantes <= 3) {
    asunto = `Faltan ${diasRestantes} días para el cierre de la Evaluación Docente (${nombreCiclo})`;
    encabezado = `Faltan ${diasRestantes} días para el cierre de la Evaluación Docente`;
    mensajeUrgencia = `Quedan ${diasRestantes} días antes del cierre el ${fechaCierre}.`;
    colorAcento = '#c05621';
    fondoAviso = '#fffaf0';
  } else {
    asunto = `Recordatorio: faltan ${diasRestantes} días para la Evaluación Docente (${nombreCiclo})`;
    encabezado = 'Recordatorio de Evaluación Docente';
    mensajeUrgencia = `Faltan ${diasRestantes} días para el cierre del periodo (${fechaCierre}).`;
    colorAcento = '#2b6cb0';
    fondoAviso = '#ebf8ff';
  }

  const textoPlano = [
    `Hola, ${nombreAlumno.trim() || 'Estudiante'}:`,
    '',
    mensajeUrgencia,
    `Actualmente tienes ${etiquetaMaterias} por evaluar en ${nombreCiclo}.`,
    '',
    `Ingresa al portal para completar tu evaluación: ${urlPortal}`,
    '',
    'Tus respuestas son estrictamente anónimas y confidenciales.',
    'Este es un mensaje automático del Sistema de Evaluación Docente.',
  ].join('\n');

  const html = `
    <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #2d3748; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 8px;">
      <h2 style="color: ${colorAcento}; margin-top: 0;">${escapeHtml(encabezado)}</h2>
      <p>Hola, <strong>${alumnoSeguro}</strong>:</p>
      <div style="margin: 18px 0; padding: 14px 16px; background-color: ${fondoAviso}; border-left: 4px solid ${colorAcento}; border-radius: 4px;">
        <p style="margin: 0 0 6px 0;"><strong>${escapeHtml(mensajeUrgencia)}</strong></p>
        <p style="margin: 0;">Aún cuentas con <strong>${escapeHtml(etiquetaMaterias)}</strong> por evaluar en <strong>${cicloSeguro}</strong> (fecha de cierre: <strong>${fechaCierreSegura}</strong>).</p>
      </div>
      <p>Tu participación es muy importante para mejorar la calidad académica de la institución.</p>
      <p style="text-align: center; margin: 28px 0;">
        <a href="${urlPortalHtml}" style="background-color: ${colorAcento}; color: #ffffff; padding: 12px 24px; text-decoration: none; border-radius: 5px; font-weight: bold; display: inline-block;">Ir al Sistema de Evaluación Docente</a>
      </p>
      <p style="font-size: 0.9em; color: #4a5568;">
        Si el botón no funciona, copia y pega este enlace en tu navegador:<br />
        <a href="${urlPortalHtml}" style="word-break: break-all;">${urlPortalHtml}</a>
      </p>
      <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 24px 0;" />
      <p style="font-size: 0.85em; color: #718096; margin: 0;">
        <strong>Privacidad garantizada:</strong> tus respuestas y comentarios se procesan de forma estrictamente anónima.
      </p>
    </div>
  `;

  return enviarMensajeSeguro({
    destinatario,
    etiquetaLog: `recordatorio-${diasRestantes}d`,
    subject: asunto,
    text: textoPlano,
    html,
    forzarDryRun,
  });
};
