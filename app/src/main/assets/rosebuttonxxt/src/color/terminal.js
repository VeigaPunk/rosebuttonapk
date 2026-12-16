// Group 4 — terminal and editor: ANSI truecolor SGR, nearest xterm-256 index, tmux colour<n>
// and fg=#rrggbb, nvim `guifg=` and `nvim_set_hl`. All sRGB-bounded, 8-bit after gamut mapping.
import { rgb8 } from "./convert.js";
import { hex6 } from "./format.js";
import { fromBytes, hexBytes } from "./parse.js";

const FAMILY = "Terminal and editor";
const FAMILY_ID = "terminal";

/** xterm's default palette: 16 system colors, the 6×6×6 cube, 24 greys. */
const SYSTEM = [
  [0, 0, 0], [205, 0, 0], [0, 205, 0], [205, 205, 0], [0, 0, 238], [205, 0, 205], [0, 205, 205], [229, 229, 229],
  [127, 127, 127], [255, 0, 0], [0, 255, 0], [255, 255, 0], [92, 92, 255], [255, 0, 255], [0, 255, 255], [255, 255, 255],
];
const CUBE = [0x00, 0x5f, 0x87, 0xaf, 0xd7, 0xff];

export function xterm256(index) {
  if (index < 16) return SYSTEM[index];
  if (index >= 232) {
    const grey = 8 + 10 * (index - 232);
    return [grey, grey, grey];
  }
  const n = index - 16;
  return [CUBE[Math.floor(n / 36)], CUBE[Math.floor(n / 6) % 6], CUBE[n % 6]];
}

/** Nearest index in 16–255, by tmux's own colour_find_rgb (colour.c). */
export function nearestXterm256(color) {
  const [r, g, b] = rgb8(color);
  const level = (v) => (v < 48 ? 0 : v < 114 ? 1 : Math.trunc((v - 35) / 40));
  const [qr, qg, qb] = [level(r), level(g), level(b)];
  const cube = 16 + 36 * qr + 6 * qg + qb;
  const [cr, cg, cb] = [CUBE[qr], CUBE[qg], CUBE[qb]];
  if (cr === r && cg === g && cb === b) return cube;
  const average = Math.trunc((r + g + b) / 3);
  const greyIndex = average > 238 ? 23 : Math.trunc((average - 3) / 10);
  const grey = 8 + 10 * greyIndex;
  const distance = (x, y, z) => (x - r) ** 2 + (y - g) ** 2 + (z - b) ** 2;
  return distance(grey, grey, grey) < distance(cr, cg, cb) ? 232 + greyIndex : cube;
}

const ESCAPE = String.raw`(?:\x1b|\\x1b|\\e|\\033|\\u001b|\^\[)`;
const SGR = new RegExp(String.raw`^(?:${ESCAPE}\[)?(?:38|48);2;(\d{1,3});(\d{1,3});(\d{1,3})m?$`, "i");
const SET_HL = /^(?:vim\.api\.)?nvim_set_hl\(\s*\d+\s*,\s*(["'])[^"']+\1\s*,\s*\{[^{}]*?\b(?:fg|bg|sp)\s*=\s*(["'])#([0-9a-f]{6})\2[^{}]*\}\s*\)$/i;

function bytes(text) {
  const [r, g, b] = hexBytes(text);
  return fromBytes(r, g, b);
}

export const terminalEntries = [
  { id: "ansi-truecolor", label: "ANSI truecolor SGR (foreground)", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    parse: (text) => {
      const match = SGR.exec(text);
      if (match === null) return undefined;
      const [r, g, b] = match.slice(1).map(Number);
      return Math.max(r, g, b) <= 255 ? fromBytes(r, g, b) : undefined;
    },
    format: (color) => String.raw`\x1b[38;2;${rgb8(color).join(";")}m` },
  { id: "xterm-256", label: "xterm-256 index (nearest, 16–255)", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    format: (color) => String(nearestXterm256(color)) },
  { id: "tmux-colour", label: "tmux colour<n> (nearest)", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    parse: (text) => {
      const match = /^colou?r(\d{1,3})$/i.exec(text);
      const index = Number(match?.[1]);
      return match === null || index > 255 ? undefined : fromBytes(...xterm256(index));
    },
    format: (color) => `colour${nearestXterm256(color)}` },
  { id: "tmux-rgb", label: "tmux fg=#rrggbb", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    parse: (text) => {
      const match = /^(?:fg|bg)=#([0-9a-f]{6})$/i.exec(text);
      return match === null ? undefined : bytes(match[1]);
    },
    format: (color) => `fg=#${hex6(color)}` },
  { id: "nvim-guifg", label: "nvim :highlight guifg=", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    parse: (text) => {
      const match = /^(?::?hi(?:ghlight)?!?\s+\S+\s+)?gui(?:fg|bg|sp)=#([0-9a-f]{6})$/i.exec(text);
      return match === null ? undefined : bytes(match[1]);
    },
    format: (color) => `guifg=#${hex6(color)}` },
  { id: "nvim-set-hl", label: "nvim_set_hl()", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    parse: (text) => {
      const match = SET_HL.exec(text);
      return match === null ? undefined : bytes(match[3]);
    },
    format: (color) => `vim.api.nvim_set_hl(0, "Color", { fg = "#${hex6(color)}" })` },
];
