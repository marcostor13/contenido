// Qué partes del video se conservan. Funciones puras: aquí no se llama a nadie.
const FPS = 30
const PAD = 0.08 // aire alrededor de cada palabra

// Índices de palabras quitadas a partir de tramos {from,to}; descarta lo que no sea válido.
function removedSet(ranges, total) {
  const out = new Set()
  for (const r of ranges || []) {
    const a = Number(r?.from), b = Number(r?.to)
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b >= total || a > b) continue
    for (let i = a; i <= b; i++) out.add(i)
  }
  return out
}

// Devuelve [[cuadroInicial, cuadroFinal)], en orden, sin solaparse y sin partir palabras.
function keepSegments({ words, removed, silences, duration, maxSilence }) {
  const total = Math.floor(duration * FPS)
  const keep = new Uint8Array(total).fill(1)
  const f = (t) => Math.min(total, Math.max(0, Math.round(t * FPS)))
  const fill = (a, b, v) => { if (b > a) keep.fill(v, a, b) }
  // 1. Palabras quitadas, con el hueco que las rodea hasta la vecina que se queda.
  for (let i = 0; i < words.length; i++) {
    if (!removed.has(i)) continue
    let j = i
    while (j + 1 < words.length && removed.has(j + 1)) j++
    fill(i ? f(words[i - 1].end + PAD) : 0, j + 1 < words.length ? f(words[j + 1].start - PAD) : total, 0)
    i = j
  }
  // 2. Silencios largos: se dejan en `maxSilence`, repartido a los dos lados.
  for (const [a, b] of silences) {
    const end = Math.min(b, duration)
    const atStart = a <= 0.05, atEnd = end >= duration - 0.05
    if (end - a <= maxSilence && !atStart && !atEnd) continue
    fill(atStart ? 0 : f(a + maxSilence / 2), atEnd ? total : f(end - maxSilence / 2), 0)
  }
  // 3. Ninguna palabra que se queda pierde un trozo.
  words.forEach((w, i) => { if (!removed.has(i)) fill(f(w.start - PAD / 2), f(w.end + PAD / 2), 1) })
  const out = []
  for (let i = 0; i < total;) {
    if (!keep[i]) { i++; continue }
    let j = i
    while (j < total && keep[j]) j++
    if (j - i >= 3) out.push([i, j]) // menos de una décima de segundo es un parpadeo
    i = j
  }
  return out
}

const lengthOf = (segments) => segments.reduce((t, [a, b]) => t + b - a, 0) / FPS

// Tiempo del original → tiempo del video editado.
function mapTime(segments, t) {
  let before = 0
  for (const [a, b] of segments) {
    if (t * FPS < a) return before / FPS
    if (t * FPS <= b) return (before + t * FPS - a) / FPS
    before += b - a
  }
  return before / FPS
}
const keptWords = (words, removed, segments) => words.map((w, i) => ({ ...w, i })).filter(w => !removed.has(w.i))
  .map(w => ({ i: w.i, text: w.text, start: mapTime(segments, w.start), end: mapTime(segments, w.end) }))

module.exports = { FPS, removedSet, keepSegments, lengthOf, mapTime, keptWords }
