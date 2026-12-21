// Private blobs only. Never return their URLs, credential records or storage keys to clients.
import {get, put, del, BlobPreconditionFailedError, BlobNotFoundError} from '@vercel/blob'

export class Conflict extends Error {}

export const blobStore = {
  async read(path) {
    try {
      const result = await get(path, {access:'private', useCache:false})
      if (!result) return null
      return {bytes: Buffer.from(await new Response(result.stream).arrayBuffer()), version: result.blob.etag}
    } catch (err) {
      if (err instanceof BlobNotFoundError) return null
      throw err
    }
  },
  async write(path, bytes, version = null) {
    try {
      // Create once, or replace only the exact revision read by this request.
      const result = await put(path, bytes, {
        access:'private', addRandomSuffix:false, contentType:'application/octet-stream',
        ...(version ? {ifMatch:version, allowOverwrite:true} : {allowOverwrite:false})
      })
      return result.etag
    } catch (e) {
      if (e instanceof BlobPreconditionFailedError || /already exists|overwrite.*disabled/i.test(e.message)) throw new Conflict()
      throw e
    }
  },
  async remove(paths) { if (paths.length) await del(paths) }
}
