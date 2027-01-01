import {downloadZip} from 'client-zip'

function filename(title) {
  return Array.from(title.replace(/[^\p{L}\p{M}\p{N} ()_-]/gu,'').trim()).slice(0,95).join('') || 'Song'
}

// Render one file at a time. The ZIP writer pulls the next item only after
// consuming the previous Blob. Never hand back a partial ZIP on failure.
export async function playlistZip(tracks,format,signal,render,report) {
  const digits=Math.max(2,String(tracks.length).length)
  async function* files() {
    for (const [index,track] of tracks.entries()) {
      if (signal.aborted) throw signal.reason
      report(index,0)
      const input=await render(track,percent=>report(index,percent))
      if (signal.aborted) throw signal.reason
      if (!input) throw new Error('Song export failed.')
      const number=String(index+1).padStart(digits,'0')
      yield {name:number+' - '+filename(track.title)+' - Drift.'+format,input}
    }
  }
  return downloadZip(files()).blob()
}
