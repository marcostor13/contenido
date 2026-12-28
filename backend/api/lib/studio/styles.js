// Estilos de edición y el archivo de subtítulos (ASS) que producen.
const { z } = require('zod')
const { fail, str, num } = require('./config')

const FONTS = ['Montserrat', 'Inter', 'DejaVu Sans'] // instaladas en la imagen (Dockerfile)
const BASE = {
  name: 'Base', maxSilence: 0.35, font: 'Montserrat', size: 84, color: '#FFFFFF', highlight: '#FFD60A', outline: '#000000',
  y: 1330, wordsPer: 3, uppercase: true, labels: true, labelColor: '#111111', labelBg: '#FFFFFF',
}
const hex = (v, def) => (/^#[0-9a-f]{6}$/i.test(v || '') ? v.toUpperCase() : def)
const bool = (v, def) => (typeof v === 'boolean' ? v : def)

const cleanStyle = (b = {}) => ({
  name: str(b.name, 60) || 'Sin nombre', maxSilence: num(b.maxSilence, 0.1, 2, BASE.maxSilence),
  font: FONTS.includes(b.font) ? b.font : BASE.font, size: Math.round(num(b.size, 48, 140, BASE.size)),
  color: hex(b.color, BASE.color), highlight: hex(b.highlight, BASE.highlight), outline: hex(b.outline, BASE.outline),
  y: Math.round(num(b.y, 500, 1500, BASE.y)), // fuera de los botones de cada red
  wordsPer: Math.round(num(b.wordsPer, 1, 7, BASE.wordsPer)), uppercase: bool(b.uppercase, BASE.uppercase),
  labels: bool(b.labels, BASE.labels), labelColor: hex(b.labelColor, BASE.labelColor), labelBg: hex(b.labelBg, BASE.labelBg),
})
const getStyle = async (x, id) => cleanStyle((id && await x.repo.get('styles', id)) || BASE)

const Proposal = z.object({
  name: z.string(), pace: z.enum(['pausado', 'normal', 'rápido']), font: z.enum(FONTS).describe('La más parecida'), size: z.number(),
  color: z.string(), highlight: z.string(), outline: z.string(), verticalPercent: z.number().describe('Altura del subtítulo: 0 arriba, 100 abajo'),
  wordsPer: z.number().int(), uppercase: z.boolean(), labels: z.boolean(), labelColor: z.string(), labelBg: z.string(),
})
// Perfil a partir de fotogramas repartidos por un video de referencia.
async function proposeStyle(x, frames, duration) {
  const p = await x.ask(x, {
    schema: Proposal, images: frames,
    system: 'Describes el estilo de edición de un video vertical para reproducirlo con subtítulos quemados. Los colores van en #RRGGBB. El tamaño es en píxeles para un lienzo de 1080×1920 (lo normal: 60 a 110). «labels» indica si usa rótulos aparte de los subtítulos.',
    input: `${frames.length} fotogramas en orden de un video de ${Math.round(duration)} segundos. Si no hay subtítulos, propón unos que combinen.`,
  })
  return cleanStyle({ ...p, maxSilence: { pausado: 0.7, normal: 0.4, 'rápido': 0.2 }[p.pace], y: 19.2 * p.verticalPercent })
}

// ——— ASS ———
const ass = (c) => `&H00${c.slice(5, 7)}${c.slice(3, 5)}${c.slice(1, 3)}`
const time = (t) => { const c = Math.max(0, Math.round(t * 100)); return `${Math.floor(c / 360000)}:${String(Math.floor(c / 6000) % 60).padStart(2, '0')}:${String(Math.floor(c / 100) % 60).padStart(2, '0')}.${String(c % 100).padStart(2, '0')}` }
// `{`, `}` y `\` son órdenes en ASS: el texto nunca puede contenerlas.
const safe = (t) => t.replace(/[{}\\]/g, '').replace(/\s+/g, ' ').trim()

function groups(words, per) {
  const out = []
  let g = []
  words.forEach((w, i) => {
    g.push(w)
    const next = words[i + 1]
    if (g.length >= per || !next || next.start - w.end > 0.6 || /[.!?…]$/.test(w.text)) { out.push(g); g = [] }
  })
  return out
}

// words: ya en tiempo del video editado. labels: [{ start, text }].
function buildAss(words, labels, s) {
  const say = (w) => { const t = safe(w.text).replace(/[.,;:]+$/, ''); return s.uppercase ? t.toLocaleUpperCase('es') : t }
  const lines = []
  const gs = groups(words, s.wordsPer)
  gs.forEach((g, k) => {
    const until = Math.min(g.at(-1).end + 0.25, gs[k + 1]?.[0].start ?? Infinity)
    g.forEach((w, i) => {
      const start = i ? w.start : g[0].start, end = i + 1 < g.length ? g[i + 1].start : until
      if (end - start < 0.01) return
      const text = g.map((v, j) => (j === i ? `{\\c${ass(s.highlight)}&}${say(v)}{\\c${ass(s.color)}&}` : say(v))).join(' ')
      lines.push(`Dialogue: 0,${time(start)},${time(end)},Sub,,0,0,0,,{\\an5\\pos(540,${s.y})}${text}`)
    })
  })
  if (s.labels) labels.forEach((l, i) => {
    const end = Math.min(l.start + 2.8, labels[i + 1]?.start ?? Infinity)
    if (safe(l.text) && end - l.start > 0.3) lines.push(`Dialogue: 1,${time(l.start)},${time(end)},Label,,0,0,0,,{\\an5\\pos(540,420)\\fad(120,120)}${safe(l.text)}`)
  })
  return `[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Sub,${s.font},${s.size},${ass(s.color)},${ass(s.color)},${ass(s.outline)},${ass(s.outline)},-1,0,0,0,100,100,0,0,1,6,0,5,90,90,0,1
Style: Label,${s.font},62,${ass(s.labelColor)},${ass(s.labelColor)},${ass(s.labelBg)},${ass(s.labelBg)},-1,0,0,0,100,100,0,0,3,18,0,5,110,110,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${lines.join('\n')}
`
}

async function saveStyle(x, b) {
  const s = cleanStyle(b)
  if (b.id) { if (!await x.repo.update('styles', b.id, s)) fail('No existe el estilo', 404); return b.id }
  return x.repo.insert('styles', { ...s, createdAt: x.now() })
}

module.exports = { FONTS, BASE, cleanStyle, getStyle, proposeStyle, buildAss, groups, saveStyle }
