import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'

export type RolUsuario = 'alumno' | 'docente' | 'coordinacion' | 'administracion'

export interface UsuarioAutenticado {
  rol: RolUsuario
  id?: number | string
  matricula?: string
  nombre: string
  docenteId?: string
  token?: string
}

interface AuthContextType {
  usuario: UsuarioAutenticado | null
  iniciarSesion: (datos: UsuarioAutenticado) => void
  cerrarSesion: () => void
}

const AuthContext = createContext<AuthContextType | null>(null)

const CLAVE_SESION = 'ev_usuario'

/** Lee la sesión guardada; null si no hay o si el JSON está dañado. */
function leerSesionGuardada(): UsuarioAutenticado | null {
  try {
    const stored = localStorage.getItem(CLAVE_SESION)
    return stored ? JSON.parse(stored) : null
  } catch {
    return null
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [usuario, setUsuario] = useState<UsuarioAutenticado | null>(leerSesionGuardada)

  // SEG-16: sincroniza la sesión entre pestañas. El evento 'storage' solo se dispara en las
  // OTRAS pestañas del mismo sitio cuando una cambia localStorage. Si una pestaña cierra sesión
  // (borra ev_usuario), las demás también la cierran y RutaProtegida las manda al login; si en
  // otra pestaña se inicia sesión con otra cuenta, esta adopta la nueva sesión en vez de seguir
  // mostrando datos de la anterior. No se vuelve a llamar a /api/auth/logout: ya lo hizo la
  // pestaña que cerró sesión.
  useEffect(() => {
    const alCambiarStorage = (e: StorageEvent) => {
      // e.key === null significa localStorage.clear()
      if (e.key !== CLAVE_SESION && e.key !== null) return
      setUsuario(leerSesionGuardada())
    }
    window.addEventListener('storage', alCambiarStorage)
    return () => window.removeEventListener('storage', alCambiarStorage)
  }, [])

  const iniciarSesion = (datos: UsuarioAutenticado) => {
    setUsuario(datos)
    try {
      localStorage.setItem(CLAVE_SESION, JSON.stringify(datos))
    } catch {
      // Ignorar fallos de localStorage en entornos restringidos
    }
  }

  const cerrarSesion = () => {
    // SEG-05: avisa al backend para invalidar el token (best-effort; no bloquea el cierre local).
    // Con un token ya inválido responde 401 y se ignora.
    const token = usuario?.token
    if (token) {
      fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        keepalive: true,
      }).catch(() => {})
    }
    setUsuario(null)
    try {
      localStorage.removeItem(CLAVE_SESION)
    } catch {
      // Ignorar
    }
  }

  return (
    <AuthContext.Provider value={{ usuario, iniciarSesion, cerrarSesion }}>
      {children}
    </AuthContext.Provider>
  )
}

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext)
  if (!context) {
    throw new Error('useAuth debe usarse dentro de un AuthProvider')
  }
  return context
}
