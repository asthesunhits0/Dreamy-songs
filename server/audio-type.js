// Structural check for music uploads. The browser decoder still checks playback.
// Prefer a full view: album art can precede frame 1, and MP4 metadata can come last.
export function detectAudio(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 16) return null
  const b = bytes
  const n = b.length
  const view = new DataView(b.buffer, b.byteOffset, n)
  const text = (p, len = 4) => String.fromCharCode(...b.subarray(p, p + len))
  const u32 = (p, little = false) => view.getUint32(p, little)
  const le16 = p => view.getUint16(p, true)

  // Skip complete ID3v2 tags (including embedded pictures) by synchsafe size.
  let p = 0
  for (let i = 0; i < 4 && text(p, 3) === 'ID3'; i++) {
    if (p + 10 > n || b[p+3] < 2 || b[p+3] > 4 || (u32(p+6) & 0x80808080)) return null
    const footer = b[p+3] === 4 && (b[p+5] & 16)
    p += 10 + (b[p+6] << 21) + (b[p+7] << 14) + (b[p+8] << 7) + b[p+9]
    if (footer && text(p, 3) === '3DI') p += 10
  }
  if (n - p < 16) return null

  // Require two consecutive Layer III or ADTS headers at a valid frame distance.
  if (b[p] === 255 && (b[p+1] & 224) === 224) {
    const version = (b[p+1] >> 3) & 3
    const layer = (b[p+1] >> 1) & 3
    if (layer === 1 && version !== 1) {
      const rates = version === 3 ? [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320] :
                                    [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160]
      const hz = [44100,48000,32000][(b[p+2] >> 2) & 3] / [4,2,2,1][version]
      const kbps = rates[b[p+2] >> 4]
      if (!hz || !kbps) return null
      const q = p + Math.floor((version === 3 ? 144000 : 72000) * kbps / hz) + ((b[p+2] >> 1) & 1)
      if (q + 4 <= n && b[q] === 255 && (b[q+1] & 254) === (b[p+1] & 254) &&
          rates[b[q+2] >> 4] && (b[q+2] & 12) === (b[p+2] & 12)) return 'audio/mpeg'
    }
    if (layer === 0 && (b[p+1] & 240) === 240 && ((b[p+2] >> 2) & 15) <= 12) {
      const size = ((b[p+3] & 3) << 11) | (b[p+4] << 3) | (b[p+5] >> 5)
      const q = p + size
      if (size > ((b[p+1] & 1) ? 7 : 9) && q + 7 <= n && b[q] === 255 &&
          (b[q+1] & 254) === (b[p+1] & 254) && b[q+2] === b[p+2]) return 'audio/aac'
    }
    return null
  }

  if (text(p) === 'fLaC') {
    if (n - p < 42 || (u32(p+4) & 0x7fffffff) !== 34 || !(u32(p+18) >>> 12)) return null
    let q = p + 4
    for (let i = 0; i < 128 && q + 4 <= n; i++) {
      const last = b[q] & 128
      q += 4 + (u32(q) & 0xffffff)
      if (last) return q + 6 <= n && b[q] === 255 && (b[q+1] & 254) === 248 ? 'audio/flac' : null
    }
  }

  if (text(p) === 'RIFF' && text(p+8) === 'WAVE') {
    let format = false
    for (let q = p+12, i = 0; i < 256 && q+8 <= n; i++) {
      const size = u32(q+4, true)
      if (text(q) === 'fmt ' && size >= 16 && q+24 <= n) {
        format = le16(q+8) && le16(q+10) && u32(q+12, true) && le16(q+20)
      }
      if (text(q) === 'data' && format && size && q+8 < n) return 'audio/wav'
      q += 8 + size + (size & 1)
    }
  }

  if (text(p) === 'OggS' && b[p+4] === 0 && b[p+5] === 2 && b[p+26]) {
    const q = p + 27 + b[p+26]
    if (q+19 <= n && b[p+27] >= 19 && text(q,8) === 'OpusHead' && b[q+9]) return 'audio/ogg'
    if (q+30 <= n && b[p+27] >= 30 && text(q,7) === '\x01vorbis' && b[q+11]) return 'audio/ogg'
  }

  // An ftyp brand alone also matches video. Walk only the track handler boxes.
  if (text(p+4) === 'ftyp') {
    let budget = 2048, media = false, audio = false, video = false
    function boxes(q, end, depth) {
      while (q + 8 <= end && --budget > 0) {
        const type = text(q+4)
        let size = u32(q) || end - q
        const header = size === 1 ? 16 : 8
        if (header === 16) {
          if (q+16 > end || u32(q+8)) return false
          size = u32(q+12)
        }
        if (size < header || q+size > end) return false
        if (!depth && type === 'mdat' && size > header) media = true
        if (depth === 3 && type === 'hdlr' && size >= header+12) {
          const handler = text(q+header+8)
          if (handler === 'soun') audio = true
          if (handler === 'vide') video = true
        }
        if (type === ['moov','trak','mdia'][depth] && !boxes(q+header,q+size,depth+1)) return false
        q += size
      }
      return budget > 0
    }
    if (boxes(p,n,0) && media && audio && !video) return 'audio/mp4'
  }
  return null
}
