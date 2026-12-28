const cron = require('node-cron')
const { createApp } = require('./app')
const auth = require('./api/auth')
const socialApi = require('./api/social')
const studioApi = require('./api/studio')
const { mongoRepo } = require('./api/lib/repo')
const { createService } = require('./api/lib/social/service')
const { createStudio } = require('./api/lib/studio')
const store = require('./api/lib/social/store')
const mail = require('./api/lib/social/mail')

const studio = createStudio({ repo: mongoRepo(), store, mail })
const social = createService({ store, mail, pieceExtra: studio.pieceExtra })
const app = createApp({ auth: auth.handler, social: socialApi.createHandler(social), studio: studioApi.createHandler(studio.x), go: socialApi.createGo(store) })

// Tareas programadas: ninguna se solapa consigo misma.
function every(when, name, fn) {
  let busy = false
  cron.schedule(when, async () => {
    if (busy) return
    busy = true
    try { await fn() } catch (e) { console.error(`[${name}]`, e.message) } finally { busy = false }
  })
}
every('*/15 * * * *', 'confirmar', () => social.verifyDue())
every('20 * * * *', 'métricas', () => social.metricsDue())
every('5 * * * *', 'semanal', () => studio.weekly())
every('40 8 * * *', 'limpieza', () => studio.cleanup())

const PORT = process.env.PORT || 3000
app.listen(PORT, '0.0.0.0', () => {
  console.log(`Backend corriendo en el puerto ${PORT}`)
  // Si la base todavía no responde, se insiste: un trabajo a medias bloquearía los siguientes.
  const recover = () => studio.jobs.recover().catch(e => { console.error('[trabajos]', e.message); setTimeout(recover, 15_000).unref() })
  if (process.env.MONGODB_URI) recover()
  else console.error('Falta MONGODB_URI')
})
