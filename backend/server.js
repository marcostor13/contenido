const express = require('express')
const cron = require('node-cron')

const content = require('./api/content')
const generate = require('./api/generate')
const settings = require('./api/settings')
const autogen = require('./api/autogen')
const auth = require('./api/auth')
const social = require('./api/social')

const app = express()
app.use(express.json())

// CORS global: permite llamadas directas desde el frontend en cualquier origen.
app.use((_req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*')
  next()
})

// Preflight OPTIONS global: debe ir ANTES de las rutas para interceptar el
// preflight que el navegador envía cuando hay un header Authorization.
app.options('*', (_req, res) => {
  res.set({
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
  }).sendStatus(204)
})

// Convierte el formato de evento de Netlify Functions a Express y viceversa.
// Los handlers existentes no se modifican: siguen recibiendo un "event" y devolviendo
// { statusCode, headers, body }. Este adaptador hace la traducción en los dos sentidos.
function netlify(handler) {
  return async (req, res) => {
    const event = {
      httpMethod: req.method,
      queryStringParameters: req.query || {},
      headers: req.headers,
      body: req.body ? JSON.stringify(req.body) : null,
    }
    try {
      const result = await handler(event)
      const { statusCode = 200, headers = {}, body = '' } = result
      res.status(statusCode)
      Object.entries(headers).forEach(([k, v]) => res.set(k, v))
      res.send(body)
    } catch (e) {
      console.error('[handler error]', e.message)
      // El detalle queda en el log: puede traer datos internos.
      res.status(500).json({ error: 'Error interno' })
    }
  }
}

app.all('/api/auth/login', netlify(auth.handler))
app.all('/api/content', netlify(content.handler))
app.all('/api/generate', netlify(generate.handler))
app.all('/api/settings', netlify(settings.handler))
app.all('/api/social/:action', (req, res) =>
  netlify(event => social.handler({ ...event, action: req.params.action }))(req, res))

// Healthcheck para Coolify
app.get('/health', (_req, res) => res.json({ ok: true }))

// Cron: equivalente al Netlify Scheduled Function de autogen.
// Corre cada minuto (igual que el schedule "* * * * *" en netlify.toml).
// El on/off y la frecuencia real se controlan desde la base de datos; cada
// corrida sale de inmediato si no corresponde generar todavía.
cron.schedule('* * * * *', async () => {
  try {
    const result = await autogen.handler()
    console.log('[autogen cron]', result.body)
  } catch (e) {
    console.error('[autogen cron error]', e.message)
  }
})

// Confirmación de lo publicado en redes: cada 15 minutos, sin solaparse.
let verifying = false
cron.schedule('*/15 * * * *', async () => {
  if (verifying) return
  verifying = true
  try {
    await social.verifyDue()
  } catch (e) {
    console.error('[social cron error]', e.message)
  } finally {
    verifying = false
  }
})

// Cuerpo mal formado y otros errores de Express: sin traza hacia afuera.
app.use((e, _req, res, _next) => {
  const status = e.status >= 400 && e.status < 500 ? e.status : 500
  res.status(status).json({ error: status === 500 ? 'Error interno' : 'Solicitud inválida' })
})

const PORT = process.env.PORT || 3000
app.listen(PORT, '0.0.0.0', () => {
  console.log(`Backend corriendo en http://0.0.0.0:${PORT}`)
})
