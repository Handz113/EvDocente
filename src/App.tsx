import { Routes, Route, Navigate } from './router'
import { ThemeProvider } from './context/ThemeContext'
import RutaProtegida from './components/RutaProtegida'
import RutaSoloInvitados from './components/RutaSoloInvitados'

// Vista inicial
import Bienvenida from './pages/Bienvenida'

// Interfaz de alumnos
import LoginAlumno from './pages/alumno/LoginAlumno'
import InicioAlumno from './pages/alumno/InicioAlumno'
import Evaluacion from './pages/alumno/Evaluacion'
import Confirmacion from './pages/alumno/Confirmacion'
import EvaluacionInstalacion from './pages/alumno/EvaluacionInstalacion'

// Interfaz de personal
import LoginPersonal from './pages/personal/LoginPersonal'
import LoginArea from './pages/personal/LoginArea'
import PanelDocente from './pages/personal/docente/PanelDocente'
import PanelCoordinacion from './pages/personal/coordinacion/PanelCoordinacion'
import PanelAdministracion from './pages/personal/administracion/PanelAdministracion'

// Recuperación de contraseñas
import RecuperarPassword from './pages/RecuperarPassword'
import ResetPassword from './pages/ResetPassword'

export default function App() {
  return (
    <ThemeProvider>
      <Routes>
      <Route
        path="/"
        element={
          <RutaSoloInvitados>
            <Bienvenida />
          </RutaSoloInvitados>
        }
      />

      {/* ---------- RECUPERACIÓN DE CONTRASEÑA (PÚBLICAS) ---------- */}
      <Route path="/recuperar-password" element={<RecuperarPassword />} />
      <Route path="/reset-password" element={<ResetPassword />} />

      {/* ---------- ALUMNOS ---------- */}
      <Route
        path="/alumno"
        element={
          <RutaSoloInvitados>
            <LoginAlumno />
          </RutaSoloInvitados>
        }
      />
      <Route
        path="/alumno/login"
        element={
          <RutaSoloInvitados>
            <Navigate to="/alumno" replace />
          </RutaSoloInvitados>
        }
      />
      <Route
        path="/alumno/inicio"
        element={
          <RutaProtegida rol="alumno">
            <InicioAlumno />
          </RutaProtegida>
        }
      />
      <Route
        path="/alumno/evaluar/:crn"
        element={
          <RutaProtegida rol="alumno">
            <Evaluacion />
          </RutaProtegida>
        }
      />
      <Route
        path="/alumno/instalacion/:id"
        element={
          <RutaProtegida rol="alumno">
            <EvaluacionInstalacion />
          </RutaProtegida>
        }
      />
      <Route
        path="/alumno/listo"
        element={
          <RutaProtegida rol="alumno">
            <Confirmacion />
          </RutaProtegida>
        }
      />

      {/* ---------- PERSONAL ---------- */}
      <Route
        path="/personal"
        element={
          <RutaSoloInvitados>
            <LoginPersonal />
          </RutaSoloInvitados>
        }
      />
      <Route
        path="/personal/:area/login"
        element={
          <RutaSoloInvitados>
            <LoginArea />
          </RutaSoloInvitados>
        }
      />
      <Route
        path="/personal/docente"
        element={
          <RutaProtegida rol="docente">
            <PanelDocente />
          </RutaProtegida>
        }
      />
      <Route
        path="/personal/coordinacion"
        element={
          <RutaProtegida rol="coordinacion">
            <PanelCoordinacion />
          </RutaProtegida>
        }
      />
      <Route
        path="/personal/administracion"
        element={
          <RutaProtegida rol="administracion">
            <PanelAdministracion />
          </RutaProtegida>
        }
      />

      <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </ThemeProvider>
  )
}
