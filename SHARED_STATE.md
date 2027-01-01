# Chopline shared state

Last updated: 2027-01-01 (UTC)

## Status: LIVE

- Live URL: https://chopline.smokemixlab.workers.dev
- Public picks: https://chopline.smokemixlab.workers.dev/picks
- Health: HTTP 200, `{"ok":true,"service":"chopline","db":true,"assets":4,"build":"e87f55381e6d",...}`
- Repository: https://github.com/smxkeplugg-oss/chopline (public, branch `main`)
- Last verified source commit: `dd97c55b2c352faa7f16aaf645978f9089d04947` (test: add live Playwright browser check for Chopline). Later commits after this one change docs only unless noted here.
- Live asset build id: `e87f55381e6d`

All committed source files were fetched back from GitHub and compared with the local files. All matched. Rejoining the committed JS and CSS parts with a newline produced the exact SHA-256 of the live `/app.js` (`faa52b7b4e6e940d...`) and `/styles.css` (`5a3b58d597497282...`). The live `/index.html` and `/favicon.svg` also matched local byte for byte.

## What is live

- One Cloudflare Worker named `chopline` serves the app and the API on the free tier.
- The app is a full browser loop slicer and 8-pad sampler: load by picker, drag/drop, or paste; waveform; auto slice with sensitivity; draggable cuts; Snap; add/remove cut; 8 pads on keys and touch; 16-step sequencer; per-slice reverse, gain, nudge; global pitch, speed, swing; loop length in bars or seconds with BPM; pattern WAV render; recorded pad performance WAV; slice pack ZIP with one WAV per slice; save pack; share link; public picks; counters.
- Phone-first checks pass at 390 px: no sideways scroll, controls are at least 48 px, body text is at least 17 px.
- The landing section has the exact credit line `Built by Smoke Mix Lab. smokemixlab.org` and a headphone warning line.
- D1 database `chopline-db` (id `07e6f01f-7cee-469c-8982-d2ba6c7cb711`) has `packs`, `pack_registry`, `counters`, and `site_assets`.
- `pack_registry` and the unique `packs.content_hash` constraint prevent a second pack per audio hash. Duplicate saves return the first pack with HTTP 200 and `existing: true`.
- `POST /api/packs` rejects audio keys, overly large bodies (24 KiB limit, 413), bad JSON, and invalid fields.
- Share pages read `/api/packs/:id?view=1` and increment `share_views`; picks pages read `/api/picks`; exports post to `/api/events`.
- The temporary asset-seed Worker was replaced by the final Worker. `GET /api/admin/seed-assets` now returns 404.

## Infrastructure facts

- Cloudflare account used: `0ffd02ee02c783d91df54ea6b703b74c` (the only account the connected Cloudflare integration exposes; label `Jutvvcbut@mozmail.com's Account`).
- The integration did not expose a separate `smxkeplugg-oss` Cloudflare account. The GitHub repo is under `smxkeplugg-oss`.
- Worker subdomain: `smokemixlab`; URL: `chopline.smokemixlab.workers.dev`.
- Worker name is exactly `chopline`. No Pages project was used; the Worker takes that name and is free. No second project/name had to be chosen.
- D1 binding `DB` points at database id `07e6f01f-7cee-469c-8982-d2ba6c7cb711`.
- Static assets are in D1 `site_assets`, not in the Worker bundle.

## Live counters at last check

Observed from `GET /api/stats` after verification runs on 2027-01-01:

| Counter | Value |
| --- | --- |
| packs saved | 1 |
| share views | 2 |
| picks views | 2 |
| WAV renders | 2 |
| slice pack exports | 1 |

The live picks list holds one real pack created by the browser check: `Test pack` with id `cp_ugyfe3w66x` at https://chopline.smokemixlab.workers.dev/p/cp_ugyfe3w66x. These values include the verification run and follow-up checks. They are not traffic estimates.

## Checks run

Local (Wrangler 4.177.0 local D1 + Chromium, 390 x 844 mobile context):
- `npm run build` passed.
- `CHOPLINE_URL=http://127.0.0.1:8787 npm run test:e2e`: 57/57 checks passed.

Live (https://chopline.smokemixlab.workers.dev):
- `GET /api/health` -> HTTP 200 with `db: true`, `assets: 4`, `build: "e87f55381e6d"`.
- `/`, `/picks`, `/app.js`, `/styles.css`, `/favicon.svg`, and `/p/not-a-pack` -> HTTP 200 with expected content types. `/api/packs/cp_bad` -> 404.
- Live `/app.js`, `/styles.css`, `/index.html`, `/favicon.svg` SHA-256 hashes equal local files.
- `CHOPLINE_URL=https://chopline.smokemixlab.workers.dev npm run test:e2e`: 57/57 checks passed. This covered WAV load and decode, auto slice, 8 pads enabled, pointer and keyboard pad plays tracked by real `AudioBufferSourceNode.start` calls, cut drag, 8-slice limit, remove/add cut, Snap toggle, slice and global controls, loop length, step placement, pattern playback, pattern WAV download with valid RIFF header and non-zero audio, `OfflineAudioContext` render count, playhead, slice pack ZIP with a valid WAV per slice, pad recording auto-stop and performance WAV, pack save (201), duplicate save guard (`existing: true`), counters, share page load and apply to matching audio, picks page and newest pack, phone layout on picks, pad playback with the network cut, and no page or console errors.
- Direct API checks: audio body rejected (400), 24 KiB+ body rejected (413), share view increments `share_views`, picks increments `picks_views`.
- Screenshots inspected from the live run: `test-results/phone-390-home.png`, `test-results/phone-390-share.png`, `test-results/phone-390-picks.png`, `test-results/desktop-home.png` (these are local test artifacts and are ignored by git).

Test logs: `test-results/local-e2e.log`, `test-results/live-e2e.log`, `test-results/report.json` (local artifacts, not committed).

## Open bugs

None known at this time.

## Known limits and verification gaps

- MP3, M4A, and other browser-decoded formats were not tested with fixtures. Only a WAV fixture was loaded in Chromium.
- Only Chromium was tested. Safari, Firefox, and real phones were not tested.
- The share page test loads a shared pack while audio is already loaded. The path where a visitor picks audio from an empty share page also works through the same file input, but it was not separately driven in the browser test.
- Pattern playhead highlights a step; the test only asserts the step query runs (`currentStepSeen >= 0`), not that a specific step was lit.
- The slice pack export is one ZIP file with separate WAV files inside, not separate downloads.
- Offline use means audio work after the page loads. There is no service worker, so the app shell does not start offline.
- Live static assets were loaded through a one-time seed Worker. After it was replaced, the seed endpoint returns 404. There is no repeatable asset-sync script in the repo yet; changing the UI currently needs a fresh write to D1 `site_assets` plus a Worker deploy if server code changed.
- `wrangler.toml` uses `compatibility_date = "2026-12-31"` for local Wrangler. The live Worker was deployed with `2027-01-01`.
- `package.json` still lists `esbuild` as a dev dependency; the build script does not use it.
- The test suite creates one real pack on each live run and adds counter values. The displayed live counters include that test activity.

## NEXT UP

1. Add a repeatable asset sync command (for example `npm run deploy:assets`) so changes to `public/` can update D1 `site_assets` without a temporary seed Worker. Keep Worker deploy separate.
2. Add browser fixtures for MP3 and one other format, and run the browser check in at least one non-Chromium browser.
3. Extend the browser check to drive the empty share-page path (visitor loads the matching loop after opening a share link) and assert a specific step gets the playhead highlight.
4. Decide whether slice export should trigger separate per-slice downloads where browsers allow, or keep one ZIP and state that clearly in the UI.
5. Add a service worker if offline startup of the app shell is wanted; keep audio work local.
6. When a Cloudflare account owned by `smxkeplugg-oss` is available, move the Worker and D1 database there and update `wrangler.toml`.
7. Remove the unused `esbuild` dev dependency when convenient.

## Notes for the next turn

- Never store audio in D1 or accept an audio field in `POST /api/packs`.
- Keep `pack_registry` as the one-row-per-hash guard and keep unique indexes on `packs.content_hash`.
- Keep the exact credit line and the headphone warning in `public/index.html`.
- Update this file and `README.md` with the last verified commit SHA and live URL after any change.
- Use ASD-STE100 style: short, active, plain English.
