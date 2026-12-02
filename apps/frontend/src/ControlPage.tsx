import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { codigoAlerta, controlApi, kpaABar, type EscenarioControl, type EstadoControl } from './api'

const RETARDOS = [
  { label: 'Inmediato', value: 0 },
  { label: '5 s', value: 5 },
  { label: '10 s', value: 10 },
] as const

const NOMBRE_ESCENARIO: Record<EscenarioControl, string> = {
  normal: 'Operación normal',
  fuga_critica: 'Fuga crítica',
  fuga_preventiva: 'Alerta preventiva',
  ruido_externo: 'Ruido externo',
}

function clamp(v: number, min: number, max: number) {
  return Math.max(min, Math.min(max, v))
}

function porcentajeEnTramo(posM: number, longitudM: number, minPct = 14, maxPct = 86): number {
  if (!Number.isFinite(posM) || !Number.isFinite(longitudM) || longitudM <= 0) return 50
  const fraccion = clamp(posM / longitudM, 0, 1)
  return clamp(10 + fraccion * 80, minPct, maxPct)
}

function zonaTexto(posM: number, posA: number, posB: number): string {
  const lo = Math.min(posA, posB)
  const hi = Math.max(posA, posB)
  if (hi - lo < 0.05) return 'Tramo principal'
  const t = (posM - lo) / (hi - lo)
  const nombreLo = posA <= posB ? 'A' : 'B'
  const nombreHi = posA <= posB ? 'B' : 'A'
  if (t <= 0.3) return `Cerca de Pinza ${nombreLo}`
  if (t >= 0.7) return `Cerca de Pinza ${nombreHi}`
  return 'Tramo central (entre A y B)'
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
      if (!editandoPos) setPosLocal(datos.posicion_m)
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
      { label: 'Pinza A', valor: cercaA },
      { label: 'Centro', valor: clamp(centro, minPos, maxPos) },
      { label: 'Pinza B', valor: cercaB },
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
      setError(err instanceof Error ? err.message : 'No se pudo aplicar la acción')
    } finally {
      setOcupado(null)
    }
  }

  const disparar = (escenario: EscenarioControl) => {
    const usaDelay = escenario === 'normal' ? 0 : delaySec
    const mensajes: Record<EscenarioControl, string> = {
      fuga_critica: usaDelay > 0 ? `Fuga crítica programada en ${usaDelay} s` : 'Fuga crítica activada',
      fuga_preventiva: usaDelay > 0 ? `Alerta preventiva programada en ${usaDelay} s` : 'Alerta preventiva activada',
      ruido_externo: usaDelay > 0 ? `Ruido externo programado en ${usaDelay} s` : 'Ruido externo registrado sin alerta',
      normal: 'Línea restablecida a operación normal',
    }
    void ejecutarAccion(
      escenario,
      () => controlApi.activarEscenario({ escenario, delay_sec: usaDelay, posicion_m: posLocal }),
      mensajes[escenario],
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

  const escenarioActual = estado?.escenario ?? 'normal'
  const presionKpa = estado?.presion_kpa ?? 230.2
  const presionObjetivo = estado?.presion_objetivo_kpa ?? 230.2
  const alertasActivas = estado?.alertas_activas ?? 0
  const acqOnline = estado?.dispositivos?.acq01 === 'online'
  const actOnline = estado?.dispositivos?.act01 === 'online'
  const nodosEnLinea = (acqOnline ? 1 : 0) + (actOnline ? 1 : 0)

  const restantesMs = estado?.programado ? Math.max(0, new Date(estado.programado.ejecuta_en).getTime() - ahoraMs) : 0
  const restantesSeg = Math.ceil(restantesMs / 1000)
  const progresoTimer = estado?.programado
    ? clamp((restantesMs / Math.max(1000, estado.programado.total_seg * 1000)) * 100, 0, 100)
    : 0

  const notaPresion =
    presionObjetivo < presionKpa - 2
      ? `Descendiendo hacia ${kpaABar(presionObjetivo)} bar`
      : presionObjetivo > presionKpa + 2
        ? `Recuperando hacia ${kpaABar(presionObjetivo)} bar`
        : `${presionKpa.toFixed(1)} kPa · Lectura continua`

  const iconoEstadoClase =
    escenarioActual === 'fuga_critica'
      ? 'metric-icon--red'
      : escenarioActual === 'fuga_preventiva'
        ? 'metric-icon--amber'
        : escenarioActual === 'ruido_externo'
          ? 'metric-icon--blue'
          : 'metric-icon--green'

  const leftA = porcentajeEnTramo(tuberia.pos_pinza_a, tuberia.longitud_m, 20, 80)
  const leftB = porcentajeEnTramo(tuberia.pos_pinza_b, tuberia.longitud_m, 20, 80)
  const leftFuga = porcentajeEnTramo(posLocal, tuberia.longitud_m, 14, 86)

  const chipClase = (v?: string) =>
    v === 'online' ? 'ctrl-node-chip ctrl-node-chip--ok' : v === 'offline' ? 'ctrl-node-chip ctrl-node-chip--err' : 'ctrl-node-chip'

  const chipTexto = (v?: string) => (v === 'online' ? 'En línea' : v === 'offline' ? 'Sin conexión' : 'En espera')

  return (
    <div className="ctrl-shell">
      <header className="ctrl-header">
        <div className="ctrl-header__inner">
          <div className="ctrl-brand">
            <img src="/hydrosense-horizontal.svg" alt="HydroSense" />
            <span className="ctrl-brand__sep" aria-hidden="true" />
            <div className="ctrl-brand__title">
              <b>Control operativo</b>
              <small>{tuberia.nombre}</small>
            </div>
          </div>

          <div className="ctrl-header__right">
            <span className={`live-pill${estado?.mqtt_conectado ? '' : ' live-pill--offline'}`}>
              <i />
              {estado?.mqtt_conectado ? 'En vivo' : 'Sin conexión'}
            </span>
            <a href="/dashboard" target="_blank" rel="noreferrer" className="secondary-btn compact" style={{ textDecoration: 'none' }}>
              Dashboard
            </a>
          </div>
        </div>
      </header>

      <main className="ctrl-main">
        {error && (
          <div className="alert-banner" style={{ marginBottom: 0 }}>
            <span>
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 8v5M12 16.5h.01" strokeLinecap="round" />
              </svg>
            </span>
            <div>
              <b>No se pudo comunicar con el servidor</b>
              <p>{error}</p>
            </div>
          </div>
        )}

        {/* Tarjetas métricas idénticas al Dashboard */}
        <section className="ctrl-metrics" aria-label="Resumen operativo">
          <article className="metric-card">
            <span className="metric-icon metric-icon--blue">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M3 12h4l2-7 4 14 2-7h6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
            <div className="metric-copy">
              <span>Presión en línea</span>
              <strong>
                {kpaABar(presionKpa)}
                <small>bar</small>
              </strong>
              <p>{notaPresion}</p>
            </div>
          </article>

          <article className="metric-card">
            <span className={`metric-icon ${iconoEstadoClase}`}>
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2">
                {escenarioActual === 'normal' ? (
                  <>
                    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
                    <path d="m9 12 2 2 4-4" strokeLinecap="round" strokeLinejoin="round" />
                  </>
                ) : (
                  <>
                    <path d="M12 3 2.5 19.5h19L12 3Z" strokeLinejoin="round" />
                    <path d="M12 9.5v4.5M12 17h.01" strokeLinecap="round" />
                  </>
                )}
              </svg>
            </span>
            <div className="metric-copy">
              <span>Condición actual</span>
              <strong>{NOMBRE_ESCENARIO[escenarioActual]}</strong>
              <p>
                {alertasActivas > 0 && estado?.ultima_alerta
                  ? `${codigoAlerta(estado.ultima_alerta.id_alerta)} · ${estado.sirena_silenciada ? 'Sirena silenciada' : 'Alerta activa'}`
                  : 'Sin alertas abiertas'}
              </p>
            </div>
          </article>

          <article className="metric-card">
            <span className="metric-icon metric-icon--green">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M2.1 8.6a14 14 0 0 1 19.8 0M4.95 12.15a9.5 9.5 0 0 1 14.1 0M8.3 15.15a5 5 0 0 1 7.4 0" strokeLinecap="round" />
                <circle cx="12" cy="18.5" r="1.2" fill="currentColor" stroke="none" />
              </svg>
            </span>
            <div className="metric-copy">
              <span>Conectividad</span>
              <strong>
                {nodosEnLinea}/2<small>nodos</small>
              </strong>
              <p>
                <i style={{ background: nodosEnLinea === 2 ? 'var(--green-500)' : 'var(--amber-500)' }} />
                {nodosEnLinea === 2 ? 'Dispositivos en línea' : 'Revisa conexión de nodos'}
              </p>
            </div>
          </article>
        </section>

        {/* Temporizador activo en servidor */}
        {estado?.programado && (
          <section className="ctrl-timer" role="status">
            <span className="ctrl-timer__icon">
              <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="12" cy="13" r="8" />
                <path d="M12 9v4l2.5 1.5M9.5 3h5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
            <div className="ctrl-timer__copy">
              <b>Evento programado en {restantesSeg} s</b>
              <p>
                {NOMBRE_ESCENARIO[estado.programado.escenario]} · {estado.programado.posicion_m.toFixed(2)} m
              </p>
            </div>
            <button
              type="button"
              className="secondary-btn compact"
              disabled={ocupado !== null}
              onClick={() => void ejecutarAccion('cancelar', () => controlApi.cancelarTimer(), 'Evento programado cancelado')}
            >
              Cancelar
            </button>
            <div className="ctrl-timer__bar">
              <span style={{ width: `${progresoTimer}%` }} />
            </div>
          </section>
        )}

        <div className="ctrl-grid">
          {/* Columna izquierda: Escenarios */}
          <div className="ctrl-col">
            <section className="panel">
              <div className="panel__head">
                <div>
                  <h2>Escenarios de línea</h2>
                  <p>Activa una condición operativa o restablece el tramo</p>
                </div>
                <div className="segmented" role="group" aria-label="Retardo de activación">
                  {RETARDOS.map((r) => (
                    <button
                      key={r.value}
                      type="button"
                      className={delaySec === r.value ? 'active' : ''}
                      onClick={() => setDelaySec(r.value)}
                    >
                      {r.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="ctrl-scenarios">
                {/* 1. Fuga crítica */}
                <button
                  type="button"
                  disabled={ocupado !== null}
                  onClick={() => disparar('fuga_critica')}
                  className={`ctrl-scenario${escenarioActual === 'fuga_critica' ? ' ctrl-scenario--active-danger' : ''}`}
                >
                  <span className="ctrl-scenario__icon ctrl-scenario__icon--danger">
                    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M12 3 2.5 19.5h19L12 3Z" strokeLinejoin="round" />
                      <path d="M12 9.5v4.5M12 17h.01" strokeLinecap="round" />
                    </svg>
                  </span>
                  <span className="ctrl-scenario__copy">
                    <b>Fuga crítica</b>
                    <small>Descenso de ~0.04 bar · Alerta alta, torreta roja, sirena y correo</small>
                  </span>
                  {escenarioActual === 'fuga_critica' ? (
                    <span className="ctrl-scenario__tag ctrl-scenario__tag--danger">Activa</span>
                  ) : (
                    <span className="ctrl-scenario__arrow">
                      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="m9 18 6-6-6-6" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </span>
                  )}
                </button>

                {/* 2. Alerta preventiva */}
                <button
                  type="button"
                  disabled={ocupado !== null}
                  onClick={() => disparar('fuga_preventiva')}
                  className={`ctrl-scenario${escenarioActual === 'fuga_preventiva' ? ' ctrl-scenario--active-warning' : ''}`}
                >
                  <span className="ctrl-scenario__icon ctrl-scenario__icon--warning">
                    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2">
                      <circle cx="12" cy="12" r="9" />
                      <path d="M12 8v5M12 16.5h.01" strokeLinecap="round" />
                    </svg>
                  </span>
                  <span className="ctrl-scenario__copy">
                    <b>Alerta preventiva</b>
                    <small>Descenso de ~0.02 bar · Severidad media y torreta ámbar, sin sirena</small>
                  </span>
                  {escenarioActual === 'fuga_preventiva' ? (
                    <span className="ctrl-scenario__tag ctrl-scenario__tag--warning">Activa</span>
                  ) : (
                    <span className="ctrl-scenario__arrow">
                      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="m9 18 6-6-6-6" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </span>
                  )}
                </button>

                {/* 3. Ruido externo */}
                <button
                  type="button"
                  disabled={ocupado !== null}
                  onClick={() => disparar('ruido_externo')}
                  className={`ctrl-scenario${escenarioActual === 'ruido_externo' ? ' ctrl-scenario--active-info' : ''}`}
                >
                  <span className="ctrl-scenario__icon ctrl-scenario__icon--info">
                    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M3 12h4l2-7 4 14 2-7h6" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </span>
                  <span className="ctrl-scenario__copy">
                    <b>Ruido externo</b>
                    <small>Impacto acústico breve · Presión estable, descartado sin alerta</small>
                  </span>
                  {escenarioActual === 'ruido_externo' ? (
                    <span className="ctrl-scenario__tag ctrl-scenario__tag--info">En curso</span>
                  ) : (
                    <span className="ctrl-scenario__arrow">
                      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="m9 18 6-6-6-6" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </span>
                  )}
                </button>

                {/* 4. Operación normal */}
                <button
                  type="button"
                  disabled={ocupado !== null}
                  onClick={() => disparar('normal')}
                  className={`ctrl-scenario${escenarioActual === 'normal' && alertasActivas === 0 ? ' ctrl-scenario--active-success' : ''}`}
                >
                  <span className="ctrl-scenario__icon ctrl-scenario__icon--success">
                    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
                      <path d="m9 12 2 2 4-4" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </span>
                  <span className="ctrl-scenario__copy">
                    <b>Operación normal</b>
                    <small>Cierra alertas abiertas, restablece actuadores y recupera 2.30 bar</small>
                  </span>
                  {escenarioActual === 'normal' && alertasActivas === 0 ? (
                    <span className="ctrl-scenario__tag ctrl-scenario__tag--success">Estable</span>
                  ) : (
                    <span className="ctrl-scenario__tag ctrl-scenario__tag--success">Restablecer</span>
                  )}
                </button>
              </div>

              <div className="ctrl-siren-bar">
                <span>
                  <b>Control acústico</b>
                  <small>Apaga la sirena manteniendo la alerta y la torreta visibles</small>
                </span>
                <button
                  type="button"
                  className="secondary-btn compact"
                  disabled={ocupado !== null}
                  onClick={() =>
                    void ejecutarAccion('silenciar', () => controlApi.silenciarSirena(), 'Sirena silenciada')
                  }
                >
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M11 5 6 9H3v6h3l5 4V5Z" strokeLinejoin="round" />
                    <path d="m22 9-6 6M16 9l6 6" strokeLinecap="round" />
                  </svg>
                  <span>{estado?.sirena_silenciada && alertasActivas > 0 ? 'Sirena silenciada' : 'Silenciar sirena'}</span>
                </button>
              </div>
            </section>
          </div>

          {/* Columna derecha: Ubicación en tramo + Parámetros */}
          <div className="ctrl-col">
            <section className="panel">
              <div className="panel__head">
                <div>
                  <h2>Ubicación en el tramo</h2>
                  <p>{zonaTexto(posLocal, tuberia.pos_pinza_a, tuberia.pos_pinza_b)}</p>
                </div>
                <span className="badge badge--info">{posLocal.toFixed(2)} m</span>
              </div>

              <div className="ctrl-pipe">
                <div className="pipe-line" />
                <div className="pipe-node start">
                  <span>0 m</span>
                  <small>Entrada</small>
                </div>
                <div className="pipe-node sensor sensor-a" style={{ left: `${leftA}%` }}>
                  <span>A</span>
                  <small>{tuberia.pos_pinza_a} m</small>
                </div>
                <div className="ctrl-pipe__marker" style={{ left: `${leftFuga}%` }}>
                  <span className="ctrl-pipe__pill">{posLocal.toFixed(2)} m</span>
                  <span className="ctrl-pipe__dot">
                    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.2">
                      <path d="M12 3 2.5 19.5h19L12 3Z" strokeLinejoin="round" />
                      <path d="M12 10v3.5M12 16.5h.01" strokeLinecap="round" />
                    </svg>
                  </span>
                </div>
                <div className="pipe-node sensor sensor-b" style={{ left: `${leftB}%` }}>
                  <span>B</span>
                  <small>{tuberia.pos_pinza_b} m</small>
                </div>
                <div className="pipe-node end">
                  <span>{tuberia.longitud_m} m</span>
                  <small>Salida</small>
                </div>
              </div>

              <div className="ctrl-slider-wrap">
                <input
                  type="range"
                  className="ctrl-slider"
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
                  aria-label="Posición estimada en metros"
                />

                <div className="ctrl-presets">
                  {presetsPosicion.map((preset) => {
                    const activoPreset = Math.abs(posLocal - preset.valor) < 0.08
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        className={activoPreset ? 'active' : ''}
                        onClick={() => aplicarPosicion(preset.valor)}
                      >
                        <span>{preset.label}</span>
                        <small>{preset.valor.toFixed(2)} m</small>
                      </button>
                    )
                  })}
                </div>
              </div>
            </section>

            <section className="panel">
              <div className="panel__head">
                <div>
                  <h2>Parámetros de línea</h2>
                  <p>Ajustes de lectura continua y prioridad de eventos</p>
                </div>
              </div>

              <div className="ctrl-param-list">
                <div className="automation-row">
                  <span>
                    <span>
                      <b>Presión de referencia (~2.30 bar)</b>
                      <small>Mantiene lectura estable y desciende al activarse una fuga</small>
                    </span>
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={estado?.simular_presion ?? true}
                    aria-label="Presión de referencia"
                    disabled={ocupado !== null}
                    className={`switch info${estado?.simular_presion ?? true ? ' on' : ''}`}
                    onClick={() => {
                      const siguiente = !(estado?.simular_presion ?? true)
                      void ejecutarAccion(
                        'cfg-presion',
                        () => controlApi.actualizarConfig({ simular_presion: siguiente }),
                        siguiente ? 'Presión de referencia activada' : 'Presión de referencia desactivada',
                      )
                    }}
                  >
                    <i />
                  </button>
                </div>

                <div className="automation-row">
                  <span>
                    <span>
                      <b>Priorizar eventos del panel</b>
                      <small>Descarta alertas automáticas externas mientras esté activo</small>
                    </span>
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={estado?.solo_alertas_control ?? true}
                    aria-label="Priorizar eventos del panel"
                    disabled={ocupado !== null}
                    className={`switch info${estado?.solo_alertas_control ?? true ? ' on' : ''}`}
                    onClick={() => {
                      const siguiente = !(estado?.solo_alertas_control ?? true)
                      void ejecutarAccion(
                        'cfg-ia',
                        () => controlApi.actualizarConfig({ solo_alertas_control: siguiente }),
                        siguiente ? 'Prioridad del panel activada' : 'Detecciones externas habilitadas',
                      )
                    }}
                  >
                    <i />
                  </button>
                </div>
              </div>

              <div className="ctrl-nodes">
                <span className={estado?.mqtt_conectado ? 'ctrl-node-chip ctrl-node-chip--ok' : 'ctrl-node-chip ctrl-node-chip--err'}>
                  <i />
                  MQTT {estado?.mqtt_conectado ? 'Conectado' : 'Desconectado'}
                </span>
                <span className={chipClase(estado?.dispositivos?.acq01)}>
                  <i />
                  acq01 · {chipTexto(estado?.dispositivos?.acq01)}
                </span>
                <span className={chipClase(estado?.dispositivos?.act01)}>
                  <i />
                  act01 · {chipTexto(estado?.dispositivos?.act01)}
                </span>
              </div>

              {estado?.ultima_accion && <p className="ctrl-foot-note">Último registro: {estado.ultima_accion}</p>}
            </section>
          </div>
        </div>
      </main>

      {aviso && (
        <div className="toast" role="status">
          <span>
            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="3">
              <path d="m5 12 4 4L19 6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
          {aviso}
        </div>
      )}
    </div>
  )
}
