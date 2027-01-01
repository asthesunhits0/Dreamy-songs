import {createHash, randomBytes, randomUUID, scrypt, timingSafeEqual} from 'node:crypto'
import {promisify} from 'node:util'
import {setPlaylists,unlinkSong,validId} from './playlists.js'
import {detectAudio} from './audio-type.js'
import {Conflict, StorageFull} from './store.js'

const derive = promisify(scrypt)
const hash = value => createHash('sha256').update(value).digest('hex')
const random = () => randomBytes(32).toString('hex')
const MiB = 1024 * 1024
// Both directions stay below the Vercel Functions payload limit.
const partSize = 3 * MiB
const maxSongBytes = 24 * MiB
const maxLibraryBytes = 100 * MiB
const sessionSeconds = 14 * 86400
const headers = {'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'}
const json = (body, status=200, extra={}) => Response.json(body, {status,headers:{...headers,...extra}})
const accountPath = uid => 'drift/v1/accounts/'+uid
const partPath = (uid,id,index) => 'drift/v1/audio/'+uid+'/'+id+'/'+index
const partCount = song => Math.ceil(song.size / partSize)
const partPaths = (uid,song) => Array.from({length:partCount(song)}, (_,i) => partPath(uid,song.id,i))
const metadata = user => ({user:user ? {name:user.name} : null, maxSongBytes, maxLibraryBytes, partSize})
const clean = (s, limit) => typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,limit) : ''
class HttpError extends Error {
  constructor(status,message) {super(message); this.status = status}
}
function requireThat(condition,status,message) {
  if (!condition) throw new HttpError(status,message)
}
async function readBody(request,max) {
  requireThat(Number(request.headers.get('content-length'))<=max,413,'This request is too large.')
  let length=0
  const chunks=[]
  for await (const bytes of request.body || []) {
    length += bytes.length
    requireThat(length<=max,413,'This request is too large.')
    chunks.push(bytes)
  }
  return Buffer.concat(chunks,length)
}
async function bodyJSON(request,limit=4096) {
  requireThat(request.headers.get('content-type')?.split(';')[0]==='application/json',415,'Expected JSON.')
  const bytes=await readBody(request,limit)
  let value
  try { value=JSON.parse(bytes.toString()) } catch {}
  requireThat(value && typeof value==='object' && !Array.isArray(value),400,'Invalid data.')
  return value
}

async function passwordKey(password,salt) {
  return derive(password,salt,32,{N:32768,r:8,p:3,maxmem:64*MiB})
}
async function getAccount(store,uid) {
  const data=await store.read(accountPath(uid))
  if (!data) return null
  if (!data.version) throw new Error('No account version')
  return {user:JSON.parse(data.bytes.toString()),version:data.version}
}
function save(store,uid,account) {
  return store.write(accountPath(uid),Buffer.from(JSON.stringify(account.user)),account.version)
}

// Fast per-instance throttle, supplemented by a persisted failure window for each account.
const attempts=new Map()
function throttle(ip) {
  const now=Date.now()
  if (attempts.size>4096) {
    for (const [key,v] of attempts) if (v.until<=now) attempts.delete(key)
    if (attempts.size>4096) attempts.delete(attempts.keys().next().value)
  }
  let item=attempts.get(ip)
  if (!item || item.until<=now) {
    item={count:0,until:now+60000}
    attempts.set(ip,item)
  }
  requireThat(++item.count<=18,429,'Too many attempts. Try again in a minute.')
}

async function authenticate(store,request,signup,cookie,ip) {
  throttle(ip)
  const data=await bodyJSON(request)
  const name=typeof data.name==='string' ? data.name.trim() : ''
  const password=data.password
  requireThat(/^[a-zA-Z0-9_-]{3,32}$/.test(name),400,'Use 3–32 letters, numbers, hyphens or underscores.')
  requireThat(typeof password==='string' && password.length>=10 && password.length<=128,400,'Use a password of 10–128 characters.')
  const uid=hash(name.toLowerCase())
  let record=await getAccount(store,uid)
  const now=Date.now()
  const salt=record?.user.salt || random()
  const failures=record?.user.failures?.filter(t=>now-t<300000) || []
  requireThat(failures.length<8,429,'Too many attempts. Please try again in five minutes.')
  const key=await passwordKey(password,salt)
  if (signup) {
    requireThat(!record,409,'That username is taken. Choose another one or sign in.')
    record={version:null,user:{name,salt,passwordHash:key.toString('hex'),sessions:[],songs:[],pending:[],failures:[]}}
  } else if (!record || !timingSafeEqual(Buffer.from(record.user.passwordHash,'hex'),key)) {
    if (record) {
      record.user.failures=[...failures,now]
      await save(store,uid,record)
    }
    throw new HttpError(401,'Check your username and password.')
  }
  const secret=random()
  record.user.failures=[]
  record.user.sessions=record.user.sessions.filter(s=>s.expires>now).slice(-4)
  record.user.sessions.push({digest:hash(secret),expires:now+sessionSeconds*1000})
  await save(store,uid,record)
  return json(metadata(record.user),signup?201:200,{'Set-Cookie':cookie(uid+'.'+secret)})
}

const verbs={playlists:'GET',syncPlaylists:'POST',session:'GET',register:'POST',login:'POST',logout:'POST',songs:'GET',start:'POST',part:'PUT',finish:'POST',cancel:'DELETE',remove:'DELETE',audio:'GET'}
export function createHandler(store,{local=false}={}) {
  const cookieName=local?'drift-local':'__Host-drift'
  const cookie=value=>cookieName+'='+value+'; Path=/; HttpOnly; SameSite=Lax; Max-Age='+(value?sessionSeconds:0)+(local?'':'; Secure')
  return async function handle(request) {
    try {
      const url=new URL(request.url)
      const op=url.searchParams.get('op')
      requireThat(Object.hasOwn(verbs,op),404,'Unknown action.')
      requireThat(verbs[op]===request.method,405,'Method not allowed.')
      // No cross-origin API access. A custom header stops simple cross-site form posts.
      const origin=request.headers.get('origin')
      const site=request.headers.get('sec-fetch-site')
      requireThat(request.headers.get('X-Drift')==='1' && (!origin || origin===url.origin) && (!site || site==='same-origin'),403,'Use the player on this site.')
      requireThat(store,503,'Cloud storage is not connected. You can still play files on this device.')
      if (op==='register' || op==='login') {
        const ip=request.headers.get('x-vercel-forwarded-for') || request.headers.get('x-real-ip') || 'local'
        return await authenticate(store,request,op==='register',cookie,ip)
      }
      const raw=request.headers.get('cookie')?.split(/;\s*/).find(c=>c.startsWith(cookieName+'='))?.slice(cookieName.length+1)
      const [,uid,secret]=raw?.match(/^([a-f0-9]{64})\.([a-f0-9]{64})$/) || []
      const record=uid && await getAccount(store,uid)
      const digest=secret && hash(secret)
      const user=record?.user.sessions.some(s=>s.digest===digest && s.expires>Date.now()) ? record.user : null
      if (op==='session') return json(metadata(user))
      if (op==='logout') {
        if (user) {
          user.sessions=user.sessions.filter(s=>s.digest!==digest)
          await save(store,uid,record)
        }
        return json(metadata(null),200,{'Set-Cookie':cookie('')})
      }
      requireThat(user,401,'Please sign in to use your library.')
      const expected=request.headers.get('X-Drift-Account')
      if (expected!==null || op==='playlists' || op==='syncPlaylists') {
        requireThat(expected===user.name,401,'Your session changed. Sign in again.')
      }
      if (op==='playlists' || op==='syncPlaylists') {
        if (op==='syncPlaylists') {
          setPlaylists(user,await bodyJSON(request,512*1024),requireThat)
          await save(store,uid,record)
        }
        return json({revision:user.playlistRevision || null,lists:user.playlists || [],songs:user.songs})
      }
      if (op==='songs') return json({songs:user.songs})
      if (op==='start') {
        const data=await bodyJSON(request)
        // A retry or another playlist can refer to the same approved device file.
        const source=expected && data.fileKey
        if (source) {
          requireThat(validId(source),400,'Invalid file reference.')
          const existing=user.songs.find(song=>song.playlistSource===source)
          if (existing) return json({song:existing})
        }
        const size=data.size
        requireThat(Number.isSafeInteger(size) && size>0 && size<=maxSongBytes,413,'Choose a song up to 24 MB.')
        const title=clean(data.title,160)
        requireThat(title,400,'Please choose a song with a title.')
        const now=Date.now()
        const expired=user.pending.filter(p=>p.expires<=now)
        if (expired.length) {
          await store.remove(expired.flatMap(s=>partPaths(uid,s)))
          user.pending=user.pending.filter(p=>p.expires>now)
        }
        requireThat(user.pending.length<4,429,'Finish your other uploads first.')
        const used=[...user.songs,...user.pending].reduce((n,s)=>n+s.size,0)
        requireThat(user.songs.length+user.pending.length<100 && used+size<=maxLibraryBytes,413,'Library limit reached. Delete a track to free up space.')
        const upload={id:randomUUID(),title,artist:clean(data.artist,120),size,expires:now+3600000}
        if (source) upload.playlistSource=source
        user.pending.push(upload)
        await save(store,uid,record)
        return json({id:upload.id,partSize},201)
      }
      const id=url.searchParams.get('id')
      // Only derive paths from records belonging to this authenticated account.
      const finished=op==='audio' || op==='remove'
      const song=(finished?user.songs:user.pending).find(s=>s.id===id)
      requireThat(song,404,'Song not found.')
      const paths=partPaths(uid,song)
      if (op==='remove' || op==='cancel') {
        if (finished) {
          user.songs=user.songs.filter(s=>s!==song)
          unlinkSong(user,id)
        }
        else user.pending=user.pending.filter(s=>s!==song)
        await save(store,uid,record)
        await store.remove(paths)
        return json({ok:true})
      }
      if (!finished) requireThat(song.expires>Date.now(),410,'The upload expired. Try again.')
      if (op==='part' || op==='audio') {
        const index=Number(url.searchParams.get('part')??-1)
        requireThat(Number.isInteger(index) && index>=0 && index<paths.length,400,'Invalid part number.')
        if (op==='audio') {
          const data=await store.read(paths[index])
          requireThat(data,404,'Audio unavailable.')
          return new Response(data.bytes,{headers:{...headers,'Content-Type':'application/octet-stream'}})
        }
        const length=Math.min(partSize,song.size-index*partSize)
        const bytes=await readBody(request,length)
        requireThat(bytes.length===length,400,'Incomplete audio part.')
        await store.write(paths[index],bytes)
        return json({ok:true},201)
      }
      // Two tabs may have started uploading the same local file before either finished.
      const existing=song.playlistSource && user.songs.find(s=>s.playlistSource===song.playlistSource)
      if (existing) {
        user.pending=user.pending.filter(s=>s!==song)
        await save(store,uid,record)
        await store.remove(paths)
        return json({song:existing})
      }
      const pieces=await Promise.all(paths.map(key=>store.read(key)))
      requireThat(pieces.every(Boolean),409,'Upload incomplete. Please retry.')
      const combined=Buffer.concat(pieces.map(p=>p.bytes))
      const type=combined.length===song.size && detectAudio(combined)
      user.pending=user.pending.filter(s=>s!==song)
      if (!type) {
        await save(store,uid,record)
        await store.remove(paths)
        throw new HttpError(415,'Choose a valid MP3, WAV, M4A, AAC, FLAC or Ogg song.')
      }
      const track={id,title:song.title,artist:song.artist,size:song.size,type,createdAt:Date.now()}
      if (song.playlistSource) track.playlistSource=song.playlistSource
      user.songs.unshift(track)
      await save(store,uid,record)
      return json({song:track},201)
    } catch (err) {
      if (err instanceof HttpError) return json({error:err.message},err.status)
      if (err instanceof StorageFull) return json({error:'Shared storage is full. You can still play songs locally.'},507)
      if (err instanceof Conflict) return json({error:'The library changed in another tab. Please retry.'},409)
      console.error('Library storage error',err.name)
      return json({error:'Library temporarily unavailable. Please try again.'},503)
    }
  }
}
