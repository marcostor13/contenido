# Publicación verificada en redes (Fase 1)

Publica un video vertical en YouTube, Facebook, Instagram, LinkedIn (perfil personal) y TikTok
(borrador), y confirma que salió. Nada se publica sin pulsar **Aprobar y publicar**.

**Estado:** probado con las redes simuladas. **Nunca se ha ejecutado contra las API reales.** La fase
se cierra cuando una pieza real quede confirmada en cada red. LinkedIn personal no se puede
confirmar por API: hay que mirarlo a mano.

## Puesta en marcha

1. **Variables.** Copia el bloque «Publicación en redes» de `backend/.env.example`. Genera `SECRETS_KEY`
   y guárdala aparte: si se pierde, hay que volver a conectar todas las redes.
2. **Apps de desarrollador.** En todas, la URL de redirección es `<API_PUBLIC_URL>/api/social/callback`.

   | Red | Productos y permisos |
   |---|---|
   | YouTube | YouTube Data API v3: `youtube.upload`, `youtube.readonly`. Pantalla de consentimiento **en producción**; en «Prueba» el acceso vence a los 7 días |
   | Facebook e Instagram | `pages_show_list`, `pages_manage_posts`, `pages_read_engagement`, `instagram_basic`, `instagram_content_publish`. Instagram profesional, enlazado a la Página |
   | LinkedIn | «Share on LinkedIn» y «Sign In with LinkedIn using OpenID Connect» |
   | TikTok | Login Kit y Content Posting API: `user.info.basic`, `video.upload` |

3. **Videos.** Un bucket compatible con S3 (p. ej. Cloudflare R2) con lectura pública y esta regla CORS:

   ```json
   [{ "AllowedOrigins": ["https://<dominio del panel>"], "AllowedMethods": ["PUT"], "AllowedHeaders": ["content-type"] }]
   ```

   Sin bucket, el panel acepta un enlace https público a un MP4. Meta descarga el video desde ese enlace.
4. **Correo.** Resend, opcional. Sin él, los avisos solo se ven en el panel.
5. En el panel: **Redes** → Conectar → Comprobar. Después **Publicar**.

Primera prueba real: empieza por TikTok (queda en borrador) y sigue de una red en una.

## Cómo decide

| Estado en el panel | Qué significa | Qué hace el sistema |
|---|---|---|
| Por confirmar | La red la aceptó | Reconsulta cada 15 minutos |
| Confirmada | Es pública | Guarda el enlace y no la vuelve a consultar |
| Falta un paso | Borrador de TikTok, YouTube no público | Reconsulta durante 24 h |
| Sin confirmar | La red no deja leerla o pasaron 24 h | Correo si venció el plazo |
| Falló | No salió, o la red la rechazó después | Motivo, correo y «Reintentar» |
| No se sabe si salió | Se cortó justo al publicar | Correo; **nunca** se reintenta solo |

- Los fallos pasajeros **anteriores** al paso final se intentan hasta 3 veces. El paso final no se repite,
  salvo ante un 429, que la red rechaza sin publicar.
- Si la red ya dio un id antes del corte (Facebook, TikTok), la verificación resuelve la duda.
- Los tokens se guardan con AES-256-GCM, atados a su red. El panel nunca los recibe.
- El backend debe correr en **una sola instancia**: el turno para renovar el token de TikTok vive en memoria.

## Límites conocidos

- MP4 de hasta 300 MB, que se carga entero en memoria del servidor (salvo en Facebook e Instagram).
  Los reels de Facebook admiten de 3 a 90 s; la duración no se comprueba antes de publicar.
- El acceso de LinkedIn vence (la fecha sale al comprobar) y hay que volver a conectar a mano.
- TikTok solo como borrador: sus normas no aceptan auditar apps de uso interno.
- Sin páginas de empresa de LinkedIn ni métricas.

## Código

`backend/api/social.js` (endpoint) y `backend/api/lib/social/`: `service.js` (estados), `publishers.js`,
`verify.js` (solo lecturas), `oauth.js`, `tokens.js`, `http.js` (clases de error), `crypto.js`, `store.js`,
`upload.js`, `mail.js`, `pieces.js`. Panel: `frontend/src/components/Social.astro`.

```bash
cd backend && npm test
# también contra un MongoDB desechable:
MONGODB_TEST_URI=mongodb://127.0.0.1:27017 npm test
```
