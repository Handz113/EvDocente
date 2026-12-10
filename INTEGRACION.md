# Integración Frontend ↔ Backend (desarrollo local y despliegue)

## 1. Instalar PostgreSQL (entorno local)
1. Descarga PostgreSQL (versión 16 o 17) de https://www.postgresql.org/download/ e instálalo.
2. Durante la instalación define una **contraseña para el usuario `postgres`**: anótala, va en tu archivo `.env` local.
3. Deja el puerto por defecto en **5432** (o usa `DATABASE_URL` si te conectas a Neon).

## 2. Crear la base de datos y ejecutar migraciones en orden obligatorio
Abre una terminal dentro de la carpeta del proyecto y ejecuta los scripts SQL **estrictamente en el siguiente orden** con `-v ON_ERROR_STOP=1`:

```bash
psql -U postgres -c "CREATE DATABASE \"EvaluacionDocentes\""

psql -U postgres -d EvaluacionDocentes -v ON_ERROR_STOP=1 -f sql/carga_inicial.sql
psql -U postgres -d EvaluacionDocentes -v ON_ERROR_STOP=1 -f sql/modulo_talleres_laboratorios.sql
psql -U postgres -d EvaluacionDocentes -v ON_ERROR_STOP=1 -f sql/migracion_instalacion_carrera.sql
psql -U postgres -d EvaluacionDocentes -v ON_ERROR_STOP=1 -f sql/migracion_bitacora_auditoria.sql
psql -U postgres -d EvaluacionDocentes -v ON_ERROR_STOP=1 -f sql/migracion_token_version.sql
psql -U postgres -d EvaluacionDocentes -v ON_ERROR_STOP=1 -f sql/migracion_inmutabilidad_bitacora.sql
psql -U postgres -d EvaluacionDocentes -v ON_ERROR_STOP=1 -f sql/migracion_ciclo_activo_unico.sql
psql -U postgres -d EvaluacionDocentes -v ON_ERROR_STOP=1 -f sql/migracion_envio_correo.sql
```

> **Nota para Neon (producción):** En Neon la base de datos (`neondb`) ya viene creada, por lo que **no** debes ejecutar la sentencia `CREATE DATABASE "EvaluacionDocentes";` de la cabecera de `sql/carga_inicial.sql`; aplica las tablas base y después ejecuta los 7 scripts restantes con `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ...` en el mismo orden.

> **Credenciales y semillas de prueba:** Los datos de prueba y contraseñas iniciales se gestionan fuera del repositorio de producción. En entornos nuevos, sustituye los hashes placeholder de `carga_inicial.sql` o crea las cuentas administrativas iniciales directamente en la base de datos con contraseñas robustas cifradas con bcrypt.

## 3. Configurar el `.env` (local) y variables de entorno (Render)
1. Copia `.env.example` como `.env` para trabajar en local (`.env` está ignorado por `.gitignore` y **nunca** debe subirse al repositorio).
2. Configura al menos:
   - `JWT_SECRET`: obligatorio, mínimo **32 caracteres** aleatorios (el backend no arranca si falta o es más corto).
   - `APP_TIMEZONE`: zona horaria institucional (por defecto `America/Mexico_City`) para validar periodos de evaluación y recordatorios.
   - `FRONTEND_URL`: URL del frontend (`http://localhost:8443` en local; URL HTTPS pública en producción).
   - `SMTP_DRY_RUN` (`true` por defecto para no enviar correos reales sin configurar SMTP) y `ENABLE_REMINDER_CRON` (`false` por defecto).
3. **Consideraciones específicas para Render:**
   - Define `NODE_ENV=production` y `TRUST_PROXY=1` (número de saltos del proxy inverso; **nunca** `true`).
   - Configura `DATABASE_URL` apuntando a Neon (`sslmode=require`).
   - **NO definas `BACKEND_PORT` en Render** para que Express escuche en el `PORT` asignado automáticamente por la plataforma.

## 4. Correr el proyecto en local (dos terminales)
```bash
pnpm install --frozen-lockfile
pnpm dev:backend      # terminal 1 → API en http://localhost:3000
pnpm dev:frontend     # terminal 2 → app en http://localhost:8443
```
Vite reenvía todo lo que empieza con `/api` al backend (proxy en `vite.config.ts`).

Para producción (`pnpm build` + `pnpm start`), Express sirve automáticamente la compilación estática de `dist/` junto con la API.

Comprobar que todo conecta: abre `/api/salud` → debe responder `{"servidor":"ok","baseDeDatos":"ok"}`.

## Endpoints principales

### Salud y Autenticación
| Método | Ruta | Rol | Qué hace |
|---|---|---|---|
| GET | `/api/salud` | Público | Verifica disponibilidad del servidor y conexión a PostgreSQL |
| POST | `/api/auth/login` | Público | `{usuario, contrasena, area}` → JWT (con `token_version`) |
| POST | `/api/auth/logout` | Autenticado | Revoca sesiones activas incrementando `token_version` |
| POST | `/api/auth/recuperar-password` | Público | Envía enlace de recuperación por correo (con rate limit) |
| POST | `/api/auth/reset-password` | Público | Restablece contraseña validando token vigente y cuenta activa |

### Alumno, Docentes, Evaluaciones y Ciclos
| Método | Ruta | Rol | Qué hace |
|---|---|---|---|
| GET | `/api/alumno/materias` | Alumno | Materias inscritas del ciclo activo y estado de evaluación |
| GET | `/api/evaluaciones/preguntas` | Autenticado | Catálogo dinámico de preguntas activas de evaluación docente |
| POST | `/api/evaluaciones` | Alumno | `{crn, calificaciones[15], comentarios?}` (valida inscripción y periodo activo) |
| GET | `/api/evaluaciones/mi-promedio` | Docente | Promedio y clasificación propios |
| GET | `/api/evaluaciones/promedio/:docenteId` | Coordinador, Administrador | Promedio y clasificación de un docente (soporta `?id_ciclo=` / `?periodo=`) |
| GET | `/api/docentes` | Coordinador, Administrador | Listado de docentes con sus materias |
| GET | `/api/docentes/me/resultados` | Docente | Desglose por CRN: promedio por pregunta y comentarios anónimos |
| GET | `/api/docentes/:id/resultados` | Coordinador, Administrador | Desglose por CRN de un docente |
| GET | `/api/participacion` | Coordinador, Administrador | Alumnos inscritos por CRN del ciclo activo y si ya respondieron (`respondio`) |
| GET | `/api/ciclos` | Docente, Coordinador, Administrador | Catálogo de ciclos escolares (activos e históricos) |

### Talleres y Laboratorios
| Método | Ruta | Rol | Qué hace |
|---|---|---|---|
| GET | `/api/instalaciones` | Alumno | Instalaciones activas compatibles con su carrera y estado (`evaluada`) |
| GET | `/api/instalaciones/:id/preguntas` | Alumno | Datos de la instalación, `evaluada` y preguntas activas por dimensión |
| POST | `/api/instalaciones/:id/evaluacion` | Alumno | `{respuestas: [{idPregunta, valor}], comentarios?}` en escala `{0, 2.5, 5, 7.5, 10}` |
| GET | `/api/instalaciones/resultados` | Coordinador, Administrador | Promedios generales, por dimensión, por pregunta y comentarios anónimos |
| GET | `/api/instalaciones/carreras` | Coordinador, Administrador | Carreras disponibles para filtrar resultados de instalaciones |
| GET | `/api/instalaciones/catalogo` | Administrador | Catálogo completo de instalaciones y preguntas |
| POST / PATCH | `/api/instalaciones` y `/:id` | Administrador | Alta y actualización de talleres/laboratorios |
| POST / PATCH | `/api/instalaciones/preguntas` y `/:id` | Administrador | Alta y actualización/desactivación de criterios por dimensión |

### Administración, Reportes y Recordatorios
| Método | Ruta | Rol | Qué hace |
|---|---|---|---|
| GET / POST / PATCH | `/api/admin/usuarios` | Administrador | Gestión de usuarios y activación/desactivación (con revocación de sesión) |
| GET / POST / DELETE | `/api/admin/docentes` | Administrador | Alta, consulta y baja de perfiles docentes |
| GET / POST / DELETE | `/api/admin/materias` (y `/materias-crn`) | Administrador | Gestión de materias y asignaciones CRN |
| GET / POST / DELETE | `/api/admin/preguntas` | Administrador | Gestión de preguntas del cuestionario docente |
| GET / POST / PATCH | `/api/admin/ciclos` (y `/periodos`) | Administrador | Gestión de ciclos escolares, fechas y ciclo activo único |
| GET | `/api/admin/bitacora` | Administrador | Consulta de la bitácora de auditoría inmutable |
| GET | `/api/reportes/docente/me/pdf` | Docente | Exporta reporte institucional propio en PDF |
| GET | `/api/reportes/coordinacion/pdf` | Coordinador, Administrador | Exporta reporte directivo en PDF |
| GET | `/api/reportes/coordinacion/excel` | Coordinador, Administrador | Exporta resultados filtrados en Excel (`.xlsx`) |
| GET | `/api/reportes/coordinacion/csv` | Coordinador, Administrador | Exporta resultados filtrados en CSV |
| GET | `/api/recordatorios/historial` | Coordinador, Administrador | Historial de envíos en `EnvioCorreo` y estado del servicio |
| POST | `/api/recordatorios/ejecutar-cron` | Cron externo (`CRON_SECRET`) | Disparo idempotente de recordatorios (7, 3 y 0 días antes del cierre) |
