import { Router } from 'express'
import { z } from 'zod'
import {
  actualizarConfigControl,
  cancelarTemporizadorControl,
  obtenerEstadoControl,
  silenciarSirenaControl,
  solicitarEscenario,
} from '../services/controlSim.js'

export const control = Router()

const escenarioEsquema = z.enum(['normal', 'fuga_critica', 'fuga_preventiva', 'ruido_externo'])

control.get('/estado', async (_req, res) => {
  res.json(await obtenerEstadoControl())
})

control.post('/escenario', async (req, res) => {
  const datos = z
    .object({
      escenario: escenarioEsquema,
      delay_sec: z.coerce.number().int().min(0).max(60).optional(),
      posicion_m: z.coerce.number().finite().min(0).max(500).optional(),
    })
    .parse(req.body)

  const estado = await solicitarEscenario({
    escenario: datos.escenario,
    delaySec: datos.delay_sec,
    posicionM: datos.posicion_m,
  })
  res.json(estado)
})

control.post('/cancelar-timer', async (_req, res) => {
  res.json(await cancelarTemporizadorControl())
})

control.post('/silenciar-sirena', async (_req, res) => {
  res.json(await silenciarSirenaControl())
})

control.post('/config', async (req, res) => {
  const datos = z
    .object({
      simular_presion: z.boolean().optional(),
      solo_alertas_control: z.boolean().optional(),
      posicion_m: z.coerce.number().finite().min(0).max(500).optional(),
    })
    .parse(req.body)

  const estado = await actualizarConfigControl({
    simularPresion: datos.simular_presion,
    soloAlertasControl: datos.solo_alertas_control,
    posicionM: datos.posicion_m,
  })
  res.json(estado)
})
