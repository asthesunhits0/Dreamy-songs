// CACHE and ASSETS are generated from the public app files during npm run build.
self.addEventListener('install',event=>{
  event.waitUntil((async()=>{
    const cache = await caches.open(CACHE)
    // Never displace the working offline player with a partial download.
    try {
      await cache.addAll(ASSETS.map(path=>new Request(path,{cache:'reload',credentials:'omit'})))
    } catch (error) {
      // addAll is atomic. Drop only the empty cache created by this failed build.
      if (!(await cache.keys()).length) await caches.delete(CACHE)
      throw error
    }
    await self.skipWaiting()
  })())
})
self.addEventListener('activate',event=>{
  event.waitUntil((async()=>{
    await self.clients.claim()
    for (const key of await caches.keys()) {
      if (key.startsWith('drift-shell-') && key!==CACHE) await caches.delete(key)
    }
  })())
})

// A paused player can pass File references to its replacement document. Keep
// them only in memory, keyed by a one-use random token specific to the tab.
// Keep the worker alive until the handoff completes or the tab goes away.
const handoffs = new Map()
self.addEventListener('message',event=>{
  const {type,token,state} = event.data || {}
  if (type==='drift:activate') {
    event.waitUntil(self.skipWaiting())
    return
  }
  const port = event.ports[0]
  if (!port || !token || !event.source || new URL(event.source.url).origin!==self.location.origin) return
  if (type==='drift:save') {
    event.waitUntil(new Promise(resolve=>{
      const finish = () => {
        clearTimeout(timer)
        handoffs.delete(token)
        resolve()
      }
      const timer = setTimeout(finish,30000)
      handoffs.set(token,{state,finish})
      port.postMessage(true)
    }))
  } else if (type==='drift:restore') {
    const entry = handoffs.get(token)
    port.postMessage(entry?.state)
    entry?.finish()
  }
})
self.addEventListener('fetch',event=>{
  const req=event.request
  const url=new URL(req.url)
  // Never cache API responses, user uploads or arbitrary requests.
  if (req.method!=='GET' || url.origin!==self.location.origin || !ASSETS.includes(url.pathname)) return
  event.respondWith((async()=>{
    const cache=await caches.open(CACHE)
    return await cache.match(url.pathname) || fetch(req)
  })())
})
