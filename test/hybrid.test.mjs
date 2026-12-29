import test from 'node:test'
import assert from 'node:assert/strict'
import {hybridDevice, HybridPlayback, playbackFile} from '../public/hybrid.js'

test('hybrid playback is limited to Android and iPhone, including installed apps',()=>{
  for (const mobile of ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_1)','Linux; Android 15; SM-S928B']) {
    assert.equal(hybridDevice({userAgent:mobile}),true)
  }
  assert.equal(hybridDevice({userAgent:'Mobile',userAgentData:{platform:'Android'}}),true)
  for (const other of ['Windows NT 10.0','Macintosh; Intel Mac OS X','iPad; CPU OS 17_0','X11; Linux']) {
    assert.equal(hybridDevice({userAgent:other,maxTouchPoints:10}),false)
  }
})

async function setup(t,render=async()=>new Blob(['mix'])) {
  globalThis.document = new EventTarget()
  globalThis.window = {}
  globalThis.Audio = class {
    currentTime=0
    paused=true
    pause() { this.paused=true }
    async play() { this.paused=false }
    removeAttribute() { this.src='' }
    load() { this.currentSrc=this.src }
  }
  const {Player} = await import('../public/audio.js')
  const p=new Player({on:true,speed:80,eq:[0,0,0,0,0]},()=>{})
  p.ctx={sampleRate:44100,currentTime:0,state:'running'}
  p.buffer={duration:80}
  p.hybrid=new HybridPlayback(p,render)
  t.after(()=>{
    p.hybrid.clear()
    delete globalThis.Audio
    delete globalThis.document
    delete globalThis.window
  })
  return p
}

test('only the last edit renders after five seconds and switching files discards it',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const requests=[]
  const p=await setup(t,async job=>{requests.push(job); return new Blob(['mix'])})
  p.hybrid.schedule()
  t.mock.timers.tick(4900)
  p.update({...p.settings,speed:73})
  t.mock.timers.tick(4999)
  assert.equal(requests.length,0)
  t.mock.timers.tick(1)
  await Promise.resolve()
  assert.equal(requests.length,1)
  assert.equal(requests[0].rate,.73)
  const url=p.hybrid.url
  assert.ok(url.startsWith('blob:'))
  p.load({duration:110},new Blob(['new']))
  assert.equal(p.hybrid.url,null)
  await assert.rejects(fetch(url))
})

test('a late render cannot replace the next track or mix',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const result=Promise.withResolvers()
  const p=await setup(t,()=>result.promise)
  p.hybrid.schedule()
  t.mock.timers.tick(5000)
  const signal=p.hybrid.job.signal
  p.update({...p.settings,speed:101})
  assert.ok(signal.aborted)
  result.resolve(new Blob(['old']))
  await Promise.resolve()
  assert.equal(p.hybrid.url,undefined)
  assert.equal(p.playing,false)
})

test('native clock stays in source seconds across seek, freeze, pause, rate edits and repeat',async t=>{
  const p=await setup(t)
  const h=p.hybrid
  h.ready=true
  p.offset=20
  p.play()
  assert.equal(h.audio.currentTime,25)
  h.audio.currentTime=30
  assert.equal(p.position,24)
  p.seek(40)
  assert.equal(h.audio.currentTime,50)
  h.audio.currentTime=65
  document.dispatchEvent(new Event('freeze'))
  h.audio.pause()
  h.audio.onpause()
  document.dispatchEvent(new Event('resume'))
  assert.equal(h.audio.paused,false)
  assert.equal(p.position,52)
  p.pause()
  document.dispatchEvent(new Event('freeze'))
  document.dispatchEvent(new Event('resume'))
  assert.equal(h.audio.paused,true)
  p.play()
  h.audio.ended=true
  h.audio.onended()
  assert.equal(p.playing,false)
  assert.equal(p.position,80)
  p.play()
  assert.equal(h.audio.currentTime,0)
  h.audio.currentTime=12
  let live
  p.play=useBuffer=>{live=useBuffer}
  p.update({...p.settings,speed:90})
  assert.equal(live,true)
  assert.equal(p.rate,.9)
  assert.ok(Math.abs(p.offset-9.6)<1e-6)
})

test('a stalled native resume falls back from the frozen second, respecting manual pauses',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const p=await setup(t)
  const h=p.hybrid
  h.ready=true
  const freeze=()=>{
    document.dispatchEvent(new Event('freeze'))
    h.audio.pause()
    h.audio.onpause()
    document.dispatchEvent(new Event('resume'))
  }
  p.play()
  freeze()
  h.audio.currentTime=12
  t.mock.timers.tick(1100)
  assert.equal(h.active,true)
  freeze()
  p.pause()
  t.mock.timers.tick(1100)
  assert.equal(p.playing,false)
  p.play()
  h.audio.currentTime=25
  freeze()
  let fallback
  p.play=useBuffer=>{fallback=useBuffer}
  assert.equal(h.audio.paused,false)
  t.mock.timers.tick(1100)
  assert.equal(fallback,true)
  assert.equal(p.offset,20)
})

test('a blocked native handoff leaves live playback untouched',async t=>{
  const p=await setup(t)
  const live = p.source = {}
  p.startedAt=0
  p.hybrid.ready=true
  p.hybrid.audio.play=async()=>{throw new Error('blocked')}
  await p.hybrid.transfer()
  assert.equal(p.source,live)
  assert.equal(p.hybrid.failed,true)
})

test('an oversized render does not allocate an offline graph',async()=>{
  const result=await playbackFile(null,null,{buffer:{duration:3600},rate:.5,hz:48000})
  assert.equal(result,undefined)
})

test('seek latency is compensated before switching to a prepared mix',async t=>{
  const p=await setup(t)
  p.startedAt=0
  p.offset=20
  p.source={}
  const h=p.hybrid
  h.ready=true
  let time=0, seeks=0
  Object.defineProperty(h.audio,'currentTime',{
    get:()=>time,
    set:v=>{time=v; seeks++; p.ctx.currentTime+=.35}
  })
  await h.transfer()
  assert.ok(seeks>1)
  assert.equal(h.active,true)
  assert.equal(h.audio.muted,false)
  assert.ok(Math.abs(p.position-(20+p.ctx.currentTime*.8))<.001)
})

test('a rejected old switch cannot cancel a new native play request',async t=>{
  const p=await setup(t)
  p.startedAt=0
  p.source={}
  const h=p.hybrid
  h.ready=true
  const result=Promise.withResolvers()
  h.audio.play=()=>result.promise
  const stale=h.transfer()
  p.pause()
  h.audio.play=async()=>{h.audio.paused=false}
  p.play()
  result.reject(new Error('cancelled'))
  await stale
  assert.equal(h.active,true)
  assert.equal(h.failed,undefined)
  assert.equal(h.audio.paused,false)
})

test('a native playback error returns to the original source clock',async t=>{
  const p=await setup(t)
  const h=p.hybrid
  h.ready=true
  p.play()
  h.audio.currentTime=15
  let restart
  p.play=useBuffer=>{restart=useBuffer}
  h.url=URL.createObjectURL(new Blob(['mix']))
  h.audio.error={code:3}
  h.audio.onerror()
  assert.equal(restart,true)
  assert.equal(p.offset,12)
  assert.equal(h.audio.paused,true)
  assert.equal(h.url,null)
})

test('the decay of the last note does not delay or double-trigger the queue',async t=>{
  const p=await setup(t)
  const h=p.hybrid
  let ended=0
  p.onEnded=()=>ended++
  h.ready=true
  p.play()
  h.audio.currentTime=100.01
  h.audio.ontimeupdate()
  assert.equal(p.playing,false)
  assert.equal(h.audio.paused,false)
  h.audio.ended=true
  h.audio.onended()
  assert.equal(ended,1)
})
