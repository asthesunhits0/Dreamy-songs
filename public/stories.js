import {renderStory, speed} from './audio.js'
import {clipWindow, fps, seconds, spectrum} from './story-clip.js'

const el = key => document.getElementById('story-'+key)
const clock = value => String(Math.floor(value/60)).padStart(2,'0') + ':' +
  String(Math.floor(value%60)).padStart(2,'0') + '.' + Math.floor(value*10+.00001)%10

export function setupStories(engine, currentTrack, syncPlayer) {
  const dialog = el('dialog')
  const canvas = dialog.querySelector('canvas')
  const range = el('start')
  const link = document.querySelector('link[rel=canonical]').href
  el('logo').href = link
  el('url').value = link
  el('copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(link)
      el('copy').textContent = 'Copied!'
    } catch {
      el('url').hidden = false
      el('url').select()
    }
  }

  let session
  const message = (text,error=false) => {
    el('message').textContent = text
    el('message').dataset.error = error
  }

  function releaseFile() {
    if (el('save').hasAttribute('href')) URL.revokeObjectURL(el('save').href)
    el('save').removeAttribute('href')
    el('send').hidden = true
    session.file = null
  }
  function ready(blob) {
    const ext = blob.type.split('/')[1]
    const name = session.track.title.replace(/[\\/:*?"<>|]/g,'-').slice(0,80)+' - Drift.'+ext
    const file = new File([blob], name, {type:blob.type})
    session.file = file
    el('save').href = URL.createObjectURL(file)
    el('save').download = name
    el('save').textContent = 'Save '+ext.toUpperCase()
    el('send').hidden = false
    el('share').hidden = !navigator.share || !navigator.canShare?.({files:[file]})
    message(session.video ? '15 seconds · Stereo · '+ext.toUpperCase() : '1080 × 1920 · PNG')
  }
  el('share').onclick = async () => {
    const s = session
    stopPreview()
    try {
      // Share only the file. Sending a URL alongside it can replace the file
      // in some targets and would expose a visible URL in the caption.
      await navigator.share({files:[s.file]})
    } catch (error) {
      if (error.name!=='AbortError' && s===session) message('Could not share. Save the file and share it from your device.',true)
    }
  }

  function busy(value) {
    const s = session
    for (const id of ['photo','video','create','preview']) el(id).disabled = value
    range.disabled = value || Number(range.max)===0
    el('back').disabled = value || !s.start
    el('next').disabled = value || s.start>=Number(range.max)
    el('create').hidden = !s.video || !!s.file
  }
  function draw(s, frame=0) {
    const time = frame/fps
    s.draw((s.video?s.start:s.position)+time, time, s.video?s.levels?.[frame]:null)
  }
  function stopPreview() {
    if (!session?.source) return
    const s = session
    cancelAnimationFrame(s.animation)
    s.source.onended = null
    s.source.stop()
    s.source.disconnect()
    s.source = null
    el('preview').textContent = 'Preview with sound'
    draw(s)
    if (s.resume && engine.buffer===s.buffer && !engine.playing) {
      engine.play()
      syncPlayer()
    }
    s.resume = false
  }
  function selectStart() {
    stopPreview()
    releaseFile()
    const s = session
    s.start = range.valueAsNumber
    s.audio = s.levels = null
    const times = clock(s.start)+' – '+clock(s.start+seconds)
    el('times').textContent = times
    range.setAttribute('aria-valuetext',times)
    draw(s)
    busy(false)
    message('Choose the start of your 15-second mix.')
  }
  range.oninput = selectStart
  el('back').onclick = () => {range.value = session.start-1; selectStart()}
  el('next').onclick = () => {range.value = session.start+1; selectStart()}

  async function selectMode(video) {
    const s = session
    stopPreview()
    releaseFile()
    s.video = video
    el('photo').setAttribute('aria-pressed',String(!video))
    el('video').setAttribute('aria-pressed',String(video))
    el('cut').hidden = !video || s.total<seconds
    if (video && s.total>=seconds) return selectStart()
    draw(s)
    if (video) {
      busy(false)
      el('create').hidden = true
      message('This mix is under 15 seconds. Try a slower speed or share an image.',true)
      return
    }
    busy(true)
    message('Preparing image…')
    const blob = await new Promise(resolve=>canvas.toBlob(resolve,'image/png'))
    if (session!==s) return
    if (blob) ready(blob)
    else message('Image unavailable. Try again.',true)
    busy(false)
  }
  el('photo').onclick = () => selectMode(false)
  el('video').onclick = () => selectMode(true)

  async function prepare(s) {
    if (s.audio) return
    message('Applying your mix…')
    const audio = await renderStory(s.buffer,s.settings,s.start)
    s.controller.signal.throwIfAborted()
    s.levels = spectrum(audio)
    s.audio = audio
  }
  el('preview').onclick = async () => {
    if (session.source) return stopPreview()
    const s = session
    busy(true)
    try {
      await engine.unlock()
      if (session!==s) return
      await prepare(s)
      if (session!==s) return
      const source = engine.ctx.createBufferSource()
      source.buffer = s.audio
      source.connect(engine.master)
      s.resume = engine.playing
      if (s.resume) { engine.pause(); syncPlayer() }
      s.source = source
      source.onended = () => { if (session===s && s.source===source) stopPreview() }
      const start = engine.ctx.currentTime
      source.start(start)
      el('preview').textContent = 'Stop preview'
      message('15 seconds · Stereo')
      function paint() {
        const frame = Math.floor((engine.ctx.currentTime-start)*fps)
        draw(s, Math.min(frame,seconds*fps-1))
        s.animation = requestAnimationFrame(paint)
      }
      paint()
    } catch {
      if (session===s) message('Could not preview the audio. Try again.',true)
    } finally {
      if (session===s) busy(false)
    }
  }
  el('create').onclick = async () => {
    stopPreview()
    const s = session
    const progress = el('progress')
    busy(true)
    try {
      await prepare(s)
      if (s!==session) return
      message('Loading video encoder…')
      const {encodeStory} = await import('./encoders/movie.js')
      if (s!==session) return
      progress.value = 0
      progress.hidden = false
      const blob = await encodeStory(canvas,s.audio,i=>draw(s,i),s.controller.signal,fraction=>{
        if (s!==session) return
        progress.value = fraction
        message('Creating video… '+Math.round(100*fraction)+'%')
      })
      if (session===s) ready(blob)
    } catch (error) {
      if (session===s) message(error.message?.startsWith('Video encoding') ? error.message :
        'Could not create this video. Retry in a recent version of Chrome or Safari.',true)
    } finally {
      if (session===s) {
        progress.hidden = true
        draw(s)
        busy(false)
      }
    }
  }
  document.getElementById('share').onclick = async () => {
    if (!engine.buffer || !currentTrack()) return
    const settings = {...engine.settings,eq:[...engine.settings.eq]}
    const rate = speed(settings)
    const position = engine.position/rate
    const {total,last,start} = clipWindow(engine.buffer.duration,rate,position)
    const s = session = {
      buffer:engine.buffer, track:{...currentTrack()}, controller:new AbortController(),
      position,settings,total,start,video:false
    }
    range.max = Math.floor(last*10)/10
    range.value = start
    el('copy').textContent = 'Copy link'
    el('url').hidden = el('progress').hidden = el('cut').hidden = true
    el('photo').setAttribute('aria-pressed','true')
    el('video').setAttribute('aria-pressed','false')
    busy(true)
    message('Preparing your story…')
    dialog.showModal()
    try {
      const {storyArt} = await import('./story-art.js')
      if (s!==session) return
      s.draw = await storyArt(canvas,s.track,total)
      if (session===s) await selectMode(false)
    } catch {
      if (session===s) message('Could not load the artwork. Reopen Stories to retry.',true)
    }
  }
  dialog.addEventListener('close',()=>{
    session.controller.abort()
    stopPreview()
    releaseFile()
    session = null
    canvas.width = 1080
  })
}
