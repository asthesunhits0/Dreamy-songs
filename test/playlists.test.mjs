import test from 'node:test'
import assert from 'node:assert/strict'
import {addEntries,copyMix,nameList} from '../public/playlist-store.js'
import {playlistZip} from '../src/playlist-export.js'

const mix={on:true,speed:72,eqOn:true,eq:[1,2,3,4,5]}
test('playlist creation and renaming preserve membership and reject empty or duplicate names',()=>{
  const lists=[]
  nameList(lists,'a','  ليلي  ')
  assert.equal(lists[0].name,'ليلي')
  nameList(lists,'b','Classic')
  assert.throws(()=>nameList(lists,'c',' classic '))
  assert.throws(()=>nameList(lists,'b','   '))
  lists[1].tracks.push({entryId:42})
  nameList(lists,'b','Night')
  assert.deepEqual(lists[1],{id:'b',name:'Night',tracks:[{entryId:42}]})
})

test('playlist snapshots keep separate EQ arrays and use references to cloud files',()=>{
  const list={id:'a',tracks:[]}
  const file=new Blob(['sample'])
  const local={title:'A',file,fileKey:'f',mix:{...mix,speed:120}}
  const cloud={title:'B',cloud:{id:'s'}}
  const writes=[]
  addEntries(list,[local,cloud,cloud,local],mix,(key,value)=>writes.push([key,value]))
  assert.deepEqual(writes,[['f',file]])
  const [a,b]=list.tracks
  assert.equal(list.tracks.length,2)
  assert.notEqual(a.entryId,b.entryId)
  assert.equal(a.listId,'a')
  assert.equal(b.cloud.id,'s')
  assert.equal(a.file,undefined)
  assert.equal(a.mix.speed,120)
  assert.equal(b.mix.speed,72)
  a.mix.eq[0]=12
  assert.equal(b.mix.eq[0],1)
  const snap=copyMix(a.mix)
  a.mix.eq[0]=0
  assert.equal(snap.eq[0],12)
  assert.equal(mix.eq[0],1)
})

test('playlist ZIP renders in order, numbering duplicate Unicode names and removing path separators',async()=>{
  const tracks=[{title:'../قمر',mix},{title:'../قمر',mix:{...mix,speed:110}}]
  const calls=[]
  const file=await playlistZip(tracks,'wav',new AbortController().signal,async t=>{
    calls.push(t.mix.speed)
    return new Blob([String(t.mix.speed)])
  },()=>{})
  assert.deepEqual(calls,[72,110])
  const bytes=Buffer.from(await file.arrayBuffer())
  assert.equal(bytes.readUInt32LE(0),0x04034b50)
  const index=bytes.lastIndexOf(Buffer.from([0x50,0x4b,0x05,0x06]))
  assert.equal(bytes.readUInt16LE(index+10),2)
  assert.ok(bytes.includes(Buffer.from('01 - قمر - Drift.wav')))
  assert.ok(bytes.includes(Buffer.from('02 - قمر - Drift.wav')))
  assert.ok(!bytes.includes(Buffer.from('../')))
})

test('canceling a batch or losing a song rejects instead of returning a partial archive',async()=>{
  for (const cancel of [false,true]) {
    const controller=new AbortController()
    let renders=0
    await assert.rejects(playlistZip(Array(3).fill({title:'Song'}),'mp3',controller.signal,async()=>{
      renders++
      if (renders===2) {
        if (cancel) controller.abort()
        else throw new Error('File missing')
      }
      return new Blob(['sample'])
    },()=>{}),cancel?/abort/i:/File missing/)
    assert.equal(renders,2)
  }
})
