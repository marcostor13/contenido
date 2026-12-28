// Reglas que un guion debe cumplir. Van en código: un prompt no las garantiza.
const norm = (t) => String(t).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
const words = (t) => norm(t).match(/[a-z0-9]+/g) || []
const pairs = (t) => { const w = words(t); return new Set(w.slice(1).map((x, i) => `${w[i]} ${x}`)) }

function similarity(a, b) {
  const A = pairs(a), B = pairs(b)
  if (!A.size || !B.size) return 0
  let both = 0
  for (const p of A) if (B.has(p)) both++
  return both / (A.size + B.size - both)
}

// Un guion corto dentro de una transcripción larga diluye el Jaccard: se compara por tramos.
function maxSimilarity(script, transcript) {
  const t = words(transcript), size = Math.max(20, words(script).length)
  let max = similarity(script, transcript)
  for (let i = 0; i + 20 < t.length; i += Math.ceil(size / 3)) max = Math.max(max, similarity(script, t.slice(i, i + size).join(' ')))
  return max
}

const amounts = (t) => [...String(t).matchAll(/(?:S\/\.?|US\$|USD|PEN|\$|€)\s*(\d[\d.,]*)|(\d[\d.,]*)\s*(?:soles|d[oó]lares|euros|USD|PEN)\b/gi)].map(m => canon(m[1] || m[2]))
// «1,600», «1.600» y «1600.00» son el mismo precio.
const canon = (n) => { const x = n.replace(/[.,]$/, '').replace(/[.,](?=\d{3}(\D|$))/g, '').replace(',', '.'); return String(Number(x)) }
const percents = (t) => [...String(t).matchAll(/(\d+(?:[.,]\d+)?)\s*(?:%|por ciento)/gi)].map(m => canon(m[1]))

const MIN_WORDS = 70, MAX_WORDS = 160 // 30–60 s a unas 150 palabras por minuto
const spoken = (s) => [s.hook, s.body, s.closing].join(' ')
const seconds = (s) => Math.round(words(spoken(s)).length / 2.5)

function problems(script, { cfg, sources = '', transcripts = [] }) {
  const out = []
  const all = [spoken(script), ...Object.values(script.texts || {}), ...(script.screen || [])].join('\n')
  const count = words(spoken(script)).length
  if (count < MIN_WORDS || count > MAX_WORDS) out.push(`Tiene ${count} palabras habladas y debe tener entre ${MIN_WORDS} y ${MAX_WORDS}`)
  const allowed = new Set(cfg.prices.flatMap(p => [...amounts(p), ...(p.match(/\d[\d.,]*/g) || []).map(canon)]))
  for (const p of new Set(amounts(all))) if (!allowed.has(p)) out.push(`Menciona el precio ${p}, que no está en tu lista de precios`)
  const known = new Set(percents(`${sources}\n${cfg.offer}`))
  for (const p of new Set(percents(all))) if (!known.has(p)) out.push(`Usa el porcentaje ${p} % sin una fuente`)
  const flat = ` ${words(all).join(' ')} `
  for (const b of cfg.banned) if (words(b).length && flat.includes(` ${words(b).join(' ')} `)) out.push(`Usa la frase prohibida «${b}»`)
  for (const t of transcripts) if (t && maxSimilarity(spoken(script), t) >= 0.35) { out.push('Se parece demasiado a un video de referencia: usa otras frases'); break }
  const t = script.texts || {}
  for (const [k, max] of [['youtubeTitle', 100], ['youtubeDescription', 4000], ['instagram', 1900], ['linkedin', 2700], ['facebook', 4000], ['tiktok', 1900]])
    if ((t[k] || '').length > max) out.push(`${k} pasa de ${max} caracteres`)
  if (/[<>]/.test(`${t.youtubeTitle}${t.youtubeDescription}`)) out.push('YouTube no admite los signos < y >')
  return out
}

module.exports = { problems, similarity, maxSimilarity, amounts, percents, seconds, spoken }
