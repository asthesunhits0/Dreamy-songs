import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {runInNewContext} from 'node:vm'

const worker = await readFile(new URL('../src/sw.js',import.meta.url),'utf8')
const origin='https://drift.example'
function setup(fail=false) {
  const calls=[], listeners={}
  const self={
    location:{origin},
    addEventListener:(type,handler)=>{listeners[type]=handler},
    skipWaiting:()=>calls.push('skip'),
    clients:{claim:()=>calls.push('claim')}
  }
  const caches={
    keys:async()=>['drift-shell-prev','another-app','drift-shell-next'],
    delete:key=>calls.push('delete '+key),
    async open() {
      return {
        keys:async()=>[],
        async addAll(requests) {
          assert.equal(requests.length,2)
          assert.ok(requests.every(req=>req.cache==='reload' && req.credentials==='omit'))
          if (fail) throw new Error('missing asset')
          calls.push('cached')
        }
      }
    }
  }
  class Request {
    constructor(path,options) { Object.assign(this,options,{path}) }
  }
  runInNewContext(worker,{self,caches,CACHE:'drift-shell-next',ASSETS:['/','/player.js'],URL,Request,setTimeout,clearTimeout})
  function dispatch(type,data={}) {
    let result
    listeners[type]({...data,waitUntil:p=>{result=p}})
    return result
  }
  return {calls,dispatch}
}
test('only activate a complete offline build, then claim existing tabs',async()=>{
  const failed=setup(true)
  await assert.rejects(failed.dispatch('install'),/missing asset/)
  assert.deepEqual(failed.calls,['delete drift-shell-next'])
  const {dispatch,calls}=setup()
  await dispatch('install')
  await dispatch('activate')
  assert.deepEqual(calls,['cached','skip','claim','delete drift-shell-prev'])
  for (const path of ['/api/drift?op=audio','/uploads/example','/sw.js']) {
    dispatch('fetch',{request:{method:'GET',url:origin+path},respondWith:()=>assert.fail('unexpected caching')})
  }
})
test('handoffs are isolated between tabs and consumed once',async()=>{
  const {dispatch}=setup()
  const replies=[]
  function message(type,token,state) {
    return dispatch('message',{source:{url:origin},data:{type:'drift:'+type,token,state},
      ports:[{postMessage:reply=>replies.push(reply)}]})
  }
  const a=message('save','a',{position:10})
  const b=message('save','b',{position:77})
  message('restore','b')
  message('restore','b')
  message('restore','a')
  await Promise.all([a,b])
  assert.deepEqual(replies,[true,true,{position:77},undefined,{position:10}])
})
