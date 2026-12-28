// Configuración del sistema (un documento) y topes de gasto.
const NETWORKS = ['tiktok', 'instagram', 'youtube']
const DEFAULTS = {
  topics: [], creators: [], offer: '', cta: '', ctaUrl: '',
  voice: 'Español de Perú, con tuteo (nunca voseo). Cercano y directo, como quien cuenta algo útil a un amigo. Frases cortas, sin tono de nota de prensa ni jerga forzada.',
  prices: [], banned: ['cabe destacar', 'en el mundo actual', 'sin duda alguna', 'revoluciona tu negocio', 'hazte rico'],
  apifyMonthlyUsd: 5, claudeDailyCalls: 60,
  weekly: false, weekday: 1, hour: 7,
}
const fail = (msg, status = 400) => { throw Object.assign(new Error(msg), { status }) }
const str = (v, max = 2000) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const list = (v, max, n) => [...new Set((Array.isArray(v) ? v : []).map(x => str(x, max)).filter(Boolean))].slice(0, n)
const num = (v, lo, hi, def) => (v !== '' && v != null && Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : def)

const getConfig = async (x) => ({ ...DEFAULTS, ...(await x.repo.get('config', 'config')) })

async function saveConfig(x, b) {
  const old = await getConfig(x)
  const creators = (Array.isArray(b.creators) ? b.creators : old.creators)
    .map(c => ({ network: str(c?.network, 20), handle: str(c?.handle, 80).replace(/^@/, '') }))
    .filter(c => c.handle)
  for (const c of creators) {
    if (!NETWORKS.includes(c.network)) fail('La red del creador debe ser tiktok, instagram o youtube')
    if (!/^[\w.-]+$/.test(c.handle)) fail(`«${c.handle}» no parece un usuario: escribe solo el nombre, sin enlace`)
  }
  if (creators.length > 5) fail('Hasta 5 creadores de referencia')
  const ctaUrl = 'ctaUrl' in b ? str(b.ctaUrl, 500) : old.ctaUrl
  if (ctaUrl && !/^https:\/\/[^\s]+$/.test(ctaUrl)) fail('El enlace de destino debe empezar por https://')
  const text = (k, max) => (k in b ? str(b[k], max) : old[k])
  const next = {
    topics: 'topics' in b ? list(b.topics, 120, 10) : old.topics, creators,
    offer: text('offer', 3000), cta: text('cta', 300), ctaUrl, voice: text('voice', 2000),
    prices: 'prices' in b ? list(b.prices, 60, 30) : old.prices, banned: 'banned' in b ? list(b.banned, 80, 60) : old.banned,
    apifyMonthlyUsd: num(b.apifyMonthlyUsd, 0, 500, old.apifyMonthlyUsd), claudeDailyCalls: Math.round(num(b.claudeDailyCalls, 0, 1000, old.claudeDailyCalls)),
    weekly: typeof b.weekly === 'boolean' ? b.weekly : old.weekly,
    weekday: Math.round(num(b.weekday, 0, 6, old.weekday)), hour: Math.round(num(b.hour, 0, 23, old.hour)),
  }
  await x.repo.upsert('config', 'config', next)
  return getConfig(x)
}

// Fecha y hora de Lima, sin depender de la zona del servidor.
function lima(date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: process.env.TZ_CONTENIDO || 'America/Lima', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', weekday: 'short', hourCycle: 'h23',
  }).formatToParts(date).map(v => [v.type, v.value]))
  return { day: `${p.year}-${p.month}-${p.day}`, month: `${p.year}-${p.month}`, hour: Number(p.hour), weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) }
}

module.exports = { NETWORKS, DEFAULTS, getConfig, saveConfig, lima, fail, str, list, num }
