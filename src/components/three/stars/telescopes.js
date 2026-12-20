import * as THREE from 'three';

// ─── The stars as a telescope sees them ───────────────────────────────────────
// Orrery's telescope stars (src/visuals/telescopes.js there), brought over
// as they are. Each page load sees the hero's sky through one of three
// telescopes, Hubble, Webb or Roman, and its stars carry that telescope's
// diffraction spikes: Hubble's four, Webb's six with a short horizontal pair,
// Roman's six and six more.
//
// The drawing is Chromaforge's photo star (render/starLayers.js there), whose
// layers arrive as a star gets nearer: spikes, which lengthen; then the halo
// (a lens ghost of the telescope's own mirror); then the ripple along the
// spikes; then the rings. Orrery adds a far end: before the spikes, a star is
// the sky's small star as Orrery always drew it, a solid point of light with
// concave sides, but with the telescope's own number of points.
//
// "Nearer" is `v`, how tall the star looks as a share of the frame's height.
// A star is drawn once per stage into a texture array, STAGES stages evenly
// spaced in log(v), by the 2D code below; on the GPU each star is a quad that
// crossfades between the two stages either side of its v (see StarField.jsx).
//
// A star is drawn in white with per-element alpha and tinted on the GPU.

export const TELESCOPES = ['hubble', 'webb', 'roman'];

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;

// Where each layer starts and where it is fully in, in v. The far star gives
// way to the spikes over the first range. A small star at rest is 0.174 / its
// distance, so all but the nearest few hundred stay far stars.
const LOD = {
  spikes: [0.009, 0.02],
  length: [0.016, 0.13],
  halo:   [0.03, 0.06],
  ripple: [0.04, 0.09],
  rings:  [0.07, 0.12],
};

// The stages, from a far star to one with every layer in.
export const STAGES = 16;
export const V0 = 0.006;
export const V1 = 0.14;
export const stageV = i => V0 * Math.pow(V1 / V0, i / (STAGES - 1));

const TUNING = {
  length: 3,    // longest spike, in half-sizes
  ripple: 0.8,  // 0 smooth spikes, 1 deeply rippled
  extras: 0.8,  // how solid the rings are by the core…
  fade: 0.7,    // …and how much of that is gone at their outer edge
};

const clamp01 = x => Math.min(1, Math.max(0, x));
const smooth = (a, b, x) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const lerp = (a, b, t) => a + (b - a) * t;

function levels(v) {
  const out = {};
  for (const k of Object.keys(LOD)) out[k] = smooth(...LOD[k], v);
  return out;
}

// ─── The telescopes' spikes ───────────────────────────────────────────────────
// Angles in degrees, clockwise on screen. `set` 1 is the pattern's second set,
// which grows in after the first: Webb's short horizontal pair, Roman's other
// six (24 degrees round from the first six, as on a real Roman image).
const spread = (n, off) => Array.from({ length: n }, (_, k) => off + (k * 360) / n);
const arms = (list, extra = {}) => list.map(d => ({ a: d * DEG, len: 1, alpha: 1, set: 0, ...extra }));
const LAYOUT = {
  hubble: arms(spread(4, 0)),
  webb:   [...arms(spread(6, 30)), ...arms([0, 180], { len: 0.48, alpha: 0.6, set: 1 })],
  roman:  [...arms(spread(6, 30)), ...arms(spread(6, 54), { len: 0.82, alpha: 0.85, set: 1 })],
};
// Half-width at the core and at the tip (of the half-size R), how fast the
// light falls off along the spike, the soft flank either side, the ripple.
const SPIKE = {
  hubble: { w0: 0.019, w1: 0.007, fall: 1.5,  flank: 4.5, flankAlpha: 0.13, ripple: 0.75, alpha: 0.95 },
  webb:   { w0: 0.034, w1: 0.006, fall: 1.35, flank: 3.4, flankAlpha: 0.16, ripple: 1,    alpha: 0.95 },
  roman:  { w0: 0.014, w1: 0.006, fall: 1.4,  flank: 3.5, flankAlpha: 0.1,  ripple: 0.7,  alpha: 0.85 },
};
// A line thinner than this many texture pixels is widened to it and dimmed.
const MIN_LINE = 1.15;

const white = a => `rgba(255,255,255,${clamp01(a).toFixed(4)})`;
const at = (cx, cy, a, r) => [cx + Math.cos(a) * r, cy + Math.sin(a) * r];

// What the rings are drawn with: white at alpha `a`, faded with distance from
// the star's centre while FADE is set.
let FADE = null;
function fadeAt(r) {
  const t = clamp01((r - FADE.r0) / (FADE.r1 - FADE.r0));
  return TUNING.extras * (1 - TUNING.fade * Math.pow(t, 0.75));
}
function ink(ctx, a) {
  if (!FADE) return white(a);
  const g = ctx.createRadialGradient(FADE.cx, FADE.cy, 0, FADE.cx, FADE.cy, FADE.r1);
  for (let i = 0; i <= 10; i++) g.addColorStop(i / 10, white(a * fadeAt((i / 10) * FADE.r1)));
  return g;
}
function withFade(cx, cy, r0, r1, draw) {
  FADE = { cx, cy, r0, r1 };
  try { draw(); } finally { FADE = null; }
}

function polygon(ctx, cx, cy, n, r, off) {
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const p = at(cx, cy, off + (i * TAU) / n, r);
    if (i) ctx.lineTo(...p); else ctx.moveTo(...p);
  }
  ctx.closePath();
}

// Strokes the current path at width w, widened and dimmed at the pixel floor.
function stroke(ctx, w, a) {
  if (a <= 0.004) return;
  const px = Math.max(MIN_LINE, w);
  ctx.lineWidth = px;
  ctx.strokeStyle = ink(ctx, a * Math.max(0.35, Math.min(1, w / px)));
  ctx.stroke();
}

// The core: a dot whose share of the star shrinks as it nears, so a far star
// is all dot and a near one is a point of light with room around it.
export const coreFraction = v => lerp(0.36, 0.155, smooth(0.006, 0.05, v));

function core(ctx, cx, cy, R, r) {
  const feather = Math.max(1.2, R * 0.02);
  const out = Math.max(0.6, r) + feather * 0.5;
  const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, out);
  g.addColorStop(0, white(1));
  g.addColorStop(clamp01((out - feather) / out), white(1));
  g.addColorStop(1, white(0));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(cx, cy, out, 0, TAU);
  ctx.fill();
}

function glow(ctx, cx, cy, r, a) {
  if (r < 0.75 || a <= 0.004) return;
  const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
  for (const [t, k] of [[0, 1], [0.2, 0.74], [0.4, 0.48], [0.6, 0.26], [0.8, 0.1], [1, 0]]) g.addColorStop(t, white(a * k));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, TAU);
  ctx.fill();
}

// One spike from r0 to L along `angle`. The ripple is what a real spike has:
// the light swells and thins at a fixed wavelength all the way out.
function spike(ctx, cx, cy, R, angle, r0, L, s, alpha, ripple) {
  if (L <= r0 + 1.5 || alpha <= 0.006) return;
  const waves = ripple > 0.01 ? Math.min(22, (L - r0) / (R * 0.15)) : 0;
  const N = Math.max(16, Math.min(176, Math.round(waves * 8)));
  const pts = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const fade = Math.pow(1 - t, s.fall);
    const c = waves ? 0.5 + 0.5 * Math.cos(TAU * waves * Math.pow(t, 0.88)) : 1; // waves lengthen outward
    const k = ripple * s.ripple * smooth(0.06, 0.4, t);
    pts.push({ t, a: fade * (1 - 0.8 * k * (1 - c)), w: lerp(s.w0, s.w1, Math.pow(t, 0.6)) * (1 + k * 0.14 * (2 * c - 1)) });
  }
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);
  const len = L - r0;
  const x = t => r0 + t * len;
  // The soft flank: a wider, fainter, unrippled streak that keeps a rippled spike in one piece.
  const fw = Math.max(0.9, R * s.w0 * s.flank);
  const STEPS = 6;
  const fg = ctx.createLinearGradient(r0, 0, L, 0);
  for (let i = 0; i <= 12; i++) fg.addColorStop(i / 12, white((1.9 * alpha * s.flankAlpha * Math.pow(1 - i / 12, s.fall + 0.4)) / STEPS));
  ctx.fillStyle = fg;
  for (let j = 1; j <= STEPS; j++) {
    const m = j / STEPS;
    ctx.beginPath();
    ctx.moveTo(r0, -fw * m);
    ctx.lineTo(L, 0);
    ctx.lineTo(r0, fw * m);
    ctx.closePath();
    ctx.fill();
  }
  // The streak itself, twice: a wider half-strength body and a bright middle.
  for (const [m, strength] of [[1.25, 0.5], [0.6, 0.9]]) {
    const g = ctx.createLinearGradient(r0, 0, L, 0);
    const half = [];
    for (const p of pts) {
      const w = R * p.w * m;
      const h = Math.max(MIN_LINE / 2, w);
      half.push(h);
      g.addColorStop(p.t, white(alpha * s.alpha * strength * p.a * Math.max(0.4, Math.min(1, w / h))));
    }
    ctx.fillStyle = g;
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(x(p.t), -half[i]) : ctx.moveTo(x(p.t), -half[i])));
    for (let i = pts.length - 1; i >= 0; i--) ctx.lineTo(x(pts[i].t), half[i]);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

// The halo: a lens ghost, an out-of-focus picture of the telescope's own
// mirror. Hubble's round disc, Webb's hexagon of hexagons, Roman's disc with a
// dark hole through the middle.
function halo(ctx, cx, cy, R, telescope, k, rings) {
  if (k <= 0.004) return;
  const r = R * 0.34;
  const round = telescope === 'hubble';
  const f = Math.max(1.4, R * 0.02);
  if (telescope !== 'webb') {
    const sw = Math.max(1, R * 0.006);
    const out = r + f;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, out);
    let last = 0;
    const stop = (rad, a) => {
      last = Math.min(1, Math.max(last, rad / out));
      g.addColorStop(last, white(a * k));
    };
    if (!round) {
      // Roman's hole, with its own bright inner rim.
      stop(0, 0.1);
      stop(r * 0.62 - f, 0.14);
      stop(r * 0.62, 0.78);
      stop(r * 0.62 + sw, 0.56);
    } else stop(0, 0.6);
    stop(r - 1.5 * sw - 1, round ? 0.6 : 0.56);
    stop(r - sw / 2, 0.84);
    stop(r + sw / 2, 0.34);
    g.addColorStop(1, white(0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, out, 0, TAU);
    ctx.fill();
    return;
  }
  // Webb: one hexagon, which breaks into the mirror's eighteen as it nears.
  const rr = r * 1.22;
  polygon(ctx, cx, cy, 6, rr, 30 * DEG);
  ctx.fillStyle = white(0.56 * k * (1 - rings));
  ctx.fill();
  stroke(ctx, R * 0.008, 0.7 * k * (1 - rings));
  if (rings > 0.01) {
    const cell = rr / 4.4;
    for (const h of honeycomb(2)) {
      polygon(ctx, cx + h.x * cell, cy + h.y * cell, 6, cell * 0.95, 0);
      ctx.fillStyle = white(0.56 * k * rings);
      ctx.fill();
      stroke(ctx, R * 0.007, 0.75 * k * rings);
    }
  }
}

// Webb's mirror: two rings of hexagons round an empty centre, in units of one
// cell's radius, turned to the real mirror's attitude.
function honeycomb(depth) {
  const out = [];
  for (let q = -depth; q <= depth; q++)
    for (let s = -depth; s <= depth; s++) {
      const t = -q - s;
      const ring = Math.max(Math.abs(q), Math.abs(s), Math.abs(t));
      if (!ring || ring > depth) continue;
      const x = Math.sqrt(3) * (q + s / 2);
      const y = 1.5 * s;
      out.push({ x: x * Math.cos(Math.PI / 6) - y * Math.sin(Math.PI / 6), y: x * Math.sin(Math.PI / 6) + y * Math.cos(Math.PI / 6) });
    }
  return out;
}

// Fine rings round the halo, the spikes' ripple seen head on. Webb's are hexagons.
function rings(ctx, cx, cy, R, telescope, k) {
  if (k <= 0.004) return;
  for (let i = 0; i < 4; i++) {
    const r = R * (0.45 + i * 0.115 + i * i * 0.012);
    const a = k * (0.34 - i * 0.075) * lerp(0.5, 1, TUNING.ripple);
    if (telescope === 'webb') polygon(ctx, cx, cy, 6, r * 1.16, 30 * DEG);
    else { ctx.beginPath(); ctx.arc(cx, cy, r, 0, TAU); }
    stroke(ctx, R * 0.007, a);
  }
}

function photo(ctx, cx, cy, R, v, telescope, lv) {
  const coreR = R * coreFraction(v);
  glow(ctx, cx, cy, R * lerp(0.8, 0.95, lv.halo), 0.34 * lerp(0.6, 1, lv.spikes));
  halo(ctx, cx, cy, R, telescope, lv.halo, lv.rings);
  withFade(cx, cy, R * 0.34, R * 1.1, () => rings(ctx, cx, cy, R, telescope, lv.rings));
  const s = SPIKE[telescope];
  // Spikes start as long as the far star's points have grown (FAR_TIP), and go
  // on from there. A second set the far star had (Roman's) comes with the
  // first, out of its short points; one it hadn't (Webb's pair) waits for the halo.
  const full = R * lerp(FAR_TIP, TUNING.length, lv.length);
  const early = !!FAR_SECOND[telescope];
  for (const arm of LAYOUT[telescope]) {
    const on = arm.set && !early ? lv.halo : 1;
    const L = full * arm.len * lerp(0.4, 1, on);
    spike(ctx, cx, cy, R, arm.a, coreR * 0.5, L, s, arm.alpha * lv.spikes * on, lv.ripple * TUNING.ripple);
  }
  core(ctx, cx, cy, R, coreR);
}

// ─── The far star ─────────────────────────────────────────────────────────────
// The small star Orrery always drew (images/star-sprite-small.png, retired): a
// solid star with concave sides in a soft glow, its points R from the centre.
// Here it has the telescope's first set of points. Each side is a cubic whose
// handles point at the centre, so every point is a sharp cusp; `waist` is how
// far out a side comes between two points, as a share of R.
function farStar(ctx, cx, cy, R, telescope, waist) {
  // Roman's has its second six too, shorter, so even far off it isn't Webb's.
  const second = FAR_SECOND[telescope] ?? 0;
  const tips = LAYOUT[telescope].filter(a => !a.set || second)
    .map(a => ({ a: ((a.a % TAU) + TAU) % TAU, r: a.set ? second : 1 }))
    .sort((p, q) => p.a - q.a);
  const n = LAYOUT[telescope].filter(a => !a.set).length;
  const k = Math.max(0, (waist / (2 * Math.cos(Math.PI / n)) - 0.125) / 0.375);
  const shape = (c, x, y) => {
    c.beginPath();
    c.moveTo(...at(x, y, tips[0].a, R * tips[0].r));
    for (let i = 0; i < tips.length; i++) {
      const p = tips[i], q = tips[(i + 1) % tips.length];
      c.bezierCurveTo(...at(x, y, p.a, R * k), ...at(x, y, q.a, R * k), ...at(x, y, q.a, R * q.r));
    }
    c.closePath();
  };
  // Its soft edge is the shape blurred, as the old one's was. At a few pixels
  // across that edge is much of how big a star looks, so it carries about as
  // much light as the old one's did. (Canvas shadows, tried, draw lopsided in
  // Chrome, and ctx.filter isn't everywhere.)
  const sigma = R * FAR_GLOW.sigma;
  if (sigma >= 0.5) {
    const side = Math.ceil(2 * (R * (1 + FAR_GLOW.dilate) + 3.5 * sigma));
    const glowCtx = makeCanvas(side).getContext('2d', { willReadFrequently: true });
    glowCtx.fillStyle = glowCtx.strokeStyle = white(1);
    glowCtx.lineJoin = 'round';
    glowCtx.lineWidth = 2 * R * FAR_GLOW.dilate;
    shape(glowCtx, side / 2, side / 2);
    glowCtx.fill();
    glowCtx.stroke();
    const img = glowCtx.getImageData(0, 0, side, side);
    blurAlpha(img, side, sigma);
    glowCtx.putImageData(img, 0, 0);
    const was = ctx.globalAlpha;
    ctx.globalAlpha = was * FAR_GLOW.alpha;
    ctx.drawImage(glowCtx.canvas, cx - side / 2, cy - side / 2);
    ctx.globalAlpha = was;
  }
  ctx.fillStyle = white(1);
  shape(ctx, cx, cy);
  ctx.fill();
}

// A Gaussian blur of `img`'s alpha (white), `sigma` pixels: three box blurs.
function blurAlpha(img, side, sigma) {
  const d = img.data;
  let a = new Float32Array(side * side), b = new Float32Array(side * side);
  for (let i = 0; i < a.length; i++) a[i] = d[i * 4 + 3];
  const r = Math.max(1, Math.round(Math.sqrt(4 * sigma * sigma + 1) / 2)); // three passes of 2r + 1 ≈ sigma
  const pass = (src, dst, stepIn, stepOut) => {
    for (let line = 0; line < side; line++) {
      const o = line * stepOut;
      let sum = 0;
      for (let i = -r; i <= r; i++) sum += i >= 0 && i < side ? src[o + i * stepIn] : 0;
      for (let i = 0; i < side; i++) {
        dst[o + i * stepIn] = sum / (2 * r + 1);
        const add = i + r + 1, drop = i - r;
        if (add < side) sum += src[o + add * stepIn];
        if (drop >= 0) sum -= src[o + drop * stepIn];
      }
    }
  };
  for (let k = 0; k < 3; k++) {
    pass(a, b, 1, side);
    pass(b, a, side, 1);
  }
  for (let i = 0; i < a.length; i++) {
    d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = 255;
    d[i * 4 + 3] = a[i];
  }
}

// Draws one star centred on (cx, cy), `size` pixels across its body (its
// spikes run past it), as it looks at height `v`. Nearing, the far star's
// points stretch out and thin while the photo star comes up underneath, its
// spikes starting where the points have reached; then the far star fades off
// it, and what's left is the photo star.
const UNDER = [0.008, 0.016];  // the photo star comes up under the far star…
const FAR = [0.012, 0.026];    // …which fades off it
const FAR_TIP = 1.6;           // its points' reach by then, in half-sizes
const FAR_GLOW = { dilate: 0.15, sigma: 0.12, alpha: 0.75 };
const WAIST = { hubble: 0.56, webb: 0.52, roman: 0.34 };
// The far star's second set of points, as a share of the first's length.
const FAR_SECOND = { roman: 0.75 };
export function drawStar(ctx, cx, cy, size, v, telescope) {
  const R = size / 2;
  const under = smooth(...UNDER, v), near = smooth(...FAR, v);
  if (under > 0) {
    ctx.globalAlpha = under;
    photo(ctx, cx, cy, R, v, telescope, levels(v));
  }
  if (near < 1) {
    const stretch = smooth(UNDER[0], FAR[1], v);
    ctx.globalAlpha = 1 - near;
    farStar(ctx, cx, cy, R * lerp(1, FAR_TIP, stretch), telescope, WAIST[telescope] * lerp(1, 0.4, stretch));
  }
  ctx.globalAlpha = 1;
}

// ─── The stages, as a texture array ───────────────────────────────────────────
const makeCanvas = px => {
  const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(px, px) : document.createElement('canvas');
  c.width = c.height = px;
  return c;
};

// How far the drawing in `ctx` (px square, centred) reaches from its centre, as a share of px / 2.
function extent(ctx, px) {
  const d = ctx.getImageData(0, 0, px, px).data;
  let far = 0;
  for (let y = 0; y < px; y++)
    for (let x = 0; x < px; x++)
      if (d[(y * px + x) * 4 + 3] > 2) far = Math.max(far, Math.abs(x + 0.5 - px / 2), Math.abs(y + 0.5 - px / 2));
  return (far + 1) / (px / 2);
}

// Each stage is drawn as large as its texture allows: `reach[i]` is how far
// stage i reaches, in half-sizes, and so how big its quad is drawn.
function* atlasSteps(telescope, px) {
  const data = new Uint8Array(px * px * STAGES);
  const reach = new Float32Array(STAGES);
  const probePx = 160;
  const probe = makeCanvas(probePx).getContext('2d', { willReadFrequently: true });
  const ctx = makeCanvas(px).getContext('2d', { willReadFrequently: true });
  const widest = TUNING.length * 1.08;
  for (let i = 0; i < STAGES; i++) {
    const v = stageV(i);
    probe.clearRect(0, 0, probePx, probePx);
    drawStar(probe, probePx / 2, probePx / 2, probePx / widest, v, telescope);
    reach[i] = Math.min(widest, extent(probe, probePx) * widest * 1.04);
    ctx.clearRect(0, 0, px, px);
    drawStar(ctx, px / 2, px / 2, px / reach[i], v, telescope);
    const rgba = ctx.getImageData(0, 0, px, px).data;
    const off = i * px * px;
    for (let k = 0; k < px * px; k++) data[off + k] = rgba[k * 4 + 3];
    yield;
  }
  const tex = new THREE.DataArrayTexture(data, px, px, STAGES);
  tex.name = `stars-${telescope}`;
  tex.format = THREE.RedFormat;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return { tex, reach, telescope };
}

// The stages for `telescope` at `px` a side, drawn a stage at a time so a build
// never holds the page for long. Kept: a session sees three telescopes, at the
// one or two sizes its frames come in.
const atlases = new Map();

// Back to the event loop for a moment. Not a timer: a hidden tab throttles
// those to one a second or less, and a video's stage may be in one.
function yieldToPage() {
  return new Promise(resolve => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => resolve();
    ch.port2.postMessage(0);
  });
}

export function starAtlas(telescope, px) {
  const key = `${telescope}@${px}`;
  if (!atlases.has(key)) {
    const work = (async () => {
      const steps = atlasSteps(telescope, px);
      let step = steps.next();
      while (!step.done) {
        await yieldToPage();
        step = steps.next();
      }
      return step.value;
    })();
    work.catch(() => atlases.delete(key));
    atlases.set(key, work);
  }
  return atlases.get(key);
}
