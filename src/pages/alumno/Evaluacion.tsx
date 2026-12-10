import { useState, useEffect, type FormEvent } from 'react'
import { useParams, useNavigate, Navigate } from '../../router'
import Layout from '../../components/Layout'
import { useAuth } from '../../context/AuthContext'
import {
  PREGUNTAS_INSTITUCIONALES,
  ESCALA_VALORES,
  obtenerMateriasAlumnoAPI,
  obtenerPreguntasDocenteAPI,
  enviarEvaluacionAPI,
  esErrorNoAutenticado,
  esPerfilAcademicoPendiente,
  type MateriaItem,
  type PreguntaItem,
} from '../../services/evaluacionService'

export default function Evaluacion() {
  const { crn } = useParams<{ crn: string }>()
  const { usuario, cerrarSesion } = useAuth()
  const navigate = useNavigate()

  const [preguntas, setPreguntas] = useState<PreguntaItem[]>([])
  const [respuestas, setRespuestas] = useState<Record<number, number>>({})
  const [comentario, setComentario] = useState('')
  const [error, setError] = useState('')
  const [enviando, setEnviando] = useState(false)
  const [materia, setMateria] = useState<MateriaItem | null>(null)
  const [cargando, setCargando] = useState(true)

  const sesionVencida = () => {
    cerrarSesion()
    navigate('/alumno', { replace: true })
  }

  useEffect(() => {
    const token = usuario?.token || ''
    // Se consulta al backend para confirmar que el alumno sí está inscrito en este CRN
    // y cargar dinámicamente los reactivos desde la tabla Pregunta de PostgreSQL.
    Promise.all([
      obtenerMateriasAlumnoAPI(token),
      obtenerPreguntasDocenteAPI(token).catch(() => PREGUNTAS_INSTITUCIONALES),
    ])
      .then(([dataMaterias, dataPreguntas]) => {
        setMateria(dataMaterias.materias.find((m) => m.crn === crn) ?? null)
        setPreguntas(dataPreguntas.length > 0 ? dataPreguntas : PREGUNTAS_INSTITUCIONALES)
      })
      .catch((err) => {
        if (esErrorNoAutenticado(err)) return sesionVencida()
        if (esPerfilAcademicoPendiente(err)) {
          navigate('/alumno/inicio', { replace: true })
          return
        }
        setError(err.message)
      })
      .finally(() => setCargando(false))
  }, [crn, usuario?.token])

  if (cargando) {
    return (
      <Layout titulo="Alumno" tono="alumno">
        <p className="text-sm text-[#5d6678] dark:text-slate-400 text-center">Cargando evaluación...</p>
      </Layout>
    )
  }

  const docente = materia?.docente

  if (!materia) {
    return (
      <Layout titulo="Alumno" tono="alumno">
        <div className="bg-white dark:bg-slate-900 border border-[#e2e6ef] dark:border-slate-800 rounded-2xl p-8 text-center max-w-lg mx-auto shadow-xs">
          <h2 className="text-xl font-bold text-[#1c2333] dark:text-slate-100 mb-2">
            {error ? 'No se pudo cargar la evaluación' : 'Materia no encontrada'}
          </h2>
          <p className="text-sm text-[#5d6678] dark:text-slate-400 mb-5">
            {error || 'El CRN indicado no corresponde a una materia activa en tu plan de estudios.'}
          </p>
          <button
            onClick={() => navigate('/alumno/inicio')}
            className="px-5 py-2.5 rounded-xl bg-[#2557d6] dark:bg-blue-600 text-white font-semibold text-xs shadow-sm hover:bg-[#1f47b2] dark:hover:bg-blue-500 transition-colors cursor-pointer"
          >
            Volver a mis materias
          </button>
        </div>
      </Layout>
    )
  }

  if (materia.evaluada) {
    return <Navigate to="/alumno/inicio" replace />
  }

  const contestadas = preguntas.filter((p) => respuestas[p.id] !== undefined).length
  const totalPreguntas = preguntas.length
  const completa = totalPreguntas > 0 && contestadas === totalPreguntas

  const enviar = async (e: FormEvent) => {
    e.preventDefault()
    if (!completa) {
      setError(`Debes responder las ${totalPreguntas} preguntas institucionales antes de enviar.`)
      return
    }

    setEnviando(true)
    setError('')

    // Convertir el mapa de respuestas al arreglo ordenado según las preguntas reales en BD
    const arregloCalificaciones = preguntas.map((p) => respuestas[p.id])

    try {
      // POST /api/evaluaciones — el backend registra la evaluación y sus respuestas
      await enviarEvaluacionAPI(materia.crn, arregloCalificaciones, usuario?.token || '', comentario)
      navigate('/alumno/listo', { state: { materia: materia.nombre } })
    } catch (err) {
      if (esErrorNoAutenticado(err)) return sesionVencida()
      if (esPerfilAcademicoPendiente(err)) {
        navigate('/alumno/inicio', { replace: true })
        return
      }
      setError((err as Error).message)
    } finally {
      setEnviando(false)
    }
  }

  return (
    <Layout titulo="Alumno" tono="alumno">
      <form onSubmit={enviar} className="max-w-2xl mx-auto">
        <div className="mb-6">
          <h1 className="text-2xl font-bold text-[#1c2333] dark:text-slate-100 mb-1">{materia.nombre}</h1>
          <p className="text-sm text-[#5d6678] dark:text-slate-400">
            {docente?.nombre || 'Docente'} · CRN {materia.crn} · Clave {materia.clave}
          </p>
        </div>

        <div className="flex gap-2.5 items-start bg-[#e8eefc] dark:bg-blue-950/50 text-[#2557d6] dark:text-blue-300 rounded-xl p-3.5 text-xs leading-relaxed mb-6 border border-[#2557d6]/20 dark:border-blue-800/60">
          <span className="text-base">🔒</span>
          <span className="text-[#1c2333] dark:text-slate-200">
            Esta evaluación es anónima. El docente solo recibirá promedios aritméticos consolidados y métricas por reactivo.
          </span>
        </div>

        <div className="flex justify-between items-center text-xs text-[#5d6678] dark:text-slate-400 font-medium mb-1.5">
          <span>{contestadas} de {totalPreguntas} preguntas respondidas</span>
          <span>{totalPreguntas > 0 ? Math.round((contestadas / totalPreguntas) * 100) : 0}%</span>
        </div>
        <div className="h-2 w-full bg-[#e2e6ef] dark:bg-slate-800 rounded-full overflow-hidden mb-6">
          <div
            className="h-full bg-[#2557d6] dark:bg-blue-500 rounded-full transition-all duration-300"
            style={{ width: `${totalPreguntas > 0 ? (contestadas / totalPreguntas) * 100 : 0}%` }}
          />
        </div>

        <div className="space-y-4 mb-6">
          {preguntas.map((p, index) => (
            <div
              key={p.id}
              className="bg-white dark:bg-slate-900 border border-[#e2e6ef] dark:border-slate-800 rounded-2xl p-5 shadow-xs"
            >
              <div className="flex items-center gap-2 mb-1">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[#2557d6] dark:text-blue-400">
                  Pregunta {index + 1} · {p.categoria}
                </span>
              </div>
              <p className="text-sm font-semibold text-[#1c2333] dark:text-slate-100 mb-4">{p.texto}</p>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                {ESCALA_VALORES.map((op) => {
                  const seleccionada = respuestas[p.id] === op.valor
                  return (
                    <label
                      key={op.valor}
                      className={`flex flex-col items-center justify-center p-3 rounded-xl border cursor-pointer text-center transition-all ${
                        seleccionada
                          ? 'border-[#2557d6] bg-[#e8eefc] text-[#2557d6] dark:border-blue-500 dark:bg-blue-500/20 dark:text-blue-300 shadow-xs'
                          : 'border-[#e2e6ef] bg-[#f4f6fb] text-[#5d6678] hover:border-[#2557d6]/50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-blue-500/60 dark:hover:bg-slate-700/80'
                      }`}
                    >
                      <input
                        type="radio"
                        name={`pregunta_${p.id}`}
                        value={op.valor}
                        checked={seleccionada}
                        onChange={() => {
                          setRespuestas((prev) => ({ ...prev, [p.id]: op.valor }))
                          setError('')
                        }}
                        className="sr-only"
                      />
                      <strong className="text-base font-bold mb-0.5">{op.valor}</strong>
                      <span className="text-[10px] leading-tight font-medium">
                        {op.etiqueta.split('(')[0].trim()}
                      </span>
                    </label>
                  )
                })}
              </div>
            </div>
          ))}
        </div>

        <div className="bg-white dark:bg-slate-900 border border-[#e2e6ef] dark:border-slate-800 rounded-2xl p-5 shadow-xs mb-6">
          <label htmlFor="comentario" className="block text-xs font-semibold text-[#1c2333] dark:text-slate-200 mb-1.5">
            Comentario u observaciones (opcional)
          </label>
          <textarea
            id="comentario"
            rows={3}
            maxLength={500}
            value={comentario}
            onChange={(e) => setComentario(e.target.value)}
            placeholder="¿Qué retroalimentación constructiva aportarías? Evita incluir datos personales."
            className="w-full px-3.5 py-2.5 rounded-xl border border-[#e2e6ef] dark:border-slate-700 bg-white dark:bg-slate-800 text-[#1c2333] dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 text-sm focus:border-[#2557d6] dark:focus:border-blue-500 focus:ring-2 focus:ring-[#2557d6]/20 dark:focus:ring-blue-500/25 transition-all"
          />
          <div className="flex justify-end mt-1">
            <span className="text-[11px] text-[#5d6678] dark:text-slate-400">{comentario.length}/500</span>
          </div>
        </div>

        {error && <p className="text-xs text-[#dc2626] dark:text-red-400 font-semibold mb-4 text-center">{error}</p>}

        <div className="flex justify-between items-center gap-4">
          <button
            type="button"
            onClick={() => navigate('/alumno/inicio')}
            className="px-5 py-2.5 rounded-xl border border-[#e2e6ef] dark:border-slate-700 text-[#5d6678] dark:text-slate-300 hover:text-[#1c2333] dark:hover:text-slate-100 hover:bg-white dark:hover:bg-slate-800 text-xs font-semibold transition-all cursor-pointer"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={!completa || enviando}
            className={`px-6 py-3 rounded-xl font-semibold text-xs shadow-md transition-all ${
              !completa || enviando
                ? 'bg-[#e2e6ef] text-[#5d6678] dark:bg-slate-800 dark:text-slate-500 dark:border dark:border-slate-700 cursor-not-allowed opacity-70'
                : 'bg-[#2557d6] hover:bg-[#1f47b2] dark:bg-blue-600 dark:hover:bg-blue-500 text-white cursor-pointer'
            }`}
          >
            {enviando ? 'Enviando...' : 'Finalizar y enviar evaluación'}
          </button>
        </div>
      </form>
    </Layout>
  )
}
