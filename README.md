# Contenido

Sistema para producir videos cortos con Claude: de lo que pregunta la gente a un video publicado y
medido. **Nada se publica sin tu aprobación.**

```
ideas → guion → grabas → edición → revisas → publicación → confirmación → métricas → aprendizajes ─┐
  └────────────────────────────────────────────────────────────────────────────────────────────────┘
```

| Pestaña | Qué hace |
|---|---|
| **Ideas** | El radar lee comentarios públicos de TikTok y YouTube sobre tus temas y los agrupa en preguntas, quejas y deseos, con enlace a la fuente. La matriz compara cada video de tus creadores de referencia con la mediana de ese creador y extrae qué se repite en los que destacan |
| **Guiones** | De una idea a un guion de 30-60 s con textos para cada red. El código rechaza precios fuera de tu lista, porcentajes sin fuente, frases prohibidas y parecido con los videos de referencia |
| **Videos** | Subes lo grabado: transcribe, quita silencios y tomas repetidas, pone subtítulos y rótulos y lo deja en 1080×1920. Corriges tocando palabras. Un estilo se puede copiar de un video de referencia |
| **Publicar** | YouTube, Facebook, Instagram, LinkedIn y TikTok (borrador), con comprobación de que salió |
| **Resultados** | Métricas a las 24 h, 7 y 28 días, clics por red, y los contactos y ventas que anotes. El informe saca aprendizajes que entran en los guiones siguientes |

**Estado:** probado de principio a fin con los servicios simulados y ffmpeg real. Ni Claude, ni Apify, ni
la transcripción, ni las redes se han llamado todavía con claves reales.

## Puesta en marcha (Coolify)

1. **Web:** Dockerfile de `/frontend`, puerto 80. Pasa `/api/` al backend por el alias de red `contenido-api`.
2. **API:** Dockerfile de `/backend`, puerto 3000, alias `contenido-api`, **un volumen persistente en `/data`**
   y las variables de `backend/.env.example`. Una sola instancia: la cola de trabajos no se reparte.
3. En **Ajustes**: comprueba la clave de Claude y define temas, creadores, oferta, precios y topes.
4. En **Redes**: conecta cada una (ver [docs/publicacion.md](docs/publicacion.md)).

## Reglas del sistema

- Claude decide y responde en JSON validado; el código ejecuta y comprueba.
- Topes de gasto: US$ al mes en Apify (al llegar se detiene y avisa) y llamadas a Claude al día.
- De los comentarios se guarda solo el texto, sin autor, y se borra a los 90 días.
- Con menos de 5 piezas, un aprendizaje es una hipótesis hasta que tú lo des por bueno.
- Los trabajos van de uno en uno. Si el servidor se reinicia, el que estaba a medias queda como fallido y se reintenta a mano.
- La grabación no es pública. El video editado sí lo es para quien tenga su enlace, porque Meta lo descarga de ahí.
- La corrida semanal viene apagada.

## Límites

- Grabación de hasta 1 GB y 10 minutos. Publicación: MP4 de hasta 300 MB; en Facebook, hasta 90 s.
- LinkedIn personal y TikTok no dan métricas por API: se anotan a mano.
- Las grabaciones se conservan hasta que borras el video.

## Código

`backend/api/lib/studio/`: `radar`, `matrix`, `scripts` + `quality`, `editor` + `cuts` + `styles` + `ffmpeg`,
`learn`, `jobs`, y las puertas a servicios `claude`, `apify`, `transcribe`, `media`. Publicación en
`backend/api/lib/social/`. Panel en `frontend/src/components/`.

```bash
cd backend && npm test
```

Con `MONGODB_TEST_URI=mongodb://127.0.0.1:27017` prueba también contra un MongoDB desechable.
