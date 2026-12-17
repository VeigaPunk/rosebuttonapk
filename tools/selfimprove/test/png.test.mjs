import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";

import { PngError, crc32, decodePngBytes, pngSize, readPng, readPngPixel } from "../png.mjs";

const SAMPLE_URL = new URL(
  "../../../app/src/main/assets/rosebuttonxxt/sample.png",
  import.meta.url,
);
const FIXTURE_URL = new URL("../fixtures/sample-golden.json", import.meta.url);
const SAMPLE_FILE_SHA256 = "e0fc267db5f0d14660ebf99e2d0c9fb8d16456ce6834c6066da1010b8016ee1e";
const SAMPLE_RGBA_SHA256 = "5ece9e64bcabf6fdececf47ceb7bc20f49b63222ccaf3a24e401ed1aff716a09";

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Independent pure CRC-32 used to build test PNG chunks.
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function pureCrc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data, crcOverride = undefined) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(data.length, 0);
  header.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(
    crcOverride ?? pureCrc32(Buffer.concat([header.subarray(4), data])),
    0,
  );
  return Buffer.concat([header, data, crc]);
}

function ihdrData({
  width,
  height,
  bitDepth = 8,
  colorType = 6,
  compression = 0,
  filter = 0,
  interlace = 0,
}) {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  data[8] = bitDepth;
  data[9] = colorType;
  data[10] = compression;
  data[11] = filter;
  data[12] = interlace;
  return data;
}

function assemble(...chunks) {
  return Buffer.concat([SIGNATURE, ...chunks]);
}

function buildPng({
  width,
  height,
  bitDepth = 8,
  colorType = 6,
  compression = 0,
  filter = 0,
  interlace = 0,
  raw,
  plte,
  trns,
  beforeIdat = [],
  afterIdat = [],
  idatParts,
}) {
  const chunks = [
    chunk("IHDR", ihdrData({ width, height, bitDepth, colorType, compression, filter, interlace })),
  ];
  for (const item of beforeIdat) chunks.push(chunk(item.type, item.data, item.crc));
  if (plte !== undefined) chunks.push(chunk("PLTE", plte));
  if (trns !== undefined) chunks.push(chunk("tRNS", trns));
  for (const part of idatParts ?? [deflateSync(raw)]) chunks.push(chunk("IDAT", part));
  for (const item of afterIdat) chunks.push(chunk(item.type, item.data, item.crc));
  chunks.push(chunk("IEND", Buffer.alloc(0)));
  return assemble(...chunks);
}

function paeth(left, above, aboveLeft) {
  const estimate = left + above - aboveLeft;
  const da = Math.abs(estimate - left);
  const db = Math.abs(estimate - above);
  const dc = Math.abs(estimate - aboveLeft);
  return da <= db && da <= dc ? left : db <= dc ? above : aboveLeft;
}

function filterRow(filter, row, previous, bytesPerPixel) {
  const output = Buffer.alloc(row.length + 1);
  output[0] = filter;
  for (let x = 0; x < row.length; x += 1) {
    const left = x >= bytesPerPixel ? row[x - bytesPerPixel] : 0;
    const above = previous === null ? 0 : previous[x];
    const aboveLeft = previous !== null && x >= bytesPerPixel ? previous[x - bytesPerPixel] : 0;
    let predicted = 0;
    if (filter === 1) predicted = left;
    else if (filter === 2) predicted = above;
    else if (filter === 3) predicted = (left + above) >> 1;
    else if (filter === 4) predicted = paeth(left, above, aboveLeft);
    output[x + 1] = (row[x] - predicted) & 0xff;
  }
  return output;
}

function filteredRaw(rows, bytesPerPixel, filters) {
  return Buffer.concat(
    rows.map((row, y) =>
      filterRow(filters[y % filters.length], row, y === 0 ? null : rows[y - 1], bytesPerPixel),
    ),
  );
}

function wideRow(samples) {
  const row = Buffer.alloc(samples.length * 2);
  for (let index = 0; index < samples.length; index += 1) {
    row.writeUInt16BE(samples[index], index * 2);
  }
  return row;
}

function packSamples(samples, bitDepth) {
  const row = Buffer.alloc(Math.ceil((samples.length * bitDepth) / 8));
  for (let index = 0; index < samples.length; index += 1) {
    const bitOffset = index * bitDepth;
    row[bitOffset >>> 3] |= samples[index] << (8 - bitDepth - (bitOffset & 7));
  }
  return row;
}

function flattenPixels(pixels) {
  const out = Buffer.alloc(pixels.length * 4);
  pixels.forEach((pixel, index) => {
    let rgba;
    if (pixel.length === 1) rgba = [pixel[0], pixel[0], pixel[0], 255];
    else if (pixel.length === 2) rgba = [pixel[0], pixel[0], pixel[0], pixel[1]];
    else if (pixel.length === 3) rgba = [...pixel, 255];
    else rgba = pixel;
    out.set(rgba, index * 4);
  });
  return out;
}

function pixelAt(image, x, y) {
  const offset = (y * image.width + x) * 4;
  return [...image.rgba.subarray(offset, offset + 4)];
}

function assertPngError(fn, code, pattern = undefined) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof PngError, `expected PngError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.name, "PngError");
    assert.equal(error instanceof RangeError, false);
    assert.equal(error.code, code);
    assert.match(error.code, /^ERR_PNG_/);
    if (pattern !== undefined) assert.match(error.message, pattern);
    return true;
  });
}

test("crc32 matches known vectors and the pure reference", () => {
  assert.equal(crc32(Buffer.from("123456789")), 0xcbf43926);
  assert.equal(crc32(Buffer.alloc(0)), 0);
  const sample = Buffer.from("rosebutton-png");
  assert.equal(crc32(sample), pureCrc32(sample));
  const backing = Buffer.alloc(sample.length + 9, 0xaa);
  sample.copy(backing, 4);
  const view = new Uint8Array(backing.buffer, backing.byteOffset + 4, sample.length);
  assert.equal(crc32(view), pureCrc32(sample));
  assert.equal(crc32(sample.buffer.slice(sample.byteOffset, sample.byteOffset + sample.length)), pureCrc32(sample));
});

test("decodes sample.png exactly and matches the committed golden fixture", () => {
  const bytes = readFileSync(SAMPLE_URL);
  const fileSha = createHash("sha256").update(bytes).digest("hex");
  assert.equal(fileSha, SAMPLE_FILE_SHA256);

  const fixture = JSON.parse(readFileSync(FIXTURE_URL, "utf8"));
  assert.equal(fixture.schema, "rosebutton.selfimprove.pixel-fixture.v1");
  assert.equal(fixture.source, "app/src/main/assets/rosebuttonxxt/sample.png");
  assert.equal(fixture.sha256, SAMPLE_FILE_SHA256);
  assert.equal(fixture.width, 200);
  assert.equal(fixture.height, 200);

  assert.deepEqual(pngSize(bytes), { width: 200, height: 200 });
  const image = decodePngBytes(bytes);
  assert.deepEqual([image.width, image.height], [200, 200]);
  assert.ok(image.rgba instanceof Uint8Array);
  assert.equal(image.rgba.length, 200 * 200 * 4);
  assert.equal(
    createHash("sha256").update(image.rgba).digest("hex"),
    SAMPLE_RGBA_SHA256,
  );

  const alias = readPng(bytes);
  assert.equal(alias.width, image.width);
  assert.equal(alias.height, image.height);
  assert.ok(Buffer.from(alias.rgba).equals(Buffer.from(image.rgba)));

  const expectedPoints = new Map([
    ["0,0", [230, 40, 90, 255]],
    ["199,0", [20, 110, 240, 255]],
    ["0,199", [250, 210, 30, 255]],
    ["100,100", [40, 40, 40, 255]],
    ["199,199", [40, 40, 40, 255]],
    ["40,40", [230, 40, 90, 255]],
  ]);
  assert.equal(fixture.points.length, expectedPoints.size);
  for (const point of fixture.points) {
    const key = `${point.x},${point.y}`;
    assert.ok(expectedPoints.has(key), `unexpected fixture point ${key}`);
    assert.deepEqual(point.rgba, expectedPoints.get(key), key);
    assert.deepEqual(pixelAt(image, point.x, point.y), point.rgba, key);
  }
  for (const [key, rgba] of expectedPoints) {
    const [x, y] = key.split(",").map(Number);
    assert.deepEqual(pixelAt(image, x, y), rgba, key);
  }

  // Invalid-coordinate fixture: recorded as coords + expectedKind only, no sampler here.
  assert.deepEqual(
    fixture.invalid.map((entry) => [
      Object.is(entry.x, -0) ? "-0" : entry.x,
      entry.y,
      entry.expectedKind,
    ]),
    [
      [-1, 0, "out_of_bounds"],
      [200, 0, "out_of_bounds"],
      [0, 200, "out_of_bounds"],
      [200, 200, "out_of_bounds"],
      [0.5, 0, "invalid_coordinate"],
      [1, 2.25, "invalid_coordinate"],
      ["1", 0, "invalid_coordinate"],
      [undefined, 0, "invalid_coordinate"],
      ["-0", 0, "invalid_coordinate"],
    ],
  );
  assert.equal("x" in fixture.invalid[7], false, "missing-coordinate fixture omits x");
  assert.ok(Object.is(fixture.invalid[8].x, -0), "negative-zero fixture preserves -0");

  for (const entry of fixture.invalid) {
    assert.ok(["out_of_bounds", "invalid_coordinate"].includes(entry.expectedKind));
    assert.deepEqual(
      Object.keys(entry).filter((key) => key !== "expectedKind" && key !== "x" && key !== "y"),
      [],
    );
  }
});

test("reconstructs all five scanline filters for 8-bit RGB and RGBA", () => {
  const width = 4;
  const height = 5;
  const filters = [0, 1, 2, 3, 4];
  const rgbRows = Array.from({ length: height }, (_, y) =>
    Buffer.from(Array.from({ length: width * 3 }, (_, index) => (index * 53 + y * 97 + 7) & 0xff)),
  );
  const rgbDecoded = readPng(
    buildPng({
      width,
      height,
      bitDepth: 8,
      colorType: 2,
      raw: filteredRaw(rgbRows, 3, filters),
    }),
  );
  const expectedRgb = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const source = x * 3;
      const target = (y * width + x) * 4;
      expectedRgb[target] = rgbRows[y][source];
      expectedRgb[target + 1] = rgbRows[y][source + 1];
      expectedRgb[target + 2] = rgbRows[y][source + 2];
      expectedRgb[target + 3] = 255;
    }
  }
  assert.deepEqual([rgbDecoded.width, rgbDecoded.height], [width, height]);
  assert.ok(Buffer.from(rgbDecoded.rgba).equals(expectedRgb));

  const rgbaRows = Array.from({ length: height }, (_, y) =>
    Buffer.from(Array.from({ length: width * 4 }, (_, index) => (index * 41 + y * 71 + 3) & 0xff)),
  );
  const rgbaDecoded = readPng(
    buildPng({
      width,
      height,
      bitDepth: 8,
      colorType: 6,
      raw: filteredRaw(rgbaRows, 4, filters),
    }),
  );
  assert.ok(Buffer.from(rgbaDecoded.rgba).equals(Buffer.concat(rgbaRows)));
});

test("joins multiple IDAT chunks and ignores ancillary chunks", () => {
  const width = 2;
  const height = 2;
  const rows = [Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]), Buffer.from([9, 10, 11, 12, 13, 14, 15, 16])];
  const raw = filteredRaw(rows, 4, [1]);
  const compressed = deflateSync(raw);
  const parts = [
    compressed.subarray(0, 4),
    compressed.subarray(4, 9),
    Buffer.alloc(0),
    compressed.subarray(9),
  ];
  const png = buildPng({
    width,
    height,
    bitDepth: 8,
    colorType: 6,
    beforeIdat: [
      { type: "gAMA", data: Buffer.from([0, 0, 0xb1, 0x8f]) },
      { type: "tEXt", data: Buffer.from("Comment\0ignored") },
    ],
    idatParts: parts,
    afterIdat: [{ type: "tEXt", data: Buffer.from("End\0ignored") }],
  });
  assert.ok(Buffer.from(readPng(png).rgba).equals(Buffer.concat(rows)));
});

test("decodes 8-bit greyscale and greyscale+alpha", () => {
  const grey = readPng(
    buildPng({
      width: 4,
      height: 1,
      bitDepth: 8,
      colorType: 0,
      raw: filteredRaw([Buffer.from([0, 17, 128, 255])], 1, [0]),
    }),
  );
  assert.ok(Buffer.from(grey.rgba).equals(flattenPixels([[0], [17], [128], [255]])));

  const greyAlpha = readPng(
    buildPng({
      width: 3,
      height: 1,
      bitDepth: 8,
      colorType: 4,
      raw: filteredRaw([Buffer.from([0, 0, 128, 64, 255, 255])], 2, [0]),
    }),
  );
  assert.ok(
    Buffer.from(greyAlpha.rgba).equals(
      flattenPixels([
        [0, 0, 0, 0],
        [128, 128, 128, 64],
        [255, 255, 255, 255],
      ]),
    ),
  );
});

test("decodes 1/2/4/8-bit greyscale and palette images with palette tRNS", () => {
  const grey1 = readPng(
    buildPng({
      width: 2,
      height: 1,
      bitDepth: 1,
      colorType: 0,
      raw: filteredRaw([packSamples([0, 1], 1)], 1, [0]),
    }),
  );
  assert.ok(Buffer.from(grey1.rgba).equals(flattenPixels([[0], [255]])));

  const grey2 = readPng(
    buildPng({
      width: 4,
      height: 1,
      bitDepth: 2,
      colorType: 0,
      raw: filteredRaw([packSamples([0, 1, 2, 3], 2)], 1, [0]),
    }),
  );
  assert.ok(Buffer.from(grey2.rgba).equals(flattenPixels([[0], [85], [170], [255]])));

  const grey4 = readPng(
    buildPng({
      width: 4,
      height: 1,
      bitDepth: 4,
      colorType: 0,
      raw: filteredRaw([packSamples([0, 1, 8, 15], 4)], 1, [0]),
    }),
  );
  assert.ok(Buffer.from(grey4.rgba).equals(flattenPixels([[0], [17], [136], [255]])));

  const palette = Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0]);
  const palette8 = readPng(
    buildPng({
      width: 3,
      height: 1,
      bitDepth: 8,
      colorType: 3,
      plte: palette.subarray(0, 9),
      trns: Buffer.from([0, 128]),
      raw: filteredRaw([Buffer.from([0, 1, 2])], 1, [0]),
    }),
  );
  assert.ok(
    Buffer.from(palette8.rgba).equals(
      flattenPixels([
        [255, 0, 0, 0],
        [0, 255, 0, 128],
        [0, 0, 255, 255],
      ]),
    ),
  );

  const palette4 = readPng(
    buildPng({
      width: 4,
      height: 1,
      bitDepth: 4,
      colorType: 3,
      plte: palette,
      trns: Buffer.from([255, 0]),
      raw: filteredRaw([packSamples([0, 1, 2, 3], 4)], 1, [0]),
    }),
  );
  assert.ok(
    Buffer.from(palette4.rgba).equals(
      flattenPixels([
        [255, 0, 0, 255],
        [0, 255, 0, 0],
        [0, 0, 255, 255],
        [255, 255, 0, 255],
      ]),
    ),
  );

  const palette1 = readPng(
    buildPng({
      width: 5,
      height: 1,
      bitDepth: 1,
      colorType: 3,
      plte: palette.subarray(0, 6),
      trns: Buffer.from([0, 128]),
      raw: filteredRaw([packSamples([0, 1, 1, 0, 1], 1)], 1, [0]),
    }),
  );
  assert.ok(
    Buffer.from(palette1.rgba).equals(
      flattenPixels([
        [255, 0, 0, 0],
        [0, 255, 0, 128],
        [0, 255, 0, 128],
        [255, 0, 0, 0],
        [0, 255, 0, 128],
      ]),
    ),
  );

  const palette2 = readPng(
    buildPng({
      width: 5,
      height: 1,
      bitDepth: 2,
      colorType: 3,
      plte: palette,
      trns: Buffer.from([255, 0, 64]),
      raw: filteredRaw([packSamples([0, 1, 2, 3, 2], 2)], 1, [0]),
    }),
  );
  assert.ok(
    Buffer.from(palette2.rgba).equals(
      flattenPixels([
        [255, 0, 0, 255],
        [0, 255, 0, 0],
        [0, 0, 255, 64],
        [255, 255, 0, 255],
        [0, 0, 255, 64],
      ]),
    ),
  );
});

test("applies tRNS transparency for greyscale and RGB (8-bit and 16-bit)", () => {
  const grey = readPng(
    buildPng({
      width: 4,
      height: 1,
      bitDepth: 8,
      colorType: 0,
      trns: Buffer.from([0, 1]),
      raw: filteredRaw([Buffer.from([0, 1, 2, 3])], 1, [0]),
    }),
  );
  const expectedGrey = flattenPixels([[0], [1], [2], [3]]);
  expectedGrey[1 * 4 + 3] = 0;
  assert.ok(Buffer.from(grey.rgba).equals(expectedGrey));

  const grey1 = readPng(
    buildPng({
      width: 2,
      height: 1,
      bitDepth: 1,
      colorType: 0,
      trns: Buffer.from([0, 1]),
      raw: filteredRaw([packSamples([0, 1], 1)], 1, [0]),
    }),
  );
  assert.ok(Buffer.from(grey1.rgba).equals(flattenPixels([[0, 0, 0, 255], [255, 255, 255, 0]])));

  const rgb = readPng(
    buildPng({
      width: 2,
      height: 1,
      bitDepth: 8,
      colorType: 2,
      trns: Buffer.from([0, 1, 0, 2, 0, 3]),
      raw: filteredRaw([Buffer.from([1, 2, 3, 1, 2, 4])], 3, [0]),
    }),
  );
  assert.ok(
    Buffer.from(rgb.rgba).equals(
      flattenPixels([
        [1, 2, 3, 0],
        [1, 2, 4, 255],
      ]),
    ),
  );

  // 16-bit tRNS matches the full 16-bit sample, then outputs high bytes.
  const rgb16 = readPng(
    buildPng({
      width: 2,
      height: 1,
      bitDepth: 16,
      colorType: 2,
      trns: Buffer.from([0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc]),
      raw: filteredRaw([wideRow([0x1234, 0x5678, 0x9abc, 0x1234, 0x5678, 0x9abd])], 6, [0]),
    }),
  );
  assert.ok(
    Buffer.from(rgb16.rgba).equals(
      flattenPixels([
        [0x12, 0x56, 0x9a, 0],
        [0x12, 0x56, 0x9a, 255],
      ]),
    ),
  );

  const grey16 = readPng(
    buildPng({
      width: 2,
      height: 1,
      bitDepth: 16,
      colorType: 0,
      trns: Buffer.from([0x12, 0x34]),
      raw: filteredRaw([wideRow([0x1234, 0x1235])], 2, [0]),
    }),
  );
  assert.ok(
    Buffer.from(grey16.rgba).equals(
      flattenPixels([
        [0x12, 0x12, 0x12, 0],
        [0x12, 0x12, 0x12, 255],
      ]),
    ),
  );
});

test("downconverts 16-bit samples keeping the high byte across color types and filters", () => {
  const width = 3;
  const height = 5;
  const filters = [1, 2, 3, 4, 1];
  const expectedFor = (rows, colorType) => {
    const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
    const pixels = [];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const base = x * channels * 2;
        const sample = (channel) => rows[y][base + channel * 2];
        if (colorType === 0) {
          const grey = sample(0);
          pixels.push([grey, grey, grey, 255]);
        } else if (colorType === 2) {
          pixels.push([sample(0), sample(1), sample(2), 255]);
        } else if (colorType === 4) {
          const grey = sample(0);
          pixels.push([grey, grey, grey, sample(1)]);
        } else {
          pixels.push([sample(0), sample(1), sample(2), sample(3)]);
        }
      }
    }
    return flattenPixels(pixels);
  };

  for (const [colorType, channels] of [
    [0, 1],
    [2, 3],
    [4, 2],
    [6, 4],
  ]) {
    const rows = Array.from({ length: height }, (_, y) => {
      const samples = [];
      for (let x = 0; x < width; x += 1) {
        for (let channel = 0; channel < channels; channel += 1) {
          const high = (x * 53 + y * 97 + channel * 29 + 7) & 0xff;
          const low = (x * 11 + y * 17 + channel * 3 + 1) & 0xff;
          samples.push((high << 8) | low);
        }
      }
      return wideRow(samples);
    });
    const png = buildPng({
      width,
      height,
      bitDepth: 16,
      colorType,
      raw: filteredRaw(rows, channels * 2, filters),
    });
    const decoded = readPng(png);
    assert.ok(
      Buffer.from(decoded.rgba).equals(expectedFor(rows, colorType)),
      `colorType ${colorType}`,
    );
  }
});

test("accepts Uint8Array input with a non-zero byteOffset", () => {
  const width = 3;
  const height = 2;
  const rows = [
    Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
    Buffer.from([13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]),
  ];
  const png = buildPng({
    width,
    height,
    bitDepth: 8,
    colorType: 6,
    raw: filteredRaw(rows, 4, [0, 1]),
  });
  const backing = Buffer.alloc(png.length + 13, 0xa5);
  const offset = 5;
  png.copy(backing, offset);
  const view = new Uint8Array(backing.buffer, backing.byteOffset + offset, png.length);
  assert.equal(Buffer.isBuffer(view), false);
  assert.deepEqual(pngSize(view), { width, height });
  const expected = readPng(png);
  const decoded = decodePngBytes(view);
  assert.ok(Buffer.from(decoded.rgba).equals(Buffer.from(expected.rgba)));
});

test("rejects bad signatures and malformed IHDR with typed codes", () => {
  assertPngError(() => pngSize(Buffer.alloc(0)), "ERR_PNG_SIGNATURE", /not a PNG/);
  assertPngError(
    () => pngSize(Buffer.from("not a png, but long enough to read a header from")),
    "ERR_PNG_SIGNATURE",
  );
  assertPngError(() => pngSize(SIGNATURE), "ERR_PNG_TRUNCATED");
  assertPngError(() => readPng(Buffer.from([1, 2, 3])), "ERR_PNG_SIGNATURE");

  const valid = buildPng({
    width: 2,
    height: 3,
    bitDepth: 8,
    colorType: 6,
    raw: filteredRaw([Buffer.alloc(8), Buffer.alloc(8), Buffer.alloc(8)], 4, [0]),
  });
  assert.deepEqual(pngSize(valid), { width: 2, height: 3 });

  assertPngError(() => pngSize(valid.subarray(0, 24)), "ERR_PNG_TRUNCATED");

  const shortIhdr = assemble(
    chunk("IHDR", ihdrData({ width: 1, height: 1 }).subarray(0, 12)),
    chunk("IEND", Buffer.alloc(0)),
  );
  assertPngError(() => pngSize(shortIhdr), "ERR_PNG_IHDR", /IHDR chunk length/);

  const corruptIhdrCrc = Buffer.from(valid);
  corruptIhdrCrc[32] ^= 0xff;
  assertPngError(() => pngSize(corruptIhdrCrc), "ERR_PNG_CRC");
  assertPngError(() => decodePngBytes(corruptIhdrCrc), "ERR_PNG_CRC");

  const noIhdr = assemble(chunk("tEXt", Buffer.from("x")), chunk("IEND", Buffer.alloc(0)));
  assertPngError(() => pngSize(noIhdr), "ERR_PNG_IHDR", /no IHDR/);

  for (const dimensions of [
    { width: 0, height: 1 },
    { width: 1, height: 0 },
  ]) {
    const header = assemble(
      chunk("IHDR", ihdrData({ ...dimensions, bitDepth: 8, colorType: 6 })),
      chunk("IEND", Buffer.alloc(0)),
    );
    assertPngError(() => pngSize(header), "ERR_PNG_DIMENSIONS");
  }

  for (const dimensions of [
    { width: 0xffffffff, height: 0xffffffff },
    { width: 60000, height: 60000 },
    { width: 1, height: 70000 },
    { width: 8192, height: 4097 },
  ]) {
    const header = assemble(
      chunk("IHDR", ihdrData({ ...dimensions, bitDepth: 8, colorType: 6 })),
      chunk("IEND", Buffer.alloc(0)),
    );
    assertPngError(() => pngSize(header), "ERR_PNG_TOO_LARGE");
  }

  // Exactly MAX_PIXELS (2^25) passes the dimension check and fails later on missing IDAT.
  const maxPixels = assemble(
    chunk("IHDR", ihdrData({ width: 8192, height: 4096, bitDepth: 8, colorType: 6 })),
    chunk("IEND", Buffer.alloc(0)),
  );
  assertPngError(() => decodePngBytes(maxPixels), "ERR_PNG_NO_IDAT");

  const badCompression = assemble(
    chunk("IHDR", ihdrData({ width: 1, height: 1, compression: 1 })),
    chunk("IEND", Buffer.alloc(0)),
  );
  assertPngError(() => pngSize(badCompression), "ERR_PNG_IHDR", /compression method/);

  const badFilterMethod = assemble(
    chunk("IHDR", ihdrData({ width: 1, height: 1, filter: 2 })),
    chunk("IEND", Buffer.alloc(0)),
  );
  assertPngError(() => pngSize(badFilterMethod), "ERR_PNG_IHDR", /filter method/);
});

test("rejects interlaced PNGs and unsupported color types or bit depths", () => {
  const interlaced = buildPng({
    width: 1,
    height: 1,
    bitDepth: 8,
    colorType: 2,
    interlace: 1,
    raw: filteredRaw([Buffer.from([1, 2, 3])], 3, [0]),
  });
  // pngSize only validates the header; decoding rejects Adam7.
  assert.deepEqual(pngSize(interlaced), { width: 1, height: 1 });
  assertPngError(() => decodePngBytes(interlaced), "ERR_PNG_INTERLACE", /interlaced/);

  for (const colorType of [1, 5, 7]) {
    const png = buildPng({
      width: 1,
      height: 1,
      bitDepth: 8,
      colorType,
      raw: filteredRaw([Buffer.alloc(4)], 4, [0]),
    });
    assertPngError(() => decodePngBytes(png), "ERR_PNG_COLOR_TYPE");
  }

  for (const [colorType, bitDepth] of [
    [2, 4],
    [2, 1],
    [3, 16],
    [4, 4],
    [6, 2],
    [2, 3],
  ]) {
    const png = buildPng({
      width: 1,
      height: 1,
      bitDepth,
      colorType,
      raw: filteredRaw([Buffer.alloc(4)], 4, [0]),
    });
    assertPngError(() => decodePngBytes(png), "ERR_PNG_BIT_DEPTH");
  }
});

test("rejects corrupt, truncated, reordered and unknown chunks", () => {
  const width = 2;
  const height = 4;
  const raw = filteredRaw(
    [Buffer.alloc(8, 1), Buffer.alloc(8, 2), Buffer.alloc(8, 3), Buffer.alloc(8, 4)],
    4,
    [0],
  );
  const compressed = deflateSync(raw);
  const valid = buildPng({ width, height, bitDepth: 8, colorType: 6, raw });

  assertPngError(() => readPng(valid.subarray(0, 20)), "ERR_PNG_TRUNCATED");
  assertPngError(() => readPng(valid.subarray(0, valid.length - 5)), "ERR_PNG_TRUNCATED");
  assertPngError(() => readPng(valid.subarray(0, valid.length - 12)), "ERR_PNG_NO_IEND");
  assertPngError(() => readPng(Buffer.concat([valid, Buffer.from([0])])), "ERR_PNG_TRAILING");

  const duplicateIhdr = assemble(
    chunk("IHDR", ihdrData({ width, height })),
    chunk("IHDR", ihdrData({ width, height })),
    chunk("IDAT", compressed),
    chunk("IEND", Buffer.alloc(0)),
  );
  assertPngError(() => readPng(duplicateIhdr), "ERR_PNG_IHDR", /duplicate IHDR/);

  const unknownCritical = assemble(
    chunk("IHDR", ihdrData({ width, height })),
    chunk("ABCD", Buffer.alloc(0)),
    chunk("IDAT", compressed),
    chunk("IEND", Buffer.alloc(0)),
  );
  assertPngError(() => readPng(unknownCritical), "ERR_PNG_CRITICAL_CHUNK", /ABCD/);

  const badIdatCrc = assemble(
    chunk("IHDR", ihdrData({ width, height })),
    chunk("IDAT", compressed, 0),
    chunk("IEND", Buffer.alloc(0)),
  );
  assertPngError(() => readPng(badIdatCrc), "ERR_PNG_CRC", /IDAT/);

  const badIendCrc = assemble(
    chunk("IHDR", ihdrData({ width, height })),
    chunk("IDAT", compressed),
    chunk("IEND", Buffer.alloc(0), 0),
  );
  assertPngError(() => readPng(badIendCrc), "ERR_PNG_CRC", /IEND/);

  const badAncillaryCrc = buildPng({
    width,
    height,
    bitDepth: 8,
    colorType: 6,
    raw,
    beforeIdat: [{ type: "tEXt", data: Buffer.from("x"), crc: 0 }],
  });
  assertPngError(() => readPng(badAncillaryCrc), "ERR_PNG_CRC", /tEXt/);

  const noIdat = assemble(
    chunk("IHDR", ihdrData({ width, height })),
    chunk("IEND", Buffer.alloc(0)),
  );
  assertPngError(() => readPng(noIdat), "ERR_PNG_NO_IDAT");

  const emptyIdat = assemble(
    chunk("IHDR", ihdrData({ width, height })),
    chunk("IDAT", Buffer.alloc(0)),
    chunk("IEND", Buffer.alloc(0)),
  );
  assertPngError(() => readPng(emptyIdat), "ERR_PNG_TRUNCATED");

  const split = compressed.subarray(0, 4);
  const rest = compressed.subarray(4);
  const nonConsecutive = assemble(
    chunk("IHDR", ihdrData({ width, height })),
    chunk("IDAT", split),
    chunk("tEXt", Buffer.from("x")),
    chunk("IDAT", rest),
    chunk("IEND", Buffer.alloc(0)),
  );
  assertPngError(() => readPng(nonConsecutive), "ERR_PNG_ORDER", /consecutive/);

  const plteAfterIdat = assemble(
    chunk("IHDR", ihdrData({ width: 1, height: 1, colorType: 3 })),
    chunk("IDAT", deflateSync(Buffer.from([0, 0]))),
    chunk("PLTE", Buffer.from([0, 0, 0])),
    chunk("IEND", Buffer.alloc(0)),
  );
  assertPngError(() => readPng(plteAfterIdat), "ERR_PNG_ORDER", /PLTE chunk must precede IDAT/);

  const trnsAfterIdat = assemble(
    chunk("IHDR", ihdrData({ width: 1, height: 1, colorType: 0 })),
    chunk("IDAT", deflateSync(filteredRaw([Buffer.from([0])], 1, [0]))),
    chunk("tRNS", Buffer.from([0, 0])),
    chunk("IEND", Buffer.alloc(0)),
  );
  assertPngError(() => readPng(trnsAfterIdat), "ERR_PNG_ORDER", /tRNS chunk must precede IDAT/);

  const badChunkType = assemble(
    chunk("IHDR", ihdrData({ width: 1, height: 1 })),
    chunk("ab1d", Buffer.alloc(0)),
    chunk("IDAT", deflateSync(filteredRaw([Buffer.alloc(4)], 4, [0]))),
    chunk("IEND", Buffer.alloc(0)),
  );
  assertPngError(() => readPng(badChunkType), "ERR_PNG_CHUNK", /chunk type/);

  const invalidLength = assemble(
    chunk("IHDR", ihdrData({ width: 1, height: 1 })),
    Buffer.from([0xff, 0xff, 0xff, 0xff, 0x74, 0x45, 0x58, 0x74, 0, 0, 0, 0]),
  );
  assertPngError(() => readPng(invalidLength), "ERR_PNG_CHUNK", /chunk length/);

  const nonEmptyIend = assemble(
    chunk("IHDR", ihdrData({ width: 1, height: 1 })),
    chunk("IDAT", deflateSync(filteredRaw([Buffer.alloc(4)], 4, [0]))),
    chunk("IEND", Buffer.from([0])),
  );
  assertPngError(() => readPng(nonEmptyIend), "ERR_PNG_CHUNK", /IEND chunk length/);
});

test("rejects invalid PLTE/tRNS payloads and out-of-range palette indices", () => {
  const palette = Buffer.from([10, 20, 30, 40, 50, 60]);

  const badPlte = buildPng({
    width: 1,
    height: 1,
    bitDepth: 8,
    colorType: 3,
    plte: Buffer.from([1, 2]),
    raw: filteredRaw([Buffer.from([0])], 1, [0]),
  });
  assertPngError(() => readPng(badPlte), "ERR_PNG_PLTE");

  const palettedGrey = buildPng({
    width: 1,
    height: 1,
    bitDepth: 8,
    colorType: 0,
    plte: palette,
    raw: filteredRaw([Buffer.from([0])], 1, [0]),
  });
  assertPngError(() => readPng(palettedGrey), "ERR_PNG_PLTE", /color type 0/);

  const badPaletteIndex = buildPng({
    width: 1,
    height: 1,
    bitDepth: 8,
    colorType: 3,
    plte: palette,
    raw: filteredRaw([Buffer.from([2])], 1, [0]),
  });
  assertPngError(() => readPng(badPaletteIndex), "ERR_PNG_PALETTE", /out of range/);

  const missingPlte = buildPng({
    width: 1,
    height: 1,
    bitDepth: 8,
    colorType: 3,
    raw: filteredRaw([Buffer.from([0])], 1, [0]),
  });
  assertPngError(() => readPng(missingPlte), "ERR_PNG_ORDER", /PLTE chunk must precede IDAT/);

  const badTrnsLength = buildPng({
    width: 1,
    height: 1,
    bitDepth: 8,
    colorType: 0,
    trns: Buffer.from([0]),
    raw: filteredRaw([Buffer.from([0])], 1, [0]),
  });
  assertPngError(() => readPng(badTrnsLength), "ERR_PNG_TRNS");

  const trnsOnRgba = buildPng({
    width: 1,
    height: 1,
    bitDepth: 8,
    colorType: 6,
    trns: Buffer.from([0, 0, 0, 0, 0, 0]),
    raw: filteredRaw([Buffer.alloc(4)], 4, [0]),
  });
  assertPngError(() => readPng(trnsOnRgba), "ERR_PNG_TRNS", /color type 6/);

  const greyTrnsOutOfRange = buildPng({
    width: 1,
    height: 1,
    bitDepth: 4,
    colorType: 0,
    trns: Buffer.from([0, 16]),
    raw: filteredRaw([packSamples([0], 4)], 1, [0]),
  });
  assertPngError(() => readPng(greyTrnsOutOfRange), "ERR_PNG_TRNS");

  const rgbTrnsOutOfRange = buildPng({
    width: 1,
    height: 1,
    bitDepth: 8,
    colorType: 2,
    trns: Buffer.from([0, 1, 0, 2, 1, 0]),
    raw: filteredRaw([Buffer.from([0, 0, 0])], 3, [0]),
  });
  assertPngError(() => readPng(rgbTrnsOutOfRange), "ERR_PNG_TRNS");

  const paletteRaw = filteredRaw([Buffer.from([0])], 1, [0]);
  const zeroLengthTrns = buildPng({
    width: 1,
    height: 1,
    bitDepth: 8,
    colorType: 3,
    plte: palette,
    trns: Buffer.alloc(0),
    raw: paletteRaw,
  });
  assertPngError(() => readPng(zeroLengthTrns), "ERR_PNG_TRNS");

  const longPaletteTrns = buildPng({
    width: 1,
    height: 1,
    bitDepth: 8,
    colorType: 3,
    plte: palette,
    trns: Buffer.from([0, 0, 0]),
    raw: paletteRaw,
  });
  assertPngError(() => readPng(longPaletteTrns), "ERR_PNG_TRNS");

  const duplicatePlte = assemble(
    chunk("IHDR", ihdrData({ width: 1, height: 1, bitDepth: 8, colorType: 3 })),
    chunk("PLTE", palette),
    chunk("PLTE", palette),
    chunk("IDAT", deflateSync(paletteRaw)),
    chunk("IEND", Buffer.alloc(0)),
  );
  assertPngError(() => readPng(duplicatePlte), "ERR_PNG_PLTE", /duplicate PLTE/);

  const duplicateTrns = assemble(
    chunk("IHDR", ihdrData({ width: 1, height: 1, bitDepth: 8, colorType: 0 })),
    chunk("tRNS", Buffer.from([0, 0])),
    chunk("tRNS", Buffer.from([0, 0])),
    chunk("IDAT", deflateSync(filteredRaw([Buffer.from([0])], 1, [0]))),
    chunk("IEND", Buffer.alloc(0)),
  );
  assertPngError(() => readPng(duplicateTrns), "ERR_PNG_TRNS", /duplicate tRNS/);

  const trnsBeforePlte = assemble(
    chunk("IHDR", ihdrData({ width: 1, height: 1, bitDepth: 8, colorType: 3 })),
    chunk("tRNS", Buffer.from([0])),
    chunk("PLTE", palette),
    chunk("IDAT", deflateSync(paletteRaw)),
    chunk("IEND", Buffer.alloc(0)),
  );
  assertPngError(() => readPng(trnsBeforePlte), "ERR_PNG_ORDER", /tRNS chunk must follow PLTE/);

  const rgbRaw = filteredRaw([Buffer.from([1, 2, 3])], 3, [0]);
  const trnsBeforeOptionalPlte = assemble(
    chunk("IHDR", ihdrData({ width: 1, height: 1, bitDepth: 8, colorType: 2 })),
    chunk("tRNS", Buffer.from([0, 1, 0, 2, 0, 3])),
    chunk("PLTE", Buffer.from([10, 20, 30])),
    chunk("IDAT", deflateSync(rgbRaw)),
    chunk("IEND", Buffer.alloc(0)),
  );
  assertPngError(() => readPng(trnsBeforeOptionalPlte), "ERR_PNG_ORDER", /PLTE chunk must precede tRNS/);
});

test("guards zlib inflate against extra data, trailing junk, corruption and bombs", () => {
  const width = 1;
  const height = 1;
  const raw = filteredRaw([Buffer.alloc(4)], 4, [0]);
  const compressed = deflateSync(raw);

  const extraScanline = buildPng({
    width,
    height,
    bitDepth: 8,
    colorType: 6,
    idatParts: [deflateSync(Buffer.concat([raw, filteredRaw([Buffer.alloc(4)], 4, [0])]))],
  });
  assertPngError(() => readPng(extraScanline), "ERR_PNG_IDAT", /extra PNG pixel data/);

  const zipBomb = buildPng({
    width,
    height,
    bitDepth: 8,
    colorType: 6,
    idatParts: [deflateSync(Buffer.alloc(2_000_000))],
  });
  assertPngError(() => readPng(zipBomb), "ERR_PNG_IDAT", /extra PNG pixel data/);

  const trailingJunk = buildPng({
    width,
    height,
    bitDepth: 8,
    colorType: 6,
    idatParts: [Buffer.concat([compressed, Buffer.from("junk")])],
  });
  assertPngError(() => readPng(trailingJunk), "ERR_PNG_IDAT", /extra data in PNG IDAT stream/);

  const concatenatedStreams = buildPng({
    width,
    height,
    bitDepth: 8,
    colorType: 6,
    idatParts: [Buffer.concat([compressed, compressed])],
  });
  assertPngError(
    () => readPng(concatenatedStreams),
    "ERR_PNG_IDAT",
    /extra data in PNG IDAT stream/,
  );

  const corruptZlib = buildPng({
    width,
    height,
    bitDepth: 8,
    colorType: 6,
    idatParts: [Buffer.from([0x78, 0x9c, 0xff, 0xff])],
  });
  assertPngError(() => readPng(corruptZlib), "ERR_PNG_ZLIB", /corrupt PNG compressed data/);

  const truncatedZlib = buildPng({
    width,
    height,
    bitDepth: 8,
    colorType: 6,
    idatParts: [compressed.subarray(0, 3)],
  });
  assertPngError(() => readPng(truncatedZlib), "ERR_PNG_TRUNCATED", /truncated PNG pixel data/);

  const shortRaw = buildPng({
    width,
    height,
    bitDepth: 8,
    colorType: 6,
    idatParts: [deflateSync(Buffer.from([0, 0, 0, 0]))],
  });
  assertPngError(() => readPng(shortRaw), "ERR_PNG_TRUNCATED", /truncated PNG pixel data/);

  const badFilter = buildPng({
    width,
    height,
    bitDepth: 8,
    colorType: 6,
    idatParts: [deflateSync(Buffer.from([5, 0, 0, 0, 0]))],
  });
  assertPngError(() => readPng(badFilter), "ERR_PNG_FILTER", /filter type: 5/);
});

test("readPngPixel matches readPng across formats, filters and fixtures", () => {
  const width = 4;
  const height = 5;
  const filters = [0, 1, 2, 3, 4];
  const cases = [];

  for (const bitDepth of [1, 2, 4, 8, 16]) {
    const maximum = (1 << bitDepth) - 1;
    const rows = Array.from({ length: height }, (_, y) => {
      if (bitDepth < 8) {
        return packSamples(
          Array.from({ length: width }, (_, x) => (x + y) % (maximum + 1)),
          bitDepth,
        );
      }
      if (bitDepth === 8) {
        return Buffer.from(Array.from({ length: width }, (_, x) => (x * 47 + y * 29 + 3) & 0xff));
      }
      return wideRow(
        Array.from(
          { length: width },
          (_, x) =>
            ((((x * 47 + y * 29 + 3) & 0xff) << 8) | ((x * 7 + y * 11) & 0xff)) & 0xffff,
        ),
      );
    });
    const bytesPerPixel = Math.max(1, Math.ceil(bitDepth / 8));
    cases.push([
      `grey${bitDepth}`,
      buildPng({
        width,
        height,
        bitDepth,
        colorType: 0,
        raw: filteredRaw(rows, bytesPerPixel, filters),
      }),
    ]);
    if (bitDepth === 8) {
      cases.push([
        "grey8-trns",
        buildPng({
          width,
          height,
          bitDepth,
          colorType: 0,
          trns: Buffer.from([0, rows[0][0]]),
          raw: filteredRaw(rows, 1, filters),
        }),
      ]);
    } else if (bitDepth === 16) {
      cases.push([
        "grey16-trns",
        buildPng({
          width,
          height,
          bitDepth,
          colorType: 0,
          trns: rows[0].subarray(0, 2),
          raw: filteredRaw(rows, 2, filters),
        }),
      ]);
    }
  }

  for (const bitDepth of [8, 16]) {
    const bytesPerPixel = bitDepth === 8 ? 3 : 6;
    const rows = Array.from({ length: height }, (_, y) => {
      if (bitDepth === 8) {
        return Buffer.from(
          Array.from({ length: width * 3 }, (_, index) => (index * 53 + y * 71 + 5) & 0xff),
        );
      }
      return wideRow(
        Array.from(
          { length: width * 3 },
          (_, index) =>
            ((((index * 13 + y * 17 + 1) & 0xff) << 8) | ((index * 3 + y * 5) & 0xff)) & 0xffff,
        ),
      );
    });
    const raw = filteredRaw(rows, bytesPerPixel, filters);
    cases.push([`rgb${bitDepth}`, buildPng({ width, height, bitDepth, colorType: 2, raw })]);
    const trns =
      bitDepth === 8
        ? Buffer.from([0, rows[0][0], 0, rows[0][1], 0, rows[0][2]])
        : rows[0].subarray(0, 6);
    cases.push([
      `rgb${bitDepth}-trns`,
      buildPng({ width, height, bitDepth, colorType: 2, trns, raw }),
    ]);

    const channels = 4;
    const rgbaRows = Array.from({ length: height }, (_, y) => {
      if (bitDepth === 8) {
        return Buffer.from(
          Array.from({ length: width * channels }, (_, index) => (index * 41 + y * 37 + 9) & 0xff),
        );
      }
      return wideRow(
        Array.from(
          { length: width * channels },
          (_, index) =>
            ((((index * 19 + y * 23 + 7) & 0xff) << 8) | ((index * 5 + y * 13) & 0xff)) & 0xffff,
        ),
      );
    });
    cases.push([
      `rgba${bitDepth}`,
      buildPng({
        width,
        height,
        bitDepth,
        colorType: 6,
        raw: filteredRaw(rgbaRows, bytesPerPixel, filters),
      }),
    ]);

    const alphaChannels = 2;
    const alphaBytesPerPixel = alphaChannels * (bitDepth / 8);
    const alphaRows = Array.from({ length: height }, (_, y) => {
      if (bitDepth === 8) {
        return Buffer.from(
          Array.from(
            { length: width * alphaChannels },
            (_, index) => (index * 31 + y * 43 + 11) & 0xff,
          ),
        );
      }
      return wideRow(
        Array.from(
          { length: width * alphaChannels },
          (_, index) =>
            ((((index * 23 + y * 29 + 3) & 0xff) << 8) | ((index * 7 + y * 17) & 0xff)) & 0xffff,
        ),
      );
    });
    cases.push([
      `grey-alpha${bitDepth}`,
      buildPng({
        width,
        height,
        bitDepth,
        colorType: 4,
        raw: filteredRaw(alphaRows, alphaBytesPerPixel, filters),
      }),
    ]);
  }

  for (const bitDepth of [1, 2, 4, 8]) {
    const entries = Math.min(1 << bitDepth, 4);
    const palette = Buffer.from(
      Array.from({ length: entries * 3 }, (_, index) => (index * 37 + 11) & 0xff),
    );
    const trns = Buffer.from(Array.from({ length: entries }, (_, index) => (index * 90) & 0xff));
    const rows = Array.from({ length: height }, (_, y) => {
      const indices = Array.from({ length: width }, (_, x) => (x + y) % entries);
      return bitDepth === 8 ? Buffer.from(indices) : packSamples(indices, bitDepth);
    });
    cases.push([
      `palette${bitDepth}`,
      buildPng({
        width,
        height,
        bitDepth,
        colorType: 3,
        plte: palette,
        trns,
        raw: filteredRaw(rows, 1, filters),
      }),
    ]);
  }

  for (const [name, png] of cases) {
    const image = readPng(png);
    for (let y = 0; y < image.height; y += 1) {
      for (let x = 0; x < image.width; x += 1) {
        assert.deepEqual(
          readPngPixel(png, x, y),
          { width: image.width, height: image.height, rgba: pixelAt(image, x, y) },
          `${name} pixel ${x},${y}`,
        );
      }
    }
  }

  const COMMITTED_PNGS = [
    "../../../app/src/main/assets/rosebuttonxxt/sample.png",
    "../../../app/src/main/assets/rosebuttonxxt/icons/icon32.png",
    "../../../fixtures/image/small-rgba.png",
    "../../../fixtures/image/small-rgb16.png",
    "../../../fixtures/image/small-palette-trns.png",
  ];
  for (const relative of COMMITTED_PNGS) {
    const bytes = readFileSync(new URL(relative, import.meta.url));
    const image = readPng(bytes);
    const points = [
      [0, 0],
      [image.width - 1, 0],
      [0, image.height - 1],
      [image.width - 1, image.height - 1],
      [image.width >> 1, image.height >> 1],
    ];
    for (const [x, y] of points) {
      assert.deepEqual(
        readPngPixel(bytes, x, y),
        { width: image.width, height: image.height, rgba: pixelAt(image, x, y) },
        `${relative} pixel ${x},${y}`,
      );
    }
  }
});

test("readPngPixel rejects invalid coordinates and keeps strict validation semantics", () => {
  const width = 2;
  const height = 2;
  const rows = [Buffer.alloc(8, 1), Buffer.alloc(8, 2)];
  const valid = buildPng({
    width,
    height,
    bitDepth: 8,
    colorType: 6,
    raw: filteredRaw(rows, 4, [0, 1]),
  });
  for (const [x, y] of [
    [-1, 0],
    [0, -1],
    [width, 0],
    [0, height],
    [200, 0],
    [0.5, 0],
    [0, 1.5],
    [NaN, 0],
    [0, Infinity],
    ["0", 0],
    [null, 0],
    [undefined, undefined],
  ]) {
    assertPngError(() => readPngPixel(valid, x, y), "ERR_PNG_COORDS", /invalid PNG pixel coordinates/);
  }

  const interlaced = buildPng({
    width: 1,
    height: 1,
    bitDepth: 8,
    colorType: 6,
    interlace: 1,
    raw: filteredRaw([Buffer.alloc(4)], 4, [0]),
  });
  assertPngError(() => readPngPixel(interlaced, 0, 0), "ERR_PNG_INTERLACE", /interlaced/);
  assertPngError(() => readPngPixel(Buffer.alloc(0), 0, 0), "ERR_PNG_SIGNATURE", /not a PNG/);
  assertPngError(() => readPngPixel(valid.subarray(0, 20), 0, 0), "ERR_PNG_TRUNCATED");

  const badCrc = Buffer.from(valid);
  badCrc[badCrc.length - 1] ^= 0xff;
  assertPngError(() => readPngPixel(badCrc, 0, 0), "ERR_PNG_CRC", /CRC mismatch/);

  // Strict decoder semantics: a bad CRC on an ignored ancillary chunk is rejected.
  const badAncillaryCrc = buildPng({
    width,
    height,
    bitDepth: 8,
    colorType: 6,
    raw: filteredRaw(rows, 4, [0, 1]),
    beforeIdat: [{ type: "tEXt", data: Buffer.from("x"), crc: 0 }],
  });
  assertPngError(() => readPngPixel(badAncillaryCrc, 0, 0), "ERR_PNG_CRC", /tEXt/);

  const noIend = valid.subarray(0, valid.length - 12);
  assertPngError(() => readPngPixel(noIend, 0, 0), "ERR_PNG_NO_IEND");

  const trailing = Buffer.concat([valid, Buffer.from([0])]);
  assertPngError(() => readPngPixel(trailing, 0, 0), "ERR_PNG_TRAILING");

  const badFilterLater = buildPng({
    width: 1,
    height: 2,
    bitDepth: 8,
    colorType: 6,
    idatParts: [deflateSync(Buffer.from([0, 1, 2, 3, 4, 5, 0, 0, 0, 0]))],
  });
  assertPngError(() => readPngPixel(badFilterLater, 0, 0), "ERR_PNG_FILTER", /filter type: 5/);

  const palette = Buffer.from([1, 2, 3]);
  const badPaletteLater = buildPng({
    width: 2,
    height: 2,
    bitDepth: 8,
    colorType: 3,
    plte: palette,
    idatParts: [deflateSync(Buffer.from([0, 0, 0, 0, 0, 1]))],
  });
  assertPngError(() => readPngPixel(badPaletteLater, 0, 0), "ERR_PNG_PALETTE", /out of range/);

  const extraScanline = buildPng({
    width: 1,
    height: 1,
    bitDepth: 8,
    colorType: 6,
    idatParts: [deflateSync(Buffer.from([0, 1, 2, 3, 4, 0, 0, 0, 0]))],
  });
  assertPngError(() => readPngPixel(extraScanline, 0, 0), "ERR_PNG_IDAT", /extra PNG pixel data/);

  const emptyPaletteTrns = buildPng({
    width: 1,
    height: 1,
    bitDepth: 8,
    colorType: 3,
    plte: palette,
    trns: Buffer.alloc(0),
    idatParts: [deflateSync(Buffer.from([0, 0]))],
  });
  assertPngError(() => readPngPixel(emptyPaletteTrns, 0, 0), "ERR_PNG_TRNS");
});
