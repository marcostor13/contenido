// Límite de intentos fallidos de login por IP. Vive en memoria: vale porque el
// backend corre en una sola instancia; un reinicio pone los contadores en cero.
const net = require('net')

const MAX_FAILURES = 5
const WINDOW_MS = 15 * 60 * 1000
const MAX_KEYS = 10000

// Quien tiene IPv6 suele controlar un /64 entero: se cuenta la red, no la dirección.
function ipKey(ip) {
  const addr = String(ip || '').replace(/^::ffff:(?=\d+\.)/i, '').split('%')[0]
  if (!net.isIPv6(addr)) return addr || 'desconocida'
  const [head, tail] = addr.split('::')
  const left = head ? head.split(':') : []
  if (tail !== undefined) {
    const right = tail ? tail.split(':') : []
    while (left.length + right.length < 8) left.push('0')
    left.push(...right)
  }
  return left.slice(0, 4).map(g => parseInt(g, 16).toString(16)).join(':') + '::/64'
}

function createLoginLimit({ now = Date.now, maxKeys = MAX_KEYS } = {}) {
  const entries = new Map() // clave -> { failures, expiresAt }

  function current(key) {
    const entry = entries.get(key)
    if (entry && entry.expiresAt <= now()) {
      entries.delete(key)
      return undefined
    }
    return entry
  }

  return {
    // Segundos que faltan para poder intentar de nuevo; 0 si no está bloqueada.
    retryAfter(ip) {
      const entry = current(ipKey(ip))
      if (!entry || entry.failures < MAX_FAILURES) return 0
      return Math.ceil((entry.expiresAt - now()) / 1000)
    },
    // Registra un fallo y devuelve true si con él la IP queda bloqueada.
    fail(ip) {
      const key = ipKey(ip)
      const failures = (current(key)?.failures || 0) + 1
      // Reinsertar deja el Map ordenado por vencimiento: el primero es el más viejo.
      entries.delete(key)
      if (entries.size >= maxKeys) entries.delete(entries.keys().next().value)
      entries.set(key, { failures, expiresAt: now() + WINDOW_MS })
      return failures >= MAX_FAILURES
    },
    reset(ip) {
      entries.delete(ipKey(ip))
    },
  }
}

module.exports = { createLoginLimit, ipKey, MAX_FAILURES, WINDOW_MS }
