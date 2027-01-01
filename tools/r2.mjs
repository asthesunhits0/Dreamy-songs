// Private operator command only. No migration or admin route in the public API.
import {cloudStore} from '../server/cloud-store.js'
const action=process.argv[2]
if (!['status','copy','prune-verified','cleanup'].includes(action)) {
  throw new Error('Use status, copy, prune-verified or cleanup')
}
try {
  const store=cloudStore()
  if (!store?.migrate) throw new Error('R2 is disabled')
  if (action==='cleanup') console.log({cleaned:await store.collect()})
  if (action==='copy' || action==='prune-verified') {
    console.log(await store.migrate({prune:action==='prune-verified'}))
  }
  console.log(await store.usage())
} catch (err) {
  // Database and HTTP error details may contain credentials or object identifiers.
  console.error('Drift R2 operation stopped. Check configuration, connectivity, space and integrity.',err.name)
  process.exitCode=1
}
