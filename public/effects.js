// Frequencies and gain values are shared by the controls and both audio contexts.
export const bands = [60, 230, 910, 3600, 14000]
export const curves = {
  Flat: [0,0,0,0,0],
  Rock: [5,2,-2,3,4],
  Pop: [2,1,3,2,1],
  Jazz: [3,1,0,2,3],
  Vocal: [-4,-2,3,4,1],
  'Lo-Fi': [2,3,0,-4,-9]
}

let surface
// A quiet bed of groove rumble, hiss and short, irregular dust clicks.
// Use the same source rate and pattern live and in the exported mix.
export function vinylSurface(ctx) {
  if (surface) return surface
  const hz = 44100
  surface = ctx.createBuffer(1, hz * 13, hz)
  const samples = surface.getChannelData(0)
  let seed = 173
  function random() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 4294967296
  }
  let low = 0, mid = 0, click = 0
  for (let i = 0; i < samples.length; i++) {
    const white = random()*2 - 1
    low += .015 * (white - low)
    mid += .43 * (white - mid)
    if (random() < 23/hz) click = (random() - .5) * (.08 + .28 * random() ** 4)
    click *= .90
    samples[i] = low*.058 + mid*.017 + click
  }
  return surface
}

// Linear up to 90% of full scale, then smoothly approach the output ceiling.
// Catch short transients before the compressor can react to a loud boost.
export const ceiling = Float32Array.from({length:8193}, (_,i) => {
  const x = i/1024 - 4
  return Math.abs(x) <= .9 ? x : Math.sign(x)*(.9 + .09*Math.tanh((Math.abs(x)-.9)/.09))
})
