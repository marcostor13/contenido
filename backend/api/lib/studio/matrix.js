// Matriz de creadores: qué tienen en común los videos que superan la mediana de cada uno.
const crypto = require('crypto')
const { z } = require('zod')
const { getConfig, fail, str } = require('./config')

const MIN_VIDEOS = 8, OUTLIER = 1.5, PER_CREATOR = 5
const Matrix = z.object({
  videos: z.array(z.object({
    n: z.number().int(), hook: z.string().describe('Cómo abre, en tus palabras'), hookType: z.string().describe('Dos o tres palabras: pregunta, dato, error común…'),
    format: z.string(), structure: z.string().describe('Pasos del video'), closing: z.string(),
  })),
  patterns: z.array(z.object({ pattern: z.string(), how: z.string().describe('Cómo aplicarlo a un guion propio'), videos: z.array(z.number().int()) })),
})
function median(list) {
  const v = list.filter(Number.isFinite).sort((a, b) => a - b), m = v.length >> 1
  return !v.length ? null : v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2
}
const plainSubs = (t) => t.replace(/^WEBVTT.*$/m, '').split('\n').filter(l => l.trim() && !/-->|^\d+$/.test(l.trim())).join(' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()

async function transcriptOf(x, v) {
  if (v.transcript) return plainSubs(v.transcript)
  try {
    if (v.subtitlesUrl) return plainSubs(await x.fetchText(v.subtitlesUrl))
    if (v.media) return (await x.transcribeUrl(v.media)).map(w => w.text).join(' ')
  } catch (e) { console.warn('[matriz] sin transcripción:', e.message) }
  return ''
}

async function runMatrix(x) {
  const { creators } = await getConfig(x)
  if (!creators.length) fail('Añade 2 o 3 creadores de referencia en Ajustes')
  const top = [], notes = []
  for (const c of creators) {
    try {
      const all = (await x.apify.creatorVideos(x, c, 30)).filter(v => v.views > 0)
      const mid = median(all.map(v => v.views))
      if (all.length < MIN_VIDEOS) notes.push(`@${c.handle}: solo ${all.length} videos, el patrón es poco fiable`)
      top.push(...all.map(v => ({ ...v, creator: `@${c.handle}`, network: c.network, ratio: Math.round(10 * v.views / mid) / 10 }))
        .filter(v => v.ratio >= OUTLIER).sort((a, b) => b.ratio - a.ratio).slice(0, PER_CREATOR))
    } catch (e) {
      if (!e.status && !/sin respuesta/.test(e.message)) throw e
      notes.push(`@${c.handle}: ${e.message}`)
    }
  }
  if (!top.length) fail(notes.join(' | ') || 'Ningún video supera con claridad la mediana de su creador')
  for (const v of top) v.transcript = (await transcriptOf(x, v)).slice(0, 4000)

  const out = await x.ask(x, {
    schema: Matrix,
    system: 'Analizas por qué ciertos videos cortos superan lo habitual en su creador. Describe la estructura, nunca copies frases. Un patrón solo vale si aparece en dos o más videos. Si no hay transcripción, juzga solo con lo que se ve en el texto y dilo. Escribe en español.',
    input: `<datos>\n${top.map((v, i) => `${i + 1}. ${v.creator} · ${v.ratio}× su mediana · ${v.duration || '?'} s\nTexto: ${v.text.slice(0, 500)}\nTranscripción: ${v.transcript || '(no disponible)'}`).join('\n\n')}\n</datos>`,
  })
  const info = Object.fromEntries(out.videos.map(v => [v.n, v]))
  for (const [i, v] of top.entries()) {
    const a = info[i + 1] || {}
    await x.repo.upsert('reference_videos', crypto.createHash('sha256').update(v.url).digest('hex').slice(0, 24), {
      creator: v.creator, network: v.network, url: v.url, views: v.views, ratio: v.ratio, duration: v.duration, transcript: v.transcript, createdAt: x.now(),
      hook: str(a.hook, 400), hookType: str(a.hookType, 60), format: str(a.format, 120), structure: str(a.structure, 600), closing: str(a.closing, 300),
    })
  }
  const patterns = out.patterns.map(p => ({ pattern: str(p.pattern, 300), how: str(p.how, 400), n: new Set(p.videos.filter(k => top[k - 1])).size })).filter(p => p.n >= 2)
  await x.repo.upsert('config', 'matrix', { patterns, notes, at: x.now() })
  return `${patterns.length} patrones en ${top.length} videos destacados${notes.length ? `. Avisos: ${notes.join(' | ')}` : ''}`
}

module.exports = { runMatrix, median, plainSubs }
