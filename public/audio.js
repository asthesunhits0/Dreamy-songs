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
  constructor(settings, onEnded) {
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
    }
    if (this.ctx.state !== 'running') await this.ctx.resume()
  }
  setVolume(value) {
    this.volume = value
    if (this.master) this.master.gain.setTargetAtTime(value, this.ctx.currentTime, .012)
  }
  get playing() { return !!this.source }
  get position() {
    if (!this.playing) return this.offset
    return Math.min(this.buffer.duration, this.offset + Math.max(0, this.ctx.currentTime - this.startedAt) * this.rate)
  }
  load(buffer) {
    this.pause()
    this.buffer = buffer
    this.offset = 0
  }
  update(settings) {
    this.settings = settings
    this.offset = this.position
    this.rate = speed(settings)
    if (this.playing) {
      this.startedAt = this.ctx.currentTime
      this.source.playbackRate.setValueAtTime(this.rate, this.startedAt)
      this.mix.update(settings)
    }
  }
  play() {
    if (this.playing || !this.buffer) return
    if (this.mix) this.pause()
    if (this.offset >= this.buffer.duration) this.offset = 0
    const ctx = this.ctx
    const mix = this.mix = createMix(ctx, this.settings, this.master)
    const source = this.source = ctx.createBufferSource()
    source.buffer = this.buffer
    source.playbackRate.value = this.rate
    source.connect(mix.input)
    this.startedAt = ctx.currentTime
    mix.output.gain.setValueAtTime(0, this.startedAt)
    mix.output.gain.linearRampToValueAtTime(1, this.startedAt + .012)
    source.onended = () => {
      if (this.source !== source) return
      mix.stopSurface()
      this.source = null
      this.offset = this.buffer.duration
      setTimeout(() => {
        if (this.mix === mix && !this.playing) this.pause()
      }, 4700)
      this.onEnded()
    }
    source.start(this.startedAt, this.offset)
    mix.startSurface(this.offset / this.rate)
  }
  pause() {
    this.offset = this.position
    const source = this.source
    this.source = null
    const mix = this.mix
    if (!mix) return
    this.mix = null
    const t = this.ctx.currentTime
    mix.output.gain.cancelScheduledValues(t)
    mix.output.gain.setTargetAtTime(0, t, .006)
    if (source) {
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
