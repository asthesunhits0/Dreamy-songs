import { build } from 'esbuild'
import { readFile, writeFile } from 'node:fs/promises'

const outdir = 'public/encoders'
const bundles = await build({
  metafile:true,
  entryPoints:['src/encode.js','src/movie.js','src/playlist-export.js'], outdir, bundle:true, format:'esm', splitting:true,
  target:'es2020', minify:true, legalComments:'eof', logLevel:'info'
})

// Ship the upstream licenses and source/build references beside the local WASM bundles.
const notices = ['Drift audio encoders. Source and build scripts at https://github.com/asthesunhits0/Dreamy-songs']
for (const [name,files] of Object.entries({
  'client-zip':['LICENSE.txt'],
  mediabunny:['LICENSE'],
  '@mediabunny/mp3-encoder':['README.md','licenses/lame/COPYING','licenses/lame/LICENSE'],
  '@mediabunny/flac-encoder':['README.md','licenses/libflac/COPYING.Xiph'],
  '@mediabunny/aac-encoder':['README.md','licenses/ffmpeg/COPYING.LGPLv2.1','licenses/ffmpeg/LICENSE.md']
})) {
  const dir='node_modules/'+name+'/'
  const {version}=JSON.parse(await readFile(dir+'package.json','utf8'))
  notices.push(name+' '+version+' — https://www.npmjs.com/package/'+name+'/v/'+version)
  for (const file of files) notices.push(await readFile(dir+file,'utf8'))
}
await writeFile(outdir+'/LICENSES.txt',notices.join('\n\n'))

// Version the entire offline shell together, including lazy export codecs.
// The worker activates only after the matching asset set downloads successfully.
import {createHash} from 'node:crypto'
import {readdir} from 'node:fs/promises'
const assets = [
  '/', '/manifest.webmanifest', '/favicon.ico', '/favicon.svg',
  ...(await readdir('public')).filter(f=>/\.(js|css)$/.test(f) && f!=='sw.js').map(f=>'/'+f),
  '/fonts/clock.woff2', '/fonts/vcr-osd-mono.woff2',
  ...(await readdir('public/icons')).map(f=>'/icons/'+f),
  ...(await readdir('public/media')).filter(f=>f.endsWith('.webp')).map(f=>'/media/'+f),
  ...Object.keys(bundles.metafile.outputs).map(f=>f.slice('public'.length))
].sort()
const worker = await readFile('src/sw.js','utf8')
const hash = createHash('sha256').update(worker)
for (const path of assets) hash.update(path).update(await readFile('public'+(path==='/'?'/index.html':path)))
const version = hash.digest('hex').slice(0,16)
await writeFile('public/sw.js', "const CACHE='drift-shell-"+version+"'\nconst ASSETS="+JSON.stringify(assets)+"\n"+worker)
