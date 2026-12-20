import { mkdirSync, writeFileSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';

// One wordless frame: a fat cat sitting on a keyboard, denying everything.
// Node standard library only. The picture is drawn into an RGB buffer and encoded here.

type RGB = [number, number, number];
type Pt = [number, number];

type Style = {
  alpha?: number;
  angle?: number;
  shadow?: RGB;
  shadowCut?: number;
  sheen?: RGB;
  sheenCut?: number;
  outline?: number;
  ink?: RGB;
};

const INK: RGB = [42, 31, 38];

function blendRGB(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function darker(c: RGB, f: number): RGB {
  return [c[0] * f, c[1] * f, c[2] * f];
}

function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Art {
  readonly w = 1024;
  readonly h = 1024;
  readonly ss = 2;
  readonly rw = 2048;
  readonly rh = 2048;
  readonly px: Float32Array;

  constructor() {
    this.px = new Float32Array(this.rw * this.rh * 3);
  }

  put(x: number, y: number, c: RGB, a: number): void {
    if (a <= 0 || x < 0 || y < 0 || x >= this.rw || y >= this.rh) return;
    const i = (y * this.rw + x) * 3;
    const k = a > 1 ? 1 : a;
    this.px[i] += (c[0] - this.px[i]) * k;
    this.px[i + 1] += (c[1] - this.px[i + 1]) * k;
    this.px[i + 2] += (c[2] - this.px[i + 2]) * k;
  }

  wash(cx: number, cy: number, r: number, c: RGB, power: number): void {
    const x0 = Math.max(0, Math.floor((cx - r) * this.ss));
    const x1 = Math.min(this.rw - 1, Math.ceil((cx + r) * this.ss));
    const y0 = Math.max(0, Math.floor((cy - r) * this.ss));
    const y1 = Math.min(this.rh - 1, Math.ceil((cy + r) * this.ss));
    for (let y = y0; y <= y1; y++) {
      const wy = (y + 0.5) / this.ss;
      for (let x = x0; x <= x1; x++) {
        const wx = (x + 0.5) / this.ss;
        const d = Math.hypot(wx - cx, wy - cy) / r;
        if (d < 1) this.put(x, y, c, power * (1 - d) * (1 - d));
      }
    }
  }

  ell(cx: number, cy: number, rx: number, ry: number, color: RGB, st: Style = {}): void {
    const ow = st.outline ?? 0;
    if (ow > 0) this.ellFill(cx, cy, rx + ow, ry + ow, st.ink ?? INK, 1, st.angle ?? 0, null, cx, cy, ry);
    this.ellFill(cx, cy, rx, ry, color, st.alpha ?? 1, st.angle ?? 0, st, cx, cy, ry);
  }

  private ellFill(
    cx: number, cy: number, rx: number, ry: number, color: RGB, alpha: number,
    angle: number, st: Style | null, baseY: number, baseRy: number,
  ): void {
    const ca = Math.cos(-angle);
    const sa = Math.sin(-angle);
    const ex = Math.sqrt(rx * rx * ca * ca + ry * ry * sa * sa) + 1;
    const ey = Math.sqrt(rx * rx * sa * sa + ry * ry * ca * ca) + 1;
    const x0 = Math.max(0, Math.floor((cx - ex) * this.ss));
    const x1 = Math.min(this.rw - 1, Math.ceil((cx + ex) * this.ss));
    const y0 = Math.max(0, Math.floor((cy - ey) * this.ss));
    const y1 = Math.min(this.rh - 1, Math.ceil((cy + ey) * this.ss));
    const irx = 1 / (rx * rx);
    const iry = 1 / (ry * ry);
    for (let y = y0; y <= y1; y++) {
      const wy = (y + 0.5) / this.ss;
      for (let x = x0; x <= x1; x++) {
        const wx = (x + 0.5) / this.ss;
        const dx = wx - cx;
        const dy = wy - cy;
        const lx = dx * ca - dy * sa;
        const ly = dx * sa + dy * ca;
        if (lx * lx * irx + ly * ly * iry <= 1) {
          const c = st ? this.shade(color, st, wy, baseY, baseRy) : color;
          this.put(x, y, c, alpha);
        }
      }
    }
  }

  private shade(c: RGB, st: Style, wy: number, baseY: number, baseRy: number): RGB {
    let out = c;
    if (st.sheen && wy < baseY - baseRy * (st.sheenCut ?? 0.32)) out = blendRGB(out, st.sheen, 0.42);
    if (st.shadow && wy > baseY + baseRy * (st.shadowCut ?? 0.18)) out = st.shadow;
    return out;
  }

  poly(pts: Pt[], color: RGB, st: Style = {}): void {
    const ow = st.outline ?? 0;
    if (ow > 0) {
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        this.line(a[0], a[1], b[0], b[1], ow * 2, st.ink ?? INK, 1);
      }
      for (const p of pts) this.dot(p[0], p[1], ow, st.ink ?? INK, 1);
    }
    this.polyFill(pts, color, st.alpha ?? 1, st);
  }

  private polyFill(pts: Pt[], color: RGB, alpha: number, st: Style | null): void {
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (const p of pts) {
      if (p[0] < x0) x0 = p[0];
      if (p[0] > x1) x1 = p[0];
      if (p[1] < y0) y0 = p[1];
      if (p[1] > y1) y1 = p[1];
    }
    const midY = (y0 + y1) / 2;
    const halfY = Math.max(1, (y1 - y0) / 2);
    const ax = Math.max(0, Math.floor(x0 * this.ss));
    const bx = Math.min(this.rw - 1, Math.ceil(x1 * this.ss));
    const ay = Math.max(0, Math.floor(y0 * this.ss));
    const by = Math.min(this.rh - 1, Math.ceil(y1 * this.ss));
    for (let y = ay; y <= by; y++) {
      const wy = (y + 0.5) / this.ss;
      for (let x = ax; x <= bx; x++) {
        const wx = (x + 0.5) / this.ss;
        let hit = false;
        for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
          const xi = pts[i][0], yi = pts[i][1];
          const xj = pts[j][0], yj = pts[j][1];
          if ((yi > wy) !== (yj > wy) && wx < ((xj - xi) * (wy - yi)) / (yj - yi) + xi) hit = !hit;
        }
        if (hit) {
          const c = st ? this.shade(color, st, wy, midY, halfY) : color;
          this.put(x, y, c, alpha);
        }
      }
    }
  }

  dot(cx: number, cy: number, r: number, c: RGB, a = 1): void {
    this.ell(cx, cy, r, r, c, { alpha: a });
  }

  line(x1: number, y1: number, x2: number, y2: number, w: number, c: RGB, a = 1): void {
    const hw = w / 2;
    const ax = Math.max(0, Math.floor((Math.min(x1, x2) - hw) * this.ss));
    const bx = Math.min(this.rw - 1, Math.ceil((Math.max(x1, x2) + hw) * this.ss));
    const ay = Math.max(0, Math.floor((Math.min(y1, y2) - hw) * this.ss));
    const by = Math.min(this.rh - 1, Math.ceil((Math.max(y1, y2) + hw) * this.ss));
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = dx * dx + dy * dy || 1;
    for (let y = ay; y <= by; y++) {
      const wy = (y + 0.5) / this.ss;
      for (let x = ax; x <= bx; x++) {
        const wx = (x + 0.5) / this.ss;
        let t = ((wx - x1) * dx + (wy - y1) * dy) / len;
        if (t < 0) t = 0;
        if (t > 1) t = 1;
        const qx = x1 + dx * t - wx;
        const qy = y1 + dy * t - wy;
        if (qx * qx + qy * qy <= hw * hw) this.put(x, y, c, a);
      }
    }
  }

  inkLine(x1: number, y1: number, x2: number, y2: number, w: number, c: RGB): void {
    this.line(x1, y1, x2, y2, w + 12, INK, 1);
    this.line(x1, y1, x2, y2, w, c, 1);
  }

  arc(cx: number, cy: number, rx: number, ry: number, a0: number, a1: number, w: number, c: RGB, a = 1): void {
    const steps = Math.max(10, Math.ceil((Math.abs(a1 - a0) * Math.max(rx, ry)) / 4));
    let px = cx + Math.cos(a0) * rx;
    let py = cy + Math.sin(a0) * ry;
    for (let i = 1; i <= steps; i++) {
      const t = a0 + ((a1 - a0) * i) / steps;
      const nx = cx + Math.cos(t) * rx;
      const ny = cy + Math.sin(t) * ry;
      this.line(px, py, nx, ny, w, c, a);
      px = nx;
      py = ny;
    }
  }

  rr(x: number, y: number, w: number, h: number, r: number, color: RGB, st: Style = {}): void {
    const ow = st.outline ?? 0;
    if (ow > 0) this.rrFill(x - ow, y - ow, w + ow * 2, h + ow * 2, r + ow, st.ink ?? INK, 1, null);
    this.rrFill(x, y, w, h, r, color, st.alpha ?? 1, st);
  }

  private rrFill(x: number, y: number, w: number, h: number, r: number, color: RGB, alpha: number, st: Style | null): void {
    const rr = Math.min(r, w / 2, h / 2);
    const pts: Pt[] = [];
    const corners: [number, number, number][] = [
      [x + w - rr, y + rr, -Math.PI / 2],
      [x + w - rr, y + h - rr, 0],
      [x + rr, y + h - rr, Math.PI / 2],
      [x + rr, y + rr, Math.PI],
    ];
    for (const [cx, cy, a0] of corners) {
      for (let i = 0; i <= 8; i++) {
        const a = a0 + (i / 8) * (Math.PI / 2);
        pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
      }
    }
    this.polyFill(pts, color, alpha, st);
  }

  band(x1: number, y1: number, x2: number, y2: number, w: number, c: RGB): void {
    this.line(x1, y1, x2, y2, w + 12, INK, 1);
    this.line(x1, y1, x2, y2, w, c, 1);
  }

  rotate(pts: Pt[], cx: number, cy: number, angle: number): Pt[] {
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    return pts.map((p) => [cx + (p[0] - cx) * ca - (p[1] - cy) * sa, cy + (p[0] - cx) * sa + (p[1] - cy) * ca] as Pt);
  }

  scaleDown(): Uint8Array {
    const out = new Uint8Array(this.w * this.h * 3);
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        const o = (y * this.w + x) * 3;
        let r = 0, g = 0, b = 0;
        for (let sy = 0; sy < this.ss; sy++) {
          const row = ((y * this.ss + sy) * this.rw + x * this.ss) * 3;
          for (let sx = 0; sx < this.ss; sx++) {
            const i = row + sx * 3;
            r += this.px[i];
            g += this.px[i + 1];
            b += this.px[i + 2];
          }
        }
        const n = this.ss * this.ss;
        out[o] = Math.max(0, Math.min(255, Math.round(r / n)));
        out[o + 1] = Math.max(0, Math.min(255, Math.round(g / n)));
        out[o + 2] = Math.max(0, Math.min(255, Math.round(b / n)));
      }
    }
    return out;
  }
}

const art = new Art();
const rng = seeded(0xca7c0de);

const WALL_TOP: RGB = [22, 56, 66];
const WALL_LOW: RGB = [122, 74, 62];
const FUR: RGB = [235, 146, 62];
const FUR_DARK: RGB = [188, 96, 40];
const FUR_DEEP: RGB = [148, 70, 32];
const CREAM: RGB = [252, 224, 184];
const CREAM_DARK: RGB = [232, 192, 148];
const PINK: RGB = [236, 140, 148];
const SCREEN: RGB = [10, 34, 48];
const DESK: RGB = [132, 76, 48];
const DESK_LIGHT: RGB = [168, 104, 66];
const KEY: RGB = [216, 224, 230];
const KEY_SIDE: RGB = [160, 172, 184];

function room(): void {
  for (let y = 0; y < 1024; y++) {
    const t = Math.min(1, y / 760);
    const c = blendRGB(WALL_TOP, WALL_LOW, t);
    for (let x = 0; x < 1024; x++) {
      for (let sy = 0; sy < 2; sy++) {
        for (let sx = 0; sx < 2; sx++) {
          art.put(x * 2 + sx, y * 2 + sy, c, 1);
        }
      }
    }
  }
  // desk
  for (let y = 700; y < 1024; y++) {
    const t = Math.min(1, (y - 700) / 324);
    const c = blendRGB(DESK, DESK_LIGHT, t);
    for (let x = 0; x < 1024; x++) {
      for (let sy = 0; sy < 2; sy++) {
        for (let sx = 0; sx < 2; sx++) {
          art.put(x * 2 + sx, y * 2 + sy, c, 1);
        }
      }
    }
  }
  for (let i = 0; i < 9; i++) {
    const y = 715 + i * 34;
    art.line(20, y, 1004, y + 6, 3, darker(DESK, 0.86), 0.5);
  }
  // soft wall shadow behind the monitor
  art.ell(520, 380, 380, 300, [12, 28, 36], { alpha: 0.35 });
}

function lamp(): void {
  art.wash(150, 400, 360, [255, 186, 96], 0.18);
  art.ell(118, 704, 86, 20, [54, 38, 44], { outline: 8 });
  art.band(116, 700, 128, 430, 14, [78, 58, 62]);
  art.band(128, 430, 212, 348, 12, [78, 58, 62]);
  art.poly([[196, 300], [286, 318], [306, 392], [164, 380]], [236, 170, 64], {
    outline: 9, shadow: [198, 132, 52], shadowCut: 0.1, sheen: [255, 224, 148], sheenCut: 0.2,
  });
  art.poly([[210, 356], [268, 366], [280, 386], [198, 378]], [255, 244, 196], { alpha: 0.95 });
  art.ell(238, 396, 26, 14, [255, 250, 214], { outline: 4 });
  art.line(198, 380, 282, 390, 6, [170, 108, 42], 0.9);
  art.wash(240, 420, 200, [255, 206, 126], 0.32);
  art.wash(300, 620, 300, [255, 180, 98], 0.12);
}

function monitor(): void {
  art.rr(246, 54, 656, 566, 26, [34, 42, 54], { outline: 12 });
  art.rr(278, 86, 592, 502, 12, SCREEN, {});
  // screen glow and a soft gradient
  for (let y = 86; y < 588; y++) {
    const t = (y - 86) / 502;
    const c = blendRGB([8, 28, 42], [14, 54, 62], t);
    for (let x = 278; x < 870; x++) {
      for (let sy = 0; sy < 2; sy++) {
        for (let sx = 0; sx < 2; sx++) {
          const px = x * 2 + sx;
          const py = y * 2 + sy;
          const i = (py * art.rw + px) * 3;
          art.px[i] = c[0];
          art.px[i + 1] = c[1];
          art.px[i + 2] = c[2];
        }
      }
    }
  }
  art.wash(560, 330, 330, [64, 214, 220], 0.16);
  // abstract nonsense blocks, no letters or numbers
  const palette: RGB[] = [
    [86, 226, 220], [250, 196, 86], [236, 112, 136], [150, 220, 130], [244, 244, 226], [128, 156, 250],
  ];
  for (let row = 0; row < 11; row++) {
    const y = 122 + row * 41;
    let x = 306;
    while (x < 838) {
      const w = 16 + Math.floor(rng() * 84);
      const c = palette[Math.floor(rng() * palette.length)];
      const kind = rng();
      if (kind < 0.16) {
        art.ell(x + w / 2, y + 9, Math.min(11, w / 2), 9, c, { alpha: 0.9 });
      } else if (kind < 0.3) {
        art.poly([[x + w / 2, y - 1], [x + w, y + 18], [x, y + 18]], c, { alpha: 0.88 });
      } else {
        art.rr(x, y, w, 16, 5, c, { alpha: 0.88 });
      }
      x += w + 9 + Math.floor(rng() * 20);
    }
  }
  // a few wavy squiggle lines
  for (let i = 0; i < 4; i++) {
    const y = 180 + i * 92;
    const c = palette[(i + 2) % palette.length];
    let px = 330;
    let py = y;
    for (let k = 0; k < 12; k++) {
      const nx = px + 34;
      const ny = y + Math.sin(k * 1.7 + i) * 14;
      art.line(px, py, nx, ny, 6, c, 0.7);
      px = nx;
      py = ny;
    }
  }
  // abstract selection bars and a cursor
  art.rr(318, 544, 190, 18, 6, [250, 232, 180], { alpha: 0.35 });
  art.rr(516, 544, 10, 18, 3, [255, 255, 255], { alpha: 0.9 });
  // monitor stand
  art.rr(552, 614, 74, 92, 8, [46, 56, 70], { outline: 9 });
  art.ell(589, 714, 128, 24, [44, 54, 66], { outline: 9 });
  // camera dot
  art.dot(574, 70, 6, [18, 22, 30], 1);
  art.dot(574, 70, 3, [90, 110, 130], 1);
}

function sticky(x: number, y: number, s: number, c: RGB, tilt: number): void {
  const pts: Pt[] = [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
  art.poly(art.rotate(pts, x + s / 2, y + s / 2, tilt), c, {
    outline: 5, shadow: darker(c, 0.86), shadowCut: 0.1,
  });
}

function notes(): void {
  sticky(262, 104, 74, [250, 210, 92], -0.09);
  sticky(798, 122, 68, [244, 154, 174], 0.1);
  sticky(916, 292, 62, [150, 218, 152], 0.07);
  sticky(922, 494, 56, [148, 196, 246], -0.12);
}

function keyboard(): void {
  const base: Pt[] = [[126, 764], [898, 764], [1006, 1016], [24, 1016]];
  art.poly(base, [44, 52, 66], { outline: 12, shadow: [30, 36, 48], shadowCut: 0.25 });
  art.poly([[126, 764], [898, 764], [916, 792], [110, 792]], [62, 72, 88], {});
  // key rows in slight perspective
  for (let row = 0; row < 4; row++) {
    const y = 812 + row * 44;
    const kw = 46 + row * 2;
    const kh = 32 + row * 2;
    for (let col = 0; col < 17; col++) {
      const x = 76 + row * 5 + col * (kw + 7);
      if (x + kw > 952) continue;
      art.rr(x, y + 5, kw, kh, 7, KEY_SIDE, { outline: 3 });
      art.rr(x, y, kw, kh - 5, 7, KEY, { outline: 3 });
      art.rr(x + 6, y + 3, kw - 12, 4, 2, [255, 255, 255], { alpha: 0.55 });
    }
  }
  // front row and space bar, clear of the cat
  for (let col = 0; col < 14; col++) {
    const x = 86 + col * 62;
    art.rr(x, 954, 54, 36, 7, KEY_SIDE, { outline: 3 });
    art.rr(x, 950, 54, 31, 7, KEY, { outline: 3 });
  }
  art.rr(390, 950, 244, 32, 7, KEY, { outline: 4, shadow: KEY_SIDE, shadowCut: 0.2 });
  // colored status lights on the board
  art.dot(166, 790, 5, [104, 236, 210], 1);
  art.dot(190, 790, 5, [250, 196, 86], 1);
  art.dot(214, 790, 5, [236, 112, 136], 1);
  // coffee spill across the right keys
  art.ell(842, 944, 122, 42, [92, 52, 30], { alpha: 0.9 });
  art.ell(864, 940, 78, 24, [124, 72, 38], { alpha: 0.9 });
  art.ell(812, 922, 38, 12, [74, 40, 24], { alpha: 0.8 });
  art.arc(842, 944, 108, 36, 0.1, Math.PI - 0.1, 4, [64, 34, 22], 0.8);
}

function mug(): void {
  // tail goes behind the mug, then a tip wraps in front
  const tail: Pt[] = [[696, 868], [764, 926], [846, 972], [922, 954], [956, 902]];
  for (let i = 0; i < tail.length - 1; i++) art.line(tail[i][0], tail[i][1], tail[i + 1][0], tail[i + 1][1], 56, INK, 1);
  for (let i = 0; i < tail.length - 1; i++) art.line(tail[i][0], tail[i][1], tail[i + 1][0], tail[i + 1][1], 42, FUR, 1);
  for (let i = 0; i < tail.length - 1; i++) {
    const a = tail[i];
    const b = tail[i + 1];
    const mx = (a[0] + b[0]) / 2;
    const my = (a[1] + b[1]) / 2;
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]) + Math.PI / 2;
    art.line(mx - Math.cos(ang) * 20, my - Math.sin(ang) * 20, mx + Math.cos(ang) * 20, my + Math.sin(ang) * 20, 10, FUR_DEEP, 0.95);
  }
  // mug lying on its side, opening toward the spill
  art.arc(934, 874, 34, 38, -1.25, 1.25, 16, INK, 1);
  art.arc(934, 874, 34, 38, -1.25, 1.25, 9, [246, 246, 238], 1);
  art.rr(816, 838, 116, 72, 24, [246, 246, 238], { outline: 9, shadow: [204, 208, 204], shadowCut: 0.12 });
  art.rr(874, 840, 16, 68, 7, [226, 82, 96], { alpha: 0.95 });
  art.ell(818, 874, 24, 40, [246, 246, 238], { outline: 8 });
  art.ell(816, 874, 17, 31, [86, 46, 26], {});
  art.ell(810, 862, 7, 10, [128, 70, 36], { alpha: 0.9 });
  // coffee dribble into the puddle
  art.line(800, 890, 792, 934, 11, [110, 62, 32], 0.9);
  art.ell(792, 944, 28, 13, [92, 52, 30], { alpha: 0.9 });
}

function tailTip(): void {
  const pts: Pt[] = [[928, 950], [972, 934], [992, 900]];
  for (let i = 0; i < pts.length - 1; i++) art.line(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], 46, INK, 1);
  for (let i = 0; i < pts.length - 1; i++) art.line(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], 34, FUR, 1);
  art.line(956, 952, 958, 922, 9, FUR_DEEP, 0.95);
  art.ell(992, 896, 22, 20, CREAM, { outline: 7 });
}

function cat(): void {
  // body, sitting squarely
  art.ell(500, 752, 238, 190, FUR, {
    outline: 12, shadow: FUR_DARK, shadowCut: 0.16, sheen: [250, 184, 104], sheenCut: 0.3,
  });
  // haunches
  art.ell(318, 822, 112, 128, FUR, { angle: -0.2, outline: 10, shadow: FUR_DARK, shadowCut: 0.2 });
  art.ell(684, 822, 112, 128, FUR, { angle: 0.2, outline: 10, shadow: FUR_DARK, shadowCut: 0.2 });
  // cream chest
  art.ell(500, 792, 122, 142, CREAM, { sheen: [255, 244, 224], sheenCut: 0.2 });
  art.arc(500, 760, 96, 60, 0.3, Math.PI - 0.3, 4, CREAM_DARK, 0.6);
  // tucked front paw
  art.ell(610, 862, 58, 44, CREAM, { outline: 8 });
  for (let i = 0; i < 3; i++) art.ell(588 + i * 22, 872, 8, 11, PINK, { alpha: 0.9 });

  // ears, slightly back
  const leftEar: Pt[] = [[292, 286], [206, 122], [416, 232]];
  const rightEar: Pt[] = [[708, 286], [794, 122], [584, 232]];
  art.poly(leftEar, FUR, { outline: 11, shadow: FUR_DARK, shadowCut: 0.3 });
  art.poly(rightEar, FUR, { outline: 11, shadow: FUR_DARK, shadowCut: 0.3 });
  art.poly([[286, 268], [228, 162], [380, 238]], [236, 148, 152], { outline: 5 });
  art.poly([[714, 268], [772, 162], [620, 238]], [236, 148, 152], { outline: 5 });

  // head
  art.ell(500, 432, 268, 232, FUR, {
    outline: 13, shadow: FUR_DARK, shadowCut: 0.16, sheen: [252, 186, 106], sheenCut: 0.3,
  });
  // cheek tufts
  art.poly([[244, 470], [188, 500], [236, 524], [206, 548], [268, 552]], FUR, { outline: 9 });
  art.poly([[756, 470], [812, 500], [764, 524], [794, 548], [732, 552]], FUR, { outline: 9 });

  // forehead stripes
  for (const [x1, y1, x2, y2] of [
    [456, 262, 446, 344], [500, 250, 500, 336], [544, 262, 554, 344],
  ] as [number, number, number, number][]) {
    art.line(x1, y1, x2, y2, 18, FUR_DEEP, 0.95);
  }
  // cheek stripes
  art.line(282, 502, 248, 484, 12, FUR_DEEP, 0.9);
  art.line(286, 528, 246, 522, 12, FUR_DEEP, 0.9);
  art.line(718, 502, 752, 484, 12, FUR_DEEP, 0.9);
  art.line(714, 528, 754, 522, 12, FUR_DEEP, 0.9);

  // huge innocent eyes
  for (const [ex, ey] of [[402, 436], [598, 436]] as Pt[]) {
    art.ell(ex, ey, 82, 92, [255, 252, 244], { outline: 11 });
    art.ell(ex, ey + 2, 64, 78, [228, 164, 66], {});
    art.ell(ex, ey + 4, 48, 66, [36, 32, 44], {});
    art.ell(ex - 18, ey - 24, 18, 22, [255, 255, 255], { alpha: 0.98 });
    art.ell(ex + 20, ey + 22, 8, 9, [255, 255, 255], { alpha: 0.85 });
    art.arc(ex, ey, 82, 92, Math.PI + 0.3, Math.PI * 2 - 0.3, 7, [92, 48, 34], 0.55);
  }
  // raised brows
  art.arc(402, 336, 46, 18, Math.PI + 0.55, Math.PI * 2 - 0.55, 9, FUR_DEEP, 1);
  art.arc(598, 336, 46, 18, Math.PI + 0.55, Math.PI * 2 - 0.55, 9, FUR_DEEP, 1);

  // muzzle
  art.ell(500, 556, 112, 80, CREAM, {});
  art.ell(464, 558, 58, 50, CREAM, {});
  art.ell(536, 558, 58, 50, CREAM, {});
  // nose
  art.poly([[482, 504], [518, 504], [512, 528], [500, 540], [488, 528]], PINK, { outline: 6 });
  art.ell(492, 512, 6, 4, [255, 216, 214], { alpha: 0.9 });
  // tiny caught mouth
  art.line(500, 540, 500, 552, 5, [104, 54, 56], 1);
  art.ell(500, 570, 17, 20, [112, 56, 60], { outline: 5 });
  art.ell(500, 578, 10, 8, PINK, { alpha: 0.9 });
  // whiskers
  for (const [sx, sy, ex, ey] of [
    [432, 552, 172, 522], [432, 570, 166, 570], [434, 588, 180, 618],
    [568, 552, 828, 522], [568, 570, 834, 570], [566, 588, 820, 618],
  ] as [number, number, number, number][]) {
    art.line(sx, sy, ex, ey, 4, [255, 246, 226], 0.92);
  }
  // sweat drop, caught
  const drop: Pt[] = [[730, 316], [754, 352], [746, 374], [722, 376], [710, 354]];
  art.poly(drop, [148, 214, 244], { outline: 5 });
  art.ell(724, 350, 6, 9, [236, 250, 255], { alpha: 0.95 });

  // one paw planted on the keys
  art.band(348, 754, 302, 838, 62, FUR);
  art.ell(286, 876, 82, 62, CREAM, { outline: 10, shadow: CREAM_DARK, shadowCut: 0.2 });
  art.ell(286, 872, 40, 30, [244, 196, 178], { alpha: 0.95 });
  for (let i = 0; i < 4; i++) {
    art.ell(236 + i * 34, 906, 14, 18, PINK, { outline: 4 });
  }
  art.arc(286, 880, 40, 28, 0.2, Math.PI - 0.2, 4, [206, 156, 142], 0.8);
  // pressed and popped keys
  art.rr(196, 936, 58, 34, 7, KEY, { outline: 4, alpha: 0.95 });
  art.rr(330, 942, 54, 32, 7, KEY, { outline: 4, alpha: 0.95 });
  const popped: Pt[] = [[188, 806], [230, 790], [238, 826], [198, 840]];
  art.poly(popped, KEY, { outline: 5, shadow: KEY_SIDE, shadowCut: 0.2 });
  art.line(166, 842, 144, 862, 4, [230, 236, 240], 0.7);
  art.line(180, 852, 164, 876, 4, [230, 236, 240], 0.7);
}

function lightPass(): void {
  art.wash(970, 360, 300, [120, 226, 236], 0.1);
  art.wash(160, 560, 340, [255, 176, 92], 0.1);
  art.wash(500, 900, 460, [255, 214, 150], 0.05);
}

function draw(): void {
  room();
  lamp();
  monitor();
  notes();
  keyboard();
  mug();
  cat();
  tailTip();
  lightPass();
}

// ---------- PNG writer ----------

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}

function crc32(b: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, 'latin1');
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([head, tag, data, tail]);
}

function encode(rgb: Uint8Array): Buffer {
  const stride = 1024 * 3;
  const raw = Buffer.alloc(1024 * (stride + 1));
  const prev = new Uint8Array(stride);
  const rows = [new Uint8Array(stride), new Uint8Array(stride), new Uint8Array(stride)];
  for (let y = 0; y < 1024; y++) {
    const row = rgb.subarray(y * stride, (y + 1) * stride);
    for (let i = 0; i < stride; i++) {
      const left = i >= 3 ? row[i - 3] : 0;
      rows[0][i] = row[i];
      rows[1][i] = (row[i] - left) & 0xff;
      rows[2][i] = (row[i] - prev[i]) & 0xff;
    }
    let pick = 0;
    let best = Infinity;
    for (let f = 0; f < 3; f++) {
      let score = 0;
      for (let i = 0; i < stride; i++) {
        const v = rows[f][i];
        score += v < 128 ? v : 256 - v;
      }
      if (score < best) {
        best = score;
        pick = f;
      }
    }
    const off = y * (stride + 1);
    raw[off] = pick;
    raw.set(rows[pick], off + 1);
    prev.set(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1024, 0);
  ihdr.writeUInt32BE(1024, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

draw();
const png = encode(art.scaleDown());
const dir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
mkdirSync(dir, { recursive: true });
const file = path.join(dir, 'entry.png');
writeFileSync(file, png, { mode: 0o644 });
chmodSync(file, 0o644);
console.log(`wrote ${file} (1024x1024, ${png.length} bytes)`);
