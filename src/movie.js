import {
  AudioBufferSource, BufferTarget, CanvasSource, Mp4OutputFormat,
  Output, Quality, WebMOutputFormat, canEncodeVideo, canEncodeAudio
} from 'mediabunny'
import {loadEncoder} from './encode.js'
import {fps, seconds} from '../public/story-clip.js'

// Prefer MP4. Some phones support hardware AVC only up to 720p, while
// browsers without AVC can still produce a local WebM download.
async function videoSettings() {
  for (const codec of ['avc','vp9']) {
    for (const width of [1080,720]) {
      const quality = new Quality({bitrate:width===1080 ? 5000000 : 2800000})
      const height = width*16/9
      if (!await canEncodeVideo(codec,{width,height,frameRate:fps,quality})) continue
      if (codec==='vp9' && !await canEncodeAudio('opus')) break
      return {codec,quality,width,height}
    }
  }
  throw new Error('Video encoding is unavailable here. Try an updated Chrome or Safari.')
}

// Encode with explicit timestamps. No microphone, screen capture, or wall-clock
// recording that can drift or lose frames while a phone is rendering.
export async function encodeStory(canvas, buffer, draw, signal, progress) {
  const {codec,quality,width,height} = await videoSettings()
  const mp4 = codec==='avc'
  if (mp4) await loadEncoder('m4a')
  signal.throwIfAborted()
  const output = new Output({
    format:mp4 ? new Mp4OutputFormat({fastStart:'in-memory'}) : new WebMOutputFormat(),
    target:new BufferTarget()
  })
  let scaled
  if (canvas.width!==width) {
    const small = document.createElement('canvas')
    small.width = width
    small.height = height
    scaled = small.getContext('2d',{alpha:false})
  }
  const video = new CanvasSource(scaled?.canvas || canvas,{codec,quality})
  const audio = new AudioBufferSource({codec:mp4?'aac':'opus',quality:new Quality({bitrate:192000})})
  output.addVideoTrack(video,{frameRate:fps})
  output.addAudioTrack(audio)
  try {
    await output.start()
    await audio.add(buffer)
    audio.close()
    const count=seconds*fps
    for (let i=0; i<count; i++) {
      signal.throwIfAborted()
      draw(i)
      scaled?.drawImage(canvas,0,0,width,height)
      await video.add(i/fps,1/fps)
      if (i%6===0) {
        progress(i/count)
        await new Promise(resolve=>setTimeout(resolve,0))
      }
    }
    await output.finalize()
    return new Blob([output.target.buffer],{type:mp4?'video/mp4':'video/webm'})
  } finally {
    if (output.state!=='finalized') await output.cancel().catch(()=>{})
  }
}
