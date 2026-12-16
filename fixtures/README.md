# DualSense fixtures

The `.hex` fixtures are copied verbatim from
`/home/vgpnk/Projects/rosebutton-agent/src/pad/fixtures/` (40 files, 50 reports each,
except `calibration.hex`). Each line is one 64-byte DualSense USB input report (`0x01` +
63-byte payload) as stored on the wire. `generate.ts` is the upstream generator and stays
as provenance; it is not part of the Android build.

`calibration.hex` is the 41-byte feature report `0x05` (IMU calibration) captured from a
DualSense. Golden expectations for `rest.hex`, `pitch-roll-30-45.hex`, `touch-two.hex`
and the other fixtures live in the rosebutton-agent tests and are reused by this repo's
host and Android test suites.
