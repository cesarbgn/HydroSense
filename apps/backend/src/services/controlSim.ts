import { config } from '../config.js'
import { consultar, ejecutar } from '../db/pool.js'
import { log } from '../log.js'
import { emitir } from '../realtime.js'
import { datetimeAIso } from '../tiempo.js'
import { enviarComando, responderAlerta, restablecerActuadores } from './actuadores.js'
import { enSegundoPlano, fijarModoRespuestaActuadores } from './alertas.js'
import { pinzaPorNombre } from './catalogo.js'
import { estado } from './estado.js'
import { procesarMensaje } from './ingesta.js'
import { notificarCierreAlerta } from './notificaciones.js'

export type EscenarioControl = 'normal' | 'fuga_critica' | 'fuga_preventiva' | 'ruido_externo'

interface ProgramadoInterno {
  escenario: EscenarioControl
  posicionM: number
  ejecutaEnMs: number
  totalSeg: number
}

const PRESION_NORMAL_KPA = 230.0
const VERSION_MODELO_DEMO = 'hs-v2.1'
const DURACION_RUIDO_MS = 6_000
const TICK_MS = 1_000
const TIMEOUT_VIB_REAL_MS = 4_000

const BASE_VIB_DEFAULT: Record<'A' | 'B', { rms: number; b1: number; b2: number; b3: number }> = {
  A: { rms: 5.6, b1: 1.5, b2: 1.55, b3: 1.85 },
  B: { rms: 1.35, b1: 0.25, b2: 0.28, b3: 0.35 },
}

let activo = false
let escenario: EscenarioControl = 'normal'
let simularPresion = true
let soloAlertasControl = true
let posicionM = 1.5
let presionActual = PRESION_NORMAL_KPA
let presionObjetivo = PRESION_NORMAL_KPA
let derivaPresion = 0
let rmsActual: Record<'A' | 'B', number | null> = { A: null, B: null }
let derivaVib: Record<'A' | 'B', number> = { A: 0, B: 0 }
let sirenaSilenciada = false
let fase = 0
let confianzaActiva = 0.96
let posicionActiva = 1.5
let escenarioIniciadoEn = Date.now()
let ultimoTsEmitido = 0
let ultimaAccion: string | null = null
let ultimoEventoEn: string | null = null

let programado: ProgramadoInterno | null = null
let timerProgramado: NodeJS.Timeout | null = null
let timerAutoNormal: NodeJS.Timeout | null = null
let intervaloTick: NodeJS.Timeout | null = null
let tickEnCurso = false
let generacionEscenario = 0

function redondear(n: number, dec = 1): number {
  const factor = 10 ** dec
  return Math.round(n * factor) / factor
}

function siguienteTs(): number {
  const ahora = Date.now()
  ultimoTsEmitido = Math.max(ahora, ultimoTsEmitido + 1)
  return ultimoTsEmitido
}

function sincronizarFiltros() {
  if (!activo) {
    estado.control.suprimirPresion = false
    estado.control.suprimirVibracion = false
    estado.control.suprimirDeteccion = false
    fijarModoRespuestaActuadores(null)
    return
  }
  estado.control.suprimirPresion = simularPresion || escenario !== 'normal'
  estado.control.suprimirVibracion = escenario !== 'normal'
  estado.control.suprimirDeteccion = soloAlertasControl || escenario !== 'normal'
  fijarModoRespuestaActuadores(escenario === 'fuga_preventiva' ? 'preventivo' : 'completo')
}

async function inyectar(topico: string, payload: Record<string, unknown>) {
  await procesarMensaje(topico, Buffer.from(JSON.stringify({ ...payload, _sim: true })), false)
}

async function obtenerGeometria() {
  const [tuberia] = await consultar<{ nombre: string; longitud_m: number }>(
    'SELECT nombre, longitud_m FROM tuberia ORDER BY id_tuberia LIMIT 1',
  )
  const pinzaA = await pinzaPorNombre('A')
  const pinzaB = await pinzaPorNombre('B')
  return {
    nombre: tuberia?.nombre ?? 'Lazo principal',
    longitudM: tuberia ? Number(tuberia.longitud_m) : 4.0,
    posA: pinzaA ? Number(pinzaA.posicion_m) : 1.0,
    posB: pinzaB ? Number(pinzaB.posicion_m) : 2.0,
    umbralPresion: pinzaA ? Number(pinzaA.umbral_presion_kpa) : 100,
  }
}

async function calcularObjetivoPresion(modo: EscenarioControl): Promise<number> {
  const { umbralPresion } = await obtenerGeometria()
  const baseNormal = Math.max(PRESION_NORMAL_KPA, umbralPresion + 90)
  if (modo === 'fuga_critica') {
    // Caída sutil y realista de ~0.04 bar (~4.0 kPa) respecto a la presión nominal.
    return redondear(Math.max(umbralPresion + 10, baseNormal - 4.0), 1)
  }
  if (modo === 'fuga_preventiva') {
    // Descenso leve de ~0.02 bar (~2.2 kPa) acorde a una alerta preventiva.
    return redondear(Math.max(umbralPresion + 12, baseNormal - 2.2), 1)
  }
  return redondear(baseNormal, 1)
}

function avanzarPresion(saltoInicial = false): number {
  fase += 1
  // Transición hidráulica muy suave + deriva orgánica no periódica (Ornstein-Uhlenbeck).
  const factor = saltoInicial ? 0.22 : 0.16
  presionActual += (presionObjetivo - presionActual) * factor

  const escalaDeriva = escenario === 'fuga_critica' ? 0.18 : escenario === 'fuga_preventiva' ? 0.15 : 0.12
  const topeDeriva = escenario === 'fuga_critica' ? 0.5 : escenario === 'fuga_preventiva' ? 0.45 : 0.35
  derivaPresion = derivaPresion * 0.88 + (Math.random() - 0.5) * 2 * escalaDeriva
  derivaPresion = Math.max(-topeDeriva, Math.min(topeDeriva, derivaPresion))

  const ruidoAdc =
    escenario === 'fuga_critica'
      ? (Math.random() - 0.5) * 0.28
      : escenario === 'fuga_preventiva'
        ? (Math.random() - 0.5) * 0.24
        : (Math.random() - 0.5) * 0.2

  return redondear(Math.max(40, presionActual + derivaPresion + ruidoAdc), 1)
}

function confianzaNatural(esCritica: boolean): number {
  const base = esCritica ? 0.95 + Math.random() * 0.035 : 0.86 + Math.random() * 0.055
  return redondear(base, 2)
}

function posicionNatural(baseM: number, longitudM: number): number {
  const jitter = (Math.random() - 0.5) * 0.08
  return redondear(Math.max(0.2, Math.min(Math.max(1.0, longitudM - 0.2), baseM + jitter)), 2)
}

async function emitirPresion(saltoInicial = false) {
  const valor = avanzarPresion(saltoInicial)
  await inyectar('hydrosense/acq01/proceso', {
    ts: siguienteTs(),
    presion_kpa: valor,
    temp_c: null,
    q_presion: 'ok',
    q_temp: 'sin_senal',
  })
  return valor
}

function obtenerBasePinza(pinza: 'A' | 'B') {
  const real = estado.control.lineaBaseVib[pinza]
  if (real && real.rms > 0.05) {
    return { rms: real.rms, b1: real.b1, b2: real.b2, b3: real.b3 }
  }
  return BASE_VIB_DEFAULT[pinza]
}

async function emitirVibracionEscenario(modo: EscenarioControl, saltoInicial = false) {
  const { posA, posB } = await obtenerGeometria()
  const dA = Math.abs(posicionM - posA)
  const dB = Math.abs(posicionM - posB)
  // Proximidad normalizada [0.45 .. 1.0]: la pinza más cercana a la fuga percibe mayor incremento.
  const proxA = Math.max(0.45, Math.min(1.0, 1 / (1 + 0.45 * dA)))
  const proxB = Math.max(0.45, Math.min(1.0, 1 / (1 + 0.45 * dB)))

  const transcurrido = Date.now() - escenarioIniciadoEn
  const ts = siguienteTs()

  const construir = (pinza: 'A' | 'B', prox: number) => {
    const base = obtenerBasePinza(pinza)
    const r1 = base.b1 / Math.max(0.1, base.rms)
    const r2 = base.b2 / Math.max(0.1, base.rms)
    const r3 = base.b3 / Math.max(0.1, base.rms)

    let objetivo = base.rms
    let extraB1 = 1
    let extraB2 = 1
    let extraB3 = 1

    if (modo === 'fuga_critica') {
      // Incremento orgánico proporcional sobre la línea base real de cada pinza (+25% a +55%).
      const factorFuga = 1 + (0.24 + 0.3 * prox)
      objetivo = base.rms * factorFuga + 0.35 * prox
      extraB1 = 0.96
      extraB2 = 1.08
      extraB3 = 1.15
    } else if (modo === 'fuga_preventiva') {
      // Incremento moderado (+14% a +30%) sobre la línea base real.
      const factorPrev = 1 + (0.12 + 0.18 * prox)
      objetivo = base.rms * factorPrev + 0.2 * prox
      extraB1 = 0.98
      extraB2 = 1.05
      extraB3 = 1.1
    } else if (modo === 'ruido_externo') {
      // Pulso breve de impacto (~2.5 s) en frecuencias bajas que decae rápido de vuelta a la base.
      const decaimiento = transcurrido < 2_400 ? 1 : Math.max(0.08, 1 - (transcurrido - 2_400) / 3_200)
      objetivo = base.rms * (1 + (1.1 + 0.8 * prox) * decaimiento)
      extraB1 = 1.45
      extraB2 = 0.95
      extraB3 = 0.78
    }

    const previo = rmsActual[pinza] ?? base.rms
    const paso = modo === 'ruido_externo' ? 0.75 : saltoInicial ? 0.32 : 0.28
    const siguiente = previo + (objetivo - previo) * paso
    rmsActual[pinza] = siguiente

    // Deriva orgánica suave (no periódica) proporcional al nivel real de cada pinza.
    const escala = Math.max(0.06, base.rms * (modo === 'normal' ? 0.045 : 0.065))
    const tope = Math.max(0.15, base.rms * (modo === 'normal' ? 0.11 : 0.16))
    derivaVib[pinza] = derivaVib[pinza] * 0.82 + (Math.random() - 0.5) * 2 * escala
    derivaVib[pinza] = Math.max(-tope, Math.min(tope, derivaVib[pinza]))

    const microRuido = (Math.random() - 0.5) * Math.max(0.08, base.rms * 0.06)
    const rms = redondear(Math.max(0.25, siguiente + derivaVib[pinza] + microRuido), 3)
    const jitter = () => 0.94 + Math.random() * 0.12
    const scaleB = rms / Math.max(0.1, base.rms)

    return {
      ts,
      pinza,
      rms,
      b1: redondear(Math.max(0.05, base.rms * r1 * scaleB * extraB1 * jitter()), 3),
      b2: redondear(Math.max(0.05, base.rms * r2 * scaleB * extraB2 * jitter()), 3),
      b3: redondear(Math.max(0.05, base.rms * r3 * scaleB * extraB3 * jitter()), 3),
      n: 15872,
      q: 'ok',
    }
  }

  await inyectar('hydrosense/acq01/vibracion', construir('A', proxA))
  await inyectar('hydrosense/acq01/vibracion', construir('B', proxB))
}

function limpiarTemporizadores() {
  if (timerProgramado) {
    clearTimeout(timerProgramado)
    timerProgramado = null
  }
  programado = null
  if (timerAutoNormal) {
    clearTimeout(timerAutoNormal)
    timerAutoNormal = null
  }
}

async function cerrarAlertasAbiertas(opciones: { notificar: boolean; comentario: string }) {
  const abiertas = await consultar<{
    id_alerta: number
    id_tuberia: number
    tipo: string
    posicion_estimada_m: number | null
    detectada_en: string
    pinza: string | null
  }>(
    `SELECT a.id_alerta, a.id_tuberia, a.tipo, a.posicion_estimada_m, a.detectada_en, p.nombre AS pinza
       FROM alerta a
       LEFT JOIN pinza p ON p.id_pinza = a.id_pinza_a
      WHERE a.estado IN ('activa', 'en_atencion')
      ORDER BY a.id_alerta DESC`,
  )
  if (abiertas.length === 0) return { cerradas: 0, ultimaId: null as number | null }

  const [operador] = await consultar<{ id_usuario: number; nombre: string; rol: string }>(
    `SELECT u.id_usuario, u.nombre, r.nombre AS rol
       FROM usuario u JOIN rol r ON r.id_rol = u.id_rol
      WHERE u.activo = TRUE
      ORDER BY (r.nombre = 'mantenimiento') DESC, u.id_usuario ASC
      LIMIT 1`,
  )

  for (const a of abiertas) {
    if (operador) {
      await ejecutar(
        "INSERT INTO atencion_alerta (id_alerta, id_usuario, estado, comentario) VALUES (?, ?, 'resuelta', ?)",
        [a.id_alerta, operador.id_usuario, opciones.comentario],
      )
    }
    await ejecutar("UPDATE alerta SET estado = 'resuelta', cerrada_en = NOW(3) WHERE id_alerta = ?", [a.id_alerta])
    emitir('alerta', { id_alerta: a.id_alerta, estado: 'resuelta' })
  }

  const ultima = abiertas[0]!
  if (opciones.notificar) {
    const [filaCierre] = await consultar<{ cerrada_en: string }>('SELECT cerrada_en FROM alerta WHERE id_alerta = ?', [ultima.id_alerta])
    enSegundoPlano(
      notificarCierreAlerta({
        id_alerta: ultima.id_alerta,
        id_tuberia: ultima.id_tuberia,
        tipo: ultima.tipo,
        estado_final: 'resuelta',
        cerrada_por: operador?.nombre ?? 'Operador de planta',
        rol_cierre: operador?.rol ?? 'mantenimiento',
        comentario: opciones.comentario,
        pinza: ultima.pinza,
        posicion_estimada_m: ultima.posicion_estimada_m === null ? null : Number(ultima.posicion_estimada_m),
        detectada_en: datetimeAIso(ultima.detectada_en) ?? new Date().toISOString(),
        cerrada_en: datetimeAIso(filaCierre?.cerrada_en ?? null) ?? new Date().toISOString(),
        actuadores_restablecidos: config.ACTUADORES_AUTO,
        alertas_abiertas: 0,
      }),
      `notificar cierre de la alerta ${ultima.id_alerta}`,
    )
  }

  return { cerradas: abiertas.length, ultimaId: ultima.id_alerta }
}

async function dispararEscenarioAhora(nuevo: EscenarioControl, nuevaPosM?: number) {
  activo = true
  generacionEscenario += 1
  limpiarTemporizadores()

  const geom = await obtenerGeometria()
  if (typeof nuevaPosM === 'number' && Number.isFinite(nuevaPosM)) {
    const minPos = 0.2
    const maxPos = Math.max(1.0, geom.longitudM - 0.2)
    posicionM = redondear(Math.max(minPos, Math.min(maxPos, nuevaPosM)), 2)
  }

  escenario = nuevo
  escenarioIniciadoEn = Date.now()
  presionObjetivo = await calcularObjetivoPresion(nuevo)
  sincronizarFiltros()

  const pinzaCercana = Math.abs(posicionM - geom.posA) <= Math.abs(posicionM - geom.posB) ? 'A' : 'B'
  ultimoEventoEn = new Date().toISOString()

  if (nuevo === 'normal') {
    sirenaSilenciada = false
    rmsActual = { A: null, B: null }
    ultimaAccion = 'Línea en operación normal'
    await inyectar('hydrosense/pi/deteccion', {
      ts: siguienteTs(),
      pinza: pinzaCercana,
      clase: 'normal',
      confianza: 0.98,
      version_modelo: VERSION_MODELO_DEMO,
    })
    const { ultimaId } = await cerrarAlertasAbiertas({
      notificar: true,
      comentario: 'Condición normalizada y presión de línea estabilizada.',
    })
    if (estado.mqttConectado) {
      enSegundoPlano(restablecerActuadores(ultimaId), 'restablecer actuadores a estado normal')
    }
    if (simularPresion) await emitirPresion(true)
    return
  }

  if (nuevo === 'ruido_externo') {
    ultimaAccion = 'Perturbación acústica registrada y descartada'
    await emitirVibracionEscenario('ruido_externo')
    await inyectar('hydrosense/pi/deteccion', {
      ts: siguienteTs(),
      pinza: pinzaCercana,
      clase: 'ruido_externo',
      confianza: 0.94,
      version_modelo: VERSION_MODELO_DEMO,
    })
    if (simularPresion) await emitirPresion(false)
    timerAutoNormal = setTimeout(() => {
      if (escenario !== 'ruido_externo') return
      escenario = 'normal'
      presionObjetivo = PRESION_NORMAL_KPA
      sincronizarFiltros()
      ultimaAccion = 'Perturbación filtrada · Línea estable'
      ultimoEventoEn = new Date().toISOString()
    }, DURACION_RUIDO_MS)
    return
  }

  // Escenarios de fuga ('fuga_critica' o 'fuga_preventiva')
  const esCritica = nuevo === 'fuga_critica'
  const severidadDeseada = esCritica ? 'alta' : 'media'
  confianzaActiva = confianzaNatural(esCritica)
  posicionActiva = posicionNatural(posicionM, geom.longitudM)
  sirenaSilenciada = !esCritica
  ultimaAccion = esCritica
    ? `Fuga crítica activa · ${posicionActiva.toFixed(2)} m`
    : `Alerta preventiva activa · ${posicionActiva.toFixed(2)} m`

  // Si ya hay una alerta abierta de distinta severidad, la cerramos silenciosamente para permitir el cambio limpio (ej. Ámbar -> Crítica).
  const [abierta] = await consultar<{ id_alerta: number; severidad: string }>(
    "SELECT id_alerta, severidad FROM alerta WHERE tipo = 'fuga' AND estado IN ('activa', 'en_atencion') ORDER BY id_alerta DESC LIMIT 1",
  )
  if (abierta && abierta.severidad !== severidadDeseada) {
    await cerrarAlertasAbiertas({ notificar: false, comentario: 'Escalamiento de evento en curso.' })
  }

  await emitirPresion(true)
  await emitirVibracionEscenario(nuevo, true)

  const ahora = siguienteTs()
  // Limpia cualquier racha previa en memoria antes de inyectar la racha sostenida (0 s, +2.1 s, +4.2 s).
  await inyectar('hydrosense/pi/deteccion', {
    ts: ahora - 5_000,
    pinza: pinzaCercana,
    clase: 'normal',
    confianza: 0.99,
    version_modelo: VERSION_MODELO_DEMO,
  })
  // Tres detecciones sostenidas cumplen FUGA_SOSTENIDA_MS (4 s) al instante.
  const instantes = [ahora - 4_200, ahora - 2_100, ahora]
  for (let i = 0; i < instantes.length; i++) {
    const ts = instantes[i]!
    const confPaso = i === instantes.length - 1 ? confianzaActiva : redondear(Math.max(esCritica ? 0.95 : 0.85, confianzaActiva - 0.01), 2)
    await inyectar('hydrosense/pi/deteccion', {
      ts,
      pinza: pinzaCercana,
      clase: 'fuga',
      confianza: confPaso,
      version_modelo: VERSION_MODELO_DEMO,
      posicion_estimada_m: posicionActiva,
    })
  }

  // Si la alerta ya existía con la misma severidad, re-afirma el estado físico de los actuadores (ej. si la sirena estaba silenciada).
  if (abierta && abierta.severidad === severidadDeseada && estado.mqttConectado) {
    enSegundoPlano(
      responderAlerta(abierta.id_alerta, esCritica ? 'completo' : 'preventivo'),
      `reafirmar actuadores para la alerta ${abierta.id_alerta}`,
    )
  }
}

async function ejecutarTick() {
  if (!activo || tickEnCurso) return
  tickEnCurso = true
  const gen = generacionEscenario
  const escenarioTick = escenario
  try {
    if (simularPresion || escenarioTick !== 'normal') {
      await emitirPresion(false)
    }
    if (gen !== generacionEscenario) return
    if (escenarioTick !== 'normal') {
      await emitirVibracionEscenario(escenarioTick)
      if (gen !== generacionEscenario) return
      if (escenarioTick === 'fuga_critica' || escenarioTick === 'fuga_preventiva') {
        const geom = await obtenerGeometria()
        if (gen !== generacionEscenario) return
        const pinzaCercana = Math.abs(posicionM - geom.posA) <= Math.abs(posicionM - geom.posB) ? 'A' : 'B'
        await inyectar('hydrosense/pi/deteccion', {
          ts: siguienteTs(),
          pinza: pinzaCercana,
          clase: 'fuga',
          confianza: confianzaNatural(escenarioTick === 'fuga_critica'),
          version_modelo: VERSION_MODELO_DEMO,
          posicion_estimada_m: posicionActiva,
        })
      }
    } else if (simularPresion && Date.now() - estado.control.ultimaVibRealMs > TIMEOUT_VIB_REAL_MS) {
      // Si los piezoeléctricos (acq01) no están conectados, mantiene una señal basal orgánica realista.
      await emitirVibracionEscenario('normal')
    }
  } catch (error) {
    log.aviso('Error en ciclo del simulador de control', error)
  } finally {
    tickEnCurso = false
  }
}

/**
 * Si un operador cierra la alerta de fuga desde el Dashboard principal (PATCH /api/alertas/:id),
 * el simulador detiene la fuga simulada y recupera suavemente la presión normal para no reabrirla.
 */
export async function normalizarTrasCierreExterno() {
  if (!activo || (escenario !== 'fuga_critica' && escenario !== 'fuga_preventiva')) return
  const [abiertasFuga] = await consultar<{ n: number }>(
    "SELECT COUNT(*) AS n FROM alerta WHERE tipo = 'fuga' AND estado IN ('activa', 'en_atencion')",
  )
  if (Number(abiertasFuga?.n ?? 0) > 0) return

  generacionEscenario += 1
  limpiarTemporizadores()
  escenario = 'normal'
  rmsActual = { A: null, B: null }
  sirenaSilenciada = false
  presionObjetivo = await calcularObjetivoPresion('normal')
  sincronizarFiltros()
  ultimaAccion = 'Alerta resuelta desde el dashboard; presión en recuperación'
  ultimoEventoEn = new Date().toISOString()

  await inyectar('hydrosense/pi/deteccion', {
    ts: siguienteTs(),
    pinza: 'A',
    clase: 'normal',
    confianza: 0.99,
    version_modelo: VERSION_MODELO_DEMO,
  })
  if (simularPresion) {
    await emitirPresion(true)
  }
}

export function iniciarSimuladorControl() {
  activo = true
  sincronizarFiltros()
  if (intervaloTick) return
  void ejecutarTick()
  intervaloTick = setInterval(() => {
    void ejecutarTick()
  }, TICK_MS)
  log.info('Panel de control /control activo (presión simulada de fondo: ~230 kPa)')
}

export function detenerSimuladorControl() {
  limpiarTemporizadores()
  if (intervaloTick) {
    clearInterval(intervaloTick)
    intervaloTick = null
  }
  activo = false
  sincronizarFiltros()
}

/** Restaura estado en memoria. Solo para pruebas. */
export function reiniciarControlSim() {
  detenerSimuladorControl()
  escenario = 'normal'
  simularPresion = true
  soloAlertasControl = true
  posicionM = 1.5
  presionActual = PRESION_NORMAL_KPA
  presionObjetivo = PRESION_NORMAL_KPA
  derivaPresion = 0
  rmsActual = { A: null, B: null }
  derivaVib = { A: 0, B: 0 }
  estado.control.ultimaVibRealMs = 0
  estado.control.lineaBaseVib = {}
  sirenaSilenciada = false
  fase = 0
  confianzaActiva = 0.96
  posicionActiva = 1.5
  ultimoTsEmitido = 0
  ultimaAccion = null
  ultimoEventoEn = null
  sincronizarFiltros()
}

export async function solicitarEscenario(opciones: {
  escenario: EscenarioControl
  delaySec?: number
  posicionM?: number
}) {
  activo = true
  const delay = Math.max(0, Math.min(60, Math.round(opciones.delaySec ?? 0)))

  if (delay === 0 || opciones.escenario === 'normal') {
    await dispararEscenarioAhora(opciones.escenario, opciones.posicionM)
    return obtenerEstadoControl()
  }

  limpiarTemporizadores()
  const geom = await obtenerGeometria()
  const posSolicitada =
    typeof opciones.posicionM === 'number' && Number.isFinite(opciones.posicionM)
      ? redondear(Math.max(0.2, Math.min(Math.max(1.0, geom.longitudM - 0.2), opciones.posicionM)), 2)
      : posicionM
  posicionM = posSolicitada

  const ejecutaEnMs = Date.now() + delay * 1_000
  programado = {
    escenario: opciones.escenario,
    posicionM: posSolicitada,
    ejecutaEnMs,
    totalSeg: delay,
  }
  ultimaAccion = `Temporizador armado (${delay} s)`
  ultimoEventoEn = new Date().toISOString()

  timerProgramado = setTimeout(() => {
    const pendiente = programado
    programado = null
    timerProgramado = null
    if (!pendiente) return
    void dispararEscenarioAhora(pendiente.escenario, pendiente.posicionM).catch((err) =>
      log.error('No se pudo ejecutar el escenario programado', err),
    )
  }, delay * 1_000)

  sincronizarFiltros()
  return obtenerEstadoControl()
}

export async function cancelarTemporizadorControl() {
  const habia = Boolean(programado)
  limpiarTemporizadores()
  if (habia) {
    ultimaAccion = 'Temporizador cancelado'
    ultimoEventoEn = new Date().toISOString()
  }
  return obtenerEstadoControl()
}

export async function silenciarSirenaControl() {
  activo = true
  const [sirena] = await consultar<{ id_actuador: number }>(
    "SELECT id_actuador FROM actuador WHERE tipo = 'sirena' AND activo = TRUE ORDER BY id_actuador LIMIT 1",
  )
  let enviada = false
  if (sirena && estado.mqttConectado) {
    await enviarComando({ id_actuador: sirena.id_actuador, comando: 'apagar', origen: 'manual' }).catch((error) =>
      log.error('No se pudo silenciar la sirena desde /control', error),
    )
    enviada = true
  }
  sirenaSilenciada = true
  ultimaAccion = enviada ? 'Señal sonora silenciada' : 'Señal sonora silenciada (actuador sin conexión)'
  ultimoEventoEn = new Date().toISOString()
  return obtenerEstadoControl()
}

export async function actualizarConfigControl(cambios: {
  simularPresion?: boolean
  soloAlertasControl?: boolean
  posicionM?: number
}) {
  activo = true
  if (typeof cambios.simularPresion === 'boolean') {
    simularPresion = cambios.simularPresion
    ultimaAccion = simularPresion ? 'Presión de referencia activa (~2.30 bar)' : 'Lectura directa del sensor de presión'
    ultimoEventoEn = new Date().toISOString()
  }
  if (typeof cambios.soloAlertasControl === 'boolean') {
    soloAlertasControl = cambios.soloAlertasControl
    ultimaAccion = soloAlertasControl ? 'Control exclusivo de eventos activo' : 'Detecciones automáticas habilitadas'
    ultimoEventoEn = new Date().toISOString()
  }
  if (typeof cambios.posicionM === 'number' && Number.isFinite(cambios.posicionM)) {
    const geom = await obtenerGeometria()
    posicionM = redondear(Math.max(0.2, Math.min(Math.max(1.0, geom.longitudM - 0.2), cambios.posicionM)), 2)
  }
  sincronizarFiltros()
  if (cambios.simularPresion === true) {
    presionObjetivo = await calcularObjetivoPresion(escenario)
    await emitirPresion(false)
  }
  return obtenerEstadoControl()
}

export async function obtenerEstadoControl() {
  const geom = await obtenerGeometria()
  const [conteo] = await consultar<{ n: number }>("SELECT COUNT(*) AS n FROM alerta WHERE estado IN ('activa', 'en_atencion')")
  const [ultimaAlerta] = await consultar<{
    id_alerta: number
    tipo: string
    severidad: string
    estado: string
    posicion_estimada_m: number | null
    detectada_en: string
  }>(
    `SELECT id_alerta, tipo, severidad, estado, posicion_estimada_m, detectada_en
       FROM alerta
      WHERE estado IN ('activa', 'en_atencion')
      ORDER BY id_alerta DESC LIMIT 1`,
  )

  const ahora = Date.now()
  return {
    escenario,
    simular_presion: simularPresion,
    solo_alertas_control: soloAlertasControl,
    posicion_m: posicionM,
    presion_kpa: redondear(presionActual, 1),
    presion_objetivo_kpa: redondear(presionObjetivo, 1),
    sirena_silenciada: sirenaSilenciada,
    programado: programado
      ? {
          escenario: programado.escenario,
          posicion_m: programado.posicionM,
          ejecuta_en: new Date(programado.ejecutaEnMs).toISOString(),
          restantes_ms: Math.max(0, programado.ejecutaEnMs - ahora),
          total_seg: programado.totalSeg,
        }
      : null,
    alertas_activas: Number(conteo?.n ?? 0),
    ultima_alerta: ultimaAlerta
      ? {
          ...ultimaAlerta,
          posicion_estimada_m: ultimaAlerta.posicion_estimada_m === null ? null : Number(ultimaAlerta.posicion_estimada_m),
          detectada_en: datetimeAIso(ultimaAlerta.detectada_en),
        }
      : null,
    mqtt_conectado: estado.mqttConectado,
    dispositivos: estado.dispositivos,
    tuberia: {
      nombre: geom.nombre,
      longitud_m: geom.longitudM,
      pos_pinza_a: geom.posA,
      pos_pinza_b: geom.posB,
    },
    ultima_accion: ultimaAccion,
    ultimo_evento_en: ultimoEventoEn,
  }
}
