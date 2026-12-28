// El almacén de MongoDB y el de las pruebas deben comportarse igual.
// MongoDB real solo si MONGODB_TEST_URI apunta a una base desechable.
const test = require('node:test')
const assert = require('node:assert/strict')
const { memoryStore } = require('./helpers')

const uri = process.env.MONGODB_TEST_URI
if (uri) process.env.MONGODB_URI = uri
const stores = [['memoria', memoryStore, false], ['MongoDB', () => require('../api/lib/social/store'), !uri]]

for (const [name, make, skip] of stores) test(`almacén en ${name}`, { skip }, async (t) => {
  const s = make()
  if (uri && name === 'MongoDB') t.after(async () => (await require('../api/lib/db').db()).client.close())
  await s.setChannel('prueba', { a: 1 })
  await s.setChannel('prueba', { b: 2 })
  assert.deepEqual(await s.getChannel('prueba'), { _id: 'prueba', a: 1, b: 2 })
  await s.deleteChannel('prueba')
  assert.equal(await s.getChannel('prueba'), null)

  const make1 = () => s.insertPiece({ title: 'x', createdAt: new Date(), posts: { youtube: { status: 'pending', attempts: 0 } } })
  const id = await make1()
  assert.equal(typeof (await s.getPiece(id))._id, 'string')
  assert.equal(await s.getPiece('no-es-un-id'), null)
  const claim = () => s.updatePost(id, 'youtube', { status: 'pending', attempts: 0 }, { status: 'publishing', attempts: 1 })
  assert.deepEqual((await Promise.all([claim(), claim(), claim()])).filter(Boolean).length, 1)
  assert.equal(await s.updatePost(id, 'tiktok', {}, { status: 'x' }), false)
  assert.equal(await s.updatePost(id, 'youtube', { status: ['publishing', 'unconfirmed'], attempts: 1 }, { status: 'published', verification: { state: 'processing' } }), true)
  assert.equal(await s.updatePost(id, 'youtube', { 'verification.state': 'limited' }, { 'verification.state': 'verified' }), false)
  assert.equal(await s.updatePost(id, 'youtube', { 'verification.state': 'processing' }, { 'verification.state': 'verified' }), true)
  assert.equal((await s.getPiece(id)).posts.youtube.verification.state, 'verified')
  assert.ok((await s.piecesWithPost(['youtube'], ['published'])).some(p => p._id === id))
  assert.ok((await s.listPieces()).some(p => p._id === id))
  assert.equal(await s.deleteDraft(id, ['youtube', 'tiktok']), false)
  assert.equal(await s.deleteDraft(await make1(), ['youtube', 'tiktok']), true)
})
