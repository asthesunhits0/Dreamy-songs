import {neon} from '@neondatabase/serverless'
import {createHandler} from '../server/app.js'
import {postgresStore} from '../server/postgres.js'

const url=process.env.DATABASE_URL || process.env.POSTGRES_URL
const sql=url ? neon(url) : null
const store=sql && postgresStore(
  (text,params)=>sql.query(text,params),
  steps=>sql.transaction(steps.map(([text,params])=>sql.query(text,params)))
)

export default {fetch:createHandler(store)}
