// Escapa un valor para insertarlo en HTML, como texto o dentro de un atributo entre
// comillas. Todo lo que viene de la API pasa por aquí antes de llegar a innerHTML.
const MAP: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

export const esc = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, c => MAP[c])

export const articleUrl = (slug: unknown): string => '/article/' + esc(encodeURIComponent(String(slug ?? '')))
