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

// The worker updates the complete offline shell together. Each tab decides
// independently when it can switch to that shell without interrupting work.
const handoffKey = 'drift-update-token'
function exchange(worker, message) {
  return new Promise((resolve,reject)=>{
    const {port1,port2} = new MessageChannel()
    const timer = setTimeout(()=>{port1.close(); reject(new Error('Update timed out'))},5000)
    port1.onmessage = event=>{
      clearTimeout(timer)
      port1.close()
      resolve(event.data)
    }
    worker.postMessage(message,[port2])
  })
}

export async function enableUpdates({busy, snapshot, restore}) {
  const sw = navigator.serviceWorker
  if (!sw) {
    status.textContent = 'Offline mode is unavailable in this browser.'
    return
  }
  let controller = sw.controller
  let pending = false, saving = false, restoring = true, interaction = 0
  let timer
  function schedule() {
    clearTimeout(timer)
    if (pending && !document.hidden) timer = setTimeout(apply,1500)
  }
  function blocked() {
    return restoring || document.hidden || busy() || document.querySelector('dialog[open], :active:is(button,input)')
  }
  async function apply() {
    if (saving || !pending) return
    if (blocked()) return schedule()
    const revision = interaction
    const worker = controller
    saving = true
    try {
      const token = crypto.randomUUID()
      // sessionStorage contains only the token, never songs or credentials.
      sessionStorage.setItem(handoffKey,token)
      const saved = await exchange(worker,{type:'drift:save',token,state:snapshot()})
      if (saved && controller===worker && revision===interaction && !blocked()) {
        pending = false
        location.reload()
        return
      }
      sessionStorage.removeItem(handoffKey)
    } catch {
      // If storage or the worker is unavailable, leave this session intact.
      // The next navigation already uses the installed version.
      pending = false
    } finally {
      saving = false
      schedule()
    }
  }
  sw.addEventListener('controllerchange',()=>{
    const previous = controller
    controller = sw.controller
    if (!previous || !controller || previous===controller) return
    pending = true
    schedule()
  })
  for (const name of ['pointerdown','keydown','input','change','click']) {
    document.addEventListener(name,()=>{interaction++; schedule()},true)
  }

  try {
    const token = sessionStorage.getItem(handoffKey)
    if (token && controller) {
      sessionStorage.removeItem(handoffKey)
      const state = await exchange(controller,{type:'drift:restore',token})
      if (state && !interaction) await restore(state)
    }
  } catch { /* An expired handoff must never prevent startup. */ }
  restoring = false

  const failed = () => { status.textContent = 'Offline setup incomplete. Reopen Drift while online to retry.' }
  try {
    const registration = await sw.register('/sw.js',{updateViaCache:'none'})
    function watch() {
      const worker = registration.installing
      worker?.addEventListener('statechange',()=>{
        if (worker.state==='installed' && registration.active) worker.postMessage({type:'drift:activate'})
        if (worker.state==='redundant' && !registration.active) failed()
      })
    }
    registration.addEventListener('updatefound',watch)
    watch()
    let checking = false, lastCheck = 0
    async function check(force=false) {
      schedule()
      registration.waiting?.postMessage({type:'drift:activate'})
      if (document.hidden || !navigator.onLine || checking || registration.installing) return
      if (!force && Date.now()-lastCheck<30000) return
      checking = true
      lastCheck = Date.now()
      try { await registration.update() } catch { /* Retry when the connection recovers. */ }
      finally { checking = false }
    }
    window.addEventListener('online',()=>check(true))
    window.addEventListener('focus',()=>check())
    window.addEventListener('pageshow',event=>{if (event.persisted) check(true)})
    document.addEventListener('visibilitychange',()=>check())
    setInterval(()=>check(),5*60*1000)
    if (registration.active) check(true)
    await sw.ready
    status.textContent = 'Ready for offline playback.'
  } catch { failed() }
}
