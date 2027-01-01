import {randomUUID} from 'node:crypto'

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const presets={Daydream:'cloud',Moonlight:'moon',Sunlit:'warmth','Deep space':'echo'}
const range=(n,min,max)=>Number.isInteger(n) && n>=min && n<=max
export const validId=id=>typeof id==='string' && uuid.test(id)

// Rebuild the exact public mix shape. Never persist caller-supplied track
// metadata, file contents or references to songs outside this account.
function readMix(m,check) {
  check(m && typeof m.name==='string' && Object.hasOwn(presets,m.name))
  check(typeof m.on==='boolean' && typeof m.eqOn==='boolean')
  check(range(m.speed,50,150) && Array.isArray(m.eq) && m.eq.length===5 && m.eq.every(v=>range(v,-12,12)))
  const mix={name:m.name,icon:presets[m.name],on:m.on,eqOn:m.eqOn,speed:m.speed,eq:m.eq}
  for (const key of ['reverb','echo','warmth','vinyl','boost']) {
    check(range(m[key],0,100))
    mix[key]=m[key]
  }
  return mix
}

export function setPlaylists(user,data,requireThat) {
  const check=valid=>requireThat(valid,400,'Invalid playlist or mix settings.')
  requireThat(data.revision===(user.playlistRevision || null),409,'Playlists changed. Refresh and retry.')
  check(Array.isArray(data.lists))
  const songs=new Set(user.songs.map(song=>song.id))
  const ids=new Set(), names=new Set()
  const previous=new Map(user.playlists?.map(list=>[list.id,list]))
  const lists=data.lists.map(list=>{
    check(validId(list?.id) && !ids.has(list.id))
    ids.add(list.id)
    check(typeof list.name==='string' && list.name.trim() && list.name.length<=60 && list.name.isWellFormed() && !/[\x00-\x1f\x7f]/.test(list.name))
    const name=list.name.trim()
    check(!names.has(name.toLowerCase()))
    names.add(name.toLowerCase())
    check(Array.isArray(list.tracks) && list.tracks.length<=songs.size)
    const used=new Set()
    const tracks=list.tracks.map(track=>{
      check(validId(track?.entryId) && !ids.has(track.entryId))
      check(songs.has(track.songId) && !used.has(track.songId))
      ids.add(track.entryId)
      used.add(track.songId)
      return {entryId:track.entryId,songId:track.songId,mix:readMix(track.mix,check)}
    })
    const old=previous.get(list.id)
    return {id:list.id,name,tracks,updatedAt:old?.name===name && sameTracks(old.tracks,tracks) ? old.updatedAt : Date.now()}
  })
  user.playlists=lists
  user.playlistRevision=randomUUID()
}

// jsonb does not preserve object key order.
function sameTracks(a,b) {
  return a.length===b.length && b.every(({entryId,songId,mix},i)=>{
    const old=a[i]
    return old.entryId===entryId && old.songId===songId &&
      Object.keys(mix).every(k=>k==='eq'?mix.eq.every((v,j)=>v===old.mix.eq[j]):mix[k]===old.mix[k])
  })
}

export function unlinkSong(user,songId) {
  for (const list of user.playlists || []) {
    const tracks=list.tracks.filter(t=>t.songId!==songId)
    if (tracks.length===list.tracks.length) continue
    list.tracks=tracks
    list.updatedAt=Date.now()
    user.playlistRevision=randomUUID()
  }
}
