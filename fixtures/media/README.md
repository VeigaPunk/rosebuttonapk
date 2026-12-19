# Media fixtures (S3 compose-verify)

Small JSON fixtures shared by the JVM unit tests and the later S8 host parity gate.

- `platforms.json` — compact `rosebutton.direction.platforms.v1` projection of ytchan
  `platforms/*.json` (6 platforms, source revision recorded). Spotify `clip` is `null`
  per contract §1.1. Top-level delivery fields are retained so portable verify checks can
  evaluate container/codec/byte/duration constraints.
- `verify-cases.json` — probe maps (flat `{container,bytes,duration,video_codec,width,height,
  pix_fmt,audio_codec,sample_rate,channels}` or ytchan `{streams,format}` shape) with expected
  verdict and per-check statuses. Unknown constraints must be `skipped`, never `fail`.
- `normalize-cases.json` — `MediaPolicy.normalizePlan` geometry cases: contain/cover/stretch,
  focal point crop, exact targets (YouTube 3840×2160, TikTok 1080×1920, Pornhub 640×360,
  Spotify 3000×3000), and Spotify no-upscale padding.
- `compose-cases.json` — pure `VideoCompose.plan` decisions: remux when dims/codecs match,
  PCM→AAC `mux_audio`, and honest `needs_host_render` for rescale/transcode/FLAC/loudnorm/
  cap violations.
- `disclosure-cases.json` — per-platform disclosure surface/field/value and whether
  `operator_required` is emitted (Spotify `none` still emits it).

Host parity note: ytchan `media verify` remains authoritative. Portable device checks use the
names from contract §1.6; `pix_fmt` is checked only when a probe supplies it and otherwise
reported `skipped` for H.264 (Android framework metadata cannot observe pixel format).
