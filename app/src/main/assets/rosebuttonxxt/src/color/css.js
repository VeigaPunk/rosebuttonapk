// Group 2 — CSS perceptual and wide-gamut notations: lab(), lch(), oklab(), oklch() and
// color() in the eight predefined spaces. Values are exact (never gamut-mapped); a row whose
// space is bounded reports `inGamut` for that space.
import { colorIn, parseCss } from "./convert.js";
import { channel, cssAlpha } from "./format.js";

const FAMILY = "CSS perceptual and wide gamut";
const FAMILY_ID = "css-wide";

function entry(id, label, space, gamut, shape, digits, wrap) {
  return {
    id, label, family: FAMILY, familyId: FAMILY_ID, gamut, exact: true,
    parse: (text) => {
      if (!shape.test(text)) return undefined;
      const color = parseCss(text);
      return color?.space === space ? color : undefined;
    },
    format: (color) => {
      // lch()/oklch() hue (third channel) is written in [0, 360): a parsed 1.2turn is 432°.
      const polar = space === "lch" || space === "oklch";
      const body = colorIn(color, space).coordinates
        .map((v, i) => channel(polar && i === 2 && v !== null ? ((v % 360) + 360) % 360 : v, digits))
        .join(" ");
      return wrap(`${body}${cssAlpha(color)}`);
    },
  };
}

const fn = (name) => (body) => `${name}(${body})`;
const profile = (name) => (body) => `color(${name} ${body})`;

export const cssEntries = [
  entry("lab", "lab() · CIE Lab D50", "lab", null, /^lab\(/i, 4, fn("lab")),
  entry("lch", "lch() · CIE LCh D50", "lch", null, /^lch\(/i, 4, fn("lch")),
  entry("oklab", "oklab()", "oklab", null, /^oklab\(/i, 5, fn("oklab")),
  entry("oklch", "oklch()", "oklch", null, /^oklch\(/i, 5, fn("oklch")),
  entry("color-srgb", "color(srgb)", "rgb", "rgb", /^color\(\s*srgb\s/i, 5, profile("srgb")),
  entry("color-srgb-linear", "color(srgb-linear)", "lrgb", "rgb", /^color\(\s*srgb-linear\s/i, 5, profile("srgb-linear")),
  entry("color-display-p3", "color(display-p3)", "p3", "p3", /^color\(\s*display-p3\s/i, 5, profile("display-p3")),
  entry("color-a98-rgb", "color(a98-rgb)", "a98", "a98", /^color\(\s*a98-rgb\s/i, 5, profile("a98-rgb")),
  entry("color-prophoto-rgb", "color(prophoto-rgb)", "prophoto", "prophoto", /^color\(\s*prophoto-rgb\s/i, 5, profile("prophoto-rgb")),
  entry("color-rec2020", "color(rec2020) (BT.2020 transfer function, as browsers implement it)", "rec2020", "rec2020", /^color\(\s*rec2020\s/i, 5, profile("rec2020")),
  entry("color-xyz-d50", "color(xyz-d50)", "xyz50", null, /^color\(\s*xyz-d50\s/i, 5, profile("xyz-d50")),
  entry("color-xyz-d65", "color(xyz-d65)", "xyz65", null, /^color\(\s*xyz(-d65)?\s/i, 5, profile("xyz-d65")),
];
