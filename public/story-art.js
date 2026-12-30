// Draw the same 9:16 composition for the still, live preview and movie.
function createCanvas(width, height) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}
async function loadImage(src) {
  const image = new Image()
  image.src = src
  await image.decode()
  return image
}

export async function storyArt(canvas, track, duration) {
  const W = 1080,
    H = 1920
  const dark = document.documentElement.dataset.wallpaper === 'dark'
  const [sky, disc, atlas, cover] = await Promise.all([
    loadImage(dark ? './media/night-sky.webp' : './media/day-sky.webp'),
    loadImage('./icons/cd-512.png'),
    loadImage('./media/sprites.webp'),
    loadImage(track.art).catch(() => loadImage('./media/dusk.webp')),
    document.fonts.load('45px "VCR OSD Mono"'),
    document.fonts.load('58px LCD'),
  ])
  const base = createCanvas(W, H)
  let c = base.getContext('2d')
  function fit(text, y, size, color) {
    const chars = Array.from(text.slice(0, 256))
    const width = 670
    c.font = size + 'px "VCR OSD Mono",sans-serif'
    size = Math.max(36, Math.min(size, Math.floor((size * width) / c.measureText(chars.join('')).width)))
    c.font = size + 'px "VCR OSD Mono",sans-serif'
    while (
      chars.length &&
      c.measureText(chars.join('') + '...').width > width &&
      c.measureText(text).width > width
    )
      chars.pop()
    const line = chars.join('')
    print(line + (line === text ? '' : '...'), 136, y, size, color)
  }
  const gray = '#c5c4c8',
    white = '#fff',
    black = '#07070a',
    green = '#65ff7e'
  function box(x, y, w, h, f) {
    c.fillStyle = f
    c.fillRect(x, y, w, h)
  }
  function poly(p, f) {
    c.beginPath()
    p.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)))
    c.closePath()
    c.fillStyle = f
    c.fill()
  }
  function gradient(x, y, x2, y2, colors) {
    let g = c.createLinearGradient(x, y, x2, y2)
    colors.forEach((col, i) => g.addColorStop(i / (colors.length - 1), col))
    return g
  }
  function print(s, x, y, sz, col = black, align = 'left', font = '"VCR OSD Mono",sans-serif') {
    c.textAlign = align
    c.textBaseline = 'alphabetic'
    c.font = sz + 'px ' + font
    c.fillStyle = col
    c.fillText(s, x, y)
  }
  function edge(x, y, w, h, k, lt, rb) {
    box(x, y, w, h, rb)
    poly(
      [
        [x, y],
        [x + w, y],
        [x + w - k, y + k],
        [x + k, y + h - k],
        [x, y + h],
      ],
      lt,
    )
  }
  function raised(x, y, w, h, k = 4) {
    edge(x, y, w, h, k, white, '#101017')
    edge(x + k, y + k, w - 2 * k, h - 2 * k, k, '#e6e6eb', '#75747d')
    box(x + 2 * k, y + 2 * k, w - 4 * k, h - 4 * k, gray)
  }
  function well(x, y, w, h, fill, k = 4) {
    edge(x, y, w, h, k, '#7d7c84', white)
    edge(x + k, y + k, w - 2 * k, h - 2 * k, k, '#1b1b22', '#e3e2e6')
    box(x + 2 * k, y + 2 * k, w - 4 * k, h - 4 * k, fill)
  }
  function sparkle(x, y, k, opacity = 1) {
    c.save()
    c.globalAlpha = opacity
    c.translate(x, y)
    c.scale(k, k)
    box(-0.5, -4.5, 1, 9, '#c9cdff')
    box(-3.5, -0.5, 7, 1, '#c9cdff')
    box(-1.5, -1.5, 3, 3, white)
    box(-0.5, -3.5, 1, 7, white)
    box(-2.5, -0.5, 5, 1, white)
    c.restore()
  }
  function heart(x, y) {
    const rows = [
      '..###...###..',
      '.#+pp#.#ppp#.',
      '#+wwpp#ppppp#',
      '#pwwpppppppd#',
      '#ppppppppppd#',
      '#pppppppppdd#',
      '.#pppppppdd#.',
      '..#pppppdd#..',
      '...#pppdd#...',
      '....#pdd#....',
      '.....#d#.....',
      '......#......',
    ]
    const palette = { '#': '#190e2e', w: white, p: '#ff79b7', d: '#c2307b', '+': '#ffceee' }
    rows.forEach((r, j) => [...r].forEach((a, i) => a != '.' && box(x + i * 6, y + j * 6, 6, 6, palette[a])))
  }
  function tri(x, y, dir, size = 24) {
    poly(
      [
        [x - (dir * size) / 2, y - size * 0.76],
        [x - (dir * size) / 2, y + size * 0.76],
        [x + (dir * size) / 2, y],
      ],
      black,
    )
  }
  function transport() {
    for (let i = 0; i < 5; i++) {
      const x = 132 + 165 * i,
        mid = x + 78,
        y = 1381
      raised(x, 1336, 156, 90)
      if (i === 2) {
        box(mid - 20, y - 21, 14, 42, black)
        box(mid + 6, y - 21, 14, 42, black)
      } else {
        let s = i < 2 ? -1 : 1
        if (i === 0 || i === 4) {
          box(mid + s * 17 - 4, y - 19, 8, 38, black)
          tri(mid - s * 4, y, s, 25)
        } else {
          tri(mid - 13, y, s, 26)
          tri(mid + 13, y, s, 26)
        }
      }
    }
  }
  function logo(atlas) {
    const el = createCanvas(299, 114),
      a = el.getContext('2d')
    a.drawImage(atlas, 694, 31, 299, 114, 0, 0, 299, 114)
    const pix = a.getImageData(0, 0, 299, 114),
      p = pix.data
    for (let i = 0; i < p.length; i += 4) p[i + 3] = 4 * p[i + 1] - 293
    a.putImageData(pix, 0, 0)
    a.clearRect(0, 97, 73, 18)
    c.save()
    c.imageSmoothingEnabled = false
    c.shadowColor = '#003de6'
    c.shadowOffsetX = 7
    c.shadowOffsetY = 11
    c.drawImage(el, 298, 161, 484, 185)
    c.restore()
  }
  let seed = 719
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  let stars = []
  function drawBase(sky, disc, atlas) {
    c.imageSmoothingEnabled = false
    // Match the desktop's centered cover crop without stretching the clouds.
    const scale = Math.max(W / sky.naturalWidth, H / sky.naturalHeight)
    const w = sky.naturalWidth * scale, h = sky.naturalHeight * scale
    c.drawImage(sky, (W - w) / 2, (H - h) / 2, w, h)
    c.imageSmoothingEnabled = true
    c.save()
    c.translate(0, 86)
    logo(atlas)
    c.save()
    c.shadowBlur = 38
    c.shadowOffsetY = 22
    c.shadowColor = '#0b0b5e9f'
    box(100, 379, 880, 1079, '#151650')
    c.restore()
    raised(100, 379, 880, 1079, 5)
    box(114, 393, 852, 70, gradient(114, 0, 966, 0, ['#050787', '#093f9e', '#0877c6']))
    c.drawImage(disc, 125, 399, 58, 58)
    print('Drift CD Player', 195, 444, 45, white)
    for (let x of [783, 840, 902]) raised(x, 401, 54, 54, 3)
    box(793, 437, 25, 6, black)
    box(851, 413, 31, 28, black)
    box(855, 420, 23, 17, gray)
    for (let i = 0; i < 7; i++) {
      box(913 + 4 * i, 414 + 4 * i, 7, 5, black)
      box(913 + 4 * i, 438 - 4 * i, 7, 5, black)
    }
    well(132, 484, 816, 528, gradient(0, 492, 0, 1004, ['#090f43', '#141870', '#3c44a1']))
    for (let i = 0; i < 140; i++) {
      let x = 149 + Math.floor(random() * 782),
        y = 498 + Math.floor(random() * 495),
        k = 2 + Math.floor(random() * 4)
      box(x, y, k, k, ['#797dda', '#d6d5ff', '#ffffff', '#9eb1ff'][i % 4])
    }
    stars = [
      [178, 584, 4],
      [164, 813, 3],
      [844, 541, 5],
      [891, 936, 4],
      [703, 971, 3],
      [896, 663, 3],
      [256, 231, 4],
      [819, 274, 5],
      [68, 767, 4],
      [1019, 557, 4],
      [50, 1280, 3],
      [1016, 1372, 4],
      [143, 326, 2],
      [870, 347, 2],
      [105, 1595, 4],
      [987, 1556, 3],
      [71, 1004, 2],
      [1031, 1023, 2],
    ]
    fit(track.title, 1093, 84, black)
    fit(track.artist, 1153, 50, '#08167a')
    heart(843, 1051)
    well(132, 1176, 816, 102, '#030906')
    box(137, 1300, 806, 12, white)
    box(137, 1300, 806, 8, black)
    transport()
    c.restore()
  }
  function frame(position, t, levels) {
    c.drawImage(base, 0, 0)
    c.save()
    c.translate(0, 86)
    stars.forEach(([x, y, size], i) => {
      let a = (1 + Math.sin(2 * t + i * 4.7)) * 0.5
      sparkle(x, y, Math.round(size * (0.75 + 0.6 * a)), 0.45 + 0.55 * a)
    })
    c.save()
    c.translate(674, 748)
    c.rotate(0.22 + (2 * Math.PI * t) / 6.6)
    c.drawImage(disc, -225, -225, 450, 450)
    c.restore()
    c.drawImage(sleeve, 162, 472)
    const elapsed = Math.floor(position),
      ts = String(Math.floor(elapsed / 60)).padStart(2, '0') + ':' + String(elapsed % 60).padStart(2, '0')
    c.save()
    c.shadowBlur = 7
    c.shadowColor = '#36ff6688'
    print(ts, 165, 1255, ts.length > 5 ? 46 : 58, green, 'left', 'LCD')
    c.restore()

    const bars = levels || [
      1, 2, 3, 3, 2, 4, 6, 7, 4, 5, 2, 3, 1, 2, 4, 2, 5, 3, 4, 6, 8, 7, 5, 3, 6, 5, 3, 4, 2, 1, 2, 4, 3, 2, 3,
      4, 3, 2, 1, 1,
    ]
    for (let i = 0; i < bars.length; i++) {
      for (let j = 0; j < bars[i]; j++) box(448 + i * 12, 1255 - j * 7, 9, 5, j > 6 ? '#caff91' : green)
    }
    const pos = 137 + Math.round((806 - 46) * Math.min(position / duration, 1))
    raised(pos, 1283, 46, 46, 3)
    c.restore()
  }
  drawBase(sky, disc, atlas)
  const sleeve = createCanvas(560, 550)
  c = sleeve.getContext('2d')
  c.save()
  c.shadowColor = '#00032ab0'
  c.shadowOffsetX = 13
  c.shadowOffsetY = 10
  c.shadowBlur = 21
  box(39, 39, 474, 474, '#15142e')
  c.restore()
  box(39, 39, 474, 474, '#eee6ff')
  c.imageSmoothingQuality = 'high'
  const side = Math.min(cover.naturalWidth, cover.naturalHeight)
  c.drawImage(
    cover,
    (cover.naturalWidth - side) / 2,
    (cover.naturalHeight - side) / 2,
    side,
    side,
    42,
    42,
    468,
    468,
  )
  c = canvas.getContext('2d', { alpha: false })
  return frame
}
