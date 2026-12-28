// Métricas de una publicación. SOLO LECTURAS. Lo básico es obligatorio; lo que pide un
// permiso extra se omite si falla. LinkedIn personal y TikTok no dan métricas: a mano.
const { YOUTUBE, AuthError, PermanentError, call, bearer, graphGet, checkGoogle } = require('./http')
const { googleToken, storedToken } = require('./tokens')

const n = (v) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined)
const soft = async (fn) => { try { return await fn() } catch (e) { if (e instanceof AuthError || e instanceof PermanentError) return {}; throw e } }
const metric = (body, name) => { const m = (body.data || []).find(d => d.name === name); return n(m?.values?.[0]?.value ?? m?.total_value?.value) }

async function facebook(id, ctx) {
  const token = await storedToken(ctx)
  const b = await graphGet(`${id}?fields=likes.limit(0).summary(true),comments.limit(0).summary(true)`, token, 'Facebook (métricas)')
  const i = await soft(() => graphGet(`${id}/video_insights?metric=blue_reels_play_count,post_video_avg_time_watched`, token, 'Facebook (métricas)'))
  const ms = metric(i, 'post_video_avg_time_watched')
  return { views: metric(i, 'blue_reels_play_count'), likes: n(b.likes?.summary?.total_count), comments: n(b.comments?.summary?.total_count), avgWatch: ms == null ? undefined : ms / 1000 }
}

async function instagram(id, ctx) {
  const token = await storedToken(ctx)
  const b = await graphGet(`${id}?fields=like_count,comments_count`, token, 'Instagram (métricas)')
  const i = await soft(() => graphGet(`${id}/insights?metric=views,reach,ig_reels_avg_watch_time`, token, 'Instagram (métricas)'))
  const s = await soft(() => graphGet(`${id}/insights?metric=saved,shares`, token, 'Instagram (métricas)'))
  const ms = metric(i, 'ig_reels_avg_watch_time')
  return { views: metric(i, 'views'), reach: metric(i, 'reach'), saves: metric(s, 'saved'), shares: metric(s, 'shares'), likes: n(b.like_count), comments: n(b.comments_count), avgWatch: ms == null ? undefined : ms / 1000 }
}

async function youtube(id, ctx) {
  const { token } = await googleToken(ctx)
  const r = checkGoogle('YouTube (métricas)', await call(`${YOUTUBE}/videos?part=statistics&id=${encodeURIComponent(id)}`, { headers: bearer(token) }))
  const s = r.body.items?.[0]?.statistics
  if (!s) throw new PermanentError('YouTube no muestra el video')
  const day = (d) => d.toISOString().slice(0, 10)
  const q = new URLSearchParams({ ids: 'channel==MINE', startDate: day(new Date(Date.now() - 45 * 86400_000)), endDate: day(new Date()), metrics: 'averageViewDuration,averageViewPercentage', filters: `video==${id}` })
  const a = await soft(async () => checkGoogle('YouTube Analytics', await call(`https://youtubeanalytics.googleapis.com/v2/reports?${q}`, { headers: bearer(token) })).body)
  return { views: n(s.viewCount), likes: n(s.likeCount), comments: n(s.commentCount), avgWatch: n(a.rows?.[0]?.[0]), retention: n(a.rows?.[0]?.[1]) }
}

const READERS = { facebook, instagram, youtube }
async function readMetrics(channel, id, ctx) {
  const m = await READERS[channel](id, ctx)
  return Object.fromEntries(Object.entries(m).filter(([, v]) => v !== undefined))
}

// Edad de la publicación → medición que toca: a las 24 h, 7 y 28 días.
const H = 60 * 60_000, D = 24 * H
const WINDOWS = [['h24', D, 3 * D], ['d7', 7 * D, 14 * D], ['d28', 28 * D, 45 * D]]
const dueTag = (age) => WINDOWS.find(([, a, b]) => age >= a && age < b)?.[0] || null
const nearestTag = (age) => (age < 3 * D ? 'h24' : age < 14 * D ? 'd7' : 'd28')

module.exports = { READERS, readMetrics, dueTag, nearestTag }
