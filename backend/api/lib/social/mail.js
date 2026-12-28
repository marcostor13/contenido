// Avisos por correo con Resend. Sin configurar, el aviso queda solo en el panel.
const { call, json, bearer } = require('./http')

module.exports = async function sendMail(subject, text) {
  const { RESEND_API_KEY, ALERT_EMAIL_FROM, ALERT_EMAIL_TO } = process.env
  if (!RESEND_API_KEY || !ALERT_EMAIL_FROM || !ALERT_EMAIL_TO) return console.warn('[social] correo sin configurar:', subject)
  try {
    const r = await call('https://api.resend.com/emails', json('POST', {
      from: ALERT_EMAIL_FROM, to: [ALERT_EMAIL_TO], subject, text,
    }, bearer(RESEND_API_KEY)))
    if (r.status >= 400) console.error('[social] el correo no salió: HTTP', r.status)
  } catch (e) {
    console.error('[social] el correo no salió:', e.message)
  }
}
