import {envelope} from './demo.js'

// Use short-time energy so even heavily mastered songs show their phrasing.
export function waveform(canvas) {
  let energy = envelope, progress = 0, preview = -1
  const ctx = canvas.getContext('2d')
  function analyse(buffer) {
    const data = buffer.getChannelData(0)
    const n = Math.min(data.length, 4096)
    energy = new Float32Array(n)
    for (let i=0; i<n; i++) {
      const start = Math.floor(i*data.length/n)
      const end = Math.floor((i+1)*data.length/n)
      let sum = 0
      for (let j=start; j<end; j+=4) sum += data[j] * data[j]
      energy[i] = Math.sqrt(sum/Math.ceil((end-start)/4))
    }
    resize()
  }
  let bars = [], width, height, gap
  function resize() {
    width = canvas.clientWidth
    height = canvas.clientHeight
    const dpr = window.devicePixelRatio || 1
    canvas.width = Math.round(width*dpr)
    canvas.height = Math.round(height*dpr)
    ctx.setTransform(dpr,0,0,dpr,0,0)
    bars = []
    if (!energy.length || !width || !height) return
    const count = Math.max(1,Math.floor(width/4.7))
    gap = width / count
    for (let i = 0; i < count; i++) {
      const part = energy.subarray(Math.floor(i/count*energy.length),Math.ceil((i+.76)/count*energy.length))
      const avg = part.reduce((s,v)=>s+v,0) / part.length
      bars.push(avg*.48 + Math.max(...part)*.32 + part[0]*.20)
    }
    const sorted = [...bars].sort((a,b)=>a-b)
    const lo = sorted[Math.floor(count*.05)]*.78
