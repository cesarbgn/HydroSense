import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { crearApp } from '../app.js'
import { consultar, pool } from '../db/pool.js'
import { publicar } from '../mqtt/cliente.js'
import { estado } from '../services/estado.js'
import { contar, enviar, esperarHasta, PASS_GERENCIA, reiniciarBd, TOPICO } from './ayudas.js'

vi.mock('../mqtt/cliente.js', () => ({ publicar: vi.fn(async () => undefined) }))

const app = crearApp()

beforeEach(async () => {
  vi.mocked(publicar).mockClear()
  estado.mqttConectado = true
  await reiniciarBd()
})

afterAll(async () => {
  await pool.end()
})

describe('panel oculto /api/control (sin login)', () => {
  it('responde /api/control/estado sin token de autenticación', async () => {
    const { body } = await request(app).get('/api/control/estado').expect(200)
    expect(body.escenario).toBe('normal')
    expect(body.simular_presion).toBe(true)
    expect(body.alertas_activas).toBe(0)
    expect(body.tuberia.longitud_m).toBe(4)
  })

  it('activa fuga_critica: baja la presión, crea alerta alta y ordena torreta roja + sirena', async () => {
    const { body } = await request(app)
      .post('/api/control/escenario')
      .send({ escenario: 'fuga_critica', delay_sec: 0, posicion_m: 1.25 })
      .expect(200)

    expect(body.escenario).toBe('fuga_critica')
    expect(body.posicion_m).toBe(1.25)
    expect(body.presion_objetivo_kpa).toBeLessThan(205)
    expect(body.presion_kpa).toBeLessThan(229)
    expect(body.alertas_activas).toBe(1)

    const [alerta] = await consultar<{ tipo: string; severidad: string; estado: string; posicion_estimada_m: number }>(
      'SELECT tipo, severidad, estado, posicion_estimada_m FROM alerta',
    )
    expect(alerta).toMatchObject({ tipo: 'fuga', severidad: 'alta', estado: 'activa' })
    expect(Math.abs(alerta!.posicion_estimada_m - 1.25)).toBeLessThanOrEqual(0.05)

    expect(await contar('lectura', "tipo = 'presion' AND calidad = 'ok'")).toBeGreaterThanOrEqual(1)
    expect(await contar('lectura_vibracion', "calidad = 'ok'")).toBe(2)

    await esperarHasta(async () => (await contar('accion_actuador', "origen = 'automatico'")) >= 2)
    const comandos = vi.mocked(publicar).mock.calls.map(([topico, carga]) => [
      topico,
      (carga as { actuador: string; comando: string }).actuador,
      (carga as { comando: string }).comando,
    ])
    expect(comandos).toEqual(
      expect.arrayContaining([
        ['hydrosense/act01/cmd', 'torreta', 'rojo'],
        ['hydrosense/act01/cmd', 'sirena', 'encender'],
      ]),
    )
  })

  it('activa fuga_preventiva con torreta amarilla y sirena apagada, incluso cambiando desde fuga_critica', async () => {
    await request(app).post('/api/control/escenario').send({ escenario: 'fuga_critica', posicion_m: 1.85 }).expect(200)
    await esperarHasta(async () => (await contar('accion_actuador')) >= 2)
    vi.mocked(publicar).mockClear()

    const { body } = await request(app)
      .post('/api/control/escenario')
      .send({ escenario: 'fuga_preventiva', posicion_m: 2.6 })
      .expect(200)

    expect(body.escenario).toBe('fuga_preventiva')
    expect(body.alertas_activas).toBe(1)
    expect(body.presion_objetivo_kpa).toBeGreaterThanOrEqual(205)
    expect(body.presion_objetivo_kpa).toBeLessThan(222)

    const [abierta] = await consultar<{ severidad: string; posicion_estimada_m: number }>(
      "SELECT severidad, posicion_estimada_m FROM alerta WHERE estado = 'activa'",
    )
    expect(abierta?.severidad).toBe('media')
    expect(Math.abs(abierta!.posicion_estimada_m - 2.6)).toBeLessThanOrEqual(0.05)

    await esperarHasta(async () => vi.mocked(publicar).mock.calls.length >= 2)
    const comandos = vi.mocked(publicar).mock.calls.map(([, carga]) => [
      (carga as { actuador: string }).actuador,
      (carga as { comando: string }).comando,
    ])
    expect(comandos).toEqual(
      expect.arrayContaining([
        ['torreta', 'amarillo'],
        ['sirena', 'apagar'],
      ]),
    )
  })

  it('silencia la sirena sin cerrar la alerta activa y luego normal restablece todo', async () => {
    await request(app).post('/api/control/escenario').send({ escenario: 'fuga_critica', posicion_m: 1.5 }).expect(200)
    await esperarHasta(async () => (await contar('accion_actuador')) >= 2)
    vi.mocked(publicar).mockClear()

    const sil = await request(app).post('/api/control/silenciar-sirena').expect(200)
    expect(sil.body.sirena_silenciada).toBe(true)
    expect(sil.body.alertas_activas).toBe(1)
    expect(
      vi.mocked(publicar).mock.calls.some(([, c]) => (c as { actuador: string; comando: string }).actuador === 'sirena' && (c as { comando: string }).comando === 'apagar'),
    ).toBe(true)

    vi.mocked(publicar).mockClear()
    const norm = await request(app).post('/api/control/escenario').send({ escenario: 'normal' }).expect(200)
    expect(norm.body.escenario).toBe('normal')
    expect(norm.body.alertas_activas).toBe(0)
    expect(norm.body.presion_objetivo_kpa).toBeGreaterThanOrEqual(225)
    expect(await contar('alerta', "estado = 'resuelta'")).toBe(1)

    await esperarHasta(async () => vi.mocked(publicar).mock.calls.length >= 2)
    const comandosReset = vi.mocked(publicar).mock.calls.map(([, carga]) => [
      (carga as { actuador: string }).actuador,
      (carga as { comando: string }).comando,
    ])
    expect(comandosReset).toEqual(
      expect.arrayContaining([
        ['torreta', 'verde'],
        ['sirena', 'apagar'],
      ]),
    )
  })

  it('ruido_externo genera vibración de impacto sin crear alerta ni tumbar presión', async () => {
    const { body } = await request(app).post('/api/control/escenario').send({ escenario: 'ruido_externo' }).expect(200)
    expect(body.escenario).toBe('ruido_externo')
    expect(body.alertas_activas).toBe(0)
    expect(body.presion_objetivo_kpa).toBeGreaterThanOrEqual(225)
    expect(await contar('alerta')).toBe(0)
    expect(await contar('deteccion_ia', "clase = 'ruido_externo'")).toBe(1)
  })

  it('programa un temporizador en servidor y permite cancelarlo antes de dispararse', async () => {
    const armado = await request(app)
      .post('/api/control/escenario')
      .send({ escenario: 'fuga_critica', delay_sec: 10, posicion_m: 2.1 })
      .expect(200)
    expect(armado.body.escenario).toBe('normal')
    expect(armado.body.programado).toMatchObject({ escenario: 'fuga_critica', posicion_m: 2.1, total_seg: 10 })
    expect(await contar('alerta')).toBe(0)

    const cancelado = await request(app).post('/api/control/cancelar-timer').expect(200)
    expect(cancelado.body.programado).toBeNull()
    expect(await contar('alerta')).toBe(0)
  })

  it('suprime sin_senal real de acq01 cuando la presión simulada de fondo está activa', async () => {
    await request(app).post('/api/control/config').send({ simular_presion: true }).expect(200)
    const antes = await contar('lectura', "tipo = 'presion' AND calidad = 'sin_senal'")
    await enviar(TOPICO.proceso, { ts: Date.now(), presion_kpa: null, temp_c: null, q_presion: 'sin_senal', q_temp: 'sin_senal' })
    const despues = await contar('lectura', "tipo = 'presion' AND calidad = 'sin_senal'")
    expect(antes).toBe(0)
    expect(despues).toBe(0)
  })

  it('al resolver la alerta desde el dashboard principal, el panel /control vuelve a normal y recupera la presión', async () => {
    await request(app).post('/api/control/escenario').send({ escenario: 'fuga_critica', posicion_m: 1.5 }).expect(200)
    const [abierta] = await consultar<{ id_alerta: number }>("SELECT id_alerta FROM alerta WHERE estado = 'activa'")
    expect(abierta).toBeDefined()

    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ correo: 'g@test.local', password: PASS_GERENCIA })
      .expect(200)

    await request(app)
      .patch(`/api/alertas/${abierta!.id_alerta}`)
      .set({ Authorization: `Bearer ${loginRes.body.token}` })
      .send({ estado: 'resuelta', comentario: 'Atendida desde dashboard' })
      .expect(200)

    const { body } = await request(app).get('/api/control/estado').expect(200)
    expect(body.escenario).toBe('normal')
    expect(body.alertas_activas).toBe(0)
    expect(body.presion_objetivo_kpa).toBeGreaterThanOrEqual(225)
  })
})
