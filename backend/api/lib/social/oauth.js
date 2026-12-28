// Conexión por OAuth. authorizeUrl() arma la dirección; exchange() canjea el código y
// devuelve cuentas: [{ channel, accountId, name, secrets, group }]. Si una cuenta de Meta
// administra varias Páginas, cada Página es un `group` y el administrador elige una.
const { AuthError, TIKTOK, YOUTUBE, GRAPH, GRAPH_VERSION, call, form, bearer, check, checkGraph, checkGoogle, checkTiktok, graphGet, txt } = require('./http')
const { env } = require('./tokens')

const redirectUri = () => `${env('API_PUBLIC_URL').replace(/\/$/, '')}/api/social/callback`

const PROVIDERS = {
  meta: {
    channels: ['facebook', 'instagram'],
    env: ['META_APP_ID', 'META_APP_SECRET'],
    needs: 'App de Meta con pages_show_list, pages_manage_posts, pages_read_engagement, instagram_basic instagram_content_publish, y para las métricas read_insights e instagram_manage_insights. Instagram debe ser cuenta profesional enlazada a la Página.',
    url: (state) => [`https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`, {
      client_id: env('META_APP_ID'), response_type: 'code', state, redirect_uri: redirectUri(),
      scope: 'pages_show_list,pages_manage_posts,pages_read_engagement,instagram_basic,instagram_content_publish,read_insights,instagram_manage_insights',
    }],
    async exchange(code) {
      const app = { client_id: env('META_APP_ID'), client_secret: env('META_APP_SECRET') }
      const short = checkGraph('Meta (código)', await call(`${GRAPH}/oauth/access_token`, form({ ...app, redirect_uri: redirectUri(), code })))
      // Con un token de usuario de larga duración, el token de Página que sale no vence.
      const long = checkGraph('Meta (token)', await call(`${GRAPH}/oauth/access_token`, form({
        ...app, grant_type: 'fb_exchange_token', fb_exchange_token: txt(short.access_token),
      })))
      const pages = (await graphGet('me/accounts?limit=100&fields=id,name,access_token,instagram_business_account{id,username}',
        txt(long.access_token), 'Meta (Páginas)')).data || []
      if (!pages.length) throw new AuthError('Meta no devolvió ninguna Página. Márcala al autorizar; si está en un portafolio comercial, la app puede necesitar también el permiso business_management')
      return pages.flatMap(p => {
        const ig = p.instagram_business_account
        const secrets = { token: p.access_token }
        return [
          { channel: 'facebook', accountId: p.id, name: p.name, secrets, group: p.id },
          ...(ig ? [{ channel: 'instagram', accountId: ig.id, name: `@${ig.username}`, secrets, group: p.id }] : []),
        ]
      })
    },
  },
  linkedin: {
    channels: ['linkedin'],
    env: ['LINKEDIN_CLIENT_ID', 'LINKEDIN_CLIENT_SECRET'],
    needs: 'App de LinkedIn con los productos «Share on LinkedIn» y «Sign In with LinkedIn using OpenID Connect». Publica en tu perfil personal; no requiere revisión.',
    url: (state) => ['https://www.linkedin.com/oauth/v2/authorization', {
      client_id: env('LINKEDIN_CLIENT_ID'), response_type: 'code', state, redirect_uri: redirectUri(),
      scope: 'openid profile w_member_social',
    }],
    async exchange(code) {
      const t = check('LinkedIn (código)', await call('https://www.linkedin.com/oauth/v2/accessToken', form({
        grant_type: 'authorization_code', code, redirect_uri: redirectUri(),
        client_id: env('LINKEDIN_CLIENT_ID'), client_secret: env('LINKEDIN_CLIENT_SECRET'),
      }))).body
      const me = check('LinkedIn (perfil)', await call('https://api.linkedin.com/v2/userinfo', { headers: bearer(t.access_token) })).body
      return [{ channel: 'linkedin', accountId: `urn:li:person:${me.sub}`, name: txt(me.name), secrets: { token: t.access_token }, group: me.sub }]
    },
  },
  tiktok: {
    channels: ['tiktok'],
    env: ['TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET'],
    needs: 'App de TikTok con Login Kit y Content Posting API (user.info.basic y video.upload). El video llega como borrador, que no necesita auditoría.',
    url: (state) => ['https://www.tiktok.com/v2/auth/authorize/', {
      client_key: env('TIKTOK_CLIENT_KEY'), response_type: 'code', state, redirect_uri: redirectUri(),
      scope: 'user.info.basic,video.upload',
    }],
    async exchange(code) {
      const r = check('TikTok (código)', await call(`${TIKTOK}/oauth/token/`, form({
        client_key: env('TIKTOK_CLIENT_KEY'), client_secret: env('TIKTOK_CLIENT_SECRET'),
        grant_type: 'authorization_code', code, redirect_uri: redirectUri(),
      }))).body
      if (!r.refresh_token) throw new AuthError(`TikTok (código): ${txt(r.error_description) || 'no dio el token'}`)
      const { user = {} } = checkTiktok('TikTok (cuenta)', await call(`${TIKTOK}/user/info/?fields=open_id,display_name`, { headers: bearer(r.access_token) }))
      return [{ channel: 'tiktok', accountId: r.open_id, name: txt(user.display_name), secrets: { refreshToken: r.refresh_token }, group: r.open_id }]
    },
  },
  google: {
    channels: ['youtube'],
    env: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
    needs: 'App de Google con YouTube Data API v3 y YouTube Analytics API (youtube.upload, youtube.readonly y yt-analytics.readonly). Pon la pantalla de consentimiento en producción: en «Prueba» el acceso vence a los 7 días.',
    url: (state) => ['https://accounts.google.com/o/oauth2/v2/auth', {
      client_id: env('GOOGLE_CLIENT_ID'), response_type: 'code', state, redirect_uri: redirectUri(),
      scope: 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/yt-analytics.readonly',
      access_type: 'offline', prompt: 'consent', // sin esto Google no devuelve el refresh token
    }],
    async exchange(code) {
      const t = check('Google (código)', await call('https://oauth2.googleapis.com/token', form({
        grant_type: 'authorization_code', code, redirect_uri: redirectUri(),
        client_id: env('GOOGLE_CLIENT_ID'), client_secret: env('GOOGLE_CLIENT_SECRET'),
      }))).body
      if (!t.refresh_token) throw new AuthError('Google no dio el refresh token: vuelve a conectar')
      const ch = checkGoogle('YouTube (canal)', await call(`${YOUTUBE}/channels?part=id,snippet&mine=true`, { headers: bearer(t.access_token) })).body.items?.[0]
      if (!ch) throw new AuthError('Esa cuenta de Google no tiene canal de YouTube')
      return [{ channel: 'youtube', accountId: ch.id, name: txt(ch.snippet?.title), secrets: { refreshToken: t.refresh_token }, group: ch.id }]
    },
  },
}

const providerOf = (channel) => Object.keys(PROVIDERS).find(p => PROVIDERS[p].channels.includes(channel))
const configured = (provider) => ['API_PUBLIC_URL', 'SECRETS_KEY', ...PROVIDERS[provider].env].filter(k => !process.env[k])

function authorizeUrl(provider, state) {
  const [base, params] = PROVIDERS[provider].url(state)
  return `${base}?${new URLSearchParams(params)}`
}

module.exports = { PROVIDERS, providerOf, configured, authorizeUrl, exchange: (provider, code) => PROVIDERS[provider].exchange(code) }
