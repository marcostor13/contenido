// Cifrado de los secretos de cada red, `state` de OAuth y limpieza de mensajes.
const crypto = require('crypto')

const STATE_TTL_MS = 15 * 60_000

// SECRETS_KEY: 32 bytes en hex. De ella salen dos claves distintas, una por uso.
function key(use) {
  const hex = process.env.SECRETS_KEY || ''
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error('SECRETS_KEY debe tener 64 caracteres hexadecimales')
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(hex, 'hex'), '', `contenido:${use}`, 32))
}

// `context` (la red) queda autenticado: un secreto no se puede mover a otra red.
function encrypt(value, context) {
  const iv = crypto.randomBytes(12)
  const c = crypto.createCipheriv('aes-256-gcm', key('secrets'), iv)
  c.setAAD(Buffer.from(context))
  const data = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()])
  return ['v1', iv, c.getAuthTag(), data].map(p => (p === 'v1' ? p : p.toString('base64url'))).join('.')
}

function decrypt(text, context) {
  const [version, iv, tag, data] = String(text).split('.')
  if (version !== 'v1' || !data) throw new Error('Secreto con formato desconocido')
  const d = crypto.createDecipheriv('aes-256-gcm', key('secrets'), Buffer.from(iv, 'base64url'), { authTagLength: 16 })
  d.setAAD(Buffer.from(context))
  d.setAuthTag(Buffer.from(tag, 'base64url'))
  return JSON.parse(Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8'))
}

const mac = (payload) => crypto.createHmac('sha256', key('state')).update(payload).digest()

function signState(provider, now = Date.now()) {
  const payload = Buffer.from(JSON.stringify({
    provider, exp: now + STATE_TTL_MS, nonce: crypto.randomBytes(12).toString('hex'),
  })).toString('base64url')
  return `${payload}.${mac(payload).toString('base64url')}`
}

function verifyState(state, now = Date.now()) {
  const [payload, sig] = String(state || '').split('.')
  const given = Buffer.from(sig || '', 'base64url')
  const good = mac(payload || '')
  if (given.length !== good.length || !crypto.timingSafeEqual(given, good)) throw new Error('state inválido')
  const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
  if (data.exp < now) throw new Error('state vencido')
  return data
}

// Las redes repiten a veces el token en sus errores: nunca llega al panel, al correo ni al log.
function redact(message, secrets = []) {
  let out = String(message ?? '')
  for (const s of secrets) if (typeof s === 'string' && s.length >= 6) out = out.split(s).join('[oculto]')
  return out.replace(/[\w.!~+=|%-]{32,}/g, '[oculto]').slice(0, 300)
}

module.exports = { encrypt, decrypt, signState, verifyState, redact }
