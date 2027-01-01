import {setupStories} from './stories.js'
import {setupTouchRanges} from './touch.js'
import {bands, curves} from './effects.js'
import {spinDisc, enableUpdates} from './app.js'
import {openPane, setupDesktop} from './desktop.js'
import {setupPlaylists} from './playlists.js'
import {copyMix} from './playlist-store.js'
import {setupLibrary} from './library.js'
import {songFile} from './library-api.js'
import {decode, speed, Player, exportLength, renderSong} from './audio.js'
import {readTags} from './tags.js'
import {waveform} from './wave.js'

const $ = selector => document.querySelector(selector)
const id = name => document.getElementById(name)
const svg = name => '<svg aria-hidden="true"><use href="#i-' + name + '"/></svg>'
const icon = (button, name) => button.querySelector('use').setAttribute('href','#i-'+name)
const label = (button, title) => {
  button.title = title
  button.setAttribute('aria-label',title)
}
function time(seconds) {
  const s = Math.max(0,Math.floor(seconds))
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2,'0')
}
let toastTimer
function notify(message) {
  clearTimeout(toastTimer)
  const toast = id('toast')
  toast.textContent = message
  toast.hidden = false
  toastTimer = setTimeout(() => toast.hidden = true, 3600)
}

const presets = [
  {name:'Daydream',icon:'cloud',speed:88,reverb:45,echo:20,warmth:35},
  {name:'Moonlight',icon:'moon',speed:79,reverb:60,echo:32,warmth:57},
  {name:'Sunlit',icon:'warmth',speed:96,reverb:28,echo:12,warmth:46},
  {name:'Deep space',icon:'echo',speed:72,reverb:80,echo:52,warmth:24}
]
for (const preset of presets) Object.assign(preset,{vinyl:0,boost:0})
const params = ['speed','reverb','echo','warmth','vinyl','boost']
const settings = {...presets[0],on:true,eqOn:true,eq:[...curves.Flat]}
let lastPreset = presets[0]
const engine = new Player(settings, ended, setPlaybackUI)
const queue = []
let playlists, regularMix
function playingTracks(track=active) {
  return playlists?.find(track?.listId)?.tracks || queue
}
function visibleTracks() {
  return playlists?.selectedList()?.tracks || queue
}
function showQueue() {
  if (playlists.selectedList()) playlists.view(null)
}
function restoreMix(mix) {
  Object.assign(settings,copyMix(mix))
  lastPreset=presets.find(p=>p.name===mix.name) || presets[0]
  updateSettings(false)
}
let active = null, pending = null, requestID = 0, intent = false
let repeat = false, seeking = false, frame, lastVolume = 85
const wave = waveform(id('wave'))
const seek = id('seek')
const play = id('play')
const compact = matchMedia('(max-width: 980px)')
const exportDialog = id('export-dialog')

function updateTime(hover = -1) {
  if (!engine.buffer) return
  const pos = seeking ? Number(seek.value)/1000 : engine.position / engine.buffer.duration
  const duration = engine.buffer.duration / speed(settings)
  if (!seeking) seek.value = pos * 1000
  wave.paint(pos,hover)
  const elapsed = time(pos * duration).padStart(5,'0'), total = time(duration).padStart(5,'0')
  if (id('elapsed').textContent !== elapsed || id('duration').textContent !== total) {
    id('elapsed').textContent = elapsed
    id('duration').textContent = total
    seek.setAttribute('aria-valuetext', elapsed+' of '+total)
  }
}
function tick() {
  updateTime()
  if (engine.playing) frame = requestAnimationFrame(tick)
}
function syncPosition() {
  const session = navigator.mediaSession
  if (!session?.setPositionState) return
  try {
    if (!engine.buffer) {
      session.metadata = null
      session.setPositionState()
    } else session.setPositionState({duration:engine.buffer.duration,position:engine.position,playbackRate:engine.rate})
  } catch { /* Some browsers only support metadata. */ }
}
function setPlaybackUI() {
  cancelAnimationFrame(frame)
  const playing = engine.playing
  document.body.classList.toggle('playing', playing)
  document.body.classList.toggle('has-track', !!engine.buffer)
  spinDisc(playing)
  icon(play, playing && compact.matches ? 'pause':'play')
  id('play-state').textContent = pending ? 'Loading…' : !engine.buffer && !visibleTracks().length ? 'Add a song to start' : playing ? 'Playing' :
    engine.position && engine.position < engine.buffer.duration ? 'Paused' : 'Ready'
  label(play, playing ? 'Pause':'Play')
  id('export').disabled = !engine.buffer || !!pending
  id('share').disabled = id('export').disabled
  seek.disabled = !engine.buffer
  if ('mediaSession' in navigator) {
    navigator.mediaSession.playbackState = !engine.buffer ? 'none' : playing ? 'playing':'paused'
    syncPosition()
  }
  showTracks()
  tick()
}
function togglePlay() {
  return requestPlayback(!(pending ? intent : engine.playing))
}
async function requestPlayback(shouldPlay) {
  if (shouldPlay && !engine.buffer && !pending && !visibleTracks().length) return
  // A lock-screen pause may arrive while decode or context unlock is pending.
  // Record it even when there is no running source to pause yet.
  intent = shouldPlay
  if (!intent && engine.playing) {
    engine.pause()
    setPlaybackUI()
  }
  if (pending) {
    if (intent) unlock()
    notify(intent ? 'Playing as soon as the song is ready…':'Playback paused')
    return
  }
  if (!intent || engine.playing) return
  if (!engine.buffer) return loadTrack(visibleTracks()[0],true)
  await startRequestedTrack(requestID)
  setPlaybackUI()
}
async function startRequestedTrack(request) {
  if (!intent) return
  if (!(engine.hybrid?.android && engine.hybrid.ready) && !await unlock()) return
  if (intent && request === requestID) engine.play()
}
async function unlock() {
  try {
    await engine.unlock()
    return true
  } catch {
    notify('Playback is unavailable. Try opening Drift in a newer browser.')
    return false
  }
}
function ended() {
  if (pending) {
    setPlaybackUI()
    return
  }
  const tracks=playingTracks()
  const next = tracks.indexOf(active) + 1
  if (repeat) {
    engine.pause()
    engine.play()
    setPlaybackUI()
  } else if (next < tracks.length) loadTrack(tracks[next],true)
  else setPlaybackUI()
}
function skip(change) {
  const tracks=active || pending ? playingTracks(pending || active) : visibleTracks()
  if (!tracks.length) return
  if (change < 0 && engine.position / engine.rate > 3 && !pending) {
    engine.seek(0)
    if (!engine.playing) togglePlay()
    else setPlaybackUI()
    return
  }
  const index = (Math.max(0,tracks.indexOf(pending || active)) + change + tracks.length) % tracks.length
  loadTrack(tracks[index],true)
}
async function loadTrack(track, autoplay, attempts = 0, restoredFile) {
  const request = ++requestID
  intent = autoplay
  if (autoplay) unlock()
  pending = track
  setPlaybackUI()
  const loadingTimer = setTimeout(() => {
    if (request === requestID) notify('Loading '+track.title+'…')
  },400)
  try {
    let audio, source = restoredFile || track.file
    if (active === track) audio = engine.buffer
    else {
      if (track.cloud || track.entryId) {
        source ??= await (track.entryId && track.fileKey ? playlists.file(track) : songFile(track.cloud))
        if (request !== requestID) return
        const tags = await readTags(source)
        if (request !== requestID) return
        if (tags.cover && !track.art.startsWith('blob:')) track.art=URL.createObjectURL(tags.cover)
      }
      const bytes = await source.arrayBuffer()
      if (request !== requestID) return
      audio = await decode(bytes)
    }
    if (request !== requestID) return
    clearTimeout(loadingTimer)
    if (id('toast').textContent.startsWith('Loading ')) id('toast').hidden = true
    track.duration = audio.duration
    engine.load(audio, source)
    playlists.flush()
    if (track.listId && !active?.listId) regularMix=copyMix(settings)
    active = track
    pending = null
    if (track.listId) restoreMix(track.mix)
    else if (regularMix) {
      restoreMix(regularMix)
      regularMix=null
    }
    seeking = false
    wave.analyse(audio)
    updateInfo()
    await startRequestedTrack(request)
  } catch (error) {
    if (request !== requestID) return
    pending = null
    if (track.cloud && error.status) {
      if (error.status===401) clearLibraryQueue()
      else if (error.status===404) clearLibraryQueue(track.cloud.id)
      notify(error.message)
      return
    }
    if (track.entryId) {
      notify(track.cloud ? error.message : 'Could not open this song. Remove it from the playlist and add it again.')
      return
    }
    const previousIndex = queue.indexOf(track)
    if (track.file && track !== active && previousIndex >= 0) {
      removeTrack(track)
      if (attempts < 15 && queue[previousIndex]?.file && queue[previousIndex] !== active) {
        notify('Skipped an unreadable file.')
        return loadTrack(queue[previousIndex],intent,attempts+1)
      }
    }
    notify('Couldn’t play this file. Try an MP3, WAV, FLAC or another browser-supported song.')
    if (!active && queue.length && queue[0] !== track) return loadTrack(queue[0],false)
  } finally {
    clearTimeout(loadingTimer)
    if (request === requestID) setPlaybackUI()
  }
}
function updateInfo() {
  if (!active) return
  id('title').textContent = active.title
  id('title').title = active.title
  id('title').classList.toggle('long',active.title.length > 13)
  id('artist').textContent = active.artist
  id('cover').src = active.art
  if ('mediaSession' in navigator && window.MediaMetadata) {
    navigator.mediaSession.metadata = new MediaMetadata({title:active.title,artist:active.artist,artwork:[{src:active.art}]})
  }
}
id('cover').onerror = () => {
  if ((active?.file || active?.cloud) && active.art !== './media/dusk.webp') {
    URL.revokeObjectURL(active.art)
    active.art = './media/dusk.webp'
    updateInfo()
  }
}
function removeTrack(track) {
  if (track === active || pending === track) return
  const index = queue.indexOf(track)
  if (index !== -1) queue.splice(index,1)
  if (track.art.startsWith('blob:')) URL.revokeObjectURL(track.art)
  setPlaybackUI()
}
function showDurations() {
  const visible=visibleTracks()
  id('tracks').querySelectorAll('time').forEach((el,i)=>{
    const track=visible[i]
    if (!track) return // The previous list may still be painted during account changes.
    const rate=speed(track.listId ? track.mix : settings)
    el.textContent=track===pending ? '…' : track.duration ? time(track.duration/rate) : ''
  })
}
function showTracks() {
  const visible=visibleTracks()
  const tracks = id('tracks')
  const scroll=tracks.scrollTop
  tracks.replaceChildren()
  for (const button of document.querySelectorAll('.transport button, .info .combo, #repeat')) {
    button.disabled = !active && !pending && !visible.length
  }
  id('track-count').textContent=visible.length+(visible.length===1?' track':' tracks')
  if (!visible.length && playlists?.selectedList()) {
    const empty=document.createElement('div')
    empty.className='list-empty'
    empty.innerHTML='No songs yet<button>Add Songs</button>'
    empty.querySelector('button').onclick=()=>id('queue-add').click()
    tracks.append(empty)
  }
  for (const track of visible) {
    const row = document.createElement('div')
    const current = track === active
    row.className = 'track' + (current?' current':'')
    const btn = document.createElement('button')
    const name=document.createElement('span')
    name.className='track-name'
    name.textContent=track.title
    btn.append(name,document.createElement('time'))
    btn.title=track.title+' — '+track.artist+(track.cloud ? ' · Library' : '')
    btn.onclick = () => {
      openPane('player')
      if (current && !pending) togglePlay()
      else loadTrack(track,true)
    }
    row.append(btn)
    if (track.listId || (!current && pending !== track)) {
      const remove = document.createElement('button')
      remove.innerHTML = svg('x')
      label(remove,'Remove '+track.title)
      remove.onclick = () => {
        if (!track.listId) return removeTrack(track)
        if (confirm('Remove “'+track.title+'” and its mix from this playlist?')) playlists.remove(track)
      }
      row.append(remove)
    }
    tracks.append(row)
  }
  showDurations()
  tracks.scrollTop=scroll
}
function audioFile(file) {
  return /^audio\//.test(file.type) || /\.(mp3|m4a|mp4|wav|flac|ogg|weba|webm|oga|opus|aac|aiff?|caf|alac)$/i.test(file.name)
}
function makeTrack(file) {
  const name = file.name.replace(/\.[^.]+$/,'').replace(/_/g,' ')
  const [first,...rest] = name.split(/\s[-–—]\s/)
  const title = rest.join(' – ') || first || file.name
  const artist = rest.length ? first : 'Local audio'
  return {file,title,artist,art:'./media/dusk.webp'}
}
function addFiles(files) {
  const songs = [...files].filter(audioFile)
  if (!songs.length) {
    notify('Choose an audio file, such as MP3, WAV, M4A or FLAC.')
    return
  }
  openPane('player')
  showQueue()
  const additions = songs.map(makeTrack)
  queue.push(...additions)
  loadTrack(additions[0],true)
  // Only keep file references in the queue. Decode one song at a time.
  ;(async () => {
    for (const track of additions) {
      const tags = await readTags(track.file)
      if (!queue.includes(track)) continue
      if (tags.artist) track.artist = tags.artist
      if (tags.title) track.title = tags.title
      if (tags.cover) track.art = URL.createObjectURL(tags.cover)
      if (active === track) updateInfo()
      showTracks()
    }
  })()
  if (songs.length > 1) notify(songs.length+' songs added to your queue')
}

document.querySelectorAll('.add-song').forEach(button => button.onclick = () => {
  if (!(engine.hybrid?.android && engine.hybrid.active)) unlock()
  id('files').click()
})
id('files').onchange = event => {
  if (event.target.files.length) addFiles(event.target.files)
  event.target.value = ''
}
let dragging = 0
document.addEventListener('dragenter', event => {
  if (event.dataTransfer.types.includes('Files') && !document.querySelector('dialog[open]')) {
    event.preventDefault()
    dragging++
    $('.drop').hidden = false
  }
})
document.addEventListener('dragleave', () => {
  dragging = Math.max(0,dragging-1)
  if (!dragging) $('.drop').hidden = true
})
document.addEventListener('dragover',event => event.preventDefault())
document.addEventListener('drop',event => {
  event.preventDefault()
  dragging = 0
  $('.drop').hidden = true
  if (event.dataTransfer.files.length && !document.querySelector('dialog[open]')) addFiles(event.dataTransfer.files)
})
setupDesktop(kind=>(active ? playingTracks() : visibleTracks()).map(track=>[
  kind==='artists' ? track.artist+' — '+track.title : track.title,
  ()=>{if (track!==active || pending) loadTrack(track,true)}
]))
compact.addEventListener('change',()=>icon(play, engine.playing && compact.matches ? 'pause':'play'))
id('pause').onclick=()=>requestPlayback(false)
id('stop').onclick=()=>{
  requestPlayback(false)
  if (engine.buffer) {
    engine.seek(0)
    setPlaybackUI()
  }
}
function nudge(seconds) {
  if (!engine.buffer) return
  engine.seek(engine.position + seconds * engine.rate)
  setPlaybackUI()
}
id('rewind').onclick=()=>nudge(-5)
id('forward').onclick=()=>nudge(5)
play.onclick = togglePlay
id('previous').onclick = () => skip(-1)
id('next').onclick = () => skip(1)
id('repeat').onclick = () => {
  repeat = !repeat
  id('repeat').setAttribute('aria-pressed',String(repeat))
  notify(repeat?'Repeating this song':'Repeat off')
}
seek.oninput = () => {
  seeking = true
  updateTime()
}
function finishSeek() {
  if (!seeking || !engine.buffer) return
  engine.seek(Number(seek.value)/1000 * engine.buffer.duration)
  seeking = false
  setPlaybackUI()
}
seek.onchange = finishSeek
seek.onpointercancel = finishSeek
seek.onpointermove = event => {
  if (event.pointerType === 'mouse' && !seeking) updateTime(event.offsetX/seek.clientWidth)
}
seek.onpointerleave = () => updateTime()

function fill(range) {
  const ratio = (Number(range.value)-Number(range.min))/(Number(range.max)-Number(range.min))
  range.style.setProperty('--fill',ratio*100+'%')
}
const volume = id('volume')
function updateVolume() {
  const value = Number(volume.value)
  if (value) lastVolume = value
  engine.setVolume(value/100)
  fill(volume)
  document.body.classList.toggle('muted',!value)
  icon(id('mute'),value ? 'volume':'muted')
  label(id('mute'),value ? 'Mute':'Unmute')
}
volume.oninput = updateVolume
id('mute').onclick = () => {
  volume.value = Number(volume.value) ? 0 : lastVolume
  updateVolume()
}
updateVolume()

const tabs = [...document.querySelectorAll('.tabs button')]
for (const tab of tabs) {
  tab.onclick = () => {
    for (const item of tabs) {
      const selected = item === tab
      item.setAttribute('aria-selected',String(selected))
      item.tabIndex = selected ? 0 : -1
      id(item.getAttribute('aria-controls')).hidden = !selected
    }
  }
  tab.onkeydown = event => {
    if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    const next = event.key==='Home' ? tabs[0] : event.key==='End' ? tabs[1] : tabs.find(item=>item!==tab)
    next.focus()
    next.click()
  }
}

const eqControls = bands.map((frequency,index) => {
  const label = document.createElement('label')
  const hz = frequency < 1000 ? frequency+' Hz' : frequency/1000+' kHz'
  label.innerHTML = '<output></output><input type="range" min="-12" max="12" step="1" value="0" aria-orientation="vertical"><span>'+hz+'</span>'
  const control = label.querySelector('input')
  control.id = 'band-'+frequency
  control.setAttribute('aria-label',hz)
  label.firstElementChild.setAttribute('for',control.id)
  control.oninput = () => {
    settings.eq[index] = Number(control.value)
    settings.eqOn = true
    updateSettings()
  }
  $('.equalizer').append(label)
  return control
})
function updateEqualizer() {
  id('eq-enable').setAttribute('aria-checked',String(settings.eqOn))
  const name = Object.keys(curves).find(key => curves[key].every((v,i)=>settings.eq[i]===v)) || 'Custom'
  id('eq-name').textContent = name
  for (const item of id('eq-list').children) {
    const selected = item.textContent === name
    item.setAttribute('aria-pressed',String(selected))
    item.lastElementChild.style.visibility = selected ? 'visible' : 'hidden'
  }
  eqControls.forEach((control,i) => {
    const value = settings.eq[i]
    const text = (value > 0 ? '+' : '') + value + ' dB'
    control.value = value
    control.setAttribute('aria-valuetext',text)
    control.previousElementSibling.textContent = text
  })
}
function applyCurve(name) {
  settings.eq = [...curves[name]]
  settings.eqOn = true
  updateSettings()
}
for (const name of Object.keys(curves)) {
  const option = document.createElement('button')
  option.innerHTML = name + svg('check')
  option.onclick = () => applyCurve(name)
  id('eq-list').append(option)
}
id('eq-reset').onclick = () => applyCurve('Flat')
id('eq-enable').onclick = () => {
  settings.eqOn = !settings.eqOn
  updateSettings()
}

function updateSettings(remember=true) {
  if (remember && active) playlists.remember(active)
  updateEqualizer()
  document.body.classList.toggle('bypass',!settings.on)
  id('dream').setAttribute('aria-checked',String(settings.on))
  for (const key of params) {
    const control = id(key)
    control.value = settings[key]
    const value = settings[key]+'%'
    control.parentElement.querySelector('output').textContent = value
    control.setAttribute('aria-valuetext',value)
    fill(control)
  }
  const match = presets.find(preset => params.every(key => preset[key] === settings[key]))
  id('preset-name').textContent = match?.name || 'Custom'
  icon(id('preset-button'), match?.icon || 'sliders')
  Array.from(id('preset-list').children).forEach((el,i) => {
    const current = presets[i] === match
    el.setAttribute('aria-pressed',String(current))
    el.lastElementChild.style.visibility = current ? 'visible':'hidden'
  })
  showDurations()
  engine.update(settings)
  syncPosition()
  updateTime()
}
for (const preset of presets) {
  const button = document.createElement('button')
  button.innerHTML = svg(preset.icon) + preset.name + svg('check')
  button.onclick = () => {
    lastPreset = preset
    Object.assign(settings,preset,{on:true})
    updateSettings()
  }
  id('preset-list').append(button)
}
for (const key of params) {
  id(key).oninput = () => {
    settings[key] = Number(id(key).value)
    settings.on = true
    updateSettings()
  }
}
id('dream').onclick = () => {
  settings.on = !settings.on
  updateSettings()
  notify(settings.on?'Effects on':'Effects off · Original speed')
}
id('reset').onclick = () => {
  Object.assign(settings,lastPreset,{on:true})
  updateSettings()
  notify('Restored '+lastPreset.name+' settings')
}
updateSettings()
setupTouchRanges()
setupStories(engine, () => active, setPlaybackUI)

let job, downloadURL, snapshot
const progress = id('export-progress')
const render = id('render')
const save = id('save')
const exportInfo = id('export-info')
const formats = id('formats')
const selectedFormat = () => formats.querySelector('input:checked').value
function exportSize(bytes) {
  return bytes < 100000 ? Math.ceil(bytes/1000)+' KB' : (bytes/1e6).toFixed(1)+' MB'
}
function releaseDownload() {
  if (downloadURL) {
    const old = downloadURL
    setTimeout(() => URL.revokeObjectURL(old),30000)
    downloadURL = null
  }
  save.removeAttribute('href')
}
function presentFormat() {
  const format = selectedFormat()
  render.hidden=false
  save.hidden=progress.hidden=true
  releaseDownload()
  if (snapshot.batch) {
    const count=snapshot.tracks.length
    $('#export-summary p').textContent=count+(count===1?' song':' songs')+' · ZIP archive'
    exportInfo.textContent='Each song uses its own saved effects and EQ. Keep Drift open until the ZIP is ready.'
    render.querySelector('span').textContent='Download ZIP · '+format.toUpperCase()
    return
  }
  const {length,mode,settings} = snapshot
  const seconds = length/44100
  const bytes = {mp3:seconds*40000, m4a:seconds*32000, wav:length*4+44}[format]
  const size = bytes ? ' · ≈ '+exportSize(bytes) : ''
  $('#export-summary p').textContent = mode+' · '+time(seconds)+size
  const applied = [settings.on && 'effects', settings.eqOn && 'equalizer'].filter(Boolean)
  exportInfo.textContent = (applied.length ? 'Includes your '+applied.join(' and ')+'.' : 'Original speed with both panels off.')+' Audio stays on this device.'
  render.querySelector('span').textContent = 'Download '+format.toUpperCase()
}
formats.onchange = presentFormat
const scopeDialog=id('scope-dialog')
function openExport(batch) {
  snapshot.batch=batch
  id('export-title').textContent=batch?'Export playlist':'Export song'
  $('#export-summary img').src=snapshot.track.art
  $('#export-summary strong').textContent=batch?snapshot.listName:snapshot.track.title
  presentFormat()
  exportDialog.showModal()
}
id('export').onclick = () => {
  if (!active || !engine.buffer || pending) return
  const list=playlists.find(active.listId)
  // Freeze the choice at click time, even if playback advances during export.
  snapshot = {
    track:active, buffer:engine.buffer, settings:copyMix(settings),
    length:exportLength(engine.buffer,settings),
    mode:settings.on ? id('preset-name').textContent : 'Original speed',
    listName:list?.name,
    tracks:list?.tracks.map(t=>({...t,mix:copyMix(t===active?settings:t.mix)}))
  }
  if (!list) return openExport(false)
  const count=list.tracks.length
  id('entire-label').textContent='Entire Playlist ('+count+(count===1?' song)':' songs)')
  scopeDialog.querySelector('[value=single]').checked=true
  scopeDialog.showModal()
}
scopeDialog.onclose=()=>{if (!exportDialog.open) snapshot=null}
id('scope-next').onclick=()=>{
  const batch=scopeDialog.querySelector('[value=all]').checked
  scopeDialog.close()
  openExport(batch)
}
async function exportPlaylist(data,format,signal) {
  const {tracks}=data
  let number=1
  try {
    const {playlistZip}=await import('./encoders/playlist-export.js')
    return await playlistZip(tracks,format,signal,async (track,onProgress)=>{
      let buffer=data.buffer
      if (track.entryId!==data.track.entryId) {
        const file=await (track.fileKey?playlists.file(track):songFile(track.cloud,signal))
        if (signal.aborted) return
        buffer=await decode(await file.arrayBuffer())
      }
      if (!signal.aborted) return renderSong(buffer,track.mix,signal,onProgress,format)
    },(i,percent)=>{
      if (signal.aborted) return
      number=i+1
      progress.value=Math.floor((i*100+percent)/tracks.length)
      exportInfo.textContent='Song '+number+' of '+tracks.length+' · '+tracks[i].title+' · '+progress.value+'%'
    })
  } catch (error) {
    if (signal.aborted) return
    throw new Error('ZIP stopped at song '+number+'. '+(error.status || /^(For longer|Couldn’t load)/.test(error.message) ? error.message : 'Check the file, connection and available storage.'))
  }
}
render.onclick = async () => {
  if (job || !snapshot) return
  const {buffer, settings, track, batch, listName} = snapshot
  const format = selectedFormat()
  const name = batch?'ZIP':format.toUpperCase()
  job = new AbortController()
  const {signal} = job
  formats.disabled = true
  render.hidden = true
  progress.hidden = false
  progress.value = 0
  exportInfo.textContent = 'Preparing '+name+'…'
  try {
    const blob = batch ? await exportPlaylist(snapshot,format,signal) : await renderSong(buffer,settings,signal,percent => {
      if (signal.aborted) return
      const value = Math.floor(percent)
      if (value <= progress.value) return
      progress.value = value
      exportInfo.textContent = 'Creating '+name+'… '+value+'%'
    },format)
    if (signal.aborted) return
    downloadURL = URL.createObjectURL(blob)
    save.href = downloadURL
    const base = (batch?listName:track.title).replace(/[^\p{L}\p{N} ()_-]/gu,'').trim().slice(0,95) || 'Song'
    save.download = base+' - Drift.'+(batch?'zip':format)
    save.textContent = 'Save '+name
    progress.hidden = true
    save.hidden = false
    exportInfo.textContent = name+' ready · '+exportSize(blob.size)+'. If the download didn’t start, use the button below.'
    save.click()
  } catch (error) {
    if (signal.aborted) return
    progress.hidden = true
    render.hidden = false
    exportInfo.textContent = /^(ZIP stopped|For longer|Couldn’t load)/.test(error.message) ? error.message :
      'Couldn’t create '+name+'. Try a shorter song or another format.'
  } finally {
    if (!signal.aborted) {
      formats.disabled = false
      job = null
    }
  }
}
exportDialog.addEventListener('close',() => {
  job?.abort()
  job = snapshot = null
  formats.disabled = false
  releaseDownload()
})
document.querySelectorAll('dialog').forEach(dialog => {
  dialog.querySelector('[data-close]').onclick = () => dialog.close()
  dialog.addEventListener('click',event => {
    if (event.target !== dialog) return
    const rect = dialog.getBoundingClientRect()
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close()
  })
})
document.addEventListener('keydown',event => {
  if (event.altKey || event.metaKey || event.ctrlKey || $('dialog[open]')) return
  if (event.code === 'Space' && !event.target.closest('button,a')) {
    event.preventDefault()
    if (!event.repeat) togglePlay()
  }
  if (event.target.matches('input') || !engine.buffer) return
  if (['ArrowRight','ArrowLeft'].includes(event.key)) {
    event.preventDefault()
    nudge(event.key==='ArrowRight'?5:-5)
  }
})
if ('mediaSession' in navigator) {
  const actions = {play:() => requestPlayback(true),pause:() => requestPlayback(false),nexttrack:()=>skip(1),previoustrack:()=>skip(-1),
    seekto:({seekTime})=>{if (engine.buffer) {engine.seek(seekTime);setPlaybackUI()}},
    seekbackward:({seekOffset})=>nudge(-(seekOffset || 5)),seekforward:({seekOffset})=>nudge(seekOffset || 5),
    stop:()=>id('stop').click()}
  for (const [name,action] of Object.entries(actions)) {
    try { navigator.mediaSession.setActionHandler(name,action) } catch { /* optional media key */ }
  }
}
setPlaybackUI()

function clearLibraryQueue(songId) {
  discardTracks(track=>track?.cloud && (!songId || track.cloud.id===songId))
}
function discardTracks(matches) {
  const reset=matches(active) || matches(pending)
  if (reset) {
    ++requestID
    pending=null
    engine.pause()
    if (matches(active)) {
      engine.load(null)
      active=null
      if (regularMix) {
        restoreMix(regularMix)
        regularMix=null
      }
      id('cover').removeAttribute('src')
      id('title').textContent=id('title').title=id('artist').textContent=''
      id('title').classList.remove('long')
      id('elapsed').textContent=id('duration').textContent='00:00'
      seek.value=0
      seek.removeAttribute('aria-valuetext')
      wave.analyse(null)
      if ('mediaSession' in navigator) navigator.mediaSession.metadata=null
      seeking=false
    }
  }
  for (const track of [...queue]) if (matches(track)) removeTrack(track)
  if (reset && queue.length && !active) loadTrack(queue[0],false)
  else if (reset) setPlaybackUI()
}
function enqueue(song) {
  let track=queue.find(t=>t.cloud?.id===song.id)
  if (!track) {
    track={cloud:song,title:song.title,artist:song.artist || 'Library',art:'./media/dusk.webp'}
    queue.push(track)
    setPlaybackUI()
  }
  return track
}
playlists=setupPlaylists({
  queue,settings,makeTrack,audioFile,nowPlaying:()=>active,notify,refresh:showTracks,discard:discardTracks
})
const sessionReady=setupLibrary({
  beforeLogout:playlists.settle,
  onAccount:name=>{
    if (playlists.setUser(name) && snapshot?.tracks) {
      job?.abort()
      scopeDialog.close()
      exportDialog.close()
    }
  },
  play:song=>{showQueue();openPane('player');loadTrack(enqueue(song),true)},
  enqueue,notify,
  remove:songId=>{
    if (songId) playlists.removeCloud(songId)
    clearLibraryQueue(songId)
  },
  queued:id=>queue.some(t=>t.cloud?.id===id)
})

enableUpdates({
  busy:()=>engine.playing || pending || seeking || job || playlists.busy() || id('library-dialog').hasAttribute('aria-busy'),
  snapshot:()=>({
    queue:queue.map(({title,artist,file,cloud,duration,mix,fileKey})=>({title,artist,file,cloud,duration,mix,fileKey})),
    listId:active?.listId, entryId:active?.entryId, regularMix,
    current:queue.indexOf(active), cloudFile:active?.cloud ? engine.file : null,
    position:engine.position, settings, preset:lastPreset.name, repeat,
    volume:volume.value, lastVolume, equalizer:id('eq-tab').getAttribute('aria-selected')==='true'
  }),
  async restore(state) {
    Object.assign(settings,state.settings)
    lastPreset = presets.find(p=>p.name===state.preset) || presets[0]
    repeat = state.repeat
    id('repeat').setAttribute('aria-pressed',String(repeat))
    volume.value = state.volume
    lastVolume = state.lastVolume
    updateVolume()
    updateSettings()
    if (state.equalizer) id('eq-tab').click()
    for (const track of state.queue) queue.push({...track,art:'./media/dusk.webp'})
    let current = queue[state.current]
    if (state.listId) {
      await sessionReady
      await playlists.ready()
      current=playlists.find(state.listId)?.tracks.find(t=>t.entryId===state.entryId)
      if (current) playlists.view(current.listId)
    }
    if (current) {
      await loadTrack(current,false,0,state.cloudFile)
      if (current.listId) regularMix=state.regularMix
      if (active===current && !engine.playing) engine.seek(state.position)
    }
    setPlaybackUI()
    // Blob URLs belong to the previous document. Recover local cover art.
    for (const track of queue.slice()) {
      if (!track.file) continue
      const tags = await readTags(track.file)
      if (!queue.includes(track)) continue
      if (tags.cover) track.art = URL.createObjectURL(tags.cover)
      if (active===track) updateInfo()
    }
  }
})
