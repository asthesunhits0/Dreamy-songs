// One-time production cutover. No public route or client credentials.
// The previous deployment keeps serving Neon until all these checks pass.
import {randomBytes,randomUUID} from 'node:crypto'
import {r2Client} from '../server/r2.js'
import {cloudStore} from '../server/cloud-store.js'
import {neon} from '@neondatabase/serverless'

if (process.env.VERCEL_ENV!=='production' && !process.env.DRIFT_AUDIO_STORE) process.exit(0)
let stage='configuration'
try {
  const {DRIFT_R2_BUCKET:bucket,DRIFT_R2_ACCOUNT_ID:account}=process.env
  const r2=r2Client(),store=cloudStore()
  if (bucket!=='drift-songs' || !r2 || !store?.migrate) throw new Error()
  const probe=randomUUID(), bytes=randomBytes(128)
  stage='probe PUT'
  await r2.put(probe,bytes)
  try {
    stage='probe GET'
    if (!(await r2.get(probe)).equals(bytes)) throw new Error()
    stage='anonymous read denial'
    const url='https://'+account+'.r2.cloudflarestorage.com/'+bucket+'/drift/v1/'+probe
    const res=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(15000)})
    await res.body?.cancel()
    if (![400,401,403,404].includes(res.status)) throw new Error()
  } finally {
    await r2.delete(probe)
  }
  console.log('Drift R2 probe passed')
  stage='source inventory'
  const sql=neon(process.env.DATABASE_URL || process.env.POSTGRES_URL)
  const [before]=await sql`SELECT count(*)::integer AS parts, sum(octet_length(data)) AS bytes
    FROM drift_audio_parts`
  if (!before.parts) throw new Error()
  console.log('Drift R2 source',JSON.stringify(before))
  stage='verified copy'
  const pass=await store.migrate()
  console.log('Drift R2 copy',JSON.stringify(pass))
  stage='independent reread'
  const check=await store.migrate()
  console.log('Drift R2 comparison',JSON.stringify(check))
  if (check.copied || check.verified!==pass.verified || !check.verified) throw new Error()
  stage='metadata comparison'
  const [result]=await sql`SELECT count(*)::integer AS parts, sum(r.size) AS bytes,
    count(*) FILTER (WHERE r.object_id IS NULL OR NOT r.ready
      OR r.digest<>encode(sha256(p.data),'hex') OR r.size<>octet_length(p.data))::integer AS mismatches
    FROM drift_audio_parts p JOIN drift_accounts a ON a.uid=p.owner_id
    LEFT JOIN drift_r2_parts r USING(owner_id,song_id,part)
    WHERE EXISTS (SELECT FROM jsonb_array_elements(a.profile->'songs') s WHERE s->>'id'=p.song_id::text)`
  if (result.mismatches || result.parts!==check.verified) throw new Error()
  console.log('Drift R2 validated',JSON.stringify(result))
} catch(e) {
  const reason=/^R2 (PUT|GET|DELETE) failed \(\d+\)$/.test(e.message)?e.message:e.name
  console.error('Drift R2 blocked',stage,reason,/^[A-Z0-9]{5}$/.test(e.code)?e.code:'')
  process.exitCode=1
}
