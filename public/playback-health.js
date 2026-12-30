// Both clocks below are in source seconds. A prepared WAV already includes
// the speed change, so Player.position converts its clock back for us.
export class PlaybackHealth {
  constructor(player) {
    this.player = player
  }

  stop() {
    clearTimeout(this.timer)
    this.timer = null
  }

  watch(slowSamples = 0) {
    this.stop()
    const p = this.player, h = p.hybrid
    if (!p.playing || this.frozen) return
    const source = p.source, mix = p.mix, run = h.run
    const rate = p.rate, position = p.position, start = performance.now()
    const stats = h.active ? null : readStats(p.ctx)
    const running = h.active || p.ctx.state === 'running'
    this.timer = setTimeout(() => {
      if (p.source !== source || p.mix !== mix || h.run !== run || this.frozen) return
      const elapsed = (performance.now() - start) / 1000
      const actual = p.position - position
      const expected = elapsed * rate
      // Ignore a seek, context interruption, or a long gap in timer delivery.
      if (source.paused || source.ended || source.error || p.position >= p.buffer.duration) return
      if (source.seeking || !running || (!h.active && p.ctx.state !== 'running') ||
          p.rate !== rate || actual < 0 || elapsed < 1 || elapsed > 10) return this.watch()

      const now = stats && readStats(p.ctx)
      let underrun = false
      if (now && now.total > stats.total && now.events >= stats.events && now.seconds >= stats.seconds) {
        this.lastUnderruns = {events:now.events - stats.events, seconds:now.seconds - stats.seconds}
        underrun = this.lastUnderruns.events > 0 && this.lastUnderruns.seconds >= .1
      }
      const slow = actual < expected * .8
      const reason = actual === 0 ? 'stalled' : slow && slowSamples ? 'slow' : underrun ? 'underrun' : null
      if (reason) {
        this.lastIssue = {reason, actual, expected, source:h.active ? 'wav' : source === p.media ? 'media' : 'buffer'}
        if (h.active) return h.fail(true)
        if (source === p.media && (h.ready || reason !== 'underrun')) return p.fallback(mix)
        if (h.ready && !h.deferred) h.transfer(false)
      }
      if (p.source === source && p.mix === mix) this.watch(slow ? slowSamples + 1 : 0)
    }, 2500)
  }
}

// AudioPlaybackStats is cumulative, experimental, and can stop updating in
// hidden tabs. Never treat a stale value as proof of uninterrupted playback.
function readStats(ctx) {
  try {
    const stats = ctx.playbackStats
    if (stats) return {events:stats.underrunEvents, seconds:stats.underrunDuration, total:stats.totalDuration}
  } catch { /* Clock monitoring also works without the optional API. */ }
  return null
}
