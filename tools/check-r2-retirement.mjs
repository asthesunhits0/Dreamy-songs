// Temporary release check. No audio writes or removals. A failed R2 read
// must fail the check even when a legacy copy is still available.
import {neon} from '@neondatabase/serverless'
import {r2Client,checksum} from '../server/r2.js'
import {r2Store} from '../server/r2-store.js'
if (process.env.VERCEL_ENV!=='production' && !process.env.DRIFT_AUDIO_STORE) process.exit(0)
try {
  const objects=r2Client()
  if (!objects || process.env.DRIFT_R2_BUCKET!=='drift-songs') throw Error()
  const sql=neon(process.env.DATABASE_URL || process.env.POSTGRES_URL)
  const parts=await sql`SELECT r.owner_id,r.song_id,r.part,r.object_id,r.size,r.digest,
      encode(sha256(p.data),'hex') AS original
    FROM drift_r2_parts r LEFT JOIN drift_audio_parts p USING(owner_id,song_id,part)
    WHERE r.ready ORDER BY r.owner_id,r.song_id,r.part`
  const query=(text,args)=>sql.query(text,args)
  const transaction=steps=>sql.transaction(steps.map(([text,args])=>sql.query(text,args)))
  const store=r2Store({read(){throw Error('No fallback')}},query,transaction,objects)
  const totals={parts:0,bytes:0,backups:0}
  const manifest=[]
  for (const r of parts) {
    const path=[r.owner_id,r.song_id,r.part].join('/')
    const {bytes}=await store.read('drift/v1/audio/'+path)
    const hash=checksum(bytes)
    if (bytes.length!==r.size || hash!==r.digest || (r.original && r.original!==hash)) throw Error()
    manifest.push([path,r.object_id,hash].join('/'))
    totals.parts++
    totals.bytes+=bytes.length
    if (r.original) totals.backups++
  }
  console.log('Drift direct R2 verified',JSON.stringify(totals),checksum(manifest.join(',')))
} catch {
  console.error('Drift direct R2 check failed')
  process.exitCode=1
}
