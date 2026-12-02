import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { codigoAlerta, controlApi, kpaABar, type EscenarioControl, type EstadoControl } from './api'

const DELAYS = [
  { label: 'Ahora', sub: '0 s', value: 0 },
  { label: 'En 5 s', sub: 'Bolsillo', value: 5 },
  { label: 'En 10 s', sub: 'Caminar', value: 10 },
] as const

const ETIQUETA_ESCENARIO: Record<EscenarioControl, { texto: string; corto: string; tono: string; punto: string }> = {
  normal: {
    texto: 'Operación normal',
    corto: 'Normal',
    tono: 'bg-emerald-500/15 text-emerald-300 border-emerald-400/30',
    punto: 'bg-emerald-400',
  },
  fuga_critica: {
    texto: 'Fuga crítica activa',
    corto: 'Fuga crítica',
    tono: 'bg-rose-500/20 text-rose-200 border-rose-400/40',
    punto: 'bg-rose-400 animate-pulse',
  },
  fuga_preventiva: {
    texto: 'Alerta preventiva',
    corto: 'Preventiva',
    tono: 'bg-amber-500/20 text-amber-200 border-amber-400/40',
    punto: 'bg-amber-400 animate-pulse',
  },
  ruido_externo: {
    texto: 'Ruido externo',
    corto: 'Ruido externo',
    tono: 'bg-sky-500/20 text-sky-200 border-sky-400/40',
    punto: 'bg-sky-400 animate-pulse',
  },
}

function zonaTexto(posM: number, posA: number, posB: number): string {
  const lo = Math.min(posA, posB)
  const hi = Math.max(posA, posB)
  if (hi - lo < 0.05) return 'Zona principal'
  const t = (posM - lo) / (hi - lo)
  const nombreLo = posA <= posB ? 'A' : 'B'
  const nombreHi = posA <= posB ? 'B' : 'A'
  if (t <= 0.3) return `Cerca de Pinza ${nombreLo}`
  if (t >= 0.7) return `Cerca de Pinza ${nombreHi}`
  return 'Tramo central (entre A y B)'
}

function clamp(v: number, min: number, max: number) {
  return Math.max(min, Math.min(max, v))
}

export default function ControlPage() {
  const [estado, setEstado] = useState<EstadoControl | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [ocupado, setOcupado] = useState<string | null>(null)
  const [delaySec, setDelaySec] = useState<number>(0)
  const [posLocal, setPosLocal] = useState<number>(1.5)
  const [editandoPos, setEditandoPos] = useState(false)
  const [ahoraMs, setAhoraMs] = useState(() => Date.now())
  const [aviso, setAviso] = useState<string | null>(null)
  const timerAviso = useRef<number | null>(null)

  const mostrarAviso = useCallback((texto: string) => {
    setAviso(texto)
    if (timerAviso.current) window.clearTimeout(timerAviso.current)
    timerAviso.current = window.setTimeout(() => setAviso(null), 3200)
  }, [])

  const cargarEstado = useCallback(async () => {
    try {
      const datos = await controlApi.estado()
      setEstado(datos)
      setError(null)
      if (!editandoPos) {
        setPosLocal(datos.posicion_m)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sin conexión con el servidor')
    }
  }, [editandoPos])

  useEffect(() => {
    void cargarEstado()
    const id = window.setInterval(() => {
      void cargarEstado()
    }, 1500)
    return () => window.clearInterval(id)
  }, [cargarEstado])

  useEffect(() => {
    if (!estado?.programado) return
    const id = window.setInterval(() => setAhoraMs(Date.now()), 120)
    return () => window.clearInterval(id)
  }, [estado?.programado])

  useEffect(() => {
    return () => {
      if (timerAviso.current) window.clearTimeout(timerAviso.current)
    }
  }, [])

  const tuberia = estado?.tuberia ?? { nombre: 'Lazo principal', longitud_m: 4, pos_pinza_a: 1, pos_pinza_b: 2 }
  const minPos = 0.4
  const maxPos = Math.max(1.5, Number((tuberia.longitud_m - 0.4).toFixed(2)))

  const presetsPosicion = useMemo(() => {
    const posA = tuberia.pos_pinza_a
    const posB = tuberia.pos_pinza_b
    const centro = Number(((posA + posB) / 2).toFixed(2))
    const cercaA = Number(clamp(posA + (posB - posA) * 0.12, minPos, maxPos).toFixed(2))
    const cercaB = Number(clamp(posB + (posB - posA) * 0.35, minPos, maxPos).toFixed(2))
    return [
      { label: 'Cerca de A', valor: cercaA },
      { label: 'Centro', valor: clamp(centro, minPos, maxPos) },
      { label: 'Cerca de B', valor: cercaB },
    ]
  }, [tuberia.pos_pinza_a, tuberia.pos_pinza_b, maxPos])

  const ejecutarAccion = async (clave: string, fn: () => Promise<EstadoControl>, mensajeOk: string) => {
    setOcupado(clave)
    setError(null)
    try {
      const nuevo = await fn()
      setEstado(nuevo)
      setPosLocal(nuevo.posicion_m)
      mostrarAviso(mensajeOk)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo ejecutar la acción')
    } finally {
      setOcupado(null)
    }
  }

  const disparar = (escenario: EscenarioControl) => {
    const usaDelay = escenario === 'normal' ? 0 : delaySec
    const textos: Record<EscenarioControl, string> = {
      fuga_critica: usaDelay > 0 ? `Fuga crítica programada en ${usaDelay} s` : 'Fuga crítica activada',
      fuga_preventiva: usaDelay > 0 ? `Alerta preventiva programada en ${usaDelay} s` : 'Alerta preventiva (ámbar) activada',
      ruido_externo: usaDelay > 0 ? `Ruido externo programado en ${usaDelay} s` : 'Golpe externo simulado (sin falsa alarma)',
      normal: 'Sistema restablecido a operación normal',
    }
    void ejecutarAccion(
      escenario,
      () => controlApi.activarEscenario({ escenario, delay_sec: usaDelay, posicion_m: posLocal }),
      textos[escenario],
    )
  }

  const aplicarPosicion = (valor: number) => {
    const limpio = Number(clamp(valor, minPos, maxPos).toFixed(2))
    setPosLocal(limpio)
    void controlApi
      .actualizarConfig({ posicion_m: limpio })
      .then((nuevo) => setEstado(nuevo))
      .catch(() => {})
  }

  const restantesMs = estado?.programado ? Math.max(0, new Date(estado.programado.ejecuta_en).getTime() - ahoraMs) : 0
  const restantesSeg = Math.ceil(restantesMs / 1000)
  const progresoTimer = estado?.programado
    ? clamp((restantesMs / Math.max(1000, estado.programado.total_seg * 1000)) * 100, 0, 100)
    : 0

  const badge = ETIQUETA_ESCENARIO[estado?.escenario ?? 'normal']
  const presionKpa = estado?.presion_kpa ?? 230.2
  const presionObjetivo = estado?.presion_objetivo_kpa ?? 230.2
  const presionBajando = presionObjetivo < presionKpa - 2
  const presionSubiendo = presionObjetivo > presionKpa + 2

  const pctPos = (m: number) => {
    const rango = Math.max(0.1, maxPos - minPos)
    return `${clamp(((m - minPos) / rango) * 100, 2, 98)}%`
  }

  const estadoDispositivo = (clave: string) => {
    const v = estado?.dispositivos?.[clave]
    if (v === 'online') return { texto: 'En línea', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-400/25', dot: 'bg-emerald-400' }
    if (v === 'offline') return { texto: 'Sin señal', cls: 'bg-rose-500/15 text-rose-300 border-rose-400/25', dot: 'bg-rose-400' }
    return { texto: 'Esperando', cls: 'bg-slate-500/20 text-slate-300 border-slate-400/20', dot: 'bg-slate-400' }
  }

  const acqChip = estadoDispositivo('acq01')
  const actChip = estadoDispositivo('act01')

  return (
    <div
      className="min-h-dvh w-full text-slate-100 antialiased selection:bg-cyan-400/30"
      style={{
        background:
          'radial-gradient(circle at 50% -10%, rgba(0, 200, 215, 0.18), transparent 48%), linear-gradient(180deg, #06142e 0%, #081b3a 55%, #071630 100%)',
      }}
    >
      <div className="mx-auto flex w-full max-w-lg flex-col gap-4 px-4 pb-10 pt-5">
        {/* Encabezado compacto */}
        <header className="rounded-2xl border border-white/10 bg-white/[0.04] p-4 shadow-xl backdrop-blur-md">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-cyan-400/15 text-cyan-300 ring-1 ring-cyan-400/30">
                <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M12 2.7s6.5 6.8 6.5 11.8a6.5 6.5 0 1 1-13 0C5.5 9.5 12 2.7 12 2.7Z" />
                  <path d="M9.5 15.2a2.6 2.6 0 0 0 2.5 2.1" strokeLinecap="round" />
                </svg>
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h1 className="truncate text-base font-bold tracking-tight text-white">HydroSense</h1>
                  <span className="rounded-md bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-cyan-300">
                    Control
                  </span>
                </div>
                <p className="truncate text-xs text-slate-400">{tuberia.nombre} · Sin sesión</p>
              </div>
            </div>

            <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${badge.tono}`}>
              <span className={`h-2 w-2 rounded-full ${badge.punto}`} />
              {badge.corto}
            </span>
          </div>

          {/* Telemetría viva: Presión + Alertas */}
          <div className="mt-3.5 grid grid-cols-2 gap-2.5">
            <div className="rounded-xl border border-white/10 bg-[#051026]/70 px-3 py-2.5">
              <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
                <span>Presión línea</span>
                {presionBajando ? (
                  <span className="font-semibold text-rose-300">↓ {presionObjetivo}</span>
                ) : presionSubiendo ? (
                  <span className="font-semibold text-emerald-300">↑ {presionObjetivo}</span>
                ) : (
                  <span className="text-cyan-300/80">{estado?.simular_presion ? 'Simulada' : 'Sensor'}</span>
                )}
              </div>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="text-xl font-bold tabular-nums text-white">{presionKpa.toFixed(1)}</span>
                <span className="text-xs font-medium text-slate-400">kPa</span>
                <span className="ml-auto text-xs font-semibold tabular-nums text-cyan-300">{kpaABar(presionKpa)} bar</span>
              </div>
            </div>

            <div className="rounded-xl border border-white/10 bg-[#051026]/70 px-3 py-2.5">
              <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
                <span>Alertas activas</span>
                {estado?.ultima_alerta && (
                  <span className="font-semibold text-rose-300">{codigoAlerta(estado.ultima_alerta.id_alerta)}</span>
                )}
              </div>
              <div className="mt-1 flex items-baseline gap-2">
                <span
                  className={`text-xl font-bold tabular-nums ${
                    (estado?.alertas_activas ?? 0) > 0 ? 'text-rose-300' : 'text-emerald-300'
                  }`}
                >
                  {estado?.alertas_activas ?? 0}
                </span>
                <span className="truncate text-xs text-slate-400">
                  {(estado?.alertas_activas ?? 0) > 0
                    ? estado?.sirena_silenciada
                      ? 'Sirena silenciada'
                      : 'Activa en panel'
                    : 'Línea despejada'}
                </span>
              </div>
            </div>
          </div>

          {/* Chips de conexión de hardware */}
          <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 ${
                estado?.mqtt_conectado
                  ? 'border-emerald-400/25 bg-emerald-500/15 text-emerald-300'
                  : 'border-rose-400/25 bg-rose-500/15 text-rose-300'
              }`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${estado?.mqtt_conectado ? 'bg-emerald-400' : 'bg-rose-400'}`} />
              MQTT {estado?.mqtt_conectado ? 'OK' : 'Off'}
            </span>
            <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 ${acqChip.cls}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${acqChip.dot}`} />
              acq01 · {acqChip.texto}
            </span>
            <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 ${actChip.cls}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${actChip.dot}`} />
              act01 · {actChip.texto}
            </span>
          </div>
        </header>

        {/* Banner de error */}
        {error && (
          <div className="flex items-center gap-2.5 rounded-xl border border-rose-400/40 bg-rose-500/15 px-3.5 py-3 text-xs font-medium text-rose-200">
            <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0 text-rose-300" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="9" />
              <path d="M12 8v5M12 16.5h.01" strokeLinecap="round" />
            </svg>
            <span className="flex-1">{error}</span>
          </div>
        )}

        {/* Temporizador activo en el servidor */}
        {estado?.programado && (
          <section className="overflow-hidden rounded-2xl border border-amber-400/45 bg-amber-500/15 p-4 shadow-lg">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-amber-300">Disparo programado en Raspberry Pi</p>
                <p className="mt-0.5 text-sm font-semibold text-white">
                  {ETIQUETA_ESCENARIO[estado.programado.escenario].texto} · {estado.programado.posicion_m} m
                </p>
              </div>
              <div className="flex items-center gap-2.5">
                <span className="text-2xl font-extrabold tabular-nums text-amber-200">{restantesSeg}s</span>
                <button
                  type="button"
                  disabled={ocupado !== null}
                  onClick={() => void ejecutarAccion('cancelar', () => controlApi.cancelarTimer(), 'Temporizador cancelado')}
                  className="rounded-xl border border-amber-300/40 bg-amber-950/60 px-3 py-2 text-xs font-bold text-amber-100 transition hover:bg-amber-900/70 active:scale-95 disabled:opacity-50"
                >
                  Cancelar
                </button>
              </div>
            </div>
            <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-amber-950/60">
              <div
                className="h-full rounded-full bg-amber-400 transition-[width] duration-150"
                style={{ width: `${progresoTimer}%` }}
              />
            </div>
          </section>
        )}

        {/* Selector de retardo */}
        <section className="rounded-2xl border border-white/10 bg-white/[0.04] p-3.5">
          <div className="mb-2.5 flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-300">Retardo de disparo</span>
            <span className="text-[11px] text-slate-400">Corre en el servidor</span>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {DELAYS.map((d) => {
              const activoDelay = delaySec === d.value
              return (
                <button
                  key={d.value}
                  type="button"
                  onClick={() => setDelaySec(d.value)}
                  className={`flex flex-col items-center justify-center rounded-xl border px-2 py-2.5 transition active:scale-[0.98] ${
                    activoDelay
                      ? 'border-cyan-400 bg-cyan-400/20 text-white shadow-[0_0_20px_rgba(0,200,215,0.2)]'
                      : 'border-white/10 bg-[#051026]/60 text-slate-300 hover:border-white/20 hover:bg-white/[0.06]'
                  }`}
                >
                  <span className="text-sm font-bold">{d.label}</span>
                  <span className={`text-[11px] ${activoDelay ? 'text-cyan-200' : 'text-slate-400'}`}>{d.sub}</span>
                </button>
              )
            })}
          </div>
        </section>

        {/* Botones principales de escenarios */}
        <section className="flex flex-col gap-3">
          {/* 1. Fuga Crítica */}
          <button
            type="button"
            disabled={ocupado !== null}
            onClick={() => disparar('fuga_critica')}
            className={`group relative flex w-full items-center gap-3.5 rounded-2xl border p-4 text-left shadow-lg transition active:scale-[0.98] disabled:opacity-60 ${
              estado?.escenario === 'fuga_critica'
                ? 'border-rose-300 bg-gradient-to-r from-rose-600 to-red-600 ring-2 ring-rose-400/50'
                : 'border-rose-400/40 bg-gradient-to-r from-rose-600/90 to-red-700/90 hover:from-rose-500 hover:to-red-600'
            }`}
          >
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-white/15 text-white">
              <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="M12 3 2.5 19.5h19L12 3Z" strokeLinejoin="round" />
                <path d="M12 9.5v4.5M12 17h.01" strokeLinecap="round" />
              </svg>
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="text-base font-bold text-white">Activar Fuga Crítica</span>
                {delaySec > 0 && (
                  <span className="rounded-md bg-black/25 px-1.5 py-0.5 text-[10px] font-bold text-rose-100">+{delaySec}s</span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-rose-100/90">Presión ↓ ~142 kPa · Torreta Roja + Sirena + Correo</p>
            </div>
            <span className="text-xs font-bold text-white/80">{ocupado === 'fuga_critica' ? '...' : '→'}</span>
          </button>

          {/* 2. Alerta Preventiva (Ámbar) */}
          <button
            type="button"
            disabled={ocupado !== null}
            onClick={() => disparar('fuga_preventiva')}
            className={`group flex w-full items-center gap-3.5 rounded-2xl border p-4 text-left shadow-lg transition active:scale-[0.98] disabled:opacity-60 ${
              estado?.escenario === 'fuga_preventiva'
                ? 'border-amber-300 bg-gradient-to-r from-amber-500 to-orange-500 text-slate-950 ring-2 ring-amber-300/50'
                : 'border-amber-400/35 bg-amber-500/20 text-white hover:bg-amber-500/30'
            }`}
          >
            <div
              className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl ${
                estado?.escenario === 'fuga_preventiva' ? 'bg-black/15 text-slate-950' : 'bg-amber-400/20 text-amber-300'
              }`}
            >
              <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2.1">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 8v5M12 16.5h.01" strokeLinecap="round" />
              </svg>
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="text-base font-bold">Alerta Preventiva (Ámbar)</span>
                {delaySec > 0 && (
                  <span className="rounded-md bg-black/20 px-1.5 py-0.5 text-[10px] font-bold">+{delaySec}s</span>
                )}
              </div>
              <p
                className={`mt-0.5 text-xs ${
                  estado?.escenario === 'fuga_preventiva' ? 'text-slate-900/85' : 'text-amber-100/80'
                }`}
              >
                Presión ↓ ~188 kPa · Torreta Amarilla · Sin sirena
              </p>
            </div>
            <span className="text-xs font-bold opacity-80">{ocupado === 'fuga_preventiva' ? '...' : '→'}</span>
          </button>

          {/* 3. Ruido Externo (Golpe) */}
          <button
            type="button"
            disabled={ocupado !== null}
            onClick={() => disparar('ruido_externo')}
            className={`group flex w-full items-center gap-3.5 rounded-2xl border p-4 text-left shadow-lg transition active:scale-[0.98] disabled:opacity-60 ${
              estado?.escenario === 'ruido_externo'
                ? 'border-sky-300 bg-sky-500/30 ring-2 ring-sky-400/40'
                : 'border-sky-400/30 bg-sky-500/12 hover:bg-sky-500/20'
            }`}
          >
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-sky-400/20 text-sky-300">
              <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M3 12h3l2.5-7 4 14 2.5-7H21" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="text-base font-bold text-white">Simular Ruido Externo (Golpe)</span>
                {delaySec > 0 && (
                  <span className="rounded-md bg-black/25 px-1.5 py-0.5 text-[10px] font-bold text-sky-200">+{delaySec}s</span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-sky-100/80">Pico acústico · Presión estable · Rechaza falsa alarma</p>
            </div>
            <span className="text-xs font-bold text-sky-200/80">{ocupado === 'ruido_externo' ? '...' : '→'}</span>
          </button>

          {/* 4. Operación Normal (Reset Total) */}
          <button
            type="button"
            disabled={ocupado !== null}
            onClick={() => disparar('normal')}
            className={`group flex w-full items-center gap-3.5 rounded-2xl border p-4 text-left shadow-lg transition active:scale-[0.98] disabled:opacity-60 ${
              estado?.escenario === 'normal' && (estado?.alertas_activas ?? 0) === 0
                ? 'border-emerald-400/50 bg-emerald-500/20'
                : 'border-emerald-400/50 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500'
            }`}
          >
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-white/15 text-emerald-100">
              <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2.3">
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
                <path d="m9 12 2 2 4-4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="text-base font-bold text-white">Operación Normal (Reset Total)</span>
                <span className="rounded-md bg-black/20 px-1.5 py-0.5 text-[10px] font-bold text-emerald-100">Inmediato</span>
              </div>
              <p className="mt-0.5 text-xs text-emerald-100/90">Cierra alertas · Torreta Verde · Sirena Off · ~230 kPa</p>
            </div>
            <span className="text-xs font-bold text-white/80">{ocupado === 'normal' ? '...' : '↺'}</span>
          </button>

          {/* Botón rápido: Silenciar Sirena */}
          <button
            type="button"
            disabled={ocupado !== null}
            onClick={() =>
              void ejecutarAccion(
                'silenciar',
                () => controlApi.silenciarSirena(),
                'Sirena silenciada (alerta y torreta siguen activas)',
              )
            }
            className="flex w-full items-center justify-center gap-3 rounded-2xl border border-white/15 bg-white/[0.07] px-4 py-3 text-left transition hover:bg-white/[0.12] active:scale-[0.98] disabled:opacity-60"
          >
            <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0 text-amber-300" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M11 5 6 9H3v6h3l5 4V5Z" strokeLinejoin="round" />
              <path d="m22 9-6 6M16 9l6 6" strokeLinecap="round" />
            </svg>
            <span className="flex flex-col">
              <span className="text-sm font-bold text-slate-100">
                {ocupado === 'silenciar' ? 'Silenciando sirena...' : 'Silenciar Sirena'}
              </span>
              <span className="text-[11px] font-normal text-slate-400">Apaga el buzzer; mantiene alerta y torreta activas</span>
            </span>
          </button>
        </section>

        {/* Posición de fuga en la tubería */}
        <section className="rounded-2xl border border-white/10 bg-white/[0.04] p-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-300">Posición estimada de la fuga</h2>
              <p className="mt-0.5 text-xs text-cyan-300">{zonaTexto(posLocal, tuberia.pos_pinza_a, tuberia.pos_pinza_b)}</p>
            </div>
            <div className="rounded-xl border border-cyan-400/30 bg-cyan-400/10 px-3 py-1 text-right">
              <span className="text-base font-extrabold tabular-nums text-white">{posLocal.toFixed(2)} m</span>
            </div>
          </div>

          {/* Mini visualización de la tubería (misma escala que el slider) */}
          <div className="relative mt-4 mb-2 h-10 mx-2">
            <div className="absolute left-0 right-0 top-4 h-2 rounded-full bg-slate-700/90" />
            <div
              className="absolute top-2.5 -translate-x-1/2 flex flex-col items-center"
              style={{ left: pctPos(tuberia.pos_pinza_a) }}
            >
              <span className="h-5 w-5 rounded-full border-2 border-[#081b3a] bg-cyan-400 text-[10px] font-extrabold text-slate-950 flex items-center justify-center">
                A
              </span>
            </div>
            <div
              className="absolute top-2.5 -translate-x-1/2 flex flex-col items-center"
              style={{ left: pctPos(tuberia.pos_pinza_b) }}
            >
              <span className="h-5 w-5 rounded-full border-2 border-[#081b3a] bg-cyan-400 text-[10px] font-extrabold text-slate-950 flex items-center justify-center">
                B
              </span>
            </div>
            <div
              className="absolute top-2 -translate-x-1/2 transition-[left] duration-100"
              style={{ left: pctPos(posLocal) }}
            >
              <span className="block h-6 w-6 rounded-full border-2 border-white bg-rose-500 shadow-[0_0_16px_rgba(244,63,94,0.85)]" />
            </div>
          </div>

          <input
            type="range"
            min={minPos}
            max={maxPos}
            step={0.05}
            value={posLocal}
            onPointerDown={() => setEditandoPos(true)}
            onPointerUp={() => {
              setEditandoPos(false)
              aplicarPosicion(posLocal)
            }}
            onPointerCancel={() => {
              setEditandoPos(false)
              aplicarPosicion(posLocal)
            }}
            onBlur={() => {
              if (editandoPos) {
                setEditandoPos(false)
                aplicarPosicion(posLocal)
              }
            }}
            onKeyUp={() => aplicarPosicion(posLocal)}
            onChange={(e) => setPosLocal(Number(e.target.value))}
            aria-label="Posición de la fuga en metros"
            className="h-2 w-full cursor-pointer appearance-none rounded-lg bg-slate-700 accent-cyan-400"
          />

          <div className="mt-3 grid grid-cols-3 gap-2">
            {presetsPosicion.map((preset) => {
              const cercano = Math.abs(posLocal - preset.valor) < 0.08
              return (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => aplicarPosicion(preset.valor)}
                  className={`rounded-xl border px-2 py-2 text-xs font-semibold transition active:scale-95 ${
                    cercano
                      ? 'border-cyan-400 bg-cyan-400/20 text-white'
                      : 'border-white/10 bg-[#051026]/60 text-slate-300 hover:bg-white/[0.08]'
                  }`}
                >
                  <div>{preset.label}</div>
                  <div className="text-[11px] font-normal text-slate-400">{preset.valor} m</div>
                </button>
              )
            })}
          </div>
        </section>

        {/* Interruptores de fondo */}
        <section className="flex flex-col gap-2.5 rounded-2xl border border-white/10 bg-white/[0.04] p-4">
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-300">Ajustes de simulación en vivo</h2>

          <div className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#051026]/60 px-3.5 py-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-white">Presión normal de fondo (~230 kPa)</p>
              <p className="text-xs text-slate-400">Reemplaza "Sin señal" y cae suavemente al activar fuga</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={estado?.simular_presion ?? true}
              disabled={ocupado !== null}
              onClick={() => {
                const siguiente = !(estado?.simular_presion ?? true)
                void ejecutarAccion(
                  'cfg-presion',
                  () => controlApi.actualizarConfig({ simular_presion: siguiente }),
                  siguiente ? 'Presión simulada activada (~230 kPa)' : 'Presión simulada desactivada',
                )
              }}
              className={`relative h-7 w-12 shrink-0 rounded-full transition ${
                estado?.simular_presion ?? true ? 'bg-cyan-500' : 'bg-slate-600'
              }`}
            >
              <span
                className={`absolute top-0.5 left-0.5 h-6 w-6 rounded-full bg-white shadow transition-transform ${
                  estado?.simular_presion ?? true ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#051026]/60 px-3.5 py-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-white">Solo alertas desde este control</p>
              <p className="text-xs text-slate-400">Bloquea falsas alarmas automáticas de IA durante la expo</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={estado?.solo_alertas_control ?? true}
              disabled={ocupado !== null}
              onClick={() => {
                const siguiente = !(estado?.solo_alertas_control ?? true)
                void ejecutarAccion(
                  'cfg-ia',
                  () => controlApi.actualizarConfig({ solo_alertas_control: siguiente }),
                  siguiente ? 'Falsas alertas de IA bloqueadas' : 'Detecciones externas de IA habilitadas',
                )
              }}
              className={`relative h-7 w-12 shrink-0 rounded-full transition ${
                estado?.solo_alertas_control ?? true ? 'bg-cyan-500' : 'bg-slate-600'
              }`}
            >
              <span
                className={`absolute top-0.5 left-0.5 h-6 w-6 rounded-full bg-white shadow transition-transform ${
                  estado?.solo_alertas_control ?? true ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>
        </section>

        {/* Pie de estado */}
        <footer className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-slate-400">
          <span className="truncate">{estado?.ultima_accion ?? 'Listo para demostración'}</span>
          <a
            href="/dashboard"
            target="_blank"
            rel="noreferrer"
            className="font-semibold text-cyan-300 hover:text-cyan-200 hover:underline"
          >
            Abrir Dashboard ↗
          </a>
        </footer>
      </div>

      {/* Toast flotante */}
      {aviso && (
        <div className="fixed bottom-5 left-1/2 z-50 -translate-x-1/2 whitespace-nowrap rounded-full border border-cyan-300/40 bg-[#041126]/95 px-4 py-2 text-xs font-semibold text-cyan-100 shadow-2xl backdrop-blur-md">
          {aviso}
        </div>
      )}
    </div>
  )
}
