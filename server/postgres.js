import {Conflict, StorageFull} from './store.js'

// Built on the first database operation. Vercel can cold-start several instances at once.
const migrations = [
  'SELECT pg_advisory_xact_lock(174316032)',
  `CREATE TABLE IF NOT EXISTS drift_accounts (
    uid text PRIMARY KEY,
    profile jsonb NOT NULL,
    version uuid NOT NULL DEFAULT gen_random_uuid()
  )`,
  `CREATE TABLE IF NOT EXISTS drift_audio_parts (
    owner_id text NOT NULL REFERENCES drift_accounts(uid) ON DELETE CASCADE,
    song_id uuid NOT NULL,
    part smallint NOT NULL CHECK (part BETWEEN 0 AND 7),
    data bytea NOT NULL CHECK (octet_length(data) BETWEEN 1 AND 3145728),
    PRIMARY KEY (owner_id, song_id, part)
  )`
]

// The store receives only server-generated keys. The UI never sees SQL credentials.
export function parseKey(key) {
  const account = /^drift\/v1\/accounts\/([0-9a-f]{64})$/.exec(key)
  if (account) return [account[1]]
  const audio = /^drift\/v1\/audio\/([0-9a-f]{64})\/([0-9a-f-]{36})\/([0-7])$/.exec(key)
  if (!audio) throw new Error('Invalid storage key')
  return audio.slice(1)
}

export function postgresStore(query, transaction, audioBudget=350*1024*1024) {
  let ready
  async function run(text, params, reserveSpace=false) {
    ready ??= transaction(migrations.map(text=>[text,[]])).catch(err=>{ready=undefined; throw err})
    await ready
    if (!reserveSpace) return query(text,params)
    // Check the shared budget after gaining the lock, in a fresh READ COMMITTED
    // snapshot. Other accounts cannot race this check and consume the same space.
    const statements=[['SELECT pg_advisory_xact_lock(174316033)',[]]]
    if (params[2]==='0') {
      // Reclaim canceled and expired parts even if the uploader never returns.
      statements.push([`DELETE FROM drift_audio_parts p USING drift_accounts a
        WHERE a.uid=p.owner_id AND NOT EXISTS (
          SELECT FROM jsonb_array_elements(a.profile->'songs') song
          WHERE song->>'id'=p.song_id::text
        ) AND NOT EXISTS (
          SELECT FROM jsonb_array_elements(a.profile->'pending') upload
          WHERE upload->>'id'=p.song_id::text AND (upload->>'expires')::bigint > $1
        )`,[Date.now()]])
    }
    statements.push([text,params])
    return (await transaction(statements)).at(-1)
  }
  return {
    async read(key) {
      const ids=parseKey(key)
      if (ids.length===1) {
        const [row]=await run('SELECT profile::text AS profile, version FROM drift_accounts WHERE uid=$1',ids)
        return row ? {bytes:Buffer.from(row.profile),version:row.version} : null
      }
      const [row]=await run(`SELECT encode(data,'base64') AS audio FROM drift_audio_parts
        WHERE owner_id=$1 AND song_id=$2 AND part=$3`,ids)
      return row ? {bytes:Buffer.from(row.audio,'base64')} : null
    },
    async write(key,bytes,version) {
      const ids=parseKey(key)
      if (ids.length===1) {
        const params=[ids[0],bytes.toString()]
        const [row]=version
          ? await run(`UPDATE drift_accounts SET profile=$2::jsonb,version=gen_random_uuid()
              WHERE uid=$1 AND version=$3 RETURNING version`,[...params,version])
          : await run(`INSERT INTO drift_accounts(uid,profile) VALUES($1,$2::jsonb)
              ON CONFLICT DO NOTHING RETURNING version`,params)
        if (!row) throw new Conflict()
        return row.version
      }
      // Lock the account while validating this pending upload. A part arriving
      // after cancellation cannot recreate the song or overwrite a completed part.
      const [result]=await run(`WITH pending AS (
          SELECT uid FROM drift_accounts WHERE uid=$1 AND
            profile->'pending' @> jsonb_build_array(jsonb_build_object('id',$2::uuid::text))
          FOR UPDATE
        ), capacity AS (
          SELECT COALESCE(sum(octet_length(data)),0)+$5::int <= $6::bigint AS available
          FROM drift_audio_parts
        ), written AS (
          INSERT INTO drift_audio_parts(owner_id,song_id,part,data)
          SELECT uid,$2::uuid,$3::smallint,decode($4,'base64') FROM pending,capacity
          WHERE available ON CONFLICT DO NOTHING RETURNING 1
        )
        SELECT available,EXISTS(SELECT FROM written) AS saved FROM capacity`,
        [...ids,bytes.toString('base64'),bytes.length,audioBudget],true)
      if (!result.available) throw new StorageFull()
      if (!result.saved) throw new Conflict()
    },
    async remove(keys) {
      if (!keys.length) return
      // The API always removes whole songs owned by one authenticated account.
      const parsed=keys.map(parseKey)
      const owner=parsed[0][0]
      if (!parsed.every(([uid,song])=>uid===owner && song)) throw new Error('Invalid removal')
      const songs=[...new Set(parsed.map(([,id])=>id))]
      await run('DELETE FROM drift_audio_parts WHERE owner_id=$1 AND song_id=ANY($2::uuid[])',[owner,songs])
    }
  }
}
