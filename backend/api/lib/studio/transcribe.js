// Transcripción con tiempos por palabra, en cualquier servicio compatible con la API de
// OpenAI. Por defecto Groq (whisper-large-v3): OpenAI retira whisper-1 en febrero de 2027 y
// sus modelos nuevos no dan tiempos por palabra.
const fsp = require('fs/promises')
const os = require('os')
const path = require('path')
const { call, bearer, failIfDown, errText } = require('../social/http')
const { extractAudio } = require('./ffmpeg')
const { fail } = require('./config')

async function transcribe(audioPath) {
  const key = process.env.TRANSCRIBE_API_KEY || fail('Falta TRANSCRIBE_API_KEY en el servidor')
  const f = new FormData()
  f.append('file', new Blob([await fsp.readFile(audioPath)], { type: 'audio/mpeg' }), 'audio.mp3')
  f.append('model', process.env.TRANSCRIBE_MODEL || 'whisper-large-v3')
  f.append('language', 'es')
  f.append('response_format', 'verbose_json')
  f.append('timestamp_granularities[]', 'word')
  const r = await call(process.env.TRANSCRIBE_URL || 'https://api.groq.com/openai/v1/audio/transcriptions', { method: 'POST', headers: bearer(key), body: f, timeout: 300_000 })
  failIfDown('Transcripción', r)
  if (r.status >= 400) fail(`Transcripción: ${errText(r.body)}`)
  if (!Array.isArray(r.body.words)) fail('El modelo de transcripción no devuelve tiempos por palabra: usa otro en TRANSCRIBE_MODEL')
  return r.body.words
    .map(w => ({ text: String(w.word).trim(), start: Math.max(0, Number(w.start)), end: Number(w.end) }))
    .filter(w => w.text && w.end >= w.start)
}

const tmpDir = async (fn) => {
  const d = await fsp.mkdtemp(path.join(os.tmpdir(), 'contenido-'))
  try { return await fn(d) } finally { await fsp.rm(d, { recursive: true, force: true }) }
}

// Video de referencia: se descarga, se transcribe y se borra.
const transcribeUrl = (url) => tmpDir(async (d) => {
  const { download } = require('../social/http')
  await fsp.writeFile(path.join(d, 'v'), await download(url))
  await extractAudio(path.join(d, 'v'), path.join(d, 'a.mp3'))
  return transcribe(path.join(d, 'a.mp3'))
})

module.exports = { transcribe, transcribeUrl, tmpDir }
