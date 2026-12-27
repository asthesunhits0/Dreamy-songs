// CACHE and ASSETS are generated from the public app files during npm run build.
self.addEventListener('install',event=>{
  event.waitUntil(caches.open(CACHE).then(cache=>
    cache.addAll(ASSETS.map(path=>new Request(path,{cache:'reload',credentials:'omit'})))
  ))
})
self.addEventListener('activate',event=>{
  event.waitUntil((async()=>{
    for (const key of await caches.keys()) {
      if (key.startsWith('drift-shell-') && key!==CACHE) await caches.delete(key)
    }
    await self.clients.claim()
  })())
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
