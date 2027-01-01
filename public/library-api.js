let partSize
async function call(op,method='GET',{data,query={},signal,binary=false,owner}={}) {
  if (navigator.onLine===false) throw new Error('Your library needs internet. Use Add Song to play local files offline.')
  const params=new URLSearchParams({op,...query})
  const headers={'X-Drift':'1'}
  if (owner) headers['X-Drift-Account']=owner
  let body=data
  if (data && !(data instanceof Blob)) {
    body=JSON.stringify(data)
    headers['Content-Type']='application/json'
  }
  const response=await fetch('/api/drift?'+params,{method,headers,body,signal,cache:'no-store',credentials:'same-origin'})
  if (response.ok && binary) return response.blob()
  const result=await response.json().catch(()=>null)
  if (!result || !response.ok) {
    const error=new Error(result?.error || 'Could not reach your library. Please try again.')
    error.status=response.status
    throw error
  }
  if (result.partSize) partSize=result.partSize
  return result
}
export const session=()=>call('session')
export const login=(name,password)=>call('login','POST',{data:{name,password}})
export const register=(name,password)=>call('register','POST',{data:{name,password}})
export const logout=()=>call('logout','POST')
export const listSongs=async owner=> (await call('songs','GET',{owner})).songs
export const getPlaylists=(owner,signal)=>call('playlists','GET',{owner,signal})
export const savePlaylists=(owner,data,signal)=>call('syncPlaylists','POST',{data,owner,signal})
export const deleteSong=id=>call('remove','DELETE',{query:{id}})

export async function upload(file,{title,artist,fileKey},progress,signal,owner) {
  const {id,partSize,song}=await call('start','POST',{data:{title,artist,fileKey,size:file.size},signal,owner})
  if (song) return song
  try {
    for(let start=0;start<file.size;start+=partSize) {
      await call('part','PUT',{query:{id,part:start/partSize},data:file.slice(start,start+partSize,'application/octet-stream'),signal,owner})
      progress(Math.min(0.96,(start+partSize)/file.size))
    }
    const result=await call('finish','POST',{query:{id},signal,owner})
    progress(1)
    return result.song
  } catch (error) {
    await call('cancel','DELETE',{query:{id},owner}).catch(()=>{})
    throw error
  }
}
export async function songFile(song,signal) {
  if (!partSize) await session()
  const pieces=[]
  for(let part=0;part*partSize<song.size;part++) {
    pieces.push(await call('audio','GET',{query:{id:song.id,part},binary:true,signal}))
  }
  const file=new File(pieces,song.title,{type:song.type})
  if(file.size!==song.size) throw new Error('Incomplete download.')
  return file
}
