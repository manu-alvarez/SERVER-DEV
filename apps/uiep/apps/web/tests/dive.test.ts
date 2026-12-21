import { afterEach, describe, expect, test, vi } from 'vitest'
import { DiveController, displayCaptureSupported, EMPTY_DIVE, reduceDive, stopDiveTracks } from '../src/lib/dive'

class Track {
  readyState = 'live'
  private handlers = new Set<() => void>()
  stop = vi.fn(() => { this.readyState = 'ended' })
  addEventListener(_type: 'ended', callback: () => void) { this.handlers.add(callback) }
  removeEventListener(_type: 'ended', callback: () => void) { this.handlers.delete(callback) }
  systemEnds() { this.readyState = 'ended'; this.handlers.forEach(fn => fn()) }
}
function media(videos = [new Track()], audios: Track[] = []) {
  return {
    videos, audios,
    getTracks: () => [...videos, ...audios], getVideoTracks: () => videos, getAudioTracks: () => audios,
  }
}
function controller(capture?: () => Promise<ReturnType<typeof media>>) {
  return new DiveController({ capture, uuid: () => 'example', durationMs: 1000 })
}
afterEach(() => vi.useRealTimers())

describe('Dive state and secure-context support', () => {
  test('never start from an unsupported API or insecure context', async () => {
    expect(displayCaptureSupported(false, { getDisplayMedia() {} })).toBe(false)
    expect(displayCaptureSupported(true, {})).toBe(false)
    expect(displayCaptureSupported(true, { getDisplayMedia() {} })).toBe(true)
    const c = controller(); await c.start()
    expect(c.getSnapshot()).toEqual(EMPTY_DIVE)
  })
  test('pure reducer rejects unsolicited grant, expiry & invalid start', () => {
    expect(reduceDive(EMPTY_DIVE, { type: 'grant', now: 0 })).toBe(EMPTY_DIVE)
    const requesting = reduceDive(EMPTY_DIVE, { type: 'request', now: 10, id: 'one', durationMs: 100 })
    expect(reduceDive(requesting, { type: 'grant', now: 110 }).status).toBe('expired')
    expect(reduceDive(requesting, { type: 'request', now: 100, id: 'two', durationMs: 100 })).toBe(requesting)
  })
  test('no call until start; pause releases tracks, resume requests again; no expiry extension', async () => {
    const first = media(), second = media()
    const capture = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    const c = controller(capture)
    expect(capture).not.toHaveBeenCalled()
    await c.start()
    const deadline = c.getSnapshot().expiresAt
    expect(c.getSnapshot().status).toBe('active')
    expect(c.getStream()).toBe(first)
    c.pause()
    expect(first.videos[0].stop).toHaveBeenCalledTimes(1)
    expect(c.getStream()).toBeNull()
    await c.resume()
    expect(capture).toHaveBeenCalledTimes(2)
    expect(c.getSnapshot().expiresAt).toBe(deadline)
    c.stop()
    expect(second.videos[0].stop).toHaveBeenCalledTimes(1)
    expect(c.getSnapshot().status).toBe('stopped')
  })
  test('late native permission after stop is rejected and all tracks released', async () => {
    const stream = media()
    let resolve!: (s: typeof stream) => void
    const capture = () => new Promise<typeof stream>(r => { resolve = r })
    const c = controller(capture), pending = c.start()
    c.stop(); resolve(stream)
    await pending
    expect(c.getSnapshot().status).toBe('stopped')
    expect(c.getStream()).toBeNull()
    expect(stream.videos[0].stop).toHaveBeenCalledTimes(1)
  })
  test('expiry releases media and blocks stale grant/resume', async () => {
    vi.useFakeTimers()
    const stream = media(), capture = vi.fn().mockResolvedValue(stream), c = controller(capture)
    await c.start()
    vi.advanceTimersByTime(1000)
    expect(c.getSnapshot().status).toBe('expired')
    expect(stream.videos[0].stop).toHaveBeenCalledTimes(1)
    await c.resume()
    expect(capture).toHaveBeenCalledTimes(1)
    expect(c.getStream()).toBeNull()
  })
  test('browser/system end releases all tracks', async () => {
    const stream = media([new Track(), new Track()]), c = controller(async () => stream)
    await c.start(); stream.videos[0].systemEnds()
    expect(c.getSnapshot().status).toBe('stopped')
    expect(stream.videos[1].stop).toHaveBeenCalledTimes(1)
  })
  test('denied permission or unexpected audio fails closed', async () => {
    const denied = controller(async () => { throw new Error('denied') })
    await denied.start(); expect(denied.getSnapshot().status).toBe('stopped')
    const stream = media([new Track()], [new Track()]), c = controller(async () => stream)
    await c.start(); expect(c.getSnapshot().status).toBe('stopped')
    expect(stream.getTracks().every(t => t.readyState === 'ended')).toBe(true)
  })
  test('one broken stop does not leak remaining tracks', () => {
    const a = new Track(), b = new Track()
    a.stop.mockImplementationOnce(() => { throw new Error('bad track') })
    stopDiveTracks(media([a,b]))
    expect(b.stop).toHaveBeenCalled()
  })
})

test('pause during native picker invalidates late stream, expiry still applies while paused', async () => {
  vi.useFakeTimers()
  const stream = media()
  let resolve!: (s: typeof stream) => void
  const capture = () => new Promise<typeof stream>(r => { resolve = r })
  const c = controller(capture), pending = c.start()
  c.pause()
  resolve(stream)
  await pending
  expect(stream.videos[0].stop).toHaveBeenCalledTimes(1)
  expect(c.getSnapshot().status).toBe('paused')
  vi.advanceTimersByTime(1000)
  expect(c.getSnapshot().status).toBe('expired')
})

test('expiry while picker pending prevents a late grant', async () => {
  vi.useFakeTimers()
  const stream = media()
  let resolve!: (s: typeof stream) => void
  const c = controller(() => new Promise<typeof stream>(r => { resolve = r }))
  const pending = c.start()
  vi.advanceTimersByTime(1000)
  resolve(stream)
  await pending
  expect(stream.videos[0].stop).toHaveBeenCalledTimes(1)
  expect(c.getSnapshot().status).toBe('expired')
})
