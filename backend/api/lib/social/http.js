// Llamadas HTTP a las redes y clasificación de errores. La clase del error decide todo:
//  AuthError       hay que arreglar la conexión o un permiso; no se reintenta.
//  PermanentError  la red dijo que no; repetir lo mismo no cambia nada.
//  UncertainError  se cortó en el paso final: pudo publicarse. NUNCA se reintenta solo.
//  DownError       caída o límite pasajero antes de publicar; se puede reintentar.
const fs = require('fs/promises')
const { redact } = require('./crypto')

class AuthError extends Error {}
class PermanentError extends Error {}
class DownError extends Error {
  constructor(message, { rateLimited = false } = {}) { super(message); this.rateLimited = rateLimited }
}
class UncertainError extends Error {
  // externalId: si la red ya dio un id, la verificación puede resolver la duda.
  constructor(message, externalId) { super(message); this.externalId = externalId }
}

const GRAPH_VERSION = process.env.META_API_VERSION || 'v27.0'
const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`
const TIKTOK = 'https://open.tiktokapis.com/v2'
const YOUTUBE = 'https://www.googleapis.com/youtube/v3'
const MAX_VIDEO_BYTES = 300 * 1024 * 1024

const timing = { pollMs: 5_000, retryMs: 2_000 } // las pruebas los ponen en 0
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const txt = (v) => (['string', 'number', 'boolean'].includes(typeof v) ? String(v) : '')

async function call(url, { timeout = 60_000, ...init } = {}) {
  let res, text
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeout) })
    text = await res.text()
  } catch (e) {
    throw new DownError(`sin respuesta (${e.cause?.code || e.name})`)
  }
  let body = {}
  try { body = (text && JSON.parse(text)) || {} } catch { body = { message: text.slice(0, 200) } }
  return { status: res.status, headers: res.headers, body, text }
}

const json = (method, body, headers = {}) => ({
  method, headers: { 'Content-Type': 'application/json; charset=UTF-8', ...headers }, body: JSON.stringify(body),
})
const form = (fields) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(fields).toString(),
})
const bearer = (token) => ({ Authorization: `Bearer ${token}` })

function errText(b) {
  const e = b.error && typeof b.error === 'object' ? b.error : b
  return redact(e.message || b.error_description || b.message || b.error || JSON.stringify(b).slice(0, 300))
}

function failIfDown(what, r) {
  if (r.status === 429) throw new DownError(`${what}: demasiadas llamadas, espera un rato`, { rateLimited: true })
  if (r.status >= 500) throw new DownError(`${what}: no respondió (HTTP ${r.status})`)
}

function check(what, r, authStatuses = [401, 403]) {
  failIfDown(what, r)
  if (authStatuses.includes(r.status)) throw new AuthError(`${what}: ${errText(r.body)}`)
  if (r.status >= 400) throw new PermanentError(`${what}: ${errText(r.body)} (HTTP ${r.status})`)
  return r
}

// Meta responde 400 para casi todo: manda el código del cuerpo.
function checkGraph(what, r) {
  const e = r.body.error
  if (r.status < 400 && !e) return r.body
  const code = Number(e?.code)
  const msg = `${what}: ${errText(r.body)}`
  if ([4, 17, 32, 613].includes(code)) throw new DownError(msg, { rateLimited: true })
  if ([102, 190, 10].includes(code) || (code >= 200 && code < 300)) throw new AuthError(msg)
  if ([1, 2].includes(code)) throw new DownError(msg)
  failIfDown(what, r)
  if (r.status === 401) throw new AuthError(msg)
  throw Object.assign(new PermanentError(`${msg} (HTTP ${r.status})`), { code })
}
const graphPost = async (path, params, what) => checkGraph(what, await call(`${GRAPH}/${path}`, json('POST', params)))
const graphGet = async (path, token, what) =>
  checkGraph(what, await call(`${GRAPH}/${path}${path.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}`))

// Google usa 403 tanto para permisos como para cuota: la cuota no es mala conexión.
function checkGoogle(what, r) {
  const reason = txt(r.body.error?.errors?.[0]?.reason)
  if (r.status === 403 && /quota|limit/i.test(reason))
    throw new PermanentError(`${what}: se agotó la cuota o el límite de hoy (${reason}); prueba mañana`)
  return check(what, r)
}

function checkTiktok(what, r) {
  failIfDown(what, r)
  const e = r.body.error || {}
  const code = txt(e.code)
  if (r.status < 400 && (!code || code === 'ok')) return r.body.data || {}
  if (code === 'rate_limit_exceeded') throw new DownError(`${what}: ${errText(r.body)}`, { rateLimited: true })
  if (r.status === 401 || /token|scope/.test(code)) throw new AuthError(`${what}: ${errText(r.body)}`)
  throw new PermanentError(`${what}: ${errText(r.body)} (${code || `HTTP ${r.status}`})`)
}

// Paso que hace pública la pieza. Un corte aquí no se puede distinguir de un éxito.
async function commit(what, externalId, fn) {
  try {
    return await fn()
  } catch (e) {
    if (e instanceof AuthError || e instanceof PermanentError || e instanceof UncertainError || e.rateLimited) throw e
    throw new UncertainError(`${what}: se cortó al publicar (${e.message}). Puede que sí haya salido`, externalId)
  }
}

async function download(url) {
  const local = require('../studio/media').localPath(url)
  if (local) {
    const { size } = await fs.stat(local).catch(() => { throw new PermanentError('El video ya no está en el servidor') })
    if (size > MAX_VIDEO_BYTES) throw new PermanentError('El video pesa más de 300 MB')
    return fs.readFile(local)
  }
  let res
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(180_000) })
  } catch (e) {
    throw new DownError(`No se pudo descargar el video (${e.cause?.code || e.name})`)
  }
  failIfDown('Descargar el video', res)
  if (!res.ok) throw new PermanentError(`No se pudo descargar el video (HTTP ${res.status})`)
  if (/^text\//.test(res.headers.get('content-type') || ''))
    throw new PermanentError('El enlace del video abre una página, no un archivo MP4')
  const chunks = []
  let size = 0
  try {
    for await (const c of res.body) {
      size += c.length
      if (size > MAX_VIDEO_BYTES) break
      chunks.push(c)
    }
  } catch {
    throw new DownError('Se cortó la descarga del video')
  }
  if (size > MAX_VIDEO_BYTES) throw new PermanentError('El video pesa más de 300 MB')
  if (!size) throw new PermanentError('El video está vacío')
  return Buffer.concat(chunks)
}

module.exports = {
  AuthError, PermanentError, DownError, UncertainError,
  GRAPH, GRAPH_VERSION, TIKTOK, YOUTUBE, MAX_VIDEO_BYTES,
  timing, sleep, txt, call, json, form, bearer, errText, failIfDown, check, checkGraph, graphPost, graphGet,
  checkGoogle, checkTiktok, commit, download,
}
