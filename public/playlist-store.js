// Keep audio out of the metadata: a mix edit must never rewrite a song.
// File keys can be shared across playlists. Cloud songs only need a reference.
let connection
function open() {
  return connection ??= new Promise((resolve,reject)=>{
    const req=indexedDB.open('drift-playlists',1)
    req.onupgradeneeded=()=>{
      req.result.createObjectStore('lists')
      req.result.createObjectStore('audio')
    }
    req.onsuccess=()=>resolve(req.result)
    req.onerror=()=>reject(req.error)
  })
}

export async function localFile(owner,key) {
  const db=await open()
  return new Promise((resolve,reject)=>{
    const req=db.transaction('audio').objectStore('audio').get([owner,key])
    req.onsuccess=()=>{
      const file=req.result
      if (!file) return reject(new Error('File missing. Add the song again.'))
      resolve(file.bytes instanceof ArrayBuffer ? new File([file.bytes],file.name,{type:file.type}) : file)
    }
    req.onerror=()=>reject(req.error)
  })
}

function fileKeys(lists) {
  return new Set(lists.flatMap(list=>list.tracks.map(t=>t.fileKey)).filter(Boolean))
}

// Read-modify-write inside a single transaction so two tabs can't overwrite
// unrelated edits. Remove unreferenced files in the same commit.
export async function playlists(owner,change) {
  const db=await open()
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(['lists','audio'],change?'readwrite':'readonly')
    const store=tx.objectStore('lists')
    const audio=tx.objectStore('audio')
    const req=store.get(owner)
    let lists, failure
    req.onsuccess=()=>{
      lists=req.result || []
      if (!change) return
      try {
        const before=fileKeys(lists)
        change(lists,(key,file)=>{
          if (!before.has(key)) audio.put(file,[owner,key])
        })
        const after=fileKeys(lists)
        for (const key of before) if (!after.has(key)) audio.delete([owner,key])
        store.put(lists,owner)
      } catch (error) {
        failure=error
        tx.abort()
      }
    }
    tx.oncomplete=()=>resolve(lists)
    tx.onabort=()=>reject(failure || tx.error || new Error('Cannot save playlist.'))
  })
}

export function copyMix(settings) {
  return {...settings,eq:[...settings.eq]}
}
export function nameList(lists,id,name) {
  name=name.trim()
  if (!name || name.length>60) throw new Error('Enter a playlist name up to 60 characters.')
  if (lists.some(list=>list.id!==id && list.name.toLowerCase()===name.toLowerCase())) {
    throw new Error('This playlist name is already in use.')
  }
  const list=lists.find(list=>list.id===id)
  if (list) list.name=name
  else lists.push({id,name,tracks:[]})
}

export function addEntries(list,songs,settings,saveFile) {
  for (const song of songs) {
    const {cloud,fileKey,title,artist,duration}=song
    if (list.tracks.some(t=>cloud ? t.cloud?.id===cloud.id : t.fileKey===fileKey)) continue
    if (!cloud) saveFile(fileKey,song.file)
    list.tracks.push({entryId:crypto.randomUUID(),listId:list.id,cloud,fileKey,title,artist,duration,
      mix:copyMix(song.mix || settings)})
  }
}
