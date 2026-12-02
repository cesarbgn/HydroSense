import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const RUTA_LOGO_CORREO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../assets/hydrosense-logo-light.png')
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

const ESTILO_SEVERIDAD: Record<DatosCorreoAlerta['severidad'], { etiqueta: string; color: string }> = {
  alta: { etiqueta: 'Severidad alta', color: '#dc2626' },
  media: { etiqueta: 'Severidad media', color: '#b45309' },
  baja: { etiqueta: 'Severidad baja', color: '#0369a1' },
  info: { etiqueta: 'Verificación de canal', color: '#15803d' },
}

const TITULOS: Record<string, string> = {
  fuga: 'Posible fuga detectada',
  presion_baja: 'Presión por debajo del umbral',
  consumo_excesivo: 'Consumo excesivo detectado',
  prueba: 'Correo de prueba operativo',
}

const NOMBRE_TIPO: Record<string, string> = {
  fuga: 'Fuga acústica',
  presion_baja: 'Presión baja',
  consumo_excesivo: 'Consumo excesivo',
  prueba: 'Verificación manual',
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

function filasDetalle(filas: Array<[string, string]>): string {
  return filas
    .map(
      ([clave, valor], idx) => `
      <tr>
        <td style="padding:10px 0;${idx === 0 ? 'border-top:1px solid #e5eaf0;' : ''}border-bottom:1px solid #e5eaf0;font-size:13px;color:#64748b;width:36%;vertical-align:top;">
          ${escapar(clave)}
        </td>
        <td align="right" style="padding:10px 0 10px 12px;${idx === 0 ? 'border-top:1px solid #e5eaf0;' : ''}border-bottom:1px solid #e5eaf0;font-size:13px;font-weight:600;color:#0f172a;vertical-align:top;">
          ${escapar(valor)}
        </td>
      </tr>`,
    )
    .join('')
}

function envoltorioHtml(opciones: {
  subject: string
  preheader: string
  colorBarra: string
  codigo: string
  etiquetaEstado: string
  colorEstado: string
  titulo: string
  resumen: string
  bloqueExtra?: string
  filas: Array<[string, string]>
  textoBoton: string
  dashboardUrl: string
  destinatarioNombre: string
  destinatarioCorreo: string
  destinatarioRol: string
}): string {
  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapar(opciones.subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f7fa;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#17243d;-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapar(opciones.preheader)}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f4f7fa;padding:28px 14px;">
    <tr>
      <td align="center">
        <table role="presentation" width="560" cellspacing="0" cellpadding="0" style="max-width:560px;width:100%;background-color:#ffffff;border:1px solid #e2e8f0;border-top:3px solid ${opciones.colorBarra};border-radius:8px;overflow:hidden;">
          <!-- Cabecera limpia -->
          <tr>
            <td style="padding:20px 28px 16px 28px;border-bottom:1px solid #eef2f6;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td valign="middle">
                    <img src="cid:${CID_LOGO_CORREO}" alt="HydroSense" height="26" style="display:block;border:0;height:26px;width:auto;" />
                  </td>
                  <td align="right" valign="middle" style="font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:12px;font-weight:600;color:#64748b;">
                    ${escapar(opciones.codigo)}
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Contenido principal -->
          <tr>
            <td style="padding:24px 28px 26px 28px;">
              <div style="font-size:12px;font-weight:600;color:${opciones.colorEstado};margin-bottom:6px;">
                ${escapar(opciones.etiquetaEstado)}
              </div>
              <h1 style="margin:0 0 10px 0;font-size:20px;line-height:1.3;font-weight:700;color:#0f172a;letter-spacing:-0.01em;">
                ${escapar(opciones.titulo)}
              </h1>
              <p style="margin:0 0 22px 0;font-size:14px;line-height:1.55;color:#475569;">
                ${escapar(opciones.resumen)}
              </p>

              ${opciones.bloqueExtra ?? ''}

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;margin-bottom:24px;">
                ${filasDetalle(opciones.filas)}
              </table>

              <a href="${escapar(opciones.dashboardUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:10px 18px;background-color:#0d2a55;color:#ffffff;text-decoration:none;font-size:13px;font-weight:600;border-radius:6px;">
                ${escapar(opciones.textoBoton)}
              </a>
            </td>
          </tr>

          <!-- Pie discreto -->
          <tr>
            <td style="background-color:#f8fafc;border-top:1px solid #eef2f6;padding:14px 28px;font-size:11.5px;line-height:1.5;color:#64748b;">
              Enviado a ${escapar(opciones.destinatarioNombre)} (${escapar(opciones.destinatarioCorreo)}) &middot; ${escapar(opciones.destinatarioRol)}<br />
              HydroSense &middot; Notificación automática del sistema de monitoreo
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`
}

export function construirCorreoAlerta(datos: DatosCorreoAlerta): { subject: string; html: string; text: string } {
  const estilo = ESTILO_SEVERIDAD[datos.severidad]
  const titulo = TITULOS[datos.tipo] ?? `Alerta de ${datos.tipo}`
  const tipoLegible = NOMBRE_TIPO[datos.tipo] ?? datos.tipo
  const fechaFormateada = formatearFecha(datos.detectadaEn)
  const rolLegible = NOMBRE_ROL[datos.destinatarioRol] ?? datos.destinatarioRol
  const tuberiaTexto = datos.tuberia ?? 'Lazo principal'
  const tuberiaMeta = [
    datos.materialTuberia ? datos.materialTuberia.toUpperCase() : null,
    datos.diametroMm ? `${datos.diametroMm} mm` : null,
    datos.longitudM ? `${datos.longitudM} m` : null,
  ]
    .filter(Boolean)
    .join(' · ')
  const tuberiaLinea = tuberiaMeta ? `${tuberiaTexto} (${tuberiaMeta})` : tuberiaTexto

  const ubicacion = [
    datos.pinza ? `Pinza ${datos.pinza}` : null,
    datos.posicionEstimadaM !== null && datos.posicionEstimadaM !== undefined ? `~${datos.posicionEstimadaM.toFixed(2)} m` : null,
  ]
    .filter(Boolean)
    .join(' · ')

  const actuadoresTexto = datos.esPrueba
    ? 'Solo correo (sin activar sirena ni torreta)'
    : !datos.actuadoresAuto
      ? 'Modo manual'
      : datos.severidad === 'media'
        ? 'Torreta ámbar activada (sin sirena)'
        : 'Torreta roja y sirena activadas'

  const filas: Array<[string, string]> = [
    ['Tubería', tuberiaLinea],
    ...(ubicacion ? ([['Ubicación', ubicacion]] as Array<[string, string]>) : []),
    ...(datos.confianza !== null && datos.confianza !== undefined
      ? ([['Confianza del modelo', `${Math.round(datos.confianza * 100)}%`]] as Array<[string, string]>)
      : []),
    ...(datos.presionKpa !== null && datos.presionKpa !== undefined
      ? ([
          [
            'Presión registrada',
            `${(datos.presionKpa / 100).toFixed(2)} bar (${datos.presionKpa.toFixed(1)} kPa)`,
          ],
        ] as Array<[string, string]>)
      : []),
    ['Actuadores', actuadoresTexto],
    ['Fecha y hora', fechaFormateada],
  ]

  const subject = datos.esPrueba
    ? `[HydroSense] Verificación de correo (${datos.codigo})`
    : `[HydroSense] ${datos.codigo} · ${tipoLegible} en ${tuberiaTexto}`

  const html = envoltorioHtml({
    subject,
    preheader: datos.detalle,
    colorBarra: estilo.color,
    codigo: datos.codigo,
    etiquetaEstado: estilo.etiqueta,
    colorEstado: estilo.color,
    titulo,
    resumen: datos.detalle,
    filas,
    textoBoton: datos.esPrueba ? 'Abrir panel de HydroSense' : 'Revisar alerta en el panel',
    dashboardUrl: datos.dashboardUrl,
    destinatarioNombre: datos.destinatarioNombre,
    destinatarioCorreo: datos.destinatarioCorreo,
    destinatarioRol: rolLegible,
  })

  const text = [
    `HydroSense — ${datos.codigo} (${estilo.etiqueta})`,
    titulo,
    '',
    datos.detalle,
    '',
    ...filas.map(([k, v]) => `${k}: ${v}`),
    '',
    `Panel: ${datos.dashboardUrl}`,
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
  const colorEstado = '#15803d'
  const etiquetaEstado = esResuelta ? 'Alerta resuelta' : 'Cerrada como falsa alarma'
  const tipoLegible = NOMBRE_TIPO[datos.tipo] ?? datos.tipo
  const rolDest = NOMBRE_ROL[datos.destinatarioRol] ?? datos.destinatarioRol
  const rolAtendio = NOMBRE_ROL[datos.rolCierre] ?? datos.rolCierre
  const tuberiaTexto = datos.tuberia ?? 'Lazo principal'

  const ubicacion = [
    datos.pinza ? `Pinza ${datos.pinza}` : null,
    datos.posicionEstimadaM !== null && datos.posicionEstimadaM !== undefined ? `~${datos.posicionEstimadaM.toFixed(2)} m` : null,
  ]
    .filter(Boolean)
    .join(' · ')

  const duracion = formatearDuracion(datos.detectadaEn, datos.cerradaEn)
  const fechaCierre = formatearFecha(datos.cerradaEn)

  const estadoSistema = datos.actuadoresRestablecidos
    ? 'Torreta verde y sirena apagada'
    : datos.alertasAbiertas > 0
      ? `Activos (${datos.alertasAbiertas} alerta(s) aún abierta(s))`
      : 'Sin cambios automáticos'

  const titulo = esResuelta ? `Alerta ${datos.codigo} resuelta` : `Alerta ${datos.codigo} descartada`
  const resumen = esResuelta
    ? `${datos.cerradaPor} confirmó la atención de la alerta de ${tipoLegible.toLowerCase()} en ${tuberiaTexto}.`
    : `${datos.cerradaPor} cerró el evento de ${tipoLegible.toLowerCase()} en ${tuberiaTexto} como falsa alarma.`

  const subject = esResuelta
    ? `[HydroSense] ${datos.codigo} · Resuelta por ${datos.cerradaPor}`
    : `[HydroSense] ${datos.codigo} · Cerrada como falsa alarma`

  const comentarioHtml = datos.comentario
    ? `<div style="margin:0 0 20px 0;padding:10px 14px;background-color:#f8fafc;border-left:3px solid #cbd5e1;font-size:13px;line-height:1.5;color:#334155;">
         ${escapar(datos.comentario)}
         <div style="margin-top:4px;font-size:11.5px;color:#64748b;">— ${escapar(datos.cerradaPor)}</div>
       </div>`
    : ''

  const filas: Array<[string, string]> = [
    ['Tubería', tuberiaTexto],
    ['Evento', ubicacion ? `${tipoLegible} · ${ubicacion}` : tipoLegible],
    ['Atendida por', `${datos.cerradaPor} (${rolAtendio})`],
    ['Duración', duracion],
    ['Fecha de cierre', fechaCierre],
    ['Actuadores', estadoSistema],
  ]

  const html = envoltorioHtml({
    subject,
    preheader: resumen,
    colorBarra: colorEstado,
    codigo: datos.codigo,
    etiquetaEstado,
    colorEstado,
    titulo,
    resumen,
    bloqueExtra: comentarioHtml,
    filas,
    textoBoton: 'Ver bitácora en HydroSense',
    dashboardUrl: datos.dashboardUrl,
    destinatarioNombre: datos.destinatarioNombre,
    destinatarioCorreo: datos.destinatarioCorreo,
    destinatarioRol: rolDest,
  })

  const text = [
    `HydroSense — ${datos.codigo} (${etiquetaEstado})`,
    titulo,
    '',
    resumen,
    ...(datos.comentario ? ['', `Nota: "${datos.comentario}" — ${datos.cerradaPor}`] : []),
    '',
    ...filas.map(([k, v]) => `${k}: ${v}`),
    '',
    `Panel: ${datos.dashboardUrl}`,
  ].join('\n')

  return { subject, html, text }
}
