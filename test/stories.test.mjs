import test from 'node:test'
import assert from 'node:assert/strict'
import {clipWindow,fps,seconds,spectrum} from '../public/story-clip.js'

test('story starts on the adjusted clock with enough audio for 15 seconds',()=>{
  const slow=clipWindow(80,.8,99)
  assert.equal(seconds,15)
  assert.equal(slow.total,100)
  assert.equal(slow.start,85)
  assert.equal(slow.sourceOffset+(slow.lead+seconds)*.8,80)
  const fast=clipWindow(120,1.2,2)
  assert.equal(fast.sourceOffset,0)
  assert.equal(fast.lead,2)
  assert.equal(fast.start,2)
  assert.equal(clipWindow(90,1,-5).start,0)
  assert.equal(clipWindow(14,1,1).last,0)
})

test('spectrum is silent without audio and responds to sound in the right channel',()=>{
  const sampleRate=44100
  const left=new Float32Array(sampleRate*seconds)
  const right=left.slice()
  for(let i=sampleRate; i<sampleRate*2; i++) right[i]=.5*Math.sin(2*Math.PI*i*440/sampleRate)
  const frames=spectrum({sampleRate,getChannelData:i=>i?right:left})
  assert.equal(frames.length,fps*seconds)
  assert.equal(Math.max(...frames[0]),0)
  assert.ok(Math.max(...frames[fps])>4)
  assert.equal(Math.max(...frames[3*fps]),0)
})
