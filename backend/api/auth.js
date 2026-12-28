const crypto = require('crypto')
const { signToken } = require('./lib/auth')
const { createLoginLimit } = require('./lib/loginLimit')

const limit = createLoginLimit()

// Comparación en tiempo constante. timingSafeEqual exige el mismo largo, así que se
// comparan los HMAC: tampoco revela cuánto mide la contraseña.
const HMAC_KEY = crypto.randomBytes(32)
const digest = (value) => crypto.createHmac('sha256', HMAC_KEY).update(value).digest()
function passwordMatches(password) {
  const expected = process.env.ADMIN_PASSWORD
  if (!expected || typeof password !== 'string') return false
  return crypto.timingSafeEqual(digest(password), digest(expected))
}

const headers = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
}
const ok = (data) => ({ statusCode: 200, headers, body: JSON.stringify(data) })
const err = (msg, status = 400) => ({ statusCode: status, headers, body: JSON.stringify({ error: msg }) })

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: { ...headers, 'Access-Control-Allow-Headers': 'content-type' }, body: '' }
  }
  if (event.httpMethod !== 'POST') return err('Método no soportado', 405)

  // Se revisa antes que la contraseña: durante el bloqueo ni la correcta entra, porque
  // si no, la respuesta delataría cuál es.
  const wait = limit.retryAfter(event.ip)
  if (wait) {
    const minutes = Math.ceil(wait / 60)
    const res = err(`Demasiados intentos fallidos. Prueba de nuevo en ${minutes} min.`, 429)
    return { ...res, headers: { ...headers, 'Retry-After': String(wait) } }
  }

  const body = JSON.parse(event.body ?? '{}')
  if (!passwordMatches(body.password)) {
    if (limit.fail(event.ip)) console.warn('[auth] login bloqueado por intentos fallidos, IP:', event.ip)
    return err('Contraseña incorrecta', 401)
  }
  limit.reset(event.ip)

  const token = signToken()
  return ok({ token })
}
