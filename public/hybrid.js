// Local playback only. The desktop transport and the export/story renderers
// don't use this path. Touch support alone also matches many laptops.
export function hybridDevice(device) {
  return /\b(Android|iPhone)\b/i.test(device.userAgent) || device.userAgentData?.platform==='Android'
}

const settleMs = 5000
const maxBytes = 128 * 1024 * 1024
const wait = ms => new Promise(resolve=>setTimeout(resolve,ms))

function wavHeader(hz, frames) {
  const h = new DataView(new ArrayBuffer(44))
  h.setUint32(0,0x52494646) // RIFF
  h.setUint32(4,36+4*frames,true)
  h.setUint32(8,0x57415645) // WAVE
  h.setUint32(12,0x666d7420) // fmt
  h.setUint32(16,16,true)
  h.setUint16(20,1,true)
  h.setUint16(22,2,true)
  h.setUint32(24,hz,true)
  h.setUint32(28,hz*4,true)
  h.setUint16(32,4,true)
  h.setUint16(34,16,true)
  h.setUint32(36,0x64617461) // data
  h.setUint32(40,4*frames,true)
  return h
}

// Keep only one short offline graph in flight. Reconstruct the filter, echo,
// room and limiter history before each boundary and discard that pre-roll.
// Frame offsets are absolute (never accumulated rounded seconds).
async function renderBlock(Offline, createMix, job, start, count) {
  const {hz,buffer,settings,rate,signal,gain} = job
  const lead = Math.min(start,Math.ceil(6*hz/128)*128)
  const from = (start-lead)/hz
  const ctx = new Offline(2,lead+count,hz)
  const mix = createMix(ctx,settings,ctx.destination)
  const source = ctx.createBufferSource()
  source.buffer = buffer
  source.playbackRate.value = rate
  source.connect(mix.input)
  source.start(0,from*rate)
  mix.startSurface(from,buffer.duration/rate-from)
  const cancel = ()=>{ source.disconnect(); mix.output.disconnect() }
  signal.addEventListener('abort',cancel,{once:true})
  try {
    const result = await ctx.startRendering()
    if (signal.aborted) return
    const left = result.getChannelData(0), right = result.getChannelData(1)
    // The shared mixer already limits the signal. Never normalize each block.
    const scale = 32766*gain
    const pcm = new Int16Array(count*2)
    for (let i=0;i<count;i++) {
      pcm[2*i] = Math.round(left[lead+i]*scale)
      pcm[2*i+1] = Math.round(right[lead+i]*scale)
    }
    return new Blob([pcm])
  } finally {
    signal.removeEventListener('abort',cancel)
    source.disconnect()
    mix.dispose()
  }
}

export async function playbackFile(Offline, createMix, job, duration=job.buffer.duration/job.rate) {
  const {hz,signal} = job
  const frames = Math.ceil(duration*hz)
  if (frames*4>maxBytes) return
  const size = Math.ceil(24*hz/128)*128
  const parts = [wavHeader(hz,frames)]
  for (let start=0;start<frames;start+=size) {
    // Give explicit user exports and previews priority on small devices.
    while (!signal.aborted && document.querySelector('#export-dialog[open],#story-dialog[open]')) await wait(500)
    if (signal.aborted) return
    const part = await renderBlock(Offline,createMix,job,start,Math.min(size,frames-start))
    if (!part || signal.aborted) return
    parts.push(part)
    if (start+size<frames && !document.hidden) await wait(16)
  }
  return new Blob(parts,{type:'audio/wav'})
}

export class HybridPlayback {
  constructor(player, render) {
    this.player = player
    this.render = render
    // This element must never be passed to createMediaElementSource. Once
    // connected it cannot return to the system's normal playback pipeline.
    const audio = this.audio = new Audio()
    audio.playsInline = true
    audio.preload = 'auto'
    // Some iPhones only allow hardware volume. Bake the player's gain into
    // the temporary copy on those devices and go live on volume edits.
    try { audio.volume = .5 } catch {}
    this.fixedVolume = Math.abs(audio.volume-.5)>.01
    if (!this.fixedVolume) audio.volume = player.volume

    // Safari can defer canplay until play() is called.
    audio.onloadedmetadata = audio.oncanplay = ()=>{
      if (!this.url || audio.currentSrc!==this.url || this.ready) return
      this.ready = true
      if (player.playing) this.transfer()
    }
    // The file includes the same room/echo decay as a full mix. Advance the
    // queue at the musical end, allowing the tail to ring on the last track.
    audio.ontimeupdate = audio.onended = ()=>{
      if (!this.active || (!audio.ended && audio.currentTime*player.rate<player.buffer.duration)) return
      this.run = null
      this.tail = !audio.ended
      player.finish()
    }
    audio.onpause = ()=>{
      if (!this.active || !audio.paused || audio.ended || audio.error || this.frozen===this.run) return
      player.pause()
      player.onState()
    }
    audio.onplay = ()=>{
      if (!this.ready || audio.paused || this.transition || this.active) return
      // Lock-screen controls can restart a paused element directly.
      if (player.playing) return audio.pause()
      this.run = {}
      player.source = audio
      player.onState()
    }
    audio.onerror = ()=>{
      if (this.url && audio.error) this.fail()
    }
    document.addEventListener('freeze',()=>{
      this.frozen = this.active && !audio.paused ? this.run : null
    })
    document.addEventListener('resume',()=>{
      const resume = this.frozen && this.frozen===this.run && this.active
      this.frozen = null
      if (!resume || audio.ended || audio.error) return
      if (audio.paused) this.start(true)
      // Chromium can report paused=false while play() stays pending until
      // the tab is visible. Check the decoder clock for this exact run.
      const run = this.run, time = audio.currentTime
      this.resumeCheck = setTimeout(()=>{
        if (run && run===this.run && this.active && !this.frozen && !audio.paused &&
            !audio.ended && audio.currentTime===time) this.fail()
      },1000)
    })
  }
  get active() { return this.player.source===this.audio }

  // iOS grants media playback per element. Prime the same element in the
  // original user gesture with a few milliseconds of zero-valued PCM.
  unlock() {
    if (this.primed || this.url || navigator.userActivation?.isActive===false) return
    this.primed = true
    const silence = new Blob([wavHeader(44100,256),new Uint8Array(1024)],{type:'audio/wav'})
    const url = URL.createObjectURL(silence)
    this.audio.src = url
    this.audio.play().catch(()=>{this.primed=false}).finally(()=>URL.revokeObjectURL(url))
  }

  schedule() {
    const p = this.player
    if (!p.buffer || this.url || this.timer || this.job || this.failed) return
    this.timer = setTimeout(async()=>{
      this.timer = null
      const job = this.job = new AbortController()
      try {
        const blob = await this.render({
          buffer:p.buffer, rate:p.rate, hz:p.ctx.sampleRate, signal:job.signal,
          settings:{...p.settings,eq:[...p.settings.eq]},
          gain:this.fixedVolume ? p.volume : 1
        })
        if (job.signal.aborted) return
        if (!blob) { this.failed = true; return }
        this.url = URL.createObjectURL(blob)
        this.audio.src = this.url
      } catch {
        if (!job.signal.aborted) this.fail()
      } finally {
        if (this.job===job) this.job = null
      }
    },settleMs)
  }
  stop() {
    this.tail = false
    this.retry?.abort()
    this.retry = null
    this.transition?.abort()
    this.run = this.transition = null
    clearTimeout(this.timeout)
    clearTimeout(this.resumeCheck)
    this.audio.pause()
  }
  clear() {
    clearTimeout(this.timer)
    this.timer = null
    this.job?.abort()
    this.job = null
    this.stop()
    this.ready = this.failed = false
    if (this.url) {
      const url = this.url
      this.url = null
      this.audio.removeAttribute('src')
      this.audio.load()
      URL.revokeObjectURL(url)
    }
  }
  fail() {
    const p = this.player
    const resume = this.active
    if (resume) p.pause()
    this.clear()
    this.failed = true
    if (resume) {
      p.play(true)
      p.onState()
    }
  }
  // Start an already prepared song, including after pause, seek, or repeat.
  start(resumingFrozenPage=false) {
    this.tail = false
    const p = this.player
    const run = this.run = {}
    p.source = this.audio
    try {
      this.audio.muted = false
      // After a freeze the media clock is newer than the last explicit seek.
      if (!resumingFrozenPage) this.audio.currentTime = p.offset/p.rate
      this.audio.play().catch(()=>{if (this.run===run) this.fail()})
    } catch { this.fail() }
  }
  retryOnProgress() {
    const p = this.player, media = p.media
    if (!media || p.source!==media || media.paused || media.error || media.ended) return
    const mix = p.mix, url = this.url, time = media.currentTime
    const retry = this.retry = new AbortController()
    media.addEventListener('timeupdate',()=>{
      if (media.currentTime<=time || media.seeking || media.paused) return
      retry.abort()
      this.retry = null
      if (p.source===media && p.mix===mix && this.url===url && !media.error && !media.ended) {
        this.transfer(false)
      }
    },{signal:retry.signal})
  }
  async transfer(allowRetry=true) {
    const p = this.player, audio = this.audio
    if (!p.playing || this.active || this.transition || this.retry || !this.ready) return
    if ((p.buffer.duration-p.position)/p.rate<.5) return
    const attempt = this.transition = new AbortController()
    this.timeout = setTimeout(()=>{if (this.transition===attempt) this.fail()},5000)
    try {
      // Keep the live path audible until the independent decoder has actually
      // started and caught up. A pause, seek or edit cancels this exact attempt.
      audio.muted = true
      audio.currentTime = p.position/p.rate
      await audio.play()
      if (this.transition!==attempt) return
      // Seeking can take hundreds of milliseconds on WebKit. Measure the
      // delay against the live clock and aim ahead by the observed latency.
      let lead = 0
      for (let n=0; n<4 && Math.abs(audio.currentTime-p.position/p.rate)>.045; n++) {
        const target = p.position/p.rate + lead
        if (target>=p.buffer.duration/p.rate-.2) return this.stop()
        audio.currentTime = target
        if (audio.seeking) await new Promise(resolve=>{
          audio.addEventListener('seeked',resolve,{once:true,signal:attempt.signal})
          attempt.signal.addEventListener('abort',resolve,{once:true})
        })
        if (this.transition!==attempt) return
        lead = Math.max(0, Math.min(.6,lead+p.position/p.rate-audio.currentTime))
      }
      if (audio.paused || !p.playing || (p.source===p.media && p.media.paused)) return this.stop()
      if (Math.abs(audio.currentTime-p.position/p.rate)>.075) {
        // Keep live audio audible. Only retry a timing mismatch, once, on
        // actual playback progress rather than a throttled background timer.
        this.stop()
        if (allowRetry) this.retryOnProgress()
        return
      }
      clearTimeout(this.timeout)
      this.transition = null
      p.pause()
      this.run = attempt
      p.source = audio
      audio.muted = false
      p.onState()
    } catch {
      if (this.transition===attempt || this.run===attempt) this.fail()
    }
  }
}
