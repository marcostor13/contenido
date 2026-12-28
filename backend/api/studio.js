// Endpoint del sistema de contenido: /api/studio/<acción>. Todo exige sesión.
const { authed } = require('./lib/auth')
const { redact } = require('./lib/social/crypto')
const { getConfig, saveConfig, lima, fail } = require('./lib/studio/config')
const claude = require('./lib/studio/claude')
const { addIdea, setIdea } = require('./lib/studio/radar')
const { saveScript } = require('./lib/studio/scripts')
const { FONTS, BASE, saveStyle } = require('./lib/studio/styles')
const { compare, saveLesson } = require('./lib/studio/learn')
const editor = require('./lib/studio/editor')

const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
const reply = (data, status = 200) => ({ statusCode: status, headers, body: JSON.stringify(data) })
const ok = async (p) => { await p; return { ok: true } }

function createHandler(x) {
  const id = (b) => (typeof b.id === 'string' && b.id) || fail('Falta el id')
  async function ownVideos() {
    const videos = await x.repo.find('videos', { kind: 'own' }, { limit: 40 })
    const titles = Object.fromEntries((await x.repo.find('scripts', { _id: videos.map(v => v.scriptId).filter(Boolean) })).map(s => [s._id, s.title]))
    return videos.map(({ silences, raw, ...v }) => ({ ...v, title: titles[v.scriptId] || null }))
  }
  const routes = {
    'GET state': async () => {
      const t = lima(x.now())
      return {
        config: await getConfig(x), jobs: await x.repo.find('jobs', {}, { limit: 12 }),
        usage: { apifyUsd: (await x.repo.get('usage', `apify:${t.month}`))?.usd || 0, claudeCalls: (await x.repo.get('usage', `claude:${t.day}`))?.calls || 0 },
        ready: { claude: !!process.env.ANTHROPIC_API_KEY, apify: !!process.env.APIFY_TOKEN, transcribe: !!process.env.TRANSCRIBE_API_KEY, publicUrl: !!process.env.API_PUBLIC_URL, secrets: !!process.env.SECRETS_KEY },
      }
    },
    'POST config': async (b) => ({ config: await saveConfig(x, b) }),
    'POST check-ai': () => claude.checkKey(),

    'GET ideas': async () => ({ ideas: await x.repo.find('ideas', { status: ['fijada', 'nueva', 'usada'] }, { limit: 100 }) }),
    'POST idea': async (b) => ok(b.id ? setIdea(x, b.id, b.status) : addIdea(x, b.title)),
    'POST radar': () => ok(x.enqueue('radar')),
    'GET matrix': async () => ({ matrix: await x.repo.get('config', 'matrix'), videos: (await x.repo.find('reference_videos', {}, { limit: 40, sort: { ratio: -1 } })).map(({ transcript, ...v }) => ({ ...v, hasTranscript: !!transcript })) }),
    'POST matrix': () => ok(x.enqueue('matrix')),

    'GET scripts': async () => ({ scripts: await x.repo.find('scripts', {}, { limit: 60 }) }),
    'POST script': async (b) => ok(x.enqueue('script', id(b), { note: String(b.note || '').slice(0, 600) })),
    'POST script-save': async (b) => ({ warnings: await saveScript(x, { ...b, id: id(b) }) }),
    'DELETE scripts': async (_b, q) => {
      if ((await x.repo.find('videos', { scriptId: String(q.id) }, { limit: 1 })).length) fail('Hay un video grabado con este guion: bórralo antes', 409)
      return ok(x.repo.remove('scripts', { _id: String(q.id) }))
    },

    'GET videos': async () => ({ videos: await ownVideos(), references: await x.repo.find('videos', { kind: 'reference' }, { limit: 5 }), space: await x.media.space() }),
    'POST upload': (b) => editor.startUpload(x, b),
    'POST upload-finish': (b) => ok(editor.finishUpload(x, id(b))),
    'POST video-save': (b) => ok(editor.saveEdit(x, { ...b, id: id(b) })),
    'POST video-retry': (b) => ok(editor.retry(x, id(b))),
    'DELETE videos': (_b, q) => ok(editor.removeVideo(x, String(q.id))),
    'GET draft': (_b, q) => editor.draft(x, String(q.id)),

    'GET styles': async () => ({ base: BASE, fonts: FONTS, styles: await x.repo.find('styles') }),
    'POST styles': async (b) => ({ id: await saveStyle(x, b) }),
    'DELETE styles': (_b, q) => ok(x.repo.remove('styles', { _id: String(q.id) })),

    'GET results': async () => ({ pieces: compare((await x.store.listPieces(200)).filter(p => Object.values(p.posts).some(s => s.status === 'published'))), lessons: await x.repo.find('lessons'), reports: await x.repo.find('reports', {}, { limit: 4 }) }),
    'POST report': () => ok(x.enqueue('report')),
    'POST lesson': (b) => ok(saveLesson(x, b)),
    'DELETE lesson': (_b, q) => ok(x.repo.remove('lessons', { _id: String(q.id) })),
  }

  const guard = async (key, fn) => {
    try { return reply(await fn()) } catch (e) {
      if (e.status) return reply({ error: e.message }, e.status)
      console.error(`[studio] ${key}:`, redact(e.message))
      return reply({ error: 'Error interno' }, 500)
    }
  }
  return {
    handler: async (event) => {
      if (!authed(event)) return reply({ error: 'No autorizado' }, 401)
      const key = `${event.httpMethod} ${event.action}`
      if (!Object.hasOwn(routes, key)) return reply({ error: 'No existe' }, 404)
      return guard(key, () => routes[key](JSON.parse(event.body || '{}'), event.queryStringParameters || {}))
    },
    // El trozo llega como cuerpo binario: no pasa por el lector de JSON.
    chunk: async (event, stream) => {
      if (!authed(event)) return reply({ error: 'No autorizado' }, 401)
      return guard('chunk', () => editor.appendChunk(x, event.id, Number(event.offset), stream))
    },
  }
}

module.exports = { createHandler }
