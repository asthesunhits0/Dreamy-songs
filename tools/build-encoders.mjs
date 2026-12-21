import { build } from 'esbuild'
import { readFile, writeFile } from 'node:fs/promises'

const outdir = 'public/encoders'
await build({
  entryPoints:['src/encode.js'], outdir, bundle:true, format:'esm', splitting:true,
  target:'es2020', minify:true, legalComments:'eof', logLevel:'info'
})

// Ship the upstream licenses and source/build references beside the local WASM bundles.
const notices = ['Drift audio encoders. Source and build scripts at https://github.com/asthesunhits0/Dreamy-songs']
for (const [name,files] of Object.entries({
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
