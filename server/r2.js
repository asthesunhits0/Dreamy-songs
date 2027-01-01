import {AwsClient} from 'aws4fetch'
import {createHash} from 'node:crypto'

export const checksum=bytes=>createHash('sha256').update(bytes).digest('hex')

// Only server code can address objects. Never accept an endpoint, key or
// access credentials from a browser request or inherit other S3 integrations.
export function r2Client(env=process.env,send=fetch) {
  if (env.DRIFT_AUDIO_STORE!=='r2') return null
  const {DRIFT_R2_ACCOUNT_ID:account,DRIFT_R2_BUCKET:bucket,
    DRIFT_R2_ACCESS_KEY_ID:accessKeyId,DRIFT_R2_SECRET_ACCESS_KEY:secretAccessKey}=env
  if (!/^[a-f0-9]{32}$/.test(account) || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)
      || !bucket || !accessKeyId || !secretAccessKey) throw new Error('Incomplete Drift R2 configuration')
  const client=new AwsClient({accessKeyId,secretAccessKey,region:'auto',service:'s3'})
  const root='https://'+account+'.r2.cloudflarestorage.com/'+bucket+'/drift/v1/'
  async function request(method,id,body) {
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) throw new Error('Invalid object id')
    const headers=body ? {'Content-Type':'application/octet-stream','X-Amz-Content-Sha256':checksum(body)} : {}
    const response=await send(await client.sign(root+id,{
      method,headers,body,redirect:'error',signal:AbortSignal.timeout(20000)
    }))
    if (!response.ok) {
      await response.body?.cancel()
      if (method==='DELETE' && response.status===404) return
      throw new Error('R2 '+method+' failed ('+response.status+')')
    }
    if (method==='GET') return Buffer.from(await response.arrayBuffer())
    await response.body?.cancel()
  }
  return {
    put:(id,bytes)=>request('PUT',id,bytes),
    get:id=>request('GET',id),
    delete:id=>request('DELETE',id)
  }
}
