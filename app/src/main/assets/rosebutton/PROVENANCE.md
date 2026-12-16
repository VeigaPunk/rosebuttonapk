# rosebutton build provenance

This directory is a synced copy of a fresh production build of `rosebutton`; do not hand-edit.

- Source repository: `rosebutton` (sibling checkout; commit recorded below)
- Source commit: `463eb60710dd871e9eeb96934e96808934e2d61c` (463eb60 docs(architecture): reflect capture bridge, app modules and gamepad polling)
- Source commit date: 2026-12-16T18:13:01-03:00
- Source tree at sync: clean
- Build date (UTC): 2026-12-16 (derived deterministically from the source commit date; each sync builds fresh in local scratch)
- Build command: `tsc -p tsconfig.json --noEmit && vite build`
- Toolchain: Node v24.23.0, vite 8.4.2, typescript 5.9.3
- Build method: fresh copy of the source tree built in temporary scratch under `$RBAPK_TMP/web-assets` without writing to the sibling checkout; the sibling `dist/` is not used because it predates the current source.
- Excluded: `*.map` source maps (the JS keeps its sourceMappingURL comment; devtools simply misses the map).
- Served by Android WebView at `https://appassets.androidplatform.net/rosebutton/index.html` (assets mapped 1:1 to `app/src/main/assets/<path>` via `shouldInterceptRequest`/`WebViewAssetLoader`; `file://` fails module/CSS/font CORS checks).
- Bundle files: 14, 1561190 bytes (excluding this PROVENANCE.md)

## Bundle files

| file | bytes | sha256 |
| --- | ---: | --- |
| `assets/JetBrainsMonoNLNerdFontMono-Bold-DpxJsZPq.woff2` | 62332 | `ec4713c814dc3c7333dce235e2f2589d5ea82055b82db69ee428b95dedf2b6eb` |
| `assets/JetBrainsMonoNLNerdFontMono-Icons-v6Tordz0.woff2` | 934252 | `74f2e065288b0ac6cb41aa95586306e162a1b08dffe1a6418fa27fa8e144b2fc` |
| `assets/JetBrainsMonoNLNerdFontMono-Regular-B6RqgJTv.woff2` | 61224 | `89bf81ef1616c848344962ee85eb5931e41abd7b56ed0cb2d7762dade13e8aae` |
| `assets/JetBrainsMonoNLNerdFontMono-SemiBold-f3EQs-kV.woff2` | 62312 | `f151b746e691fe46f5f8e20d53831f9a2ec5a801e62f962217e51488104b3fdc` |
| `assets/index-BJPdsMax.css` | 38447 | `47c5f6e25a7a508ff5a5e2281bce4a5474c627f9773e236437b5cb81e40dc792` |
| `assets/index-BVzEkGnk.js` | 327009 | `46a0c91cae5a9531306a97d4d171711c211a99bc6024367b662beb5aebd03eae` |
| `favicon.svg` | 434 | `6b8565bf3536727957a558b943f559f68fa619d323ece65dc13fb8cc275fc6c3` |
| `icons/apple-touch-icon.png` | 6235 | `23bd6b9c40d9c7e1fa96c62c1eccb7ac0d19c647b9ecc66ccbea57aa5889a5f2` |
| `icons/icon-192.png` | 11063 | `2fb6d5c22c3bfaeda56184c9410a63ac295a913c15040253258b692911865cc0` |
| `icons/icon-512.png` | 31884 | `a441c06986af1f095a6b2a448a43a393ce86599a603122e67743d0123ba36989` |
| `icons/icon-maskable-512.png` | 19099 | `be2302bc0288ce6d1ecb55d7e9fd1617047a50d972d1c020bdbb6f8115054b2a` |
| `index.html` | 1626 | `d229141752c742d34c5d57f6922c0d7cd25db4b9e0892c051088bfa8e19b7124` |
| `licenses/JetBrainsMono-OFL.txt` | 4399 | `30f0c136e3c88e422d0791acd97238870f9054a9729bc34cf2ff0d4ed8cac4ad` |
| `manifest.webmanifest` | 874 | `759d5f1963934867938b02d0a91cc4803a3b751411c5bd66ff2d7e2223c48587` |
