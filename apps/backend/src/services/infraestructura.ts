import { existsSync, readdirSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface NodoInfraestructura {
  id: string
  clave: 'rpi4' | 'coral01'
  tipo: 'servidor' | 'acelerador_ia'
  nombre: string
  estado: 'online' | 'offline'
  detalle: string
  ultima_conexion: string | null
  activo: number
  meta?: {
    ip?: string | null
    temp_c?: number | null
    uptime_seg?: number
    bus_usb?: string | null
    modelo_usb?: string | null
  }
}

const USB_SYS_DIR = '/sys/bus/usb/devices'
const THERMAL_PATH = '/sys/class/thermal/thermal_zone0/temp'
const CORAL_VENDORS = new Set(['1a6e', '18d1'])
const CORAL_PRODUCTS = new Set(['089a', '9302'])

let ultimaConexionCoral: string | null = null

function leerTextoSeguro(ruta: string): string | null {
  try {
    return readFileSync(ruta, 'utf8').trim()
  } catch {
    return null
  }
}

function obtenerIpPrincipal(): string | null {
  const ifaces = os.networkInterfaces()
  const candidatas: Array<{ nombre: string; ip: string; prioridad: number }> = []
  for (const [nombre, lista] of Object.entries(ifaces)) {
    if (!lista) continue
    for (const info of lista) {
      if (info.family !== 'IPv4' || info.internal) continue
      let prioridad = 3
      if (info.address === '192.168.137.1') prioridad = 0
      else if (nombre.startsWith('wlan') || nombre.startsWith('eth')) prioridad = 1
      else if (info.address.startsWith('192.168.')) prioridad = 2
      candidatas.push({ nombre, ip: info.address, prioridad })
    }
  }
  candidatas.sort((a, b) => a.prioridad - b.prioridad)
  return candidatas[0]?.ip ?? null
}

function leerTemperaturaCpu(): number | null {
  const crudo = leerTextoSeguro(THERMAL_PATH)
  if (!crudo) return null
  const val = Number(crudo)
  if (!Number.isFinite(val) || val <= 0) return null
  const grados = val > 1000 ? val / 1000 : val
  return Math.round(grados * 10) / 10
}

export function formatearUptime(segundos: number): string {
  const s = Math.max(0, Math.floor(segundos))
  if (s < 60) return `${s} s`
  const min = Math.floor(s / 60)
  if (min < 60) return `${min} min`
  const horas = Math.floor(min / 60)
  const restMin = min % 60
  if (horas < 24) return restMin > 0 ? `${horas} h ${restMin} min` : `${horas} h`
  const dias = Math.floor(horas / 24)
  const restH = horas % 24
  return restH > 0 ? `${dias} d ${restH} h` : `${dias} d`
}

function describirVelocidadUsb(speedCrudo: string | null): string | null {
  if (!speedCrudo) return null
  const mbps = Number(speedCrudo)
  if (!Number.isFinite(mbps)) return null
  if (mbps >= 5000) return 'USB 3.0'
  if (mbps >= 480) return 'USB 2.0'
  return `USB (${mbps} Mbps)`
}

export function detectarCoralUsb(sysUsbDir = USB_SYS_DIR): {
  conectado: boolean
  busUsb: string | null
  modelo: string | null
} {
  try {
    if (existsSync('/dev/apex_0')) {
      return { conectado: true, busUsb: 'PCIe / M.2', modelo: 'Google Edge TPU' }
    }
    if (!existsSync(sysUsbDir)) {
      return { conectado: false, busUsb: null, modelo: null }
    }
    for (const entrada of readdirSync(sysUsbDir)) {
      const dir = path.join(sysUsbDir, entrada)
      const vendor = leerTextoSeguro(path.join(dir, 'idVendor'))?.toLowerCase()
      if (!vendor || !CORAL_VENDORS.has(vendor)) continue
      const productId = leerTextoSeguro(path.join(dir, 'idProduct'))?.toLowerCase() ?? ''
      const productName = leerTextoSeguro(path.join(dir, 'product')) ?? ''
      const coincideId = CORAL_PRODUCTS.has(productId)
      const coincideNombre = /coral|edge\s*tpu|apex/i.test(productName)
      if (!coincideId && !coincideNombre) continue

      const busUsb = describirVelocidadUsb(leerTextoSeguro(path.join(dir, 'speed'))) ?? 'USB'
      const modelo =
        vendor === '18d1'
          ? 'Google Edge TPU'
          : productName || 'Google Edge TPU'
      return { conectado: true, busUsb, modelo }
    }
  } catch {
    // Entornos sin sysfs (ej. Windows local) devuelven no detectado sin fallar.
  }
  return { conectado: false, busUsb: null, modelo: null }
}

export function obtenerInfraestructura(): NodoInfraestructura[] {
  const ahoraIso = new Date().toISOString()
  const ip = obtenerIpPrincipal()
  const tempC = leerTemperaturaCpu()
  const uptimeSeg = Math.floor(os.uptime())

  const partesPi = [
    ip,
    tempC !== null ? `${tempC.toFixed(0)} °C` : null,
    `Activa ${formatearUptime(uptimeSeg)}`,
  ].filter(Boolean)

  const coral = detectarCoralUsb()
  if (coral.conectado) ultimaConexionCoral = ahoraIso

  const detalleCoral = coral.conectado
    ? [coral.busUsb, coral.modelo ?? 'Google Edge TPU'].filter(Boolean).join(' · ')
    : 'USB · No detectado en el bus'

  return [
    {
      id: 'infra-rpi4',
      clave: 'rpi4',
      tipo: 'servidor',
      nombre: 'Raspberry Pi 4',
      estado: 'online',
      detalle: partesPi.join(' · ') || 'Servidor Edge · MQTT + API + BD',
      ultima_conexion: ahoraIso,
      activo: 1,
      meta: { ip, temp_c: tempC, uptime_seg: uptimeSeg },
    },
    {
      id: 'infra-coral01',
      clave: 'coral01',
      tipo: 'acelerador_ia',
      nombre: 'Google Coral USB',
      estado: coral.conectado ? 'online' : 'offline',
      detalle: detalleCoral,
      ultima_conexion: coral.conectado ? ahoraIso : ultimaConexionCoral,
      activo: 1,
      meta: { bus_usb: coral.busUsb, modelo_usb: coral.modelo },
    },
  ]
}
