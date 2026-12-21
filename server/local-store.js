// Persistent storage for development and tests only. Never used in the Vercel function.
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { Conflict } from './store.js'

export function openStore(file) {
  const db = new DatabaseSync(file)
  db.exec('CREATE TABLE IF NOT EXISTS objects (key TEXT PRIMARY KEY, bytes BLOB NOT NULL, version TEXT NOT NULL)')
  const read = db.prepare('SELECT bytes,version FROM objects WHERE key=?')
  const insert = db.prepare('INSERT OR IGNORE INTO objects(bytes,version,key) VALUES(?,?,?)')
  const replace = db.prepare('UPDATE objects SET bytes=?,version=? WHERE key=? AND version=?')
  const remove = db.prepare('DELETE FROM objects WHERE key=?')
  return {
    async read(key) {
      const result = read.get(key)
      return result ? {bytes: Buffer.from(result.bytes),version:result.version} : null
    },
    async write(key,bytes,version) {
      const next = randomUUID()
      const result = version ? replace.run(bytes,next,key,version) : insert.run(bytes,next,key)
      if (!result.changes) throw new Conflict()
      return next
    },
    async remove(paths) {for (const key of paths) remove.run(key)},
    close() { db.close() }
  }
}
