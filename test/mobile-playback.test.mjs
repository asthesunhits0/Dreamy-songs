import test from 'node:test'
import assert from 'node:assert/strict'

// Simulate the ordering of Chromium's freeze, native media pause and resume.
test('resume only the active media session interrupted by page freeze', async t => {
  globalThis.window = new EventTarget()
  globalThis.document = new EventTarget()
  globalThis.Audio = class {
    paused = false
    currentTime = 9
    starts = 0
    pause() { this.paused=true }
    async play() { this.paused=false; this.starts++ }
  }
  t.after(()=>{
    delete globalThis.Audio
    delete globalThis.window
    delete globalThis.document
  })
  const {Player}=await import('../public/audio.js')
  const engine = new Player({on:false})
  engine.buffer = {duration:90}
  engine.ctx = {state:'running', createMediaElementSource:()=>({disconnect() {}})}
  engine.setupMedia()
  const media = engine.media
  const freeze = () => document.dispatchEvent(new Event('freeze'))
  const resume = () => document.dispatchEvent(new Event('resume'))

  engine.source = media
  engine.mix = {
    output:{gain:{cancelScheduledValues() {}, setTargetAtTime() {}}},
    dispose() {}
  }
  freeze()
  media.paused = true
  media.onpause()
  resume()
  assert.equal(media.starts,1)
  assert.equal(media.paused,false)

  // A user pause before freeze must survive a round trip to the background.
  media.paused = true
  media.onpause()
  freeze()
  resume()
  assert.equal(media.starts,1)
  assert.equal(engine.playing,false)
  assert.equal(engine.offset,9)

  // A queued lifecycle event cannot restart a superseded song.
  engine.source = media
  engine.mix = {}
  media.paused = false
  freeze()
  engine.mix = {}
  media.paused = true
  resume()
  assert.equal(media.starts,1)
})
