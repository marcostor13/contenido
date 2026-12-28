// Comprobaciones. SOLO LECTURAS: nada de este archivo publica, edita ni borra.
const {
  AuthError, TIKTOK, YOUTUBE, txt, call, json, form, bearer, failIfDown, check,
  graphGet, checkGoogle, checkTiktok,
} = require('./http')
const { env, tiktokToken, googleToken, storedToken } = require('./tokens')
const { linkedinHeaders, youtubeChannels, LINKEDIN } = require('./publishers')

const day = (unix) => new Date(Number(unix) * 1000).toISOString().slice(0, 10)

// ———————————————————————————————————————————————— conexión → { missing, notes }
async function checkMeta(channel, ctx) {
  const name = channel === 'facebook' ? 'Facebook' : 'Instagram'
  const token = await storedToken(ctx)
  const out = { missing: [], notes: [] }
  const d = (await graphGet(`debug_token?input_token=${encodeURIComponent(token)}`,
    `${env('META_APP_ID')}|${env('META_APP_SECRET')}`, `${name} (permisos)`)).data
  if (!d?.is_valid) throw new AuthError(`${name}: el token venció, vuelve a conectar`)
  const needed = channel === 'facebook'
    ? ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts']
    : ['instagram_basic', 'instagram_content_publish', 'pages_read_engagement']
  for (const p of needed) if (!(d.scopes || []).includes(p)) out.missing.push(`Permiso de Meta ${p}`)
  const forMetrics = channel === 'facebook' ? 'read_insights' : 'instagram_manage_insights'
  if (!(d.scopes || []).includes(forMetrics)) out.notes.push(`Sin el permiso ${forMetrics} no habrá vistas ni retención en Resultados`)
  if (Number(d.expires_at) > 0) out.notes.push(`El acceso vence el ${day(d.expires_at)}`)
  if (out.missing.length) return out
  try {
    await graphGet(channel === 'facebook' ? `${ctx.accountId}?fields=name`
      : `${ctx.accountId}/content_publishing_limit?fields=quota_usage`, token, `${name} (cuenta)`)
  } catch (e) {
    if (e.code === 100) throw new AuthError(`${name}: la cuenta no existe o la conexión no puede verla`)
    throw e
  }
  return out
}

async function checkLinkedin(ctx) {
  const token = await storedToken(ctx)
  const r = check('LinkedIn (app)', await call('https://www.linkedin.com/oauth/v2/introspectToken', form({
    client_id: env('LINKEDIN_CLIENT_ID'), client_secret: env('LINKEDIN_CLIENT_SECRET'), token,
  })), [400, 401, 403])
  if (r.body.active !== true) throw new AuthError('LinkedIn: el token venció, vuelve a conectar')
  const out = { missing: [], notes: ['LinkedIn no deja confirmar lo publicado en un perfil personal: ábrelo para comprobarlo'] }
  if (!txt(r.body.scope).split(/[\s,]+/).includes('w_member_social'))
    out.missing.push('Producto «Share on LinkedIn» (permiso w_member_social)')
  if (Number(r.body.expires_at) > 0) out.notes.push(`El acceso vence el ${day(r.body.expires_at)}: habrá que volver a conectar`)
  return out
}

async function checkTiktokConnection(ctx) {
  const { scopes } = await tiktokToken(ctx)
  return {
    missing: scopes.includes('video.upload') ? [] : ['Permiso de TikTok video.upload'],
    notes: ['El video llega como borrador: complétalo y publícalo desde la app de TikTok'],
  }
}

async function checkYoutube(ctx) {
  const { token, scopes } = await googleToken(ctx)
  const base = 'https://www.googleapis.com/auth/youtube'
  const out = { missing: [], notes: [] }
  if (![base, `${base}.upload`, `${base}.force-ssl`].some(x => scopes.includes(x)))
    out.missing.push('Permiso de YouTube para subir videos (youtube.upload)')
  if (!(await youtubeChannels(token)).includes(ctx.accountId)) out.missing.push('La conexión no es del canal configurado')
  return out
}

const checkConnection = (channel, ctx) => ({
  facebook: () => checkMeta(channel, ctx), instagram: () => checkMeta(channel, ctx),
  linkedin: () => checkLinkedin(ctx), tiktok: () => checkTiktokConnection(ctx), youtube: () => checkYoutube(ctx),
})[channel]()

// ———————————————————————————————————————————————— publicación → { state, detail, url? }
// state: processing | verified | limited | unverifiable | rejected
const result = (state, detail, url) => ({ state, detail, ...(url ? { url } : {}) })
const verified = (url) => result('verified', 'La red confirma que está publicada', url)

async function verifyFacebook(id, ctx) {
  const token = await storedToken(ctx)
  const b = await graphGet(`${id}?fields=status,permalink_url`, token, 'Facebook (confirmar)')
  const s = b.status || {}
  const phases = [s.uploading_phase, s.processing_phase, s.publishing_phase].filter(Boolean)
  const broken = phases.find(p => p.status === 'error')
  if (broken || ['error', 'upload_failed', 'expired'].includes(s.video_status)) {
    const why = txt(broken?.error?.message || broken?.errors?.[0]?.message) || txt(s.video_status) || 'sin motivo'
    return result('rejected', `Facebook rechazó el video: ${why}`)
  }
  const published = txt(s.publishing_phase?.publish_status)
  if (published === 'published') {
    const link = txt(b.permalink_url)
    return verified(link && new URL(link, 'https://www.facebook.com').href)
  }
  if (published === 'draft') return result('limited', 'Facebook la dejó como borrador')
  return result('processing', 'Facebook está procesando el video')
}

async function verifyInstagram(id, ctx) {
  const b = await graphGet(`${id}?fields=permalink`, await storedToken(ctx), 'Instagram (confirmar)')
  return b.permalink ? verified(txt(b.permalink)) : result('processing', 'Instagram todavía no da el enlace')
}

async function verifyLinkedin(id, ctx) {
  const r = await call(`${LINKEDIN}/posts/${encodeURIComponent(id)}`, { headers: linkedinHeaders(await storedToken(ctx)) })
  failIfDown('LinkedIn', r)
  if (r.status === 401) throw new AuthError('LinkedIn: el token venció, vuelve a conectar')
  if (r.status === 404) return result('processing', 'LinkedIn todavía no muestra la publicación')
  if (r.status >= 400) return result('unverifiable', 'LinkedIn no deja leerla con este permiso: ábrela para comprobarla')
  return r.body.lifecycleState === 'PUBLISHED' ? verified() : result('processing', 'LinkedIn la está procesando')
}

async function verifyTiktok(id, ctx) {
  const { token } = await tiktokToken(ctx)
  const r = await call(`${TIKTOK}/post/publish/status/fetch/`, json('POST', { publish_id: id }, bearer(token)))
  const d = checkTiktok('TikTok (confirmar)', r)
  if (d.status === 'FAILED') return result('rejected', `TikTok rechazó el video: ${txt(d.fail_reason) || 'sin motivo'}`)
  if (d.status === 'SEND_TO_USER_INBOX') return result('limited', 'Está en tu bandeja de TikTok: ábrela y publícalo')
  if (d.status !== 'PUBLISH_COMPLETE') return result('processing', 'TikTok está procesando el video')
  // Solo hay id si es pública. Se lee del texto: es int64 y JSON.parse le cambiaría dígitos.
  // (El nombre del campo está mal escrito en la propia API.)
  return /"publicaly_available_post_id"\s*:\s*\[\s*"?\d+/.test(r.text)
    ? verified() : result('processing', 'Publicada; TikTok la está moderando o no es pública')
}

async function verifyYoutube(id, ctx) {
  const { token } = await googleToken(ctx)
  const r = checkGoogle('YouTube (confirmar)', await call(
    `${YOUTUBE}/videos?part=status&id=${encodeURIComponent(id)}`, { headers: bearer(token) }))
  const s = r.body.items?.[0]?.status
  if (!s) return result('processing', 'YouTube todavía no muestra el video')
  if (['rejected', 'failed', 'deleted'].includes(s.uploadStatus))
    return result('rejected', `YouTube descartó el video: ${txt(s.rejectionReason) || txt(s.failureReason) || s.uploadStatus}`)
  if (s.uploadStatus !== 'processed') return result('processing', 'YouTube está procesando el video')
  if (s.privacyStatus !== 'public') return result('limited', `YouTube lo tiene como «${txt(s.privacyStatus)}»: cámbialo en YouTube Studio`)
  return verified(`https://www.youtube.com/shorts/${id}`)
}

const VERIFIERS = {
  facebook: verifyFacebook, instagram: verifyInstagram, linkedin: verifyLinkedin, tiktok: verifyTiktok, youtube: verifyYoutube,
}
const verifyPost = (channel, id, ctx) => VERIFIERS[channel](id, ctx)

module.exports = { checkConnection, verifyPost }
