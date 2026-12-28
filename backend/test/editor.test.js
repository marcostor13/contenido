// Edición: cortes, subtítulos y una pasada completa con ffmpeg de verdad.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Readable } = require('node:stream')
const { spawnSync } = require('node:child_process')
const h = require('./helpers')
process.env.MEDIA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'media-'))
const { memoryRepo } = require('../api/lib/repo')
const { createStudio } = require('../api/lib/studio')
const { removedSet, keepSegments, lengthOf, mapTime, keptWords } = require('../api/lib/studio/cuts')
const { buildAss, cleanStyle, BASE } = require('../api/lib/studio/styles')
const editor = require('../api/lib/studio/editor')
const media = require('../api/lib/studio/media')
test.after(() => fs.rmSync(process.env.MEDIA_DIR, { recursive: true, force: true }))

const w = (text, start, end) => ({ text, start, end })
const words = [w('uno', 1, 1.5), w('dos', 1.6, 2), w('tres', 5, 5.5), w('cuatro', 5.6, 6)]
const base = { words, removed: new Set(), silences: [[0, 1], [2, 5], [6, 8]], duration: 8, maxSilence: 0.4 }

test('cortes: en orden, sin solaparse, y ninguna palabra partida', () => {
  const seg = keepSegments(base)
  seg.forEach(([a, b], i) => { assert.ok(a < b); if (i) assert.ok(a > seg[i - 1][1]) })
  for (const x of words) assert.ok(seg.some(([a, b]) => a <= x.start * 30 && b >= x.end * 30), x.text)
  assert.ok(Math.abs(lengthOf(seg) - 2.6) < 0.25, String(lengthOf(seg)))
})

test('cortes: un silencio mal detectado encima de una palabra no la borra', () => {
  const seg = keepSegments({ ...base, silences: [[0, 8]] })
  for (const x of words) assert.ok(seg.some(([a, b]) => a <= x.start * 30 && b >= x.end * 30), x.text)
})

test('cortes: lo quitado desaparece y lo inválido se ignora', () => {
  const removed = removedSet([{ from: 1, to: 2 }, { from: 3, to: 1 }, { from: -1, to: 0 }, { from: 0, to: 99 }, { from: 1.5, to: 2 }], 4)
  assert.deepEqual([...removed], [1, 2])
  const seg = keepSegments({ ...base, removed })
  assert.ok(!seg.some(([a, b]) => a < 1.9 * 30 && b > 1.75 * 30))
  assert.deepEqual(keptWords(words, removed, seg).map(x => x.text), ['uno', 'cuatro'])
  const k = keptWords(words, removed, seg)
  assert.ok(k[1].start >= k[0].end && k[1].end <= lengthOf(seg) + 0.01)
  assert.equal(mapTime(seg, 99), lengthOf(seg))
})

test('subtítulos: el texto no puede inyectar órdenes y los valores del estilo se acotan', () => {
  const a = buildAss([w('ho{\\pos(0,0)}la\\N', 0, 1)], [{ start: 0, text: 'a{\\b1}\nDialogue: x' }], cleanStyle(BASE))
  assert.doesNotMatch(a, /\{\\pos\(0,0\)\}|\\N|\{\\b1\}/)
  assert.equal(a.split('\n').filter(l => l.startsWith('Dialogue')).length, 2)
  const s = cleanStyle({ font: 'x,&H', color: 'rojo', size: 9999, maxSilence: -4 })
  assert.deepEqual([s.font, s.color, s.size, s.maxSilence], ['Montserrat', '#FFFFFF', 140, 0.1])
})

test('subida por trozos: repetir uno no lo duplica y no se puede pasar del tamaño', async () => {
  const name = await media.reserve(10)
  assert.deepEqual(await media.append(name, 0, Readable.from([Buffer.from('hola ')]), 10), { size: 5 })
  assert.deepEqual(await media.append(name, 0, Readable.from([Buffer.from('hola ')]), 10), { size: 5 })
  await assert.rejects(media.append(name, 5, Readable.from([Buffer.from('demasiado')]), 10), /más grande/)
  assert.equal(await media.size(name), 5)
  assert.throws(() => media.file('../../etc/passwd'), /inválido/)
  assert.equal(media.localPath('https://api.test/api/media/../x'), null)
})

const has = spawnSync('ffmpeg', ['-version']).status === 0
test('imagen y sonido siguen juntos tras los cortes, aunque la imagen empiece tarde', { skip: !has, timeout: 60_000 }, async () => {
  // Destello y pitido a la vez en 3 s y 6 s; la pista de imagen arranca 0,4 s después.
  const dir = process.env.MEDIA_DIR, src = path.join(dir, 'sync.mkv'), out = path.join(dir, 'sync.mp4')
  const on = (t) => `between(${t},3,3.2)+between(${t},6,6.2)`
  const make = (...args) => { const r = spawnSync('ffmpeg', ['-y', '-v', 'error', ...args]); assert.equal(r.status, 0, r.stderr.toString()) }
  make('-f', 'lavfi', '-i', `color=black:s=360x640:r=29.97:d=9,drawbox=c=white:t=fill:enable='${on('t')}',trim=start=0.4,setpts=PTS-STARTPTS`, '-c:v', 'libx264', '-preset', 'ultrafast', path.join(dir, 'v.mkv'))
  make('-itsoffset', '0.4', '-i', path.join(dir, 'v.mkv'), '-f', 'lavfi', '-i', `aevalsrc='if(${on('t')},0.5*sin(6000*t),0)':s=44100:d=9`, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', src)
  fs.writeFileSync(path.join(dir, 's.ass'), buildAss([], [], cleanStyle(BASE)))
  await require('../api/lib/studio/ffmpeg').render({ input: src, output: out, segments: [[30, 120], [150, 240]], assFile: 's.ass', cwd: dir })
  const log = (args) => spawnSync('ffmpeg', ['-hide_banner', '-i', out, ...args, '-f', 'null', '-']).stderr.toString()
  const flash = [...log(['-vf', 'blackdetect=d=0.1:pix_th=0.3']).matchAll(/black_end:([\d.]+)/g)].map(m => Number(m[1])).slice(0, 2)
  const beep = [...log(['-af', 'silencedetect=noise=-30dB:d=0.3']).matchAll(/silence_end: ([\d.]+)/g)].map(m => Number(m[1])).slice(0, 2)
  assert.deepEqual([flash.length, beep.length], [2, 2])
  flash.forEach((f, i) => assert.ok(Math.abs(f - beep[i]) < 0.06, `destello ${f}, pitido ${beep[i]}`))
})
test('de la grabación al video vertical, con ffmpeg', { skip: !has, timeout: 180_000 }, async () => {
  // 8 s, horizontal, a 25 fps: tono en 1–3 y 5–7 s, silencio en el resto.
  const src = path.join(process.env.MEDIA_DIR, 'grabado.mov')
  const made = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=25:d=8', '-f', 'lavfi', '-i',
    "aevalsrc='if(between(t,1,3)+between(t,5,7),0.4*sin(880*t),0.0005*random(0))':s=44100:d=8", '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', src])
  assert.equal(made.status, 0, made.stderr.toString())
  const file = fs.readFileSync(src)
  const said = [w('uno', 1, 1.9), w('dos', 2, 2.95), w('tres', 5, 5.9), w('cuatro', 6, 6.95)]
  const s = createStudio({
    repo: memoryRepo(), store: h.memoryStore(), mail: async () => {},
    transcribe: async (a) => { assert.ok(fs.statSync(a).size > 1000); return structuredClone(said) },
    ask: async (_x, q) => { assert.match(q.input, /0:uno 1:dos/); return { remove: [{ from: 1, to: 1, reason: 'repetida' }], labels: [{ word: 2, text: 'Rótulo' }, { word: 88, text: 'x' }], fixes: [{ word: 0, text: 'Únó' }] } },
  })
  const { id } = await editor.startUpload(s.x, { size: file.length })
  await editor.appendChunk(s.x, id, 0, Readable.from([file.subarray(0, 5000)]))
  await assert.rejects(editor.finishUpload(s.x, id), /completo/)
  await editor.appendChunk(s.x, id, 5000, Readable.from([file.subarray(5000)]))
  await editor.finishUpload(s.x, id); await s.jobs.idle()

  const v = await s.x.repo.get('videos', id)
  assert.equal(v.status, 'ready', v.error)
  assert.deepEqual([v.removed, v.labels.length, v.words[0].text], [[1], 1, 'Únó'])
  const out = JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', media.file(v.out)]).stdout)
  const [vid, aud] = ['video', 'audio'].map(t => out.streams.find(x => x.codec_type === t))
  assert.deepEqual([vid.codec_name, vid.width, vid.height, vid.pix_fmt, aud.codec_name], ['h264', 1080, 1920, 'yuv420p', 'aac'])
  assert.ok(Math.abs(Number(vid.duration) - v.outSeconds) < 0.05, `${vid.duration} ≠ ${v.outSeconds}`)
  assert.ok(Math.abs(Number(vid.duration) - Number(aud.duration)) < 0.08, 'imagen y sonido duran lo mismo')
  assert.ok(v.outSeconds > 3 && v.outSeconds < 4, String(v.outSeconds))

  // Corregir vuelve a renderizar y borra el archivo anterior.
  await editor.saveEdit(s.x, { id, removed: [], texts: ['a', 'b', 'c', 'd'], labels: [] })
  await assert.rejects(editor.saveEdit(s.x, { id, removed: [] }), /procesando/)
  await s.jobs.idle()
  const v2 = await s.x.repo.get('videos', id)
  assert.ok(v2.status === 'ready' && v2.out !== v.out && v2.outSeconds > v.outSeconds)
  assert.ok(!fs.existsSync(media.file(v.out)))

  // Un borrador que lo usa impide borrarlo.
  await s.x.store.insertPiece({ videoUrl: media.url(v2.out), posts: { youtube: { status: 'pending' } } })
  await assert.rejects(editor.removeVideo(s.x, id), /pieza sin publicar/)
})
