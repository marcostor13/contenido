// Edición del video grabado: subir → transcribir → proponer cortes → renderizar.
// El resultado siempre espera tu revisión; nada pasa solo a publicarse.
const fsp = require('fs/promises')
const path = require('path')
const { z } = require('zod')
const { fail, str } = require('./config')
const { spoken } = require('./quality')
const { removedSet, keepSegments, lengthOf, mapTime, keptWords } = require('./cuts')
const { getStyle, buildAss, proposeStyle, saveStyle } = require('./styles')

const MAX_SECONDS = 600
const Edit = z.object({
  remove: z.array(z.object({ from: z.number().int(), to: z.number().int(), reason: z.string() })).describe('Tramos a quitar, por número de palabra, ambos incluidos'),
  labels: z.array(z.object({ word: z.number().int(), text: z.string() })).describe('Rótulos: palabra en la que aparecen y texto'),
  fixes: z.array(z.object({ word: z.number().int(), text: z.string() })).describe('Palabras mal transcritas y su corrección'),
})

async function startUpload(x, { scriptId, size, kind, styleId }) {
  if (scriptId && !await x.repo.get('scripts', scriptId)) fail('No existe el guion', 404)
  const raw = await x.media.reserve(size)
  const id = await x.repo.insert('videos', { kind: kind === 'reference' ? 'reference' : 'own', scriptId: scriptId || null, styleId: styleId || null, status: 'uploading', raw, size, createdAt: x.now() })
  return { id, chunk: x.media.CHUNK }
}

async function appendChunk(x, id, offset, stream) {
  const v = await x.repo.get('videos', id)
  if (v?.status !== 'uploading') fail('Esa subida ya no está abierta', 409)
  if (!Number.isInteger(offset) || offset < 0) fail('Trozo inválido')
  return x.media.append(v.raw, offset, stream, v.size)
}

async function finishUpload(x, id) {
  const v = await x.repo.get('videos', id)
  if (v?.status !== 'uploading') fail('Esa subida ya no está abierta', 409)
  if (await x.media.size(v.raw) !== v.size) fail('El video no se subió completo', 409)
  const raw = await x.media.rename(v.raw, 'src')
  await x.repo.update('videos', id, { raw, status: 'queued', step: 'En cola' })
  await x.enqueue(v.kind === 'reference' ? 'style' : 'analyze', id)
}

const step = (x, id, text) => x.repo.update('videos', id, { status: 'working', step: text, error: null })

async function analyze(x, id) {
  const v = await x.repo.get('videos', id) || fail('No existe el video', 404)
  await step(x, id, 'Transcribiendo')
  const input = x.media.file(v.raw)
  const info = await x.ffmpeg.probe(input)
  if (!info.audio) fail('El video no tiene sonido')
  if (info.duration > MAX_SECONDS) fail('El video dura más de 10 minutos')
  const { words, silences } = await x.tmpDir(async (d) => {
    const audio = path.join(d, 'a.mp3')
    await x.ffmpeg.extractAudio(input, audio)
    return { words: await x.transcribe(audio), silences: await x.ffmpeg.silences(audio) }
  })
  if (!words.length) fail('No se entendió ninguna palabra en el video')
  await step(x, id, 'Claude propone los cortes')
  const script = v.scriptId && await x.repo.get('scripts', v.scriptId)
  const p = await x.ask(x, {
    schema: Edit, effort: 'high',
    system: 'Editas videos hablados a cámara. Recibes la transcripción con cada palabra numerada. Propón quitar solo: tomas repetidas (deja la última completa y buena), frases a medias, muletillas claras, y lo dicho antes de empezar o después de terminar («¿ya graba?», «corta»). No quites contenido ni reordenes. Ante la duda, no quites. Los silencios ya se cortan aparte. Propón entre 2 y 6 rótulos de hasta 5 palabras en los momentos clave. Corrige solo errores evidentes de transcripción (nombres propios, tildes), sin cambiar lo que se dijo.',
    input: `${script ? `Guion previsto:\n${spoken(script)}\nEn pantalla: ${script.screen.join(' | ')}\n\n` : ''}<datos>\n${words.map((w, i) => `${i}:${w.text}`).join(' ')}\n</datos>`,
  })
  for (const f of p.fixes) if (words[f.word] && str(f.text, 60)) words[f.word].text = str(f.text, 60)
  await x.repo.update('videos', id, {
    duration: info.duration, hdr: info.hdr, words, silences: silences.map(([a, b]) => [a, Math.min(b, info.duration)]),
    removed: [...removedSet(p.remove, words.length)].sort((a, b) => a - b), reasons: p.remove.slice(0, 30).map(r => str(r.reason, 160)),
    labels: cleanLabels(p.labels, words.length),
  })
  return render(x, id)
}

const cleanLabels = (labels, total) => (Array.isArray(labels) ? labels : [])
  .map(l => ({ word: Number(l?.word), text: str(l?.text, 60) }))
  .filter(l => Number.isInteger(l.word) && l.word >= 0 && l.word < total && l.text).sort((a, b) => a.word - b.word).slice(0, 12)

async function render(x, id) {
  const v = await x.repo.get('videos', id) || fail('No existe el video', 404)
  await step(x, id, 'Editando')
  const style = await getStyle(x, v.styleId)
  const removed = new Set(v.removed)
  const segments = keepSegments({ words: v.words, removed, silences: v.silences, duration: v.duration, maxSilence: style.maxSilence })
  if (lengthOf(segments) < 3) fail('Con esos cortes no queda video')
  const labels = v.labels.filter(l => !removed.has(l.word)).map(l => ({ text: l.text, start: mapTime(segments, v.words[l.word].start) }))
  const out = x.media.create('mp4')
  try {
    await x.tmpDir(async (d) => {
      await fsp.writeFile(path.join(d, 's.ass'), buildAss(keptWords(v.words, removed, segments), labels, style))
      await x.ffmpeg.render({ input: x.media.file(v.raw), output: x.media.file(out), segments, assFile: 's.ass', cwd: d, hdr: v.hdr })
    })
  } catch (e) { await x.media.remove(out); throw e }
  const old = v.out
  await x.repo.update('videos', id, { status: 'ready', step: null, error: null, out, outSeconds: lengthOf(segments), outBytes: await x.media.size(out) })
  if (old && !await usedBy(x, old)) await x.media.remove(old)
  return `Video listo: ${Math.round(lengthOf(segments))} s de ${Math.round(v.duration)} s grabados`
}

// Tus correcciones: textos, palabras quitadas, rótulos y estilo. Vuelve a renderizar.
async function saveEdit(x, b) {
  const v = await x.repo.get('videos', b.id) || fail('No existe el video', 404)
  if (!v.words) fail('El video todavía no se ha analizado', 409)
  const patch = {}
  if (Array.isArray(b.texts)) {
    if (b.texts.length !== v.words.length) fail('La transcripción cambió: recarga la página', 409)
    patch.words = v.words.map((w, i) => ({ ...w, text: str(b.texts[i], 60) || w.text }))
  }
  if (Array.isArray(b.removed)) patch.removed = [...new Set(b.removed)].filter(i => Number.isInteger(i) && i >= 0 && i < v.words.length).sort((a, c) => a - c)
  if (Array.isArray(b.labels)) patch.labels = cleanLabels(b.labels, v.words.length)
  if ('styleId' in b) patch.styleId = b.styleId && await x.repo.get('styles', b.styleId) ? b.styleId : null
  if (!await x.repo.update('videos', b.id, { ...patch, status: 'queued', step: 'En cola', error: null }, { status: ['ready', 'error'] })) fail('El video se está procesando: espera a que termine', 409)
  await x.enqueue('render', b.id)
}

async function retry(x, id) {
  const v = await x.repo.get('videos', id) || fail('No existe el video', 404)
  if (!await x.repo.update('videos', id, { status: 'queued', step: 'En cola', error: null }, { status: 'error' })) fail('Ese video no falló', 409)
  await x.enqueue(v.kind === 'reference' ? 'style' : v.words ? 'render' : 'analyze', id)
}

async function styleFrom(x, id) {
  const v = await x.repo.get('videos', id) || fail('No existe el video', 404)
  await step(x, id, 'Analizando el estilo')
  const input = x.media.file(v.raw)
  const { duration } = await x.ffmpeg.probe(input)
  const frames = []
  for (let i = 0; i < 8; i++) { const f = await x.ffmpeg.frame(input, (duration * (i + 0.5)) / 8); if (f.length) frames.push(f) }
  if (!frames.length) fail('No se pudo leer el video')
  const s = await proposeStyle(x, frames, duration)
  await saveStyle(x, s)
  await removeVideo(x, id, true) // solo hacía falta para esto
  return `Estilo creado: ${s.name}`
}

const usedBy = async (x, out, statuses = ['pending', 'publishing', 'failed', 'unconfirmed']) =>
  (await x.store.listPieces(500)).some(p => p.videoUrl === x.media.url(out) && Object.values(p.posts).some(s => statuses.includes(s.status)))

async function removeVideo(x, id, force) {
  const v = await x.repo.get('videos', id) || fail('No existe el video', 404)
  if (!force && ['queued', 'working'].includes(v.status)) fail('El video se está procesando: espera a que termine', 409)
  if (v.out && await usedBy(x, v.out, ['pending', 'publishing'])) fail('Una pieza sin publicar usa este video: elimínala antes', 409)
  await x.repo.remove('videos', { _id: id })
  await x.media.remove(v.raw)
  await x.media.remove(v.out)
}

// Texto y redes para la pieza, a partir del guion del video.
async function draft(x, id) {
  const v = await x.repo.get('videos', id)
  if (v?.status !== 'ready') fail('El video todavía no está listo', 409)
  const s = v.scriptId && await x.repo.get('scripts', v.scriptId)
  return { videoId: id, videoUrl: x.media.url(v.out), title: s?.title || '', hashtags: s?.hashtags || [], texts: s?.texts || {} }
}

// Cada noche: subidas abandonadas y archivos que ya nadie usa.
async function cleanup(x) {
  const old = +x.now() - 24 * 60 * 60_000
  for (const v of await x.repo.find('videos', { status: 'uploading' })) if (+new Date(v.createdAt) < old) await removeVideo(x, v._id)
  const used = new Set((await x.repo.find('videos', {}, { limit: 5000 })).flatMap(v => [v.raw, v.out]))
  for (const p of await x.store.listPieces(5000)) used.add(p.videoUrl.split('/').pop())
  for (const name of await fsp.readdir(x.media.dir())) {
    if (!x.media.NAME.test(name) || used.has(name)) continue
    if (+(await fsp.stat(x.media.file(name))).mtime < old) await x.media.remove(name)
  }
}

module.exports = { cleanup, startUpload, appendChunk, finishUpload, analyze, render, saveEdit, retry, styleFrom, removeVideo, draft }
