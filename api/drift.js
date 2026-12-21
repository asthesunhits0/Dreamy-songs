import {createHandler} from '../server/app.js'
import {blobStore} from '../server/store.js'

// Only the production function can access this server-side token.
export default {
  fetch: createHandler(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID ? blobStore : null)
}
