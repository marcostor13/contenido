// Publicadores, dudas en el paso final, confirmación, OAuth y utilidades.
const test = require('node:test')
const assert = require('node:assert/strict')
const h = require('./helpers')
const { tiktokChunks, linkedinCommentary } = require('../api/lib/social/publishers')
const { encrypt, decrypt, signState, verifyState } = require('../api/lib/social/crypto')
const { presign } = require('../api/lib/social/upload')
const { draftFromArticle, buildPiece } = require('../api/lib/social/pieces')

const go = async (channel, routes) => {
  const ctx = await h.setup()
  const id = await ctx.service.createPiece(h.pieceBody([channel]))
  const calls = h.fakeNetwork([h.mp4, h.ytToken, h.ytChannel, h.ttToken, ...routes])
  await (await ctx.service.approve(id)).done
  return { ...ctx, id, calls, post: (await ctx.store.getPiece(id)).posts[channel] }
}
const count = (calls, re) => calls.lines().filter(l => re.test(l)).length
const isFinish = (r) => JSON.parse(r.body).upload_phase === 'finish'
const reels = (finish) => [
  [/rupload\.facebook\.com/, { body: { success: true } }],
  [/video_reels/, (r) => (isFinish(r) ? finish() : { body: { video_id: '555', upload_url: 'https://rupload.facebook.com/video-upload/v27.0/555' } })],
]
const igRoutes = (publish) => [
  [/200\/media_publish/, publish], [/200\/media$/, { body: { id: 'c1' } }], [/\/c1\?fields/, { body: { status_code: 'FINISHED' } }],
]
const liRoutes = (post) => [
  [/initializeUpload/, { body: { value: { video: 'urn:li:video:1', uploadToken: '', uploadInstructions: [
    { uploadUrl: 'https://up.li/1', firstByte: 0, lastByte: 599 }, { uploadUrl: 'https://up.li/2', firstByte: 600, lastByte: 999 }] } } }],
  [/^PUT https:\/\/up\.li/, (r) => ({ headers: { etag: `"e${r.body.length}"` } })],
  [/finalizeUpload/, {}], [/rest\/videos\/urn/, { status: 403 }], [/^POST .*rest\/posts/, post],
]

test('Facebook: publica un reel y queda por confirmar', async () => {
  const { post, calls } = await go('facebook', reels(() => ({ body: { success: true } })))
  assert.equal(post.status, 'published')
  assert.equal(post.externalId, '555')
  assert.equal(post.verification.state, 'processing')
  assert.equal(calls.find(c => /rupload/.test(c.url)).headers.file_url, 'https://cdn.test/v.mp4')
})

test('Facebook: no envía el token a un servidor de subida ajeno', async () => {
  const { post, calls } = await go('facebook', [[/video_reels/, { body: { video_id: '1', upload_url: 'https://malo.test/x' } }]])
  assert.equal(post.status, 'failed')
  assert.equal(count(calls, /malo\.test/), 0)
})

test('Facebook: un corte al publicar no se repite; se resuelve con el id', async () => {
  let finishes = 0
  const { post } = await go('facebook', reels(() => { finishes++; return h.cut() }))
  assert.equal(finishes, 1)
  assert.equal(post.status, 'published')
  assert.equal(post.externalId, '555')
})

test('Instagram: reel sin carrusel', async () => {
  const { post, calls } = await go('instagram', igRoutes({ body: { id: 'm1' } }))
  assert.equal(post.externalId, 'm1')
  const media = JSON.parse(calls.find(c => /200\/media$/.test(c.url)).body)
  assert.equal(media.media_type, 'REELS')
  assert.equal(media.caption, 'texto ig\n\n#IA #Productividad')
})

for (const [name, r] of [['corte', () => h.cut()], ['HTTP 500', () => ({ status: 500 })], ['respuesta sin id', () => ({ body: {} })]]) {
  test(`Instagram: ${name} en el paso final → «no se sabe», sin repetir y con un correo`, async () => {
    const { post, calls, mails } = await go('instagram', igRoutes(r))
    assert.equal(count(calls, /media_publish/), 1)
    assert.equal(post.status, 'unconfirmed')
    assert.equal(mails.length, 1)
  })
}

test('un 429 en el paso final sí se reintenta: la red no publicó nada', async () => {
  let n = 0
  const { post } = await go('instagram', igRoutes(() => (++n < 3 ? { status: 429 } : { body: { id: 'm9' } })))
  assert.equal(n, 3)
  assert.equal(post.externalId, 'm9')
})

test('una caída antes del paso final se reintenta 3 veces y falla', async () => {
  const { post, calls } = await go('facebook', [[/video_reels/, { status: 503 }]])
  assert.equal(count(calls, /video_reels/), 3)
  assert.equal(post.status, 'failed')
})

test('LinkedIn: sube por partes y publica el video', async () => {
  const { post, calls } = await go('linkedin', liRoutes({ status: 201, headers: { 'x-restli-id': 'urn:li:share:9' } }))
  assert.equal(post.externalId, 'urn:li:share:9')
  assert.deepEqual(JSON.parse(calls.find(c => /finalizeUpload/.test(c.url)).body).finalizeUploadRequest.uploadedPartIds, ['e600', 'e400'])
  assert.equal(calls.find(c => /rest\/posts/.test(c.url)).headers['LinkedIn-Version'], '202611')
  assert.ok(!calls.find(c => /up\.li/.test(c.url)).headers.Authorization)
})

test('LinkedIn: escapa el texto y conserva los hashtags', () => {
  assert.equal(linkedinCommentary('a (b) #c', ['IA']), 'a \\(b\\) \\#c\n\n{hashtag|\\#|IA}')
})

test('TikTok: borrador, y los trozos cubren el archivo sin pasarse de los límites', async () => {
  const { post, calls } = await go('tiktok', [[/inbox\/video\/init/, { body: { data: { publish_id: 'v_inbox~1', upload_url: 'https://up.tt/1' }, error: { code: 'ok' } } }], [/^PUT https:\/\/up\.tt/, { status: 201 }]])
  assert.equal(post.externalId, 'v_inbox~1')
  assert.equal(calls.find(c => /up\.tt/.test(c.url)).headers['Content-Range'], 'bytes 0-999/1000')
  const MB = 1e6
  for (const size of [1, 5 * MB, 64 * MB, 64 * MB + 1, 95 * MB, 96 * MB, 299 * MB + 7]) {
    const c = tiktokChunks(size)
    assert.equal(c[0][0], 0)
    assert.equal(c.at(-1)[1], size - 1)
    c.forEach(([a], i) => i && assert.equal(a, c[i - 1][1] + 1))
    if (size > 64 * MB) {
      assert.ok(c.length > 1)
      assert.equal(c.length, Math.floor(size / (c[0][1] + 1)))
      c.forEach(([a, b], i) => assert.ok(b - a + 1 >= 5 * MB && b - a + 1 <= (i === c.length - 1 ? 128 : 64) * MB))
    }
  }
})

test('YouTube: no sube si la conexión es de otro canal', async () => {
  const ctx = await h.setup()
  await ctx.store.setChannel('youtube', { accountId: 'UC-otro' })
  const id = await ctx.service.createPiece(h.pieceBody(['youtube']))
  const calls = h.fakeNetwork([h.ytToken, h.ytChannel])
  await (await ctx.service.approve(id)).done
  assert.equal((await ctx.store.getPiece(id)).posts.youtube.status, 'failed')
  assert.equal(count(calls, /upload/), 0)
})

test('YouTube: tras un corte pregunta a la sesión si el video llegó', async () => {
  const routes = (answer) => [[/^POST .*upload\/youtube/, { headers: { location: 'https://up.yt/1' } }],
    [/^PUT https:\/\/up\.yt/, (r) => (r.headers['Content-Range'] ? answer : h.cut())]]
  assert.equal((await go('youtube', routes({ body: { id: 'vid7' } }))).post.externalId, 'vid7')
  assert.equal((await go('youtube', routes({ status: 308 }))).post.status, 'failed')
  assert.equal((await go('youtube', routes({ status: 500 }))).post.status, 'unconfirmed')
})

test('aprobar dos veces a la vez publica una sola vez', async () => {
  const ctx = await h.setup()
  const id = await ctx.service.createPiece(h.pieceBody(['instagram']))
  const calls = h.fakeNetwork(igRoutes({ body: { id: 'm1' } }))
  const r = await Promise.allSettled([ctx.service.approve(id), ctx.service.approve(id)])
  assert.deepEqual(r.map(x => x.status).sort(), ['fulfilled', 'rejected'])
  await r.find(x => x.value).value.done
  assert.equal(count(calls, /media_publish/), 1)
})

test('aprobar con una red sin conectar no publica en ninguna', async () => {
  const ctx = await h.setup({ channels: ['youtube'] })
  const id = await ctx.service.createPiece(h.pieceBody(['youtube', 'tiktok']))
  const calls = h.fakeNetwork([])
  await assert.rejects(ctx.service.approve(id), /Conecta antes: TikTok/)
  assert.equal(calls.length, 0)
})

// ——— confirmación ———
const verifyCase = async (channel, id, routes) => {
  const ctx = await h.setup()
  const p = await h.published(ctx, channel, id)
  h.fakeNetwork([h.ytToken, h.ttToken, ...routes])
  await ctx.service.verifyDue()
  return { ctx, p, post: await p.post() }
}
const tt = (data) => [[/status\/fetch/, { body: typeof data === 'string' ? data : { data, error: { code: 'ok' } } }]]
const fb = (status) => [[/\/555\?fields/, { body: { status, permalink_url: '/reel/555/' } }]]
for (const [name, channel, id, routes, state, url] of [
  ['Facebook publicado', 'facebook', '555', fb({ video_status: 'ready', publishing_phase: { status: 'complete', publish_status: 'published' } }), 'verified', 'https://www.facebook.com/reel/555/'],
  ['Facebook procesando', 'facebook', '555', fb({ video_status: 'processing', publishing_phase: { status: 'not_started' } }), 'processing'],
  ['Instagram con enlace', 'instagram', 'm1', [[/\/m1\?/, { body: { permalink: 'https://www.instagram.com/reel/x/' } }]], 'verified', 'https://www.instagram.com/reel/x/'],
  ['«no existe» de Meta es ambiguo', 'instagram', 'm1', [[/\/m1\?/, { status: 400, body: { error: { code: 100, message: 'no existe' } } }]], 'processing'],
  ['LinkedIn no deja leer', 'linkedin', 'urn:li:share:9', [[/rest\/posts/, { status: 403 }]], 'unverifiable'],
  ['TikTok en la bandeja', 'tiktok', 'v1', tt({ status: 'SEND_TO_USER_INBOX' }), 'limited'],
  ['TikTok pública (id int64)', 'tiktok', 'v1', tt('{"data":{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":[7512345678901234567]},"error":{"code":"ok"}}'), 'verified'],
  ['YouTube privado', 'youtube', 'v', [[/v3\/videos/, { body: { items: [{ status: { uploadStatus: 'processed', privacyStatus: 'private' } }] } }]], 'limited'],
  ['YouTube público', 'youtube', 'v', [[/v3\/videos/, { body: { items: [{ status: { uploadStatus: 'processed', privacyStatus: 'public' } }] } }]], 'verified', 'https://www.youtube.com/shorts/v'],
]) test(`confirmar: ${name} → ${state}`, async () => {
  const { post, ctx } = await verifyCase(channel, id, routes)
  assert.equal(post.verification.state, state)
  if (url) assert.equal(post.url, url)
  assert.equal(ctx.mails.length, 0)
})

test('confirmar: a las 24 h sin respuesta avisa una sola vez', async () => {
  const { ctx, p } = await verifyCase('facebook', '555', [[/./, { status: 503 }]])
  assert.equal((await p.post()).verification.state, 'processing')
  ctx.clock.t += 24 * 3600_000
  await ctx.service.verifyDue()
  await ctx.service.verifyDue()
  assert.equal((await p.post()).verification.state, 'unverifiable')
  assert.equal((await p.post()).status, 'published')
  assert.equal(ctx.mails.length, 1)
})

test('confirmar: lo ya confirmado no se vuelve a consultar ni cambia', async () => {
  const { ctx, p } = await verifyCase('instagram', 'm1', [[/\/m1\?/, { body: { permalink: 'https://www.instagram.com/reel/x/' } }]])
  const calls = h.fakeNetwork([[/./, { status: 401 }]])
  await ctx.service.verifyDue()
  assert.equal(calls.length, 0)
  assert.equal((await p.post()).verification.state, 'verified')
})

test('un reinicio a mitad de la publicación acaba en «no se sabe», con correo', async () => {
  const ctx = await h.setup()
  const id = await ctx.service.createPiece(h.pieceBody(['instagram']))
  await ctx.store.updatePost(id, 'instagram', {}, { status: 'publishing', attempts: 1, startedAt: new Date(ctx.clock.t) })
  await ctx.service.verifyDue()
  assert.equal((await ctx.store.getPiece(id)).posts.instagram.status, 'publishing')
  ctx.clock.t += 2 * 3600_000
  await ctx.service.verifyDue()
  assert.equal((await ctx.store.getPiece(id)).posts.instagram.status, 'unconfirmed')
  assert.equal(ctx.mails.length, 1)
})

test('TikTok: dos usos a la vez no gastan el mismo refresh token', async () => {
  const ctx = await h.setup()
  await h.published(ctx, 'tiktok', 'a'); await h.published(ctx, 'tiktok', 'b')
  let n = 0
  const used = []
  h.fakeNetwork([[/oauth\/token/, (r) => { used.push(new URLSearchParams(r.body).get('refresh_token')); return { body: { access_token: 'a', refresh_token: `r${++n}` } } }], ...tt({ status: 'PROCESSING_UPLOAD' })])
  await Promise.all([ctx.service.verifyDue(), ctx.service.verifyDue()])
  assert.equal(new Set(used).size, used.length)
  assert.ok(used.length >= 2)
})

// ——— OAuth y utilidades ———
const metaPages = (pages) => [[/oauth\/access_token/, { body: { access_token: 'u' } }], [/me\/accounts/, { body: { data: pages } }]]
const page = (id, ig) => ({ id, name: `P${id}`, access_token: `token-${id}`, ...(ig ? { instagram_business_account: { id: ig, username: `ig${ig}` } } : {}) })

test('Meta: una Página conecta Facebook e Instagram; con varias, se elige', async () => {
  const one = await h.setup({ channels: [] })
  h.fakeNetwork(metaPages([page('1', '9')]))
  await one.service.finishConnect('code', signState('meta'))
  assert.deepEqual(await one.secretsOf('instagram'), { token: 'token-1' })

  const many = await h.setup({ channels: [] })
  h.fakeNetwork(metaPages([page('1', '9'), page('2')]))
  assert.deepEqual(await many.service.finishConnect('code', signState('meta')), { choose: true })
  const list = await many.service.listChannels()
  assert.equal(list.find(c => c.channel === 'facebook').connected, false)
  assert.ok(!JSON.stringify(list).includes('token-'))
  await many.service.selectPage('2')
  assert.equal((await many.store.getChannel('facebook')).accountId, '2')
  assert.equal((await many.service.listChannels())[1].options, null)
  assert.equal(await many.store.getChannel('instagram'), null)
})

test('la dirección de autorización pide lo necesario', async () => {
  const { service } = await h.setup({ channels: [] })
  const u = new URL(service.connectUrl('youtube'))
  assert.equal(u.searchParams.get('access_type'), 'offline')
  assert.equal(u.searchParams.get('prompt'), 'consent')
  assert.equal(u.searchParams.get('redirect_uri'), 'https://api.test/api/social/callback')
  assert.equal(verifyState(u.searchParams.get('state')).provider, 'google')
})

test('state: vence a los 15 minutos y no se puede alterar', () => {
  const s = signState('meta', 0)
  assert.equal(verifyState(s, 14 * 60_000).provider, 'meta')
  assert.throws(() => verifyState(s, 16 * 60_000), /vencido/)
  assert.throws(() => verifyState('x' + s, 0), /inválido/)
})

test('cifrado: detecta cambios y no sirve para otra red', () => {
  const c = encrypt({ token: 'abc' }, 'facebook')
  assert.ok(!c.includes('abc'))
  assert.deepEqual(decrypt(c, 'facebook'), { token: 'abc' })
  assert.throws(() => decrypt(c, 'tiktok'))
  assert.throws(() => decrypt(c.slice(0, -2) + 'AA', 'facebook'))
})

test('subida firmada: coincide con el ejemplo oficial de AWS Signature V4', () => {
  const url = presign({ method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/test.txt', region: 'us-east-1', expires: 86400,
    accessKey: 'AKIAIOSFODNN7EXAMPLE', secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', now: new Date('2013-05-24T00:00:00Z') })
  assert.match(url, /X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404$/)
})

test('pieza: valida límites; un artículo da un borrador válido', () => {
  const bad = (patch, re) => assert.throws(() => buildPiece({ ...h.pieceBody(['youtube', 'linkedin']), ...patch }), re)
  bad({ channels: [] }, /al menos una red/)
  bad({ videoUrl: 'http://a.test/v.mp4' }, /https/)
  bad({ texts: { youtubeTitle: 'x'.repeat(101), linkedin: 'a' } }, /YouTube/)
  bad({ texts: { linkedin: 'x'.repeat(3001) } }, /LinkedIn/)
  const d = draftFromArticle({ title: 'Título', slug: 't', excerpt: 'Resumen', content: '**Hola**', tags: ['Inteligencia Artificial'] })
  assert.deepEqual(d.hashtags, ['InteligenciaArtificial'])
  assert.ok(buildPiece({ ...d, videoUrl: 'https://a.test/v.mp4', channels: ['youtube', 'facebook', 'instagram', 'linkedin', 'tiktok'] }))
})
