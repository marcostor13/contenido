// Tokens de acceso de TikTok y Google a partir del refresh token guardado.
const { AuthError, TIKTOK, call, form, failIfDown, errText, txt } = require('./http')

const env = (name) => {
  if (!process.env[name]) throw new Error(`Falta ${name} en el servidor`)
  return process.env[name]
}

// TikTok rota el refresh token: el nuevo se guarda ANTES de hacer cualquier otra cosa.
// ctx.withSecrets lee y guarda en exclusiva, para que cron y panel no se pisen el token.
const tiktokToken = (ctx) => ctx.withSecrets(async (s, save) => {
  const r = await call(`${TIKTOK}/oauth/token/`, form({
    client_key: env('TIKTOK_CLIENT_KEY'), client_secret: env('TIKTOK_CLIENT_SECRET'),
    grant_type: 'refresh_token', refresh_token: s.refreshToken || '',
  }))
  failIfDown('TikTok', r)
  if (r.status >= 400 || !r.body.access_token) throw new AuthError(`TikTok (token): ${errText(r.body)}`)
  const refreshToken = txt(r.body.refresh_token)
  if (refreshToken && refreshToken !== s.refreshToken) await save({ ...s, refreshToken })
  return { token: txt(r.body.access_token), scopes: txt(r.body.scope).split(/[\s,]+/).filter(Boolean) }
})

const googleToken = (ctx) => ctx.withSecrets(async (s) => {
  const r = await call('https://oauth2.googleapis.com/token', form({
    client_id: env('GOOGLE_CLIENT_ID'), client_secret: env('GOOGLE_CLIENT_SECRET'),
    grant_type: 'refresh_token', refresh_token: s.refreshToken || '',
  }))
  failIfDown('YouTube', r)
  if (r.status >= 400 || !r.body.access_token) throw new AuthError(`YouTube (token): ${errText(r.body)}`)
  return { token: txt(r.body.access_token), scopes: txt(r.body.scope).split(' ').filter(Boolean) }
})

// Token fijo de Meta y LinkedIn.
const storedToken = (ctx) => ctx.withSecrets(async (s) => {
  if (!s.token) throw new AuthError('Falta el token: vuelve a conectar la red')
  return s.token
})

module.exports = { env, tiktokToken, googleToken, storedToken }
