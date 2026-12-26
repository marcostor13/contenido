// Validación de una pieza y borrador a partir de un artículo.
const { toLinkedIn } = require('../linkedin')
const { withTags } = require('./publishers')

const CHANNELS = ['youtube', 'facebook', 'instagram', 'linkedin', 'tiktok']
const NAMES = { youtube: 'YouTube', facebook: 'Facebook', instagram: 'Instagram', linkedin: 'LinkedIn', tiktok: 'TikTok' }
const fail = (msg, status = 400) => { throw Object.assign(new Error(msg), { status }) }
const str = (v) => (typeof v === 'string' ? v.trim() : '')
const cleanTag = (t) => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9]/g, '')

function buildPiece(body, now = new Date()) {
  const channels = CHANNELS.filter(c => Array.isArray(body.channels) && body.channels.includes(c))
  if (!channels.length) fail('Elige al menos una red')
  const title = str(body.title).slice(0, 200) || fail('Falta el título')
  let video
  try { video = new URL(str(body.videoUrl)) } catch { fail('El enlace del video no es válido') }
  if (video.protocol !== 'https:' || video.username) fail('El enlace del video debe ser https y público')
  const hashtags = [...new Set((Array.isArray(body.hashtags) ? body.hashtags : []).map(cleanTag).filter(Boolean))].slice(0, 15)
  const t = body.texts || {}
  const texts = Object.fromEntries(['facebook', 'instagram', 'linkedin', 'youtubeTitle', 'youtubeDescription', 'tiktok'].map(k => [k, str(t[k])]))
  texts.youtubeTitle ||= title

  const limit = (channel, field, value, max) => {
    if (channels.includes(channel) && value.length > max) fail(`${NAMES[channel]}: ${field} tiene ${value.length} caracteres y el máximo es ${max}`)
  }
  limit('youtube', 'el título', texts.youtubeTitle, 100)
  if (channels.includes('youtube') && /[<>]/.test(texts.youtubeTitle + texts.youtubeDescription)) fail('YouTube: no admite los signos < y >')
  if (channels.includes('youtube') && Buffer.byteLength(withTags(texts.youtubeDescription, hashtags)) > 5000) fail('YouTube: la descripción pasa de 5000 bytes')
  limit('instagram', 'el texto con hashtags', withTags(texts.instagram, hashtags), 2200)
  limit('linkedin', 'el texto con hashtags', withTags(texts.linkedin, hashtags), 3000)
  for (const c of ['facebook', 'instagram', 'linkedin']) if (channels.includes(c) && !texts[c]) fail(`Falta el texto de ${NAMES[c]}`)

  return {
    title, videoUrl: video.href, hashtags, texts, articleSlug: str(body.articleSlug) || null, createdAt: now,
    posts: Object.fromEntries(channels.map(c => [c, { status: 'pending', attempts: 0 }])),
  }
}

function draftFromArticle(a) {
  const short = str(a.excerpt) || a.title
  return {
    title: a.title, articleSlug: a.slug, hashtags: (a.tags || []).map(cleanTag).filter(Boolean),
    videoScript: a.videoScript || null,
    texts: {
      facebook: `${a.title}\n\n${short}`, instagram: `${a.title}\n\n${short}`,
      linkedin: toLinkedIn({ ...a, tags: [] }),
      youtubeTitle: a.title.replace(/[<>]/g, '').slice(0, 100), youtubeDescription: short.replace(/[<>]/g, ''),
      tiktok: `${a.title}\n\n${short}`,
    },
  }
}

module.exports = { CHANNELS, NAMES, buildPiece, draftFromArticle, fail }
