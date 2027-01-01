import {getPlaylists,savePlaylists} from './library-api.js'
import {playlists} from './playlist-store.js'

// The wire format has an explicit key order for comparing JSONB and browser
// snapshots. Never send local filenames, artwork, File objects or device keys.
export function project(lists) {
  return lists.map(({id,name,tracks})=>({
    id,name,tracks:tracks.filter(t=>t.cloud || t.songId).map(track=>{
      const {name,icon,on,eqOn,speed,eq,reverb,echo,warmth,vinyl,boost}=track.mix
      return {entryId:track.entryId,songId:track.cloud?.id || track.songId,
        mix:{name,icon,on,eqOn,speed,eq,reverb,echo,warmth,vinyl,boost}}
    })
  }))
}
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
const byId=lists=>new Map(lists.map(list=>[list.id,list]))
const entries=list=>new Map(list?.tracks.map(track=>[track.entryId,track]))

// Insert a newly shared song in its original position (it may previously
// have been a device-only track between two songs already in the library).
function insert(tracks,local,i) {
  const following=local.slice(i+1).map(t=>t.entryId)
  const next=tracks.findIndex(t=>following.includes(t.entryId))
  tracks.splice(next<0 ? tracks.length : next,0,local[i])
}

// Replay only local changes since the last acknowledged snapshot. A deleted
// list or entry isn't brought back by an old device editing another song.
export function mergeLists(base,local,remote,songs) {
  const before=byId(base), here=byId(local), result=byId(structuredClone(remote))
  const available=new Set(songs.map(s=>s.id))
  for (const id of before.keys()) if (!here.has(id)) result.delete(id)
  for (const list of local) {
    const old=before.get(list.id)
    if (old && !result.has(list.id)) continue
    const target=result.get(list.id) || {id:list.id,name:list.name,tracks:[]}
    if (!old || old.name!==list.name) target.name=list.name
    const was=entries(old), current=entries(list)
    target.tracks=target.tracks.filter(t=>!was.has(t.entryId) || current.has(t.entryId))
    const existing=entries(target)
    list.tracks.forEach((track,i)=>{
      const previous=was.get(track.entryId), shared=existing.get(track.entryId)
      if (shared) {
        if (!equal(previous?.mix,track.mix)) shared.mix=track.mix
      } else if (!previous && available.has(track.songId) && !target.tracks.some(t=>t.songId===track.songId)) {
        insert(target.tracks,list.tracks,i)
      }
    })
    result.set(list.id,target)
  }
  const names=new Set()
  for (const list of result.values()) {
    const original=list.name
    for (let i=2;names.has(list.name.toLowerCase());i++) list.name=original.slice(0,50).replace(/[\uD800-\uDBFF]$/,'')+' ('+i+')'
    names.add(list.name.toLowerCase())
  }
  return Array.from(result.values())
}

// Device-only rows stay on the device, even if another device deletes their
// parent. Never manufacture cloud references from untrusted track metadata.
export function materialize(shared,local,songs) {
  const library=byId(songs), existing=byId(local)
  const result=shared.map(({id,name,tracks})=>{
    const previous=entries(existing.get(id))
    return {id,name,tracks:tracks.map(({entryId,songId,mix})=>{
      const cloud=library.get(songId)
      const old=previous.get(entryId)
      return {entryId,listId:id,cloud,title:cloud.title,artist:cloud.artist || 'Library',
        duration:old?.duration,fileKey:old?.fileKey,mix}
    })}
  })
  const visible=byId(result)
  for (const list of local) {
    let target=visible.get(list.id)
    list.tracks.forEach((track,i)=>{
      if (track.cloud) return
      if (!target) {
        target={id:crypto.randomUUID(),name:list.name.slice(0,51).replace(/[\uD800-\uDBFF]$/,'')+' (local)',tracks:[]}
        result.push(target)
      }
      track.listId=target.id
      insert(target.tracks,list.tracks,i)
    })
  }
  return result
}

export async function syncAccount(owner,signal) {
  if (!owner) throw new Error('Sign in first.')
  for (let attempt=0;attempt<4;attempt++) {
    signal.throwIfAborted()
    const {base,lists}=await playlists(owner,null,true)
    const remote=await getPlaylists(owner,signal)
    const local=project(lists), server=project(remote.lists)
    const merged=mergeLists(base.lists,local,server,remote.songs)
    let saved=remote
    if (!equal(server,merged)) {
      try {saved=await savePlaylists(owner,{revision:remote.revision,lists:merged},signal)}
      catch (error) {if (error.status===409) continue; throw error}
    }
    signal.throwIfAborted()
    // Recheck within the commit: an edit may have landed while awaiting HTTP.
    const acknowledged=project(saved.lists)
    let again=false
    const next=await playlists(owner,(current,_,state)=>{
      if (state.revision!==base.revision) {again=true;return}
      const latest=project(current)
      const library=byId(saved.songs)
      for (const list of current) for (const t of list.tracks) {
        if (t.cloud && !library.has(t.cloud.id) && !local.some(l=>l.tracks.some(e=>e.songId===t.cloud.id))) {
          library.set(t.cloud.id,t.cloud)
        }
      }
      const songs=Array.from(library.values())
      const updated=equal(local,latest) ? acknowledged : mergeLists(local,latest,acknowledged,songs)
      const hydrated=materialize(updated,current,songs)
      current.splice(0,current.length,...hydrated)
      state.revision=saved.revision
      state.lists=acknowledged
      again=!equal(project(current),acknowledged)
    },true)
    if (!again) return next
  }
  throw new Error('Playlists are busy. Reopen Playlist to sync again.')
}
