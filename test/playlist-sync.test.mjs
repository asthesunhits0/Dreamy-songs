import test from 'node:test'
import assert from 'node:assert/strict'
import {project,mergeLists,materialize} from '../public/playlist-sync.js'

const songs=['a','b','c'].map(id=>({id,title:'Song '+id}))
const mix={name:'Sunlit',icon:'warmth',on:true,eqOn:false,eq:[-1,2,3,4,5],speed:97,reverb:42,
  echo:15,warmth:60,vinyl:4,boost:10}
const entry=(songId,speed=97)=>({songId,entryId:'entry'+songId,mix:{...mix,speed}})
const list=(tracks,name='First',id='id')=>({id,name,tracks})

test('only shared song references and mix settings leave a device',()=>{
  const local=list([{fileKey:'secret',title:'secret',entryId:'local',mix},
    {cloud:songs[0],entryId:'entrya',mix:{...mix,private:'secret'},fileKey:'secret',art:'secret'}])
  const shared=project([local])
  assert.deepEqual(shared,[list([entry('a')])])
  const [here]=materialize(shared,[local],songs)
  assert.deepEqual(here.tracks.map(t=>t.fileKey),['secret','secret'])
  const [there]=materialize(shared,[],songs)
  assert.equal(there.tracks.length,1)
  assert.equal(there.tracks[0].cloud.id,'a')
  assert.equal(there.tracks[0].fileKey,undefined)
})

test('sync combines an offline rename, ordered insertion and independent mix edits',()=>{
  const base=[list([entry('a'),entry('c')])]
  const local=[list([entry('a',80),entry('b'),entry('c')],'Rename')]
  const remote=[list([entry('a'),entry('c',118)]),list([],'Other','other')]
  const merged=mergeLists(base,local,remote,songs)
  assert.deepEqual(merged,[list([entry('a',80),entry('b'),entry('c',118)],'Rename'),remote[1]])
  assert.deepEqual(mergeLists(base,local,merged,songs),merged)
})

test('offline edits never resurrect removed cloud songs or lists, local files survive',()=>{
  const base=[list([entry('a'),entry('b')])]
  const local=[list([entry('a',77),entry('c')])]
  assert.deepEqual(mergeLists(base,local,[],songs),[])
  assert.deepEqual(mergeLists(base,local,[list([entry('b')])],songs.slice(0,2)),[list([])])
  const [kept]=materialize([],[list([{entryId:'local',fileKey:'f',mix}])],songs)
  assert.notEqual(kept.id,'id')
  assert.equal(kept.tracks[0].listId,kept.id)
  assert.equal(kept.tracks[0].fileKey,'f')
})

test('legacy signed-in lists merge without replacing same-named cloud lists',()=>{
  const local=[list([entry('b')])]
  const remote=[list([entry('a')],'First','second')]
  const result=mergeLists([],local,remote,songs)
  assert.deepEqual(result,[...remote,list([entry('b')],'First (2)')])
})
