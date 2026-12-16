// Text helpers shared by the notation groups. Output is deterministic: fixed decimal places,
// trailing zeros and negative zero removed.
import { rgb8 } from "./convert.js";

export function num(value, digits = 4) {
  const text = value.toFixed(digits).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  return text === "-0" ? "0" : text;
}

/** A coordinate, or `none` when it is missing (CSS Color 4 §4.4). */
export function channel(value, digits = 4) {
  return value === null ? "none" : num(value, digits);
}

export function pct(value, digits = 4) {
  return value === null ? "none" : `${num(value * 100, digits)}%`;
}

/** CSS alpha suffix: omitted when opaque. */
export function cssAlpha(color) {
  return color.alpha === null ? " / none" : color.alpha === 1 ? "" : ` / ${num(color.alpha)}`;
}

export function byte(value) {
  return value.toString(16).padStart(2, "0");
}

/** `rrggbb` after chroma reduction. */
export function hex6(color) {
  return rgb8(color).map(byte).join("");
}

export function alpha8(color) {
  return Math.round((color.alpha ?? 0) * 255);
}
