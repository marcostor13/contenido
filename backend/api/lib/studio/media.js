// Archivos de video en el disco del servidor (MEDIA_DIR, un volumen persistente).
// Se sirven en /api/media/<uuid>.<ext>: el nombre no se puede adivinar, pero quien lo
// tenga puede verlo. Tiene que ser así: Meta descarga el video desde ese enlace.
const crypto = require('crypto')
const fs = require('fs')
const fsp = require('fs/promises')
const path = require('path')
const { fail } = require('./config')

const MAX_RAW = 1024 ** 3 // 1 GB
const CHUNK = 20 * 1024 * 1024 // Cloudflare corta en 100 MB por petición
const NAME = /^[0-9a-f-]{36}\.(mp4|src|part)$/

const dir = () => { const d = process.env.MEDIA_DIR || path.join(process.cwd(), 'media'); fs.mkdirSync(d, { recursive: true }); return d }
const file = (name) => { if (!NAME.test(name)) fail('Archivo inválido'); return path.join(dir(), name) }
const create = (ext) => `${crypto.randomUUID()}.${ext}`
const size = async (name) => (await fsp.stat(file(name)).catch(() => ({ size: 0 }))).size
const remove = async (name) => { if (name) await fsp.rm(file(name), { force: true }) }
const base = () => `${(process.env.API_PUBLIC_URL || '').replace(/\/$/, '')}/api/media/`
const url = (name) => base() + name

// Si el enlace es de este servidor, devuelve la ruta local (no hay que descargarlo).
function localPath(link) {
  if (!process.env.API_PUBLIC_URL || !link.startsWith(base())) return null
  const name = link.slice(base().length)
  return NAME.test(name) ? file(name) : null
}

async function space() {
  const s = await fsp.statfs(dir())
  return { freeBytes: s.bavail * s.bsize }
}

async function reserve(bytes) {
  if (!Number.isInteger(bytes) || bytes < 1 || bytes > MAX_RAW) fail('El video debe pesar menos de 1 GB')
  if ((await space()).freeBytes < bytes * 2 + 512 * 1024 ** 2) fail('No hay espacio en el servidor: borra videos antiguos')
  const name = create('part')
  await fsp.writeFile(file(name), '', { flag: 'wx' })
  return name
}

// Añade un trozo solo si empieza donde termina el archivo: repetir un trozo no lo duplica.
const busy = new Set()
async function append(name, offset, stream, total) {
  if (busy.has(name)) fail('Ese trozo ya se está subiendo', 409)
  busy.add(name)
  try {
    const have = await size(name)
    if (have !== offset) return { size: have }
    let got = 0
    const out = fs.createWriteStream(file(name), { flags: 'r+', start: offset })
    try {
      for await (const c of stream) {
        got += c.length
        if (got > CHUNK || offset + got > total) fail('El trozo es más grande de lo esperado')
        if (!out.write(c)) await new Promise(r => out.once('drain', r))
      }
      await new Promise((ok, bad) => out.end(e => (e ? bad(e) : ok())))
    } catch (e) {
      out.destroy()
      await fsp.truncate(file(name), offset).catch(() => {})
      throw e
    }
    return { size: offset + got }
  } finally { busy.delete(name) }
}

const rename = async (from, ext) => { const to = from.replace(/\.\w+$/, `.${ext}`); await fsp.rename(file(from), file(to)); return to }

module.exports = { CHUNK, NAME, dir, file, create, size, remove, url, localPath, space, reserve, append, rename }
