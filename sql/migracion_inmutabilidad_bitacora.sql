-- Los archivos están en UTF-8: evita acentos rotos al cargarlos desde la consola de Windows
SET client_encoding = 'UTF8';

-- ============================================================================
-- MIGRACIÓN IDEMPOTENTE: SEG-07 — BITÁCORA DE AUDITORÍA INMUTABLE
-- Archivo: sql/migracion_inmutabilidad_bitacora.sql
--
-- Impide modificar o borrar registros de BitacoraAuditoria directamente en la
-- base de datos (UPDATE, DELETE y TRUNCATE lanzan una excepción). Solo se puede
-- insertar.
--
-- Excepción controlada: la llave foránea id_usuario usa ON DELETE SET NULL.
-- Cuando se elimina un usuario, PostgreSQL ejecuta internamente un UPDATE que
-- pone id_usuario en NULL. Ese único cambio se permite (el resto de columnas
-- debe quedar idéntico), para no romper la eliminación de usuarios.
--
-- Requiere haber ejecutado antes sql/migracion_bitacora_auditoria.sql.
--
-- Ejecución en local:
--   psql -U postgres -d EvaluacionDocentes -v ON_ERROR_STOP=1 -f sql/migracion_inmutabilidad_bitacora.sql
--
-- Ejecución en Neon:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f sql/migracion_inmutabilidad_bitacora.sql
--
-- Nota: el dueño de la tabla o un superusuario aún puede desactivar el trigger
-- con ALTER TABLE ... DISABLE TRIGGER; esta migración protege contra errores y
-- contra abusos desde la aplicación, no contra el administrador de la base.
-- ============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION bitacora_auditoria_inmutable()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'TRUNCATE' THEN
        RAISE EXCEPTION 'BitacoraAuditoria es inmutable: no se permite TRUNCATE.'
            USING ERRCODE = 'insufficient_privilege';
    END IF;

    -- Permitir solo el UPDATE que genera ON DELETE SET NULL (id_usuario -> NULL)
    IF TG_OP = 'UPDATE'
       AND OLD.id_usuario IS NOT NULL
       AND NEW.id_usuario IS NULL
       AND (NEW.id_bitacora, NEW.numero_cuenta, NEW.rol, NEW.accion, NEW.entidad,
            NEW.id_entidad, NEW.detalle, NEW.ip_origen, NEW.fecha_hora)
           IS NOT DISTINCT FROM
           (OLD.id_bitacora, OLD.numero_cuenta, OLD.rol, OLD.accion, OLD.entidad,
            OLD.id_entidad, OLD.detalle, OLD.ip_origen, OLD.fecha_hora)
    THEN
        RETURN NEW;
    END IF;

    RAISE EXCEPTION 'BitacoraAuditoria es inmutable: no se permite % de registros.', TG_OP
        USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_bitacora_inmutable_filas ON BitacoraAuditoria;
CREATE TRIGGER trg_bitacora_inmutable_filas
    BEFORE UPDATE OR DELETE ON BitacoraAuditoria
    FOR EACH ROW EXECUTE FUNCTION bitacora_auditoria_inmutable();

DROP TRIGGER IF EXISTS trg_bitacora_inmutable_truncate ON BitacoraAuditoria;
CREATE TRIGGER trg_bitacora_inmutable_truncate
    BEFORE TRUNCATE ON BitacoraAuditoria
    FOR EACH STATEMENT EXECUTE FUNCTION bitacora_auditoria_inmutable();

COMMIT;
