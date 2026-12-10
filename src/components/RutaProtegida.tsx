import { type ReactNode } from 'react'
import { Navigate, obtenerRutaInicioRol } from '../router'
import { useAuth, type RolUsuario } from '../context/AuthContext'

export interface RutaProtegidaProps {
  rol: RolUsuario
  children: ReactNode
}

// Si no hay sesión válida regresa al login correspondiente; si el rol difiere, redirige a su panel
export default function RutaProtegida({ rol, children }: RutaProtegidaProps) {
  const { estaAutenticado, usuario } = useAuth()
  if (!estaAutenticado || !usuario) {
    return <Navigate to={rol === 'alumno' ? '/alumno' : `/personal/${rol}/login`} replace />
  }
  if (usuario.rol !== rol) {
    return <Navigate to={obtenerRutaInicioRol(usuario.rol)} replace />
  }
  return <>{children}</>
}
