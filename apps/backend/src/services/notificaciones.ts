import { existsSync } from 'node:fs'
import nodemailer from 'nodemailer'
import { config } from '../config.js'
import { consultar, ejecutar } from '../db/pool.js'
import { log } from '../log.js'
import { emitir } from '../realtime.js'
import { datetimeAIso, msADatetime } from '../tiempo.js'
import { CID_LOGO_CORREO, construirCorreoAlerta, construirCorreoCierre, RUTA_LOGO_CORREO } from './plantillaCorreo.js'

const crearTransporte = () =>
  nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_PORT === 465,
    connectionTimeout: 6_000,
    greetingTimeout: 6_000,
    socketTimeout: 8_000,
    auth: config.SMTP_USER ? { user: config.SMTP_USER, pass: config.SMTP_PASS } : undefined,
  })

const urlDashboard = () => {
  if (config.DASHBOARD_URL) return config.DASHBOARD_URL
  const origen = config.CORS_ORIGIN.split(',')[0]?.trim().replace(/\/+$/, '') || 'http://localhost:8443'
  return `${origen}/dashboard`
}

const adjuntosLogo = () =>
  existsSync(RUTA_LOGO_CORREO)
    ? [
        {
          filename: 'hydrosense-logo.png',
          path: RUTA_LOGO_CORREO,
          cid: CID_LOGO_CORREO,
          contentDisposition: 'inline' as const,
        },
      ]
    : []

interface Destinatario {
  id_usuario: number
  nombre: string
  correo: string
  rol: string
}

interface DatosTuberia {
  nombre: string
  material: string
  diametro_mm: number
  longitud_m: number
}

export interface AvisoAlerta {
  id_alerta: number
  id_tuberia?: number
  tipo: string
  severidad: 'baja' | 'media' | 'alta'
  detalle: string
  pinza?: string | null
  posicion_estimada_m?: number | null
  confianza?: number | null
  presion_kpa?: number | null
  umbral_presion_kpa?: number | null
  detectada_en?: string
}

async function destinatariosActivos(): Promise<Destinatario[]> {
  return consultar<Destinatario>(
    `SELECT u.id_usuario, u.nombre, u.correo, r.nombre AS rol
       FROM usuario u
       JOIN rol r ON r.id_rol = u.id_rol
      WHERE u.activo = TRUE
      ORDER BY u.id_usuario`,
  )
}

async function obtenerTuberia(idTuberia?: number): Promise<DatosTuberia | null> {
  const filas = idTuberia
    ? await consultar<DatosTuberia>('SELECT nombre, material, diametro_mm, longitud_m FROM tuberia WHERE id_tuberia = ? LIMIT 1', [idTuberia])
    : await consultar<DatosTuberia>('SELECT nombre, material, diametro_mm, longitud_m FROM tuberia ORDER BY id_tuberia LIMIT 1')
  return filas[0] ?? null
}

/** Avisa a todos los usuarios activos y deja un registro por envío en `notificacion`. */
export async function notificarAlerta(aviso: AvisoAlerta) {
  const [actuadorCorreo] = await consultar<{ id_actuador: number; activo: number; estado_interruptor: string | null }>(
    `SELECT a.id_actuador, a.activo,
            (SELECT x.comando FROM accion_actuador x
              WHERE x.id_actuador = a.id_actuador AND x.comando IN ('encender', 'apagar')
              ORDER BY x.id_accion DESC LIMIT 1) AS estado_interruptor
       FROM actuador a
      WHERE a.tipo = 'correo'
      ORDER BY a.id_actuador LIMIT 1`,
  )

  if (actuadorCorreo && (!actuadorCorreo.activo || actuadorCorreo.estado_interruptor === 'apagar')) {
    log.info(`Actuador de correo desactivado; se omitió el envío de la alerta ${aviso.id_alerta}`)
    emitir('alerta', { id_alerta: aviso.id_alerta })
    return
  }

  const destinatarios = await destinatariosActivos()
  const tuberia = await obtenerTuberia(aviso.id_tuberia)
  const envio = config.SMTP_HOST ? crearTransporte() : null
  const codigo = `ALT-${String(aviso.id_alerta).padStart(2, '0')}`
  const detectadaEn = aviso.detectada_en ?? new Date().toISOString()
  const dashboardUrl = urlDashboard()
  const attachments = adjuntosLogo()
  let enviados = 0

  for (const destinatario of destinatarios) {
    let error: string | null = envio ? null : 'SMTP no configurado'
    if (envio) {
      const correo = construirCorreoAlerta({
        codigo,
        tipo: aviso.tipo,
        severidad: aviso.severidad,
        detalle: aviso.detalle,
        tuberia: tuberia?.nombre ?? null,
        materialTuberia: tuberia?.material ?? null,
        diametroMm: tuberia ? Number(tuberia.diametro_mm) : null,
        longitudM: tuberia ? Number(tuberia.longitud_m) : null,
        pinza: aviso.pinza ?? null,
        posicionEstimadaM: aviso.posicion_estimada_m ?? null,
        confianza: aviso.confianza ?? null,
        presionKpa: aviso.presion_kpa ?? null,
        umbralPresionKpa: aviso.umbral_presion_kpa ?? null,
        detectadaEn,
        actuadoresAuto: config.ACTUADORES_AUTO,
        destinatarioNombre: destinatario.nombre,
        destinatarioCorreo: destinatario.correo,
        destinatarioRol: destinatario.rol,
        dashboardUrl,
      })
      try {
        await envio.sendMail({
          from: `HydroSense Alertas <${config.ALERT_EMAIL_FROM}>`,
          to: destinatario.correo,
          subject: correo.subject,
          text: correo.text,
          html: correo.html,
          attachments,
        })
        enviados++
      } catch (causa) {
        error = (causa as Error).message.slice(0, 255)
        log.error(`No se pudo enviar el correo de ${codigo}`, causa)
      }
    }
    await ejecutar('INSERT INTO notificacion (id_alerta, id_usuario, estado, detalle_error) VALUES (?, ?, ?, ?)', [
      aviso.id_alerta,
      destinatario.id_usuario,
      error ? 'fallida' : 'enviada',
      error,
    ])
  }

  if (actuadorCorreo) {
    const confirmada = enviados > 0 ? msADatetime(Date.now()) : null
    const { insertId: idAccion } = await ejecutar(
      "INSERT INTO accion_actuador (id_actuador, id_alerta, origen, comando, confirmada_en) VALUES (?, ?, 'automatico', 'enviar', ?)",
      [actuadorCorreo.id_actuador, aviso.id_alerta, confirmada],
    )
    emitir('actuador', {
      id_accion: idAccion,
      id_actuador: actuadorCorreo.id_actuador,
      tipo: 'correo',
      comando: 'enviar',
      origen: 'automatico',
      ok: enviados > 0,
      confirmada_en: datetimeAIso(confirmada),
    })
  }

  emitir('alerta', { id_alerta: aviso.id_alerta })
}

/** Envía un correo de prueba con el diseño completo de HydroSense a todos los usuarios activos. */
export async function enviarCorreoPrueba(solicitadoPor?: string): Promise<{ enviados: number; total: number; error: string | null }> {
  if (!config.SMTP_HOST) {
    return { enviados: 0, total: 0, error: 'SMTP no configurado (activa Mailpit o configura SMTP_HOST en .env)' }
  }
  const destinatarios = await destinatariosActivos()
  if (destinatarios.length === 0) {
    return { enviados: 0, total: 0, error: 'No hay usuarios activos para recibir el correo de prueba' }
  }

  const tuberia = await obtenerTuberia()
  const envio = crearTransporte()
  const ahoraIso = new Date().toISOString()
  const dashboardUrl = urlDashboard()
  const attachments = adjuntosLogo()
  const detalle = solicitadoPor
    ? `Prueba disparada manualmente por ${solicitadoPor} desde el panel de Actuadores para confirmar el envío de alertas.`
    : 'Prueba disparada manualmente desde el panel de Actuadores para confirmar el envío de alertas.'

  let enviados = 0
  let ultimoError: string | null = null

  for (const destinatario of destinatarios) {
    const correo = construirCorreoAlerta({
      esPrueba: true,
      codigo: 'TEST-MAIL',
      tipo: 'prueba',
      severidad: 'info',
      detalle,
      tuberia: tuberia?.nombre ?? null,
      materialTuberia: tuberia?.material ?? null,
      diametroMm: tuberia ? Number(tuberia.diametro_mm) : null,
      longitudM: tuberia ? Number(tuberia.longitud_m) : null,
      detectadaEn: ahoraIso,
      actuadoresAuto: config.ACTUADORES_AUTO,
      destinatarioNombre: destinatario.nombre,
      destinatarioCorreo: destinatario.correo,
      destinatarioRol: destinatario.rol,
      dashboardUrl,
    })
    try {
      await envio.sendMail({
        from: `HydroSense Alertas <${config.ALERT_EMAIL_FROM}>`,
        to: destinatario.correo,
        subject: correo.subject,
        text: correo.text,
        html: correo.html,
        attachments,
      })
      enviados++
    } catch (causa) {
      ultimoError = (causa as Error).message.slice(0, 255)
      log.error('No se pudo enviar el correo de prueba', causa)
    }
  }

  return {
    enviados,
    total: destinatarios.length,
    error: enviados === 0 ? `No se pudo entregar el correo (${ultimoError ?? 'error SMTP'})` : null,
  }
}

export interface AvisoCierreAlerta {
  id_alerta: number
  id_tuberia: number
  tipo: string
  estado_final: 'resuelta' | 'falsa_alarma'
  cerrada_por: string
  rol_cierre: string
  comentario?: string | null
  pinza?: string | null
  posicion_estimada_m?: number | null
  detectada_en: string
  cerrada_en: string
  actuadores_restablecidos: boolean
  alertas_abiertas: number
}

/** Envía un correo verde de confirmación cuando una alerta se marca como resuelta o falsa alarma. */
export async function notificarCierreAlerta(cierre: AvisoCierreAlerta) {
  const [actuadorCorreo] = await consultar<{ id_actuador: number; activo: number; estado_interruptor: string | null }>(
    `SELECT a.id_actuador, a.activo,
            (SELECT x.comando FROM accion_actuador x
              WHERE x.id_actuador = a.id_actuador AND x.comando IN ('encender', 'apagar')
              ORDER BY x.id_accion DESC LIMIT 1) AS estado_interruptor
       FROM actuador a
      WHERE a.tipo = 'correo'
      ORDER BY a.id_actuador LIMIT 1`,
  )

  if (actuadorCorreo && (!actuadorCorreo.activo || actuadorCorreo.estado_interruptor === 'apagar')) {
    log.info(`Actuador de correo desactivado; se omitió el correo de cierre para la alerta ${cierre.id_alerta}`)
    return
  }

  const destinatarios = await destinatariosActivos()
  const tuberia = await obtenerTuberia(cierre.id_tuberia)
  const envio = config.SMTP_HOST ? crearTransporte() : null
  const codigo = `ALT-${String(cierre.id_alerta).padStart(2, '0')}`
  const dashboardUrl = urlDashboard()
  const attachments = adjuntosLogo()
  let enviados = 0

  for (const destinatario of destinatarios) {
    let error: string | null = envio ? null : 'SMTP no configurado'
    if (envio) {
      const correo = construirCorreoCierre({
        codigo,
        tipo: cierre.tipo,
        estadoFinal: cierre.estado_final,
        cerradaPor: cierre.cerrada_por,
        rolCierre: cierre.rol_cierre,
        comentario: cierre.comentario ?? null,
        tuberia: tuberia?.nombre ?? null,
        materialTuberia: tuberia?.material ?? null,
        diametroMm: tuberia ? Number(tuberia.diametro_mm) : null,
        longitudM: tuberia ? Number(tuberia.longitud_m) : null,
        pinza: cierre.pinza ?? null,
        posicionEstimadaM: cierre.posicion_estimada_m ?? null,
        detectadaEn: cierre.detectada_en,
        cerradaEn: cierre.cerrada_en,
        actuadoresRestablecidos: cierre.actuadores_restablecidos,
        alertasAbiertas: cierre.alertas_abiertas,
        destinatarioNombre: destinatario.nombre,
        destinatarioCorreo: destinatario.correo,
        destinatarioRol: destinatario.rol,
        dashboardUrl,
      })
      try {
        await envio.sendMail({
          from: `HydroSense Alertas <${config.ALERT_EMAIL_FROM}>`,
          to: destinatario.correo,
          subject: correo.subject,
          text: correo.text,
          html: correo.html,
          attachments,
        })
        enviados++
      } catch (causa) {
        error = (causa as Error).message.slice(0, 255)
        log.error(`No se pudo enviar el correo de cierre de ${codigo}`, causa)
      }
    }
    await ejecutar('INSERT INTO notificacion (id_alerta, id_usuario, estado, detalle_error) VALUES (?, ?, ?, ?)', [
      cierre.id_alerta,
      destinatario.id_usuario,
      error ? 'fallida' : 'enviada',
      error,
    ])
  }

  if (actuadorCorreo) {
    const confirmada = enviados > 0 ? msADatetime(Date.now()) : null
    const { insertId: idAccion } = await ejecutar(
      "INSERT INTO accion_actuador (id_actuador, id_alerta, origen, comando, confirmada_en) VALUES (?, ?, 'automatico', 'enviar', ?)",
      [actuadorCorreo.id_actuador, cierre.id_alerta, confirmada],
    )
    emitir('actuador', {
      id_accion: idAccion,
      id_actuador: actuadorCorreo.id_actuador,
      tipo: 'correo',
      comando: 'enviar',
      origen: 'automatico',
      ok: enviados > 0,
      confirmada_en: datetimeAIso(confirmada),
    })
  }

  emitir('alerta', { id_alerta: cierre.id_alerta })
}
