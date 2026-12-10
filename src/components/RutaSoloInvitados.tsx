import { type ReactNode } from 'react'
import { Navigate, obtenerRutaInicioRol } from '../router'
import { useAuth } from '../context/AuthContext'

export interface RutaSoloInvitadosProps {
  children: ReactNode
}

// Si ya existe una sesión activa, redirige al panel correspondiente al rol
export default function RutaSoloInvitados({ children }: RutaSoloInvitadosProps) {
  const { estaAutenticado, usuario } = useAuth()
  if (estaAutenticado && usuario) {
    return <Navigate to={obtenerRutaInicioRol(usuario.rol)} replace />
  }
  return <>{children}</>
}
