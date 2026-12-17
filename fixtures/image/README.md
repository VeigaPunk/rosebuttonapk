# Image verification fixtures

Committed, deterministic inputs for `tools/verify/verify-image.mjs` (offline default gate;
zero network, zero paid calls). Not packaged into the APK.

| File | Provenance | sha256 |
|---|---|---|
| `apple.png` | copied from read-only sibling `rosebutton-agent/eval/fixtures/apple.png` | `e8bec9da1aa7916bd43bb63a15664d93ccdb1f6ecab4f67c325c3a85b6b68db2` |
| `small-rgba.png` | copied from `rosebutton-agent/eval/fixtures/small-rgba.png` | `51b1b70a72dfe511d78fd084cba6e9ef4c416c350b9aaf4c6653e516e660d4d8` |
| `small-palette-trns.png` | copied from `rosebutton-agent/eval/fixtures/small-palette-trns.png` | `96f6ab308bd6dbbec11fb8ab006610b6e2efbb7653486a735b16b3d68d42b106` |
| `small-rgb16.png` | copied from `rosebutton-agent/eval/fixtures/small-rgb16.png` | `8c2ad13a321feb55c9d9acbe315b1a1e6547455c4d007e9998c3c3c3dd7be20f` |
| `interlaced.png` | copied from `rosebutton-agent/eval/fixtures/interlaced.png` (negative fixture: must be rejected) | `f5b9492b65cb45484fa19df960a2544aacf4a9da5122b77c475470eb35498181` |
| `catalog-flare.json` | compact single-model extract of `gpt-image-2.6-flare` from read-only sibling `opdomp/test-fixtures/public-media-catalog.json` (no credentials) | see `verify-image.mjs` evidence |

`golden.json` holds measured expected pixels and selected colour rows for the independent
decoder and the bundled `rosebuttonxxt` colour core (`app/src/main/assets/rosebuttonxxt/src/color/index.js`).
Tolerance rule: decoder vs fixture pixel comparisons are exact (0); only a generated-image
semantic target check (red/blue) uses per-channel max delta <= 32 and is opt-in paid only.
