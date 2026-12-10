import { useState } from 'react'

export interface CampoContrasenaProps {
  id: string
  value: string
  onChange: (valor: string) => void
  placeholder?: string
  autoComplete?: string
  tono?: 'alumno' | 'personal'
}

export default function CampoContrasena({
  id,
  value,
  onChange,
  placeholder = '••••••••',
  autoComplete = 'current-password',
  tono = 'alumno',
}: CampoContrasenaProps) {
  const [mostrarContrasena, setMostrarContrasena] = useState(false)

  const focusInputClass =
    tono === 'alumno'
      ? 'focus:border-[#2557d6] dark:focus:border-blue-500 focus:ring-2 focus:ring-[#2557d6]/20 dark:focus:ring-blue-500/25'
      : 'focus:border-[#0f766e] dark:focus:border-teal-500 focus:ring-2 focus:ring-[#0f766e]/20 dark:focus:ring-teal-500/25'

  const focusBtnClass =
    tono === 'alumno'
      ? 'focus-visible:ring-[#2557d6]/40 dark:focus-visible:ring-blue-400/50'
      : 'focus-visible:ring-[#0f766e]/40 dark:focus-visible:ring-teal-400/50'

  const etiquetaBoton = mostrarContrasena ? 'Ocultar contraseña' : 'Mostrar contraseña'

  return (
    <div className="relative">
      <input
        id={id}
        type={mostrarContrasena ? 'text' : 'password'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoComplete={autoComplete}
        className={`w-full pl-3.5 pr-11 py-2.5 rounded-xl border border-[#e2e6ef] dark:border-slate-700 bg-white dark:bg-slate-800 text-[#1c2333] dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 text-sm ${focusInputClass} transition-all`}
      />
      <button
        type="button"
        onClick={() => setMostrarContrasena((prev) => !prev)}
        aria-label={etiquetaBoton}
        aria-pressed={mostrarContrasena}
        title={etiquetaBoton}
        className={`absolute inset-y-0 right-0 flex items-center px-3 rounded-r-xl text-[#5d6678] dark:text-slate-400 hover:text-[#1c2333] dark:hover:text-slate-200 focus:outline-none focus-visible:ring-2 ${focusBtnClass} transition-colors cursor-pointer`}
      >
        {mostrarContrasena ? (
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="w-4 h-4"
            aria-hidden="true"
          >
            <path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" />
            <path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" />
            <path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" />
            <path d="m2 2 20 20" />
          </svg>
        ) : (
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="w-4 h-4"
            aria-hidden="true"
          >
            <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        )}
      </button>
    </div>
  )
}
