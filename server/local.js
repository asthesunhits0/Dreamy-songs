import { createServer } from 'node:http'
import { mkdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { createHandler } from './app.js'
import { openStore } from './local-store.js'

const port = Number(process.env.PORT || 3000)
const root = resolve('public')
const types = {'.png':'image/png','.webmanifest':'application/manifest+json','.js':'text/javascript','.html':'text/html','.css':'text/css','.svg':'image/svg+xml','.ico':'image/x-icon','.mp3':'audio/mpeg','.webp':'image/webp','.woff2':'font/woff2','.txt':'text/plain'}
mkdirSync('.local',{recursive:true,mode:0o700})
const handler = createHandler(openStore('.local/drift.sqlite'),{local:true})
createServer(async(req,res)=>{
  try {
    const url = new URL(req.url,'http://'+req.headers.host)
    if (url.pathname==='/api/drift') {
      const r=await handler(new Request(url,{method:req.method,headers:req.headers,
        body:['GET','HEAD'].includes(req.method)?undefined:req,duplex:'half'}))
      res.writeHead(r.status,Object.fromEntries(r.headers))
      return res.end(Buffer.from(await r.arrayBuffer()))
    }
    const file=resolve(root,'.'+(url.pathname==='/'?'/index.html':decodeURIComponent(url.pathname)))
    if (!file.startsWith(root+sep) || !types[extname(file)]) throw Error()
    const bytes=await readFile(file)
    res.writeHead(200,{'Content-Type':types[extname(file)]})
    res.end(bytes)
  } catch {
    res.writeHead(404)
    res.end('Not found')
  }
}).listen(port,'127.0.0.1',()=>console.log('Drift local http://127.0.0.1:'+port))
