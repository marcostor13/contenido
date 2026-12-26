// Endpoint de publicación en redes: /api/social/<acción>. Todo exige sesión de
// administrador, salvo `callback`, que valida el `state` firmado de OAuth.
const { authed } = require('./lib/auth')
const { articles } = require('./lib/db')
const { redact } = require('./lib/social/crypto')
const { AuthError, PermanentError, DownError } = require('./lib/social/http')
const { createService } = require('./lib/social/service')
const { CHANNELS, draftFromArticle, fail } = require('./lib/social/pieces')
const { createUpload, uploadReady } = require('./lib/social/upload')

const headers = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }
const reply = (data, status = 200) => ({ statusCode: status, headers, body: JSON.stringify(data) })

function createHandler(service, { findArticle }) {
  const channelOf = (v) => (CHANNELS.includes(v) ? v : fail('Red desconocida'))
  const routes = {
    'GET channels': async () => ({ channels: await service.listChannels(), uploadReady: uploadReady() }),
    'POST connect': async (b) => ({ url: service.connectUrl(channelOf(b.channel)) }),
    'POST select': async (b) => { await service.selectPage(b.id); return { ok: true } },
    'POST disconnect': async (b) => { await service.disconnect(channelOf(b.channel)); return { ok: true } },
    'POST check': async (b) => ({ check: await service.check(channelOf(b.channel)) }),
    'GET draft': async (_b, q) => draftFromArticle((await findArticle(String(q.slug || ''))) || fail('No existe el artículo', 404)),
    'POST upload': async (b) => createUpload(b.size),
    'GET pieces': async () => ({ pieces: await service.listPieces() }),
    'POST pieces': async (b) => ({ id: await service.createPiece(b) }),
    'DELETE pieces': async (_b, q) => { await service.deleteDraft(String(q.id)); return { ok: true } },
    // Publicar tarda minutos: se responde al reservar y el panel consulta el estado.
    'POST approve': async (b) => { await service.approve(String(b.id)); return { ok: true } },
    'POST retry': async (b) => { await service.retry(String(b.id), channelOf(b.channel), b.checked); return { ok: true } },
    'POST verify': async (b) => { await service.verifyDue({ pieceId: String(b.id) }); return { piece: await service.getPiece(String(b.id)) } },
  }

  async function callback(q) {
    const back = (params) => ({
      statusCode: 302, body: '',
      headers: { Location: `${process.env.ADMIN_URL || '/admin'}?${new URLSearchParams(params)}`, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
    })
    try {
      if (!q.code || q.error) return back({ social: 'error', message: 'Se canceló la autorización' })
      const r = await service.finishConnect(q.code, q.state)
      return back({ social: r.choose ? 'choose' : 'ok' })
    } catch (e) {
      const known = e instanceof AuthError || e instanceof PermanentError || e instanceof DownError || /^state /.test(e.message)
      if (!known) console.error('[social] callback:', redact(e.message))
      return back({ social: 'error', message: known ? redact(e.message, [q.code]) : 'No se pudo conectar' })
    }
  }

  return async (event) => {
    const q = event.queryStringParameters || {}
    if (event.httpMethod === 'GET' && event.action === 'callback') return callback(q)
    if (!authed(event)) return reply({ error: 'No autorizado' }, 401)
    const key = `${event.httpMethod} ${event.action}`
    if (!Object.hasOwn(routes, key)) return reply({ error: 'No existe' }, 404)
    try {
      return reply(await routes[key](JSON.parse(event.body || '{}'), q))
    } catch (e) {
      if (e.status) return reply({ error: e.message }, e.status)
      console.error(`[social] ${key}:`, redact(e.message))
      return reply({ error: 'Error interno' }, 500)
    }
  }
}

const service = createService({ store: require('./lib/social/store'), mail: require('./lib/social/mail') })
exports.createHandler = createHandler
exports.handler = createHandler(service, { findArticle: async (slug) => (await articles()).findOne({ slug, published: true }) })
exports.verifyDue = () => service.verifyDue()
