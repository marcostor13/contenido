// Aplicación HTTP. server.js la arranca; las pruebas la montan con piezas simuladas.
const express = require('express')
const { CHUNK, NAME, dir } = require('./api/lib/studio/media')

function createApp({ auth, social, studio, go }) {
  const app = express()
  app.disable('x-powered-by')

  // Solo se cree X-Forwarded-For si quien conecta es un proxy de la red privada de Docker.
  // req.ip es la primera dirección pública de derecha a izquierda: la que anotó el proxy,
  // no lo que el cliente haya escrito. No usar `true`: tomaría la que cualquiera inventa.
  app.set('trust proxy', ['loopback', 'linklocal', 'uniquelocal'])

  // Los handlers reciben un "event" y devuelven { statusCode, headers, body }.
  const adapt = (handler) => async (req, res) => {
    const event = {
      httpMethod: req.method, action: req.params.action, queryStringParameters: req.query || {}, headers: req.headers, ip: req.ip,
      body: req.body && Object.keys(req.body).length ? JSON.stringify(req.body) : null,
    }
    try {
      const { statusCode = 200, headers = {}, body = '' } = await handler(event, req)
      res.status(statusCode).set(headers).send(body)
    } catch (e) {
      console.error('[handler error]', e.message) // el detalle puede traer datos internos
      if (!res.headersSent) res.status(500).json({ error: 'Error interno' })
    }
  }

  // Trozos de video: cuerpo binario, antes del lector de JSON.
  app.put('/api/studio/chunk/:id', (req, res) => {
    if (Number(req.headers['content-length']) > CHUNK) return res.status(413).json({ error: 'Trozo demasiado grande' })
    return adapt((event) => studio.chunk({ ...event, id: req.params.id, offset: req.query.offset }, req))(req, res)
  })
  // Las redes descargan el video de aquí. Admite rangos.
  app.get('/api/media/:name', (req, res) => {
    if (!NAME.test(req.params.name) || !req.params.name.endsWith('.mp4')) return res.status(404).end()
    res.sendFile(req.params.name, { root: dir(), headers: { 'Content-Type': 'video/mp4', 'Cache-Control': 'private, max-age=86400', 'X-Robots-Tag': 'noindex' } }, (e) => { if (e && !res.headersSent) res.status(404).end() })
  })
  app.get('/api/go/:code/:channel', async (req, res) => {
    const url = await go(req.params.code, req.params.channel).catch(e => { console.error('[enlace]', e.message); return null })
    return url ? res.set('Cache-Control', 'no-store').redirect(302, url) : res.status(404).send('Enlace no disponible')
  })

  app.use(express.json({ limit: '1mb' }))
  app.all('/api/auth/login', adapt(auth))
  app.all('/api/social/:action', adapt(social))
  app.all('/api/studio/:action', adapt(studio.handler))
  app.get('/health', (_req, res) => res.json({ ok: true }))

  // Cuerpo mal formado y otros errores de Express: sin traza hacia afuera.
  app.use((e, _req, res, _next) => {
    const status = e.status >= 400 && e.status < 500 ? e.status : 500
    res.status(status).json({ error: status === 500 ? 'Error interno' : 'Solicitud inválida' })
  })
  return app
}

module.exports = { createApp }
