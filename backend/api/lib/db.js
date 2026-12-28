// Conexión compartida a MongoDB.
const { MongoClient } = require('mongodb')

let client = null

async function db() {
  if (!client) {
    const c = new MongoClient(process.env.MONGODB_URI, { family: 4 })
    client = c.connect().catch(e => { client = null; throw e })
  }
  return (await client).db('content')
}
const close = async () => { if (client) await (await client).close(); client = null }

module.exports = { db, close }
