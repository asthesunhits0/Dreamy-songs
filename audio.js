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
