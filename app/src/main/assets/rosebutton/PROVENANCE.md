# rosebutton build provenance

This directory is a synced copy of a fresh production build of `rosebutton`; do not hand-edit.

- Source repository: `rosebutton` (sibling checkout; commit recorded below)
- Source commit: `f1ff2641d68f5f124d8e02224e1519897fb41ff1` (f1ff264 Document ThinQ/IR recon-2 and parser modules)
- Source commit date: 2026-12-18T01:51:46-03:00
- Source tree at sync: clean
- Build date (UTC): 2026-12-18 (derived deterministically from the source commit date; each sync builds fresh in local scratch)
- Build command: `tsc -p tsconfig.json --noEmit && vite build`
- Toolchain: Node v24.23.0, vite 8.4.2, typescript 5.9.3, python3 fontTools 4.67.0
- Build method: fresh copy of the source tree built in temporary scratch under `$RBAPK_TMP/web-assets` without writing to the sibling checkout; the sibling `dist/` is not used because it predates the current source.
- Excluded: `*.map` source maps; trailing `sourceMappingURL` comments are stripped from synced JS/CSS.
- Cleanup: CSS comments (except `/*!`) are stripped outside strings and `url(...)` and trailing spaces before CSS line breaks are trimmed outside strings/`url(...)`; ordinary HTML comments are stripped (conditional comments and raw-text elements preserved).
- Pruned for the Android WebView shell: PWA shell assets (`favicon.svg`, `icons/*.png`, `manifest.webmanifest`) and their `<link>` tags in `index.html`; launcher icons are native `res/mipmap` resources and WebView does not consume PWA manifests.
- Font subsetting: the three shared text weights are deterministically subset at sync time to printable ASCII, Latin-1, General Punctuation, Arrows, Mathematical Operators, Box Drawing and Geometric Shapes plus the 227 characters used in the synced bundle (hinting and OFL name records retained; WOFF2). Per weight: Regular 61224 -> 26980 B (581 glyphs, 561 codepoints), SemiBold 62312 -> 27592 B (581 glyphs, 561 codepoints), Bold 62332 -> 27548 B (581 glyphs, 561 codepoints).
- Served by Android WebView at `https://appassets.androidplatform.net/rosebutton/index.html` (assets mapped 1:1 to `app/src/main/assets/<path>` via `shouldInterceptRequest`/`WebViewAssetLoader`; `file://` fails module/CSS/font CORS checks).
- Bundle files: 8, 533447 bytes (excluding this PROVENANCE.md)

## Bundle files

| file | bytes | sha256 |
| --- | ---: | --- |
| `assets/JetBrainsMonoNLNerdFontMono-Bold-DpxJsZPq.woff2` | 27548 | `262faed8e66897a4752690fbbfc66a41b889e4c219ae8f103930869a9b96229d` |
| `assets/JetBrainsMonoNLNerdFontMono-Icons-TUTDZpxP.woff2` | 5792 | `a00ee5a2f8d3122703e87337d67038f835f0cc583cac377fef8adaf5aba42287` |
| `assets/JetBrainsMonoNLNerdFontMono-Regular-B6RqgJTv.woff2` | 26980 | `d905dc2b560a07c52baaa9a695a44d8976a5785320cf0ce7613856b5c5a12872` |
| `assets/JetBrainsMonoNLNerdFontMono-SemiBold-f3EQs-kV.woff2` | 27592 | `32f79f4dabf35472433c33fb4272587f1f36101caa22e67ed9c996de1469442c` |
| `assets/index-D1A9ZvkA.js` | 401259 | `6050a7d4ffcc8b8c12b5ac75f4b3192f603529c881bdbca26b3b89b1edba64d7` |
| `assets/index-DmYYIqOl.css` | 38447 | `5c289bc76a02023570e8e9ca7ba9a454bafdcb9470573fa3f8029b99f91f483a` |
| `index.html` | 1430 | `8afeb2b7dfadec678bb5364246d569767a68d62cd9a45b68cc624c38b2b6a681` |
| `licenses/JetBrainsMono-OFL.txt` | 4399 | `30f0c136e3c88e422d0791acd97238870f9054a9729bc34cf2ff0d4ed8cac4ad` |
