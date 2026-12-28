// Acceso mínimo a la base. Los _id son textos. Las pruebas usan memoryRepo, con el mismo
// contrato. Un filtro es { campo: valor } o { campo: [valores posibles] }.
const crypto = require('crypto')
const { db } = require('./db')

const newId = () => crypto.randomBytes(12).toString('hex')

function mongoRepo() {
  let ready
  const col = async (name) => {
    const d = await db()
    // Las señales (comentarios de terceros) se borran solas a los 90 días.
    ready ||= d.collection('signals').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }).catch(e => { ready = null; throw e })
    await ready
    return d.collection(name)
  }
  const q = (f) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, Array.isArray(v) ? { $in: v } : v]))
  return {
    insert: async (name, doc) => { const d = { _id: newId(), ...doc }; await (await col(name)).insertOne(d); return d._id },
    get: async (name, id) => (await col(name)).findOne({ _id: String(id) }),
    find: async (name, filter = {}, { limit = 100, sort = { createdAt: -1 } } = {}) => (await col(name)).find(q(filter)).sort(sort).limit(limit).toArray(),
    update: async (name, id, patch, expect = {}) => (await (await col(name)).updateOne({ ...q(expect), _id: String(id) }, { $set: patch })).matchedCount === 1,
    upsert: async (name, id, patch) => { await (await col(name)).updateOne({ _id: String(id) }, { $set: patch }, { upsert: true }) },
    inc: async (name, id, field, n) => (await (await col(name)).findOneAndUpdate({ _id: String(id) }, { $inc: { [field]: n } }, { upsert: true, returnDocument: 'after' }))[field],
    remove: async (name, filter) => (await (await col(name)).deleteMany(q(filter))).deletedCount,
  }
}

function memoryRepo() {
  const cols = {}
  const col = (n) => (cols[n] ||= new Map())
  const copy = (v) => (v == null ? null : structuredClone(v))
  const hit = (d, f) => Object.entries(f).every(([k, v]) => {
    const x = k.split('.').reduce((o, p) => o?.[p], d) ?? null
    return Array.isArray(v) ? v.includes(x) : x === v
  })
  const set = (d, patch) => {
    for (const [k, v] of Object.entries(patch)) {
      const path = k.split('.'), last = path.pop()
      path.reduce((o, p) => (o[p] ??= {}), d)[last] = structuredClone(v)
    }
  }
  return {
    insert: async (n, doc) => { const d = { _id: newId(), ...structuredClone(doc) }; col(n).set(d._id, d); return d._id },
    get: async (n, id) => copy(col(n).get(String(id))),
    find: async (n, f = {}, { limit = 100, sort = { createdAt: -1 } } = {}) => {
      const [k, dir] = Object.entries(sort)[0]
      return [...col(n).values()].filter(d => hit(d, f)).sort((a, b) => ((a[k] ?? 0) - (b[k] ?? 0)) * dir).slice(0, limit).map(copy)
    },
    update: async (n, id, patch, expect = {}) => { const d = col(n).get(String(id)); if (!d || !hit(d, expect)) return false; set(d, patch); return true },
    upsert: async (n, id, patch) => { const d = col(n).get(String(id)) || { _id: String(id) }; set(d, patch); col(n).set(d._id, d) },
    inc: async (n, id, field, by) => { const d = col(n).get(String(id)) || { _id: String(id) }; d[field] = (d[field] || 0) + by; col(n).set(d._id, d); return d[field] },
    remove: async (n, f) => { const x = [...col(n).values()].filter(d => hit(d, f)); x.forEach(d => col(n).delete(d._id)); return x.length },
  }
}

module.exports = { mongoRepo, memoryRepo, newId }
