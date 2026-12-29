# Drift

[Open Drift](https://drift-noch.vercel.app) and choose **Add song** to open music on your device. Adjust speed, reverb, echo, warmth, vinyl noise and bass boost in **Effects**. Set the five bands in **Equalizer**, then choose **Export** and download an MP3 (320 kbps), M4A (AAC targeting 256 kbps), FLAC (lossless 16-bit) or WAV (16-bit PCM). All four use stereo audio at 44.1 kHz with the current effects. The browser loads the selected encoder on demand. The Web Audio player works without signing in. Local songs stay in the browser.

**Library** lets you register with a username and password, sign in from another device, upload songs, play them, queue them and delete them. Only songs explicitly uploaded through Library go to the server.

## Mobile playback

On Android and iPhone, changing a mix uses live processing immediately. After five seconds without edits, Drift prepares a temporary stereo WAV on the device. It switches to a separate audio element once the clocks align. The temporary file is discarded when the mix or track changes. On devices with hardware-only media volume, changing the volume also regenerates it. If playback is blocked or the temporary WAV would exceed 128 MiB, live playback remains available. The operating system still controls background activity.

## Drift Stories

Choose **Share** beside Export to save a vertical PNG. For video, choose **Video · 15s**, move the start slider on the adjusted song clock, and select **Preview with sound**. **Create video** uses those same stereo samples and the current effects. A mix must last at least 15 seconds. The disc, meters and clock animate at 24 fps. Encoding runs locally with WebCodecs and prefers MP4 (H.264/AAC), with WebM (VP9/Opus) available on compatible browsers. The native Share button appears when the browser supports sharing that file. Otherwise, use Save.

**Copy link** copies the Drift homepage. Add it as a Link sticker over the logo on Instagram. No URLs or effect settings appear on the exported media. Story files are never uploaded by Drift.

## Install Drift

Open **My Library → Install Drift** for device-specific instructions. On iPhone or iPad, use Safari → Share → Add to Home Screen. Launch the installed app online once and wait for “Ready for offline playback” before disconnecting. Reopen local files with **Add Song**. The offline cache includes the interface and all four encoders. It excludes accounts, uploads and library requests. Updates install automatically on launch, when reconnecting, and during regular checks while the app is visible. Each tab switches when playback and other work are idle. During the switch, a temporary in-memory handoff restores the paused queue, position, volume and mix. Music is never written to the offline cache.

For browsers still running a pre-update copy of Drift, [open the latest version](https://drift-noch.vercel.app/open.html) to bypass the old launch cache without clearing site data.

## Run locally

Use Node.js 24 and npm.

```sh
npm ci
npm test
npm run dev
```

Open [127.0.0.1:3000](http://127.0.0.1:3000). The development server keeps test users and audio in `.local/drift.sqlite`, which Git ignores. It binds only to loopback. Tests run against isolated SQLite and PostgreSQL (PGlite) databases without any cloud credentials.

## Deploy with Vercel

The linked GitHub project builds from `main`. Vercel serves `public/` and runs `api/drift.js` as a Node.js function. `npm run build` bundles the audio encoders and their license notices into `public/encoders/` and generates a versioned `public/sw.js` for offline use. Vercel and `npm run dev` run this step automatically.

1. In the Vercel project, open **Storage** and connect a dedicated Neon Postgres database to **Production**. Keep the default variable names. Give preview deployments a separate test database if needed.
2. Redeploy after connecting Neon. The function uses the server-only `DATABASE_URL` or `POSTGRES_URL` variable. Keep connection strings out of Git and browser code.
3. Open **Library**, create an account and upload a small audio file. Sign out and back in to verify persistence. The first database operation creates `drift_accounts` for account and library data and `drift_audio_parts` for private audio in PostgreSQL's `bytea` format.

Without storage the player still works. The library returns HTTP 503 and does not accept credentials or uploads.

### Check the production connection

In Vercel, check that **Storage** shows Neon as **Available** for **Production** and that the active deployment was built after the connection was added. Keep production credentials separate from preview deployments.

Run this check without cookies or a password.

```sh
curl -fsS -H 'X-Drift: 1' 'https://drift-noch.vercel.app/api/drift?op=session'
```

An anonymous response with `user: null` confirms the function can see the configuration. To check database reads and writes, use the sign-out and playback test above. If the function reports that storage is disconnected, check the production variable names and deploy the latest `main` revision again. Never paste a connection string into an issue or a client-side file.

## Library details

- Usernames are case-insensitive. Passwords use salted scrypt hashes. Sessions use HTTP-only cookies, expire after 14 days and are revoked on sign-out. Keep your password safe because there is no password recovery flow.
- The API checks ownership for every song operation and only serves audio to its owner. Account updates use conditional writes. Uploaded files are checked for audio structure before being added to the library.
- Each account can store up to 100 tracks or 100 MiB. Each song can be up to 24 MiB. Transfer uses 3 MiB parts. Incomplete uploads expire after an hour and their audio is reclaimed when a new upload starts.
- Uploads support MP3, AAC, WAV, M4A, FLAC and Ogg. Playback depends on the browser's audio codecs.
- The app sets aside up to 350 MiB for audio across all users. Account records, indexes and other database overhead use additional space. Monitor storage, compute and transfer quotas on Neon and Vercel. Local playback still works when uploads reach the shared limit.
