export type EstadoConexion = 'online' | 'offline' | 'desconocido'

export interface LineaBaseVib {
  rms: number
  b1: number
  b2: number
  b3: number
  muestras: number
}

/** Estado volátil del sistema. El de los dispositivos se recupera de los mensajes retenidos al reconectar. */
export const estado = {
  mqttConectado: false,
  dispositivos: { acq01: 'desconocido', act01: 'desconocido' } as Record<string, EstadoConexion>,
  ultimoMensaje: {} as Record<string, string>,
  control: {
    suprimirPresion: false,
    suprimirVibracion: false,
    suprimirDeteccion: false,
    ultimaVibRealMs: 0,
    lineaBaseVib: {} as Record<string, LineaBaseVib>,
  },
}
