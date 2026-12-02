// Kitten in a Teacup — a chibi kitten sitting inside an oversized pastel teacup.
// Hand-rolled software renderer + PNG writer on node:zlib / node:fs only.
import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const IMG_W = 800;
const IMG_H = 800;

// Seeded PRNG so every run paints the exact same picture.
function makeRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state |= 0; state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = makeRng(20261202);

// RGBA framebuffer, row-major.
const fb = new Uint8Array(IMG_W * IMG_H * 4);

type Col = [number, number, number, number];

function putPx(x: number, y: number, c: Col) {
  if (x < 0 || y < 0 || x >= IMG_W || y >= IMG_H) return;
  const o = (y * IMG_W + x) * 4;
  const a = c[3] / 255;
  fb[o] = Math.round(c[0] * a + fb[o] * (1 - a));
  fb[o + 1] = Math.round(c[1] * a + fb[o + 1] * (1 - a));
  fb[o + 2] = Math.round(c[2] * a + fb[o + 2] * (1 - a));
  fb[o + 3] = 255;
}
function sstep(edge0: number, edge1: number, v: number) {
  const t = Math.min(1, Math.max(0, (v - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}
// Anti-aliased ellipse; rot is in radians, soft widens the feathered rim.
function softEllipse(cx: number, cy: number, rx: number, ry: number, rot: number, c: Col, soft = 2.5) {
  const reach = Math.max(rx, ry) + soft + 2;
  const cosR = Math.cos(-rot), sinR = Math.sin(-rot);
  for (let y = Math.floor(cy - reach); y <= cy + reach; y++) {
    for (let x = Math.floor(cx - reach); x <= cx + reach; x++) {
      const dx = x - cx, dy = y - cy;
      const lx = dx * cosR - dy * sinR;
      const ly = dx * sinR + dy * cosR;
      const dist = Math.sqrt((lx / rx) ** 2 + (ly / ry) ** 2);
      const cover = 1 - sstep(1 - soft / Math.max(rx, ry), 1 + soft / Math.max(rx, ry), dist);
      if (cover > 0) putPx(x, y, [c[0], c[1], c[2], Math.round(c[3] * cover)]);
    }
  }
}
function disc(cx: number, cy: number, r: number, c: Col, soft = 2) {
  softEllipse(cx, cy, r, r, 0, c, soft);
}
function roundRect(x0: number, y0: number, x1: number, y1: number, rad: number, c: Col, soft = 2) {
  for (let y = Math.floor(y0 - soft - 1); y <= y1 + soft + 1; y++) {
    for (let x = Math.floor(x0 - soft - 1); x <= x1 + soft + 1; x++) {
      const qx = Math.max(x0 + rad - x, 0, x - (x1 - rad));
      const qy = Math.max(y0 + rad - y, 0, y - (y1 - rad));
      const dist = Math.sqrt(qx * qx + qy * qy);
      const inside = x >= x0 && x <= x1 && y >= y0 && y <= y1;
      const cover = inside ? 1 - sstep(rad - soft, rad + soft, dist) : 0;
      if (cover > 0) putPx(x, y, [c[0], c[1], c[2], Math.round(c[3] * cover)]);
    }
  }
}
// Triangle with feathered edges, used for the ears.
function triangle(pts: [number, number][], c: Col, soft = 2) {
  const minX = Math.floor(Math.min(...pts.map((q) => q[0])) - soft - 2);
  const maxX = Math.ceil(Math.max(...pts.map((q) => q[0])) + soft + 2);
  const minY = Math.floor(Math.min(...pts.map((q) => q[1])) - soft - 2);
  const maxY = Math.ceil(Math.max(...pts.map((q) => q[1])) + soft + 2);
  const segDist = (x: number, y: number, ax: number, ay: number, bx: number, by: number) => {
    const dx = bx - ax, dy = by - ay;
    const t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(x - (ax + dx * t), y - (ay + dy * t));
  };
  const side = (x: number, y: number, ax: number, ay: number, bx: number, by: number) =>
    (x - bx) * (ay - by) - (ax - bx) * (y - by);
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const s1 = side(x, y, pts[0][0], pts[0][1], pts[1][0], pts[1][1]);
      const s2 = side(x, y, pts[1][0], pts[1][1], pts[2][0], pts[2][1]);
      const s3 = side(x, y, pts[2][0], pts[2][1], pts[0][0], pts[0][1]);
      const inside = !((s1 < 0 || s2 < 0 || s3 < 0) && (s1 > 0 || s2 > 0 || s3 > 0));
      if (!inside) continue;
      const edge = Math.min(
        segDist(x, y, pts[0][0], pts[0][1], pts[1][0], pts[1][1]),
        segDist(x, y, pts[1][0], pts[1][1], pts[2][0], pts[2][1]),
        segDist(x, y, pts[2][0], pts[2][1], pts[0][0], pts[0][1]),
      );
      const cover = sstep(0, soft, edge);
      if (cover > 0) putPx(x, y, [c[0], c[1], c[2], Math.round(c[3] * cover)]);
    }
  }
}
function stroke(x0: number, y0: number, x1: number, y1: number, w: number, c: Col) {
  const len = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.max(2, Math.floor(len));
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    disc(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, w / 2, c, 1.2);
  }
}
function drawHeart(cx: number, cy: number, s: number, c: Col) {
  disc(cx - s * 0.32, cy - s * 0.18, s * 0.34, c, 1.5);
  disc(cx + s * 0.32, cy - s * 0.18, s * 0.34, c, 1.5);
  triangle([[cx - s * 0.62, cy - s * 0.05], [cx + s * 0.62, cy - s * 0.05], [cx, cy + s * 0.75]], c, 1.5);
}
function drawFlower(cx: number, cy: number, s: number, petal: Col, centre: Col) {
  for (let i = 0; i < 5; i++) {
    const ang = (i / 5) * Math.PI * 2 - Math.PI / 2;
    disc(cx + Math.cos(ang) * s * 0.55, cy + Math.sin(ang) * s * 0.55, s * 0.42, petal, 1.5);
  }
  disc(cx, cy, s * 0.34, centre, 1.5);
}

// Colour palette.
const FUR_CREAM: Col = [252, 240, 222, 255];
const FUR_SHADE: Col = [244, 222, 192, 255];
const FUR_WHITE: Col = [255, 252, 246, 255];
const TABBY_SOFT: Col = [238, 176, 110, 255];
const TABBY_DEEP: Col = [224, 150, 82, 255];
const PINK_MID: Col = [255, 150, 168, 255];
const PINK_DEEP: Col = [240, 110, 138, 255];
const PINK_PALE: Col = [255, 196, 206, 255];
const BLUSH_COL: Col = [255, 168, 168, 125];
const INK: Col = [56, 40, 36, 255];
const CUP_MAIN: Col = [255, 183, 197, 255];
const CUP_DEEP: Col = [240, 145, 165, 255];
const CUP_PALE: Col = [255, 214, 222, 255];
const GOLD_TRIM: Col = [250, 205, 110, 255];
const TEA_COL: Col = [214, 158, 102, 255];

// Backdrop: vertical pastel wash, a warm radial glow, scattered bokeh discs.
for (let y = 0; y < IMG_H; y++) {
  const t = y / IMG_H;
  const r = Math.round(255 * (1 - t) + 255 * t);
  const g = Math.round(240 * (1 - t) + 222 * t);
  const b = Math.round(226 * (1 - t) + 208 * t);
  for (let x = 0; x < IMG_W; x++) {
    const o = (y * IMG_W + x) * 4;
    fb[o] = r; fb[o + 1] = g; fb[o + 2] = b; fb[o + 3] = 255;
  }
}
for (let y = 0; y < IMG_H; y++) {
  for (let x = 0; x < IMG_W; x++) {
    const d = Math.hypot(x - 400, y - 380) / 420;
    const glow = Math.max(0, 1 - d) * 34;
    const o = (y * IMG_W + x) * 4;
    fb[o] = Math.min(255, fb[o] + glow);
    fb[o + 1] = Math.min(255, fb[o + 1] + glow * 0.9);
    fb[o + 2] = Math.min(255, fb[o + 2] + glow * 0.55);
  }
}
for (let k = 0; k < 22; k++) {
  const bx = rng() * IMG_W, by = rng() * IMG_H * 0.72, br = 10 + rng() * 38;
  disc(bx, by, br, [255, 255, 255, 24], 10);
}
disc(118, 104, 40, [255, 216, 160, 65], 12);
disc(688, 118, 30, [255, 255, 255, 55], 10);

// Soft shadow pooled under the saucer.
softEllipse(400, 736, 262, 32, 0, [170, 125, 105, 85], 14);

// Striped tail curling around the right side of the cup, drawn first.
for (let s = 0; s <= 40; s++) {
  const t = s / 40;
  const ang = -0.4 + t * 2.1;
  const tx = 618 + Math.cos(ang) * 66;
  const ty = 668 + Math.sin(ang) * 44;
  disc(tx, ty, 26 - t * 6, FUR_CREAM, 2.5);
}
for (let s = 6; s <= 34; s += 7) {
  const t = s / 40;
  const ang = -0.4 + t * 2.1;
  const tx = 618 + Math.cos(ang) * 66;
  const ty = 668 + Math.sin(ang) * 44;
  disc(tx, ty, 20 - t * 5, [238, 176, 110, 120], 3);
}
disc(618 + Math.cos(1.7) * 66, 668 + Math.sin(1.7) * 44, 19, TABBY_SOFT, 2.5);

// Ears sit behind the head; a deeper fur tone keeps them readable.
triangle([[238, 276], [298, 108], [398, 206]], FUR_SHADE, 2.5);
triangle([[562, 276], [502, 108], [402, 206]], FUR_SHADE, 2.5);
triangle([[266, 248], [304, 148], [366, 210]], PINK_PALE, 2);
triangle([[534, 248], [496, 148], [434, 210]], PINK_PALE, 2);

// Oversized chibi head with cheek fluff and gentle side shading.
disc(400, 368, 197, [242, 216, 182, 255], 4);
disc(400, 368, 192, FUR_CREAM, 3);
softEllipse(232, 430, 62, 96, 0.35, FUR_CREAM, 6);
softEllipse(568, 430, 62, 96, -0.35, FUR_CREAM, 6);
softEllipse(262, 420, 62, 120, 0.2, [244, 222, 192, 110], 16);
softEllipse(538, 420, 62, 120, -0.2, [244, 222, 192, 110], 16);
// Faint tabby stripes across the forehead.
softEllipse(400, 216, 13, 34, 0, [238, 176, 110, 170], 6);
softEllipse(362, 224, 11, 28, -0.25, [238, 176, 110, 150], 6);
softEllipse(438, 224, 11, 28, 0.25, [238, 176, 110, 150], 6);
// Little tuft of fur on top.
softEllipse(382, 182, 22, 16, -0.5, FUR_CREAM, 3);
softEllipse(406, 174, 24, 18, 0.05, FUR_CREAM, 3);
softEllipse(428, 184, 20, 15, 0.5, FUR_CREAM, 3);

// Pale muzzle, tiny nose, and a small cat mouth.
softEllipse(400, 466, 106, 70, 0, FUR_WHITE, 4);
softEllipse(400, 436, 17, 12, 0, PINK_DEEP, 1.5);
softEllipse(394, 432, 5, 3.5, -0.4, [255, 255, 255, 210], 1);
stroke(400, 448, 400, 458, 4.5, INK);
stroke(400, 458, 378, 468, 4.5, INK);
stroke(400, 458, 422, 468, 4.5, INK);

// Big glossy eyes with warm brown irises and catchlights.
for (const eyeX of [316, 484]) {
  softEllipse(eyeX, 362, 40, 52, 0, [120, 74, 44, 255], 2);
  softEllipse(eyeX, 364, 35, 47, 0, INK, 2);
  disc(eyeX - 12, 340, 13, [255, 255, 255, 255], 1.2);
  disc(eyeX + 13, 380, 6.5, [255, 255, 255, 220], 1.2);
  disc(eyeX + 5, 352, 3.5, [255, 255, 255, 180], 1);
  stroke(eyeX - 34, 322, eyeX + 34, 316, 6, INK);
}
// Soft happy brows.
stroke(290, 300, 316, 294, 6, TABBY_DEEP);
stroke(316, 294, 344, 298, 6, TABBY_DEEP);
stroke(510, 300, 484, 294, 6, TABBY_DEEP);
stroke(484, 294, 456, 298, 6, TABBY_DEEP);
// Rosy cheeks.
softEllipse(268, 444, 44, 25, 0, BLUSH_COL, 10);
softEllipse(532, 444, 44, 25, 0, BLUSH_COL, 10);
// Whiskers fanning out from the muzzle.
for (const [x0, y0, x1, y1] of [
  [306, 446, 196, 428], [308, 462, 202, 462], [310, 478, 214, 494],
  [494, 446, 604, 428], [492, 462, 598, 462], [490, 478, 586, 494],
] as [number, number, number, number][]) {
  stroke(x0, y0, x1, y1, 3.2, [214, 180, 150, 200]);
}

// One small flower tucked beside the left ear.
drawFlower(272, 212, 26, [255, 183, 197, 255], GOLD_TRIM);
disc(272, 212, 4, [240, 145, 165, 255], 1);

// The teacup in front, with the kitten sitting inside it.
softEllipse(400, 712, 252, 34, 0, CUP_PALE, 3);
softEllipse(400, 704, 252, 30, 0, CUP_MAIN, 3);
roundRect(196, 540, 604, 700, 70, CUP_MAIN, 3);
softEllipse(400, 700, 204, 26, 0, CUP_MAIN, 3);
softEllipse(400, 546, 200, 30, 0, TEA_COL, 3);
softEllipse(400, 544, 200, 28, 0, [230, 182, 126, 255], 3);
softEllipse(258, 624, 40, 74, 0.15, [240, 145, 165, 110], 14);
softEllipse(540, 624, 40, 74, -0.15, [240, 145, 165, 90], 14);
softEllipse(300, 600, 16, 52, 0.1, [255, 255, 255, 120], 8);
// Handle loop on the right side.
for (let s = 0; s <= 30; s++) {
  const t = s / 30;
  const ang = -Math.PI / 2 + t * Math.PI;
  disc(614 + Math.cos(ang) * 34, 622 + Math.sin(ang) * 52, 13, CUP_MAIN, 2);
}
for (let s = 0; s <= 30; s++) {
  const t = s / 30;
  const ang = -Math.PI / 2 + t * Math.PI;
  disc(614 + Math.cos(ang) * 34, 622 + Math.sin(ang) * 52, 7, CUP_PALE, 2);
}
// Gilded rim and a white heart emblem on the cup.
softEllipse(400, 542, 204, 32, 0, [250, 205, 110, 255], 2);
softEllipse(400, 544, 196, 28, 0, TEA_COL, 2);
drawHeart(400, 634, 30, [255, 255, 255, 235]);

// Front paws draped over the rim of the cup.
for (const pawX of [288, 512]) {
  softEllipse(pawX, 552, 54, 40, 0, FUR_CREAM, 3);
  softEllipse(pawX, 566, 32, 19, 0, FUR_SHADE, 4);
  for (const off of [-24, 0, 24]) stroke(pawX + off, 528, pawX + off, 548, 4, [224, 184, 142, 255]);
  disc(pawX, 566, 8, [255, 196, 206, 220], 1.5);
}

// Two tiny hearts floating nearby, kept subtle.
drawHeart(128, 322, 24, [255, 150, 168, 170]);
drawHeart(676, 348, 18, [255, 170, 120, 160]);

// Minimal PNG encoder: signature, IHDR, one deflated IDAT, IEND.
const crcTable = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c;
}
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
function buildPNG(): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(IMG_W, 0);
  ihdr.writeUInt32BE(IMG_H, 4);
  ihdr[8] = 8; // 8 bits per channel
  ihdr[9] = 6; // colour type RGBA
  const raw = Buffer.alloc(IMG_H * (1 + IMG_W * 4));
  for (let y = 0; y < IMG_H; y++) {
    raw[y * (1 + IMG_W * 4)] = 0; // filter type: none
    Buffer.from(fb.buffer, y * IMG_W * 4, IMG_W * 4).copy(raw, y * (1 + IMG_W * 4) + 1);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", idat), pngChunk("IEND", Buffer.alloc(0))]);
}

const destPath = process.env.OUTPUT_PATH ?? "/output/entry.png";
mkdirSync(dirname(destPath), { recursive: true });
writeFileSync(destPath, buildPNG());
console.log(`wrote ${destPath} (${IMG_W}x${IMG_H})`);
