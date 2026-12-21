import test from 'node:test'
import assert from 'node:assert/strict'
import { loadEncoder } from '../src/encode.js'
import { detectAudio } from '../server/audio-type.js'

const tone = {
  sampleRate:44100, length:44100,
  *blocks(size) {
    for (let start=0; start<tone.length; start+=size) {
      const frames = Math.min(size,tone.length-start)
      yield Int16Array.from({length:frames*2}, (_,i) =>
        Math.round(20000*Math.sin(.025*(start*2+i))))
    }
  }
}

for (const [format,type] of Object.entries({mp3:'audio/mpeg',m4a:'audio/mp4',flac:'audio/flac'})) {
  test('encode a stereo tone to '+format+' for playback and library upload',async()=>{
    const encode=await loadEncoder(format)
    const progress=[]
    const file=await encode(tone,new AbortController().signal,p=>progress.push(p))
    assert.equal(file.type,type)
    assert.equal(detectAudio(new Uint8Array(await file.arrayBuffer())),type)
    assert.equal(progress.at(-1),1)
    // One second of audio plus container and codec padding.
    if (format==='mp3') assert.ok(file.size>=40000 && file.size<45000)
    if (format==='m4a') assert.ok(file.size>=26000 && file.size<38000)
  })
}

test('abort between blocks without producing a partial download',async()=>{
  const encode=await loadEncoder('mp3')
  const controller=new AbortController()
  const result=await encode(tone,controller.signal,()=>controller.abort())
  assert.equal(result,undefined)
})
