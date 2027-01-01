import {test} from 'node:test'
import assert from 'node:assert/strict'
import {PGlite} from '@electric-sql/pglite'
import {postgresStore} from '../server/postgres.js'
import {r2Store} from '../server/r2-store.js'
import {r2Client} from '../server/r2.js'
import {Conflict,StorageFull} from '../server/store.js'

const owner='a'.repeat(64),account='drift/v1/accounts/'+owner
const part=(song,index=0)=>'drift/v1/audio/'+owner+'/'+song+'/'+index
const data=Buffer.from('synthetic bytes')
const pending=id=>({id,expires:Date.now()+3600000})
async function setup(t,limits) {
  const db=new PGlite()
  t.after(()=>db.close())
  const query=async (text,params)=>(await db.query(text,params)).rows
  const transaction=steps=>db.transaction(async tx=>{
    const rows=[]
    for (const [text,params] of steps) rows.push((await tx.query(text,params)).rows)
    return rows
  })
  const legacy=postgresStore(query,transaction)
  const map=new Map()
  const objects={
    async get(id){return map.get(id)},
    async put(id,value){map.set(id,Buffer.from(value))},
    async delete(id){map.delete(id)}
  }
  const store=r2Store(legacy,query,transaction,objects,limits)
  let version
  async function profile(uploads,songs=[]) {
    const bytes=Buffer.from(JSON.stringify({pending:uploads.map(pending),songs:songs.map(id=>({id}))}))
    version=await store.write(account,bytes,version)
  }
  return {legacy,profile,query,map,store,objects}
}

test('R2 is opt-in, uses scoped signed requests and refuses arbitrary endpoints',async()=>{
  assert.equal(r2Client({AWS_ACCESS_KEY_ID:'other'}),null)
  const env={DRIFT_AUDIO_STORE:'r2',DRIFT_R2_ACCOUNT_ID:'f'.repeat(32),DRIFT_R2_BUCKET:'drift-songs',
    DRIFT_R2_ACCESS_KEY_ID:'test',DRIFT_R2_SECRET_ACCESS_KEY:'test'}
  assert.throws(()=>r2Client({...env,DRIFT_R2_BUCKET:'other/../../'}))
  assert.throws(()=>r2Client({...env,DRIFT_R2_ACCOUNT_ID:'example.org'}))
  const id=crypto.randomUUID()
  const calls=[]
  const client=r2Client(env,async req=>{
    assert.equal(req.url,'https://'+'f'.repeat(32)+'.r2.cloudflarestorage.com/drift-songs/drift/v1/'+id)
    assert.equal(req.redirect,'error')
    assert.match(req.headers.get('authorization'),/auto\/s3\/aws4_request/)
    calls.push(req.method)
    if (req.method==='PUT') assert.deepEqual(Buffer.from(await req.arrayBuffer()),data)
    return new Response(req.method==='GET'?data:null)
  })
  await client.put(id,data)
  assert.deepEqual(await client.get(id),data)
  await client.delete(id)
  assert.deepEqual(calls,['PUT','GET','DELETE'])
})

test('R2 accepts only pending owner uploads, reserves space and removes expired parts',async t=>{
  const {profile,query,store,map}=await setup(t,{bytes:data.length*2})
  const id=crypto.randomUUID(),other=crypto.randomUUID()
  await profile([id,other])
  await assert.rejects(store.write(part(crypto.randomUUID()),data),Conflict)
  await store.write(part(id),data)
  await assert.rejects(store.write(part(id),data),Conflict)
  await store.write(part(id,1),data)
  await assert.rejects(store.write(part(other),data),StorageFull)
  assert.equal((await store.usage()).neon_parts,0)
  assert.equal((await store.read(part(id))).bytes.equals(data),true)
  assert.equal(await store.read(part(id).replace(owner,'b'.repeat(64))),null)
  assert.equal((await store.usage()).puts,'2')
  assert.equal((await store.usage()).gets,'1')
  await profile([other],[id])
  assert.equal(await store.collect(),0)
  await profile([other])
  await store.remove([part(id),part(id,1)])
  assert.equal(map.size,0)
  await store.write(part(other),data)
  await query("UPDATE drift_accounts SET profile=jsonb_set(profile,'{pending,0,expires}','0')",[])
  assert.equal(await store.collect(),1)
  assert.equal(map.size,0)
})

test('R2 migration preserves Neon backups until a verified second pass',async t=>{
  const {profile,store,legacy,map}=await setup(t)
  const id=crypto.randomUUID()
  await profile([id])
  await legacy.write(part(id),data)
  await profile([],[id])
  assert.deepEqual((await store.read(part(id))).bytes,data)
  await assert.rejects(store.migrate({prune:true}),/copy pass/)
  assert.deepEqual(await store.migrate(),{copied:1,verified:1,removed:0})
  assert.deepEqual(await store.migrate(),{copied:0,verified:1,removed:0})
  const [key]=map.keys()
  map.set(key,Buffer.from('corrupt'))
  assert.deepEqual((await store.read(part(id))).bytes,data)
  await assert.rejects(store.migrate({prune:true}),/integrity/)
  assert.deepEqual((await legacy.read(part(id))).bytes,data)
  map.set(key,data)
  assert.equal((await store.migrate({prune:true})).removed,1)
  assert.equal(await legacy.read(part(id)),null)
  assert.deepEqual((await store.read(part(id))).bytes,data)
})

test('failed and canceled uploads cannot become playable or bypass budgets',async t=>{
  const {store,objects,profile,map,query}=await setup(t,{puts:2,gets:1})
  const id=crypto.randomUUID()
  await profile([id])
  const put=objects.put
  objects.put=async (...args)=>{await put(...args);throw Error('connection lost')}
  await assert.rejects(store.write(part(id),data),/connection lost/)
  assert.equal(await store.read(part(id)),null)
  assert.equal((await store.usage()).incomplete_parts,1)
  await query("UPDATE drift_r2_parts SET created_at=now()-interval '10 minutes'",[])
  await store.collect()
  assert.equal(map.size,0)
  objects.put=async (...args)=>{await put(...args);await profile([])}
  await assert.rejects(store.write(part(id),data),Conflict)
  assert.equal(map.size,0)
  await profile([id])
  await assert.rejects(store.write(part(id),data),StorageFull)
})
