import test from 'node:test'
import assert from 'node:assert/strict'
import {detectAudio} from '../server/audio-type.js'

const bytes = (...parts) => Buffer.concat(parts.map(v => Buffer.from(v)))
function box(name, ...parts) {
  const data = bytes([0,0,0,0],name,...parts)
  data.writeUInt32BE(data.length,0)
  return data
}
function tag(size) {
  return bytes('ID3',[4,0,0, size>>21, size>>14&127, size>>7&127, size&127], 'APIC', Buffer.alloc(size-4))
}
const mpeg = bytes([255,251,144,0],Buffer.alloc(413),[255,251,160,0],Buffer.alloc(518))
const adts = bytes([255,241,80,64,1,63,252,0,0])
const ftyp = box('ftyp','M4A ',[0,0,0,0],'isom')
const mdat = box('mdat',Buffer.alloc(153))
const track = kind => box('trak',box('mdia',box('hdlr',Buffer.alloc(8),kind)))
const ogg = bytes('OggS',[0,2],Buffer.alloc(20),[1])
const fmt = bytes('WAVEfmt ',[16,0,0,0,1,0,2,0,68,172,0,0,16,177,2,0,4,0,16,0])
const stream = Buffer.alloc(34)
stream.set([10,196,64],10)

const cases = [
  ['audio/mpeg',mpeg],
  ['audio/mpeg',bytes(tag(130046),mpeg)],
  ['audio/aac',bytes(adts,adts)],
  ['audio/flac',bytes('fLaC',[128,0,0,34],stream,[255,248,9,1,0,0,0,0])],
  ['audio/wav',bytes('RIFF',[40,0,0,0],fmt,'data',[4,0,0,0,1,2,3,4])],
  ['audio/ogg',bytes(ogg,[19],'OpusHead',[1,2],Buffer.alloc(9))],
  ['audio/ogg',bytes(ogg,[30,1],'vorbis',Buffer.alloc(4),[1],Buffer.alloc(18))],
  ['audio/mp4',bytes(ftyp,mdat,box('moov',track('soun')))],
  ['audio/mp4',bytes(ftyp,box('moov',track('soun')),mdat)],
]

test('Detect streams, skip album art, and respect view offsets', () => {
  for (const [type,data] of cases) {
    const padded = bytes([1,2,3],data,[4,5])
    assert.equal(detectAudio(new Uint8Array(padded.buffer,padded.byteOffset+3,data.length)),type)
  }
})

test('Reject plain text, metadata alone, malformed headers, and video', () => {
  const invalid = [
    null, new Uint8Array(), bytes('ID3: innocent text, not an MP3'),
    tag(1234),bytes('ID3',[4,0,0,0,0,0,128],mpeg),mpeg.subarray(0,410),
    adts,bytes('fLaC',[128,0,0,34],stream),bytes('RIFF',[28,0,0,0],fmt),
    bytes(ogg,[19],'not-a-song',Buffer.alloc(30)),bytes(ftyp,mdat,'soun'),
    bytes(ftyp,[0,0,0,1],'moov'),bytes(ftyp,mdat,box('moov',track('vide'),track('soun')))
  ]
  for (const file of invalid) assert.equal(detectAudio(file),null)
})

test('Handle truncated prefixes without throwing', () => {
  for (const [,data] of cases) {
    for (let i=0; i < Math.min(data.length, 600); i++) detectAudio(data.subarray(0,i))
  }
})
