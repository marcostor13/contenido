// Une las piezas del sistema. `x` es lo que recibe cada función: base, Claude, Apify, disco…
const { createJobs } = require('./jobs')
const { getConfig, lima } = require('./config')
const { runRadar } = require('./radar')
const { runMatrix } = require('./matrix')
const { writeScript } = require('./scripts')
const { runReport } = require('./learn')
const editor = require('./editor')

const HANDLERS = {
  radar: x => runRadar(x), matrix: x => runMatrix(x), report: x => runReport(x),
  script: (x, ideaId, data) => writeScript(x, { ideaId, ...data }),
  analyze: editor.analyze, render: editor.render, style: editor.styleFrom,
}

function createStudio({ repo, store, mail, now = () => new Date(), ...over }) {
  const x = {
    repo, store, mail, now, ask: require('./claude').ask, apify: require('./apify'), media: require('./media'), ffmpeg: require('./ffmpeg'),
    ...require('./transcribe'),
    fetchText: async (url) => { const { call } = require('../social/http'); const r = await call(url); if (r.status >= 400) throw new Error(`HTTP ${r.status}`); return r.text },
    ...over,
  }
  const jobs = createJobs(x, HANDLERS)
  x.enqueue = jobs.enqueue

  // Corrida semanal: matriz, radar e informe. La marca en la base evita repetirla.
  async function weekly() {
    const cfg = await getConfig(x), t = lima(now())
    if (!cfg.weekly || t.weekday !== cfg.weekday || t.hour !== cfg.hour) return
    if (await repo.inc('usage', `weekly:${t.day}`, 'runs', 1) > 1) return
    const plan = [...(cfg.creators.length ? ['matrix'] : []), ...(cfg.topics.length ? ['radar'] : []), 'report']
    for (const type of plan) await x.enqueue(type).catch(e => { if (e.status !== 409) throw e })
  }

  // Lo que se añade a una pieza al crearla a partir de un video editado.
  async function pieceExtra(body) {
    const { ctaUrl } = await getConfig(x)
    const v = body.videoId && await repo.get('videos', body.videoId)
    if (!v || !v.out || x.media.url(v.out) !== body.videoUrl) return { ctaUrl }
    const s = v.scriptId && await repo.get('scripts', v.scriptId)
    const style = v.styleId && await repo.get('styles', v.styleId)
    return { ctaUrl, videoId: v._id, seconds: v.outSeconds, meta: {
      hook: s?.hook || null, hookType: s?.hookType || null, format: s?.format || null, topic: s?.topic || null, seconds: Math.round(v.outSeconds), style: style?.name || 'Base',
    } }
  }
  return { x, jobs, weekly, pieceExtra, cleanup: () => editor.cleanup(x) }
}

module.exports = { createStudio }
