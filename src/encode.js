import {
  AudioSample, AudioSampleSource, BufferTarget, Output, Quality,
  FlacOutputFormat, Mp3OutputFormat, Mp4OutputFormat
} from 'mediabunny'

// The encoder extensions run their WASM in workers. Only register each once.
const loaders = {
  mp3: async () => (await import('@mediabunny/mp3-encoder')).registerMp3Encoder(),
  flac: async () => (await import('@mediabunny/flac-encoder')).registerFlacEncoder(),
  m4a: async () => (await import('@mediabunny/aac-encoder')).registerAacEncoder()
}
const registered = new Map()

export async function loadEncoder(format) {
  if (!registered.has(format)) {
    registered.set(format,loaders[format]().catch(error=>{
      registered.delete(format)
      throw error
    }))
  }
  await registered.get(format)
  return async (pcm, signal, progress) => {
    const {sampleRate, length, blocks}=pcm
    const container = format==='mp3' ? new Mp3OutputFormat()
      : format==='flac' ? new FlacOutputFormat() : new Mp4OutputFormat()
    const output = new Output({format:container, target:new BufferTarget()})
    const source = new AudioSampleSource({
      codec:format==='m4a'?'aac':format,
      quality:new Quality(format==='flac'?'high':{bitrate:format==='mp3'?320000:256000})
    })
    output.addAudioTrack(source)
    try {
      await output.start()
      let offset=0
      for (const data of blocks(32768)) {
        if (signal.aborted) return
        const sample = new AudioSample({
          data, format:'s16', numberOfChannels:2, sampleRate, timestamp:offset/sampleRate
        })
        try {await source.add(sample)} finally {sample.close()}
        offset+=data.length/2
        progress(offset/length)
      }
      if (signal.aborted) return
      await output.finalize()
      const type={mp3:'audio/mpeg',m4a:'audio/mp4',flac:'audio/flac'}[format]
      return new Blob([output.target.buffer],{type})
    } finally {
      if (output.state!=='finalized') await output.cancel().catch(()=>{})
    }
  }
}
