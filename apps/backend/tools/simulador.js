// Simula los dos ESP32 y el servicio de IA, según docs/contrato_mqtt.md.
//   pnpm simulador [opciones]
//   pnpm demo                       (atajo para: pnpm simulador --demo)
//
// Opciones:
//   --demo                 guion completo normal (10 s) -> fuga (20 s) -> normal (Plan B presentación)
//   --ciclo                repite el guion normal -> fuga -> normal indefinidamente (útil con --demo)
//   --fuga                 inicia directamente en modo fuga desde el segundo 0
//   --fuga-tras=N          inicia el modo fuga a los N segundos
//   --duracion-fuga=N      mantiene la fuga durante N segundos y luego regresa a operación normal
//   --pos=M                posición estimada de la fuga en metros (por defecto 1.85 m; ej. --pos=1.85)
//   --sin-pos              no envía posicion_estimada_m en las detecciones de fuga
//   --sin-sensor-presion   presión con q_presion "sin_senal" y valor null
//   --sin-sensor-temp      temperatura -127 con q_temp "ok" (como un DS18B20 desconectado)
//   --presion-baja         presión por debajo del umbral por defecto (100 kPa)
//   --duplicados           repite cada mensaje con el mismo ts (como un reintento de MQTT)
//   --sin-coral            no publica detecciones (para probar el respaldo RMS)
//   --segundos=N           termina después de N segundos
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { config as cargarEnv } from 'dotenv'
import mqtt from 'mqtt'

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
cargarEnv({ path: path.join(raiz, '.env'), quiet: true })

const argumentos = process.argv.slice(2)
const bandera = (nombre) => argumentos.includes(`--${nombre}`)
const valor = (nombre) => {
  const arg = argumentos.find((a) => a.startsWith(`--${nombre}=`))
  if (!arg) return null
  const numero = Number(arg.split('=')[1])
  return Number.isFinite(numero) ? numero : null
}

const modoDemo = bandera('demo')
const modoCiclo = bandera('ciclo')
const fugaTras = bandera('fuga') ? 0 : (valor('fuga-tras') ?? (modoDemo ? 10 : null))
const duracionFuga = valor('duracion-fuga') ?? (modoDemo ? 20 : null)
const segundos = valor('segundos')
const duplicados = bandera('duplicados')
const sinPos = bandera('sin-pos')
const posicionObjetivo = sinPos ? null : Math.max(0, Math.min(4, valor('pos') ?? 1.85))
const inicio = Date.now()

const POS_PINZA = { A: 1.0, B: 2.0 }
const azar = (centro, amplitud) => centro + (Math.random() * 2 - 1) * amplitud
const redondear = (n) => Math.round(n * 1000) / 1000
const redondearPos = (n) => Math.round(n * 100) / 100

/** Devuelve la fase actual del guion: 'normal' | 'fuga' | 'recuperacion'. */
function faseActual(transcurridoSeg) {
  if (fugaTras === null) return 'normal'
  if (modoCiclo && duracionFuga !== null) {
    const periodo = fugaTras + duracionFuga + 20
    const t = transcurridoSeg % periodo
    if (t < fugaTras) return 'normal'
    if (t < fugaTras + duracionFuga) return 'fuga'
    return 'recuperacion'
  }
  if (transcurridoSeg < fugaTras) return 'normal'
  if (duracionFuga === null || transcurridoSeg < fugaTras + duracionFuga) return 'fuga'
  return 'recuperacion'
}

// Un cliente por ESP32: cada uno necesita su propio LWT, como en el hardware real.
function conectarEsp(clave) {
  return mqtt.connect(process.env.MQTT_URL ?? 'mqtt://127.0.0.1:1883', {
    clientId: `simulador-${clave}-${process.pid}`,
    will: { topic: `hydrosense/${clave}/estado`, payload: 'offline', retain: true, qos: 1 },
  })
}

const acq = conectarEsp('acq01')
const act = conectarEsp('act01')

acq.on('connect', () => acq.publish('hydrosense/acq01/estado', 'online', { retain: true, qos: 1 }))
act.on('connect', () => {
  act.publish('hydrosense/act01/estado', 'online', { retain: true, qos: 1 })
  act.subscribe('hydrosense/act01/cmd', { qos: 1 })
})

const iconoOrden = (actuador, comando) => {
  if (actuador === 'torreta') {
    if (comando === 'rojo') return '🔴'
    if (comando === 'amarillo') return '🟡'
    if (comando === 'verde') return '🟢'
  }
  if (actuador === 'sirena') return comando === 'encender' ? '🚨' : '🔇'
  return '⚙️'
}

act.on('message', (_topico, carga) => {
  const orden = JSON.parse(carga.toString())
  const icono = iconoOrden(orden.actuador, orden.comando)
  console.log(`${icono} [act01] ${orden.actuador} -> ${orden.comando} (acción ${orden.id_accion})`)
  setTimeout(() => {
    act.publish('hydrosense/act01/ack', JSON.stringify({ id_accion: orden.id_accion, ok: true, ts: Date.now() }), { qos: 1 })
  }, 150)
})

function enviar(cliente, topico, datos) {
  const texto = JSON.stringify(datos)
  cliente.publish(topico, texto, { qos: 1 })
  if (duplicados) cliente.publish(topico, texto, { qos: 1 })
}

let presion = 185
let fasePrevia = null

function anunciarFase(fase) {
  if (fase === fasePrevia) return
  fasePrevia = fase
  if (fase === 'normal') {
    console.log(
      fugaTras !== null
        ? `🟢 [FASE 1 · NORMAL] Operación estable. La fuga iniciará en ~${fugaTras} s...`
        : '🟢 [NORMAL] Publicando lecturas estables...',
    )
  } else if (fase === 'fuga') {
    const posTxt = posicionObjetivo === null ? 'sin posición' : `~${posicionObjetivo.toFixed(2)} m`
    const durTxt = duracionFuga !== null ? ` durante ${duracionFuga} s` : ''
    console.log(`🔴 [FASE 2 · FUGA] Simulando fuga en ${posTxt}${durTxt} (espera 4 s para alerta + correo rojo)...`)
  } else if (fase === 'recuperacion') {
    console.log('✅ [FASE 3 · RECUPERACIÓN] Fuga detenida, valores regresando a normal. Cierra la alerta en el Dashboard para probar el restablecimiento automático y el correo verde.')
  }
}

/** Calcula amplitud física en cada pinza según la distancia a `posicionObjetivo`. */
function intensidadPinza(pinza, enFuga) {
  if (!enFuga) return 5
  const pos = posicionObjetivo ?? 2.0
  const dist = Math.abs(pos - POS_PINZA[pinza])
  // Atenuación exponencial coherente con el modelo físico (alpha ~1.0/m): más cerca => más energía.
  return 14 + 28 * Math.exp(-1.0 * dist)
}

function pinzaDominante() {
  if (posicionObjetivo === null) return 'B'
  return Math.abs(posicionObjetivo - POS_PINZA.A) <= Math.abs(posicionObjetivo - POS_PINZA.B) ? 'A' : 'B'
}

function publicarTodo() {
  const ts = Date.now()
  const transcurrido = (ts - inicio) / 1000
  const fase = faseActual(transcurrido)
  const fuga = fase === 'fuga'
  anunciarFase(fase)

  // Transición suave de presión entre régimen normal (~185 kPa) y fuga (~145 kPa)
  const presionObjetivo = fuga ? 145 : 185
  presion += (presionObjetivo - presion) * 0.35 + azar(0, 1.8)
  presion = Math.min(250, Math.max(110, presion))

  const sinPresion = bandera('sin-sensor-presion')
  const presionKpa = bandera('presion-baja') ? azar(70, 3) : presion
  enviar(acq, 'hydrosense/acq01/proceso', {
    ts,
    presion_kpa: sinPresion ? null : redondear(presionKpa),
    temp_c: bandera('sin-sensor-temp') ? -127 : redondear(azar(25, 0.3)),
    q_presion: sinPresion ? 'sin_senal' : 'ok',
    q_temp: 'ok',
  })

  const dominante = pinzaDominante()
  const posLectura =
    fuga && posicionObjetivo !== null ? Math.max(0, Math.min(4, redondearPos(azar(posicionObjetivo, 0.03)))) : null

  for (const pinza of ['A', 'B']) {
    const b1 = fuga ? azar(8, 1.2) : azar(4, 0.6)
    const b2 = azar(intensidadPinza(pinza, fuga), fuga ? 2.5 : 0.7)
    const b3 = fuga ? azar(12, 1.5) : azar(3, 0.5)
    enviar(acq, 'hydrosense/acq01/vibracion', {
      ts,
      pinza,
      rms: redondear(Math.hypot(b1, b2, b3)),
      b1: redondear(b1),
      b2: redondear(b2),
      b3: redondear(b3),
      n: 4000,
      q: 'ok',
    })

    if (!bandera('sin-coral')) {
      const esFuga = fuga && pinza === dominante
      const payload = {
        ts,
        pinza,
        clase: esFuga ? 'fuga' : 'normal',
        confianza: redondear(esFuga ? azar(0.955, 0.015) : azar(0.92, 0.04)),
        version_modelo: 'v0.1-demo',
      }
      if (esFuga && posLectura !== null) {
        payload.posicion_estimada_m = posLectura
      }
      enviar(acq, 'hydrosense/pi/deteccion', payload)
    }
  }

  if (segundos !== null && transcurrido >= segundos) terminar()
}

function terminar() {
  clearInterval(temporizador)
  acq.publish('hydrosense/acq01/estado', 'offline', { retain: true, qos: 1 }, () => acq.end())
  act.publish('hydrosense/act01/estado', 'offline', { retain: true, qos: 1 }, () => act.end())
}

const temporizador = setInterval(publicarTodo, 1000)
process.on('SIGINT', terminar)
const resumen = modoDemo
  ? `modo DEMO (normal ${fugaTras}s -> fuga ${duracionFuga}s en ${posicionObjetivo === null ? 'sin pos' : `${posicionObjetivo}m`} -> normal${modoCiclo ? ', cíclico' : ''})`
  : argumentos.join(' ') || 'modo normal'
console.log(`Simulador HydroSense iniciado [${resumen}]. Ctrl+C para terminar.`)
