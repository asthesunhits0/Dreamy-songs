// Use a fixed pool of small frames. Changing the link is supported by Chromium
// even where animated SVG favicons are rendered as still images.
const disc = document.getElementById('tab-disc')
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
const frames = []
let timer, playing = false, frame = 0
const image = new Image()
image.onload = () => {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 32
  const pen = canvas.getContext('2d')
  pen.translate(16,16)
  for (let i=0;i<60;i++) {
    pen.clearRect(-24,-24,48,48)
    pen.drawImage(image,-16,-16,32,32)
    frames.push(canvas.toDataURL())
    pen.rotate(Math.PI/30)
  }
  spinDisc(playing)
}
image.src = '/icons/cd-192.png'
export function spinDisc(on) {
  playing = on
  if (!on || reduced.matches) {
    clearInterval(timer)
    timer = null
    if (reduced.matches || !document.body.classList.contains('has-track')) {
      frame = 0
      disc.type = 'image/svg+xml'
      disc.href = '/favicon.svg?v=3'
    }
  } else if (!timer && frames.length) {
    disc.type = 'image/png'
    timer = setInterval(() => {
      frame = (frame+1)%frames.length
      disc.href = frames[frame]
    }, 10000/frames.length)
  }
}
reduced.addEventListener('change',()=>spinDisc(playing))

const dialog = document.getElementById('install-dialog')
const confirm = document.getElementById('install-confirm')
const guide = document.getElementById('install-guide')
const status = document.getElementById('offline-status')
const install = document.querySelector('[data-install]')
const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform==='MacIntel' && navigator.maxTouchPoints > 1)
let prompt, installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone
function explain() {
  confirm.hidden = !prompt || installed
  install.lastChild.textContent = installed ? 'Drift App' : 'Install Drift'
  guide.textContent = installed ? 'Drift is installed.' : prompt ? 'Add Drift to this device and open it in its own window.'
    : apple ? 'In Safari, tap Share, then Add to Home Screen. Enable Open as Web App if shown and tap Add.'
    : 'Choose Install Drift from the browser menu, or Add to Home Screen on Android. In Safari on Mac, choose File → Add to Dock.'
}
install.onclick = () => {
  explain()
  dialog.showModal()
}
window.addEventListener('beforeinstallprompt', event=>{
  event.preventDefault()
  prompt = event
  explain()
})
confirm.onclick = async () => {
  const request = prompt
  prompt = null
  confirm.hidden = true
  try {
    await request.prompt()
    if ((await request.userChoice).outcome==='accepted') installed=true
  } finally { explain() }
}
window.addEventListener('appinstalled',()=>{ installed=true; explain() })
explain()
if ('serviceWorker' in navigator) {
  const failed = () => { status.textContent = 'Offline setup incomplete. Reopen Drift while online to retry.' }
  navigator.serviceWorker.register('/sw.js').then(registration => {
    const worker = registration.installing
    worker?.addEventListener('statechange',()=>{
      if (worker.state==='redundant' && !registration.active) failed()
    })
    return navigator.serviceWorker.ready
  }).then(()=>{status.textContent='Ready for offline playback.'}).catch(failed)
} else status.textContent='Offline mode is unavailable in this browser.'
