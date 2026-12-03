-- Los archivos están en UTF-8: evita acentos rotos al cargarlos desde la consola de Windows
SET client_encoding = 'UTF8';

-- ============================================================================
-- MIGRACIÓN IDEMPOTENTE: RF05 / HU11 — RECORDATORIOS AUTOMÁTICOS POR CORREO
-- Archivo: sql/migracion_envio_correo.sql
--
-- Crea la tabla EnvioCorreo para registrar de forma idempotente y auditable
-- los recordatorios de evaluación enviados a estudiantes con materias
-- pendientes en los hitos de 7, 3 y 0 días antes del cierre del ciclo escolar.
--
-- Reglas de integridad y privacidad:
--   - Restricción uq_envio_correo_hito garantiza a lo sumo un envío por alumno,
--     ciclo, hito y fecha de cierre de referencia (idempotencia ante reintentos
--     o reprogramaciones del cierre del periodo).
--   - No almacena respuestas, promedios ni comentarios de evaluación.
--
-- Ejecución en local:
--   psql -U postgres -d EvaluacionDocentes -v ON_ERROR_STOP=1 -f sql/migracion_envio_correo.sql
--
-- Ejecución en Neon:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f sql/migracion_envio_correo.sql
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS EnvioCorreo (
    id_envio SERIAL PRIMARY KEY,
    id_ciclo INTEGER NOT NULL REFERENCES CicloEscolar (id_ciclo) ON DELETE CASCADE,
    id_usuario INTEGER NOT NULL REFERENCES Usuario (id_usuario) ON DELETE CASCADE,
    correo_destino VARCHAR(255) NOT NULL,
    tipo_envio VARCHAR(30) NOT NULL CHECK (tipo_envio IN ('RECORDATORIO_7D', 'RECORDATORIO_3D', 'RECORDATORIO_0D')),
    dias_antes_cierre SMALLINT NOT NULL CHECK (dias_antes_cierre IN (7, 3, 0)),
    fecha_cierre_referencia DATE NOT NULL,
    estado VARCHAR(20) NOT NULL CHECK (estado IN ('PENDIENTE', 'ENVIADO', 'FALLIDO', 'SIMULADO')),
    intentos SMALLINT NOT NULL DEFAULT 1,
    message_id VARCHAR(255) NULL,
    mensaje_error TEXT NULL,
    fecha_envio TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_envio_correo_hito UNIQUE (id_ciclo, id_usuario, tipo_envio, fecha_cierre_referencia)
);

-- Índices para consultas de historial paginado, conteo diario y monitoreo por ciclo
CREATE INDEX IF NOT EXISTS idx_envio_correo_ciclo_estado
    ON EnvioCorreo (id_ciclo, estado);

CREATE INDEX IF NOT EXISTS idx_envio_correo_fecha
    ON EnvioCorreo (fecha_envio DESC);

COMMIT;
