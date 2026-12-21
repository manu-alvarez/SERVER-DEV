/** Local, ephemeral browser session. Not a remote agent or OpenAI integration. */
export type DiveStatus = 'idle' | 'requesting' | 'active' | 'paused' | 'stopped' | 'expired'
export interface DiveSession {
  readonly version: 1
  readonly id: string | null
  readonly status: DiveStatus
  readonly startedAt: number | null
  readonly expiresAt: number | null
  readonly error: string | null
}

type DiveEvent =
  | { type: 'request'; id: string; now: number; durationMs: number }
  | { type: 'resume'; now: number }
  | { type: 'grant'; now: number }
  | { type: 'pause' }
  | { type: 'stop'; error?: string }
  | { type: 'expire' }

export const DIVE_DURATION_MS = 5 * 60 * 1000
export const EMPTY_DIVE: DiveSession = {
  version: 1, id: null, status: 'idle', startedAt: null, expiresAt: null, error: null,
}

export function reduceDive(state: DiveSession, event: DiveEvent): DiveSession {
  switch (event.type) {
    case 'request':
      if (['active', 'requesting', 'paused'].includes(state.status)) return state
      return { version: 1, id: event.id, status: 'requesting', startedAt: event.now,
        expiresAt: event.now + event.durationMs, error: null }
    case 'resume':
      if (state.status !== 'paused') return state
      if (state.expiresAt === null || event.now >= state.expiresAt) return { ...state, status: 'expired', error: null }
      return { ...state, status: 'requesting', error: null }
    case 'grant':
      if (state.status !== 'requesting') return state
      if (state.expiresAt === null || event.now >= state.expiresAt) return { ...state, status: 'expired', error: null }
      return { ...state, status: 'active', error: null }
    case 'pause':
      return state.status === 'active' || state.status === 'requesting' ? { ...state, status: 'paused', error: null } : state
    case 'stop':
      return ['active', 'requesting', 'paused'].includes(state.status) ?
        { ...state, status: 'stopped', error: event.error ?? null } : state
    case 'expire':
      return ['active', 'requesting', 'paused'].includes(state.status) ?
        { ...state, status: 'expired', error: null } : state
  }
}

/** Media track ownership belongs only to the client controller. */
interface DiveTrack {
  readonly readyState: string
  stop(): void
  addEventListener(type: 'ended', callback: () => void): void
  removeEventListener(type: 'ended', callback: () => void): void
}
interface DiveMedia {
  getTracks(): DiveTrack[]
  getVideoTracks(): DiveTrack[]
  getAudioTracks(): DiveTrack[]
}
type ControllerOptions<S extends DiveMedia> = {
  capture?: () => Promise<S>
  now?: () => number
  uuid?: () => string
  durationMs?: number
}

export function displayCaptureSupported(secure: boolean, devices?: { getDisplayMedia?: unknown }): boolean {
  return secure && typeof devices?.getDisplayMedia === 'function'
}

export function stopDiveTracks(stream: DiveMedia | null): void {
  if (!stream) return
  for (const track of stream.getTracks()) {
    // All tracks must be released even if an individual adapter throws.
    try { track.stop() } catch { /* continue with the remaining tracks */ }
  }
}

export class DiveController<S extends DiveMedia> {
  private state = EMPTY_DIVE
  private media: S | null = null
  private generation = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private ended: (() => void) | null = null
  private readonly subscribers = new Set<() => void>()
  private readonly now: () => number
  private readonly uuid: () => string
  private readonly durationMs: number
  constructor(private readonly options: ControllerOptions<S>) {
    this.now = options.now ?? Date.now
    this.uuid = options.uuid ?? (() => globalThis.crypto.randomUUID())
    this.durationMs = options.durationMs ?? DIVE_DURATION_MS
  }
  readonly getSnapshot = (): DiveSession => this.state
  getStream(): S | null { return this.media }
  readonly subscribe = (fn: () => void): (() => void) => {
    this.subscribers.add(fn)
    return () => this.subscribers.delete(fn)
  }
  isSupported(): boolean { return Boolean(this.options.capture) }
  private emit(event: DiveEvent): void {
    this.state = reduceDive(this.state, event)
    this.subscribers.forEach(fn => fn())
  }
  private release(): void {
    if (this.media && this.ended) {
      this.media.getVideoTracks().forEach(track => track.removeEventListener('ended', this.ended!))
    }
    const media = this.media
    this.ended = null
    this.media = null
    stopDiveTracks(media)
  }
  private clearExpiry(): void {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
  }
  private armExpiry(): void {
    this.clearExpiry()
    if (this.state.expiresAt === null) return
    this.timer = setTimeout(() => this.expire(), Math.max(0, this.state.expiresAt - this.now()))
  }
  checkExpiry(): void {
    if (this.state.expiresAt !== null && this.now() >= this.state.expiresAt) this.expire()
  }
  private expire(): void {
    this.generation++
    this.release()
    this.clearExpiry()
    this.emit({ type: 'expire' })
  }
  start(): Promise<void> {
    if (!this.options.capture || ['active', 'requesting', 'paused'].includes(this.state.status)) return Promise.resolve()
    this.emit({ type: 'request', id: this.uuid(), now: this.now(), durationMs: this.durationMs })
    this.armExpiry()
    return this.acquire()
  }
  resume(): Promise<void> {
    if (!this.options.capture || this.state.status !== 'paused') return Promise.resolve()
    this.emit({ type: 'resume', now: this.now() })
    if (this.getSnapshot().status !== 'requesting') {
      this.clearExpiry()
      return Promise.resolve()
    }
    return this.acquire()
  }
  private async acquire(): Promise<void> {
    const generation = ++this.generation
    try {
      // Called directly from the user gesture; never auto-start or reconnect.
      const stream = await this.options.capture!()
      if (generation !== this.generation || this.state.status !== 'requesting') {
        stopDiveTracks(stream)
        return
      }
      if (this.state.expiresAt === null || this.now() >= this.state.expiresAt) {
        stopDiveTracks(stream)
        this.expire()
        return
      }
      const videos = stream.getVideoTracks()
      // Fail-closed on audio; we explicitly request only video.
      if (!videos.length || videos.some(track => track.readyState !== 'live') || stream.getAudioTracks().length) {
        stopDiveTracks(stream)
        this.stop('No se obtuvo una captura válida de vídeo sin audio.')
        return
      }
      this.media = stream
      this.ended = () => this.stop('La captura se cerró desde el navegador o el sistema.')
      videos.forEach(track => track.addEventListener('ended', this.ended!))
      this.emit({ type: 'grant', now: this.now() })
      // A video track can end while the listener is being attached.
      if (videos.some(track => track.readyState !== 'live')) this.stop('La captura ya no está disponible.')
    } catch {
      if (generation === this.generation) this.stop('No se inició la captura. Puede que hayas cancelado o denegado el permiso.')
    }
  }
  pause(): void {
    if (!['active', 'requesting'].includes(this.state.status)) return
    this.generation++
    this.release()
    this.emit({ type: 'pause' })
    // Resume requires fresh permission and retains original expiry.
  }
  stop(error?: string): void {
    this.generation++
    this.release()
    this.clearExpiry()
    this.emit({ type: 'stop', error })
  }
}

export function browserDiveController(): DiveController<MediaStream> {
  const available = typeof window !== 'undefined' && displayCaptureSupported(window.isSecureContext, navigator.mediaDevices)
  return new DiveController<MediaStream>({
    capture: available ? () => navigator.mediaDevices.getDisplayMedia({ video: true, audio: false }) : undefined,
  })
}
