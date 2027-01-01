import {Conflict,StorageFull} from './store.js'
import {parseKey} from './postgres.js'
import {checksum} from './r2.js'

const init=[
  'SELECT pg_advisory_xact_lock(174316034)',
  `CREATE TABLE IF NOT EXISTS drift_r2_parts (
    owner_id text NOT NULL REFERENCES drift_accounts(uid),
    song_id uuid NOT NULL, part smallint NOT NULL CHECK (part BETWEEN 0 AND 7),
    object_id uuid UNIQUE NOT NULL DEFAULT gen_random_uuid(),
    size integer NOT NULL CHECK (size BETWEEN 1 AND 3145728),
    digest text NOT NULL, ready boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (owner_id,song_id,part)
  )`,
  `CREATE TABLE IF NOT EXISTS drift_r2_usage (
    month date PRIMARY KEY, puts bigint NOT NULL, gets bigint NOT NULL
  )`
]
const month="date_trunc('month',now() AT TIME ZONE 'UTC')::date"
const liveSong=`EXISTS (SELECT FROM jsonb_array_elements(a.profile->'songs') s
  WHERE s->>'id'=p.song_id::text)`
const pending=`EXISTS (SELECT FROM jsonb_array_elements(a.profile->'pending') s
  WHERE s->>'id'=p.song_id::text AND (s->>'expires')::bigint>extract(epoch FROM now())*1000)`
const wherePart='owner_id=$1 AND song_id=$2::uuid AND part=$3'

// Reserved and incomplete uploads count against capacity until object deletion
// succeeds. The monthly counters cover requests made through this store only.
export function r2Store(legacy,query,transaction,objects,
  {bytes=9_000_000_000,puts=900_000,gets=9_000_000}={}) {
  if (!objects) return legacy
  let setup
  async function ready() {
    setup??=transaction(init.map(statement=>[statement,[]])).catch(err=>{setup=null;throw err})
    await setup
  }
  async function count(write) {
    const result=await query(`INSERT INTO drift_r2_usage AS u VALUES (${month},$1,$2)
      ON CONFLICT (month) DO UPDATE SET puts=u.puts+$1,gets=u.gets+$2
      WHERE u.puts+$1<=$3 AND u.gets+$2<=$4 RETURNING month`,
      [write?1:0,write?0:1,puts,gets])
    if (!result.length) throw new StorageFull()
  }
  async function download(row) {
    await count(false)
    const data=await objects.get(row.object_id)
    if (data.length!==row.size || checksum(data)!==row.digest) throw new Error('R2 integrity check failed')
    return data
  }
  async function discard(row) {
    await objects.delete(row.object_id)
    await query('DELETE FROM drift_r2_parts WHERE object_id=$1',[row.object_id])
  }
  // Keep a failed/in-flight reservation long enough for any outstanding PUT
  // to finish. Deleting by random generation ID cannot delete a later retry.
  async function collect() {
    await ready()
    const rows=await query(`SELECT p.object_id FROM drift_r2_parts p JOIN drift_accounts a ON a.uid=p.owner_id
      WHERE (NOT p.ready AND p.created_at<now()-interval '5 minutes')
        OR (p.ready AND NOT ${liveSong} AND NOT ${pending})
      ORDER BY p.created_at LIMIT 16`,[])
    for (const row of rows) await discard(row)
    return rows.length
  }
  async function writePart(ids,data,migrate=false) {
    await ready()
    if (!migrate && +ids[2]===0) await collect()
    const [, [result]]=await transaction([
      ['SELECT pg_advisory_xact_lock(174316035)',[]],
      [`WITH source AS (
        SELECT a.uid FROM drift_accounts a,
          (SELECT $2::uuid AS song_id) p
        WHERE a.uid=$1 AND ${migrate?liveSong:pending}
          AND ${migrate?'':'NOT'} EXISTS (SELECT FROM drift_audio_parts WHERE ${wherePart})
        FOR UPDATE OF a
      ), capacity AS (
        SELECT coalesce(sum(size),0)+$4::integer<=$6 AS available FROM drift_r2_parts
      ), reserved AS (
        INSERT INTO drift_r2_parts(owner_id,song_id,part,size,digest)
        SELECT uid,$2::uuid,$3,$4,$5 FROM source,capacity WHERE available
        ON CONFLICT DO NOTHING RETURNING object_id,size,digest
      ) SELECT * FROM capacity LEFT JOIN reserved ON true`,[...ids,data.length,checksum(data),bytes]]
    ])
    if (!result.available) throw new StorageFull()
    if (!result.object_id) throw new Conflict()
    await count(true)
    await objects.put(result.object_id,data)
    if (migrate) await download(result)
    const linked=await query(`UPDATE drift_r2_parts p SET ready=true FROM drift_accounts a
      WHERE p.object_id=$1 AND a.uid=p.owner_id AND ${migrate?liveSong:pending} RETURNING p.object_id`,[result.object_id])
    if (!linked.length) {
      await discard(result)
      throw new Conflict()
    }
  }
  async function lookup(ids) {
    const [part]=await query('SELECT object_id,size,digest FROM drift_r2_parts WHERE ready AND '+wherePart,ids)
    return part
  }
  return {
    async read(key) {
      const ids=parseKey(key)
      if (ids.length===1) return legacy.read(key)
      await ready()
      const part=await lookup(ids)
      if (!part) return legacy.read(key)
      try {return {bytes:await download(part)}}
      catch (err) {
        // An old verified copy may still exist during the migration window.
        const backup=await legacy.read(key)
        if (backup && checksum(backup.bytes)===part.digest) return backup
        throw err
      }
    },
    async write(key,data,version) {
      const ids=parseKey(key)
      if (ids.length===1) return legacy.write(key,data,version)
      await writePart(ids,data)
    },
    async remove(keys) {
      if (!keys.length) return
      const parsed=keys.map(parseKey), owner=parsed[0][0]
      if (!parsed.every(([uid,song])=>uid===owner && song)) throw new Error('Invalid removal')
      await ready()
      const rows=await query(`SELECT p.object_id FROM drift_r2_parts p JOIN drift_accounts a ON p.owner_id=a.uid
        WHERE p.owner_id=$1 AND p.song_id=ANY($2::uuid[]) AND p.ready AND NOT ${liveSong} AND NOT ${pending}`,
        [owner,[...new Set(parsed.map(([,song])=>song))]])
      for (const row of rows) await discard(row)
      await legacy.remove(keys)
    },
    collect,
    async usage() {
      await ready()
      const [stats]=await query(`SELECT coalesce(sum(size),0)::text AS reserved_bytes,
        count(*) FILTER (WHERE NOT ready)::integer AS incomplete_parts,
        (SELECT count(*) FROM drift_audio_parts)::integer AS neon_parts,
        coalesce((SELECT puts FROM drift_r2_usage WHERE month=${month}),0)::text AS puts,
        coalesce((SELECT gets FROM drift_r2_usage WHERE month=${month}),0)::text AS gets
        FROM drift_r2_parts`,[])
      return {...stats,limits:{bytes,puts,gets}}
    },
    async migrate({prune=false}={}) {
      await ready()
      const parts=await query(`SELECT p.owner_id,p.song_id,p.part FROM drift_audio_parts p
        JOIN drift_accounts a ON a.uid=p.owner_id WHERE ${liveSong} ORDER BY p.owner_id,p.song_id,p.part`,[])
      let copied=0,verified=0,removed=0
      for (const {owner_id:uid,song_id:song,part} of parts) {
        const ids=[uid,song,part]
        const old=await legacy.read('drift/v1/audio/'+ids.join('/'))
        if (!old) continue
        const row=await lookup(ids)
        if (!row) {
          if (prune) throw new Error('Complete the verified copy pass first')
          await writePart(ids,old.bytes,true)
          copied++
        } else {
          if (!(await download(row)).equals(old.bytes)) throw new Error('Source mismatch')
          if (prune) {
            const deleted=await query(`DELETE FROM drift_audio_parts WHERE ${wherePart}
              AND data=decode($4,'base64') AND EXISTS (
                SELECT FROM drift_r2_parts WHERE object_id=$5 AND ready
              ) RETURNING part`,[...ids,old.bytes.toString('base64'),row.object_id])
            removed+=deleted.length
          }
        }
        verified++
      }
      return {copied,verified,removed}
    }
  }
}
