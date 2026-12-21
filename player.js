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
const params = ['speed','reverb','echo','warmth']
let settings = {...presets[0],on:true}
let lastPreset = presets[0]
const engine = new Player(settings, ended)
const queue = [
  {title:'Weightless',artist:'Drift',art:'./media/weightless.webp',url:'./media/weightless.mp3'},
  {title:'Midnight',artist:'Drift',art:'./media/dusk.webp',url:'./media/midnight.mp3'}
