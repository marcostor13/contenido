// Persistencia en MongoDB. Los cambios de una publicación son condicionales: `expect`
// describe el estado en que debe estar, y el resultado dice si esta escritura ganó.
const { ObjectId } = require('mongodb')
const { db } = require('../db')

const col = async (name) => (await db()).collection(name)
const oid = (id) => (ObjectId.isValid(id) ? new ObjectId(id) : null)
const out = (p) => p && { ...p, _id: p._id.toString() }

module.exports = {
  getChannel: async (channel) => (await col('channels')).findOne({ _id: channel }),
  setChannel: async (channel, patch) => { await (await col('channels')).updateOne({ _id: channel }, { $set: patch }, { upsert: true }) },
  deleteChannel: async (channel) => { await (await col('channels')).deleteOne({ _id: channel }) },

  insertPiece: async (piece) => (await (await col('pieces')).insertOne({ ...piece })).insertedId.toString(),
  getPiece: async (id) => out(await (await col('pieces')).findOne({ _id: oid(id) })),
  listPieces: async (limit = 30) => (await (await col('pieces')).find().sort({ createdAt: -1 }).limit(limit).toArray()).map(out),
  setPiece: async (id, patch) => (await (await col('pieces')).updateOne({ _id: oid(id) }, { $set: patch })).matchedCount === 1,
  // Cuenta un clic en el enlace medible y devuelve la pieza.
  click: async (code, channel) => out(await (await col('pieces')).findOneAndUpdate({ code, [`posts.${channel}`]: { $exists: true } }, { $inc: { [`clicks.${channel}`]: 1 } })),
  // Solo se borra un borrador del que ninguna red ha empezado a publicar.
  deleteDraft: async (id, channels) => {
    const untouched = Object.fromEntries(channels.map(c => [`posts.${c}.status`, { $in: [null, 'pending'] }]))
    return (await (await col('pieces')).deleteOne({ _id: oid(id), ...untouched })).deletedCount === 1
  },
  piecesWithPost: async (channels, statuses) =>
    (await (await col('pieces')).find({ $or: channels.map(c => ({ [`posts.${c}.status`]: { $in: statuses } })) }).toArray()).map(out),
  updatePost: async (id, channel, expect, patch) => {
    const prefix = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [`posts.${channel}.${k}`, v]))
    const filter = { _id: oid(id), [`posts.${channel}`]: { $exists: true } }
    for (const [k, v] of Object.entries(prefix(expect))) filter[k] = Array.isArray(v) ? { $in: v } : v
    return (await (await col('pieces')).updateOne(filter, { $set: prefix(patch) })).modifiedCount === 1
  },
}
