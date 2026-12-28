// Radar, matriz, guiones, resultados y reglas, con Claude y Apify simulados.
const test = require('node:test')
const assert = require('node:assert/strict')
const h = require('./helpers')
const { memoryRepo } = require('../api/lib/repo')
const { createStudio } = require('../api/lib/studio')
const { saveConfig, getConfig } = require('../api/lib/studio/config')
const { problems, maxSimilarity, amounts } = require('../api/lib/studio/quality')
const { compare } = require('../api/lib/studio/learn')
const { anonymize } = require('../api/lib/studio/radar')
const { trackedUrl } = require('../api/lib/social/pieces')
const { createGo } = require('../api/social')

const W = (n, w = 'palabra') => Array.from({ length: n }, (_, i) => `${w}${i}`).join(' ')
const goodScript = (o = {}) => ({
  title: 'Título', hook: 'Tu cliente escribe y nadie responde', body: W(90), closing: 'Sígueme para más', screen: ['uno'], hookType: 'error', format: 'cámara', topic: 'ventas', hashtags: ['ventas'],
  texts: { facebook: 'fb {enlace}', instagram: 'ig', linkedin: 'li', tiktok: 'tt', youtubeTitle: 'yt', youtubeDescription: 'desc {enlace}' }, ...o,
})
function studio(over = {}) {
  const mails = [], asked = [], clock = { t: Date.parse('2026-12-28T12:10:00Z') } // lunes 7:10 en Lima
  const s = createStudio({ repo: memoryRepo(), store: h.memoryStore(), mail: async (a) => { mails.push(a) }, now: () => new Date(clock.t), ...over, ask: async (_x, q) => { asked.push(q); return over.ask(q, asked.length) } })
  return { ...s, mails, asked, clock }
}
const last = async (s) => (await s.x.repo.find('jobs', {}, { limit: 1 }))[0]

test('radar: cada idea enlaza a sus fuentes, sin datos de quien comentó', async () => {
  const s = studio({
    apify: {
      searchVideos: async (_x, n) => (n === 'tiktok' ? [{ url: 'https://t/1', comments: 9, views: 100 }] : Promise.reject(Object.assign(new Error('Apify caído'), { status: 400 }))),
      comments: async () => [{ url: 'https://t/1', text: '@ana ¿cómo respondo mensajes de noche? ana@x.com 999 888 777', likes: 3 }, { url: 'https://t/1', text: 'ok', likes: 9 }],
    },
    ask: () => ({ ideas: [{ title: 'Responder de noche', kind: 'pregunta', why: 'x', sources: [1, 1, 99] }, { title: 'Inventada', kind: 'deseo', why: 'x', sources: [42] }] }),
  })
  await saveConfig(s.x, { topics: ['ventas'] })
  await s.x.enqueue('radar'); await s.jobs.idle()
  const ideas = await s.x.repo.find('ideas')
  assert.deepEqual(ideas.map(i => [i.title, i.size, i.links]), [['Responder de noche', 1, ['https://t/1']]])
  const [sig] = await s.x.repo.find('signals')
  assert.doesNotMatch(JSON.stringify(sig), /ana|999/)
  assert.equal(Math.round((sig.expiresAt - sig.createdAt) / 86400_000), 90)
  assert.match((await last(s)).message, /Ideas nuevas: 1.*Apify caído/)
  assert.equal(anonymize('mira https://a.b/c @yo'), 'mira')
})

test('radar: sin temas falla con un mensaje claro, y no se encola dos veces', async () => {
  const s = studio({ ask: () => ({}) })
  await Promise.all([s.x.enqueue('radar'), s.jobs.idle()])
  await s.jobs.idle()
  assert.match((await last(s)).message, /Añade al menos un tema/)
})

test('matriz: compara con la mediana de cada creador y descarta patrones de un solo video', async () => {
  const s = studio({
    apify: { creatorVideos: async () => [...Array(9).fill(100), 1000, 400].map((views, i) => ({ url: `https://t/${i}`, text: `v${i}`, views, transcript: '1\n00:00 --> 00:01\nhola mundo' })) },
    ask: () => ({ videos: [{ n: 1, hook: 'h', hookType: 't', format: 'f', structure: 's', closing: 'c' }], patterns: [{ pattern: 'bueno', how: 'x', videos: [1, 2] }, { pattern: 'ruido', how: 'x', videos: [1, 77] }] }),
  })
  await saveConfig(s.x, { creators: [{ network: 'tiktok', handle: '@alguien' }] })
  await s.x.enqueue('matrix'); await s.jobs.idle()
  assert.equal((await last(s)).status, 'done')
  assert.deepEqual((await s.x.repo.get('config', 'matrix')).patterns.map(p => p.pattern), ['bueno'])
  const vids = await s.x.repo.find('reference_videos', {}, { sort: { ratio: -1 } })
  assert.deepEqual(vids.map(v => v.ratio), [10, 4])
  assert.equal(vids[0].transcript, 'hola mundo')
  assert.equal((await getConfig(s.x)).topics.length, 0) // la matriz no pisa la configuración
})

test('guion: se corrige hasta cumplir las reglas y marca la idea como usada', async () => {
  const s = studio({ ask: (_q, n) => (n === 1 ? goodScript({ closing: 'Solo S/ 500 y ganas 80%' }) : goodScript()) })
  const id = await s.x.repo.insert('ideas', { title: 'i', signals: [], status: 'nueva' })
  await s.x.enqueue('script', id, { note: 'corto' }); await s.jobs.idle()
  assert.equal(s.asked.length, 2)
  assert.match(s.asked[1].input, /precio 500[\s\S]*porcentaje 80/)
  assert.equal((await s.x.repo.get('ideas', id)).status, 'usada')
  assert.equal((await s.x.repo.find('scripts')).length, 1)
})

test('guion: si no cumple en 3 intentos no se guarda', async () => {
  const s = studio({ ask: () => goodScript({ body: 'corto' }) })
  const id = await s.x.repo.insert('ideas', { title: 'i', signals: [], status: 'nueva' })
  await s.x.enqueue('script', id); await s.jobs.idle()
  assert.equal((await last(s)).status, 'error')
  assert.equal((await s.x.repo.find('scripts')).length, 0)
  assert.equal((await s.x.repo.get('ideas', id)).status, 'nueva')
})

test('reglas: precios, porcentajes, frases prohibidas y parecido', () => {
  const cfg = { prices: ['Plan S/ 1,600'], banned: ['hazte rico'], offer: '' }
  assert.deepEqual(problems(goodScript({ closing: 'Cuesta S/1600 al mes' }), { cfg }), [])
  assert.deepEqual(amounts('S/ 1,600.50 y 20 soles y 3 pasos'), ['1600.5', '20'])
  assert.match(problems(goodScript({ closing: 'HÁZTE rico' }), { cfg }).join(), /prohibida/)
  assert.deepEqual(problems(goodScript({ closing: 'el 30 % responde' }), { cfg, sources: 'dicen que 30%' }), [])
  const copied = `${W(400, 'otra')} Tu cliente escribe y nadie responde ${W(90)} ${W(400, 'mas')}`
  assert.ok(maxSimilarity(`Tu cliente escribe y nadie responde ${W(90)}`, copied) > 0.5, 'copia dentro de un video largo')
  assert.match(problems(goodScript(), { cfg, transcripts: [copied] }).join(), /se parece/i)
})

test('resultados: compara a la misma edad y pone ventas por encima de vistas', () => {
  const p = (id, m, o = {}) => ({ _id: id, title: id, posts: { youtube: { metrics: m } }, clicks: {}, ...o })
  const r = compare([
    p('viral', { h24: { views: 900 }, d7: { views: 9000 } }), p('normal', { h24: { views: 100 }, d7: { views: 1000 } }),
    p('nuevo', { h24: { views: 200 } }), p('vende', { d7: { views: 500 } }, { outcome: { leads: 1, sales: 1 } }),
  ])
  assert.deepEqual(r.map(v => v.id), ['vende', 'viral', 'normal', 'nuevo'])
  assert.equal(r.find(v => v.id === 'nuevo').networks[0].tag, 'h24')
  assert.equal(r.find(v => v.id === 'nuevo').ratio, 1)
})

test('informe: con menos de 5 piezas todo es hipótesis, y llega al guion siguiente', async () => {
  const s = studio({ ask: () => ({ summary: 's', worked: [], failed: [], lessons: [{ text: 'Abre con error', evidence: 'e', pieces: [1, 2] }, { text: 'sin prueba', evidence: 'e', pieces: [50] }] }) })
  for (const v of [10, 20]) await s.x.store.insertPiece({ title: 't', createdAt: new Date(), posts: { youtube: { status: 'published', metrics: { h24: { views: v } } } } })
  await s.x.enqueue('report'); await s.jobs.idle()
  const l = await s.x.repo.find('lessons')
  assert.deepEqual(l.map(v => [v.text, v.n, v.hypothesis]), [['Abre con error', 2, true]])
  assert.match(await require('../api/lib/studio/learn').lessonsForPrompt(s.x), /Hipótesis.*\n- Abre con error/)
})

test('corrida semanal: solo a su hora, una vez, y solo si está activada', async () => {
  const s = studio({ ask: () => ({}) })
  await s.weekly(); assert.equal((await s.x.repo.find('jobs')).length, 0)
  await saveConfig(s.x, { weekly: true, weekday: 1, hour: 7, topics: ['a'] })
  await s.weekly(); await s.weekly(); await s.jobs.idle()
  assert.deepEqual((await s.x.repo.find('jobs')).map(j => j.type).sort(), ['radar', 'report'])
})

test('un reinicio deja el trabajo como fallido y el video se puede reintentar', async () => {
  const s = studio({ ask: () => ({}) })
  const v = await s.x.repo.insert('videos', { status: 'working' })
  await s.x.repo.insert('jobs', { type: 'render', ref: v, status: 'running', createdAt: new Date() })
  await s.jobs.recover(); await s.jobs.idle()
  assert.equal((await s.x.repo.get('videos', v)).status, 'error')
})

test('Apify: suma el costo, respeta el tope del mes y avisa una sola vez', async () => {
  const s = studio({ ask: () => ({}) })
  process.env.APIFY_TOKEN = 'apify-secreto'
  await saveConfig(s.x, { apifyMonthlyUsd: 1.2 })
  const calls = h.fakeNetwork([
    [/POST .*tiktok-scraper\/runs/, { body: { data: { id: 'r', status: 'RUNNING' } } }],
    [/actor-runs\/r/, { body: { data: { id: 'r', status: 'SUCCEEDED', defaultDatasetId: 'd', usageTotalUsd: 0.1, chargedEventCounts: { item: 200 }, pricingInfo: { pricingPerEvent: { actorChargeEvents: { item: { eventPriceUsd: 0.006 } } } } } } }],
    [/datasets\/d\/items/, { body: [{ webVideoUrl: 'https://www.tiktok.com/@a/video/1', playCount: 5, commentCount: 2, text: 'x' }, { error: 'no' }] }],
  ])
  const v = await s.x.apify.searchVideos(s.x, 'tiktok', 'ventas', 5)
  assert.deepEqual([v.length, v[0].views], [1, 5])
  assert.match(calls.lines()[0], /maxTotalChargeUsd=1.00/)
  assert.doesNotMatch(calls.lines().join(), /secreto/)
  assert.ok(Math.abs((await s.x.repo.get('usage', 'apify:2026-12')).usd - 1.2) < 1e-9)
  for (let i = 0; i < 2; i++) await assert.rejects(s.x.apify.searchVideos(s.x, 'tiktok', 'v', 5), /tope de Apify/)
  assert.equal(calls.length, 3)
  assert.equal(s.mails.length, 1)
})

test('Claude: pide JSON con esquema, respeta el tope y explica una clave mala', async () => {
  process.env.ANTHROPIC_API_KEY = 'sk-ant-secreta'
  const { z } = require('zod'), claude = require('../api/lib/studio/claude')
  const x = { repo: memoryRepo(), now: () => new Date() }
  await saveConfig(x, { claudeDailyCalls: 3 })
  let stop = 'end_turn', status = 200
  const calls = h.fakeNetwork([[/v1\/messages/, () => (status === 200
    ? { headers: { 'content-type': 'application/json' }, body: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [{ type: 'text', text: '{"a":"hola"}' }], stop_reason: stop, usage: { input_tokens: 1, output_tokens: 1 } } }
    : { status, headers: { 'content-type': 'application/json' }, body: { type: 'error', error: { type: 'authentication_error', message: 'invalid sk-ant-secreta' } } })]])
  const q = { system: 's', input: 'i', schema: z.object({ a: z.string() }) }
  assert.deepEqual(await claude.ask(x, q), { a: 'hola' })
  const sent = JSON.parse(calls[0].body)
  assert.equal(sent.output_config.format.type, 'json_schema')
  assert.equal(sent.fallbacks, 'default')
  stop = 'refusal'
  await assert.rejects(claude.ask(x, q), /no quiso/)
  status = 401
  await assert.rejects(claude.ask(x, q), (e) => /rechazó la clave/.test(e.message) && !/secreta/.test(e.message))
  await assert.rejects(claude.ask(x, q), /tope de 3/)
  assert.equal(calls.length, 3)
})

test('enlace medible: cuenta el clic y lleva UTM; un destino ajeno no se puede forzar', async () => {
  const ctx = await h.setup({ pieceExtra: async () => ({ ctaUrl: 'https://mi.web/p?x=1', seconds: 40 }) })
  const body = h.pieceBody(['facebook']); body.texts.facebook = 'Entra: {enlace}'
  const p = await ctx.store.getPiece(await ctx.service.createPiece(body))
  assert.match(p.texts.facebook, new RegExp(`^Entra: https://api.test/api/go/${p.code}/facebook$`))
  const go = createGo(ctx.store)
  assert.equal(await go(p.code, 'facebook'), `https://mi.web/p?x=1&utm_source=facebook&utm_medium=video&utm_campaign=${p.code}`)
  assert.equal((await ctx.store.getPiece(p._id)).clicks.facebook, 1)
  assert.equal(await go(p.code, 'youtube'), null)
  assert.equal(await go('../../etc', 'facebook'), null)
  assert.ok(trackedUrl(p, 'facebook').startsWith('https://mi.web/'))
})

test('Facebook no acepta reels de más de 90 s', async () => {
  const ctx = await h.setup({ pieceExtra: async () => ({ seconds: 95 }) })
  await assert.rejects(ctx.service.createPiece(h.pieceBody(['facebook'])), /90 segundos/)
  await ctx.service.createPiece(h.pieceBody(['youtube']))
})

test('métricas: mide a las 24 h una sola vez; sin permiso extra guarda lo básico', async () => {
  const ctx = await h.setup()
  const p = await h.published(ctx, 'instagram', '77')
  const calls = h.fakeNetwork([
    [/77\?fields=like_count/, { body: { like_count: 4, comments_count: 1 } }],
    [/77\/insights\?metric=views/, { body: { data: [{ name: 'views', values: [{ value: 50 }] }, { name: 'ig_reels_avg_watch_time', values: [{ value: 8500 }] }] } }],
    [/77\/insights\?metric=saved/, { status: 400, body: { error: { code: 10, message: 'sin permiso' } } }],
  ])
  await ctx.service.metricsDue(); assert.equal(calls.length, 0)
  ctx.clock.t += 25 * 3600_000
  await ctx.service.metricsDue(); await ctx.service.metricsDue()
  assert.equal(calls.length, 3)
  const { at, ...m } = (await p.post()).metrics.h24
  assert.deepEqual(m, { views: 50, likes: 4, comments: 1, avgWatch: 8.5 })
})

test('resultados a mano: contactos, ventas y vistas de redes sin métricas', async () => {
  const ctx = await h.setup()
  const p = await h.published(ctx, 'linkedin', 'x')
  await ctx.service.setResults(p.id, { leads: '3', sales: '', views: { linkedin: '120', tiktok: '9' } })
  assert.equal((await p.post()).metrics.h24.views, 120)
  assert.deepEqual((await ctx.store.getPiece(p.id)).outcome, { leads: 3, sales: 0 })
  await assert.rejects(ctx.service.setResults(p.id, { leads: -1 }), /enteros/)
})
