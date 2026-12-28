// Orquestación: conectar, comprobar, publicar, confirmar y reintentar.
//
// Estado de cada publicación (posts.<red>.status):
//   pending → publishing → published | failed | unconfirmed
// `unconfirmed` = se cortó en el paso final y no sabemos si salió.
// Una `published` lleva verification.state: processing | verified | limited | unverifiable.
// `attempts` identifica el intento: un proceso viejo nunca pisa a uno nuevo.
const { encrypt, decrypt, signState, verifyState, redact } = require('./crypto')
const { AuthError, UncertainError } = require('./http')
const oauth = require('./oauth')
const publishers = require('./publishers')
const { checkConnection, verifyPost } = require('./verify')
const { READERS, readMetrics, dueTag, nearestTag } = require('./insights')
const { CHANNELS, NAMES, buildPiece, fail } = require('./pieces')

const DAY = 24 * 60 * 60_000
const STUCK_MS = 90 * 60_000 // un proceso que se reinició a mitad de una publicación

// pieceExtra(body): lo que el servidor añade a una pieza (enlace, guion y duración).
function createService({ store, mail, now = () => new Date(), pieceExtra = async () => ({}) }) {
  // ——— secretos: lectura y escritura en exclusiva por red ———
  const queues = new Map()
  function exclusive(channel, fn) {
    const run = (queues.get(channel) || Promise.resolve()).then(fn)
    queues.set(channel, run.catch(() => {}))
    return run
  }

  async function context(channel) {
    const doc = await store.getChannel(channel)
    if (!doc?.secrets) throw new AuthError(`${NAMES[channel]}: la red no está conectada`)
    const seen = new Set() // valores que hay que ocultar en cualquier mensaje
    const ctx = {
      accountId: doc.accountId,
      clean: (e) => redact(e.message, [...seen]),
      withSecrets: (fn) => exclusive(channel, async () => {
        const current = await store.getChannel(channel)
        if (!current?.secrets || current.accountId !== doc.accountId) throw new AuthError(`${NAMES[channel]}: la conexión cambió, vuelve a intentarlo`)
        const secrets = decrypt(current.secrets, channel)
        const remember = (s) => Object.values(s).forEach(v => seen.add(v))
        remember(secrets)
        return fn(secrets, async (fresh) => {
          remember(fresh)
          await store.setChannel(channel, { secrets: encrypt(fresh, channel) })
        })
      }),
    }
    return ctx
  }

  // ——— conexión ———
  function connectUrl(channel) {
    const provider = oauth.providerOf(channel) || fail('Red desconocida')
    const missing = oauth.configured(provider)
    if (missing.length) fail(`Falta configurar en el servidor: ${missing.join(', ')}`)
    return oauth.authorizeUrl(provider, signState(provider))
  }

  const saveAccount = (a) => exclusive(a.channel, () => store.setChannel(a.channel, {
    accountId: a.accountId, name: a.name, secrets: encrypt(a.secrets, a.channel),
    connectedAt: now(), check: null, lastError: null, options: null, optionsSecret: null,
  }))

  async function finishConnect(code, state) {
    const { provider } = verifyState(state)
    const accounts = await oauth.exchange(provider, String(code))
    const groups = [...new Set(accounts.map(a => a.group))]
    if (groups.length > 1) {
      // Varias Páginas: no se elige por el administrador.
      await store.setChannel('facebook', {
        options: accounts.filter(a => a.channel === 'facebook').map(a => ({
          id: a.group, name: a.name, instagram: accounts.find(b => b.group === a.group && b.channel === 'instagram')?.name || null,
        })),
        optionsSecret: encrypt(accounts, 'options'),
      })
      return { choose: true }
    }
    for (const a of accounts) await saveAccount(a)
    return { channels: accounts.map(a => a.channel) }
  }

  async function selectPage(group) {
    const doc = await store.getChannel('facebook')
    if (!doc?.optionsSecret) fail('No hay Páginas por elegir')
    const chosen = decrypt(doc.optionsSecret, 'options').filter(a => a.group === String(group))
    if (!chosen.length) fail('Esa Página no está en la lista')
    for (const a of chosen) await saveAccount(a)
    // Sin Instagram enlazado, la conexión anterior sería de otra Página.
    if (!chosen.some(a => a.channel === 'instagram')) await disconnect('instagram')
  }

  const disconnect = (channel) => exclusive(channel, () => store.deleteChannel(channel))

  // Lo que ve el panel: nunca incluye secretos, ni siquiera cifrados.
  async function listChannels() {
    return Promise.all(CHANNELS.map(async (channel) => {
      const d = (await store.getChannel(channel)) || {}
      const provider = oauth.providerOf(channel)
      return {
        channel, name: NAMES[channel], connected: !!d.secrets, account: d.name || null, connectedAt: d.connectedAt || null,
        check: d.check || null, lastError: d.lastError || null, options: d.options || null,
        needs: oauth.PROVIDERS[provider].needs, serverMissing: oauth.configured(provider),
      }
    }))
  }

  async function check(channel) {
    let result, ctx
    try {
      ctx = await context(channel)
      const { missing, notes } = await checkConnection(channel, ctx)
      result = { state: missing.length ? 'missing' : 'ready', missing, notes }
    } catch (e) {
      const message = ctx ? ctx.clean(e) : redact(e.message)
      // Solo un AuthError es mala conexión; una caída es «no se pudo comprobar».
      result = e instanceof AuthError ? { state: 'missing', missing: [message], notes: [] } : { state: 'unknown', missing: [], notes: [message] }
    }
    result.at = now()
    if (await store.getChannel(channel)) await store.setChannel(channel, { check: result, ...(result.state === 'ready' ? { lastError: null } : {}) })
    return result
  }

  // ——— publicación ———
  const alert = (piece, channel, what, detail) => mail(`${NAMES[channel]}: ${what}`,
    `Pieza: ${piece.title}\nRed: ${NAMES[channel]}\n${detail}\n\nAntes de reintentar, mira en la red que no haya salido.\n${process.env.ADMIN_URL || ''}`)

  async function run(piece, channel, attempts) {
    let ctx
    try {
      ctx = await context(channel)
      const r = await publishers.publish(channel, piece, ctx)
      await markPublished(piece, channel, attempts, r.externalId, r.url, 'La red la aceptó; falta confirmar')
    } catch (e) {
      const error = ctx ? ctx.clean(e) : redact(e.message)
      if (e instanceof UncertainError && e.externalId)
        return markPublished(piece, channel, attempts, e.externalId, null, error)
      const uncertain = e instanceof UncertainError
      if (e instanceof AuthError && ctx) await store.setChannel(channel, { lastError: error })
      const won = await store.updatePost(piece._id, channel, { attempts, status: 'publishing' },
        { status: uncertain ? 'unconfirmed' : 'failed', error, finishedAt: now() })
      if (won) await alert(piece, channel, uncertain ? 'no se sabe si salió' : 'falló la publicación', error)
    }
  }

  const markPublished = (piece, channel, attempts, externalId, url, detail) => store.updatePost(piece._id, channel,
    { attempts, status: ['publishing', 'unconfirmed'] }, {
      status: 'published', externalId, url: url || null, error: null, publishedAt: now(), finishedAt: now(),
      verification: { state: 'processing', detail, checkedAt: null },
    })

  // Reserva la publicación y la lanza. Devuelve la promesa del trabajo en `done`.
  async function start(id, channel, from) {
    const piece = await store.getPiece(id)
    const post = piece?.posts?.[channel]
    if (!post) fail('No existe esa publicación', 404)
    const attempts = post.attempts + 1
    const won = from.includes(post.status) && await store.updatePost(id, channel, { status: post.status, attempts: post.attempts }, {
      status: 'publishing', attempts, startedAt: now(), error: null, externalId: null, url: null, verification: null,
    })
    if (!won) fail(`${NAMES[channel]}: ya se está publicando o ya se publicó`, 409)
    const done = run(piece, channel, attempts).catch(e => console.error('[social] error inesperado:', redact(e.message)))
    return { done }
  }

  // Aprobar: única forma de publicar por primera vez. Cada red va por su lado.
  async function approve(id) {
    const piece = await store.getPiece(id)
    if (!piece) fail('No existe la pieza', 404)
    const pending = Object.keys(piece.posts).filter(c => piece.posts[c].status === 'pending')
    if (!pending.length) fail('Esta pieza ya se publicó', 409)
    const off = []
    for (const c of pending) if (!(await store.getChannel(c))?.secrets) off.push(NAMES[c])
    if (off.length) fail(`Conecta antes: ${off.join(', ')}`)
    const started = []
    for (const c of pending) started.push(await start(id, c, ['pending']))
    return { done: Promise.all(started.map(s => s.done)) }
  }

  async function retry(id, channel, checked) {
    if (checked !== true) fail('Antes de reintentar, mira en la red que la publicación no haya salido', 409)
    return start(id, channel, ['failed', 'unconfirmed'])
  }

  // ——— confirmación (cada 15 minutos y con el botón «Comprobar ahora») ———
  async function verifyOne(piece, channel) {
    const post = piece.posts[channel]
    const old = post.verification
    if (post.status !== 'published' || !['processing', 'limited'].includes(old?.state)) return
    const expect = { status: 'published', attempts: post.attempts, externalId: post.externalId, 'verification.state': old.state }
    const expired = now() - new Date(post.publishedAt) >= DAY
    let v, ctx
    try {
      ctx = await context(channel)
      v = await verifyPost(channel, post.externalId, ctx)
    } catch (e) {
      // Ni una caída ni un token vencido dicen nada de la publicación: se mantiene su estado.
      const message = ctx ? ctx.clean(e) : redact(e.message)
      if (e instanceof AuthError && ctx) await store.setChannel(channel, { lastError: message })
      v = { state: old.state, detail: old.state === 'limited' ? old.detail : `No se pudo comprobar: ${message}` }
    }
    if (v.state === 'rejected') {
      const won = await store.updatePost(piece._id, channel, expect, { status: 'failed', error: v.detail, verification: null })
      if (won) await alert(piece, channel, 'la red rechazó la publicación', v.detail)
      return
    }
    const timedOut = expired && v.state === 'processing'
    if (timedOut) v = { state: 'unverifiable', detail: `Pasaron 24 horas sin confirmar. ${v.detail}` }
    const won = await store.updatePost(piece._id, channel, expect, {
      'verification.state': v.state, 'verification.detail': v.detail, 'verification.checkedAt': now(), ...(v.url ? { url: v.url } : {}),
    })
    if (won && timedOut) await alert(piece, channel, 'sin confirmar tras 24 horas', v.detail)
  }

  async function verifyDue({ pieceId } = {}) {
    const pieces = pieceId ? [await store.getPiece(pieceId)].filter(Boolean) : await store.piecesWithPost(CHANNELS, ['publishing', 'published'])
    for (const piece of pieces) {
      for (const channel of Object.keys(piece.posts)) {
        const post = piece.posts[channel]
        if (post.status === 'publishing' && now() - new Date(post.startedAt) > STUCK_MS) {
          const error = 'El servidor se reinició durante la publicación. Puede que sí haya salido'
          const won = await store.updatePost(piece._id, channel, { status: 'publishing', attempts: post.attempts }, { status: 'unconfirmed', error })
          if (won) await alert(piece, channel, 'no se sabe si salió', error)
        }
        // Lo «limitado» deja de consultarse a las 24 h, después de una última lectura.
        const late = now() - new Date(post.publishedAt || 0) >= DAY + 60 * 60_000
        if (post.verification?.state === 'limited' && late && !pieceId) continue
        await verifyOne(piece, channel)
      }
    }
  }

  // ——— métricas (cada hora): a las 24 h, 7 y 28 días ———
  async function metricsDue() {
    for (const piece of await store.piecesWithPost(CHANNELS, ['published'])) {
      for (const [channel, post] of Object.entries(piece.posts)) {
        if (post.status !== 'published' || !READERS[channel]) continue
        const tag = dueTag(now() - new Date(post.publishedAt))
        if (!tag || post.metrics?.[tag]) continue
        let ctx
        try {
          ctx = await context(channel)
          const m = await readMetrics(channel, post.externalId, ctx)
          await store.updatePost(piece._id, channel, { externalId: post.externalId }, { [`metrics.${tag}`]: { ...m, at: now() }, metricsError: null })
        } catch (e) {
          await store.updatePost(piece._id, channel, { externalId: post.externalId }, { metricsError: ctx ? ctx.clean(e) : redact(e.message) })
        }
      }
    }
  }

  // Lo que escribes tú: contactos y ventas de la pieza, y vistas donde la red no las da.
  async function setResults(id, { leads, sales, views = {} }) {
    const piece = await store.getPiece(id) || fail('No existe la pieza', 404)
    const count = (v) => (v === '' || v == null ? undefined : Number.isInteger(Number(v)) && Number(v) >= 0 ? Number(v) : fail('Escribe números enteros'))
    const outcome = { leads: count(leads) ?? piece.outcome?.leads ?? 0, sales: count(sales) ?? piece.outcome?.sales ?? 0 }
    const manual = Object.entries(views).filter(([c]) => piece.posts[c]?.status === 'published').map(([c, v]) => [c, count(v)]).filter(([, v]) => v !== undefined)
    await store.setPiece(id, { outcome })
    for (const [c, v] of manual) {
      const tag = nearestTag(now() - new Date(piece.posts[c].publishedAt))
      await store.updatePost(id, c, {}, { [`metrics.${tag}`]: { ...piece.posts[c].metrics?.[tag], views: v, manual: true, at: now() } })
    }
  }

  return {
    connectUrl, finishConnect, selectPage, disconnect, listChannels, check, approve, retry, verifyDue,
    createPiece: async (body) => store.insertPiece(buildPiece(body, now(), await pieceExtra(body))),
    metricsDue, setResults,
    listPieces: () => store.listPieces(),
    getPiece: (id) => store.getPiece(id),
    deleteDraft: async (id) => { if (!(await store.deleteDraft(id, CHANNELS))) fail('Solo se puede eliminar un borrador sin publicar', 409) },
  }
}

module.exports = { createService }
