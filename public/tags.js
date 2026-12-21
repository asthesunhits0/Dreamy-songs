// Optional file metadata. Keep reads bounded and skip raw audio chunks entirely.
const LIMIT = 8 * 1024 * 1024;
const slice = async (file, at, size) => new Uint8Array(await file.slice(at, at + size).arrayBuffer());
const u32 = (b, p, le = false) => new DataView(b.buffer, b.byteOffset + p, 4).getUint32(0, le);
const code = (b, p, n = 4) => String.fromCharCode(...b.subarray(p, p + n));
const size24 = (b, p) => b[p] * 65536 + b[p + 1] * 256 + b[p + 2];
const syncSafe = (b, p) => b.subarray(p, p + 4).reduce((n, v) => n * 128 + (v & 127), 0);
const encodings = ['windows-1252', 'utf-16le', 'utf-16be', 'utf-8'];

function decode(bytes, encoding = 3) {
  if (encoding === 1 && bytes[0] === 254 && bytes[1] === 255) encoding = 2;
  return new TextDecoder(encodings[encoding]).decode(bytes.subarray(0, 4096))
    .split('\0', 1)[0].replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 512);
}

// Only expose bounded PNG and JPEG raster images, regardless of claimed MIME.
function picture(tags, b, front) {
  if (tags.cover && !front) return;
  let type, w, h;
  if (b.length > 32 && u32(b, 0) === 0x89504e47 && u32(b, 4) === 0x0d0a1a0a && code(b, 12) === 'IHDR') {
    type = 'image/png';
    w = u32(b, 16);
    h = u32(b, 20);
  } else if (b[0] === 255 && b[1] === 216) {
    for (let p = 2, i = 0; i < 256 && p + 9 < b.length && b[p] === 255; i++) {
      if ([192, 193, 194].includes(b[p + 1])) {
        type = 'image/jpeg';
        w = b[p + 7] * 256 + b[p + 8];
        h = b[p + 5] * 256 + b[p + 6];
        break;
      }
      p += 2 + b[p + 2] * 256 + b[p + 3];
    }
  }
  if (w && h && w <= 6000 && h <= 6000 && w * h <= 16e6) tags.cover = new Blob([b], {type});
}

function id3(tags, bytes, version, flags) {
  if (version < 2 || version > 4) return;
  const v2 = version === 2;
  const desync = b => b.filter((v, i) => v || b[i - 1] !== 255);
  if (flags & 128 && version < 4) bytes = desync(bytes);
  let p = flags & 64 ? (version === 4 ? syncSafe(bytes, 0) : 4 + u32(bytes, 0)) : 0;
  for (let i = 0; i < 512 && p + (v2 ? 6 : 10) <= bytes.length && bytes[p]; i++) {
    const key = code(bytes, p, v2 ? 3 : 4);
    const size = v2 ? size24(bytes, p + 3) : version === 4 ? syncSafe(bytes, p + 4) : u32(bytes, p + 4);
    const format = v2 ? 0 : bytes[p + 9];
    p += v2 ? 6 : 10;
    if (p + size > bytes.length) break;
    let b = bytes.subarray(p, p + size);
    p += size;
    if (!size || format & (version === 4 ? 0xfc : 0xe0)) continue;
    if (version === 4 && ((flags & 128) || (format & 2))) b = desync(b);
    if (format & 1) b = b.subarray(4);
    if (key === 'TIT2' || key === 'TT2') tags.title = decode(b.subarray(1), b[0]);
    if (key === 'TPE1' || key === 'TP1') tags.artist = decode(b.subarray(1), b[0]);
    if (key === 'APIC' || key === 'PIC') {
      const start = v2 ? 4 : b.indexOf(0, 1) + 1;
      const step = b[0] === 1 || b[0] === 2 ? 2 : 1;
      for (let j = start + 1; start && j < b.length; j += step) {
        if (!b[j] && (step === 1 || !b[j + 1])) {
          picture(tags, b.subarray(j + step), b[start] === 3);
          break;
        }
      }
    }
  }
}

async function flac(tags, file) {
  let p = 4, budget = LIMIT;
  for (let i = 0; i < 64 && p + 4 <= file.size; i++) {
    const header = await slice(file, p, 4);
    const type = header[0] & 127;
    const size = size24(header, 1);
    p += 4;
    if ((type === 4 || type === 6) && size <= budget && p + size <= file.size) {
      const b = await slice(file, p, size);
      budget -= size;
      if (type === 4) {
        let j = 4 + u32(b, 0, true);
        const count = Math.min(512, u32(b, j, true));
        j += 4;
        for (let k = 0; k < count; k++) {
          const n = u32(b, j, true);
          j += 4;
          const item = decode(b.subarray(j, j + n));
          if (/^title=/i.test(item)) tags.title = item.slice(6);
          if (/^artist=/i.test(item)) tags.artist = item.slice(7);
          j += n;
        }
      } else {
        const j = 8 + u32(b, 4);
        const start = j + 24 + u32(b, j);
        picture(tags, b.subarray(start, start + u32(b, start - 4)), u32(b, 0) === 3);
      }
    }
    if (header[0] & 128) break;
    p += size;
  }
}

async function mp4(tags, file) {
  // A song can have the moov box after its audio. Walk headers to locate ilst.
  let at = 0, end = file.size, budget = 128;
  for (const target of ['moov', 'udta', 'meta', 'ilst']) {
    while (true) {
      if (at + 8 > end || --budget < 0) return;
      const header = await slice(file, at, 16);
      const extended = u32(header, 0) === 1;
      const size = extended ? u32(header, 8) * 2 ** 32 + u32(header, 12) : u32(header, 0);
      if (size < (extended ? 16 : 8) || at + size > end) return;
      if (code(header, 4) === target) {
        end = at + size;
        at += (extended ? 16 : 8) + (target === 'meta' ? 4 : 0);
        break;
      }
      at += size;
    }
  }
  const b = await slice(file, at, Math.min(LIMIT, end - at));
  for (let p = 0, i = 0; p + 24 <= b.length && i++ < 512;) {
    const n = u32(b, p);
    if (n < 8 || p + n > b.length) break;
    if (n >= 24 && code(b, p + 12) === 'data') {
      const key = code(b, p + 4);
      const data = b.subarray(p + 24, p + Math.min(n, 8 + u32(b, p + 8)));
      if (key === '©nam') tags.title = decode(data);
      if (key === '©ART' || (key === 'aART' && !tags.artist)) tags.artist = decode(data);
      if (key === 'covr') picture(tags, data, false);
    }
    p += n;
  }
}

export async function readTags(file) {
  const tags = {};
  try {
    const h = await slice(file, 0, 12);
    if (code(h, 0, 3) === 'ID3') id3(tags, await slice(file, 10, Math.min(LIMIT, syncSafe(h, 6))), h[3], h[5]);
    else if (code(h, 0) === 'fLaC') await flac(tags, file);
    else if (code(h, 4) === 'ftyp') await mp4(tags, file);
  } catch {
    // Missing or damaged metadata should never block playback.
  }
  return tags;
}
