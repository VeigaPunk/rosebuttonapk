// rosebutton color contract — v1. JSON-only values; the functions live in index.js.
//
// A Color is coordinates in one named space, as parsed or picked. Nothing is gamut-mapped on
// the way in; the only parse-time clamps are the ones CSS Color 4 prescribes (rgb() channels,
// negative hsl() saturation, Lab/OKLab lightness, alpha). Notations convert on the way out.
//
// Guarantees:
// - parseColor(text) never throws. Input longer than 1,024 characters is `unrecognized`.
// - formatAll(color) never throws for a Color returned by parseColor or fromRgba8. A row
//   whose conversion has no finite value (e.g. lab(50 1e200 0) in sRGB) has text "".
// - fromRgba8 rounds and clamps each argument to 0–255; a non-finite argument is 0.
// - Alpha in the derived rows: contrast-black and contrast-white composite a translucent
//   color over their own background (black, white) in sRGB-encoded values before measuring;
//   `luminance` has no background, so its text is "" when alpha is below 1. Alpha `none`
//   counts as 0.

/**
 * @typedef {"rgb"|"lrgb"|"p3"|"a98"|"prophoto"|"rec2020"|"hsl"|"hsv"|"hwb"|"okhsl"|"okhsv"|"lab"|"lch"|"oklab"|"oklch"|"xyz50"|"xyz65"|"cmyk"} ColorSpaceId
 * Coordinate order per space: rgb/lrgb/p3/a98/prophoto/rec2020 r g b (0–1 in gamut);
 * hsl h s l, hsv h s v, hwb h w b, okhsl h s l, okhsv h s v (hue in degrees, rest 0–1);
 * lab/lch L (0–100) a b / C h; oklab/oklch L (0–1) a b / C h; xyz50/xyz65 x y z;
 * cmyk c m y k (0–1, naive device CMYK).
 */

/** @typedef {number|null} Coordinate A channel value; null is CSS `none` (missing, rendered as 0). */

/**
 * @typedef {object} Color
 * @property {ColorSpaceId} space
 * @property {readonly Coordinate[]} coordinates
 * @property {number|null} alpha 0–1; null is `none`.
 */

/** @typedef {"hex3"|"hex4"|"hex6"|"hex8"|"rgb"|"rgb-legacy"|"named"|"hsl"|"hwb"|"lab"|"lch"|"oklab"|"oklch"|"color-srgb"|"color-srgb-linear"|"color-display-p3"|"color-a98-rgb"|"color-prophoto-rgb"|"color-rec2020"|"color-xyz-d50"|"color-xyz-d65"|"hex-0x"|"tuple-8bit"|"tuple-float"|"hsv"|"okhsl"|"okhsv"|"cmyk"|"ansi-truecolor"|"xterm-256"|"tmux-colour"|"tmux-rgb"|"nvim-guifg"|"nvim-set-hl"|"android-argb"|"compose"|"swiftui"|"glsl-vec3"|"glsl-vec4"|"luminance"|"contrast-black"|"contrast-white"|"nearest-name"} NotationId */

/** @typedef {"css-srgb"|"css-wide"|"numeric"|"terminal"|"platform"|"derived"} FamilyId */

/**
 * @typedef {object} Notation
 * @property {NotationId} id Stable id; labels may change, ids do not.
 * @property {string} label
 * @property {string} family Display label of the family.
 * @property {FamilyId} familyId
 * @property {((text: string) => Color|undefined)=} parse Never throws; undefined means no match.
 * @property {(color: Color) => string} format
 */

/**
 * @typedef {object} ParsedColor
 * @property {true} ok
 * @property {Color} color
 * @property {NotationId} notation Registry id of the notation that matched.
 */

/**
 * @typedef {object} ParseFailure
 * @property {false} ok
 * @property {{kind: "empty"|"invalid"|"unrecognized", message: string}} error
 */

/** @typedef {ParsedColor|ParseFailure} ParseResult */

/**
 * @typedef {object} FormattedNotation
 * @property {NotationId} id
 * @property {string} label
 * @property {string} family
 * @property {FamilyId} familyId
 * @property {string} text Empty when the notation has no finite/applicable value.
 * @property {boolean} inGamut Whether the color is in this notation's bounded gamut.
 * @property {boolean} mapped True when text is a gamut-mapped approximation.
 */

export {};
