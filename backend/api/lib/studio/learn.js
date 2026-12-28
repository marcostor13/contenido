// Resultados y aprendizaje: qué superó tu mediana, y qué usar en el guion siguiente.
const { z } = require('zod')
const { fail, str } = require('./config')
const { READERS } = require('../social/insights')

const MIN_SAMPLE = 5 // con menos piezas, un aprendizaje es una hipótesis
const TAGS = ['d7', 'h24', 'd28'] // solo se comparan piezas medidas a la misma edad
const median = (v) => { const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }

function compare(pieces) {
  const at = (p, ch, tag) => p.posts[ch]?.metrics?.[tag]?.views
  const medians = {}
  for (const p of pieces) for (const ch of Object.keys(p.posts)) for (const tag of TAGS) {
    const v = at(p, ch, tag)
    if (Number.isFinite(v)) ((medians[ch] ||= {})[tag] ||= []).push(v)
  }
  return pieces.map(p => {
    const networks = []
    for (const ch of Object.keys(p.posts)) {
      const tag = TAGS.find(t => Number.isFinite(at(p, ch, t)) && medians[ch][t].length >= 2) || TAGS.find(t => Number.isFinite(at(p, ch, t)))
      if (!tag) continue
      const all = medians[ch][tag], mid = median(all), m = p.posts[ch].metrics[tag]
      networks.push({ channel: ch, tag, ...m, median: mid, ratio: all.length >= 2 && mid > 0 ? Math.round(100 * m.views / mid) / 100 : null })
    }
    const ratios = networks.map(n => n.ratio).filter(r => r != null)
    const ratio = ratios.length ? Math.round(100 * ratios.reduce((a, b) => a + b, 0) / ratios.length) / 100 : null
    const live = Object.entries(p.posts).filter(([, s]) => s.status === 'published')
    const notes = live.filter(([, s]) => s.metricsError).map(([ch, s]) => `${ch}: ${s.metricsError}`)
    const manual = live.map(([ch]) => ch).filter(ch => !READERS[ch])
    const clicks = Object.values(p.clicks || {}).reduce((a, b) => a + b, 0)
    const leads = p.outcome?.leads || 0, sales = p.outcome?.sales || 0
    // Ventas y contactos pesan más que cualquier cantidad normal de vistas.
    return { manual, notes, id: p._id, title: p.title, createdAt: p.createdAt, meta: p.meta || {}, networks, ratio, clicks, leads, sales, score: Math.round(10 * (sales * 100 + leads * 10 + clicks * 0.5 + (ratio || 0))) / 10 }
  }).sort((a, b) => b.score - a.score)
}

const Report = z.object({
  summary: z.string(), worked: z.array(z.string()), failed: z.array(z.string()),
  lessons: z.array(z.object({ text: z.string().describe('Qué hacer o evitar en el próximo guion'), evidence: z.string(), pieces: z.array(z.number().int()) })),
})

async function runReport(x) {
  const rows = compare(await x.store.listPieces(200)).filter(r => r.networks.length || r.leads || r.sales || r.clicks).slice(0, 60)
  if (!rows.length) fail('Todavía no hay resultados que comparar')
  const old = await x.repo.find('lessons', {}, { limit: 40 })
  const r = await x.ask(x, {
    schema: Report, effort: 'high',
    system: `Analizas los resultados de videos cortos propios. Prioriza ventas y contactos sobre vistas. Compara gancho, formato, duración, tema y estilo. No confundas casualidad con causa: con menos de ${MIN_SAMPLE} piezas, habla de hipótesis. No inventes datos que no estén en la tabla. Escribe en español, breve y accionable. Máximo 4 aprendizajes nuevos.`,
    input: `ratio = vistas frente a mi mediana en esa red a la misma edad.\n\n<datos>\n${rows.map((p, i) => `${i + 1}. «${p.title}» · ratio ${p.ratio ?? 's/d'} · clics ${p.clicks} · contactos ${p.leads} · ventas ${p.sales}\n   ${JSON.stringify(p.meta)}\n   ${p.networks.map(n => `${n.channel} (${n.tag}): ${JSON.stringify({ views: n.views, retention: n.retention, avgWatch: n.avgWatch, saves: n.saves, shares: n.shares, ratio: n.ratio })}`).join('; ')}`).join('\n')}\n</datos>\n\nAprendizajes que ya tengo, no los repitas:\n${old.map(l => `- ${l.text}`).join('\n') || '(ninguno)'}`,
  })
  for (const l of r.lessons.slice(0, 4)) {
    const n = new Set(l.pieces.filter(k => rows[k - 1])).size
    if (n) await x.repo.insert('lessons', { text: str(l.text, 400), evidence: str(l.evidence, 400), n, hypothesis: n < MIN_SAMPLE, createdAt: x.now() })
  }
  await x.repo.insert('reports', { summary: str(r.summary, 1500), worked: r.worked.map(v => str(v, 400)).slice(0, 6), failed: r.failed.map(v => str(v, 400)).slice(0, 6), n: rows.length, createdAt: x.now() })
  await x.mail('Informe semanal de contenido', `${r.summary}\n\nFuncionó:\n${r.worked.map(v => `- ${v}`).join('\n')}\n\nNo funcionó:\n${r.failed.map(v => `- ${v}`).join('\n')}\n\n${process.env.ADMIN_URL || ''}`)
  return `Informe listo con ${rows.length} piezas`
}

async function lessonsForPrompt(x) {
  const all = await x.repo.find('lessons', {}, { limit: 20 })
  const show = (h) => all.filter(l => !!l.hypothesis === h).map(l => `- ${l.text} (${l.n ? `${l.n} piezas` : 'mío'})`).join('\n')
  const sure = show(false), maybe = show(true)
  return [sure && `Aprendizajes de mis videos, síguelos:\n${sure}`, maybe && `Hipótesis con pocas piezas; úsalas solo si encajan:\n${maybe}`].filter(Boolean).join('\n\n')
}

async function saveLesson(x, b) {
  const text = str(b.text, 400) || fail('Escribe el aprendizaje')
  if (!b.id) return x.repo.insert('lessons', { text, evidence: 'Escrito por ti', n: 0, hypothesis: false, createdAt: x.now() })
  if (!await x.repo.update('lessons', b.id, { text, ...(typeof b.hypothesis === 'boolean' ? { hypothesis: b.hypothesis } : {}) })) fail('No existe el aprendizaje', 404)
}

module.exports = { compare, runReport, lessonsForPrompt, saveLesson }
