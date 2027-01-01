import {neon} from '@neondatabase/serverless'
import {postgresStore} from './postgres.js'
import {r2Store} from './r2-store.js'
import {r2Client} from './r2.js'

export function cloudStore(env=process.env) {
  const url=env.DATABASE_URL || env.POSTGRES_URL
  if (!url) return null
  const sql=neon(url)
  const query=(text,params)=>sql.query(text,params)
  const transaction=steps=>sql.transaction(steps.map(([text,params])=>sql.query(text,params)))
  return r2Store(postgresStore(query,transaction),query,transaction,r2Client(env))
}
