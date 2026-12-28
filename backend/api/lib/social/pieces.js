// Validación de una pieza y enlaces medibles.
const crypto = require('crypto')
const { withTags } = require('./publishers')

const CHANNELS = ['youtube', 'facebook', 'instagram', 'linkedin', 'tiktok']
const NAMES = { youtube: 'YouTube', facebook: 'Facebook', instagram: 'Instagram', linkedin: 'LinkedIn', tiktok: 'TikTok' }
const fail = (msg, status = 400) => { throw Object.assign(new Error(msg), { status }) }
const str = (v) => (typeof v === 'string' ? v.trim() : '')
const cleanTag = (t) => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9]/g, '')

// Enlace corto por pieza y red: cuenta el clic y lleva a tu página con UTM.
const shortUrl = (code, channel) => `${(process.env.API_PUBLIC_URL || '').replace(/\/$/, '')}/api/go/${code}/${channel}`
function trackedUrl(piece, channel) {
  const u = new URL(piece.ctaUrl)
  u.searchParams.set('utm_source', channel)
  u.searchParams.set('utm_medium', 'video')
  u.searchParams.set('utm_campaign', piece.code)
  return u.href
}
const FIELD_CHANNEL = { youtubeTitle: 'youtube', youtubeDescription: 'youtube' }

// extra: { ctaUrl, meta, seconds }, puestos por el servidor.
function buildPiece(body, now = new Date(), extra = {}) {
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
  const code = crypto.randomBytes(5).toString('hex')
  for (const k of Object.keys(texts)) texts[k] = texts[k].replaceAll('{enlace}', extra.ctaUrl ? shortUrl(code, FIELD_CHANNEL[k] || k) : '').trim()
  if (channels.includes('facebook') && extra.seconds > 90) fail('Facebook: los reels admiten hasta 90 segundos')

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
    title, videoUrl: video.href, hashtags, texts, code, ctaUrl: extra.ctaUrl || null, meta: extra.meta || null, videoId: extra.videoId || null, clicks: {}, createdAt: now,
    posts: Object.fromEntries(channels.map(c => [c, { status: 'pending', attempts: 0 }])),
  }
}

module.exports = { CHANNELS, NAMES, buildPiece, trackedUrl, fail }
