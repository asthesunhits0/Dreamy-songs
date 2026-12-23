// Use short-time energy so even heavily mastered songs show their phrasing.
export function waveform(canvas) {
  let energy = [], progress = 0, preview = -1
  const ctx = canvas.getContext('2d')
  function analyse(buffer) {
    if (!buffer) {
      energy = []
      ctx.clearRect(0,0,width,height)
      return
    }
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
  let width, height
  function resize() {
    width = canvas.clientWidth
    height = canvas.clientHeight
    const dpr = window.devicePixelRatio || 1
    canvas.width = Math.round(width*dpr)
    canvas.height = Math.round(height*dpr)
    ctx.setTransform(dpr,0,0,dpr,0,0)
    draw()
  }
  // A small green level display drawn from the original waveform samples.
  function draw() {
    if (!width || !height || !energy.length) return
    ctx.clearRect(0,0,width,height)
    const count=16
    const step=width/count
    const offset=Math.floor((preview<0 ? progress : preview)*(energy.length-1))
    ctx.fillStyle='#77ff7b'
    for (let i=0;i<count;i++) {
      const level=energy[Math.min(energy.length-1,offset+i)] || 0
      const peak=Math.max(.08,1-Math.abs(i-6)/8)
      const bar=Math.ceil(height*Math.min(1,peak*(.53+level*2.8)+.1*Math.sin(i*5)))
      ctx.fillRect(Math.floor(i*step),height,Math.max(2,Math.round(step*.65)),-Math.max(2,bar))
    }
  }
  let previous = -1
  function paint(position, hover = -1) {
    progress = position
    const bar = Math.floor(position * energy.length)
    if (previous === bar && preview === hover) return
    previous = bar
    preview = hover
    draw()
  }
  new ResizeObserver(resize).observe(canvas)
  return {analyse, paint}
}
