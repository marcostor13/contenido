// Publicadores: solo video vertical MP4. Cada uno recibe (pieza, ctx) y devuelve
// { externalId, url? }. ctx = { accountId, withSecrets }. Todo lo anterior a `commit`
// se puede repetir sin duplicar; lo que pasa dentro de `commit`, no.
const {
  AuthError, PermanentError, DownError, TIKTOK, YOUTUBE,
  timing, sleep, txt, call, json, bearer, check, checkGraph, graphPost, graphGet, checkGoogle, checkTiktok, commit, download,
} = require('./http')
const { tiktokToken, googleToken, storedToken } = require('./tokens')

const tagLine = (tags) => tags.map(h => `#${h}`).join(' ')
const withTags = (text, tags) => [text, tagLine(tags)].filter(Boolean).join('\n\n')
const required = (id, what) => {
  if (!txt(id)) throw new PermanentError(`${what}: la red no devolvió el id`)
  return txt(id)
}

// ———————————————————————————————————————————————— Facebook (reel de la Página)
async function publishFacebook(p, ctx) {
  const token = await storedToken(ctx)
  const page = ctx.accountId
  const start = await graphPost(`${page}/video_reels`, { upload_phase: 'start', access_token: token }, 'Facebook (iniciar)')
  const id = required(start.video_id, 'Facebook (iniciar)')
  // El token va en una cabecera: solo se envía al servidor de subidas de Meta.
  const upload = new URL(txt(start.upload_url) || 'x:')
  if (upload.protocol !== 'https:' || upload.hostname !== 'rupload.facebook.com')
    throw new PermanentError('Facebook (subir): dirección de subida inesperada')
  checkGraph('Facebook (subir)', await call(upload.href, {
    method: 'POST', headers: { Authorization: `OAuth ${token}`, file_url: p.videoUrl }, timeout: 300_000,
  }))
  await commit('Facebook', id, () => graphPost(`${page}/video_reels`, {
    upload_phase: 'finish', video_id: id, video_state: 'PUBLISHED',
    title: p.title, description: withTags(p.texts.facebook, p.hashtags), access_token: token,
  }, 'Facebook (publicar)'))
  return { externalId: id }
}

// ———————————————————————————————————————————————— Instagram (reel)
async function publishInstagram(p, ctx) {
  const token = await storedToken(ctx)
  const container = required((await graphPost(`${ctx.accountId}/media`, {
    media_type: 'REELS', video_url: p.videoUrl, caption: withTags(p.texts.instagram, p.hashtags),
    share_to_feed: true, access_token: token,
  }, 'Instagram (preparar)')).id, 'Instagram (preparar)')

  const until = Date.now() + 10 * 60_000
  for (;;) {
    const r = await graphGet(`${container}?fields=status_code,status`, token, 'Instagram (estado)')
    if (r.status_code === 'FINISHED') break
    if (['ERROR', 'EXPIRED'].includes(r.status_code))
      throw new PermanentError(`Instagram no procesó el video: ${txt(r.status || r.status_code)}`)
    if (Date.now() > until) throw new PermanentError('Instagram tardó demasiado en procesar el video')
    await sleep(timing.pollMs)
  }
  return commit('Instagram', undefined, async () => {
    const r = await graphPost(`${ctx.accountId}/media_publish`, { creation_id: container, access_token: token }, 'Instagram (publicar)')
    if (!txt(r.id)) throw new DownError('no devolvió el id')
    return { externalId: txt(r.id) }
  })
}

// ———————————————————————————————————————————————— LinkedIn
const LINKEDIN = 'https://api.linkedin.com/rest'
const linkedinHeaders = (token) => ({
  ...bearer(token),
  'LinkedIn-Version': process.env.LINKEDIN_API_VERSION || '202611',
  'X-Restli-Protocol-Version': '2.0.0',
})
// `commentary` interpreta estos caracteres; los hashtags tienen su propia plantilla.
const escapeLinkedin = (s) => s.replace(/[\\|{}@[\]()<>#*_~]/g, c => `\\${c}`)
const linkedinCommentary = (text, tags) =>
  [escapeLinkedin(text), tags.map(t => `{hashtag|\\#|${escapeLinkedin(t)}}`).join(' ')].filter(Boolean).join('\n\n')

async function publishLinkedin(p, ctx) {
  const token = await storedToken(ctx)
  const author = ctx.accountId
  const headers = linkedinHeaders(token)
  const video = await download(p.videoUrl)
  const init = check('LinkedIn (iniciar)', await call(`${LINKEDIN}/videos?action=initializeUpload`, json('POST', {
    initializeUploadRequest: { owner: author, fileSizeBytes: video.length, uploadCaptions: false, uploadThumbnail: false },
  }, headers))).body.value || {}
  const urn = required(init.video, 'LinkedIn (iniciar)')
  const uploadedPartIds = []
  for (const part of init.uploadInstructions || []) {
    const r = check('LinkedIn (subir)', await call(part.uploadUrl, {
      method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, timeout: 300_000,
      body: video.subarray(Number(part.firstByte), Number(part.lastByte) + 1),
    }))
    uploadedPartIds.push((r.headers.get('etag') || '').replace(/^"|"$/g, ''))
  }
  check('LinkedIn (cerrar subida)', await call(`${LINKEDIN}/videos?action=finalizeUpload`, json('POST', {
    finalizeUploadRequest: { video: urn, uploadToken: init.uploadToken || '', uploadedPartIds },
  }, headers)))
  await linkedinWaitVideo(urn, headers)

  return commit('LinkedIn', undefined, async () => {
    const r = check('LinkedIn (publicar)', await call(`${LINKEDIN}/posts`, json('POST', {
      author,
      commentary: linkedinCommentary(p.texts.linkedin, p.hashtags),
      visibility: 'PUBLIC',
      distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
      content: { media: { id: urn, title: p.title.slice(0, 200) } },
      lifecycleState: 'PUBLISHED',
      isReshareDisabledByAuthor: false,
    }, headers)))
    const id = r.headers.get('x-restli-id') || txt(r.body.id)
    if (!id) throw new DownError('no devolvió el id')
    return { externalId: id, url: `https://www.linkedin.com/feed/update/${id}` }
  })
}

// Con permiso de perfil personal LinkedIn puede no dejar leer el video: entonces se sigue.
async function linkedinWaitVideo(urn, headers) {
  const until = Date.now() + 5 * 60_000
  while (Date.now() < until) {
    const r = await call(`${LINKEDIN}/videos/${encodeURIComponent(urn)}`, { headers })
    if (r.status >= 400 && r.status < 500 && r.status !== 429) return
    if (r.body.status === 'AVAILABLE') return
    if (r.body.status === 'PROCESSING_FAILED') throw new PermanentError('LinkedIn no pudo procesar el video')
    await sleep(timing.pollMs)
  }
}

// ———————————————————————————————————————————————— TikTok (borrador en la bandeja)
const MB = 1_000_000
// Hasta 64 MB va entero; si no, trozos de 32 MB y el último se lleva el resto.
function tiktokChunks(size, chunk = 32 * MB) {
  if (size <= 64 * MB) return [[0, size - 1]]
  const total = Math.floor(size / chunk)
  return Array.from({ length: total }, (_, i) => [i * chunk, i === total - 1 ? size - 1 : (i + 1) * chunk - 1])
}

async function publishTiktok(p, ctx) {
  const video = await download(p.videoUrl)
  const { token } = await tiktokToken(ctx)
  const chunks = tiktokChunks(video.length)
  const data = checkTiktok('TikTok (iniciar)', await call(`${TIKTOK}/post/publish/inbox/video/init/`, json('POST', {
    source_info: {
      source: 'FILE_UPLOAD', video_size: video.length,
      chunk_size: chunks[0][1] + 1, total_chunk_count: chunks.length,
    },
  }, bearer(token))))
  const id = required(data.publish_id, 'TikTok (iniciar)')
  for (const [i, [from, to]] of chunks.entries()) {
    const put = async () => check('TikTok (subir)', await call(txt(data.upload_url), {
      method: 'PUT', timeout: 300_000, body: video.subarray(from, to + 1),
      headers: { 'Content-Type': 'video/mp4', 'Content-Range': `bytes ${from}-${to}/${video.length}` },
    }), [])
    await (i === chunks.length - 1 ? commit('TikTok', id, put) : put())
  }
  return { externalId: id }
}

// ———————————————————————————————————————————————— YouTube (Short)
async function youtubeChannels(token) {
  const r = checkGoogle('YouTube (canal)', await call(`${YOUTUBE}/channels?part=id&mine=true`, { headers: bearer(token) }))
  return (r.body.items || []).map(i => txt(i.id))
}

async function publishYoutube(p, ctx) {
  const { token } = await googleToken(ctx)
  // Una cuenta de Google puede tener varios canales: nunca subir a otro.
  if (!(await youtubeChannels(token)).includes(ctx.accountId))
    throw new AuthError('YouTube: la conexión ya no es del canal configurado')
  const video = await download(p.videoUrl)
  const init = checkGoogle('YouTube (iniciar)', await call(
    'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
    json('POST', {
      snippet: {
        title: p.texts.youtubeTitle, description: withTags(p.texts.youtubeDescription, p.hashtags),
        tags: p.hashtags.slice(0, 10), categoryId: '28', defaultLanguage: 'es',
      },
      status: { privacyStatus: 'public', selfDeclaredMadeForKids: false },
    }, { ...bearer(token), 'X-Upload-Content-Type': 'video/mp4', 'X-Upload-Content-Length': String(video.length) })))
  const location = init.headers.get('location')
  if (!location) throw new PermanentError('YouTube (iniciar): no dio la dirección de subida')

  return commit('YouTube', undefined, async () => {
    let r
    try {
      r = checkGoogle('YouTube (subir)', await call(location, {
        method: 'PUT', headers: { ...bearer(token), 'Content-Type': 'video/mp4' }, body: video, timeout: 600_000,
      }))
    } catch (e) {
      if (!(e instanceof DownError)) throw e
      // La sesión de subida dice si el archivo llegó entero (2xx) o quedó a medias (308).
      r = await call(location, { method: 'PUT', headers: { ...bearer(token), 'Content-Range': `bytes */${video.length}` } })
      if (r.status === 308) throw new PermanentError('YouTube: la subida se cortó a medias y no se publicó')
      checkGoogle('YouTube (subir)', r)
    }
    const id = txt(r.body.id)
    if (!id) throw new DownError('no devolvió el id')
    return { externalId: id, url: `https://www.youtube.com/shorts/${id}` }
  })
}

const PUBLISHERS = {
  youtube: publishYoutube, facebook: publishFacebook, instagram: publishInstagram,
  linkedin: publishLinkedin, tiktok: publishTiktok,
}

// Hasta 3 intentos, y solo si el fallo fue pasajero y anterior al paso final.
async function publish(channel, piece, ctx) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await PUBLISHERS[channel](piece, ctx)
    } catch (e) {
      if (!(e instanceof DownError) || attempt === 3) throw e
      await sleep(timing.retryMs * 4 ** (attempt - 1))
    }
  }
}

module.exports = {
  publish, PUBLISHERS, tiktokChunks, linkedinCommentary, linkedinHeaders, youtubeChannels, withTags, LINKEDIN,
}
