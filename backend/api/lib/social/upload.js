// Subida directa del navegador a un almacenamiento compatible con S3 (p. ej. Cloudflare R2)
// con una URL firmada (AWS Signature V4 en la query). El video no pasa por este servidor.
const crypto = require('crypto')
const { MAX_VIDEO_BYTES } = require('./http')

const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest()
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())

function presign({ method, url, region, accessKey, secretKey, headers = {}, expires = 900, now = new Date() }) {
  const u = new URL(url)
  const amzDate = now.toISOString().replace(/[-:]|\.\d{3}/g, '')
  const scope = `${amzDate.slice(0, 8)}/${region}/s3/aws4_request`
  const all = { host: u.host, ...headers }
  const names = Object.keys(all).sort()
  const query = Object.entries({
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256', 'X-Amz-Credential': `${accessKey}/${scope}`, 'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expires), 'X-Amz-SignedHeaders': names.join(';'),
  }).map(([k, v]) => `${enc(k)}=${enc(v)}`).sort().join('&')
  const canonical = [method, u.pathname, query, ...names.map(n => `${n}:${all[n]}`), '', names.join(';'), 'UNSIGNED-PAYLOAD'].join('\n')
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, crypto.createHash('sha256').update(canonical).digest('hex')].join('\n')
  const key = [region, 's3', 'aws4_request'].reduce(hmac, hmac(`AWS4${secretKey}`, amzDate.slice(0, 8)))
  return `${u.origin}${u.pathname}?${query}&X-Amz-Signature=${hmac(key, toSign).toString('hex')}`
}

const VARS = ['S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'S3_PUBLIC_URL']
const uploadReady = () => VARS.every(k => process.env[k])

function createUpload(size) {
  if (!uploadReady()) throw Object.assign(new Error('El almacenamiento no está configurado: pega el enlace público del video'), { status: 400 })
  if (!Number.isInteger(size) || size < 1 || size > MAX_VIDEO_BYTES) throw Object.assign(new Error('El video debe pesar menos de 300 MB'), { status: 400 })
  const e = process.env
  const key = `videos/${crypto.randomUUID()}.mp4`
  return {
    uploadUrl: presign({
      method: 'PUT', url: `${e.S3_ENDPOINT.replace(/\/$/, '')}/${e.S3_BUCKET}/${key}`, region: e.S3_REGION || 'auto',
      accessKey: e.S3_ACCESS_KEY_ID, secretKey: e.S3_SECRET_ACCESS_KEY,
      headers: { 'content-length': String(size), 'content-type': 'video/mp4' },
    }),
    videoUrl: `${e.S3_PUBLIC_URL.replace(/\/$/, '')}/${key}`,
  }
}

module.exports = { presign, createUpload, uploadReady }
