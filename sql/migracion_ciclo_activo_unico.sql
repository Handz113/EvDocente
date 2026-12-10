-- Los archivos están en UTF-8: evita acentos rotos al cargarlos desde la consola de Windows
SET client_encoding = 'UTF8';

-- ============================================================================
-- MIGRACIÓN IDEMPOTENTE: SEG-10 — UN SOLO CICLO ESCOLAR ACTIVO
-- Archivo: sql/migracion_ciclo_activo_unico.sql
--
-- Crea un índice único parcial sobre CicloEscolar(activo) WHERE activo = TRUE.
-- Con él, PostgreSQL rechaza (error 23505) cualquier intento de dejar dos ciclos
-- activos a la vez, aunque dos administradores cambien el ciclo al mismo tiempo.
-- El backend ya hace el cambio en una transacción; el índice es la última barrera.
--
-- Si hoy hay más de un ciclo activo, se deja activo solo el de id_ciclo más alto
-- (el más reciente) antes de crear el índice.
--
-- Ejecución en local:
--   psql -U postgres -d EvaluacionDocentes -v ON_ERROR_STOP=1 -f sql/migracion_ciclo_activo_unico.sql
--
-- Ejecución en Neon:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f sql/migracion_ciclo_activo_unico.sql
-- ============================================================================

BEGIN;

UPDATE CicloEscolar
SET activo = FALSE
WHERE activo = TRUE
  AND id_ciclo <> (SELECT MAX(id_ciclo) FROM CicloEscolar WHERE activo = TRUE);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ciclo_unico_activo
    ON CicloEscolar (activo)
    WHERE activo = TRUE;

COMMIT;
