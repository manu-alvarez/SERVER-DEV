import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Alert, Box, Button, Chip, Paper, Stack, Typography } from '@mui/material'
import { browserDiveController } from '../lib/dive'

interface Marker { x: number; y: number }

export default function Dives(): ReactNode {
  const [controller] = useState(browserDiveController)
  const session = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot)
  const video = useRef<HTMLVideoElement>(null)
  const [markers, setMarkers] = useState<Marker[]>([])
  const [ratio, setRatio] = useState('16 / 9')
  const [now, setNow] = useState(Date.now)
  const [videoError, setVideoError] = useState(false)
  const supported = controller.isSupported()
  const active = session.status === 'active'
  const inSession = active || session.status === 'requesting' || session.status === 'paused'
  const stream = controller.getStream()

  useEffect(() => {
    const stop = () => controller.stop()
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') stop() }
    const visibility = () => {
      // Do not keep a live capture in a hidden or background-throttled tab.
      if (document.visibilityState === 'hidden') controller.stop()
      else controller.checkExpiry()
    }
    window.addEventListener('pagehide', stop)
    window.addEventListener('keydown', escape)
    document.addEventListener('visibilitychange', visibility)
    const timer = window.setInterval(() => { setNow(Date.now()); controller.checkExpiry() }, 1000)
    return () => {
      controller.stop()
      window.clearInterval(timer)
      window.removeEventListener('pagehide', stop)
      window.removeEventListener('keydown', escape)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [controller])

  useEffect(() => {
    const target = video.current
    if (!target) return
    let current = true
    target.srcObject = active ? stream : null
    if (active && stream) void target.play().catch(() => { if (current) setVideoError(true) })
    return () => { current = false; target.srcObject = null }
  }, [active, stream])

  const begin = () => {
    setMarkers([]); setRatio('16 / 9'); setVideoError(false); setNow(Date.now())
    void (session.status === 'paused' ? controller.resume() : controller.start())
  }
  const pause = () => { setMarkers([]); controller.pause() }
  const stop = () => { setMarkers([]); controller.stop() }
  const remaining = inSession && session.expiresAt !== null ? Math.max(0, Math.ceil((session.expiresAt - now) / 1000)) : 0
  const labels = { idle: 'Sin sesión', requesting: 'Esperando permiso', active: 'Vista local activa', paused: 'Pausado · sin captura', stopped: 'Detenido', expired: 'Sesión caducada' }

  return (
    <Stack spacing={2.2} sx={{ maxWidth: 1000 }}>
      <Box>
        <Typography variant="h4" sx={{ fontWeight: 800 }}>Dives · Observador local</Typography>
        <Typography color="text.secondary">Previsualización interactiva de pantalla con anotaciones, en tu propio navegador.</Typography>
      </Box>
      <Alert severity="info">
        Esta primera versión no contiene IA, control del ordenador, audio, grabación ni envío de imágenes.
        La elección de pantalla, ventana o pestaña es del navegador. Evita compartir información confidencial.
        No es Skydive ni usa servicios de OpenAI.
      </Alert>
      {!supported && <Alert severity="warning">Captura no disponible aquí. Usa un navegador compatible en HTTPS o localhost. En un teléfono o contexto restringido puede no estar admitida.</Alert>}
      <Paper variant="outlined" sx={{ p: 2 }}>
        <Stack spacing={2}>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ sm: 'center' }}>
            <Chip color={active ? 'success' : 'default'} label={labels[session.status]} />
            {inSession && <Chip variant="outlined" label={`Restan ${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`} />}
            <Box sx={{ flex: 1 }} />
            <Button variant="contained" disabled={!supported || active || session.status === 'requesting'} onClick={begin}>
              {session.status === 'paused' ? 'Reanudar (nuevo permiso)' : 'Compartir pantalla'}
            </Button>
            <Button variant="outlined" disabled={!active} onClick={pause}>Pausar</Button>
            <Button variant="contained" color="error" disabled={!inSession} onClick={stop}>DETENER · Esc</Button>
          </Stack>
          {session.error && <Alert severity="warning" role="status">{session.error}</Alert>}
          {videoError && active && <Alert severity="warning">La reproducción automática no se inició. Usa los controles de vídeo para verla.</Alert>}
          <Box sx={{ position: 'relative', backgroundColor: '#080c16', aspectRatio: ratio, width: '100%', overflow: 'hidden', borderRadius: 2, border: '1px solid', borderColor: 'divider' }}>
            <video ref={video} muted autoPlay playsInline controls={videoError && active} aria-label="Previsualización local"
              style={{ width: '100%', height: '100%', objectFit: 'contain', display: active ? 'block' : 'none' }}
              onLoadedMetadata={event => {
                const v = event.currentTarget
                if (v.videoWidth && v.videoHeight) setRatio(`${v.videoWidth} / ${v.videoHeight}`)
              }}
            />
            {!active && <Typography sx={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', textAlign: 'center', px: 2 }} color="text.secondary">No se muestra ninguna captura.</Typography>}
            {active && !videoError && <svg viewBox="0 0 1000 1000" preserveAspectRatio="none" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', cursor: 'crosshair' }}
              aria-label="Anotaciones visuales locales; haz clic en la imagen para marcar"
              onClick={event => {
                const rect = event.currentTarget.getBoundingClientRect()
                if (!rect.width || !rect.height) return
                const x = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
                const y = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height))
                setMarkers(old => old.length >= 30 ? old : [...old, { x, y }])
              }}>
              {markers.map((point, index) => <g key={index} transform={`translate(${point.x * 1000},${point.y * 1000})`}>
                <line x1="-18" y1="0" x2="18" y2="0" stroke="#22d3ee" strokeWidth="3" vectorEffect="non-scaling-stroke" />
                <line x1="0" y1="-18" x2="0" y2="18" stroke="#22d3ee" strokeWidth="3" vectorEffect="non-scaling-stroke" />
                <text x="20" y="-10" fill="#22d3ee" stroke="#0a1120" strokeWidth="1" paintOrder="stroke" fontSize="24">{index + 1}</text>
              </g>)}
            </svg>}
          </Box>
          <Stack direction="row" spacing={1} alignItems="center">
            <Button disabled={!active || markers.length >= 30} onClick={() => setMarkers(old => [...old, { x: 0.5, y: 0.5 }])}>Marcar centro</Button>
            <Button disabled={!active || !markers.length} onClick={() => setMarkers(old => old.slice(0, -1))}>Deshacer</Button>
            <Button disabled={!active || !markers.length} onClick={() => setMarkers([])}>Limpiar anotaciones</Button>
            <Typography variant="caption" color="text.secondary">{active ? `${markers.length}/30 marcas · solo en esta vista` : 'Sin vídeo ni marcas visibles'}</Typography>
          </Stack>
        </Stack>
      </Paper>
      <Typography variant="body2" color="text.secondary">
        Cada sesión caduca en cinco minutos. Al pausar, detener, ocultar la pestaña, navegar fuera o cerrarla se liberan las pistas de vídeo.
        Reanudar vuelve a solicitar permiso al navegador; la duración original no se amplía.
      </Typography>
    </Stack>
  )
}
