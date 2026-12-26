// Puntos 1 a 6 de «Aceptación» de la Fase 1, con las redes simuladas.
const test = require('node:test')
const assert = require('node:assert/strict')
const h = require('./helpers')
const { createHandler } = require('../api/social')
const { signToken } = require('../api/lib/auth')

const ready = [
  h.ytToken, h.ytChannel, h.ttToken,
  [/debug_token/, { body: { data: { is_valid: true, expires_at: 0, scopes: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'instagram_basic', 'instagram_content_publish'] } } }],
  [/content_publishing_limit/, { body: { data: [{ quota_usage: 0 }] } }],
  [/graph\.facebook\.com\/v[\d.]+\/100\?fields=name/, { body: { name: 'Mi página' } }],
  [/introspectToken/, { body: { active: true, scope: 'openid,profile,w_member_social', expires_at: 1800000000 } }],
]
const CHANNELS = ['youtube', 'facebook', 'instagram', 'linkedin', 'tiktok']

test('1. comprobar no llama a ningún endpoint de publicación', async () => {
  const ctx = await h.setup()
  const calls = h.fakeNetwork(ready)
  for (const c of CHANNELS) assert.equal((await ctx.service.check(c)).state, 'ready', c)
  for (const line of calls.lines()) {
    assert.doesNotMatch(line, /video_reels|media_publish|\/media\b|rest\/(posts|videos)|post\/publish|upload\/youtube|rupload/)
    if (line.startsWith('POST')) assert.match(line, /oauth\/token|googleapis\.com\/token|introspectToken/)
  }
})

for (const [name, response] of [['503', { status: 503 }], ['429', { status: 429 }], ['corte', h.cut()]]) {
  test(`2. una caída (${name}) nunca se muestra como mala conexión`, async () => {
    const ctx = await h.setup()
    h.fakeNetwork([[/./, () => (response instanceof Error ? h.cut() : response)]])
    for (const c of CHANNELS) {
      const r = await ctx.service.check(c)
      assert.equal(r.state, 'unknown', c)
      assert.deepEqual(r.missing, [])
    }
  })
}

test('2. la cuota agotada de YouTube y el límite de Meta no son mala conexión', async () => {
  const ctx = await h.setup()
  h.fakeNetwork([
    h.ytToken,
    [/youtube\/v3\/channels/, { status: 403, body: { error: { message: 'quota', errors: [{ reason: 'quotaExceeded' }] } } }],
    [/graph\.facebook/, { status: 400, body: { error: { code: 4, message: 'limit' } } }],
  ])
  assert.equal((await ctx.service.check('youtube')).state, 'unknown')
  assert.equal((await ctx.service.check('facebook')).state, 'unknown')
})

test('2. un token vencido sí es mala conexión', async () => {
  const ctx = await h.setup()
  h.fakeNetwork([[/graph\.facebook/, { status: 400, body: { error: { code: 190, message: 'expired' } } }], [/googleapis/, { status: 400, body: { error: 'invalid_grant' } }]])
  assert.equal((await ctx.service.check('facebook')).state, 'missing')
  assert.equal((await ctx.service.check('youtube')).state, 'missing')
})

test('3. un rechazo posterior deja «Falló», con motivo y un solo correo', async () => {
  const ctx = await h.setup()
  const p = await h.published(ctx, 'youtube', 'vid1')
  h.fakeNetwork([h.ytToken, [/youtube\/v3\/videos/, { body: { items: [{ status: { uploadStatus: 'rejected', rejectionReason: 'duplicate' } }] } }]])
  // Cron y botón a la vez, y luego otra vuelta del cron.
  await Promise.all([ctx.service.verifyDue(), ctx.service.verifyDue({ pieceId: p.id })])
  await ctx.service.verifyDue()
  const post = await p.post()
  assert.equal(post.status, 'failed')
  assert.match(post.error, /duplicate/)
  assert.equal(ctx.mails.length, 1)
})

test('4. reintentar pide mirar antes y publica solo esa pieza en esa red', async () => {
  const ctx = await h.setup()
  const id = await ctx.service.createPiece(h.pieceBody(['youtube', 'facebook']))
  const other = await ctx.service.createPiece(h.pieceBody(['youtube']))
  await ctx.store.updatePost(id, 'youtube', {}, { status: 'failed', attempts: 1 })
  await ctx.store.updatePost(id, 'facebook', {}, { status: 'failed', attempts: 1 })
  const calls = h.fakeNetwork([h.ytToken, h.ytChannel, h.mp4,
    [/^POST .*upload\/youtube/, { headers: { location: 'https://up.test/1' } }], [/^PUT https:\/\/up\.test/, { body: { id: 'vid2' } }]])

  await assert.rejects(ctx.service.retry(id, 'youtube', false), /mira en la red/)
  assert.equal(calls.length, 0)
  await (await ctx.service.retry(id, 'youtube', true)).done
  const piece = await ctx.store.getPiece(id)
  assert.equal(piece.posts.youtube.status, 'published')
  assert.equal(piece.posts.facebook.status, 'failed')
  assert.equal((await ctx.store.getPiece(other)).posts.youtube.status, 'pending')
  assert.ok(!calls.lines().some(l => /facebook/.test(l)))
  await assert.rejects(ctx.service.retry(id, 'youtube', true), /ya se publicó/)
})

test('5. el token renovado de TikTok se guarda aunque falle la subida', async () => {
  const ctx = await h.setup()
  const id = await ctx.service.createPiece(h.pieceBody(['tiktok']))
  h.fakeNetwork([h.ttToken, h.mp4, [/inbox\/video\/init/, { status: 400, body: { error: { code: 'invalid_params', message: 'no' } } }]])
  await (await ctx.service.approve(id)).done
  assert.equal((await ctx.store.getPiece(id)).posts.tiktok.status, 'failed')
  assert.equal((await ctx.secretsOf('tiktok')).refreshToken, 'tt-refresh-nuevo')
})

test('6. nadie más que el administrador accede', async () => {
  const ctx = await h.setup()
  const calls = h.fakeNetwork([])
  const handler = createHandler(ctx.service, { findArticle: async () => null })
  const actions = [['GET', 'channels'], ['POST', 'connect'], ['POST', 'select'], ['POST', 'disconnect'], ['POST', 'check'], ['GET', 'draft'],
    ['POST', 'upload'], ['GET', 'pieces'], ['POST', 'pieces'], ['DELETE', 'pieces'], ['POST', 'approve'], ['POST', 'retry'], ['POST', 'verify']]
  for (const [httpMethod, action] of actions)
    for (const headers of [{}, { authorization: 'Bearer falso' }])
      assert.equal((await handler({ httpMethod, action, headers, body: '{}' })).statusCode, 401, `${httpMethod} ${action}`)
  // El callback es público, pero sin un state firmado y vigente no canjea nada.
  for (const state of [undefined, 'a.b', 'eyJwcm92aWRlciI6Im1ldGEifQ.AAAA']) {
    const r = await handler({ httpMethod: 'GET', action: 'callback', headers: {}, queryStringParameters: { code: 'x', state } })
    assert.match(r.headers.Location, /social=error/)
  }
  assert.equal(calls.length, 0)
})

test('6. ningún secreto sale en respuestas, base de datos, correos, registros ni errores', async (t) => {
  const logs = []
  for (const m of ['log', 'warn', 'error']) t.mock.method(console, m, (...a) => logs.push(a.join(' ')))
  const ctx = await h.setup()
  const handler = createHandler(ctx.service, { findArticle: async () => null })
  const event = (httpMethod, action, body = {}) => handler({ httpMethod, action, body: JSON.stringify(body), headers: { authorization: `Bearer ${signToken()}` } })
  // Redes que repiten el token en el mensaje de error.
  const echo = (r) => ({ status: 400, body: { error: { code: 190, message: `Token ${Object.values(h.SECRETS).map(s => Object.values(s)[0]).join(' ')} fb-token-secreto malo`, }, error_description: 'yt-refresh-secreto tt-refresh-viejo' } })
  h.fakeNetwork([h.mp4, [/./, echo]])
  const seen = []
  for (const channel of CHANNELS) seen.push((await event('POST', 'check', { channel })).body)
  const id = await ctx.service.createPiece(h.pieceBody(CHANNELS))
  await (await ctx.service.approve(id)).done
  seen.push((await event('GET', 'channels')).body, (await event('GET', 'pieces')).body, JSON.stringify(ctx.mails), logs.join('\n'))
  for (const c of CHANNELS) seen.push(JSON.stringify(await ctx.store.getChannel(c)))
  const all = seen.join('\n')
  assert.equal(ctx.mails.length, 5)
  // Cada mensaje solo conoce los secretos de su red; ninguno puede traer el suyo.
  assert.ok(!(await event('GET', 'channels')).body.includes('v1.'), 'ni siquiera cifrados')
  const pieces = JSON.parse((await event('GET', 'pieces')).body).pieces[0].posts
  for (const c of CHANNELS) assert.ok(!pieces[c].error.includes(Object.values(h.SECRETS[c])[0]), c)
  for (const s of ['meta-secreto', 'li-secreto', 'tt-secreto', 'g-secreto', process.env.SECRETS_KEY]) assert.ok(!all.includes(s), s)
})
