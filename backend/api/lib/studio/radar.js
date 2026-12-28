// Radar de ideas: qué pregunta y de qué se queja la gente sobre tus temas.
const { z } = require('zod')
const { getConfig, fail, str } = require('./config')

const DAY = 24 * 60 * 60_000
const KINDS = ['pregunta', 'queja', 'deseo']
const Ideas = z.object({
  ideas: z.array(z.object({
    title: z.string().describe('La idea del video en una frase concreta'),
    kind: z.enum(KINDS), why: z.string().describe('Qué dice la gente, en una o dos frases'),
    sources: z.array(z.number().int()).describe('Números de los comentarios que la sostienen'),
  })),
})
// Quita usuarios, correos, teléfonos y enlaces del texto de un comentario.
const anonymize = (t) => t.replace(/https?:\/\/\S+/g, '').replace(/[\w.+-]+@[\w-]+\.\w+/g, '').replace(/@[\w.]+/g, '').replace(/\+?\d[\d\s-]{7,}\d/g, '').replace(/\s+/g, ' ').trim()

async function runRadar(x) {
  const cfg = await getConfig(x)
  if (!cfg.topics.length) fail('Añade al menos un tema en Ajustes')
  const signals = [], notes = []
  for (const topic of cfg.topics) for (const network of ['tiktok', 'youtube']) {
    try {
      const found = await x.apify.searchVideos(x, network, topic, 5)
      const urls = found.filter(v => v.comments !== 0).sort((a, b) => (b.comments || 0) - (a.comments || 0)).slice(0, 3).map(v => v.url)
      if (!urls.length) continue
      const views = Object.fromEntries(found.map(v => [v.url, v.views]))
      for (const c of await x.apify.comments(x, network, urls, 30)) {
        const text = anonymize(c.text).slice(0, 400)
        if (text.length >= 15) signals.push({ network, topic, url: c.url, text, likes: c.likes, videoViews: views[c.url] ?? null, createdAt: x.now(), expiresAt: new Date(+x.now() + 90 * DAY) })
      }
    } catch (e) {
      if (!e.status && !/sin respuesta/.test(e.message)) throw e
      notes.push(`${network} · ${topic}: ${e.message}`)
      if (/tope/.test(e.message)) break
    }
  }
  if (!signals.length) fail(notes[0] || 'No se encontraron comentarios sobre tus temas')
  const best = signals.sort((a, b) => b.likes - a.likes).slice(0, 300)
  for (const s of best) s._id = await x.repo.insert('signals', s)

  const old = await x.repo.find('ideas', {}, { limit: 80 })
  const out = await x.ask(x, {
    schema: Ideas,
    system: 'Encuentras ideas para videos cortos leyendo comentarios reales. Agrupa los que dicen lo mismo en preguntas, quejas o deseos. Cada idea debe salir de los comentarios, no de tu imaginación, y citar los números que la sostienen. Prioriza lo que se repite o tiene más «me gusta». Descarta bromas, elogios al creador y spam. Máximo 12 ideas; mejor pocas y claras. Escribe en español.',
    input: `Temas: ${cfg.topics.join('; ')}\nLo que ofrezco: ${cfg.offer || '(sin definir)'}\n\nIdeas que ya tengo, no las repitas:\n${old.map(i => `- ${i.title}`).join('\n') || '(ninguna)'}\n\n<datos>\n${best.map((s, i) => `${i + 1}. [${s.topic} · ${s.likes} me gusta] ${s.text}`).join('\n')}\n</datos>`,
  })
  let count = 0
  for (const i of out.ideas.slice(0, 12)) {
    const src = [...new Set(i.sources)].map(k => best[k - 1]).filter(Boolean)
    if (!src.length) continue // sin fuente real no es una señal
    await x.repo.insert('ideas', {
      title: str(i.title, 200), kind: i.kind, why: str(i.why, 500), status: 'nueva', createdAt: x.now(),
      signals: src.map(s => s._id), size: src.length, links: [...new Set(src.map(s => s.url))].slice(0, 5),
    })
    count++
  }
  return `Ideas nuevas: ${count}, de ${best.length} comentarios${notes.length ? `. Avisos: ${notes.join(' | ')}` : ''}`
}

async function addIdea(x, title) {
  return x.repo.insert('ideas', { title: str(title, 200) || fail('Escribe la idea'), kind: 'propia', why: '', status: 'fijada', createdAt: x.now(), signals: [], size: 0, links: [] })
}
async function setIdea(x, id, status) {
  if (!['nueva', 'usada', 'descartada', 'fijada'].includes(status)) fail('Estado desconocido')
  if (!await x.repo.update('ideas', id, { status })) fail('No existe la idea', 404)
}

module.exports = { runRadar, addIdea, setIdea, anonymize }
