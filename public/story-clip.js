export const seconds = 15
export const fps = 24

// The slider follows the clock on the player, not the file's original timeline.
export function clipWindow(duration, rate, requested) {
  const total = duration / rate
  const last = Math.max(0, total - seconds)
  const start = Math.max(0, Math.min(requested, last))
  const lead = Math.min(4.5, start)
  return {total, last, start, lead, sourceOffset:(start - lead) * rate}
}

// Measure the actual stereo mix at logarithmically spaced frequencies. A short
// Hann window and peak decay keep the same meters in preview and encoded frames.
export function spectrum(buffer) {
  const length = 2048
  const left = buffer.getChannelData(0)
  const right = buffer.getChannelData(1)
  const window = Float32Array.from({length}, (_,i)=>.5-.5*Math.cos(2*Math.PI*i/length))
  const poles = Float64Array.from({length:40}, (_,i)=>
    2*Math.cos(2*Math.PI*65*Math.pow(180,i/39)/buffer.sampleRate))
  const previous = new Float32Array(40)
  return Array.from({length:fps*seconds}, (_,frame)=>{
    const start = Math.round(frame*buffer.sampleRate/fps)
    return Uint8Array.from(poles,(pole,band)=>{
      let a=0, b=0, c=0, d=0
      for (let i=0; i<length && start+i<left.length; i++) {
        const l = left[start+i]*window[i] + pole*a - b
        const r = right[start+i]*window[i] + pole*c - d
        b=a; a=l; d=c; c=r
      }
      const power = (a*a+b*b-pole*a*b+c*c+d*d-pole*c*d)/(length*length)
      const value = (10*Math.log10(Math.max(1e-10,power))+77+band*.32)/7
      previous[band] = Math.max(previous[band]-.85, Math.min(9,value), 0)
      return Math.round(previous[band])
    })
  })
}
