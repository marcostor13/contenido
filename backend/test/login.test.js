const test = require('node:test')
const assert = require('node:assert/strict')
const net = require('node:net')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { createLoginLimit, ipKey, MAX_FAILURES, WINDOW_MS } = require('../api/lib/loginLimit')

const PASSWORD = 'contraseña-de-prueba'

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().once('error', reject)
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) })
})

// Levanta el server.js real: así se prueba también `trust proxy`. La conexión llega
// desde loopback, que hace de proxy; `forwarded` es lo que el proxy anotaría.
async function startServer(t, env = {}) {
  const port = await freePort()
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { PATH: process.env.PATH, PORT: String(port), ADMIN_PASSWORD: PASSWORD, JWT_SECRET: 'jwt-de-prueba', ...env },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  t.after(() => child.kill())
  await new Promise((resolve, reject) => {
    child.stdout.on('data', d => { if (String(d).includes('Backend corriendo')) resolve() })
    child.once('exit', code => reject(new Error(`server.js terminó con código ${code}`)))
  })
  return (password, forwarded) => fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(forwarded ? { 'X-Forwarded-For': forwarded } : {}) },
    body: JSON.stringify({ password }),
  })
}

test('los fallos repetidos devuelven 429, solo para esa IP', async (t) => {
  const login = await startServer(t)
  for (let i = 0; i < MAX_FAILURES; i++) assert.equal((await login('mala', '203.0.113.1')).status, 401)

  const blocked = await login('mala', '203.0.113.1')
  assert.equal(blocked.status, 429)
  assert.ok(Number(blocked.headers.get('retry-after')) > 0)
  assert.match((await blocked.json()).error, /Demasiados intentos/)

  assert.equal((await login(PASSWORD, '203.0.113.1')).status, 429, 'bloqueada, ni la correcta entra')
  assert.equal((await login(PASSWORD, '203.0.113.2')).status, 200, 'otra IP no se ve afectada')
})

test('inventar X-Forwarded-For no evita el límite', async (t) => {
  const login = await startServer(t)
  for (let i = 0; i < MAX_FAILURES; i++) await login('mala', `198.51.100.${i}, 203.0.113.1`)
  assert.equal((await login('mala', '198.51.100.99, 203.0.113.1')).status, 429)
})

test('los intentos simultáneos no se cuelan', async (t) => {
  const login = await startServer(t)
  const statuses = await Promise.all(Array.from({ length: 20 }, () => login('mala', '203.0.113.1').then(r => r.status)))
  assert.equal(statuses.filter(s => s === 401).length, MAX_FAILURES)
  assert.equal(statuses.filter(s => s === 429).length, 20 - MAX_FAILURES)
})

test('un login correcto da token y borra los fallos', async (t) => {
  const login = await startServer(t)
  for (let i = 0; i < MAX_FAILURES - 1; i++) await login('mala')
  const res = await login(PASSWORD)
  assert.equal(res.status, 200)
  assert.ok((await res.json()).token)
  for (let i = 0; i < MAX_FAILURES; i++) assert.equal((await login('mala')).status, 401)
})

test('contraseñas que no son texto se rechazan sin error interno', async (t) => {
  const login = await startServer(t)
  for (const bad of [undefined, '', 123, { $ne: null }]) assert.equal((await login(bad)).status, 401)
})

test('sin ADMIN_PASSWORD configurada no entra nadie', async (t) => {
  const login = await startServer(t, { ADMIN_PASSWORD: '' })
  for (const p of ['', undefined, 'undefined']) assert.equal((await login(p)).status, 401)
})

test('el bloqueo vence y la memoria está acotada', () => {
  let t = 0
  const limit = createLoginLimit({ now: () => t, maxKeys: 2 })
  for (let i = 0; i < MAX_FAILURES; i++) limit.fail('203.0.113.1')
  assert.equal(limit.retryAfter('203.0.113.1'), WINDOW_MS / 1000)
  t = WINDOW_MS - 1
  assert.equal(limit.retryAfter('203.0.113.1'), 1)
  t = WINDOW_MS
  assert.equal(limit.retryAfter('203.0.113.1'), 0)

  for (let i = 0; i < MAX_FAILURES; i++) limit.fail('a')
  limit.fail('b')
  limit.fail('c')
  assert.equal(limit.retryAfter('a'), 0, 'se descarta la más vieja')
})

test('IPv6 se agrupa por /64 e IPv4 mapeada equivale a IPv4', () => {
  assert.equal(ipKey('2001:db8:1:2:3:4:5:6'), ipKey('2001:db8:1:2::9'))
  assert.notEqual(ipKey('2001:db8:1:2::9'), ipKey('2001:db8:1:3::9'))
  assert.equal(ipKey('::1'), '0:0:0:0::/64')
  assert.equal(ipKey('::ffff:203.0.113.1'), '203.0.113.1')
})
