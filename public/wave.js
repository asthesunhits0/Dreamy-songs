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
    const hi = sorted[Math.floor(count*.99)] || 1
    bars = bars.map(value => Math.min(1, .07 + .92 * Math.max(0, (value-lo)/(hi-lo))))
    draw()
  }
  function draw() {
    ctx.clearRect(0,0,width,height)
    const thick = Math.max(2,gap*.56)
    const fill = ctx.createLinearGradient(0,0,width,0)
    fill.addColorStop(0,'#ffcee8')
    fill.addColorStop(1,'#ddd8ff')
    bars.forEach((value,i) => {
      const fraction = i/bars.length
      const size = Math.max(thick,value*(height-3))
      ctx.fillStyle = fraction <= progress ? fill : fraction <= preview ? '#f4e9ffda' : '#dfd3ff99'
      const x = gap * (i+.5) - thick/2
      ctx.beginPath()
      if (ctx.roundRect) ctx.roundRect(x,(height-size)/2,thick,size,thick/2)
      else ctx.rect(x,(height-size)/2,thick,size)
      ctx.fill()
    })
  }
  let previous = -1
  function paint(position, hover = -1) {
    progress = position
    const bar = Math.floor(position * bars.length)
    if (previous === bar && preview === hover) return
    previous = bar
    preview = hover
    draw()
  }
  new ResizeObserver(resize).observe(canvas)
  return {analyse, paint}
}
