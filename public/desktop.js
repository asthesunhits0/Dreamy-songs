// The same three panes are independent windows on desktop and tabs on mobile.
const id = key => document.getElementById(key)
const mobile = matchMedia('(max-width: 980px)')
const panes = [...document.querySelectorAll('.window')]
const tasks = [...document.querySelectorAll('.taskbar [data-open]')]
const menu = id('menu')
let anchor, panel

function select(pane) {
  for (const item of panes) {
    item.classList.toggle('front', item===pane)
    item.style.zIndex = item===pane ? 3 : ''
  }
  for (const item of tasks) item.setAttribute('aria-pressed',String(item.dataset.open===pane?.id))
}

export function openPane(key) {
  const pane = id(key)
  for (const item of panes) if (item!==pane) item.classList.remove('expanded')
  pane.classList.remove('minimized')
  select(pane)
  if (mobile.matches) window.scrollTo(0,0)
}

function restore() {
  for (const pane of panes) {
    pane.classList.remove('minimized','expanded')
    pane.style.transform=''
  }
  openPane('player')
}

function minimize(pane,closed) {
  if (closed) pane.style.transform=''
  pane.classList.remove('expanded')
  if (mobile.matches) return openPane(pane.id==='player'?'library-window':'player')
  pane.classList.add('minimized')
  select(panes.find(item=>!item.classList.contains('minimized')))
}

function setupWindow(pane) {
  const bar = pane.querySelector('.titlebar')
  const controls = document.createElement('div')
  controls.className='win-actions'
  const maximize=()=>{
    openPane(pane.id)
    const full=pane.classList.toggle('expanded')
    if (!full) pane.style.transform=''
  }
  for (const [type,title,action] of [
    ['mini','Minimize',()=>minimize(pane,false)],
    ['max','Maximize or restore',maximize],
    ['close','Close',()=>minimize(pane,true)]
  ]) {
    const button=document.createElement('button')
    button.className=type
    button.title=title
    button.setAttribute('aria-label',title+' '+pane.getAttribute('aria-label'))
    button.onclick=action
    controls.append(button)
  }
  bar.append(controls)
  pane.addEventListener('pointerdown',()=>select(pane))
  pane.addEventListener('focusin',()=>select(pane))
  bar.ondblclick=event=>{if(!event.target.closest('button')) maximize()}
  bar.onpointerdown=event=>{
    if (mobile.matches || pane.classList.contains('expanded') || event.button!==0 || event.target.closest('button')) return
    const box=pane.getBoundingClientRect()
    const old=new DOMMatrix(getComputedStyle(pane).transform==='none'?'':getComputedStyle(pane).transform)
    bar.setPointerCapture(event.pointerId)
    bar.onpointermove=move=>{
      const dx=Math.max(-box.left,Math.min(innerWidth-box.right,move.clientX-event.clientX))
      const dy=Math.max(-box.top,Math.min(document.querySelector('.taskbar').getBoundingClientRect().top-box.bottom,move.clientY-event.clientY))
      pane.style.transform='translate('+Math.round(old.e+dx)+'px,'+Math.round(old.f+dy)+'px)'
    }
    bar.onlostpointercapture=()=>{bar.onpointermove=null}
  }
}

function dismiss() {
  if (!anchor) return
  anchor.setAttribute('aria-expanded','false')
  panel.hidden=true
  if (panel===menu) menu.replaceChildren()
  panel=null
  anchor=null
}
function popup(button,items) {
  const wasOpen=anchor===button
  dismiss()
  if (wasOpen) return
  anchor=button
  panel=id(button.getAttribute('aria-controls'))
  button.setAttribute('aria-expanded','true')
  panel.hidden=false
  if (panel!==menu) {
    const current=panel.querySelector('[aria-pressed=true]') || panel.firstElementChild
    current?.focus({preventScroll:true})
    return
  }
  for (const [text,action,target] of items) {
    const item=document.createElement('button')
    item.textContent=text
    item.disabled=!!target?.disabled
    item.onclick=()=>{
      dismiss()
      button.focus({preventScroll:true})
      action()
    }
    menu.append(item)
  }
  const rect=button.getBoundingClientRect()
  menu.style.width=button.classList.contains('combo') ? rect.width+'px' : ''
  menu.style.left=Math.max(3,Math.min(rect.left,innerWidth-menu.offsetWidth-4))+'px'
  menu.style.top=Math.max(3,rect.bottom+menu.offsetHeight>innerHeight ? rect.top-menu.offsetHeight : rect.bottom)+'px'
  menu.querySelector('button:enabled')?.focus({preventScroll:true})
}

function setupWallpaper() {
  const root = document.documentElement
  const dialog = id('wallpaper-dialog')
  const choices = dialog.querySelectorAll('[data-wallpaper]')
  id('wallpaper-button').onclick = () => {
    for (const choice of choices) {
      choice.setAttribute('aria-pressed', String(choice.dataset.wallpaper === root.dataset.wallpaper))
    }
    dialog.showModal()
    dialog.querySelector('[aria-pressed=true]').focus()
  }
  for (const choice of choices) {
    choice.onclick = () => {
      root.dataset.wallpaper = choice.dataset.wallpaper
      try {
        localStorage.setItem('drift.wallpaper', root.dataset.wallpaper)
      } catch { /* Keep the selection for this session when storage is blocked. */ }
      dialog.close()
    }
  }
}

export function setupDesktop(trackOptions) {
  setupWallpaper()
  panes.forEach(setupWindow)
  restore()
  mobile.addEventListener('change',restore)
  window.addEventListener('resize',()=>{
    dismiss()
    panes.forEach(pane=>pane.style.transform='')
  })
  const click=key=>()=>id(key).click()
  const showPlayer=()=>openPane('player')
  const presets=()=>{
    showPlayer()
    id('effects-tab').click()
    id('preset-button').focus()
    id('preset-button').click()
  }
  const control=(text,key)=>[text,click(key),id(key)]
  const add=['Add Song',click('add')]
  const library=['My Library',click('library-button')]
  const queue=['Play Queue',()=>openPane('queue-dialog')]
  const reset=['Reset Effects',click('reset')]
  const menus={
    file:[add,library,control('Export...','export'),control('Share story...','share')],
    playback:[control('Play / Pause','play'),control('Previous','previous'),control('Next','next'),control('Repeat Song','repeat'),reset],
    library:[library,['Playlists',()=>{openPane('library-window');if (id('playlist-tree').hidden) id('playlist-toggle').click()}],queue,add],
    queue:[add,control('Repeat Song','repeat'),library],
    edit:[['Effects',presets],reset,['Mute / Unmute',click('mute')]],
    view:[['Options',()=>openPane('library-window')],['Drift CD Player',showPlayer],queue,['Arrange Windows',restore],control('Wallpaper...','wallpaper-button'),['Install Drift',()=>document.querySelector('[data-install]').click()]]
  }
  document.querySelectorAll('[data-open]').forEach(el=>el.onclick=()=>openPane(el.dataset.open))
  document.querySelectorAll('[data-click]').forEach(el=>el.onclick=click(el.dataset.click))
  document.querySelectorAll('[data-help]').forEach(el=>el.onclick=()=>id('help').showModal())
  for (const button of document.querySelectorAll('.presets .combo')) {
    button.onclick=()=>popup(button)
    id(button.getAttribute('aria-controls')).onclick=event=>{
      if (!event.target.closest('button')) return
      dismiss()
      button.focus({preventScroll:true})
    }
  }
  document.querySelectorAll('[data-menu]').forEach(el=>{
    el.setAttribute('aria-controls',menu.id)
    el.setAttribute('aria-expanded','false')
    el.onclick=()=>popup(el,menus[el.dataset.menu] || trackOptions(el.dataset.menu))
  })
  const outside=event=>{
    if (anchor && !panel.contains(event.target) && !anchor.contains(event.target)) dismiss()
  }
  document.addEventListener('pointerdown',outside)
  document.addEventListener('focusin',outside)
  document.addEventListener('keydown',event=>{
    if (!anchor) return
    if (event.key==='Escape') {
      anchor.focus()
      dismiss()
    } else if (['ArrowUp','ArrowDown'].includes(event.key)) {
      event.preventDefault()
      const buttons=[...panel.querySelectorAll('button:enabled')]
      if (!buttons.length) return
      const index=buttons.indexOf(document.activeElement)
      buttons[(index+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length].focus()
    }
  })
  const updateClock=()=>{id('clock').textContent=new Date().toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'})}
  updateClock()
  setInterval(updateClock,10000)
}
