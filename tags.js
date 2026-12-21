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
