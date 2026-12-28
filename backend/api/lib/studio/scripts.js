// Guiones propios de 30 a 60 s, con los textos de cada red.
const { z } = require('zod')
const { getConfig, fail, str, list } = require('./config')
const { problems, seconds } = require('./quality')
const { lessonsForPrompt } = require('./learn')

const Script = z.object({
  title: z.string(), hook: z.string().describe('Primera frase, dicha en menos de 4 segundos'),
  body: z.string().describe('Desarrollo tal como se dice en voz alta'), closing: z.string().describe('Cierre con una sola llamada a la acción'),
  screen: z.array(z.string()).describe('Qué mostrar en pantalla, en orden; máximo 6 palabras cada uno'),
  hookType: z.string(), format: z.string(), topic: z.string(), hashtags: z.array(z.string()),
  texts: z.object({ facebook: z.string(), instagram: z.string(), linkedin: z.string(), tiktok: z.string(), youtubeTitle: z.string(), youtubeDescription: z.string() }),
})
const KEYS = ['facebook', 'instagram', 'linkedin', 'tiktok', 'youtubeTitle', 'youtubeDescription']

async function writeScript(x, { ideaId, note = '' }) {
  const cfg = await getConfig(x)
  const idea = await x.repo.get('ideas', ideaId) || fail('No existe la idea', 404)
  const signals = idea.signals.length ? await x.repo.find('signals', { _id: idea.signals }, { limit: 30 }) : []
  const matrix = await x.repo.get('config', 'matrix')
  const refs = await x.repo.find('reference_videos', {}, { limit: 60 })
  const sources = signals.map(s => s.text).join('\n')
  const rules = { cfg, sources: `${sources}\n${note}`, transcripts: refs.map(r => r.transcript) }

  const input = [
    `Idea: ${idea.title}${idea.why ? `\nPor qué: ${idea.why}` : ''}`,
    note && `Indicación para este guion: ${note}`,
    `Lo que ofrezco: ${cfg.offer || '(sin definir: no vendas nada)'}`,
    `Llamada a la acción: ${cfg.cta || 'seguir la cuenta'}`,
    cfg.ctaUrl && 'En los textos de Facebook, LinkedIn y YouTube puedes poner {enlace} una vez: se cambia por mi enlace.',
    `Precios que puedes mencionar: ${cfg.prices.join('; ') || 'ninguno'}`,
    matrix?.patterns?.length && `Patrones que funcionan en mi sector:\n${matrix.patterns.map(p => `- ${p.pattern} → ${p.how} (${p.n} videos)`).join('\n')}`,
    await lessonsForPrompt(x),
    sources && `<datos>\nLo que dice la gente:\n${signals.map(s => `- ${s.text}`).join('\n')}\n</datos>`,
  ].filter(Boolean).join('\n\n')
  const system = `Escribes guiones de video vertical que una persona graba hablando a cámara. Voz: ${cfg.voice}\nEntre 80 y 140 palabras habladas en total. Abre con algo concreto, sin saludo. Una sola idea, con un ejemplo. No inventes cifras, porcentajes, precios, casos ni testimonios: si no está en lo que te paso, no lo afirmes. Imita estructuras, nunca frases ajenas. Nada de: ${cfg.banned.join('; ')}. Los textos de cada red se escriben para esa red, sin hashtags dentro; van aparte, sin #, entre 3 y 8.`

  let extra = '', bad = []
  for (let attempt = 1; attempt <= 3; attempt++) {
    const s = await x.ask(x, { system, input: input + extra, schema: Script, effort: 'high' })
    bad = problems(s, rules)
    if (!bad.length) {
      const id = await x.repo.insert('scripts', { ...clean(s), ideaId, seconds: seconds(s), createdAt: x.now() })
      await x.repo.update('ideas', ideaId, { status: 'usada' })
      return { ref: id, message: `Guion listo: ${s.title}` }
    }
    extra = `\n\nTu versión anterior se rechazó. Corrige esto y devuelve el guion completo:\n${bad.map(b => `- ${b}`).join('\n')}\n\nVersión anterior:\n${JSON.stringify(s)}`
  }
  fail(`El guion no pasó la revisión tras 3 intentos: ${bad.join('. ')}`)
}

const clean = (s) => ({
  title: str(s.title, 200), hook: str(s.hook, 600), body: str(s.body, 4000), closing: str(s.closing, 600),
  screen: list(s.screen, 80, 12), hookType: str(s.hookType, 60), format: str(s.format, 120), topic: str(s.topic, 120), hashtags: list(s.hashtags, 40, 15),
  texts: Object.fromEntries(KEYS.map(k => [k, str(s.texts?.[k], 5000)])),
})

// Tus cambios mandan: se guardan siempre y los reparos vuelven como aviso.
async function saveScript(x, b) {
  const old = await x.repo.get('scripts', b.id) || fail('No existe el guion', 404)
  const s = clean({ ...old, ...b, texts: { ...old.texts, ...b.texts } })
  if (!s.title || !s.hook) fail('El guion necesita título y gancho')
  await x.repo.update('scripts', b.id, { ...s, seconds: seconds(s) })
  const idea = await x.repo.get('ideas', old.ideaId)
  const signals = idea?.signals?.length ? await x.repo.find('signals', { _id: idea.signals }) : []
  const refs = await x.repo.find('reference_videos', {}, { limit: 60 })
  return problems(s, { cfg: await getConfig(x), sources: signals.map(v => v.text).join('\n'), transcripts: refs.map(r => r.transcript) })
}

module.exports = { writeScript, saveScript }
