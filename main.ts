// Cutest Kitten Picture Showdown — chibi kitten sitting in a big teacup.
// Pure stdlib: own rasterizer + manual PNG encoder (node:zlib + CRC32).
import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const W = 800;
const H = 800;

// ---------- deterministic PRNG ----------
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261202);

// ---------- framebuffer ----------
const px = new Uint8Array(W * H * 4);

type RGBA = [number, number, number, number];

function blend(x: number, y: number, c: RGBA) {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 4;
  const a = c[3] / 255;
  px[i] = Math.round(c[0] * a + px[i] * (1 - a));
  px[i + 1] = Math.round(c[1] * a + px[i + 1] * (1 - a));
  px[i + 2] = Math.round(c[2] * a + px[i + 2] * (1 - a));
  px[i + 3] = 255;
}
function smoothstep(e0: number, e1: number, v: number) {
  const t = Math.min(1, Math.max(0, (v - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}
// soft ellipse (cx,cy,rx,ry), rot in radians
function ellipse(cx: number, cy: number, rx: number, ry: number, rot: number, c: RGBA, soft = 2.5) {
  const R = Math.max(rx, ry) + soft + 2;
  const cos = Math.cos(-rot), sin = Math.sin(-rot);
  for (let y = Math.floor(cy - R); y <= cy + R; y++) {
    for (let x = Math.floor(cx - R); x <= cx + R; x++) {
      const dx = x - cx, dy = y - cy;
      const lx = dx * cos - dy * sin;
      const ly = dx * sin + dy * cos;
      const d = Math.sqrt((lx / rx) ** 2 + (ly / ry) ** 2);
      const cov = 1 - smoothstep(1 - soft / Math.max(rx, ry), 1 + soft / Math.max(rx, ry), d);
      if (cov > 0) blend(x, y, [c[0], c[1], c[2], Math.round(c[3] * cov)]);
    }
  }
}
function circle(cx: number, cy: number, r: number, c: RGBA, soft = 2) {
  ellipse(cx, cy, r, r, 0, c, soft);
}
function roundedRect(x0: number, y0: number, x1: number, y1: number, rad: number, c: RGBA, soft = 2) {
  for (let y = Math.floor(y0 - soft - 1); y <= y1 + soft + 1; y++) {
    for (let x = Math.floor(x0 - soft - 1); x <= x1 + soft + 1; x++) {
      const qx = Math.max(x0 + rad - x, 0, x - (x1 - rad));
      const qy = Math.max(y0 + rad - y, 0, y - (y1 - rad));
      const d = Math.sqrt(qx * qx + qy * qy);
      const inside = x >= x0 && x <= x1 && y >= y0 && y <= y1;
      const cov = inside ? 1 - smoothstep(rad - soft, rad + soft, d) : 0;
      if (cov > 0) blend(x, y, [c[0], c[1], c[2], Math.round(c[3] * cov)]);
    }
  }
}
// soft-edged triangle (for ears): coverage from distance to nearest edge
function tri(p: [number, number][], c: RGBA, soft = 2) {
  const minX = Math.floor(Math.min(...p.map((q) => q[0])) - soft - 2);
  const maxX = Math.ceil(Math.max(...p.map((q) => q[0])) + soft + 2);
  const minY = Math.floor(Math.min(...p.map((q) => q[1])) - soft - 2);
  const maxY = Math.ceil(Math.max(...p.map((q) => q[1])) + soft + 2);
  const segDist = (x: number, y: number, ax: number, ay: number, bx: number, by: number) => {
    const dx = bx - ax, dy = by - ay;
    const t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(x - (ax + dx * t), y - (ay + dy * t));
  };
  const sign = (x: number, y: number, ax: number, ay: number, bx: number, by: number) =>
    (x - bx) * (ay - by) - (ax - bx) * (y - by);
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const d1 = sign(x, y, p[0][0], p[0][1], p[1][0], p[1][1]);
      const d2 = sign(x, y, p[1][0], p[1][1], p[2][0], p[2][1]);
      const d3 = sign(x, y, p[2][0], p[2][1], p[0][0], p[0][1]);
      const inside = !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
      if (!inside) continue;
      const edge = Math.min(
        segDist(x, y, p[0][0], p[0][1], p[1][0], p[1][1]),
        segDist(x, y, p[1][0], p[1][1], p[2][0], p[2][1]),
        segDist(x, y, p[2][0], p[2][1], p[0][0], p[0][1]),
      );
      const cov = smoothstep(0, soft, edge);
      if (cov > 0) blend(x, y, [c[0], c[1], c[2], Math.round(c[3] * cov)]);
    }
  }
}
function thickLine(x0: number, y0: number, x1: number, y1: number, w: number, c: RGBA) {
  const len = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.max(2, Math.floor(len));
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    circle(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, w / 2, c, 1.2);
  }
}
function heart(cx: number, cy: number, s: number, c: RGBA) {
  circle(cx - s * 0.32, cy - s * 0.18, s * 0.34, c, 1.5);
  circle(cx + s * 0.32, cy - s * 0.18, s * 0.34, c, 1.5);
  tri([[cx - s * 0.62, cy - s * 0.05], [cx + s * 0.62, cy - s * 0.05], [cx, cy + s * 0.75]], c, 1.5);
}
function flower(cx: number, cy: number, s: number, petal: RGBA, center: RGBA) {
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 - Math.PI / 2;
    circle(cx + Math.cos(a) * s * 0.55, cy + Math.sin(a) * s * 0.55, s * 0.42, petal, 1.5);
  }
  circle(cx, cy, s * 0.34, center, 1.5);
}

// ---------- palette ----------
const FUR: RGBA = [252, 240, 222, 255];        // warm cream fur
const FUR_SH: RGBA = [244, 222, 192, 255];     // fur shading
const FUR_WH: RGBA = [255, 252, 246, 255];     // white muzzle/chest
const TABBY: RGBA = [238, 176, 110, 255];      // soft orange tabby marks
const TABBY_D: RGBA = [224, 150, 82, 255];
const PINK: RGBA = [255, 150, 168, 255];
const PINK_D: RGBA = [240, 110, 138, 255];
const PINK_L: RGBA = [255, 196, 206, 255];
const BLUSH: RGBA = [255, 168, 168, 125];
const DARK: RGBA = [56, 40, 36, 255];
const CUP: RGBA = [255, 183, 197, 255];        // pastel pink cup
const CUP_D: RGBA = [240, 145, 165, 255];
const CUP_L: RGBA = [255, 214, 222, 255];
const GOLD: RGBA = [250, 205, 110, 255];
const TEA: RGBA = [214, 158, 102, 255];

// ---------- background: warm pastel gradient + radial glow + bokeh ----------
for (let y = 0; y < H; y++) {
  const t = y / H;
  const r = Math.round(255 * (1 - t) + 255 * t);
  const g = Math.round(240 * (1 - t) + 222 * t);
  const b = Math.round(226 * (1 - t) + 208 * t);
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = 255;
  }
}
// soft radial glow behind the kitten
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const d = Math.hypot(x - 400, y - 380) / 420;
    const glow = Math.max(0, 1 - d) * 34;
    const i = (y * W + x) * 4;
    px[i] = Math.min(255, px[i] + glow);
    px[i + 1] = Math.min(255, px[i + 1] + glow * 0.9);
    px[i + 2] = Math.min(255, px[i + 2] + glow * 0.55);
  }
}
for (let k = 0; k < 22; k++) {
  const bx = rand() * W, by = rand() * H * 0.72, br = 10 + rand() * 38;
  circle(bx, by, br, [255, 255, 255, 24], 10);
}
circle(118, 104, 40, [255, 216, 160, 65], 12);
circle(688, 118, 30, [255, 255, 255, 55], 10);

// ground shadow
ellipse(400, 736, 262, 32, 0, [170, 125, 105, 85], 14);

// ---------- tail curling beside the cup (behind everything) ----------
for (let s = 0; s <= 40; s++) {
  const t = s / 40;
  const a = -0.4 + t * 2.1;
  const tx = 618 + Math.cos(a) * 66;
  const ty = 668 + Math.sin(a) * 44;
  circle(tx, ty, 26 - t * 6, FUR, 2.5);
}
for (let s = 6; s <= 34; s += 7) {
  const t = s / 40;
  const a = -0.4 + t * 2.1;
  const tx = 618 + Math.cos(a) * 66;
  const ty = 668 + Math.sin(a) * 44;
  circle(tx, ty, 20 - t * 5, [238, 176, 110, 120], 3);
}
circle(618 + Math.cos(1.7) * 66, 668 + Math.sin(1.7) * 44, 19, TABBY, 2.5);

// ---------- ears (behind head, deeper tone so they read against the bg) ----------
tri([[238, 276], [298, 108], [398, 206]], FUR_SH, 2.5);
tri([[562, 276], [502, 108], [402, 206]], FUR_SH, 2.5);
tri([[266, 248], [304, 148], [366, 210]], PINK_L, 2);
tri([[534, 248], [496, 148], [434, 210]], PINK_L, 2);

// ---------- head (big chibi, slight tilt feel via asymmetric cheeks) ----------
// soft warm rim so the cream head reads against the pale background
circle(400, 368, 197, [242, 216, 182, 255], 4);
circle(400, 368, 192, FUR, 3);
// cheek fluff
ellipse(232, 430, 62, 96, 0.35, FUR, 6);
ellipse(568, 430, 62, 96, -0.35, FUR, 6);
// soft side shading
ellipse(262, 420, 62, 120, 0.2, [244, 222, 192, 110], 16);
ellipse(538, 420, 62, 120, -0.2, [244, 222, 192, 110], 16);
// forehead tabby stripes (soft, subtle)
ellipse(400, 216, 13, 34, 0, [238, 176, 110, 170], 6);
ellipse(362, 224, 11, 28, -0.25, [238, 176, 110, 150], 6);
ellipse(438, 224, 11, 28, 0.25, [238, 176, 110, 150], 6);
// head tuft
ellipse(382, 182, 22, 16, -0.5, FUR, 3);
ellipse(406, 174, 24, 18, 0.05, FUR, 3);
ellipse(428, 184, 20, 15, 0.5, FUR, 3);

// muzzle (white, soft)
ellipse(400, 466, 106, 70, 0, FUR_WH, 4);
// tiny pink nose
ellipse(400, 436, 17, 12, 0, PINK_D, 1.5);
ellipse(394, 432, 5, 3.5, -0.4, [255, 255, 255, 210], 1);
// small "ω" mouth
thickLine(400, 448, 400, 458, 4.5, DARK);
thickLine(400, 458, 378, 468, 4.5, DARK);
thickLine(400, 458, 422, 468, 4.5, DARK);

// eyes: huge, glossy, warm brown iris
for (const ex of [316, 484]) {
  ellipse(ex, 362, 40, 52, 0, [120, 74, 44, 255], 2);
  ellipse(ex, 364, 35, 47, 0, DARK, 2);
  circle(ex - 12, 340, 13, [255, 255, 255, 255], 1.2);
  circle(ex + 13, 380, 6.5, [255, 255, 255, 220], 1.2);
  circle(ex + 5, 352, 3.5, [255, 255, 255, 180], 1);
  // upper lash line
  thickLine(ex - 34, 322, ex + 34, 316, 6, DARK);
}
// gentle happy brows (shallow arcs, outer ends lifted)
thickLine(290, 300, 316, 294, 6, TABBY_D);
thickLine(316, 294, 344, 298, 6, TABBY_D);
thickLine(510, 300, 484, 294, 6, TABBY_D);
thickLine(484, 294, 456, 298, 6, TABBY_D);
// blush
ellipse(268, 444, 44, 25, 0, BLUSH, 10);
ellipse(532, 444, 44, 25, 0, BLUSH, 10);
// whiskers
for (const [x0, y0, x1, y1] of [
  [306, 446, 196, 428], [308, 462, 202, 462], [310, 478, 214, 494],
  [494, 446, 604, 428], [492, 462, 598, 462], [490, 478, 586, 494],
] as [number, number, number, number][]) {
  thickLine(x0, y0, x1, y1, 3.2, [214, 180, 150, 200]);
}

// little flower tucked by the left ear (the one fresh touch)
flower(272, 212, 26, [255, 183, 197, 255], GOLD);
circle(272, 212, 4, [240, 145, 165, 255], 1);

// ---------- teacup (front, kitten sits inside) ----------
// saucer
ellipse(400, 712, 252, 34, 0, CUP_L, 3);
ellipse(400, 704, 252, 30, 0, CUP, 3);
// cup body: rounded trapezoid via stacked ellipses + rect
roundedRect(196, 540, 604, 700, 70, CUP, 3);
ellipse(400, 700, 204, 26, 0, CUP, 3);
// tea surface visible at rim
ellipse(400, 546, 200, 30, 0, TEA, 3);
ellipse(400, 544, 200, 28, 0, [230, 182, 126, 255], 3);
// cup shading + highlight
ellipse(258, 624, 40, 74, 0.15, [240, 145, 165, 110], 14);
ellipse(540, 624, 40, 74, -0.15, [240, 145, 165, 90], 14);
ellipse(300, 600, 16, 52, 0.1, [255, 255, 255, 120], 8);
// handle on the right
for (let s = 0; s <= 30; s++) {
  const t = s / 30;
  const a = -Math.PI / 2 + t * Math.PI;
  circle(614 + Math.cos(a) * 34, 622 + Math.sin(a) * 52, 13, CUP, 2);
}
for (let s = 0; s <= 30; s++) {
  const t = s / 30;
  const a = -Math.PI / 2 + t * Math.PI;
  circle(614 + Math.cos(a) * 34, 622 + Math.sin(a) * 52, 7, CUP_L, 2);
}
// gold rim + heart on the cup
ellipse(400, 542, 204, 32, 0, [250, 205, 110, 255], 2);
ellipse(400, 544, 196, 28, 0, TEA, 2);
heart(400, 634, 30, [255, 255, 255, 235]);

// paws draped over the cup rim
for (const pawX of [288, 512]) {
  ellipse(pawX, 552, 54, 40, 0, FUR, 3);
  ellipse(pawX, 566, 32, 19, 0, FUR_SH, 4);
  for (const off of [-24, 0, 24]) thickLine(pawX + off, 528, pawX + off, 548, 4, [224, 184, 142, 255]);
  circle(pawX, 566, 8, [255, 196, 206, 220], 1.5);
}

// a few tiny floating hearts (kept minimal)
heart(128, 322, 24, [255, 150, 168, 170]);
heart(676, 348, 18, [255, 170, 120, 160]);

// ---------- PNG encoder (manual) ----------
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
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
function encodePNG(): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(H * (1 + W * 4));
  for (let y = 0; y < H; y++) {
    raw[y * (1 + W * 4)] = 0; // filter: none
    Buffer.from(px.buffer, y * W * 4, W * 4).copy(raw, y * (1 + W * 4) + 1);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]);
}

const outPath = process.env.OUTPUT_PATH ?? "/output/entry.png";
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, encodePNG());
console.log(`wrote ${outPath} (${W}x${H})`);
