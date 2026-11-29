import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const RUTA_LOGO_CORREO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../assets/hydrosense-logo-dark.png')
export const CID_LOGO_CORREO = 'hydrosense-logo'

export interface DatosCorreoAlerta {
  esPrueba?: boolean
  codigo: string
  tipo: string
  severidad: 'baja' | 'media' | 'alta' | 'info'
  detalle: string
  tuberia?: string | null
  materialTuberia?: string | null
  diametroMm?: number | null
  longitudM?: number | null
  pinza?: string | null
  posicionEstimadaM?: number | null
  confianza?: number | null
  presionKpa?: number | null
  umbralPresionKpa?: number | null
  detectadaEn: string
  actuadoresAuto: boolean
  destinatarioNombre: string
  destinatarioCorreo: string
  destinatarioRol: string
  dashboardUrl: string
}

interface EstiloSeveridad {
  etiqueta: string
  pillTexto: string
  acento: string
  fondoSuave: string
  bordeSuave: string
  pillFondo: string
  pillBorde: string
  icono: string
}

const ESTILOS: Record<DatosCorreoAlerta['severidad'], EstiloSeveridad> = {
  alta: {
    etiqueta: 'SEVERIDAD ALTA · ACCIÓN INMEDIATA',
    pillTexto: 'ALERTA CRÍTICA',
    acento: '#dc2626',
    fondoSuave: '#fff1f2',
    bordeSuave: '#fecdd3',
    pillFondo: 'rgba(233, 77, 92, 0.20)',
    pillBorde: '#f87171',
    icono: '🚨',
  },
  media: {
    etiqueta: 'SEVERIDAD MEDIA · REVISIÓN PRIORITARIA',
    pillTexto: 'ALERTA ACTIVA',
    acento: '#d97706',
    fondoSuave: '#fffbeb',
    bordeSuave: '#fde68a',
    pillFondo: 'rgba(238, 154, 44, 0.22)',
    pillBorde: '#fbbf24',
    icono: '⚠️',
  },
  baja: {
    etiqueta: 'SEVERIDAD BAJA · SEGUIMIENTO',
    pillTexto: 'AVISO ACTIVO',
    acento: '#0284c7',
    fondoSuave: '#f0f9ff',
    bordeSuave: '#bae6fd',
    pillFondo: 'rgba(17, 226, 235, 0.18)',
    pillBorde: '#38bdf8',
    icono: 'ℹ️',
  },
  info: {
    etiqueta: 'VERIFICACIÓN MANUAL · ACTUADOR DE CORREO',
    pillTexto: 'PRUEBA EXITOSA',
    acento: '#0f9d6e',
    fondoSuave: '#ecfdf5',
    bordeSuave: '#a7f3d0',
    pillFondo: 'rgba(26, 170, 117, 0.22)',
    pillBorde: '#34d399',
    icono: '✅',
  },
}

const TITULOS: Record<string, string> = {
  fuga: 'Posible fuga detectada en la línea',
  presion_baja: 'Presión baja sostenida en la línea',
  consumo_excesivo: 'Consumo excesivo detectado',
  prueba: 'Actuador de alertas por correo operativo',
}

const NOMBRE_TIPO: Record<string, string> = {
  fuga: 'Fuga acústica',
  presion_baja: 'Presión baja',
  consumo_excesivo: 'Consumo excesivo',
  prueba: 'Prueba manual',
}

const NOMBRE_ROL: Record<string, string> = {
  gerencia: 'Gerencia',
  mantenimiento: 'Mantenimiento',
}

function escapar(valor: string): string {
  return valor
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function formatearFecha(iso: string): string {
  const fecha = new Date(iso)
  if (Number.isNaN(fecha.getTime())) return iso
  return new Intl.DateTimeFormat('es-MX', {
    timeZone: 'America/Mexico_City',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(fecha)
}

function bloqueLocalizacion(posicionM: number, longitudM: number, acento: string): string {
  const pct = Math.max(4, Math.min(96, Math.round((posicionM / longitudM) * 100)))
  const restante = 100 - pct
  return `
    <tr>
      <td style="padding: 0 28px 20px 28px;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;">
          <tr>
            <td style="padding:14px 16px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td style="font-size:11px;font-weight:700;letter-spacing:0.6px;color:#475569;text-transform:uppercase;">
                    Localización estimada en el tramo
                  </td>
                  <td align="right" style="font-size:13px;font-weight:700;color:${acento};">
                    ~${posicionM.toFixed(2)} m de ${longitudM.toFixed(1)} m
                  </td>
                </tr>
              </table>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:12px;">
                <tr>
                  <td width="${pct}%" style="height:10px;background:linear-gradient(90deg,#081b3a,#00c8d7);border-radius:99px 0 0 99px;font-size:0;line-height:0;">&nbsp;</td>
                  <td width="16" align="center" style="padding:0;">
                    <div style="width:14px;height:14px;border-radius:50%;background:${acento};border:3px solid #ffffff;box-shadow:0 0 0 2px ${acento};margin:-2px auto;"></div>
                  </td>
                  <td width="${restante}%" style="height:10px;background:#dce4ee;border-radius:0 99px 99px 0;font-size:0;line-height:0;">&nbsp;</td>
                </tr>
              </table>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:6px;">
                <tr>
                  <td style="font-size:11px;color:#64748b;">0.0 m (Entrada)</td>
                  <td align="center" style="font-size:11px;font-weight:600;color:${acento};">Punto estimado (${posicionM.toFixed(2)} m)</td>
                  <td align="right" style="font-size:11px;color:#64748b;">${longitudM.toFixed(1)} m (Salida)</td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </td>
    </tr>`
}

function tarjetaMetrica(etiqueta: string, valor: string, subtexto: string, colorValor = '#0f172a'): string {
  return `
    <td width="50%" valign="top" style="padding:5px;">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f8fafc;border:1px solid #e5eaf0;border-radius:10px;">
        <tr>
          <td style="padding:12px 14px;">
            <div style="font-size:11px;font-weight:600;color:#68768d;text-transform:uppercase;letter-spacing:0.4px;">${escapar(etiqueta)}</div>
            <div style="margin-top:5px;font-size:16px;font-weight:700;color:${colorValor};line-height:1.25;">${escapar(valor)}</div>
            <div style="margin-top:3px;font-size:11px;color:#64748b;">${escapar(subtexto)}</div>
          </td>
        </tr>
      </table>
    </td>`
}

function accionesRecomendadas(tipo: string): string[] {
  if (tipo === 'prueba') {
    return [
      'Confirmar que este correo se visualiza correctamente en Mailpit o en tu cliente de correo.',
      'Mantener el actuador de correo activado en el panel de Actuadores para recibir avisos automáticos.',
      'Verificar en la sección Equipo que todos los responsables tengan su correo actualizado.',
    ]
  }
  if (tipo === 'presion_baja') {
    return [
      'Inspeccionar la presión en el manómetro y verificar el estado de la bomba y las conexiones.',
      'Revisar el tramo monitoreado en busca de pérdida de carga o fuga silenciosa.',
      'Marcar la alerta como "En atención" desde el dashboard de HydroSense al iniciar la revisión.',
    ]
  }
  return [
    'Acudir al punto estimado en la tubería para confirmar visualmente la fuga.',
    'Detener la bomba o cortar el suministro manual para evitar pérdida de agua.',
    'Registrar la atención y el diagnóstico en el dashboard de HydroSense para mantener la bitácora.',
  ]
}

export function construirCorreoAlerta(datos: DatosCorreoAlerta): { subject: string; html: string; text: string } {
  const estilo = ESTILOS[datos.severidad]
  const titulo = TITULOS[datos.tipo] ?? `Alerta de ${datos.tipo}`
  const tipoLegible = NOMBRE_TIPO[datos.tipo] ?? datos.tipo
  const fechaFormateada = formatearFecha(datos.detectadaEn)
  const rolLegible = NOMBRE_ROL[datos.destinatarioRol] ?? datos.destinatarioRol
  const tuberiaTexto = datos.tuberia ?? 'Lazo principal'
  const tuberiaSub = [
    datos.materialTuberia ? datos.materialTuberia.toUpperCase() : null,
    datos.diametroMm ? `${datos.diametroMm} mm` : null,
    datos.longitudM ? `${datos.longitudM} m` : null,
  ]
    .filter(Boolean)
    .join(' · ') || 'Tubería monitoreada'

  const metricaTitulo =
    datos.esPrueba
      ? 'Estado del canal'
      : datos.confianza !== null && datos.confianza !== undefined
        ? 'Confianza IA'
        : datos.presionKpa !== null && datos.presionKpa !== undefined
          ? 'Presión medida'
          : 'Tipo de evento'

  const metricaValor =
    datos.esPrueba
      ? 'En línea (SMTP)'
      : datos.confianza !== null && datos.confianza !== undefined
        ? `${Math.round(datos.confianza * 100)}%`
        : datos.presionKpa !== null && datos.presionKpa !== undefined
          ? `${datos.presionKpa.toFixed(1)} kPa`
          : tipoLegible

  const metricaSub =
    datos.esPrueba
      ? 'Entrega confirmada'
      : datos.confianza !== null && datos.confianza !== undefined
        ? 'Detección acústica sostenida'
        : datos.presionKpa !== null && datos.presionKpa !== undefined
          ? `${(datos.presionKpa / 100).toFixed(2)} bar${datos.umbralPresionKpa ? ` · Umbral ${datos.umbralPresionKpa} kPa` : ''}`
          : `Severidad ${datos.severidad}`

  const puntoValor = datos.pinza ? `Pinza ${datos.pinza}` : datos.esPrueba ? 'Panel de Actuadores' : 'Red de sensores'
  const puntoSub =
    datos.posicionEstimadaM !== null && datos.posicionEstimadaM !== undefined
      ? `Fuga estimada a ~${datos.posicionEstimadaM.toFixed(2)} m`
      : datos.esPrueba
        ? 'Disparo manual verificado'
        : 'Monitoreo continuo 1 Hz'

  const estadoRespuesta = datos.esPrueba
    ? 'Actuador de correo verificado manualmente · Sin activar sirena ni torreta'
    : datos.actuadoresAuto
      ? 'Torreta roja activada · Sirena encendida · Aviso por correo enviado'
      : 'Aviso por correo enviado · Actuadores físicos en modo manual'

  const pasos = accionesRecomendadas(datos.tipo)
  const pasosHtml = pasos
    .map(
      (paso, idx) => `
        <tr>
          <td width="26" valign="top" style="padding:4px 0;">
            <div style="width:20px;height:20px;border-radius:50%;background:#081b3a;color:#11E2EB;font-size:11px;font-weight:700;text-align:center;line-height:20px;">${idx + 1}</div>
          </td>
          <td valign="top" style="padding:4px 0 6px 8px;font-size:13px;line-height:1.45;color:#334155;">
            ${escapar(paso)}
          </td>
        </tr>`,
    )
    .join('')

  const tieneLocalizacion =
    !datos.esPrueba &&
    datos.posicionEstimadaM !== null &&
    datos.posicionEstimadaM !== undefined &&
    datos.longitudM !== null &&
    datos.longitudM !== undefined &&
    datos.longitudM > 0

  const subject = datos.esPrueba
    ? `${estilo.icono} [HydroSense] Prueba de actuador de correo (${datos.codigo})`
    : `${estilo.icono} [HydroSense] ${datos.codigo} · ${tipoLegible} (Severidad ${datos.severidad.toUpperCase()})`

  const html = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapar(subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#eef3f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#17243d;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">
    ${escapar(datos.detalle)}
  </div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#eef3f8;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;width:100%;background-color:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #dbe4ee;box-shadow:0 12px 32px rgba(6,20,46,0.10);">
          <!-- HEADER INSTITUCIONAL -->
          <tr>
            <td style="background:linear-gradient(135deg,#06142e 0%,#0d2a55 100%);padding:22px 28px;border-bottom:3px solid #11E2EB;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td valign="middle">
                    <img src="cid:${CID_LOGO_CORREO}" alt="HydroSense" width="190" height="36" style="display:block;border:0;outline:none;text-decoration:none;height:36px;width:auto;" />
                  </td>
                  <td align="right" valign="middle">
                    <span style="display:inline-block;padding:6px 12px;border-radius:999px;background:${estilo.pillFondo};border:1px solid ${estilo.pillBorde};color:#ffffff;font-size:11px;font-weight:700;letter-spacing:0.6px;">
                      ● ${escapar(estilo.pillTexto)}
                    </span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- BANNER DE ALERTA -->
          <tr>
            <td style="padding:24px 28px 18px 28px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:${estilo.fondoSuave};border:1px solid ${estilo.bordeSuave};border-left:5px solid ${estilo.acento};border-radius:12px;">
                <tr>
                  <td style="padding:18px 20px;">
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                      <tr>
                        <td style="font-size:11px;font-weight:700;letter-spacing:0.7px;color:${estilo.acento};text-transform:uppercase;">
                          ${estilo.icono} ${escapar(estilo.etiqueta)}
                        </td>
                        <td align="right">
                          <span style="display:inline-block;padding:3px 9px;border-radius:6px;background:#ffffff;border:1px solid ${estilo.bordeSuave};font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:12px;font-weight:700;color:#081b3a;">
                            ${escapar(datos.codigo)}
                          </span>
                        </td>
                      </tr>
                    </table>
                    <h1 style="margin:10px 0 6px 0;font-size:22px;line-height:1.25;font-weight:700;color:#081b3a;">
                      ${escapar(titulo)}
                    </h1>
                    <p style="margin:0;font-size:14px;line-height:1.55;color:#334155;">
                      Hola <strong>${escapar(datos.destinatarioNombre)}</strong>: ${escapar(datos.detalle)}
                    </p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          ${tieneLocalizacion ? bloqueLocalizacion(datos.posicionEstimadaM!, datos.longitudM!, estilo.acento) : ''}

          <!-- TARJETAS DE TELEMETRÍA -->
          <tr>
            <td style="padding:0 23px 16px 23px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  ${tarjetaMetrica('Tubería / Tramo', tuberiaTexto, tuberiaSub)}
                  ${tarjetaMetrica('Origen', puntoValor, puntoSub)}
                </tr>
                <tr>
                  ${tarjetaMetrica(metricaTitulo, metricaValor, metricaSub, estilo.acento)}
                  ${tarjetaMetrica('Fecha y hora', fechaFormateada, 'Hora local (México -06:00)')}
                </tr>
              </table>
            </td>
          </tr>

          <!-- RESPUESTA DE ACTUADORES -->
          <tr>
            <td style="padding:0 28px 20px 28px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#06142e;border-radius:10px;">
                <tr>
                  <td style="padding:12px 16px;">
                    <div style="font-size:10px;font-weight:700;letter-spacing:0.8px;color:#11E2EB;text-transform:uppercase;">
                      Respuesta automática del sistema
                    </div>
                    <div style="margin-top:4px;font-size:13px;color:#e2edf8;line-height:1.45;">
                      ${escapar(estadoRespuesta)}
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- ACCIONES RECOMENDADAS -->
          <tr>
            <td style="padding:0 28px 22px 28px;">
              <div style="font-size:12px;font-weight:700;letter-spacing:0.5px;color:#081b3a;text-transform:uppercase;margin-bottom:8px;">
                Acciones recomendadas
              </div>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                ${pasosHtml}
              </table>
            </td>
          </tr>

          <!-- BOTÓN CTA -->
          <tr>
            <td align="center" style="padding:0 28px 28px 28px;">
              <a href="${escapar(datos.dashboardUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:13px 26px;background-color:#081b3a;color:#ffffff;text-decoration:none;font-size:14px;font-weight:700;border-radius:10px;border:2px solid #11E2EB;">
                Abrir Dashboard de HydroSense &rarr;
              </a>
            </td>
          </tr>

          <!-- PIE DE CORREO -->
          <tr>
            <td style="background:#f8fafc;border-top:1px solid #e5eaf0;padding:16px 28px;">
              <p style="margin:0 0 4px 0;font-size:12px;color:#475569;">
                Enviado a <strong>${escapar(datos.destinatarioNombre)}</strong> (${escapar(datos.destinatarioCorreo)}) &middot; Rol: ${escapar(rolLegible)}
              </p>
              <p style="margin:0;font-size:11px;color:#8594a7;">
                HydroSense &middot; Sistema IoT de Detección de Fugas &middot; Notificación generada por el actuador de alertas por correo.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`

  const text = [
    `HYDROSENSE — ${estilo.pillTexto} (${datos.codigo})`,
    `${titulo}`,
    '',
    `Hola ${datos.destinatarioNombre}:`,
    datos.detalle,
    '',
    `Tipo: ${tipoLegible} | Severidad: ${datos.severidad}`,
    `Tubería: ${tuberiaTexto} (${tuberiaSub})`,
    `Origen: ${puntoValor}${datos.posicionEstimadaM !== null && datos.posicionEstimadaM !== undefined ? ` (~${datos.posicionEstimadaM.toFixed(2)} m)` : ''}`,
    `${metricaTitulo}: ${metricaValor}`,
    `Fecha y hora: ${fechaFormateada} (México -06:00)`,
    `Respuesta del sistema: ${estadoRespuesta}`,
    '',
    'Acciones recomendadas:',
    ...pasos.map((p, i) => `  ${i + 1}. ${p}`),
    '',
    `Dashboard: ${datos.dashboardUrl}`,
  ].join('\n')

  return { subject, html, text }
}

export interface DatosCorreoCierre {
  codigo: string
  tipo: string
  estadoFinal: 'resuelta' | 'falsa_alarma'
  cerradaPor: string
  rolCierre: string
  comentario?: string | null
  tuberia?: string | null
  materialTuberia?: string | null
  diametroMm?: number | null
  longitudM?: number | null
  pinza?: string | null
  posicionEstimadaM?: number | null
  detectadaEn: string
  cerradaEn: string
  actuadoresRestablecidos: boolean
  alertasAbiertas: number
  destinatarioNombre: string
  destinatarioCorreo: string
  destinatarioRol: string
  dashboardUrl: string
}

function formatearDuracion(inicioIso: string, finIso: string): string {
  const ms = Math.max(0, Date.parse(finIso) - Date.parse(inicioIso))
  if (!Number.isFinite(ms)) return '—'
  const seg = Math.round(ms / 1000)
  if (seg < 60) return `${seg} s`
  const min = Math.floor(seg / 60)
  const restSeg = seg % 60
  if (min < 60) return restSeg > 0 ? `${min} min ${restSeg} s` : `${min} min`
  const horas = Math.floor(min / 60)
  const restMin = min % 60
  return restMin > 0 ? `${horas} h ${restMin} min` : `${horas} h`
}

export function construirCorreoCierre(datos: DatosCorreoCierre): { subject: string; html: string; text: string } {
  const esResuelta = datos.estadoFinal === 'resuelta'
  const acento = esResuelta ? '#0f9d6e' : '#0d9488'
  const fondoSuave = esResuelta ? '#ecfdf5' : '#f0fdfa'
  const bordeSuave = esResuelta ? '#a7f3d0' : '#99f6e4'
  const pillTexto = esResuelta ? 'ALERTA RESUELTA' : 'FALSA ALARMA'
  const etiquetaEstado = esResuelta
    ? '✅ INCIDENCIA RESUELTA · OPERACIÓN NORMALIZADA'
    : '✅ INCIDENCIA DESCARTADA · FALSA ALARMA'
  const tipoLegible = NOMBRE_TIPO[datos.tipo] ?? datos.tipo
  const rolDest = NOMBRE_ROL[datos.destinatarioRol] ?? datos.destinatarioRol
  const rolAtendio = NOMBRE_ROL[datos.rolCierre] ?? datos.rolCierre
  const tuberiaTexto = datos.tuberia ?? 'Lazo principal'
  const tuberiaSub =
    [
      datos.materialTuberia ? datos.materialTuberia.toUpperCase() : null,
      datos.diametroMm ? `${datos.diametroMm} mm` : null,
      datos.longitudM ? `${datos.longitudM} m` : null,
    ]
      .filter(Boolean)
      .join(' · ') || 'Tubería monitoreada'

  const eventoSub = [
    datos.pinza ? `Pinza ${datos.pinza}` : null,
    datos.posicionEstimadaM !== null && datos.posicionEstimadaM !== undefined ? `~${datos.posicionEstimadaM.toFixed(2)} m` : null,
  ]
    .filter(Boolean)
    .join(' · ') || 'Monitoreo continuo'

  const duracion = formatearDuracion(datos.detectadaEn, datos.cerradaEn)
  const fechaCierre = formatearFecha(datos.cerradaEn)
  const fechaInicio = formatearFecha(datos.detectadaEn)

  const estadoSistema = datos.actuadoresRestablecidos
    ? 'Torreta regresada a verde · Sirena apagada · Operación normalizada'
    : datos.alertasAbiertas > 0
      ? `Torreta y sirena continúan activas · Quedan ${datos.alertasAbiertas} alerta(s) pendiente(s)`
      : 'Cierre registrado en bitácora · Actuadores físicos en modo manual'

  const titulo = esResuelta
    ? `Alerta ${datos.codigo} resuelta por ${datos.cerradaPor}`
    : `Alerta ${datos.codigo} cerrada como falsa alarma`

  const resumen = esResuelta
    ? `${datos.cerradaPor} confirmó la atención y resolvió la alerta de ${tipoLegible.toLowerCase()} en ${tuberiaTexto}.`
    : `${datos.cerradaPor} revisó el evento y descartó la alerta de ${tipoLegible.toLowerCase()} en ${tuberiaTexto} como falsa alarma.`

  const subject = esResuelta
    ? `✅ [HydroSense] ${datos.codigo} resuelta por ${datos.cerradaPor}`
    : `✅ [HydroSense] ${datos.codigo} cerrada como falsa alarma por ${datos.cerradaPor}`

  const comentarioHtml = datos.comentario
    ? `
      <tr>
        <td style="padding:0 28px 18px 28px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f8fafc;border:1px solid #e2e8f0;border-left:4px solid #081b3a;border-radius:10px;">
            <tr>
              <td style="padding:12px 16px;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.5px;color:#475569;text-transform:uppercase;">
                  Nota de cierre (${escapar(datos.cerradaPor)})
                </div>
                <p style="margin:6px 0 0 0;font-size:13px;line-height:1.5;color:#1e293b;">
                  &ldquo;${escapar(datos.comentario)}&rdquo;
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>`
    : ''

  const html = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapar(subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#eef3f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#17243d;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">
    ${escapar(resumen)}
  </div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#eef3f8;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;width:100%;background-color:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #dbe4ee;box-shadow:0 12px 32px rgba(6,20,46,0.10);">
          <!-- HEADER INSTITUCIONAL -->
          <tr>
            <td style="background:linear-gradient(135deg,#06142e 0%,#0d2a55 100%);padding:22px 28px;border-bottom:3px solid #11E2EB;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td valign="middle">
                    <img src="cid:${CID_LOGO_CORREO}" alt="HydroSense" width="190" height="36" style="display:block;border:0;outline:none;text-decoration:none;height:36px;width:auto;" />
                  </td>
                  <td align="right" valign="middle">
                    <span style="display:inline-block;padding:6px 12px;border-radius:999px;background:rgba(26,170,117,0.22);border:1px solid #34d399;color:#ffffff;font-size:11px;font-weight:700;letter-spacing:0.6px;">
                      ● ${escapar(pillTexto)}
                    </span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- BANNER VERDE DE RESOLUCIÓN -->
          <tr>
            <td style="padding:24px 28px 18px 28px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:${fondoSuave};border:1px solid ${bordeSuave};border-left:5px solid ${acento};border-radius:12px;">
                <tr>
                  <td style="padding:18px 20px;">
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                      <tr>
                        <td style="font-size:11px;font-weight:700;letter-spacing:0.7px;color:${acento};text-transform:uppercase;">
                          ${escapar(etiquetaEstado)}
                        </td>
                        <td align="right">
                          <span style="display:inline-block;padding:3px 9px;border-radius:6px;background:#ffffff;border:1px solid ${bordeSuave};font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:12px;font-weight:700;color:#081b3a;">
                            ${escapar(datos.codigo)}
                          </span>
                        </td>
                      </tr>
                    </table>
                    <h1 style="margin:10px 0 6px 0;font-size:21px;line-height:1.25;font-weight:700;color:#081b3a;">
                      ${escapar(titulo)}
                    </h1>
                    <p style="margin:0;font-size:14px;line-height:1.55;color:#334155;">
                      Hola <strong>${escapar(datos.destinatarioNombre)}</strong>: ${escapar(resumen)}
                    </p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          ${comentarioHtml}

          <!-- RESUMEN DEL CIERRE -->
          <tr>
            <td style="padding:0 23px 16px 23px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  ${tarjetaMetrica('Tubería / Tramo', tuberiaTexto, tuberiaSub)}
                  ${tarjetaMetrica('Evento cerrado', tipoLegible, eventoSub)}
                </tr>
                <tr>
                  ${tarjetaMetrica('Atendida por', datos.cerradaPor, `${rolAtendio} · Duración: ${duracion}`, acento)}
                  ${tarjetaMetrica('Cerrada el', fechaCierre, `Detectada: ${fechaInicio}`)}
                </tr>
              </table>
            </td>
          </tr>

          <!-- ESTADO DE ACTUADORES -->
          <tr>
            <td style="padding:0 28px 24px 28px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#06142e;border-radius:10px;">
                <tr>
                  <td style="padding:12px 16px;">
                    <div style="font-size:10px;font-weight:700;letter-spacing:0.8px;color:#34d399;text-transform:uppercase;">
                      Estado actual de los actuadores
                    </div>
                    <div style="margin-top:4px;font-size:13px;color:#e2edf8;line-height:1.45;">
                      ${escapar(estadoSistema)}
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- BOTÓN CTA -->
          <tr>
            <td align="center" style="padding:0 28px 28px 28px;">
              <a href="${escapar(datos.dashboardUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:13px 26px;background-color:#081b3a;color:#ffffff;text-decoration:none;font-size:14px;font-weight:700;border-radius:10px;border:2px solid #34d399;">
                Ver bitácora en HydroSense &rarr;
              </a>
            </td>
          </tr>

          <!-- PIE DE CORREO -->
          <tr>
            <td style="background:#f8fafc;border-top:1px solid #e5eaf0;padding:16px 28px;">
              <p style="margin:0 0 4px 0;font-size:12px;color:#475569;">
                Enviado a <strong>${escapar(datos.destinatarioNombre)}</strong> (${escapar(datos.destinatarioCorreo)}) &middot; Rol: ${escapar(rolDest)}
              </p>
              <p style="margin:0;font-size:11px;color:#8594a7;">
                HydroSense &middot; Sistema IoT de Detección de Fugas &middot; Confirmación automática de cierre de alerta.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`

  const text = [
    `HYDROSENSE — ${pillTexto} (${datos.codigo})`,
    titulo,
    '',
    `Hola ${datos.destinatarioNombre}:`,
    resumen,
    ...(datos.comentario ? ['', `Nota de cierre: "${datos.comentario}"`] : []),
    '',
    `Tubería: ${tuberiaTexto} (${tuberiaSub})`,
    `Evento: ${tipoLegible} (${eventoSub})`,
    `Atendida por: ${datos.cerradaPor} (${rolAtendio}) | Duración: ${duracion}`,
    `Cerrada: ${fechaCierre} (Detectada: ${fechaInicio})`,
    `Estado de actuadores: ${estadoSistema}`,
    '',
    `Dashboard: ${datos.dashboardUrl}`,
  ].join('\n')

  return { subject, html, text }
}
