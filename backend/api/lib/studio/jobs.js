// Trabajos en segundo plano, de uno en uno: el servidor no aguanta dos ediciones a la vez.
// Van en la base para que el panel los vea y sobrevivan a un reinicio.
function createJobs(x, handlers) {
  let running = false, again = false
  const boot = +x.now()

  async function enqueue(type, ref = null, data = {}) {
    const same = await x.repo.find('jobs', { type, ref, status: ['queued', 'running'] }, { limit: 1 })
    if (same.length) throw Object.assign(new Error('Eso ya está en marcha'), { status: 409 })
    const id = await x.repo.insert('jobs', { type, ref, data, status: 'queued', message: null, createdAt: x.now() })
    kick()
    return id
  }

  function kick() {
    if (running) { again = true; return }
    running = true
    work().catch(e => console.error('[trabajos]', e.message)).finally(() => { running = false; if (again) { again = false; kick() } })
  }

  async function work() {
    for (;;) {
      const [job] = await x.repo.find('jobs', { status: 'queued' }, { limit: 1, sort: { createdAt: 1 } })
      if (!job) return
      if (!await x.repo.update('jobs', job._id, { status: 'running', startedAt: x.now() }, { status: 'queued' })) continue
      await runOne(job)
    }
  }

  async function runOne(job) {
    try {
      const r = await handlers[job.type](x, job.ref, job.data)
      await x.repo.update('jobs', job._id, { status: 'done', message: r?.message || r || 'Listo', result: r?.ref || null, endedAt: x.now() })
    } catch (e) {
      // Los errores previstos llevan `status` o vienen de las redes; el resto no se enseña.
      const known = e.status || /^(DownError|PermanentError|AuthError)$/.test(e.constructor.name)
      if (!known) console.error(`[trabajos] ${job.type}:`, e)
      const message = known ? e.message : 'Error interno: revisa el registro del servidor'
      await x.repo.update('jobs', job._id, { status: 'error', message, endedAt: x.now() })
      if (['analyze', 'render', 'style'].includes(job.type)) await x.repo.update('videos', job.ref, { status: 'error', step: null, error: message })
    }
  }

  // Lo que quedó a medias por un reinicio se marca como fallido: se puede reintentar.
  async function recover() {
    for (const j of await x.repo.find('jobs', { status: 'running' })) {
      if (+new Date(j.startedAt || 0) >= boot) continue // es de este proceso
      const message = 'El servidor se reinició a mitad: vuelve a intentarlo'
      await x.repo.update('jobs', j._id, { status: 'error', message, endedAt: x.now() })
      if (['analyze', 'render', 'style'].includes(j.type)) await x.repo.update('videos', j.ref, { status: 'error', step: null, error: message })
    }
    kick()
  }

  const idle = async () => { while (running || again) await new Promise(r => setTimeout(r, 5)) }
  return { enqueue, recover, idle }
}

module.exports = { createJobs }
