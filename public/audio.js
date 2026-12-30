import {hybridDevice, HybridPlayback, playbackFile} from './hybrid.js'
import {clipWindow, seconds} from './story-clip.js'
import {bands, ceiling, vinylSurface} from './effects.js'
// The transport uses source seconds internally, even when the listener changes speed.
const RATE = 44100
const ROOM = 3.7
const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext
const Live = window.AudioContext || window.webkitAudioContext
const responses = new Map()
let decoder

export async function decode(bytes) {
  decoder ??= new Offline(2, 1, RATE)
  const buffer = await decoder.decodeAudioData(bytes)
  if (!buffer.length || !Number.isFinite(buffer.duration)) throw new Error('Empty audio')
  return buffer
}

// Stereo room response with a short pre-delay, early reflections and a diffuse tail.
// ConvolverNode requires an impulse rendered at its own context's sample rate.
function room(ctx) {
  const hz = ctx.sampleRate
  if (responses.has(hz)) return responses.get(hz)
  const impulse = ctx.createBuffer(2, Math.ceil(hz * ROOM), hz)
  for (let ch = 0; ch < 2; ch++) {
    const channel = impulse.getChannelData(ch)
    for (let i = Math.floor(hz * .028); i < channel.length; i++) {
      const t = i / hz - .028
      channel[i] = (Math.random() * 2 - 1) * Math.exp(-1.8 * t) * Math.min(1, t * 33)
    }
    for (const t of [.021, .037, .054, .081, .114]) {
      channel[Math.round(hz * (t + ch * .0031))] += 4 * Math.exp(-13 * t)
    }
  }
  responses.set(hz,impulse)
  return impulse
}

export function speed(settings) {
  return settings.on ? settings.speed / 100 : 1
}

function createMix(ctx, settings, target) {
  const node = (type, frequency, q) => {
    const filter = ctx.createBiquadFilter()
    filter.type = type
    filter.frequency.value = frequency
    if (q !== undefined) filter.Q.value = q
    return filter
  }
  const input = ctx.createGain()
  const bass = node('lowshelf', 300)
  const treble = node('highshelf', 2800)
  const highCut = node('lowpass', 6800, -3)
  const dry = ctx.createGain()
  const space = ctx.createConvolver()
  space.buffer = room(ctx)
  const wet = ctx.createGain()
  const echo = ctx.createDelay(1)
  echo.delayTime.value = .36
  const feedback = ctx.createGain()
  const delayTone = node('lowpass', 3400, -2)
  const delayLevel = ctx.createGain()
  const sum = ctx.createGain()
  const limiter = ctx.createDynamicsCompressor()
  limiter.threshold.value = -3
  limiter.knee.value = 5
  limiter.ratio.value = 12
  limiter.attack.value = .003
  limiter.release.value = .24
  const output = ctx.createGain()
  input.connect(bass).connect(treble)
  treble.connect(dry).connect(sum)
  treble.connect(echo).connect(delayTone).connect(feedback).connect(echo)
  delayTone.connect(delayLevel).connect(sum)
  delayLevel.connect(highCut)
  treble.connect(highCut).connect(space).connect(wet).connect(sum)
  const noise = ctx.createBufferSource()
  noise.buffer = vinylSurface(ctx)
  noise.loop = true
  const surfaceLevel = ctx.createGain()
  noise.connect(surfaceLevel).connect(sum)
  const boost = node('lowshelf', 125)
  const eq = bands.map((hz,i) => node(i===0?'lowshelf':i===bands.length-1?'highshelf':'peaking', hz, .95))
  const headroom = ctx.createGain()
  const safety = ctx.createWaveShaper()
  safety.curve = ceiling
  const attenuate = ctx.createGain()
  attenuate.gain.value = .25
  let last = sum.connect(boost)
  for (const filter of eq) last = last.connect(filter)
  last.connect(headroom).connect(limiter).connect(attenuate).connect(safety).connect(output).connect(target)

  function startSurface(offset=0, seconds) {
    noise.start(ctx.currentTime, offset % noise.buffer.duration)
    if (seconds !== undefined) noise.stop(ctx.currentTime + seconds)
  }
  function stopSurface() {
    noise.stop(ctx.currentTime)
  }
  function update(s, immediate = false) {
    const set = (param, value) => {
      if (immediate) param.value = value
      else param.setTargetAtTime(value, ctx.currentTime, .022)
    }
    const warmth = s.on ? s.warmth / 100 : 0
    const ambience = s.on ? s.reverb / 100 : 0
    const repeats = s.on ? s.echo / 100 : 0
    const trim = 1 / (1 + .44 * ambience + .25 * repeats + .08 * warmth)
    const addedBass = s.on ? (s.boost || 0) * .12 : 0
    const gains = eq.map((filter,i) => s.eqOn ? s.eq[i] : 0)
    const peakGain = Math.max(0, addedBass, addedBass + gains[0], ...gains)
    set(headroom.gain, 10 ** (-peakGain * .42 / 20))
    set(surfaceLevel.gain, s.on ? (s.vinyl || 0) / 100 : 0)
    set(boost.gain, addedBass)
    eq.forEach((filter,i) => set(filter.gain, gains[i]))
    set(bass.gain, warmth * 3.2)
    set(treble.gain, -warmth * 10)
    set(dry.gain, (1 - .30 * ambience) * trim)
    set(wet.gain, ambience * 1.5 * trim)
    set(delayLevel.gain, repeats * .78 * trim)
    set(feedback.gain, .22 + repeats * .36)
  }
  update(settings, true)
  function dispose() {
    // Break the feedback cycle when the transport seeks or replaces this song.
    stopSurface()
    noise.disconnect()
    feedback.disconnect()
    input.disconnect()
    output.disconnect()
    space.disconnect()
  }
  return {input, output, update, dispose, startSurface, stopSurface}
}

export class Player {
  constructor(settings, onEnded, onState = () => {}) {
    this.onState = onState
    this.settings = settings
    this.onEnded = onEnded
    this.offset = 0
    this.volume = .85
    this.rate = speed(settings)
  }
  async unlock() {
    if (!this.ctx) {
      // Start Web Audio in the original user gesture, including on iOS.
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback' } catch {}
      this.ctx = new Live()
      this.master = this.ctx.createGain()
      this.master.gain.value = this.volume
      this.master.connect(this.ctx.destination)
      if (Offline && hybridDevice(navigator)) {
        this.hybrid = new HybridPlayback(this,job=>
          playbackFile(Offline,createMix,job,exportLength(job.buffer,job.settings)/RATE))
      }
      // A real song in a persistent media element gives mobile browsers a
      // native playback session. Its only audio output is the existing mixer.
      if (navigator.maxTouchPoints || /Android|iPhone|iPad|iPod/.test(navigator.userAgent)) {
        this.setupMedia()
      }
    }
    this.hybrid?.unlock()
    await this.wakeContext()
  }
  async wakeContext() {
    // A slider edit can race suspend() before the context state changes.
    if (this.hybrid?.suspending) await this.hybrid.suspending
    if (this.ctx.state !== 'running') await this.ctx.resume()
  }
  setupMedia() {
    const media = new Audio()
    media.preload = 'auto'
    media.playsInline = true
    try {
      this.mediaNode = this.ctx.createMediaElementSource(media)
    } catch { return } // Keep buffer playback on unsupported engines.
    this.media = media
    // Chromium can pause media as part of freezing a background page.
    // Resume only that exact playback, never a manual pause or a new track.
    let frozenMix
    document.addEventListener('freeze', () => {
      frozenMix = this.source === media && !media.paused ? this.mix : null
    })
    document.addEventListener('resume', () => {
      const resume = frozenMix && frozenMix === this.mix && this.source === media
      frozenMix = null
      if (!resume || media.ended || media.error) return
      if (media.paused) this.startMedia(this.mix)
      this.resumeContext()
    })
    media.onpause = () => {
      if (frozenMix && frozenMix === this.mix) return
      if (this.source !== media || !media.paused || media.ended || media.error) return
      this.pause()
      this.onState()
    }
    media.onplay = () => {
      if (media.paused || !this.mediaURL) return
      // Some lock screens resume the element directly.
      if (!this.playing && this.buffer) {
        this.play()
        this.onState()
      }
      this.resumeContext()
    }
    media.onended = () => {
      if (this.source === media && media.ended) this.finish(this.mix)
    }
    media.onerror = () => {
      if (this.source === media && media.error) this.fallback(this.mix)
    }
    // A phone call or a change of audio route can interrupt the context
    // while the OS still reports the media element as playing.
    this.ctx.onstatechange = () => {
      if (this.ctx.state === 'interrupted' || this.ctx.state === 'suspended') this.resumeContext()
    }
    document.addEventListener('visibilitychange', () => {
      this.resumeContext()
      if (!document.hidden) this.hiddenFallback = false
      else if (this.source === media && !this.hybrid?.android) this.checkProgress(this.mix)
    })
    window.addEventListener('pageshow', () => this.resumeContext())
  }
  checkProgress(mix) {
    // After an Android tab freeze, play() can remain pending indefinitely
    // even though paused is false. Check the actual media clock, not the UI
    // animation (which is suspended in the background).
    const position = this.media.currentTime
    clearTimeout(this.stallCheck)
    this.stallCheck = setTimeout(() => {
      if (this.mix !== mix || this.media.paused || this.media.ended) return
      if (this.media.currentTime === position && this.ctx.state === 'running') {
        this.fallback(mix)
      } else if (document.hidden) {
        this.checkProgress(mix)
      }
    }, 2500)
  }
  startMedia(mix) {
    if (document.hidden && !this.hybrid?.android) this.checkProgress(mix)
    this.media.play().catch(error => {
      // A delayed rejection from a seek or a system pause must never restart playback.
      if (this.mix !== mix) return
      if (error.name === 'AbortError') {
        this.pause()
        this.onState()
      } else this.fallback(mix)
    })
  }
  resumeContext() {
    const live = this.source && (this.source===this.media ? !this.media.paused : this.hybrid?.android && this.mix)
    if (live && this.ctx.state !== 'running' && !this.resuming) {
      this.resuming = this.wakeContext().catch(()=>{}).finally(()=>{ this.resuming = null })
    }
  }
  releaseMedia() {
    if (!this.mediaURL) return
    this.media.removeAttribute('src')
    this.media.load()
    URL.revokeObjectURL(this.mediaURL)
    this.mediaURL = null
  }
  fallback(mix) {
    if (this.mix !== mix || this.source !== this.media) return
    // Once the browser has blocked native playback in the background, keep
    // the queue moving without a fresh stall on each track or seek.
    this.hiddenFallback = document.hidden
    this.pause(this.hybrid?.android && this.hybrid.ready)
    this.releaseMedia()
    // Prefer the independent decoder if this exact mix is already rendered.
    this.play(!this.hybrid?.ready)
    this.onState()
  }
  setVolume(value) {
    const changed = this.volume!==value
    this.volume = value
    if (this.hybrid) {
      if (!this.hybrid.fixedVolume) this.hybrid.audio.volume = value
      else if (changed) this.update(this.settings)
    }
    if (this.master) this.master.gain.setTargetAtTime(value, this.ctx.currentTime, .012)
  }
  get playing() { return !!this.source }
  get position() {
    if (!this.playing) return this.offset
    if (this.hybrid?.active) return Math.min(this.buffer.duration,this.hybrid.audio.currentTime*this.rate)
    if (this.source === this.media) return Math.min(this.buffer.duration,this.media.currentTime)
    return Math.min(this.buffer.duration, this.offset + Math.max(0, this.ctx.currentTime - this.startedAt) * this.rate)
  }
  load(buffer, file) {
    this.pause()
    if (this.buffer !== buffer) {
      this.hybrid?.clear()
      this.releaseMedia()
      this.file = file
    }
    this.buffer = buffer
    this.offset = 0
  }
  update(settings) {
    // Snapshot source seconds using the OLD rate before changing clocks.
    const wasNative = this.hybrid?.active
    if (wasNative) this.pause()
    this.hybrid?.clear()
    this.settings = settings
    this.offset = this.position
    this.rate = speed(settings)
    this.hybrid?.schedule()
    if (wasNative) {
      // The decoded original is always available, even if the OS suspended
      // Web Audio during native playback.
      this.play(true)
      this.onState()
      return
    }
    if (this.playing) {
      this.startedAt = this.ctx.currentTime
      if (this.source === this.media) this.media.playbackRate = this.rate
      else this.source.playbackRate.setValueAtTime(this.rate, this.startedAt)
      this.mix.update(settings)
      this.hybrid?.health?.watch()
    }
  }
  play(useBuffer = false) {
    if (this.playing || !this.buffer) return
    if (this.mix) this.pause()
    if (this.offset >= this.buffer.duration) this.offset = 0
    if (!useBuffer && this.hybrid?.ready) return this.hybrid.start()
    this.hybrid?.schedule()
    const ctx = this.ctx
    if (this.hybrid) this.wakeContext().catch(()=>{})
    const mix = this.mix = createMix(ctx, this.settings, this.master)
    this.startedAt = ctx.currentTime
    mix.output.gain.setValueAtTime(0, this.startedAt)
    mix.output.gain.linearRampToValueAtTime(1, this.startedAt + .012)
    if (!useBuffer && !this.hiddenFallback && this.media && this.file) {
      const media = this.source = this.media
      if (!this.mediaURL) {
        this.mediaURL = URL.createObjectURL(this.file)
        media.src = this.mediaURL
      }
      // Match AudioBufferSourceNode speed and pitch, including slowed presets.
      media.preservesPitch = false
      if ('webkitPreservesPitch' in media) media.webkitPreservesPitch = false
      media.defaultPlaybackRate = media.playbackRate = this.rate
      media.currentTime = this.offset
      this.mediaNode.connect(mix.input)
      mix.startSurface(this.offset / this.rate)
      this.startMedia(mix)
    } else {
      const source = this.source = ctx.createBufferSource()
      source.buffer = this.buffer
      source.playbackRate.value = this.rate
      source.connect(mix.input)
      source.onended = () => {
        if (this.source === source) this.finish(mix)
      }
      source.start(this.startedAt, this.offset)
      mix.startSurface(this.offset / this.rate)
    }
    this.hybrid?.health?.watch()
  }
  finish(mix) {
    this.hybrid?.health?.stop()
    clearTimeout(this.stallCheck)
    if (this.source === this.media) this.mediaNode.disconnect()
    if (this.hybrid?.transition || this.hybrid?.retry) this.hybrid.stop()
    mix?.stopSurface()
    this.source = null
    this.offset = this.buffer.duration
    setTimeout(() => {
      if (this.mix === mix && !this.playing) this.pause()
    }, 4700)
    this.onEnded()
  }
  pause(handoff=false) {
    this.hybrid?.health?.stop()
    clearTimeout(this.stallCheck)
    this.offset = this.position
    const source = this.source
    if (this.hybrid?.active || this.hybrid?.transition || this.hybrid?.retry || this.hybrid?.tail) this.hybrid.stop()
    this.source = null
    const mix = this.mix
    if (!mix) return
    this.mix = null
    // A scheduled fade alone leaves the effect tail audible under the WAV.
    if (handoff) mix.output.disconnect()
    const t = this.ctx.currentTime
    mix.output.gain.cancelScheduledValues(t)
    mix.output.gain.setTargetAtTime(0, t, .006)
    if (source && source === this.media) {
      source.pause()
      this.mediaNode.disconnect()
    } else if (source) {
      source.onended = null
      source.stop(t + .04)
    }
    setTimeout(() => mix.dispose(), 85)
  }
  seek(seconds) {
    const resume = this.playing
    this.pause()
    this.offset = Math.max(0, Math.min(seconds, this.buffer.duration))
    if (resume && this.offset < this.buffer.duration) this.play()
  }
}

export function exportLength(buffer, settings) {
  const tail = settings.on ? Math.max(settings.echo ? 4.5 : 0, settings.reverb ? ROOM : 0) : 0
  return Math.ceil(RATE * (buffer.duration / speed(settings) + tail + .01))
}

export async function renderSong(buffer, settings, signal, progress, format='wav') {
  const length = exportLength(buffer, settings)
  if (length > RATE * 60 * 30) throw new Error('For longer songs, choose a faster speed or a shorter track.')
  let encode = encodeWav
  if (format !== 'wav') {
    try {
      const encoders = await import('./encoders/encode.js')
      if (signal.aborted) return
      encode = await encoders.loadEncoder(format)
    } catch {
      throw new Error('Couldn’t load the encoder. Check your connection or choose WAV.')
    }
  }
  if (signal.aborted) return
  const renderShare = format === 'wav' ? 90 : 50
  const ctx = new Offline(2, length, RATE)
  const mix = createMix(ctx, settings, ctx.destination)
  const source = ctx.createBufferSource()
  source.buffer = buffer
  source.playbackRate.value = speed(settings)
  source.connect(mix.input)
  source.start()
  mix.startSurface(0,buffer.duration / speed(settings))
  const timer = setInterval(() => progress(Math.min(1, ctx.currentTime * RATE / length) * renderShare), 100)
  const abort = () => {
    source.disconnect()
    mix.dispose()
  }
  signal.addEventListener('abort', abort)
  try {
    const result = await ctx.startRendering()
    if (signal.aborted) return
    clearInterval(timer)
    progress(renderShare)
    const blob = await encode(stereoPcm(result), signal, fraction =>
      progress(renderShare + (99-renderShare)*fraction))
    if (signal.aborted) return
    progress(100)
    return blob
  } finally {
    signal.removeEventListener('abort', abort)
    clearInterval(timer)
    mix.dispose()
  }
}

// Share the same peak protection and stereo samples across all four formats.
// Produce small interleaved chunks so we never need a second full PCM buffer.
function stereoPcm(buffer) {
  const {length,sampleRate} = buffer
  const left = buffer.getChannelData(0)
  const right = buffer.getChannelData(1)
  let peak = 1
  for (let i=0; i<length; i++) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]))
  const scale = 32766 / peak
  function* blocks(size) {
    for (let start=0; start<length; start+=size) {
      const count = Math.min(size, length-start)
      const data = new Int16Array(count*2)
      for (let i=0; i<count; i++) {
        data[i*2] = Math.round(left[start+i]*scale)
        data[i*2+1] = Math.round(right[start+i]*scale)
      }
      yield data
    }
  }
  return {length,sampleRate,blocks}
}

async function encodeWav({length,sampleRate,blocks}, signal, progress) {
  const header = new DataView(new ArrayBuffer(44))
  function str(at, text) {
    for (const char of text) header.setUint8(at++, char.charCodeAt(0))
  }
  str(0,'RIFF')
  header.setUint32(4,36 + 4 * length,true)
  str(8,'WAVEfmt ')
  header.setUint32(16,16,true)
  header.setUint16(20,1,true)
  header.setUint16(22,2,true)
  header.setUint32(24,sampleRate,true)
  header.setUint32(28,4 * sampleRate,true)
  header.setUint16(32,4,true)
  header.setUint16(34,16,true)
  str(36,'data')
  header.setUint32(40,4 * length,true)
  const chunks = [header]
  let frames = 0
  for (const data of blocks(262144)) {
    if (signal.aborted) return
    chunks.push(data)
    frames += data.length/2
    progress(frames/length)
    await new Promise(resolve => setTimeout(resolve, 0))
  }
  return new Blob(chunks,{type:'audio/wav'})
}

// Render only this excerpt. Feed in the preceding audio so room reflections,
// feedback, filters and the vinyl bed have settled by the selected first frame.
export async function renderStory(buffer, settings, start) {
  const rate = speed(settings)
  const clip = clipWindow(buffer.duration, rate, start)
  if (clip.total < seconds) throw new RangeError('This mix is shorter than 15 seconds.')
  const skip = Math.round(clip.lead * RATE)
  const length = RATE * seconds
  const ctx = new Offline(2, skip + length, RATE)
  const mix = createMix(ctx,settings,ctx.destination)
  const source = ctx.createBufferSource()
  source.buffer = buffer
  source.playbackRate.value = rate
  source.connect(mix.input)
  source.start(0,clip.sourceOffset)
  mix.startSurface(clip.start - clip.lead)
  try {
    const rendered = await ctx.startRendering()
    const result = ctx.createBuffer(2,length,RATE)
    for (let i=0; i<2; i++) {
      const samples = result.getChannelData(i)
      rendered.copyFromChannel(samples,i,skip)
      // Tiny edge ramps prevent clicks when cutting through a waveform.
      for (let j=0; j<220; j++) {
        samples[j] *= j/220
        samples[length-1-j] *= j/220
      }
    }
    return result
  } finally {
    source.disconnect()
    mix.dispose()
  }
}
