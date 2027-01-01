import {playlists,localFile,copyMix,nameList,addEntries,importGuests} from './playlist-store.js'
import {syncAccount} from './playlist-sync.js'
import {listSongs,upload} from './library-api.js'
import {readTags} from './tags.js'
import {openPane} from './desktop.js'

const id=key=>document.getElementById(key)
const uuid=()=>crypto.randomUUID()
const unavailable='This playlist is no longer available. Reopen Options.'
function message(error) {
  if (error.name==='QuotaExceededError') return 'Not enough browser storage. Free up space and try again.'
  return error.message || 'Could not save changes in this browser.'
}

export function setupPlaylists({queue,settings,nowPlaying,refresh,discard,notify,makeTrack,audioFile}) {
  const tree=id('playlist-tree'), toggle=id('playlist-toggle'), names=id('playlist-names')
  const editor=id('list-editor'), picker=id('list-picker'), input=id('list-name')
  const choices=id('song-choices'), submit=id('add-selected')
  let owner='', lists=[], selected=null, editing, generation=0, loading, saving=0
  const find=key=>lists.find(list=>list.id===key)
  const selectedList=()=>find(selected)
  let useBytes=false
  const pendingMixes=new Map()
  let saveTimer, writing, transfer
  let session=new AbortController(), syncing, repeat=false, retry
  function scheduleSync() {
    if (!owner || transfer || navigator.onLine===false) return
    if (syncing) {
      repeat=true
      return syncing
    }
    const current=generation, signal=session.signal, name=owner
    clearTimeout(retry)
    syncing=(async()=>{
      try {
        do {
          repeat=false
          const fresh=await syncAccount(name,signal)
          if (current!==generation) return
          reconcile(fresh)
        } while (repeat)
      } catch (error) {
        if (current!==generation) return
        if (error.status===401) {
          notify('Your session changed. Sign in again to sync playlists.')
          setUser('')
        } else {
          notify(error.status===413?'Playlist data is too large to sync. Changes saved locally.':
            'Changes saved locally. Reopen Playlist to retry sync.')
          if (!error.status || error.status>=500) retry=setTimeout(()=>scheduleSync(),30000)
        }
      } finally {
        if (current===generation) syncing=null
      }
    })()
    return syncing
  }
  async function settle() {
    flush()
    await writing
    await syncing
  }

  function draw() {
    const scroll=tree.scrollTop
    names.replaceChildren()
    for (const list of lists) {
      const button=document.createElement('button')
      button.innerHTML='<i class="sprite folder"></i><span dir="auto"></span><small></small>'
      button.children[1].textContent=list.name
      button.lastElementChild.textContent=list.tracks.length
      button.title=list.name
      button.setAttribute('aria-current',String(list.id===selected))
      button.onclick=()=>select(list.id)
      names.append(button)
    }
    tree.scrollTop=scroll
    const list=selectedList()
    id('list-bar').hidden=!list
    id('open-list').textContent=list?.name || ''
    id('open-list').title=list?.name || ''
    const add=id('queue-add')
    add.title=list?'Add songs to playlist':'Add song'
    add.setAttribute('aria-label',add.title)
    refresh()
  }
  function view(key) {
    selected=key
    draw()
    id('tracks').scrollTop=0
  }
  function select(key) {
    view(key)
    openPane('queue-dialog')
  }
  id('back-queue').onclick=()=>select(null)
  id('queue-add').onclick=()=>selectedList()?openPicker():id('add').click()

  // Preserve references used by the player while refreshing list metadata.
  function reconcile(next) {
    const previous=new Map(lists.flatMap(list=>list.tracks.map(t=>[t.entryId,t])))
    for (const list of next) {
      list.tracks=list.tracks.map(track=>{
        const old=previous.get(track.entryId)
        previous.delete(track.entryId)
        if (!old) return {...track,art:'./media/dusk.webp'}
        if (pendingMixes.has(track.entryId)) track.mix=old.mix
        return Object.assign(old,track,{duration:old.duration || track.duration})
      })
    }
    lists=next
    if (!selectedList()) selected=null
    if (previous.size) {
      discard(track=>previous.has(track?.entryId))
      for (const track of previous.values()) if (track.art.startsWith('blob:')) URL.revokeObjectURL(track.art)
    }
    draw()
  }
  async function sync(change) {
    const current=generation
    saving++
    try {
      const next=await playlists(owner,change)
      if (current!==generation) return false
      reconcile(next)
      if (change) scheduleSync()
      return true
    } finally {saving--}
  }
  function reload() {
    loading=sync().then(ok=>ok && scheduleSync()).catch(()=>{notify('Allow browser storage to use playlists.');return false})
    return loading
  }
  function setUser(name) {
    if (owner===name) {
      if (owner) scheduleSync()
      return
    }
    flush()
    clearTimeout(retry)
    transfer?.abort()
    transfer=null
    session.abort()
    session=new AbortController()
    syncing=null
    repeat=false
    generation++
    owner=name
    editor.close()
    picker.close()
    reconcile([])
    reload()
    return true
  }
  function mutate(key,change) {
    return sync((data,saveFile)=>{
      const list=data.find(l=>l.id===key)
      if (!list) throw new Error(unavailable)
      change(list,saveFile)
    })
  }
  function flush() {
    clearTimeout(saveTimer)
    if (!pendingMixes.size) return
    const changes=new Map(pendingMixes)
    pendingMixes.clear()
    saving++
    const current=generation
    writing=playlists(owner,data=>{
      for (const list of data) for (const track of list.tracks) {
        if (changes.has(track.entryId)) track.mix=changes.get(track.entryId)
      }
    }).then(()=>{if (current===generation) scheduleSync()}).catch(()=>notify('Could not save your mix. Check browser storage.')).finally(()=>saving--)
  }
  function remember(track) {
    track.mix=copyMix(settings)
    if (!track.entryId) return
    pendingMixes.set(track.entryId,track.mix)
    clearTimeout(saveTimer)
    saveTimer=setTimeout(flush,250)
  }
  document.addEventListener('change',flush)
  document.addEventListener('visibilitychange',()=>{if (document.hidden) flush()})
  window.addEventListener('pagehide',flush)
  toggle.onclick=async()=>{
    tree.hidden=!tree.hidden
    toggle.setAttribute('aria-expanded',String(!tree.hidden))
    if (!tree.hidden) await reload()
  }
  // A file is promoted only after an explicit choice. The existing upload API
  // enforces the same type and quota limits as a regular library upload.
  async function shareFiles(keys,dialog) {
    const current=generation, name=owner
    const note=id(dialog===picker?'picker-note':'list-note')
    const controller=transfer=new AbortController()
    const cancel=()=>controller.abort()
    dialog.addEventListener('close',cancel)
    try {
      await syncing
      controller.signal.throwIfAborted()
      const unique=[...new Set(keys)]
      for (const [i,key] of unique.entries()) {
        const tracks=lists.flatMap(l=>l.tracks).filter(t=>t.fileKey===key)
        const track=tracks.find(t=>!t.cloud)
        if (!track) continue
        const report=fraction=>{note.textContent='Uploading '+(i+1)+' of '+unique.length+' · '+Math.round(fraction*100)+'%'}
        report(0)
        const file=await localFile(name,key)
        controller.signal.throwIfAborted()
        const song=tracks.find(t=>t.cloud)?.cloud || await upload(file,track,report,controller.signal,name)
        if (generation!==current) return
        await sync(data=>{
          for (const list of data) {
            for (const entry of list.tracks) {
              if (entry.fileKey===key && !entry.cloud && !list.tracks.some(t=>t.cloud?.id===song.id)) entry.cloud=song
            }
          }
        })
      }
    } catch (err) {
      if (current!==generation || controller.signal.aborted) return
      // Keep every unuploaded row usable, including after a quota failure.
      notify('Saved locally. '+message(err)+' Retry from Manage Playlist.')
    } finally {
      dialog.removeEventListener('close',cancel)
      if (transfer===controller) {
        transfer=null
        await scheduleSync()
      }
    }
  }
  async function accountNote(list) {
    const note=id('list-note'), current=generation
    note.textContent=owner?'Playlists and mixes sync with '+owner+'.':'Saved in this browser as a guest. Signing in opens separate playlists.'
    if (!owner) return
    const button=document.createElement('button')
    button.type='button'
    button.className='light-pill'
    if (list) {
      const keys=list.tracks.filter(t=>!t.cloud).map(t=>t.fileKey)
      if (!keys.length) return
      button.textContent='Upload local songs ('+keys.length+')'
      button.onclick=()=>{
        if (!confirm('Upload these device songs to '+owner+'’s private library for sync?')) return
        submitDialog(editor,async()=>{await shareFiles(keys,editor);return true})
      }
    } else {
      const guest=await playlists('').catch(()=>[])
      if (current!==generation || editing || !editor.open) return
      const ids=guest.filter(l=>!find(l.id)).map(l=>l.id)
      if (!ids.length) return
      button.textContent='Import guest playlists ('+ids.length+')'
      button.onclick=()=>{
        if (!confirm('Copy these guest playlists and upload their local songs to '+owner+'’s private library? Guest originals stay on this device.')) return
        submitDialog(editor,async()=>{
          const copied=await importGuests(owner,ids)
          if (current!==generation || !await sync()) return false
          await shareFiles(copied.flatMap(l=>l.tracks.map(t=>t.fileKey)),editor)
          if (current===generation && copied.length) select(copied[0].id)
          return true
        })
      }
    }
    note.append(button)
  }
  function edit(list) {
    editing=list?.id
    id('list-heading').textContent=list?'Manage Playlist':'New Playlist'
    accountNote(list)
    id('save-list').textContent=list?'Rename':'Create'
    id('list-tools').hidden=!list
    id('apply-mix').disabled=!list?.tracks.length
    editor.querySelector('.list-error').textContent=''
    input.value=list?.name || ''
    editor.showModal()
    input.select()
  }
  id('new-playlist').onclick=()=>edit()
  id('manage-list').onclick=()=>edit(selectedList())
  async function submitDialog(dialog,action) {
    if (dialog.hasAttribute('aria-busy')) return
    dialog.setAttribute('aria-busy','true')
    dialog.querySelector('.list-error').textContent=''
    const current=generation
    try {
      flush()
      if (await action() && current===generation) dialog.close()
    } catch (err) {
      if (current===generation) dialog.querySelector('.list-error').textContent=message(err)
    } finally {dialog.removeAttribute('aria-busy')}
  }
  id('list-form').onsubmit=event=>{
    event.preventDefault()
    const name=input.value, key=editing || uuid(), create=!editing
    submitDialog(editor,async()=>{
      if (!await sync(data=>{
        if (!create && !data.some(list=>list.id===key)) throw new Error(unavailable)
        nameList(data,key,name)
      })) return false
      select(key)
      if (create) tree.scrollTop=tree.scrollHeight
      return true
    })
  }
  id('delete-list').onclick=()=>{
    const key=editing
    if (!confirm('Delete this playlist and its saved mixes? Your original songs will stay in your library or on your device.')) return
    submitDialog(editor,()=>sync(data=>{
      const i=data.findIndex(list=>list.id===key)
      if (i!==-1) data.splice(i,1)
    }))
  }
  id('apply-mix').onclick=()=>{
    if (!confirm('Replace the saved effects and EQ for every song in this playlist with the current settings?')) return
    const mix=copyMix(settings)
    submitDialog(editor,()=>mutate(editing,list=>{
      for (const track of list.tracks) track.mix=copyMix(mix)
    }))
  }
  function remove(track) {
    flush()
    mutate(track.listId,list=>{
      list.tracks=list.tracks.filter(t=>t.entryId!==track.entryId)
    }).catch(err=>notify(message(err)))
  }
  function removeCloud(songId) {
    if (!owner) return
    sync(data=>{
      for (const list of data) list.tracks=list.tracks.filter(t=>t.cloud?.id!==songId)
    }).catch(err=>notify(message(err)))
  }

  let options=[], request=0
  function checkSelection() {
    const count=choices.querySelectorAll('input:checked').length
    submit.disabled=!count
    submit.textContent=count?'Add Selected ('+count+')':'Add Selected'
  }
  choices.onchange=checkSelection
  function populate(songs,empty,checkAll=false) {
    choices.replaceChildren()
    options=songs
    const list=selectedList()
    if (!list) return
    if (!songs.length) {
      const note=document.createElement('p')
      note.textContent=empty
      choices.append(note)
    }
    for (const song of songs) {
      if (song.file && !song.fileKey) song.fileKey=uuid()
      const row=document.createElement('label')
      const box=document.createElement('input')
      box.type='checkbox'
      box.disabled=list.tracks.some(t=>song.cloud?t.cloud?.id===song.cloud.id:t.fileKey===song.fileKey)
      box.checked=!box.disabled && (song===nowPlaying() || checkAll)
      const title=document.createElement('span')
      title.textContent=song.title+(box.disabled?' (added)':'')
      title.title=song.title+' — '+song.artist
      row.append(box,title)
      choices.append(row)
    }
    checkSelection()
  }
  async function source(kind) {
    const token=++request
    picker.querySelector('.list-error').textContent=''
    for (const btn of id('pick-source').children) btn.setAttribute('aria-pressed',String(btn.id==='from-'+kind))
    if (kind==='queue') return populate(queue,'Your queue is empty. Choose Device to add songs.')
    if (kind==='library' && !owner) return populate([],'Sign in through My Account to add songs from your library.')
    populate([],'Loading songs…')
    try {
      const songs=(await listSongs(owner)).map(cloud=>({cloud,title:cloud.title,artist:cloud.artist || 'Library'}))
      if (token===request) populate(songs,'No songs in your library.')
    } catch (err) {if (token===request) populate([],message(err))}
  }
  function openPicker() {
    id('picker-heading').textContent='Add to '+selectedList().name
    id('picker-note').textContent=owner?'Library songs sync automatically. Upload device files only if you choose to.':'Local songs are saved in this browser. Library songs need internet.'
    source('queue')
    picker.showModal()
  }
  id('from-queue').onclick=()=>source('queue')
  id('from-library').onclick=()=>source('library')
  id('from-files').onclick=()=>id('list-files').click()
  id('list-files').onchange=async event=>{
    const input=event.target
    const chosen=Array.from(input.files).filter(audioFile)
    input.value=''
    if (!chosen.length) {picker.querySelector('.list-error').textContent='Choose an audio file.';return}
    const token=++request
    for (const btn of id('pick-source').children) btn.setAttribute('aria-pressed',String(btn.id==='from-files'))
    populate([],'Reading song titles…')
    const songs=[]
    for (const file of chosen) {
      if (!file.size) continue
      const track=makeTrack(file)
      const tags=await readTags(file)
      if (token!==request) return
      if (tags.artist) track.artist=tags.artist
      if (tags.title) track.title=tags.title
      songs.push(track)
    }
    populate(songs,'Choose a non-empty audio file.',true)
  }
  picker.onclose=()=>{request++;options=[];choices.replaceChildren()}
  submit.onclick=()=>{
    const key=selected, mix=copyMix(settings)
    const songs=options.filter((_,i)=>choices.children[i].firstChild.checked)
      .map(song=>song===nowPlaying()?{...song,mix}:song)
    const current=generation
    async function store(items) {
      if (!await mutate(key,(list,saveFile)=>addEntries(list,items,mix,saveFile))) return false
      const keys=items.filter(t=>!t.cloud).map(t=>t.fileKey)
      if (owner && keys.length && navigator.onLine!==false &&
          confirm('Upload '+keys.length+' device song(s) to '+owner+'’s private library for sync? Cancel keeps them on this device.')) {
        await shareFiles(keys,picker)
      }
      return true
    }
    submitDialog(picker,async()=>{
      // Some WebKit stores reject File and Blob values in private sessions.
      // A failed transaction is atomic, so retry the same selection as bytes.
      if (!useBytes || !songs.some(s=>s.file)) {
        try {return await store(songs)}
        catch (error) {
          if (!songs.some(s=>s.file) || !(error.name==='DataCloneError' || /Blob|File data|clone/i.test(error.message))) throw error
          useBytes=true
        }
      }
      const items=[]
      for (const track of songs) {
        const file=track.file
        items.push(file ? {...track,file:{name:file.name,type:file.type,bytes:await file.arrayBuffer()}} : track)
        if (current!==generation || !picker.open) return false
      }
      return store(items)
    })
  }
  for (const btn of document.querySelectorAll('[data-cancel]')) btn.onclick=()=>btn.closest('dialog').close()
  reload()
  return {view,selectedList,find,setUser,remove,removeCloud,remember,flush,
    file:track=>localFile(owner,track.fileKey),
    settle,busy:()=>saving>0 || pendingMixes.size>0 || !!syncing || !!transfer,
    ready:()=>loading}
}
