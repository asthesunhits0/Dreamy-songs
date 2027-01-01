import test from 'node:test'
import assert from 'node:assert/strict'
import { createHandler } from '../server/app.js'
import { openStore } from '../server/local-store.js'
import { PGlite } from '@electric-sql/pglite'
import { r2Client } from '../server/r2.js'
import { r2Store } from '../server/r2-store.js'
import { postgresStore } from '../server/postgres.js'
import { Conflict, StorageFull } from '../server/store.js'

// Silent MPEG-1 Layer III frames, large enough to span two upload parts.
function multipartAudio() {
  const frame = Buffer.alloc(417)
  frame.set([0xff,0xfb,0x90,0x00])
  return Buffer.alloc(frame.length * 10000,frame)
}
const user = {name:'Sky_1',password:'a test passphrase'}
const origin = 'https://drift.test'
// Give independent test clients distinct addresses so the process-wide login
// throttle still applies without coupling the storage engine suites.
let nextClient=10
function client(handle) {
  const ip='192.0.2.'+nextClient++
  let cookie=''
  const call = async (op,data,query={},method=data?'POST':'GET',custom={}) => {
    const params=new URLSearchParams({op,...query})
    const response=await handle(new Request(origin+'/api/drift?'+params,{
      method, headers:{'x-drift':'1','x-real-ip':ip,cookie,origin,'content-type':'application/json',...custom},
      body:data ? Buffer.isBuffer(data) ? data : JSON.stringify(data) : null
    }))
    const auth=response.headers.get('set-cookie')
    if(auth) cookie=auth.split(';')[0]
    assert.match(response.headers.get('cache-control'),/no-store/)
    const body=response.headers.get('content-type').includes('json') ?
      await response.json() : Buffer.from(await response.arrayBuffer())
    return {body,status:response.status,auth,cookie}
  }
  return call
}
async function postgres(t, budget, objects) {
  const db=new PGlite()
  t.after(()=>db.close())
  const query=async (text,params)=>(await db.query(text,params)).rows
  const transaction=steps=>db.transaction(async tx=>{
    const results=[]
    for (const [text,params] of steps) results.push((await tx.query(text,params)).rows)
    return results
  })
  const store=r2Store(postgresStore(query,transaction,budget),query,transaction,objects)
  return {store,db}
}

for (const engine of ['SQLite','Postgres','Postgres + simulated R2']) {
test(engine+' private accounts, integrity of multi-part playback, quota and revocation',async t=>{
  const bucket=new Map()
  const objects=engine.includes('R2') ? r2Client({
    DRIFT_AUDIO_STORE:'r2',DRIFT_R2_BUCKET:'drift-test',DRIFT_R2_ACCOUNT_ID:'0'.repeat(32),
    DRIFT_R2_ACCESS_KEY_ID:'test',DRIFT_R2_SECRET_ACCESS_KEY:'test'
  },async request=>{
    if (request.method==='PUT') bucket.set(request.url,await request.arrayBuffer())
    if (request.method==='DELETE') bucket.delete(request.url)
    if (request.method==='GET') return new Response(bucket.get(request.url))
    return new Response(null,{status:204})
  }) : null
  const store=engine==='SQLite' ? openStore(':memory:') : (await postgres(t,undefined,objects)).store
  if (store.close) t.after(()=>store.close())
  const handle=createHandler(store)
  const a=client(handle), b=client(handle)
  assert.equal((await a('songs')).status,401)
  assert.equal((await a('register',user,{},'POST',{origin:'https://other.test'})).status,403)
  assert.equal((await a('register',{...user,password:'1234'})).status,400)
  const signup=await a('register',user)
  assert.equal(signup.status,201)
  assert.match(signup.auth,/HttpOnly; SameSite=Lax;.*Secure/)
  assert.deepEqual(signup.body.user,{name:user.name})
  assert.equal((await b('register',{...user,name:user.name.toLowerCase()})).status,409)
  assert.equal((await b('login',{...user,password:'wrong password'})).status,401)
  assert.equal((await b('register',{...user,name:'Sky2'})).status,201)
  assert.equal((await a('start',{title:'test',size:signup.body.maxSongBytes+1})).status,413)
  const bytes=multipartAudio()
  const start=await a('start',{title:'أغنية',size:bytes.length,artist:'Drift'})
  assert.equal(start.status,201)
  const {id,partSize}=start.body
  assert.ok(bytes.length>partSize)
  assert.equal((await a('finish',null,{id},'POST')).status,409)
  assert.equal((await b('part',bytes.subarray(0,partSize),{id,part:0},'PUT')).status,404)
  assert.equal((await a('part',bytes.subarray(0,5),{id,part:0},'PUT')).status,400)
  for(let offset=0;offset<bytes.length;offset+=partSize) {
    assert.equal((await a('part',bytes.subarray(offset,offset+partSize),{id,part:offset/partSize},'PUT')).status,201)
  }
  if (objects) assert.equal(bucket.size,2)
  const finish=await a('finish',null,{id},'POST')
  assert.equal(finish.status,201)
  assert.equal(finish.body.song.type,'audio/mpeg')
  assert.equal(finish.body.song.title,'أغنية')
  assert.equal((await b('audio',null,{id,part:0})).status,404)
  assert.equal((await b('remove',null,{id},'DELETE')).status,404)
  assert.deepEqual((await b('songs')).body.songs,[])
  const oldCookie=signup.cookie
  await a('logout',null,{},'POST')
  assert.equal((await a('songs',null,{},'GET',{cookie:oldCookie})).status,401)
  assert.equal((await a('login',user)).status,200)
  assert.equal((await a('songs')).body.songs.length,1)
  const parts=[]
  for(let part=0;part*partSize<bytes.length;part++)parts.push((await a('audio',null,{id,part})).body)
  assert.deepEqual(Buffer.concat(parts),bytes)
  assert.equal((await a('remove',null,{id},'DELETE')).status,200)
  assert.equal(bucket.size,0)
  assert.equal((await a('audio',null,{id,part:0})).status,404)
  assert.deepEqual((await a('songs')).body.songs,[])
})
}

test('Postgres enforces quotas, ownership of pending parts, and cleanup',async t=>{
  const {store,db}=await postgres(t,10)
  const uid='a'.repeat(64)
  const key='drift/v1/accounts/'+uid
  const song='dfdf5f4d-046e-47ae-850a-f8d101006ec2'
  const part='drift/v1/audio/'+uid+'/'+song+'/'
  const profile=Buffer.from(JSON.stringify({pending:[{id:song,expires:Date.now()+60000}]}))
  const version=await store.write(key,profile)
  await assert.rejects(store.write(key,profile),Conflict)
  await store.write(part+0,Buffer.alloc(8))
  await assert.rejects(store.write(part+0,Buffer.alloc(1)),Conflict)
  await assert.rejects(store.write(part+1,Buffer.alloc(3)),StorageFull)
  await store.write(key,Buffer.from('{"pending":[]}'),version)
  await assert.rejects(store.write(key,profile,version),Conflict)
  await store.remove([part+0,part+1])
  await assert.rejects(store.write(part+1,Buffer.alloc(1)),Conflict)
  assert.deepEqual((await db.query('SELECT * FROM drift_audio_parts')).rows,[])
})

test('Invalid and canceled uploads never become playable',async t=>{
  const store=openStore(':memory:')
  t.after(()=>store.close())
  const call=client(createHandler(store))
  assert.equal((await call('register',user)).status,201)
  const {id}=(await call('start',{title:'fake.mp3',size:100})).body
  await call('part',Buffer.alloc(100),{id,part:0},'PUT')
  assert.equal((await call('finish',null,{id},'POST')).status,415)
  const retry=(await call('start',{title:'cancel',size:100})).body
  assert.equal((await call('cancel',null,{id:retry.id},'DELETE')).status,200)
  assert.deepEqual((await call('songs')).body.songs,[])
})
test('Concurrent writes reject stale versions and overwrites',async t=>{
  const store=openStore(':memory:')
  t.after(()=>store.close())
  const current=await store.write('example',Buffer.from('a'))
  await assert.rejects(store.write('example',Buffer.from('b')),Conflict)
  await store.write('example',Buffer.from('b'),current)
  await assert.rejects(store.write('example',Buffer.from('c'),current),Conflict)
})
test('Unconfigured deployments return a clear error without accepting credentials',async()=>{
  const request=client(createHandler(null))
  assert.equal((await request('register',user)).status,503)
})

for (const engine of ['SQLite','Postgres']) {
test(engine+' playlist sync checks session, song ownership, revision, mix integrity and deletion',async t=>{
  const store=engine==='Postgres' ? (await postgres(t)).store : openStore(':memory:')
  if (store.close) t.after(()=>store.close())
  const handle=createHandler(store)
  const a=client(handle), b=client(handle), other=client(handle)
  const headers={'X-Drift-Account':user.name}
  const read=who=>who('playlists',null,{},'GET',headers)
  const write=(data,who=a,name=user.name)=>who('syncPlaylists',data,{},'POST',{'X-Drift-Account':name})
  assert.equal((await read(a)).status,401)
  const ip={'x-real-ip':engine==='Postgres'?'192.0.2.2':'192.0.2.1'}
  assert.equal((await a('register',user,{},'POST',ip)).status,201)
  assert.equal((await other('register',{...user,name:'Other'},{},'POST',ip)).status,201)
  assert.equal((await read(other)).status,401)
  assert.equal((await a('playlists')).status,401)
  assert.deepEqual((await read(a)).body,{revision:null,lists:[],songs:[]})
  const bytes=multipartAudio().subarray(0,417*8)
  const file={title:'test',size:bytes.length,fileKey:crypto.randomUUID()}
  const start=()=>a('start',file,{},'POST',headers)
  const {id}=(await start()).body
  const parallel=(await start()).body
  assert.equal((await a('part',bytes,{id,part:0},'PUT',headers)).status,201)
  assert.equal((await a('finish',null,{id},'POST',headers)).status,201)
  assert.equal((await a('finish',null,{id:parallel.id},'POST',headers)).body.song.id,id)
  assert.equal((await start()).body.song.id,id)
  const mix={name:'Daydream',icon:'cloud',speed:86,eqOn:true,on:false,eq:[1,2,-3,4,5],
    reverb:40,echo:50,warmth:10,vinyl:14,boost:17}
  const track={entryId:crypto.randomUUID(),songId:id,mix}
  const data={revision:null,lists:[{id:crypto.randomUUID(),name:'ليلي',tracks:[track]}]}
  assert.equal((await write(data,other,'Other')).status,400)
  assert.equal((await write(data,other)).status,401)
  for (const invalid of [{name:'bad'},{eq:[13,0,0,0,0]},{speed:10},{boost:-1},{on:1}]) {
    const bad=structuredClone(data)
    Object.assign(bad.lists[0].tracks[0].mix,invalid)
    assert.equal((await write(bad)).status,400)
  }
  const saved=await write(data)
  assert.equal(saved.status,200)
  assert.equal(saved.body.songs.length,1)
  assert.equal((await write(data)).status,409)
  assert.equal((await b('login',user,{},'POST',ip)).status,200)
  const second=(await read(b)).body
  assert.deepEqual(second,saved.body)
  assert.deepEqual(second.lists[0].tracks,[track])
  const {revision,lists}=second
  const concurrent=await Promise.all([write({revision,lists}),write({revision,lists},b)])
  assert.deepEqual(concurrent.map(r=>r.status).sort(),[200,409])
  assert.equal((await a('remove',null,{id},'DELETE')).status,200)
  const cleared=(await read(b)).body
  assert.notEqual(cleared.revision,revision)
  assert.deepEqual(cleared.lists[0].tracks,[])
  assert.deepEqual(cleared.songs,[])
})
}
