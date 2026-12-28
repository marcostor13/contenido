// Llamadas a ffmpeg y ffprobe. Sin shell: los argumentos van en lista.
const { spawn } = require('child_process')
const { fail } = require('./config')

function run(cmd, args, { timeout = 30 * 60_000, cwd, binary = false } = {}) {
  return new Promise((ok, bad) => {
    const p = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    const out = []; let err = ''
    const timer = setTimeout(() => p.kill('SIGKILL'), timeout)
    p.stdout.on('data', d => out.push(d))
    p.stderr.on('data', d => { err = (err + d).slice(-400_000) })
    p.on('error', e => { clearTimeout(timer); bad(new Error(`${cmd} no está disponible (${e.code})`)) })
    p.on('close', code => {
      clearTimeout(timer)
      const buf = Buffer.concat(out)
      if (code === 0) return ok({ out: binary ? buf : buf.toString(), err })
      console.error(`[${cmd}] código ${code}:`, err.slice(-1500))
      bad(Object.assign(new Error(code === null ? 'El video tardó demasiado en procesarse' : 'No se pudo procesar el video'), { status: 400 }))
    })
  })
}
const ff = (args, opt) => run('ffmpeg', ['-hide_banner', '-nostdin', '-y', ...args], opt)

async function probe(path) {
  let j
  try { j = JSON.parse((await run('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', path], { timeout: 60_000 })).out) }
  catch (e) { if (!e.status) throw e; fail('El archivo no es un video que se pueda leer') }
  const v = j.streams.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic)
  const a = j.streams.find(s => s.codec_type === 'audio' && Number(s.channels) > 0)
  if (!v) fail('El archivo no tiene imagen')
  return { duration: Number(j.format.duration || v.duration) || 0, audio: !!a, width: v.width, height: v.height, hdr: ['arib-std-b67', 'smpte2084'].includes(v.color_transfer) }
}

const extractAudio = (path, to) => ff(['-i', path, '-map', '0:a:0', '-vn', '-af', 'aresample=async=1:first_pts=0', '-ac', '1', '-ar', '16000', '-b:a', '64k', to], { timeout: 10 * 60_000 })

// Silencios en segundos. El umbral se adapta al ruido de fondo de cada grabación.
async function silences(audio) {
  const mean = Number((await ff(['-i', audio, '-af', 'volumedetect', '-f', 'null', '-'])).err.match(/mean_volume: (-?[\d.]+)/)?.[1] ?? -25)
  const noise = Math.max(-50, Math.min(-28, mean - 14)).toFixed(1)
  const { err } = await ff(['-i', audio, '-af', `silencedetect=noise=${noise}dB:d=0.2`, '-f', 'null', '-'])
  const out = []
  for (const m of err.matchAll(/silence_(start|end): (-?[\d.]+)/g)) {
    if (m[1] === 'start') out.push([Math.max(0, Number(m[2])), Infinity])
    else if (out.length) out[out.length - 1][1] = Number(m[2])
  }
  return out
}

let zscale
const canTonemap = async () => (zscale ??= / zscale /.test((await run('ffmpeg', ['-hide_banner', '-filters'])).out))

// segments: [[cuadroInicial, cuadroFinal)] a 30 fps. El audio se parte en bloques que duran
// justo un cuadro (1600 muestras a 48 kHz): imagen y sonido no se desfasan por los cortes.
async function render({ input, output, segments, assFile, cwd, hdr }) {
  const pick = segments.map(([a, b]) => `between(n,${a},${b - 1})`).join('+')
  const tone = hdr && await canTonemap()
    ? 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,' : ''
  const graph = [
    `[0:v:0]fps=30:start_time=0,select='${pick}',setpts=N/30/TB,${tone}scale=1080:1920:force_original_aspect_ratio=increase:flags=bicubic,crop=1080:1920,setsar=1,format=yuv420p,ass=${assFile}[v]`,
    `[0:a:0]aresample=48000:async=1:first_pts=0,asetnsamples=n=1600:p=1,aselect='${pick}',asetpts=N/SR/TB,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[a]`,
  ].join(';')
  await ff(['-i', input, '-filter_complex', graph, '-map', '[v]', '-map', '[a]',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-maxrate', '8M', '-bufsize', '16M', '-r', '30', '-g', '60', '-threads', process.env.FFMPEG_THREADS || '2',
    '-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-movflags', '+faststart', '-shortest', output], { timeout: 60 * 60_000, cwd })
}

const frame = async (path, at) => (await ff(['-ss', String(at), '-i', path, '-frames:v', '1', '-vf', 'scale=540:-2', '-f', 'image2pipe', '-c:v', 'mjpeg', '-'], { binary: true, timeout: 60_000 })).out

module.exports = { ff, probe, extractAudio, silences, render, frame }
