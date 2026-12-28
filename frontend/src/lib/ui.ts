// Utilidades del panel. Todo texto se inserta con textContent, nunca con innerHTML: hay
// mensajes de las redes, comentarios de terceros y respuestas de la IA.
export const API = import.meta.env.PUBLIC_API_URL || ''
const TOKEN = 'admin_jwt'
export const token = { get: () => localStorage.getItem(TOKEN) || '', set: (t: string) => localStorage.setItem(TOKEN, t), clear: () => localStorage.removeItem(TOKEN) }
export const authHeader = () => ({ Authorization: 'Bearer ' + token.get() })
export const $ = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T

export async function send(path: string, init: RequestInit) {
  const res = await fetch(`${API}/api/${path}`, { ...init, headers: { ...authHeader(), ...init.headers } })
  const data = await res.json().catch(() => ({}))
  if (res.status === 401) { token.clear(); location.reload() }
  if (!res.ok) throw new Error(data.error || 'No se pudo completar')
  return data
}
export const client = (base: string) => (method: string, path: string, body?: unknown) =>
  send(`${base}/${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })

export type Child = Node | string | null | undefined | false
export function el(tag: string, props: Record<string, any> = {}, ...children: Child[]) {
  const { style, ...rest } = props
  const n = Object.assign(document.createElement(tag), rest)
  if (style) n.style.cssText = style
  n.append(...children.filter((c): c is Node | string => c != null && c !== false))
  return n
}
export const GREEN = '#4ade80', AMBER = '#fbbf24', RED = '#f87171', GRAY = 'var(--muted)'
export const NAMES: Record<string, string> = { youtube: 'YouTube', facebook: 'Facebook', instagram: 'Instagram', linkedin: 'LinkedIn', tiktok: 'TikTok' }

export const line = (text: string, color = GRAY) => el('div', { textContent: text, className: 'line', style: `color:${color}` })
export const link = (href: string, text: string) => el('a', { href, target: '_blank', rel: 'noopener', textContent: text, className: 'link' })
export const button = (text: string, onclick: () => unknown, cls = 'btn ghost') => {
  const b = el('button', { type: 'button', textContent: text, className: cls + ' small' }) as HTMLButtonElement
  b.onclick = async () => {
    b.disabled = true
    try { await onclick() } catch (e: any) { alert(e.message) }
    b.disabled = false
  }
  return b
}
export const row = (...c: Child[]) => el('div', { className: 'actions' }, ...c)
export const badge = (text: string, color: string) => el('span', { textContent: text, className: 'badge', style: `color:${color}` })
export const card = (...c: Child[]) => el('div', { className: 'card' }, ...c)
export const head = (title: string, b: Child) => el('div', { className: 'head' }, el('strong', { textContent: title }), b)
export const details = (title: string, ...c: Child[]) => el('details', {}, el('summary', { textContent: title }), ...c)
export const empty = (text: string) => el('p', { className: 'empty', textContent: text })
export const when = (d: string) => new Date(d).toLocaleString('es', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
export const failed = (id: string) => (e: Error) => $(id).replaceChildren(line(e.message, RED))

let ids = 0
export function field(label: string, value: string, opts: { rows?: number, type?: string, max?: number, hint?: string, on?: (v: string) => void } = {}) {
  const id = `f${++ids}`
  const input = el(opts.rows ? 'textarea' : 'input', { id, className: 'input', value, ...(opts.rows ? { rows: opts.rows } : { type: opts.type || 'text' }), ...(opts.max ? { maxLength: opts.max } : {}) }) as HTMLInputElement
  if (opts.on) input.addEventListener('input', () => opts.on!(input.value))
  return { input, node: el('div', { className: 'field' }, el('label', { className: 'label', htmlFor: id, textContent: label }), input, opts.hint && line(opts.hint)) }
}
export function select(options: [string, string][], value: string, label?: string) {
  const id = `f${++ids}`
  const s = el('select', { id, className: 'input' }) as HTMLSelectElement
  s.append(...options.map(([v, t]) => new Option(t, v)))
  s.value = value
  return { input: s, node: el('div', { className: 'field' }, label ? el('label', { className: 'label', htmlFor: id, textContent: label }) : null, s) }
}
export const goTab = (tab: string) => document.querySelector<HTMLElement>(`[data-tab="${tab}"]`)!.click()
