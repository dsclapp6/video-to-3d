// Follows a moving camera through a video and maps what it sees, one frame at a time.
//
//   const t = new Tracker(width, height);
//   t.add(rgba, seconds) -> { state: "starting" | "tracking" | "lost", followed, keyframe }
//
// Corners are followed from the last saved frame ("keyframe") to the current one. Corners whose place in space is
// known give the camera pose. Once the view has changed enough, the frame is saved, new corners are placed, and
// recent cameras and points are adjusted together. A frame's `points` are where they were seen in the picture; a point's
// `seen` is the same spot corrected for the rolling shutter (see geometry.js).
import { bundle, center, compose, findPose, identity, invert, nudge, project, ray, solve, straighten, toCamera } from "./geometry.js";

const LEVELS = 5, R = 6, SIDE = 2 * R + 1, BIG = SIDE + 2;   // the patch compared around each corner

export function pyramid(rgba, w, h) {   // brightness at full, half, quarter... size
  let d = new Float32Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = .299 * rgba[i * 4] + .587 * rgba[i * 4 + 1] + .114 * rgba[i * 4 + 2];
  const out = [{ w, h, d }];
  while (out.length < LEVELS && Math.min(w, h) > 40) {
    const W = w >> 1, H = h >> 1, half = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0, a = 2 * y * w, o = y * W; x < W; x++, a += 2) half[o + x] = (d[a] + d[a + 1] + d[a + w] + d[a + w + 1]) / 4;
    out.push({ w: w = W, h: h = H, d: d = half });
  }
  return out;
}

// How sharp a frame is: the typical jump between neighbours a pixel apart, over that at four pixels.
export function sharpness({ w, h, d }) {
  let near = 0, far = 1;
  for (let y = 4; y < h - 4; y += 2) for (let x = 4, i = y * w + 4; x < w - 4; x += 2, i += 2) {
    near += Math.abs(d[i] - d[i + 1]) + Math.abs(d[i] - d[i + w]);
    far += Math.abs(d[i] - d[i + 4]) + Math.abs(d[i] - d[i + 4 * w]);
  }
  return near / far;
}

export function corners({ w, h, d }, taken, cell, limit) {   // the strongest corner in each empty cell
  const cw = Math.ceil(w / cell), ch = Math.ceil(h / cell), best = new Float32Array(cw * ch), at = new Int32Array(cw * ch);
  const gx = new Float32Array(w * h), gy = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let i = y * w + 1, e = i + w - 2; i < e; i++) { gx[i] = d[i + 1] - d[i - 1]; gy[i] = d[i + w] - d[i - w]; }
  for (let y = 10; y < h - 10; y += 2) for (let x = 10; x < w - 10; x += 2) {
    const c = Math.floor(y / cell) * cw + Math.floor(x / cell);
    if (taken[c]) continue;
    let a = 0, b = 0, e = 0;
    for (let v = -3; v <= 3; v++) for (let i = (y + v) * w + x - 3, n = i + 7; i < n; i++) { a += gx[i] * gx[i]; b += gx[i] * gy[i]; e += gy[i] * gy[i]; }
    const s = (a + e - Math.sqrt((a - e) ** 2 + 4 * b * b)) / 2;
    if (s > best[c]) { best[c] = s; at[c] = y * w + x; }
  }
  const list = [...best.keys()].filter(c => best[c] > 1500).sort((p, q) => best[q] - best[p]).slice(0, limit);
  return list.map(c => [at[c] % w, Math.floor(at[c] / w)]);
}

const patch = new Float32Array(BIG * BIG), gX = new Float32Array(SIDE * SIDE), gY = new Float32Array(SIDE * SIDE), seenPatch = new Float32Array(SIDE * SIDE);
function sample(img, x, y, ax, ay, bx, by, n, out) {   // an n by n patch around (x, y); a and b are its two axes
  const r = (n - 1) / 2, { w, h, d } = img, ex = r * (Math.abs(ax) + Math.abs(bx)), ey = r * (Math.abs(ay) + Math.abs(by));
  if (!(x - ex >= 0 && y - ey >= 0 && x + ex < w - 1 && y + ey < h - 1)) return false;
  for (let v = 0, o = 0; v < n; v++) {
    let px = x - r * ax + (v - r) * bx, py = y - r * ay + (v - r) * by;
    for (let u = 0; u < n; u++, o++, px += ax, py += ay) {
      const ix = px | 0, iy = py | 0, fx = px - ix, fy = py - iy, i = iy * w + ix;
      out[o] = (d[i] * (1 - fx) + d[i + 1] * fx) * (1 - fy) + (d[i + w] * (1 - fx) + d[i + w + 1] * fx) * fy;
    }
  }
  return true;
}
const stats = p => {
  let m = 0, s = 0;
  for (const v of p) m += v;
  m /= p.length;
  for (const v of p) s += (v - m) ** 2;
  return [m, Math.sqrt(s / p.length) + .5];
};

// Find the patch at A(ax, ay) in picture B, starting from (bx, by). `warp` maps steps in B to steps in A.
// Returns [x, y, similarity], or null.
export function follow(A, B, ax, ay, bx, by, warp = [1, 0, 0, 1], top = 3) {
  const zoom = Math.sqrt(Math.abs(warp[0] * warp[3] - warp[1] * warp[2])), drop = Math.max(0, Math.round(Math.log2(zoom)));
  let like = -1;
  for (let l = Math.min(top, B.length - 1); l >= 0; l--) {
    const la = Math.min(l + drop, A.length - 1), s = 1 / (1 << l), sa = 1 / (1 << la), k = sa / s;
    let ok = sample(A[la], (ax + .5) * sa - .5, (ay + .5) * sa - .5, warp[0] * k, warp[2] * k, warp[1] * k, warp[3] * k, BIG, patch);
    if (!ok) { if (l) continue; return null; }
    let hxx = 0, hxy = 0, hyy = 0;
    const core = new Float32Array(SIDE * SIDE);
    for (let v = 0, o = 0; v < SIDE; v++) for (let u = 0; u < SIDE; u++, o++) {
      const i = (v + 1) * BIG + u + 1, x = gX[o] = (patch[i + 1] - patch[i - 1]) / 2, y = gY[o] = (patch[i + BIG] - patch[i - BIG]) / 2;
      core[o] = patch[i]; hxx += x * x; hxy += x * y; hyy += y * y;
    }
    const det = hxx * hyy - hxy * hxy;
    if (det < 1e-3 * (hxx + hyy) ** 2 || hxx + hyy < 30) { if (l) continue; return null; }
    const [ma, sdA] = stats(core);
    let x = (bx + .5) * s - .5, y = (by + .5) * s - .5;
    const x0 = x, y0 = y;
    for (let it = 0; it < 12; it++) {
      ok = sample(B[l], x, y, 1, 0, 0, 1, SIDE, seenPatch);
      if (!ok) break;
      const [mb, sdB] = stats(seenPatch), gain = sdA / sdB;
      let rx = 0, ry = 0;
      like = 0;
      for (let o = 0; o < core.length; o++) {
        const p = core[o] - ma, q = seenPatch[o] - mb, e = p - q * gain;
        rx += e * gX[o]; ry += e * gY[o]; like += p * q;
      }
      like /= core.length * sdA * sdB;
      const dx = (hyy * rx - hxy * ry) / det, dy = (hxx * ry - hxy * rx) / det;
      x += dx; y += dy;
      if (dx * dx + dy * dy < 4e-4) break;
    }
    if (!ok) { if (l) continue; return null; }
    if (Math.hypot(x - x0, y - y0) < 2 * R) { bx = (x + .5) / s - .5; by = (y + .5) / s - .5; } else if (!l) return null;
  }
  return [bx, by, like];
}

// How the whole picture slid and rolled between two frames, from tiny copies: [dx, dy, roll] in full-size pixels.
export function slide(A, B, guess = [0, 0, 0]) {
  let [dx, dy, roll] = guess;
  for (let l = Math.min(4, A.length - 1); l >= 3 && l >= 0; l--) {
    const { w, h, d } = A[l], e = B[l].d, s = 1 << l, cx = (w - 1) / 2, cy = (h - 1) / 2, r = cy;
    let x0 = dx / s, y0 = dy / s;
    for (let it = 0; it < 20; it++) {
      const H = new Float64Array(16), g = new Float64Array(4), c = Math.cos(roll), q = Math.sin(roll);
      let n = 0, ma = 0, mb = 0;
      for (let pass = 0; pass < 2; pass++) {
        for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
          const X = x - cx, Y = y - cy, u = c * X - q * Y + cx + x0, v = q * X + c * Y + cy + y0;
          if (!(u >= 0 && v >= 0 && u < w - 1 && v < h - 1)) continue;
          const i = y * w + x, a = u | 0, b = v | 0, fu = u - a, fv = v - b, o = b * w + a;
          const val = (e[o] * (1 - fu) + e[o + 1] * fu) * (1 - fv) + (e[o + w] * (1 - fu) + e[o + w + 1] * fu) * fv;
          if (!pass) { n++; ma += d[i]; mb += val; continue; }
          const diff = d[i] - ma - val + mb, k = 1 / (1 + (diff / 20) ** 2);
          const gx = (d[i + 1] - d[i - 1]) / 2, gy = (d[i + w] - d[i - w]) / 2, j = [gx, gy, (gy * X - gx * Y) / r];
          for (let a = 0; a < 3; a++) { g[a] += k * j[a] * diff; for (let b = 0; b <= a; b++) H[a * 3 + b] += k * j[a] * j[b]; }
        }
        if (n < w * h * .3) return [0, 0, 0];
        if (!pass) { ma /= n; mb /= n; }
      }
      for (let a = 0; a < 3; a++) H[a * 4] += 1 + H[a * 4] * 1e-3;
      if (!solve(H, g, 3)) break;
      x0 += c * g[0] - q * g[1]; y0 += q * g[0] + c * g[1]; roll += g[2] / r;
      if (Math.hypot(g[0], g[1], g[2]) < .01) break;
    }
    dx = x0 * s; dy = y0 * s;
  }
  return [dx, dy, roll];
}

const median = a => a.length ? Float64Array.from(a).sort()[a.length >> 1] : 0;
const angle = (a, b, X) => {   // between two lines of sight to X
  const p = [X[0] - a[0], X[1] - a[1], X[2] - a[2]], q = [X[0] - b[0], X[1] - b[1], X[2] - b[2]];
  return Math.acos(Math.min(1, (p[0] * q[0] + p[1] * q[1] + p[2] * q[2]) / Math.hypot(...p) / Math.hypot(...q)));
};

export class Tracker {
  constructor(w, h) {
    Object.assign(this, { w, h, frames: [], points: [], state: "starting", T: identity(), step: identity(), sharp: [], log: [], lostFor: 0 });
    this.lens = { f: .78 * Math.max(w, h), k: 0, cx: w / 2 - .5, cy: h / 2 - .5 };   // a typical phone, corrected later
    this.guess = this.lens.f;
    this.cell = Math.max(w, h) / 28;
  }

  // Phones read rows along the long side of the picture, also when held upright.
  row(x, y) { return (this.h > this.w ? x / this.w : y / this.h) - .5; }
  pair(m) { return { X: m.pt.X, x: m.x, y: m.y, row: this.row(m.x, m.y) }; }
  link(pt, id, x, y) {
    const f = this.frames[id], z = pt.X ? toCamera(f.T, pt.X, new Float64Array(3))[2] : f.depth;
    f.points.set(pt, [x, y]);
    pt.seen.set(id, f.rate ? straighten(x, y, this.row(x, y), z > 0 ? z : f.depth, f.rate, this.lens) : [x, y]);
  }

  add(rgba, time) {
    const pyr = pyramid(rgba, this.w, this.h), s = sharpness(pyr[0]);
    this.sharp.push(s);
    if (this.sharp.length > 15) this.sharp.shift();
    const now = { pyr, time, rgba, crisp: s >= .9 * median(this.sharp) };
    if (this.state === "starting") return this.start(now);
    return this.track(now);
  }

  // ---- getting going: no map yet ----
  begin(now) {
    this.base = now;
    this.last = now.pyr;
    this.seeds = corners(now.pyr[0], new Uint8Array(1e4), this.cell, 700).map(([x, y]) => ({ x, y, u: x, v: y, path: [] }));
    this.trail = [];
  }

  start(now) {
    if (!this.base) { this.begin(now); return this.report(0); }
    const [dx, dy, roll] = slide(this.last, now.pyr), c = Math.cos(roll), q = Math.sin(roll), { cx, cy } = this.lens;   // where everything jumped to
    this.last = now.pyr;
    for (const s of this.seeds) { const X = s.u - cx, Y = s.v - cy; s.u = c * X - q * Y + cx + dx; s.v = q * X + c * Y + cy + dy; }
    const live = this.seeds.filter(s => {
      const r = follow(this.base.pyr, now.pyr, s.x, s.y, s.u, s.v);
      if (!r || r[2] < .75) return false;
      [s.u, s.v] = r;
      s.path.push([r[0], r[1]]);
      return true;
    });
    this.seeds = live;
    this.trail.push(now);
    const moved = median(live.map(s => Math.hypot(s.u - s.x, s.v - s.y))) / this.w;
    if (live.length < 60 || moved > .3) { this.begin(now); return this.report(live.length); }
    if (moved > .03 && this.trail.length >= 4 && this.trail.length % 2 === 0 && this.bootstrap()) { this.state = "tracking"; return this.report(live.length, true); }
    return this.report(live.length);
  }

  // Try several first guesses of which way the camera moved, and keep the one that explains six frames best.
  bootstrap() {
    const n = this.trail.length, use = [...new Set([1, 2, 3, 4, 5, 6].map(i => Math.round(i * n / 6) - 1).filter(i => i >= 0))], seeds = this.seeds;
    const pool = seeds.length > 250 ? seeds.filter((_, i) => i % Math.ceil(seeds.length / 250) === 0) : seeds;
    const seen = [];
    pool.forEach((s, j) => { seen.push(0, j, s.x, s.y); use.forEach((f, c) => seen.push(c + 1, j, ...s.path[f])); });
    const tries = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].map(dir => {
      const cams = [{ T: identity(), fixed: true }, ...use.map((_, i) => ({ T: Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1, ...dir.map(d => .12 * d * (i + 1) / use.length)) }))];
      const pts = pool.map(s => Float64Array.of(...ray(s.x, s.y, this.lens), 1)), lens = { ...this.lens };
      const err = bundle(cams, pts, seen, lens, { rounds: 25 });
      const ends = [center(cams[0].T), center(cams.at(-1).T)], p = new Float64Array(3);
      const good = pts.filter(X => X[2] > 0 && toCamera(cams.at(-1).T, X, p)[2] > 0);
      return { cams, err, good: good.length / pts.length, angle: median(good.map(X => angle(...ends, X))) * 180 / Math.PI };
    }).filter(t => t.good > .9).sort((a, b) => a.err - b.err);
    const best = tries[0];
    if (!best || best.err > .0032 * Math.max(this.w, this.h) || best.angle < 2) return false;
    const a = center(best.cams.at(-1).T), la = Math.hypot(...a);
    const rival = tries.find(t => { const b = center(t.cams.at(-1).T); return (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / la / Math.hypot(...b) < .9; });
    if (rival && rival.err < 1.15 * best.err) return false;   // two different stories fit: wait for more movement

    const poses = [identity(), ...best.cams.slice(1).map(c => c.T)], shots = [this.base, ...use.map(i => this.trail[i])];
    const keep = [0, poses.length >> 1, poses.length - 1];
    for (const i of keep) this.frames.push({ ...shots[i], T: poses[i], points: new Map() });
    for (const s of seeds) {
      const pt = { X: null, seen: new Map([[0, [s.x, s.y]]]) };
      keep.slice(1).forEach((k, c) => pt.seen.set(c + 1, s.path[use[k - 1]]));
      this.points.push(pt);
      this.place(pt);
    }
    this.rescale();
    this.index();
    this.adjust(this.frames.map((_, i) => i), { rounds: 15 });
    this.T = this.frames.at(-1).T;
    this.step = identity();
    this.grow();
    this.base = this.last = this.trail = this.seeds = null;
    return true;
  }

  rescale() {   // a video has no real size, so make the typical distance 1
    const p = new Float64Array(3), T = this.frames[0].T, s = 1 / median(this.points.filter(q => q.X).map(q => toCamera(T, q.X, p)[2]));
    for (const q of this.points) if (q.X) q.X = q.X.map(v => v * s);
    for (const f of this.frames) { f.T = f.T.slice(); for (let i = 9; i < 12; i++) f.T[i] *= s; }
  }

  index() {   // which points each saved frame sees
    for (const f of this.frames) f.points = new Map();
    for (const p of this.points) for (const [f, xy] of p.seen) this.frames[f].points.set(p, xy);
  }

  // ---- placing a point from the frames that saw it ----
  place(pt, retry = true) {
    const A = new Float64Array(9), b = new Float64Array(3), eyes = [];
    for (const [f, [x, y]] of pt.seen) {   // the spot nearest to all lines of sight
      const T = this.frames[f].T, [rx, ry] = ray(x, y, this.lens), n = Math.hypot(rx, ry, 1), c = center(T);
      const d = [0, 1, 2].map(k => (T[k] * rx + T[3 + k] * ry + T[6 + k]) / n), dot = d[0] * c[0] + d[1] * c[1] + d[2] * c[2];
      for (let i = 0; i < 3; i++) { for (let j = 0; j < 3; j++) A[i * 3 + j] += (i === j) - d[i] * d[j]; b[i] += c[i] - d[i] * dot; }
      eyes.push(c);
    }
    const det = A[0] * (A[4] * A[8] - A[5] * A[7]) - A[1] * (A[3] * A[8] - A[5] * A[6]) + A[2] * (A[3] * A[7] - A[4] * A[6]);
    if (!(Math.abs(det) > 1e-9)) return false;
    const X = Float64Array.of(
      (b[0] * (A[4] * A[8] - A[5] * A[7]) - A[1] * (b[1] * A[8] - A[5] * b[2]) + A[2] * (b[1] * A[7] - A[4] * b[2])) / det,
      (A[0] * (b[1] * A[8] - A[5] * b[2]) - b[0] * (A[3] * A[8] - A[5] * A[6]) + A[2] * (A[3] * b[2] - b[1] * A[6])) / det,
      (A[0] * (A[4] * b[2] - b[1] * A[7]) - A[1] * (A[3] * b[2] - b[1] * A[6]) + b[0] * (A[3] * A[7] - A[4] * A[6])) / det);
    let wide = 0;
    for (const a of eyes) for (const c of eyes) wide = Math.max(wide, angle(a, c, X));
    if (wide < .026) return false;   // under 1.5 degrees says little about depth
    let worst = 0, off;
    for (const [f, [x, y]] of pt.seen) {
      const s = project(this.frames[f].T, X, this.lens), e = s ? Math.hypot(s[0] - x, s[1] - y) : Infinity;
      if (e > worst) { worst = e; off = f; }
    }
    if (worst > 3) {   // the sightings disagree: drop the worst one, or start over from the latest
      const last = Math.max(...pt.seen.keys());
      const drop = retry && pt.seen.size > 3 && off !== last ? [off] : [...pt.seen.keys()].filter(f => f !== last);
      for (const f of drop) { pt.seen.delete(f); this.frames[f].points.delete(pt); }
      return drop.length === 1 && pt.seen.size > 1 && this.place(pt, false);
    }
    pt.X = X;
    return true;
  }

  // ---- following, once there is a map ----
  track(now) {
    const key = this.frames.at(-1), known = [...key.points.keys()].filter(p => p.X).length;
    const predicted = this.turned(this.T, this.before ?? key.pyr, now.pyr);
    this.before = now.pyr;
    let { live, pose } = this.locate(key, now, predicted, true);
    if (pose.count < .6 * live.filter(m => m.pt.X).length) {   // a poor fit: look again from where that put us
      const again = this.locate(key, now, pose.count > 12 ? pose.T : compose(this.step, this.T), false);
      if (again.pose.count > pose.count) ({ live, pose } = again);
    }
    if (pose.count < Math.max(15, .3 * Math.min(known, 150))) {
      const back = this.recover(now);
      if (!back) {
        this.state = "lost";
        this.lostFor++;
        this.step = identity();
        return this.report(pose.count);
      }
      pose = back.pose;
      live = back.live;
    }
    if (this.state === "lost") { this.state = "tracking"; this.lostFor = 0; this.step = identity(); }
    else this.step = compose(pose.T, invert(this.T));
    this.T = pose.T;
    this.rate = pose.rate;
    let k = 0;
    live = live.filter(m => !m.pt.X || pose.inliers[k++]);
    this.live = live;

    const depth = median(live.filter(m => m.pt.X).map(m => toCamera(this.T, m.pt.X, new Float64Array(3))[2])) || 1;
    const a = center(this.T), b = center(key.T), shift = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / depth;
    const turn = Math.acos(Math.min(1, this.T[6] * key.T[6] + this.T[7] * key.T[7] + this.T[8] * key.T[8]));
    const due = shift > .07 || turn > .17 || pose.count < .55 * known || pose.count < 50;
    const urgent = shift > .14 || turn > .3 || pose.count < .35 * known;
    const save = due && (now.crisp || urgent) && (shift > .015 || turn > .04);
    if (save) this.save(Object.assign(now, { rate: pose.rate, depth }), live);
    this.log.push({ time: now.time, T: this.T });
    return this.report(pose.count, save);
  }

  turned(T, from, to) {   // the pose after the turn that explains how the picture slid
    const [dx, dy, roll] = slide(from, to), f = this.lens.f;
    return nudge(T, [-dy / f, dx / f, roll, 0, 0, 0]);
  }

  locate(key, now, T, warm) {
    const live = this.match(key, now, T, warm);
    return { live, pose: findPose(T, live.filter(m => m.pt.X).map(m => this.pair(m)), this.lens, { rounds: 15 }) };
  }

  // Look for a saved frame's corners in the current picture.
  match(key, now, T, warm) {
    const out = [];
    for (const [pt, [x, y]] of key.points) {
      let start = warm && pt.at && pt.at.key === key ? pt.at : { x, y };
      if (pt.X) { const s = project(T, pt.X, this.lens); if (s) start = { x: s[0], y: s[1] }; }
      const r = follow(key.pyr, now.pyr, x, y, start.x, start.y);
      if (!r || r[2] < .7) { if (warm) pt.at = null; continue; }
      if (warm) pt.at = { key, x: r[0], y: r[1] };
      out.push({ pt, x: r[0], y: r[1] });
    }
    return out;
  }

  // Lost: compare a thumbnail with every saved frame and try to pick up from the most alike.
  recover(now) {
    const small = thumb(now.pyr);
    const alike = this.frames.map(f => ({ f, s: similarity(f.thumb ??= thumb(f.pyr), small) })).sort((a, b) => b.s - a.s).slice(0, 3);
    for (const { f } of alike) {
      const { live, pose } = this.locate(f, now, this.turned(f.T, f.pyr, now.pyr), false);
      if (pose.count >= 25 && pose.count > .5 * live.filter(m => m.pt.X).length) return { pose, live };
    }
    return null;
  }

  save(now, live) {
    const id = this.frames.length, pyr = now.pyr.map(l => ({ ...l, d: Uint8ClampedArray.from(l.d) }));   // bytes: a quarter of the memory
    const frame = { ...now, pyr, T: this.T, points: new Map() };
    this.frames.push(frame);
    for (const m of live) this.link(m.pt, id, m.x, m.y);
    this.reobserve(frame, id);
    for (const pt of frame.points.keys()) if (!pt.X) this.place(pt);
    const near = Array.from({ length: Math.min(id + 1, 8) }, (_, i) => id - i);
    this.adjust(near, { rounds: 6 });
    if (id < 20 ? id % 4 === 0 : id % 12 === 0) this.adjust(this.frames.map((_, i) => i), { rounds: 8, freeLens: true });
    this.T = frame.T;
    this.grow();
  }

  // Older points that should be in view but weren't being followed: look for them where they should appear.
  reobserve(frame, id) {
    const { w, h, cell } = this, cw = Math.ceil(w / cell), taken = new Uint8Array(cw * Math.ceil(h / cell));
    const at = (x, y) => Math.floor(y / cell) * cw + Math.floor(x / cell);
    for (const [x, y] of frame.points.values()) taken[at(x, y)] = 1;
    const eye = center(frame.T), found = [];
    for (const pt of this.points) {
      if (!pt.X || frame.points.has(pt)) continue;
      const s = project(frame.T, pt.X, this.lens);
      if (!s || s[0] < 12 || s[1] < 12 || s[0] > w - 12 || s[1] > h - 12 || taken[at(s[0], s[1])]) continue;
      let from = null, small = .7;   // the saved frame that saw it from the most similar direction
      for (const f of pt.seen.keys()) { const a = angle(eye, center(this.frames[f].T), pt.X); if (a < small) { small = a; from = f; } }
      if (from === null) continue;
      const old = this.frames[from], warp = this.warp(old, frame, pt, s);
      if (!warp) continue;
      const r = follow(old.pyr, frame.pyr, ...old.points.get(pt), s[0], s[1], warp, 2);
      if (!r || r[2] < .8 || Math.hypot(r[0] - s[0], r[1] - s[1]) > 14) continue;
      taken[at(s[0], s[1])] = 1;
      found.push({ pt, x: r[0], y: r[1] });
    }
    if (found.length < 5) return;
    const all = [...[...frame.points].filter(([p]) => p.X).map(([pt, [x, y]]) => ({ pt, x, y })), ...found].map(m => this.pair(m));
    const pose = findPose(frame.T, all, this.lens, { limit: 4 }), from = all.length - found.length;
    frame.T = pose.T;
    frame.rate = pose.rate;
    found.forEach((m, i) => pose.inliers[from + i] && this.link(m.pt, id, m.x, m.y));
  }

  // How a flat patch facing the old camera stretches in the new one.
  warp(a, b, pt, s) {
    const p = toCamera(a.T, pt.X, new Float64Array(3)), inv = invert(a.T), e = 4 * p[2] / this.lens.f, ends = [];
    for (const [dx, dy] of [[e, 0], [0, e]]) {
      const q = project(b.T, toCamera(inv, [p[0] + dx, p[1] + dy, p[2]], new Float64Array(3)), this.lens);
      if (!q) return null;
      ends.push([(q[0] - s[0]) / 4, (q[1] - s[1]) / 4]);
    }
    const [[a0, a1], [b0, b1]] = ends, det = a0 * b1 - a1 * b0;
    if (det < .1 || det > 10) return null;
    return [b1 / det, -b0 / det, -a1 / det, a0 / det];
  }

  grow() {   // pick new corners where the last saved frame has none
    const frame = this.frames.at(-1), id = this.frames.length - 1, { w, h, cell } = this, cw = Math.ceil(w / cell), taken = new Uint8Array(cw * Math.ceil(h / cell));
    for (const [x, y] of frame.points.values()) taken[Math.floor(y / cell) * cw + Math.floor(x / cell)] = 1;
    for (const [x, y] of corners(frame.pyr[0], taken, cell, 700 - frame.points.size)) {
      const pt = { X: null, seen: new Map() };
      this.points.push(pt);
      this.link(pt, id, x, y);
    }
  }

  // Adjust these frames and every point they see. Other frames that saw those points hold still.
  adjust(ids, options = {}) {
    const moving = new Set(ids), all = ids.length === this.frames.length, pts = new Set();
    for (const i of ids) for (const p of this.frames[i].points.keys()) if (p.X && p.seen.size > 1) pts.add(p);
    const list = [...pts], use = new Map(), cams = [], seen = [];
    const anchor = all ? new Set([0]) : new Set();
    list.forEach((p, j) => p.seen.forEach(([x, y], f) => {
      if (!use.has(f)) { use.set(f, cams.length); cams.push({ T: this.frames[f].T, fixed: !moving.has(f) || anchor.has(f), f }); }
      seen.push(use.get(f), j, x, y);
    }));
    if (cams.length < 2) return 0;
    if (!cams.some(c => c.fixed)) cams.reduce((a, b) => a.f < b.f ? a : b).fixed = true;
    const X = list.map(p => p.X), err = bundle(cams, X, seen, this.lens, { lensPrior: { f: this.guess, weight: 1 }, ...options });
    for (const c of cams) this.frames[c.f].T = c.T;
    list.forEach((p, j) => {
      p.X = X[j];
      for (const [f, [x, y]] of p.seen) {
        const s = project(this.frames[f].T, p.X, this.lens);
        if (!s || Math.hypot(s[0] - x, s[1] - y) > 3) { p.seen.delete(f); this.frames[f].points.delete(p); }
      }
      if (p.seen.size < 2) p.X = null;
    });
    const last = this.frames.length - 1;
    this.points = this.points.filter(p => {
      if (p.X || p.seen.has(last)) return true;
      for (const f of p.seen.keys()) this.frames[f].points.delete(p);
      return false;
    });
    return err;
  }

  finish() {   // one last adjustment of everything, with the lens
    let err = 0;
    if (this.frames.length > 2) for (let i = 0; i < 3; i++) err = this.adjust(this.frames.map((_, i) => i), { rounds: 15, freeLens: true });
    return err;
  }

  // A saved frame as a perfect camera would have taken it: straight lines, all rows at once. Black where nothing was seen.
  photo(frame) {
    const { w, h, lens } = this, src = frame.rgba, out = new Uint8Array(w * h * 4), still = identity(), rate = frame.rate ?? new Float64Array(6), z = frame.depth || 1;
    const bands = Array.from({ length: 33 }, (_, i) => nudge(still, rate.map(v => v * (i / 32 - .5))));
    for (let y = 0, o = 0; y < h; y++) for (let x = 0; x < w; x++, o += 4) {
      const M = bands[Math.round((this.row(x, y) + .5) * 32)], a = (x - lens.cx) / lens.f, b = (y - lens.cy) / lens.f;
      const Z = M[6] * a + M[7] * b + M[8] + M[11] / z, p = (M[0] * a + M[1] * b + M[2] + M[9] / z) / Z, q = (M[3] * a + M[4] * b + M[5] + M[10] / z) / Z;
      const d = lens.f * (1 + lens.k * (p * p + q * q)), u = p * d + lens.cx, v = q * d + lens.cy;
      if (!(u >= 0 && v >= 0 && u < w - 1 && v < h - 1)) continue;
      const i = u | 0, j = v | 0, f = u - i, g = v - j, n = (j * w + i) * 4;
      for (let c = 0; c < 3; c++) out[o + c] = (src[n + c] * (1 - f) + src[n + 4 + c] * f) * (1 - g) + (src[n + w * 4 + c] * (1 - f) + src[n + w * 4 + 4 + c] * f) * g + .5;
      out[o + 3] = 255;
    }
    return out;
  }

  // the placed points a saved frame sees, as [x, y, depth, ...] in that corrected picture
  depths(frame) {
    const out = [], p = new Float64Array(3);
    for (const pt of frame.points.keys()) {
      if (!pt.X || pt.seen.size < 3) continue;
      toCamera(frame.T, pt.X, p);
      if (p[2] > .05) out.push(p[0] / p[2] * this.lens.f + this.lens.cx, p[1] / p[2] * this.lens.f + this.lens.cy, p[2]);
    }
    return Float32Array.from(out);
  }

  // what is being followed right now, as [x, y, 1 if its place is known, ...]
  dots() {
    const now = this.seeds ? this.seeds.map(s => [s.u, s.v, 0]) : this.state === "tracking" && this.live ? this.live.map(m => [m.x, m.y, m.pt.X ? 1 : 0]) : [];
    return Float32Array.from(now.flat());
  }

  // the map itself, as [x, y, z, red, green, blue, ...] with colors from 0 to 1
  cloud() {
    const out = [];
    for (const pt of this.points) {
      if (!pt.X || pt.seen.size < 3) continue;
      const f = this.frames[pt.seen.keys().next().value], at = f.points.get(pt);
      if (!at) continue;
      const i = (Math.round(at[1]) * this.w + Math.round(at[0])) * 4;
      out.push(...pt.X, f.rgba[i] / 255, f.rgba[i + 1] / 255, f.rgba[i + 2] / 255);
    }
    return Float32Array.from(out);
  }

  report(followed, keyframe = false) { return { state: this.state, followed, keyframe }; }
}

function thumb(pyr) {   // about 40 pixels wide, with brightness and contrast evened out
  const { d } = pyr.at(-1), [m, s] = stats(d);
  return d.map(v => (v - m) / s);
}
function similarity(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s / a.length; }
