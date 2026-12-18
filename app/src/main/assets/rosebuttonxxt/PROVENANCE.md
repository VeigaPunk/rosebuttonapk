# rosebuttonxxt asset provenance

This directory is a synced snapshot of the `rosebuttonxxt` package plus the Android WebView page; do not hand-edit.

- Source commit: `9b7af430d2d95b9d067286dcbb93a9ded4e2919e` (9b7af43)
- Source commit date: 2026-12-17T22:38:39-03:00
- Source snapshot whitelist: `icons/icon32.png`, `src/color/` (type-only JSDoc `schema.js` excluded), `src/font/`, `src/ui/render.js`, `src/ui/dom.js`, `src/assets/`, `src/panel.css` (extension-only files, tests and tools excluded).
- Shared fonts (not duplicated here): Regular -> `rosebutton/assets/JetBrainsMonoNLNerdFontMono-Regular-B6RqgJTv.woff2`, SemiBold -> `rosebutton/assets/JetBrainsMonoNLNerdFontMono-SemiBold-f3EQs-kV.woff2`, Bold -> `rosebutton/assets/JetBrainsMonoNLNerdFontMono-Bold-DpxJsZPq.woff2`; `OFL.txt` -> `rosebutton/licenses/JetBrainsMono-OFL.txt`. Each was sha256-verified identical to its rosebuttonxxt source at sync time, deterministically subset once (hashes in `rosebutton/PROVENANCE.md`), and `src/panel.css` URLs were rewritten to those hashed paths.
- Android page: `web/xxt-android.html` -> `index.html`, `web/xxt-android.js` -> `xxt-android.js`, `web/xxt-png.mjs` -> `xxt-png.mjs` (repository-owned; uses the real ES modules under `./src/` with no `chrome.*` APIs).
- Sample image: `tools/e2e/fixtures/quad.png` -> `sample.png` (892 bytes, sha256 `e0fc267db5f0d14660ebf99e2d0c9fb8d16456ce6834c6066da1010b8016ee1e`).
