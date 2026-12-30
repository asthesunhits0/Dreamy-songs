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

async function setup(t,render=async()=>new Blob(['mix']),device) {
  globalThis.document = new EventTarget()
  globalThis.window = {}
  globalThis.Audio = class extends EventTarget {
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
  p.hybrid=new HybridPlayback(p,render,device)
  t.after(()=>{
    p.hybrid.health?.stop()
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

// Model the element routed through the live mixer, before native takeover.
function liveElement(p) {
  const media = new EventTarget()
  Object.assign(media, {currentTime:12, paused:false, pause() { this.paused=true }})
  p.media = p.source = media
  p.mediaNode = {disconnect() {}}
  p.mix = {
    output:{gain:{cancelScheduledValues() {}, setTargetAtTime() {}}, disconnect() {}},
    dispose() {}, update() {}, stopSurface() {}
  }
  document.hidden = true
  return media
}

test('a stalled live clock switches once to the prepared mix in source seconds', async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const p=await setup(t)
  const media=liveElement(p), mix=p.mix
  p.hybrid.ready=true
  const play=p.play.bind(p)
  p.play=(force=false)=>{assert.equal(force,false); play(force)}
  let starts=0
  p.hybrid.audio.play=async()=>{starts++; p.hybrid.audio.paused=false}
  p.checkProgress(mix)
  media.currentTime=13
  t.mock.timers.tick(2500)
  assert.equal(p.source,media)
  t.mock.timers.tick(2500)
  assert.equal(p.hybrid.active,true)
  assert.equal(p.hybrid.audio.currentTime,16.25)
  assert.equal(p.position,13)
  p.fallback(mix)
  t.mock.timers.tick(5000)
  assert.equal(starts,1)
})

test('a stalled element without a prepared mix still requests buffer playback',async t=>{
  const p=await setup(t)
  liveElement(p)
  let buffer
  p.play=force=>{buffer=force}
  p.fallback(p.mix)
  assert.equal(buffer,true)
  assert.equal(p.offset,12)
})

test('rejection starting the prepared fallback returns to the buffer just once',async t=>{
  const p=await setup(t)
  liveElement(p)
  const h=p.hybrid
  h.ready=true
  h.audio.play=async()=>{throw new Error('unavailable')}
  const play=p.play.bind(p), calls=[]
  p.play=(force=false)=>{calls.push(force); if (!force) play()}
  p.fallback(p.mix)
  await Promise.resolve()
  assert.deepEqual(calls,[false,true])
  assert.equal(p.offset,12)
  assert.equal(h.ready,false)
})

function desync(p) {
  const h=p.hybrid
  h.ready=true
  let starts=0, time=0, drift=.2
  h.audio.play=async()=>{starts++; h.audio.paused=false}
  Object.defineProperty(h.audio,'currentTime',{
    get:()=>time, set:v=>{time=v+drift}
  })
  return {starts:()=>starts, align:()=>{drift=0}}
}

test('one retry on live progress recovers a transient handoff mismatch',async t=>{
  const p=await setup(t)
  const media=liveElement(p), probe=desync(p)
  await p.hybrid.transfer()
  assert.equal(p.source,media)
  assert.equal(media.paused,false)
  media.dispatchEvent(new Event('timeupdate'))
  assert.equal(probe.starts(),1)
  probe.align()
  media.currentTime+=.4
  media.dispatchEvent(new Event('timeupdate'))
  await Promise.resolve()
  assert.equal(probe.starts(),2)
  assert.equal(p.hybrid.active,true)
  assert.equal(p.position,12.4)
  assert.equal(media.paused,true)
})

test('persistent drift cannot loop or silence the live source',async t=>{
  const p=await setup(t)
  const media=liveElement(p), probe=desync(p)
  await p.hybrid.transfer()
  for (let n=0;n<5;n++) {
    media.currentTime+=.2
    media.dispatchEvent(new Event('timeupdate'))
    await Promise.resolve()
  }
  assert.equal(probe.starts(),2)
  assert.equal(p.source,media)
  assert.equal(media.paused,false)
  assert.equal(p.hybrid.audio.paused,true)
  assert.equal(p.hybrid.ready,true)
})

for (const action of ['pause','seek','edit','replace','error','end']) {
  test('a pending handoff retry is canceled by '+action,async t=>{
    t.mock.timers.enable({apis:['setTimeout']})
    const p=await setup(t)
    const media=liveElement(p), probe=desync(p)
    await p.hybrid.transfer()
    if (action==='pause') p.pause()
    if (action==='seek') p.seek(7)
    if (action==='edit') p.update({...p.settings,speed:90})
    if (action==='replace') p.load({duration:10},new Blob())
    if (action==='error') p.fallback(p.mix)
    if (action==='end') p.finish(p.mix)
    const starts=probe.starts()
    media.currentTime+=.2
    media.dispatchEvent(new Event('timeupdate'))
    await Promise.resolve()
    assert.equal(probe.starts(),starts)
    assert.ok(!p.hybrid.retry)
  })
}

test('pause before freeze stays paused until an explicit resume of the same position',async t=>{
  const p=await setup(t)
  const h=p.hybrid
  h.ready=true
  p.play()
  h.audio.currentTime=15
  h.audio.pause()
  h.audio.onpause()
  document.dispatchEvent(new Event('freeze'))
  document.dispatchEvent(new Event('resume'))
  assert.equal(p.playing,false)
  assert.equal(h.audio.paused,true)
  assert.equal(p.position,12)
  p.play()
  assert.equal(h.audio.currentTime,15)
  assert.equal(h.audio.paused,false)
})

test('an explicit pause during a freeze invalidates the prepared resume',async t=>{
  const p=await setup(t)
  const h=p.hybrid
  h.ready=true
  p.play()
  h.audio.currentTime=20
  document.dispatchEvent(new Event('freeze'))
  h.audio.pause()
  h.audio.onpause()
  p.pause()
  document.dispatchEvent(new Event('resume'))
  assert.equal(p.playing,false)
  assert.equal(p.position,16)
  assert.equal(h.audio.paused,true)
})

test('a stale stall check cannot switch a replacement track',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const p=await setup(t)
  liveElement(p)
  const old=p.mix
  p.checkProgress(old)
  p.load({duration:200},new Blob())
  const next=liveElement(p)
  p.hybrid.ready=true
  p.fallback(old)
  t.mock.timers.tick(2500)
  assert.equal(p.source,next)
  assert.equal(p.hybrid.active,false)
})

async function android(t) {
  t.mock.timers.enable({apis:['setTimeout']})
  const p=await setup(t,undefined,{userAgent:'Android'})
  const h=p.hybrid
  const live=liveElement(p)
  h.url=h.audio.currentSrc=URL.createObjectURL(new Blob(['wav']))
  h.ready=true
  let now=0
  t.mock.method(performance,'now',()=>now)
  function advance(ms) {
    now+=ms
    t.mock.timers.tick(ms)
  }
  return {p,h,live,advance}
}

test('hidden Android waits for playable samples and disconnects live before audible play',async t=>{
  const {p,h,live}=await android(t)
  const events=[]
  h.ready=false
  p.mix.output.disconnect=()=>events.push('disconnect')
  h.audio.play=async()=>{
    events.push(h.audio.muted?'muted':'audible')
    assert.equal(live.paused,true)
    h.audio.paused=false
  }
  p.ctx.suspend=async()=>{events.push('suspend');p.ctx.state='suspended'}
  h.audio.readyState=1
  h.audio.onloadedmetadata()
  assert.equal(h.ready,false)
  h.audio.readyState=3
  h.audio.oncanplay()
  await Promise.resolve()
  assert.deepEqual(events,['disconnect','audible','suspend'])
  assert.equal(h.active,true)
  assert.equal(p.position,12)
})

test('hiding during a muted probe cancels it without losing the unmuted run',async t=>{
  const {h,live}=await android(t)
  document.hidden=false
  const pending=Promise.withResolvers()
  const starts=[]
  h.audio.play=()=>{
    starts.push(h.audio.muted)
    h.audio.paused=false
    return h.audio.muted?pending.promise:Promise.resolve()
  }
  const probe=h.transfer()
  document.hidden=true
  document.dispatchEvent(new Event('visibilitychange'))
  pending.reject(new Error('old probe'))
  await probe
  assert.deepEqual(starts,[true,false])
  assert.equal(live.paused,true)
  assert.equal(h.active,true)
  assert.equal(h.audio.muted,false)
})

test('a foreground timeout keeps the live path and the prepared WAV for replay',async t=>{
  const {h,live,p,advance}=await android(t)
  const url=h.url
  document.hidden=false
  const pending=Promise.withResolvers()
  h.audio.play=()=>pending.promise
  const probe=h.transfer()
  advance(5100)
  pending.reject(new Error('expired'))
  await probe
  assert.equal(h.url,url)
  assert.equal(h.ready,true)
  assert.equal(p.source,live)
  assert.equal(live.paused,false)
  p.pause()
  h.audio.play=async()=>{h.audio.paused=false}
  p.play()
  assert.equal(h.active,true)
  assert.equal(h.audio.muted,false)
})

test('temporary background denial uses buffer once and keeps WAV until an edit',async t=>{
  const {p,h}=await android(t)
  const url=h.url, calls=[]
  p.play=force=>calls.push(force)
  h.audio.play=async()=>{throw new DOMException('temporary','NotAllowedError')}
  await h.transfer()
  assert.deepEqual(calls,[true])
  assert.equal(p.offset,12)
  assert.equal(h.url,url)
  assert.equal(h.ready,true)
  assert.equal(h.deferred,true)
  p.update({...p.settings,speed:93})
  assert.equal(h.url,null)
  await assert.rejects(fetch(url))
})

for (const pause of [false,true]) {
  test(`blocked Android start ${pause?'respects explicit pause':'falls back even if paused stays true'}`,async t=>{
    const {p,h,advance}=await android(t)
    const pending=Promise.withResolvers(), calls=[]
    p.play=force=>calls.push(force)
    h.audio.play=()=>pending.promise
    await h.transfer()
    assert.equal(h.audio.paused,true)
    if (pause) p.pause()
    advance(5100)
    pending.resolve()
    await Promise.resolve()
    assert.deepEqual(calls,pause?[]:[true])
    assert.equal(h.active,false)
    assert.equal(h.ready,true)
    assert.equal(p.offset,12)
  })
}

test('clock monitoring allows jitter, then detects sustained slow progress at 0.8x',async t=>{
  const {p,h,live,advance}=await android(t)
  h.health.watch()
  for (const delta of [2,1,2,1]) {
    live.currentTime+=delta
    advance(2500)
    assert.equal(p.source,live)
  }
  live.currentTime+=1
  advance(2500)
  assert.deepEqual(h.health.lastIssue,{reason:'slow',actual:1,expected:2,source:'media'})
  assert.equal(h.active,true)
})

test('WAV monitoring uses source seconds with suspended context and ignores the decay tail',async t=>{
  const {p,h,advance}=await android(t)
  await h.transfer()
  p.ctx.state='suspended'
  for (const delta of [2.5,2.5,70,12]) {
    h.audio.currentTime+=delta
    advance(2500)
  }
  advance(2500)
  assert.equal(h.active,true)
  assert.equal(h.health.lastIssue,undefined)
  assert.equal(p.position,80)
})

test('native slowdown falls back once and does not use Web Audio statistics',async t=>{
  const {p,h,advance}=await android(t)
  const calls=[]
  p.play=force=>calls.push(force)
  p.ctx.playbackStats={totalDuration:0,underrunEvents:0,underrunDuration:0}
  await h.transfer()
  for (let i=0;i<2;i++) {
    h.audio.currentTime+=1
    p.ctx.playbackStats.totalDuration+=2
    p.ctx.playbackStats.underrunEvents+=3
    p.ctx.playbackStats.underrunDuration+=.2
    advance(2500)
  }
  assert.equal(h.health.lastIssue.reason,'slow')
  assert.equal(h.health.lastIssue.source,'wav')
  assert.equal(h.health.lastUnderruns,undefined)
  assert.deepEqual(calls,[true])
  assert.equal(h.ready,true)
})

test('Web Audio stats report fresh deltas, without treating stale counters as new glitches',async t=>{
  const {p,h,live,advance}=await android(t)
  const stats=p.ctx.playbackStats={totalDuration:5,underrunEvents:5,underrunDuration:1}
  h.health.watch()
  live.currentTime+=2
  advance(2500)
  assert.equal(h.health.lastUnderruns,undefined)
  Object.assign(stats,{totalDuration:9,underrunEvents:8,underrunDuration:1.125})
  live.currentTime+=2
  advance(2500)
  assert.deepEqual(h.health.lastUnderruns,{events:3,seconds:.125})
  assert.equal(h.health.lastIssue.reason,'underrun')
  assert.equal(h.active,true)
})

test('a pending context suspension cannot swallow a subsequent live wake',async t=>{
  const {p,h}=await android(t)
  const pending=Promise.withResolvers()
  p.ctx.suspend=async()=>{await pending.promise;p.ctx.state='suspended'}
  p.ctx.resume=async()=>{p.ctx.state='running'}
  await h.transfer()
  assert.ok(h.suspending)
  p.pause()
  const wake=p.wakeContext()
  pending.resolve()
  await wake
  assert.equal(p.ctx.state,'running')
})
