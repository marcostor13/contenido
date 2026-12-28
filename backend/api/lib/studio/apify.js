// Lectura de contenido público con Apify, con tope mensual de gasto.
// Los campos cambian entre versiones de cada actor: por eso se leen con alternativas.
const { call, json, bearer, sleep, timing, errText } = require('../social/http')
const { getConfig, lima, fail } = require('./config')

const API = 'https://api.apify.com/v2'
const RUN_MAX_USD = 1 // tope de una sola corrida
const ACTORS = {
  tiktok: 'clockworks~tiktok-scraper', tiktokComments: 'clockworks~tiktok-comments-scraper',
  youtube: 'streamers~youtube-scraper', youtubeComments: 'streamers~youtube-comments-scraper',
  instagram: 'apify~instagram-reel-scraper',
}
const n = (...v) => { for (const x of v) if (x != null && x !== '' && Number.isFinite(Number(x))) return Number(x); return null }
const s = (...v) => v.find(x => typeof x === 'string' && x.trim())?.trim() || ''
const https = (u) => (/^https:\/\//.test(u || '') ? u : '')

// Lo cobrado: uso de plataforma más eventos o resultados, según el modelo de precio del actor.
function costOf(run, items) {
  const p = run.pricingInfo || {}
  const events = p.pricingPerEvent?.actorChargeEvents || {}
  const charged = Object.entries(run.chargedEventCounts || {}).reduce((t, [k, c]) => t + c * (Number(events[k]?.eventPriceUsd) || 0), 0)
  const perItem = p.pricingModel === 'PRICE_PER_DATASET_ITEM' ? items * (Number(p.pricePerUnitUsd) || 0) : 0
  return Math.max(Number(run.usageTotalUsd) || 0, charged + perItem)
}

async function runActor(x, actor, input, maxItems) {
  const token = process.env.APIFY_TOKEN || fail('Falta APIFY_TOKEN en el servidor')
  const cap = (await getConfig(x)).apifyMonthlyUsd
  const key = `apify:${lima(x.now()).month}`
  const spent = (await x.repo.get('usage', key))?.usd || 0
  if (cap - spent < 0.01) {
    if (await x.repo.inc('usage', key, 'alerts', 1) === 1)
      await x.mail('Radar detenido: tope de gasto de Apify', `Este mes se gastaron US$${spent.toFixed(2)} de US$${cap}. Puedes subir el tope en Ajustes.`)
    fail(`Se llegó al tope de Apify de este mes (US$${cap})`)
  }
  const limit = Math.min(RUN_MAX_USD, cap - spent).toFixed(2)
  const ok = (r) => {
    if (r.status === 401 || r.status === 403) fail(`Apify: ${errText(r.body)}`)
    if (r.status >= 400) fail(`Apify (${actor}): ${errText(r.body)}`)
    return r.body.data ?? r.body
  }
  let run = ok(await call(`${API}/acts/${ACTORS[actor]}/runs?maxTotalChargeUsd=${limit}&maxItems=${maxItems}&timeout=600`, json('POST', input, bearer(token))))
  const until = Date.now() + 12 * 60_000
  while (['READY', 'RUNNING', 'TIMING-OUT', 'ABORTING'].includes(run.status)) {
    if (Date.now() > until) break
    await sleep(timing.pollMs)
    // Una lectura fallida no debe perder una corrida que ya cuesta dinero.
    try { run = ok(await call(`${API}/actor-runs/${run.id}`, { headers: bearer(token) })) } catch (e) { if (e.status) throw e }
  }
  const items = run.defaultDatasetId
    ? ok(await call(`${API}/datasets/${run.defaultDatasetId}/items?clean=true&format=json&limit=${maxItems}`, { headers: bearer(token) })) : []
  await x.repo.inc('usage', key, 'usd', costOf(run, items.length))
  if (!items.length && run.status !== 'SUCCEEDED') fail(`Apify (${actor}) terminó sin resultados: ${run.status}`)
  return Array.isArray(items) ? items.filter(i => i && !i.error) : []
}

// ——— forma común: { url, text, views, likes, comments, date, duration, subtitles, media }
const MAP = {
  tiktok: (i) => ({
    url: https(s(i.webVideoUrl, i.url)), text: s(i.text, i.desc), views: n(i.playCount, i.stats?.playCount), likes: n(i.diggCount), comments: n(i.commentCount),
    date: s(i.createTimeISO), duration: n(i.videoMeta?.duration), media: https(s(i.mediaUrls?.[0], i.videoMeta?.downloadAddr)),
    subtitlesUrl: https((i.videoMeta?.subtitleLinks || []).find(l => /^(es|spa)/i.test(l.language || ''))?.downloadLink || i.videoMeta?.subtitleLinks?.[0]?.downloadLink),
  }),
  youtube: (i) => ({
    url: https(s(i.url)), text: s(i.title, i.text), views: n(i.viewCount), likes: n(i.likes), comments: n(i.commentsCount), date: s(i.date),
    duration: clock(i.duration), transcript: s(i.subtitles?.[0]?.plaintext, i.subtitles?.[0]?.srt),
  }),
  instagram: (i) => ({
    url: https(s(i.url)), text: s(i.caption), views: n(i.videoPlayCount, i.videoViewCount), likes: n(i.likesCount), comments: n(i.commentsCount),
    date: s(i.timestamp), duration: n(i.videoDuration), media: https(s(i.videoUrl)), transcript: s(i.transcript),
  }),
}
function clock(v) {
  if (typeof v === 'number') return v
  return typeof v === 'string' && /^\d+(:\d+)+$/.test(v) ? v.split(':').reduce((t, p) => t * 60 + Number(p), 0) : null
}
const videos = (network, items) => items.map(MAP[network]).filter(v => v.url)

const searchVideos = async (x, network, topic, limit) => videos(network, network === 'tiktok'
  ? await runActor(x, 'tiktok', { searchQueries: [topic], resultsPerPage: limit, shouldDownloadVideos: false, shouldDownloadCovers: false }, limit)
  : await runActor(x, 'youtube', { searchQueries: [topic], maxResults: limit, maxResultsShorts: limit, maxResultStreams: 0 }, limit * 2))

const creatorVideos = async (x, { network, handle }, limit) => videos(network, await ({
  tiktok: () => runActor(x, 'tiktok', { profiles: [handle], resultsPerPage: limit, shouldDownloadSubtitles: true, shouldDownloadVideos: false }, limit),
  youtube: () => runActor(x, 'youtube', { startUrls: [{ url: `https://www.youtube.com/@${handle}/shorts` }], maxResults: 0, maxResultsShorts: limit, maxResultStreams: 0, downloadSubtitles: true, subtitlesFormat: 'plaintext' }, limit),
  instagram: () => runActor(x, 'instagram', { username: [handle], resultsLimit: limit }, limit),
})[network]())

// Solo el texto y los me gusta: nunca quién lo escribió.
async function comments(x, network, urls, perVideo) {
  const max = perVideo * urls.length
  const items = network === 'tiktok'
    ? await runActor(x, 'tiktokComments', { postURLs: urls, commentsPerPost: perVideo, maxRepliesPerComment: 0 }, max)
    : await runActor(x, 'youtubeComments', { startUrls: urls.map(url => ({ url })), maxComments: perVideo }, max)
  return items.map(i => ({ url: https(s(i.videoWebUrl, i.pageUrl, i.url)) || urls[0], text: s(i.text, i.comment), likes: n(i.diggCount, i.voteCount) || 0 })).filter(c => c.text)
}

module.exports = { searchVideos, creatorVideos, comments, costOf }
