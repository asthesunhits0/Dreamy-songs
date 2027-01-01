import * as api from './library-api.js'
import {readTags} from './tags.js'

const id = key => document.getElementById(key)
const mb = size => (size / 1048576).toFixed(1).replace(/\.0$/,'')+' MB'
const icon = name => '<svg aria-hidden="true"><use href="#i-'+name+'"/></svg>'
const loginForm = id('library-form')

export function setupLibrary({play,enqueue,remove,queued,notify,onAccount,beforeLogout}) {
  const dialog = id('library-dialog')
  const picker = id('library-files')
  const status = id('library-status')
  const title = id('library-title')
  let account, songs=[], signup=false, selected, controller, busy=false
  let sessionCheck=0
  function showAccount(user) {
    id('account-name').textContent=user?.name || 'Sign in'
    onAccount(user?.name || '')
  }
  // Restore only the taskbar label. Songs are still fetched on opening Library.
  async function checkSession() {
    if (busy || navigator.onLine===false) return
    const check=++sessionCheck
    try {
      const {user}=await api.session()
      if (check===sessionCheck) showAccount(user)
    } catch {
      // Keep the last confirmed label when offline or temporarily unreachable.
    }
  }
  window.addEventListener('online',checkSession)
  document.addEventListener('visibilitychange',()=>{
    if (!document.hidden) checkSession()
  })
  const sessionReady=checkSession()
  function say(text='',error=false) {
    status.textContent=text
    status.dataset.kind=error?'error':'info'
  }
  function panel(key,heading) {
    title.textContent=heading
    for (const item of ['auth','home','removal','retry']) id('library-'+item).hidden=item!==key
  }
  function signedOut() {
    account=null
    showAccount(null)
    songs=[]
    selected=null
    id('library-songs').replaceChildren()
    id('identity-name').textContent=''
    id('delete-summary').textContent=''
    loginForm.reset()
    remove()
  }
  function auth(create=false) {
    signup=create
    const action=signup?'Create account':'Sign in'
    panel('auth',action)
    id('help-signup').hidden=!signup
    id('auth-confirm').textContent=action
    id('password').autocomplete=signup?'new-password':'current-password'
    id('password').value=''
    id('auth-switch').textContent=signup?'I already have an account':'Create an account'
  }
  function report(err) {
    if (err.status===401 && account?.user) {
      signedOut()
      auth()
    }
    say(err.message || 'Please try again.',true)
  }
  function render() {
    panel('home','Your library')
    id('identity-name').textContent=account.user.name
    const used=songs.reduce((n,s)=>n+s.size,0)
    id('library-usage').textContent=mb(used)+' of '+mb(account.maxLibraryBytes)+' · '+mb(account.maxSongBytes)+' per song'
    const list=id('library-songs')
    list.replaceChildren()
    if (!songs.length) {
      const note=document.createElement('p')
      note.className='library-empty'
      note.textContent='Upload a song to play it here with your effects.'
      list.append(note)
    }
    for (const song of songs) {
      const row=document.createElement('div')
      row.className='library-track'
      const button=(action,description,svg)=>{
        const el=document.createElement('button')
        el.className='library-'+action
        el.title=description+' '+song.title
        el.setAttribute('aria-label',el.title)
        el.innerHTML=icon(svg)
        row.append(el)
        return el
      }
      const main=button('play','Play','play')
      const labels=document.createElement('span')
      const name=document.createElement('strong')
      name.textContent=song.title
      const by=document.createElement('small')
      by.textContent=[song.artist,mb(song.size)].filter(Boolean).join(' · ')
      labels.append(name,by)
      main.append(labels)
      main.onclick=()=>{dialog.close();play(song)}
      const inQueue=queued(song.id)
      const add=button('queue',inQueue?'Already queued':'Add to queue',inQueue?'check':'queue')
      add.disabled=inQueue
      add.onclick=()=>{
        enqueue(song)
        render()
        say('Added to queue.')
      }
      const del=button('delete','Delete','trash')
      del.disabled=!!controller
      del.onclick=()=>{
        selected=song
        say()
        panel('removal','Delete song?')
        id('delete-summary').textContent='“'+song.title+'” will be permanently removed from your library and this queue. The original on your device will stay intact.'
        id('keep-song').focus()
      }
      list.append(row)
    }
  }
  async function run(fn) {
    if (busy) return
    ++sessionCheck // A delayed background response must not undo a login or logout.
    busy=true
    dialog.setAttribute('aria-busy','true')
    const keys=['auth-confirm','auth-switch','library-logout','library-upload','delete-song','keep-song','library-retry']
    keys.forEach(k=>id(k).disabled=true)
    try { await fn() } catch(e) { report(e) }
    finally {
      busy=false
      dialog.removeAttribute('aria-busy')
      keys.forEach(k=>id(k).disabled=false)
      if (account?.user && !id('library-home').hidden) render()
    }
  }
  async function load(info) {
    if (!info.user) {
      signedOut()
      auth()
      say()
      return
    }
    if (account?.user && account.user.name!==info.user.name) signedOut()
    account=info
    showAccount(info.user)
    loginForm.reset()
    try {
      songs=await api.listSongs()
      render()
      say()
    } catch(e) {panel('retry','Your library'); throw e}
  }
  function refresh() {
    return run(async()=>{
      panel('retry','Your library')
      id('library-retry').hidden=true
      say('Opening library…')
      try {await load(await api.session())}
      catch(e) {panel('retry','Your library');throw e}
    })
  }
  id('library-button').onclick=()=>{
    dialog.showModal()
    if (!busy) refresh()
  }
  dialog.addEventListener('close',()=>{id('password').value=''})
  id('library-retry').onclick=refresh
  id('auth-switch').onclick=()=>{
    say()
    auth(!signup)
    id('username').focus()
  }
  loginForm.onsubmit=event=>{
    event.preventDefault()
    run(async()=>{
      say(signup?'Creating your account…':'Signing in…')
      const submit=signup?api.register:api.login
      const credentials=await submit(id('username').value.trim(),id('password').value)
      await load(credentials)
    })
  }
  id('library-logout').onclick=()=>run(async()=>{
    await beforeLogout()
    await api.logout()
    signedOut()
    auth()
    say('Signed out.')
  })
  id('keep-song').onclick=()=>{selected=null;say();render()}
  id('delete-song').onclick=()=>run(async()=>{
    await api.deleteSong(selected.id)
    songs=songs.filter(song=>song.id!==selected.id)
    remove(selected.id)
    selected=null
    say('Removed from your library.')
    render()
  })
  id('library-upload').onclick=()=>picker.click()
  id('cancel-upload').onclick=()=>controller?.abort()
  picker.onchange=()=>{
    const files=Array.from(picker.files)
    picker.value=''
    if (!files.length) return
    run(async()=>{
      controller=new AbortController()
      const {signal}=controller
      const meter=id('upload-meter')
      const failures=[]
      let count=0
      say()
      id('library-progress').hidden=false
      render()
      try {
        for (const file of files) {
          if (signal.aborted) break
          meter.value=0
          id('upload-name').textContent='Uploading '+file.name
          try {
            if (!file.size || file.size>account.maxSongBytes) throw new Error('Choose a file up to '+mb(account.maxSongBytes)+'.')
            const tags=await readTags(file)
            const title=tags.title || file.name.replace(/\.[^.]+$/,'') || file.name
            const saved=await api.upload(file,{title,artist:tags.artist||''},v=>meter.value=v,signal)
            songs.unshift(saved)
            count++
            render()
          } catch(e) {
            if (e.status===401) throw e
            if (!signal.aborted) failures.push(file.name+' — '+e.message)
          }
        }
        const result=signal.aborted?'Upload canceled.':count+' song'+(count===1?'':'s')+' saved.'
        say([result,...failures].join('\n'),!!failures.length)
        if (!dialog.open) notify(failures[0] || result)
      } finally {
        controller=null
        id('library-progress').hidden=true
        id('upload-name').textContent=''
      }
    })
  }
  return sessionReady
}
