// El servidor HTTP: sesión obligatoria, archivos y límites.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const realFetch = global.fetch
const h = require('./helpers')
process.env.MEDIA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'media-api-'))
const { createApp } = require('../app')
const { memoryRepo } = require('../api/lib/repo')
const { createStudio } = require('../api/lib/studio')
const studioApi = require('../api/studio')
const media = require('../api/lib/studio/media')
const { signToken } = require('../api/lib/auth')

test('API', async (t) => {
  const s = createStudio({ repo: memoryRepo(), store: h.memoryStore(), mail: async () => {}, ask: async () => ({}) })
  const app = createApp({ auth: async () => ({ body: '{}' }), social: async () => ({ body: '{}' }), studio: studioApi.createHandler(s.x), go: async (c) => (c === 'si' ? 'https://destino.test/' : null) })
  const server = app.listen(0)
  t.after(() => { server.close(); fs.rmSync(process.env.MEDIA_DIR, { recursive: true, force: true }) })
  const url = `http://127.0.0.1:${server.address().port}/api`
  const auth = { Authorization: `Bearer ${signToken()}`, 'Content-Type': 'application/json' }
  const post = (p, body, headers = auth) => realFetch(`${url}/studio/${p}`, { method: 'POST', headers, body: JSON.stringify(body) })

  for (const [m, p] of [['GET', 'state'], ['POST', 'config'], ['GET', 'videos'], ['PUT', 'chunk/x?offset=0']])
    assert.equal((await realFetch(`${url}/studio/${p}`, { method: m })).status, 401, p)
  assert.equal((await realFetch(`${url}/studio/constructor`, { headers: auth })).status, 404)

  assert.equal((await post('config', { creators: [{ network: 'tiktok', handle: 'https://x' }] })).status, 400)
  assert.equal((await post('config', { ctaUrl: 'javascript:alert(1)' })).status, 400)
  assert.deepEqual((await (await post('config', { topics: [' a ', 'a', ''], hour: 99 })).json()).config.topics, ['a'])
  const state = await (await realFetch(`${url}/studio/state`, { headers: auth })).json()
  assert.equal(state.config.hour, 23)

  const up = await (await post('upload', { size: 6 })).json()
  const put = (o, b) => realFetch(`${url}/studio/chunk/${up.id}?offset=${o}`, { method: 'PUT', headers: { Authorization: auth.Authorization, 'Content-Type': 'application/octet-stream' }, body: b })
  assert.deepEqual(await (await put(0, 'abc')).json(), { size: 3 })
  assert.deepEqual(await (await put(3, 'def')).json(), { size: 6 })
  assert.equal((await post('upload', { size: 5e12 })).status, 400)

  const name = media.create('mp4')
  fs.writeFileSync(media.file(name), '0123456789')
  const r = await realFetch(`${url}/media/${name}`, { headers: { Range: 'bytes=2-4' } })
  assert.deepEqual([r.status, await r.text(), r.headers.get('content-type')], [206, '234', 'video/mp4'])
  const raw = (await s.x.repo.get('videos', up.id)).raw
  assert.equal((await realFetch(`${url}/media/${raw}`)).status, 404) // lo grabado no es público
  assert.equal((await realFetch(`${url}/media/..%2f..%2fetc%2fpasswd`)).status, 404)
  assert.equal((await realFetch(`${url}/go/si/x`, { redirect: 'manual' })).headers.get('location'), 'https://destino.test/')
  assert.equal((await realFetch(`${url}/go/no/x`)).status, 404)
})
