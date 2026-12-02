import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { procesoEsquema, vibracionEsquema } from '../mqtt/esquemas.js'
import { severidadPorConfianza, severidadPorPresion } from '../services/alertas.js'
import { detectarCoralUsb, formatearUptime } from '../services/infraestructura.js'
import { normalizarMedicion, normalizarTemperatura } from '../services/ingesta.js'
import { CID_LOGO_CORREO, construirCorreoAlerta, construirCorreoCierre } from '../services/plantillaCorreo.js'
import { RespaldoRms, type Bandas } from '../services/respaldoRms.js'
import { Sostenido } from '../services/sostenido.js'
import { datetimeAIso, isoADatetime, msADatetime } from '../tiempo.js'

describe('conversión de fechas', () => {
  it('cruza la medianoche local correctamente', () => {
    expect(msADatetime(Date.UTC(2026, 10, 3, 5, 59, 59, 999))).toBe('2026-11-02 23:59:59.999')
    expect(msADatetime(Date.UTC(2026, 10, 3, 6, 0, 0, 0))).toBe('2026-11-03 00:00:00.000')
  })

  it('cruza el fin de año', () => {
    expect(msADatetime(Date.UTC(2027, 0, 1, 5, 30, 0, 250))).toBe('2026-12-31 23:30:00.250')
  })

  it('ida y vuelta conserva el instante', () => {
    const ms = Date.UTC(2026, 10, 3, 6, 0, 0, 123)
    expect(Date.parse(datetimeAIso(msADatetime(ms)))).toBe(ms)
    expect(isoADatetime('2026-11-03T06:00:00.123Z')).toBe('2026-11-03 00:00:00.123')
    expect(isoADatetime('no es fecha')).toBeNull()
  })
})

describe('calidad de las mediciones', () => {
  it('q distinto de ok guarda NULL aunque venga un valor', () => {
    expect(normalizarMedicion(150, 'fuera_rango')).toEqual({ valor: null, calidad: 'fuera_rango' })
  })

  it('valor null con q ok se marca sin_senal', () => {
    expect(normalizarMedicion(null, 'ok')).toEqual({ valor: null, calidad: 'sin_senal' })
  })

  it('-127 °C nunca es dato válido, aunque el firmware diga ok', () => {
    expect(normalizarTemperatura(-127, 'ok')).toEqual({ valor: null, calidad: 'sin_senal' })
    expect(normalizarTemperatura(25.5, 'ok')).toEqual({ valor: 25.5, calidad: 'ok' })
  })
})

describe('esquemas MQTT', () => {
  const ts = Date.UTC(2026, 10, 2)

  it('rechaza fechas de un ESP32 sin NTP', () => {
    expect(procesoEsquema.safeParse({ ts: 1000, presion_kpa: 100, temp_c: 25, q_presion: 'ok', q_temp: 'ok' }).success).toBe(false)
  })

  it('acepta null cuando la calidad no es ok', () => {
    expect(procesoEsquema.safeParse({ ts, presion_kpa: null, temp_c: 25, q_presion: 'sin_senal', q_temp: 'ok' }).success).toBe(true)
  })

  it('rechaza una calidad desconocida', () => {
    expect(vibracionEsquema.safeParse({ ts, pinza: 'A', rms: 1, b1: 1, b2: 1, b3: 1, n: 10, q: 'mala' }).success).toBe(false)
  })
})

describe('Sostenido', () => {
  it('se cumple solo al alcanzar la duración', () => {
    const s = new Sostenido(4000, 3000)
    expect([0, 1000, 2000, 3000].map((t) => s.observar(true, t))).toEqual([false, false, false, false])
    expect(s.observar(true, 4000)).toBe(true)
  })

  it('un valor que no cumple reinicia la cuenta', () => {
    const s = new Sostenido(2000, 3000)
    s.observar(true, 0)
    s.observar(false, 1000)
    expect(s.observar(true, 2000)).toBe(false)
  })

  it('un hueco largo reinicia la cuenta', () => {
    const s = new Sostenido(4000, 3000)
    s.observar(true, 0)
    expect(s.observar(true, 10_000)).toBe(false)
  })
})

describe('severidad', () => {
  it('por confianza', () => {
    expect([0.99, 0.9, 0.8].map(severidadPorConfianza)).toEqual(['alta', 'media', 'baja'])
  })
  it('por presión', () => {
    expect([40, 70, 95].map((v) => severidadPorPresion(v, 100))).toEqual(['alta', 'media', 'baja'])
  })
})

describe('respaldo RMS', () => {
  const base: Bandas = [4, 5, 3]
  const alto: Bandas = [4, 40, 3]

  function conBase(r: RespaldoRms) {
    let ts = 0
    for (; ts < 60_000; ts += 1000) expect(r.observar('B', ts, base)).toBeNull()
    return ts
  }

  it('avisa una sola vez por episodio cuando el Coral está callado', () => {
    const r = new RespaldoRms()
    let ts = conBase(r)
    const eventos = []
    for (let i = 0; i < 30; i++, ts += 1000) {
      const evento = r.observar('B', ts, alto)
      if (evento) eventos.push(evento)
    }
    expect(eventos).toHaveLength(1)
    expect(eventos[0]!.lineaBase).toEqual(base)
  })

  it('no avisa si el Coral sigue publicando', () => {
    const r = new RespaldoRms()
    let ts = conBase(r)
    for (let i = 0; i < 30; i++, ts += 1000) {
      r.registrarDeteccion(ts)
      expect(r.observar('B', ts, alto)).toBeNull()
    }
  })

  it('no avisa con un pico corto', () => {
    const r = new RespaldoRms()
    let ts = conBase(r)
    for (let i = 0; i < 5; i++, ts += 1000) expect(r.observar('B', ts, alto)).toBeNull()
    expect(r.observar('B', ts, base)).toBeNull()
  })
})

describe('plantilla de correo de alerta', () => {
  it('incluye logo CID, ubicación, severidad y escapa HTML peligroso', () => {
    const correo = construirCorreoAlerta({
      codigo: 'ALT-07',
      tipo: 'fuga',
      severidad: 'alta',
      detalle: 'Posible fuga en <script>alert(1)</script> pinza A (~1.85 m).',
      tuberia: 'Lazo de 4 m',
      materialTuberia: 'pvc',
      diametroMm: 25.4,
      longitudM: 4,
      pinza: 'A',
      posicionEstimadaM: 1.85,
      confianza: 0.96,
      detectadaEn: '2026-11-29T18:30:00.000Z',
      actuadoresAuto: true,
      destinatarioNombre: 'Carla <Admin>',
      destinatarioCorreo: 'gerencia@hydrosense.local',
      destinatarioRol: 'gerencia',
      dashboardUrl: 'http://localhost:8443/dashboard',
    })
    expect(correo.subject).toContain('ALT-07')
    expect(correo.html).toContain('Severidad alta')
    expect(correo.html).toContain(`cid:${CID_LOGO_CORREO}`)
    expect(correo.html).toContain('1.85 m')
    expect(correo.html).toContain('96%')
    expect(correo.html).not.toContain('<script>')
    expect(correo.html).toContain('&lt;script&gt;')
    expect(correo.text).toContain('ALT-07')
  })

  it('genera correo de prueba limpio sin sección de fuga', () => {
    const correo = construirCorreoAlerta({
      esPrueba: true,
      codigo: 'TEST-MAIL',
      tipo: 'prueba',
      severidad: 'info',
      detalle: 'Prueba manual desde Actuadores.',
      tuberia: 'Lazo de 4 m',
      longitudM: 4,
      detectadaEn: '2026-11-29T18:30:00.000Z',
      actuadoresAuto: true,
      destinatarioNombre: 'José Ramírez',
      destinatarioCorreo: 'mantenimiento@hydrosense.local',
      destinatarioRol: 'mantenimiento',
      dashboardUrl: 'http://localhost:8443/dashboard',
    })
    expect(correo.subject).toContain('TEST-MAIL')
    expect(correo.html).toContain('Verificación de canal')
    expect(correo.html).not.toContain('Ubicación')
  })

  it('genera correo de resolución con comentario escapado, duración y estado de actuadores', () => {
    const correo = construirCorreoCierre({
      codigo: 'ALT-01',
      tipo: 'fuga',
      estadoFinal: 'resuelta',
      cerradaPor: 'José Ramírez',
      rolCierre: 'mantenimiento',
      comentario: 'Se reparó la unión <T>',
      tuberia: 'Lazo de 4 m',
      materialTuberia: 'pvc',
      diametroMm: 25.4,
      longitudM: 4,
      pinza: 'B',
      posicionEstimadaM: 1.85,
      detectadaEn: '2026-11-29T18:30:00.000Z',
      cerradaEn: '2026-11-29T18:32:15.000Z',
      actuadoresRestablecidos: true,
      alertasAbiertas: 0,
      destinatarioNombre: 'Carla Mendoza',
      destinatarioCorreo: 'gerencia@hydrosense.local',
      destinatarioRol: 'gerencia',
      dashboardUrl: 'http://localhost:8443/dashboard',
    })
    expect(correo.subject).toContain('ALT-01')
    expect(correo.subject).toContain('José Ramírez')
    expect(correo.html).toContain(`cid:${CID_LOGO_CORREO}`)
    expect(correo.html).toContain('Alerta resuelta')
    expect(correo.html).toContain('2 min 15 s')
    expect(correo.html).toContain('Torreta verde y sirena apagada')
    expect(correo.html).toContain('&lt;T&gt;')
    expect(correo.text).toContain('Se reparó la unión <T>')
  })
})

describe('infraestructura Edge (Raspberry Pi y Coral USB)', () => {
  it('detecta Coral USB en modo inicial (1a6e:089a) e inicializado (18d1:9302)', () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'hs-usb-'))
    try {
      expect(detectarCoralUsb(tmp)).toEqual({ conectado: false, busUsb: null, modelo: null })

      const d1 = path.join(tmp, '2-1')
      mkdirSync(d1)
      writeFileSync(path.join(d1, 'idVendor'), '1a6e\n')
      writeFileSync(path.join(d1, 'idProduct'), '089a\n')
      writeFileSync(path.join(d1, 'speed'), '5000\n')
      expect(detectarCoralUsb(tmp)).toEqual({ conectado: true, busUsb: 'USB 3.0', modelo: 'Google Edge TPU' })

      writeFileSync(path.join(d1, 'idVendor'), '18d1\n')
      writeFileSync(path.join(d1, 'idProduct'), '9302\n')
      writeFileSync(path.join(d1, 'speed'), '480\n')
      expect(detectarCoralUsb(tmp)).toEqual({ conectado: true, busUsb: 'USB 2.0', modelo: 'Google Edge TPU' })
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('formatea uptime de forma legible', () => {
    expect(formatearUptime(45)).toBe('45 s')
    expect(formatearUptime(600)).toBe('10 min')
    expect(formatearUptime(3900)).toBe('1 h 5 min')
    expect(formatearUptime(90000)).toBe('1 d 1 h')
  })
})
