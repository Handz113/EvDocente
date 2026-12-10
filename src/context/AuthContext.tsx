import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'

export type RolUsuario = 'alumno' | 'docente' | 'coordinacion' | 'administracion'

export interface UsuarioAutenticado {
  rol: RolUsuario
  id?: number | string | null
  matricula?: string
  numero_cuenta?: string
  nombre: string
  correo?: string
  docenteId?: string
  token?: string
}

export const ROLES_VALIDOS: readonly RolUsuario[] = ['alumno', 'docente', 'coordinacion', 'administracion']

export function esRolValido(valor: unknown): valor is RolUsuario {
  return typeof valor === 'string' && ROLES_VALIDOS.includes(valor as RolUsuario)
}

interface AuthContextType {
  usuario: UsuarioAutenticado | null
  token: string | null
  estaAutenticado: boolean
  iniciarSesion: (datos: UsuarioAutenticado) => void
  cerrarSesion: () => void
}

const AuthContext = createContext<AuthContextType | null>(null)

const CLAVE_SESION = 'ev_usuario'

/** Lee la sesión guardada; null si no hay o si el JSON está dañado. */
function leerSesionGuardada(raw?: string | null): UsuarioAutenticado | null {
  try {
    const contenido = raw === undefined ? localStorage.getItem(CLAVE_SESION) : raw
    if (!contenido) return null
    const parsed = JSON.parse(contenido) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null
    }
    const candidato = parsed as Partial<UsuarioAutenticado>
    if (
      !esRolValido(candidato.rol) ||
      typeof candidato.token !== 'string' ||
      candidato.token.trim().length === 0
    ) {
      return null
    }
    return candidato as UsuarioAutenticado
  } catch {
    return null
  }
}

function sesionesIguales(a: UsuarioAutenticado | null, b: UsuarioAutenticado | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.rol === b.rol &&
    a.id === b.id &&
    a.matricula === b.matricula &&
    a.numero_cuenta === b.numero_cuenta &&
    a.nombre === b.nombre &&
    a.correo === b.correo &&
    a.docenteId === b.docenteId &&
    a.token === b.token
  )
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [usuario, setUsuario] = useState<UsuarioAutenticado | null>(() => leerSesionGuardada())

  const token = usuario?.token ?? null
  const estaAutenticado = Boolean(
    usuario && typeof token === 'string' && token.trim().length > 0 && esRolValido(usuario.rol),
  )

  // SEG-16: sincroniza la sesión entre pestañas. El evento 'storage' solo se dispara en las
  // OTRAS pestañas del mismo sitio cuando una cambia localStorage. Si una pestaña cierra sesión
  // (borra ev_usuario), las demás también la cierran y RutaProtegida las manda al login; si en
  // otra pestaña se inicia sesión con otra cuenta, esta adopta la nueva sesión en vez de seguir
  // mostrando datos de la anterior. No se vuelve a llamar a /api/auth/logout: ya lo hizo la
  // pestaña que cerró sesión.
  useEffect(() => {
    const sincronizarDesdeStorage = (raw?: string | null) => {
      const siguiente = leerSesionGuardada(raw)
      setUsuario((prev) => (sesionesIguales(prev, siguiente) ? prev : siguiente))
    }

    const alCambiarStorage = (e: StorageEvent) => {
      // e.key === null significa localStorage.clear()
      if (e.key !== CLAVE_SESION && e.key !== null) return
      if (e.key === null || e.newValue === null) {
        setUsuario((prev) => (prev === null ? prev : null))
        return
      }
      sincronizarDesdeStorage(e.newValue)
    }

    const alRecuperarFoco = () => {
      sincronizarDesdeStorage()
    }

    const alCambiarVisibilidad = () => {
      if (document.visibilityState !== 'hidden') {
        sincronizarDesdeStorage()
      }
    }

    window.addEventListener('storage', alCambiarStorage)
    window.addEventListener('focus', alRecuperarFoco)
    document.addEventListener('visibilitychange', alCambiarVisibilidad)

    return () => {
      window.removeEventListener('storage', alCambiarStorage)
      window.removeEventListener('focus', alRecuperarFoco)
      document.removeEventListener('visibilitychange', alCambiarVisibilidad)
    }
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
    <AuthContext.Provider value={{ usuario, token, estaAutenticado, iniciarSesion, cerrarSesion }}>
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
