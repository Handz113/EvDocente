-- Los archivos están en UTF-8: evita acentos rotos al cargarlos desde la consola de Windows
SET client_encoding = 'UTF8';

-- ============================================================================
-- MIGRACIÓN IDEMPOTENTE: SEG-05 — REVOCACIÓN DE SESIONES (token_version)
-- Archivo: sql/migracion_token_version.sql
--
-- Agrega Usuario.token_version. El JWT de sesión lleva la versión (campo "tv")
-- y verificarToken la compara con la de la base de datos. Al desactivar una
-- cuenta, restablecer su contraseña o cerrar sesión (POST /api/auth/logout),
-- la versión sube en 1 y todos los tokens emitidos antes quedan inválidos.
--
-- Ejecución en local:
--   psql -U postgres -d EvaluacionDocentes -v ON_ERROR_STOP=1 -f sql/migracion_token_version.sql
--
-- Ejecución en Neon:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f sql/migracion_token_version.sql
--
-- IMPORTANTE: ejecutar ANTES de desplegar el backend nuevo. Las sesiones
-- abiertas con tokens anteriores a este cambio (sin "tv") dejarán de ser
-- válidas y los usuarios deberán iniciar sesión otra vez.
-- ============================================================================

BEGIN;

ALTER TABLE Usuario
    ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0;

COMMIT;
