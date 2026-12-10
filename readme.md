# Sistema de Información de Evaluación Docente Institucional Adaptable

Este repositorio contiene el código fuente del **Sistema de Información de Evaluación Docente Institucional Adaptable**, una aplicación web multiplataforma (cliente-servidor) diseñada para gestionar, monitorear y analizar el desempeño docente y de instalaciones mediante evaluaciones realizadas por los estudiantes.

## 🎯 Objetivo del Proyecto
Proporcionar a cualquier institución educativa una herramienta confiable para la evaluación docente estandarizada, seguimiento de participación estudiantil, generación de métricas y gráficos, consulta de históricos y asignación objetiva de carga académica, todo a través de una interfaz responsiva y accesible.

## 🛠 Stack Tecnológico y Arquitectura
El sistema está construido bajo una arquitectura de 3 capas (Presentación, Lógica y Datos) comunicadas mediante una API REST:

*   **Frontend (Capa de Presentación):** React 19 con TypeScript y Tailwind CSS v4 (Vite).
*   **Backend (Capa de Lógica):** Node.js con Express 5 y TypeScript (`tsx`).
*   **Base de Datos (Capa de Datos):** PostgreSQL (Neon en producción o instancia local para desarrollo).
*   **Seguridad y Auditoría:**
    *   Autenticación mediante JWT con revocación de sesiones (`token_version`) y contraseñas cifradas con `bcryptjs`.
    *   Cabeceras HTTP endurecidas con `helmet` (CSP/HSTS), configuración explícita de `TRUST_PROXY` y límites de peticiones (`express-rate-limit`).
    *   Bitácora de auditoría inmutable protegida a nivel de base de datos mediante triggers y validación de fechas de periodo por zona horaria (`APP_TIMEZONE`).
*   **Servicios Adicionales:**
    *   Envío de correos transaccionales y recordatorios automáticos (`nodemailer` + `node-cron`, con Ethereal en desarrollo, Brevo en producción y candado `SMTP_DRY_RUN`).
    *   Exportación de reportes institucionales en PDF (`PDFKit`), Excel (`.xlsx` con `ExcelJS`) y CSV.
    *   Visualización de métricas y gráficos institucionales (`Recharts`).

## 📌 Funcionalidades Principales por Rol
*   **Administrador:** Gestión completa de usuarios, docentes, materias/CRNs, cuestionario docente, ciclos escolares (con garantía de ciclo activo único), talleres/laboratorios y consulta de bitácora de auditoría inmutable.
*   **Coordinador Académico:** Dashboard en tiempo real, seguimiento de participación estudiantil, promedios, ranking docente, resultados de talleres/laboratorios, históricos por ciclo, monitoreo de recordatorios y exportación a PDF/Excel/CSV.
*   **Docente:** Consulta de desempeño propio, desglose por CRN y pregunta, comentarios anónimos, histórico de ciclos y descarga de reporte propio en PDF.
*   **Alumno:** Visualización de avance en el ciclo activo, evaluación de docentes (cuestionario de 15 preguntas) y evaluación de talleres/laboratorios filtrados por carrera.

## 📈 Estado Actual: Listo para Despliegue (`Render + Neon`)
Las funcionalidades centrales y el endurecimiento de seguridad están implementados y verificados:
*   Fases 1–3 de seguridad (revocado de sesiones `token_version`, bitácora inmutable, rate limiting, Helmet/CSP, validación estricta de `JWT_SECRET`, `TRUST_PROXY`, zona horaria institucional y candados SMTP).
*   Módulo completo de correos y recordatorios automáticos idempotentes (RF05 / HU11) con historial auditable y disparo externo protegido por `CRON_SECRET`.
*   Panel de Administración conectado a base de datos, Dashboard de Coordinación con gráficos (`Recharts`) y exportaciones a PDF, Excel y CSV.
*   Migraciones SQL idempotentes listas para aprovisionamiento en Neon y configuración preparada para servicio web en Render.

---
*Materia: Diseño y Gestión de Sistemas - 7mo Semestre, UVM.*
