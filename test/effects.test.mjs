import test from 'node:test'
import assert from 'node:assert/strict'
import {bands, curves, vinylSurface, ceiling} from '../public/effects.js'

test('every EQ preset fits five supported bands and Flat starts neutral',()=>{
  assert.deepEqual(bands,[60,230,910,3600,14000])
  assert.deepEqual(curves.Flat,[0,0,0,0,0])
  for(const curve of Object.values(curves)) {
    assert.equal(curve.length,bands.length)
    assert.ok(curve.every(db=>Number.isInteger(db) && Math.abs(db)<=12))
  }
})
test('soft ceiling keeps quiet samples linear and bounds peaks without reversing polarity',()=>{
  let prev=-1
  for (const [i,y] of ceiling.entries()) {
    const input=8*i/(ceiling.length-1)-4
    assert.ok(y>=prev && Math.abs(y)<1)
    if (Math.abs(input)<.9) assert.equal(y,input)
    prev=y
  }
})
test('vinyl surface is shared, non-silent, and has bounded transients',()=>{
  const ctx={createBuffer(channels,length){
    assert.equal(channels,1)
    const data=new Float32Array(length)
    return {getChannelData:()=>data}
  }}
  const surface=vinylSurface(ctx)
  assert.equal(vinylSurface(ctx),surface)
  const samples=surface.getChannelData(0)
  assert.ok(samples.every(sample=>Math.abs(sample)<.22))
  assert.ok(samples.some(sample=>Math.abs(sample)>.08))
})
