// Redes simuladas y almacén en memoria con el mismo contrato que store.js.
Object.assign(process.env, {
  SECRETS_KEY: 'ab'.repeat(32), JWT_SECRET: 'jwt-de-prueba', API_PUBLIC_URL: 'https://api.test', ADMIN_URL: 'https://web.test/admin',
  META_APP_ID: 'meta-id', META_APP_SECRET: 'meta-secreto', LINKEDIN_CLIENT_ID: 'li-id', LINKEDIN_CLIENT_SECRET: 'li-secreto',
  TIKTOK_CLIENT_KEY: 'tt-key', TIKTOK_CLIENT_SECRET: 'tt-secreto', GOOGLE_CLIENT_ID: 'g-id', GOOGLE_CLIENT_SECRET: 'g-secreto',
})
const { timing } = require('../api/lib/social/http')
const { encrypt, decrypt } = require('../api/lib/social/crypto')
const { createService } = require('../api/lib/social/service')
timing.pollMs = 0
timing.retryMs = 0

const get = (o, path) => path.split('.').reduce((v, k) => v?.[k], o)
function set(o, path, value) {
  const keys = path.split('.')
  const last = keys.pop()
  const target = keys.reduce((v, k) => (v[k] ??= {}), o)
  target[last] = value
}

function memoryStore() {
  const channels = new Map(), pieces = new Map()
  let n = 0
  const copy = (v) => (v === undefined ? null : structuredClone(v))
  return {
    getChannel: async (c) => copy(channels.get(c)),
    setChannel: async (c, patch) => { channels.set(c, { ...(channels.get(c) || { _id: c }), ...structuredClone(patch) }) },
    deleteChannel: async (c) => { channels.delete(c) },
    insertPiece: async (p) => { const id = (++n).toString(16).padStart(24, '0'); pieces.set(id, { ...structuredClone(p), _id: id }); return id },
    getPiece: async (id) => copy(pieces.get(id)),
    listPieces: async () => [...pieces.values()].map(copy),
    setPiece: async (id, patch) => { const p = pieces.get(id); if (p) Object.assign(p, structuredClone(patch)); return !!p },
    click: async (code, c) => { const p = [...pieces.values()].find(v => v.code === code && v.posts[c]); if (!p) return null; const old = copy(p); p.clicks[c] = (p.clicks[c] || 0) + 1; return old },
    deleteDraft: async (id, chs) => {
      const p = pieces.get(id)
      return !!p && chs.every(c => ['pending', undefined].includes(p.posts[c]?.status)) && pieces.delete(id)
    },
    piecesWithPost: async (chs, st) => [...pieces.values()].filter(p => chs.some(c => st.includes(p.posts[c]?.status))).map(copy),
    updatePost: async (id, c, expect, patch) => {
      const post = pieces.get(id)?.posts?.[c]
      if (!post || !Object.entries(expect).every(([k, v]) => (Array.isArray(v) ? v.includes(get(post, k)) : get(post, k) === v))) return false
      for (const [k, v] of Object.entries(patch)) set(post, k, structuredClone(v))
      return true
    },
  }
}

// routes: [[/regex sobre "MÉTODO url"/, respuesta | (req) => respuesta]]. Respuesta: { status, body, headers } o Error.
function fakeNetwork(routes) {
  const calls = []
  global.fetch = async (url, init = {}) => {
    const req = { method: init.method || 'GET', url: String(url), body: init.body, headers: init.headers || {} }
    calls.push(req)
    const line = `${req.method} ${req.url}`
    const hit = routes.find(([re]) => re.test(line))
    if (!hit) throw new Error(`Llamada no simulada: ${line}`)
    const r = typeof hit[1] === 'function' ? await hit[1](req) : hit[1]
    if (r instanceof Error) throw r
    const { status = 200, body = {}, headers = {} } = r
    return new Response(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body), { status, headers })
  }
  calls.lines = () => calls.map(c => `${c.method} ${c.url}`)
  return calls
}

const SECRETS = {
  youtube: { refreshToken: 'yt-refresh-secreto' }, facebook: { token: 'fb-token-secreto' }, instagram: { token: 'ig-token-secreto' },
  linkedin: { token: 'li-token-secreto' }, tiktok: { refreshToken: 'tt-refresh-viejo' },
}
const ACCOUNTS = { youtube: 'UC1', facebook: '100', instagram: '200', linkedin: 'urn:li:person:abc', tiktok: 'open-1' }

async function setup({ channels = Object.keys(SECRETS), pieceExtra } = {}) {
  const store = memoryStore(), mails = []
  const clock = { t: Date.parse('2026-12-26T12:00:00Z') }
  const service = createService({ store, mail: async (subject, text) => { mails.push({ subject, text }) }, now: () => new Date(clock.t), pieceExtra })
  for (const c of channels) await store.setChannel(c, { accountId: ACCOUNTS[c], name: c, secrets: encrypt(SECRETS[c], c) })
  return { store, mails, clock, service, secretsOf: async (c) => decrypt((await store.getChannel(c)).secrets, c) }
}

const pieceBody = (channels) => ({
  title: 'Mi video', videoUrl: 'https://cdn.test/v.mp4', channels, hashtags: ['IA', 'Productividad'],
  texts: { facebook: 'texto fb', instagram: 'texto ig', linkedin: 'texto (li)', youtubeTitle: 'Mi video', youtubeDescription: 'desc', tiktok: 'tt' },
})

const VIDEO = Buffer.alloc(1000, 1)
const cut = () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } })
const mp4 = [/^GET https:\/\/cdn\.test\/v\.mp4/, { body: VIDEO, headers: { 'content-type': 'video/mp4' } }]
const ytToken = [/oauth2\.googleapis\.com\/token/, { body: { access_token: 'yt-acceso', scope: 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly' } }]
const ytChannel = [/youtube\/v3\/channels/, { body: { items: [{ id: 'UC1' }] } }]
const ttToken = [/open\.tiktokapis\.com\/v2\/oauth\/token/, { body: { access_token: 'tt-acceso', refresh_token: 'tt-refresh-nuevo', scope: 'user.info.basic,video.upload' } }]

async function published(ctx, channel, externalId) {
  const id = await ctx.service.createPiece(pieceBody([channel]))
  await ctx.store.updatePost(id, channel, {}, {
    status: 'published', attempts: 1, externalId, publishedAt: new Date(ctx.clock.t), verification: { state: 'processing', detail: '', checkedAt: null },
  })
  return { id, post: async () => (await ctx.store.getPiece(id)).posts[channel] }
}

module.exports = { memoryStore, fakeNetwork, setup, pieceBody, published, cut, VIDEO, mp4, ytToken, ytChannel, ttToken, SECRETS }
