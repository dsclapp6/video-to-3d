// Camera geometry. A pose is 12 numbers, world to camera: rotation (row by row), then translation.
// The camera looks along +z with y down. A lens is {f, k, cx, cy}: focal length, one distortion term, center.

export const identity = () => Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0);

export function toCamera(T, X, out) {
  const x = X[0], y = X[1], z = X[2];
  out[0] = T[0] * x + T[1] * y + T[2] * z + T[9];
  out[1] = T[3] * x + T[4] * y + T[5] * z + T[10];
  out[2] = T[6] * x + T[7] * y + T[8] * z + T[11];
  return out;
}

export function compose(A, B) {   // apply B first, then A
  const out = new Float64Array(12);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) out[r * 3 + c] = A[r * 3] * B[c] + A[r * 3 + 1] * B[3 + c] + A[r * 3 + 2] * B[6 + c];
    out[9 + r] = A[r * 3] * B[9] + A[r * 3 + 1] * B[10] + A[r * 3 + 2] * B[11] + A[9 + r];
  }
  return out;
}

export function invert(T) {
  const out = Float64Array.of(T[0], T[3], T[6], T[1], T[4], T[7], T[2], T[5], T[8], 0, 0, 0);
  for (let r = 0; r < 3; r++) out[9 + r] = -(out[r * 3] * T[9] + out[r * 3 + 1] * T[10] + out[r * 3 + 2] * T[11]);
  return out;
}

export const add = (a, b, s = 1) => a.map((v, i) => v + b[i] * s), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], unit = a => { const l = Math.hypot(...a) || 1; return a.map(v => v / l); };

// where the camera stood
export const center = T => [0, 1, 2].map(c => -(T[c] * T[9] + T[3 + c] * T[10] + T[6 + c] * T[11]));

// How far is the eye from the filmed path? 1 is a quarter of the path's width, or .12 on a long walk (a unit is the usual
// distance to the scene).
export function filmed(poses) {
  const eyes = poses.map(center), reach = Math.max(.05, Math.min(.12, .25 * Math.max(...eyes.flatMap(a => eyes.map(b => Math.hypot(...add(a, b, -1)))))));
  return eye => Math.min(...eyes.map(e => Math.hypot(...add(eye, e, -1)))) / reach;
}
const COLS = 14, ROWS = 10, clamp = v => Math.max(0, Math.min(1, v));
// How much of a view the footage can't back up, from 0 to 1. A spot counts as backed up when two or more photos show it
// from nearly the same direction, and not from much farther away. shots: [{ T, lens }], w by h pixels each. data: the splats, as for View.set.
export function backing(shots, w, h, data) {
  const some = shots.filter((_, i) => i % Math.ceil(shots.length / 40) === 0), eyes = some.map(s => center(s.T)), spots = [], n = data.length / 12, step = Math.max(1, Math.floor(n / 4000));
  for (let i = 0; i < n; i += step) if (data[i * 12 + 7] > .25) spots.push(data[i * 12], data[i * 12 + 1], data[i * 12 + 2]);
  const depth = new Float64Array(COLS * ROWS), p = new Float64Array(3);
  return (T, right, down) => {   // right, down: how far the view reaches to the side and down, one unit ahead
    depth.fill(Infinity);
    for (let i = 0; i < spots.length; i += 3) {   // the nearest thing in each part of the view
      toCamera(T, [spots[i], spots[i + 1], spots[i + 2]], p);
      const x = Math.floor((p[0] / p[2] / right + 1) / 2 * COLS), y = Math.floor((p[1] / p[2] / down + 1) / 2 * ROWS);
      if (p[2] > .1 && x >= 0 && y >= 0 && x < COLS && y < ROWS) depth[y * COLS + x] = Math.min(depth[y * COLS + x], p[2]);
    }
    const known = depth.filter(Number.isFinite).sort(), usual = known.length ? known[known.length >> 1] : 1, eye = center(T);
    let bad = 0;
    for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) {
      const z = Number.isFinite(depth[y * COLS + x]) ? depth[y * COLS + x] : usual, a = ((x + .5) / COLS * 2 - 1) * right * z, b = ((y + .5) / ROWS * 2 - 1) * down * z;
      const X = [0, 1, 2].map(k => eye[k] + T[k] * a + T[3 + k] * b + T[6 + k] * z), far = Math.hypot(...add(X, eye, -1));
      let seen = 0;
      for (let i = 0; i < some.length && seen < 2; i++) {
        const { T: P, lens } = some[i];
        toCamera(P, X, p);
        if (p[2] < .05) continue;
        const u = p[0] / p[2] * lens.f + lens.cx, v = p[1] / p[2] * lens.f + lens.cy, inside = clamp(Math.min(u, v, w - u, h - v) / (.03 * w) + .5);
        if (!inside) continue;
        const d = add(X, eyes[i], -1), away = Math.hypot(...d), turn = Math.acos(Math.min(1, dot(d, add(X, eye, -1)) / away / far));
        seen += inside * clamp((.33 - turn) / .15) * clamp((far / away - .25) / .15);
      }
      bad += 1 - Math.min(1, seen / 2);
    }
    return bad / COLS / ROWS;
  };
}
// Fade the blobs hardly any photo saw, and drop those that disappear: the ones hanging in front of the camera and the huge smears.
export function fade(data, shots, w, h) {
  const out = data.slice(), some = shots.filter((_, i) => i % Math.ceil(shots.length / 80) === 0), rare = Math.max(2, Math.min(4, some.length / 12)), p = new Float64Array(3);
  let kept = 0;
  for (let o = 0; o < out.length; o += 12) {
    let seen = 0, near = Infinity;
    const X = [out[o], out[o + 1], out[o + 2]], big = Math.max(out[o + 4], out[o + 5], out[o + 6]);
    for (const { T, lens } of some) {
      toCamera(T, X, p);
      near = Math.min(near, Math.hypot(...p));
      if (p[2] < .05) continue;
      const u = p[0] / p[2] * lens.f + lens.cx, v = p[1] / p[2] * lens.f + lens.cy;
      if (u > 0 && v > 0 && u < w && v < h) seen++;
    }
    out[o + 7] *= clamp(seen / rare) * clamp((near - .06) / .06) * clamp(2 - big / near / .2);
    if (out[o + 7] >= .02) { out.copyWithin(kept, o, o + 12); kept += 12; }
  }
  return out.slice(0, kept);
}
// The colors of the photos by direction, blurred until nothing is recognizable: what to show where nobody filmed.
// Returns a W by H map (RGBA) of all directions, left to right around the first photo's up, top to bottom.
export function surroundings(shots, W = 48, H = 24) {
  let map = new Float64Array(W * H * 4);
  for (const { T, lens, small } of shots) for (let i = 0; i < small.length; i += 5) {
    const x = (small[i] - lens.cx) / lens.f, y = (small[i + 1] - lens.cy) / lens.f, d = unit([0, 1, 2].map(k => T[k] * x + T[3 + k] * y + T[6 + k]));
    const o = (Math.min(H - 1, Math.floor(Math.acos(-d[1]) / Math.PI * H)) * W + (Math.floor((Math.atan2(d[0], d[2]) / Math.PI / 2 + .5) * W) % W)) * 4;
    for (let k = 0; k < 3; k++) map[o + k] += small[i + 2 + k];
    map[o + 3]++;
  }
  for (let i = 0; i < W * H; i++) { const n = map[i * 4 + 3]; if (n) for (let k = 0; k < 4; k++) map[i * 4 + k] /= n; }
  for (let round = 0; round < 60; round++) {   // spread outward and smooth; what was filmed keeps most of its color
    const next = new Float64Array(map.length);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (const [a, b, m] of [[0, 0, 2], [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1]]) {
      const o = (y * W + x) * 4, i = (Math.max(0, Math.min(H - 1, y + b)) * W + (x + a + W) % W) * 4, wide = m * (map[i + 3] || 0);
      for (let k = 0; k < 3; k++) next[o + k] += map[i + k] * wide;
      next[o + 3] += wide;
    }
    for (let i = 0; i < next.length; i += 4) if (next[i + 3]) { for (let k = 0; k < 3; k++) next[i + k] /= next[i + 3]; next[i + 3] = Math.min(1, next[i + 3]); }
    if (round >= 6 && map.every((v, i) => i % 4 !== 3 || v)) { map = next; break; }
    map = next;
  }
  return Uint8Array.from(map, (v, i) => i % 4 === 3 ? 255 : Math.round(v));
}
// Up to 1 a move is free. Past that it shrinks, to nothing at 1.6.
export const give = far => Math.max(0, Math.min(1, (1.6 - far) / .6));

// a small motion (turn wx wy wz, shift vx vy vz) applied on the camera side
export function nudge(T, d, o = 0) {
  const a = d[o], b = d[o + 1], c = d[o + 2], t2 = a * a + b * b + c * c, t = Math.sqrt(t2);
  const s = t < 1e-8 ? 1 : Math.sin(t) / t, k = t < 1e-8 ? .5 : (1 - Math.cos(t)) / t2;
  return compose(Float64Array.of(
    1 - k * (b * b + c * c), k * a * b - s * c, k * a * c + s * b,
    k * a * b + s * c, 1 - k * (a * a + c * c), k * b * c - s * a,
    k * a * c - s * b, k * b * c + s * a, 1 - k * (a * a + b * b), d[o + 3], d[o + 4], d[o + 5]), T);
}

const P = new Float64Array(3);
export function project(T, X, lens) {   // null when behind the camera
  toCamera(T, X, P);
  return P[2] < 1e-6 ? null : onto(P, lens);
}
function onto(p, lens) {
  const x = p[0] / p[2], y = p[1] / p[2], d = lens.f * (1 + lens.k * (x * x + y * y));
  return [x * d + lens.cx, y * d + lens.cy, p[2]];
}

export function ray(u, v, lens) {   // undo the lens: the direction (x, y, 1) a pixel looks along
  const a = (u - lens.cx) / lens.f, b = (v - lens.cy) / lens.f;
  let x = a, y = b;
  for (let i = 0; i < 5; i++) { const d = 1 + lens.k * (x * x + y * y); x = a / d; y = b / d; }
  return [x, y];
}

// solve A x = b in place for a symmetric positive A (n by n); false if A is not positive
export function solve(A, b, n) {
  for (let j = 0; j < n; j++) {
    const rj = j * n;
    let d = A[rj + j];
    for (let k = 0; k < j; k++) d -= A[rj + k] * A[rj + k];
    if (!(d > 1e-14)) return false;
    A[rj + j] = d = Math.sqrt(d);
    for (let i = j + 1; i < n; i++) {
      const ri = i * n;
      let s = A[ri + j];
      for (let k = 0; k < j; k++) s -= A[ri + k] * A[rj + k];
      A[ri + j] = s / d;
    }
  }
  for (let i = 0; i < n; i++) { let s = b[i]; for (let k = 0; k < i; k++) s -= A[i * n + k] * b[k]; b[i] = s / A[i * n + i]; }
  for (let i = n - 1; i >= 0; i--) { let s = b[i]; for (let k = i + 1; k < n; k++) s -= A[k * n + i] * b[k]; b[i] = s / A[i * n + i]; }
  return true;
}

// Rows of derivatives of a pixel: 6 for the camera motion, 3 for the point in camera space, 2 for the lens (log f, k).
const J = new Float64Array(22);
function derivatives(p, lens) {
  const z = 1 / p[2], x = p[0] * z, y = p[1] * z, r = x * x + y * y, d = 1 + lens.k * r, f = lens.f;
  const uu = f * (d + 2 * lens.k * x * x), uv = f * 2 * lens.k * x * y, vv = f * (d + 2 * lens.k * y * y);
  for (let i = 0; i < 2; i++) {
    const o = i * 11, a = i ? uv : uu, b = i ? vv : uv;
    const X = a * z, Y = b * z, Z = -(a * x + b * y) * z;
    J[o] = -Y * p[2] + Z * p[1]; J[o + 1] = X * p[2] - Z * p[0]; J[o + 2] = -X * p[1] + Y * p[0];
    J[o + 3] = J[o + 6] = X; J[o + 4] = J[o + 7] = Y; J[o + 5] = J[o + 8] = Z;
  }
  J[9] = f * x * d; J[20] = f * y * d; J[10] = f * x * r; J[21] = f * y * r;
  return J;
}

// Find one camera's pose from points at known places. pairs: [{X, x, y, row}].
// A phone reads its picture out row by row, so the camera moves while it is taken: `row` runs from -.5 (first row) to
// .5 (last), and `rate` is the motion during one read-out. Returns {T, rate, inliers: boolean[], count, rms}.
export function findPose(T, pairs, lens, { rounds = 12, limit = 3 } = {}) {
  const N = 12, H = new Float64Array(N * N), g = new Float64Array(N), p = new Float64Array(3), j = new Float64Array(2 * N);
  let scale = 20, rate = new Float64Array(6);
  for (let it = 0; it < rounds; it++) {
    H.fill(0); g.fill(0);
    let z = 0;
    for (const q of pairs) {
      toCamera(during(T, rate, q.row), q.X, p);
      if (p[2] < 1e-6) continue;
      z += p[2];
      const d = derivatives(p, lens), [u, v] = onto(p, lens), ru = q.x - u, rv = q.y - v, e = (ru * ru + rv * rv) / (scale * scale);
      const w = 1 / ((1 + e) * (1 + e));   // far-off matches lose their say
      for (let a = 0; a < 6; a++) { j[a] = d[a]; j[N + a] = d[11 + a]; j[6 + a] = q.row * d[a]; j[N + 6 + a] = q.row * d[11 + a]; }
      for (let a = 0; a < N; a++) {
        g[a] += w * (j[a] * ru + j[N + a] * rv);
        for (let b = 0; b <= a; b++) H[a * N + b] += w * (j[a] * j[b] + j[N + a] * j[N + b]);
      }
    }
    z /= pairs.length;
    for (let a = 0; a < 6; a++) {
      H[a * (N + 1)] += 1e-6 * H[a * (N + 1)] + 1e-9;
      const tie = .3 * (a < 3 ? 1 : 1 / z ** 2) * lens.f ** 2, i = 6 + a;   // without evidence, assume it held still
      H[i * (N + 1)] += tie; g[i] -= tie * rate[a];
    }
    if (!solve(H, g, N)) break;
    T = nudge(T, g);
    rate = rate.map((r, a) => r + g[6 + a]);
    scale = Math.max(limit, scale * .6);
  }
  const off = pairs.map(q => { const s = project(during(T, rate, q.row), q.X, lens); return s ? (s[0] - q.x) ** 2 + (s[1] - q.y) ** 2 : Infinity; });
  const typical = Math.sqrt(Float64Array.from(off).sort()[off.length >> 1] ?? 0);
  if (typical < 4) limit = Math.max(limit, 2.5 * typical);   // a smeared frame fits less tightly everywhere
  let count = 0, sum = 0;
  const inliers = off.map(e => e < limit * limit && (count++, sum += e, true));
  return { T, rate, inliers, count, rms: Math.sqrt(sum / Math.max(count, 1)) };
}

const during = (T, rate, row) => nudge(T, rate.map(r => r * row));

// Where a point seen at (x, y) would have been, had the whole picture been taken at once.
export function straighten(x, y, row, depth, rate, lens) {
  const [a, b] = ray(x, y, lens), still = identity();
  const s = project(invert(during(still, rate, row)), [a * depth, b * depth, depth], lens);
  return s ? [s[0], s[1]] : [x, y];
}

// Bundle adjustment: move cameras and points together until every point lands where it was seen.
//   cams: [{T, fixed}]   points: [X]   seen: [cam, point, x, y, ...] flat   lens: adjusted too when `freeLens`
// Returns the typical error in pixels. Points and poses are updated in place.
export function bundle(cams, points, seen, lens, { rounds = 10, freeLens = false, huber = 1.5, lensPrior = null } = {}) {
  const slot = new Int32Array(cams.length);
  let free = 0;
  cams.forEach((c, i) => slot[i] = c.fixed ? -1 : free++);
  const L = freeLens ? free * 6 : -1, n = free * 6 + (freeLens ? 2 : 0), m = seen.length / 4, np = points.length;
  if (!m || !np) return 0;
  const first = new Int32Array(np + 1), order = new Int32Array(m);   // observations grouped by point
  for (let i = 0; i < m; i++) first[seen[i * 4 + 1] + 1]++;
  for (let i = 0; i < np; i++) first[i + 1] += first[i];
  const put = first.slice();
  for (let i = 0; i < m; i++) order[put[seen[i * 4 + 1]]++] = i;

  const p = new Float64Array(3), S = new Float64Array(n * n), b = new Float64Array(n), W = new Float64Array(m * 18), WL = new Float64Array(np * 6);
  const V = new Float64Array(np * 6), g = new Float64Array(np * 3), VI = new Float64Array(np * 6);
  const robust = e2 => { const e = Math.sqrt(e2); return e <= huber ? e2 : 2 * huber * e - huber * huber; };
  const prior = l => lensPrior ? lensPrior.weight * m * (Math.log(l.f / lensPrior.f) ** 2 + (l.k / .3) ** 2 * .01) : 0;
  function cost(T, X, l) {
    let s = prior(l);
    for (let i = 0; i < m; i++) {
      const o = i * 4;
      toCamera(T[seen[o]], X[seen[o + 1]], p);
      if (p[2] < 1e-6) { s += 1e4; continue; }
      const x = p[0] / p[2], y = p[1] / p[2], d = l.f * (1 + l.k * (x * x + y * y));
      s += robust((x * d + l.cx - seen[o + 2]) ** 2 + (y * d + l.cy - seen[o + 3]) ** 2);
    }
    return s;
  }
  let T = cams.map(c => c.T), X = points, now = cost(T, X, lens), damp = 1e-3;
  const U = new Float64Array(n * n), bU = new Float64Array(n), Y = new Float64Array(18), R = new Float64Array(9);

  for (let it = 0; it < rounds; it++) {
    U.fill(0); bU.fill(0); V.fill(0); g.fill(0); WL.fill(0); W.fill(0);
    for (let i = 0; i < m; i++) {
      const o = i * 4, c = seen[o], q = seen[o + 1], t = T[c];
      toCamera(t, X[q], p);
      if (p[2] < 1e-6) continue;
      const j = derivatives(p, lens), x = p[0] / p[2], y = p[1] / p[2], d = lens.f * (1 + lens.k * (x * x + y * y));
      const ru = seen[o + 2] - x * d - lens.cx, rv = seen[o + 3] - y * d - lens.cy, e = Math.hypot(ru, rv), w = e <= huber ? 1 : huber / e;
      for (let k = 0; k < 3; k++) {   // point in world space
        R[k] = j[6] * t[k] + j[7] * t[3 + k] + j[8] * t[6 + k];
        R[3 + k] = j[17] * t[k] + j[18] * t[3 + k] + j[19] * t[6 + k];
        g[q * 3 + k] += w * (R[k] * ru + R[3 + k] * rv);
      }
      const v = q * 6;
      V[v] += w * (R[0] * R[0] + R[3] * R[3]); V[v + 1] += w * (R[0] * R[1] + R[3] * R[4]); V[v + 2] += w * (R[0] * R[2] + R[3] * R[5]);
      V[v + 3] += w * (R[1] * R[1] + R[4] * R[4]); V[v + 4] += w * (R[1] * R[2] + R[4] * R[5]); V[v + 5] += w * (R[2] * R[2] + R[5] * R[5]);
      const s = slot[c] * 6;
      if (s >= 0) for (let a = 0; a < 6; a++) {
        const ja = w * j[a], ka = w * j[11 + a];
        bU[s + a] += ja * ru + ka * rv;
        for (let k = 0; k <= a; k++) U[(s + a) * n + s + k] += ja * j[k] + ka * j[11 + k];
        for (let k = 0; k < 3; k++) W[i * 18 + a * 3 + k] = ja * R[k] + ka * R[3 + k];
        if (L >= 0) for (let k = 0; k < 2; k++) U[(L + k) * n + s + a] += ja * j[9 + k] + ka * j[20 + k];
      }
      if (L >= 0) for (let a = 0; a < 2; a++) {
        const ja = w * j[9 + a], ka = w * j[20 + a];
        bU[L + a] += ja * ru + ka * rv;
        for (let k = 0; k <= a; k++) U[(L + a) * n + L + k] += ja * j[9 + k] + ka * j[20 + k];
        for (let k = 0; k < 3; k++) WL[q * 6 + a * 3 + k] += ja * R[k] + ka * R[3 + k];
      }
    }
    if (L >= 0 && lensPrior) {
      const w = lensPrior.weight * m, wk = w * .01 / .09;
      U[L * n + L] += w; bU[L] -= w * Math.log(lens.f / lensPrior.f);
      U[(L + 1) * n + L + 1] += wk; bU[L + 1] -= wk * lens.k;
    }
    let better = false;
    for (let attempt = 0; attempt < 5 && !better; attempt++) {
      S.set(U); b.set(bU);
      for (let a = 0; a < n; a++) S[a * n + a] += damp * U[a * n + a] + 1e-9;
      for (let q = 0; q < np; q++) {
        const v = q * 6, a = V[v] * (1 + damp) + 1e-9, B = V[v + 1], c = V[v + 2], d = V[v + 3] * (1 + damp) + 1e-9, e = V[v + 4], f = V[v + 5] * (1 + damp) + 1e-9;
        const A0 = d * f - e * e, A1 = c * e - B * f, A2 = B * e - c * d, det = 1 / (a * A0 + B * A1 + c * A2);
        VI[v] = A0 * det; VI[v + 1] = A1 * det; VI[v + 2] = A2 * det; VI[v + 3] = (a * f - c * c) * det; VI[v + 4] = (B * c - a * e) * det; VI[v + 5] = (a * d - B * B) * det;
        const eliminate = (src, so, rows, at) => {   // take this point out of the camera equations
          for (let r = 0; r < rows; r++) {
            const x = src[so + r * 3], y = src[so + r * 3 + 1], z = src[so + r * 3 + 2];
            const y0 = x * VI[v] + y * VI[v + 1] + z * VI[v + 2], y1 = x * VI[v + 1] + y * VI[v + 3] + z * VI[v + 4], y2 = x * VI[v + 2] + y * VI[v + 4] + z * VI[v + 5];
            Y[r * 3] = y0; Y[r * 3 + 1] = y1; Y[r * 3 + 2] = y2;
            b[at + r] -= y0 * g[q * 3] + y1 * g[q * 3 + 1] + y2 * g[q * 3 + 2];
          }
        };
        const take = (src, so, rows, at, mine) => {
          for (let r = 0; r < mine.rows; r++) for (let k = 0; k < rows; k++)
            S[(mine.at + r) * n + at + k] -= Y[r * 3] * src[so + k * 3] + Y[r * 3 + 1] * src[so + k * 3 + 1] + Y[r * 3 + 2] * src[so + k * 3 + 2];
        };
        for (let i = first[q]; i < first[q + 1]; i++) {
          const oi = order[i], si = slot[seen[oi * 4]] * 6;
          if (si < 0) continue;
          eliminate(W, oi * 18, 6, si);
          const mine = { rows: 6, at: si };
          for (let k = first[q]; k < first[q + 1]; k++) {
            const ok = order[k], sk = slot[seen[ok * 4]] * 6;
            if (sk >= 0 && sk <= si) take(W, ok * 18, 6, sk, mine);
          }
        }
        if (L >= 0) {
          eliminate(WL, q * 6, 2, L);
          const mine = { rows: 2, at: L };
          for (let k = first[q]; k < first[q + 1]; k++) { const ok = order[k], sk = slot[seen[ok * 4]] * 6; if (sk >= 0) take(W, ok * 18, 6, sk, mine); }
          take(WL, q * 6, 2, L, mine);
        }
      }
      if (n && !solve(S, b, n)) { damp *= 10; continue; }
      const T2 = T.map((t, i) => slot[i] < 0 ? t : nudge(t, b, slot[i] * 6));
      const lens2 = L < 0 ? lens : { ...lens, f: lens.f * Math.exp(Math.max(-.2, Math.min(.2, b[L]))), k: lens.k + b[L + 1] };
      const step = g.slice();   // points follow from the cameras
      for (let i = 0; i < m; i++) {
        const s = slot[seen[i * 4]] * 6, q = seen[i * 4 + 1] * 3;
        if (s >= 0) for (let a = 0; a < 6; a++) for (let k = 0; k < 3; k++) step[q + k] -= W[i * 18 + a * 3 + k] * b[s + a];
      }
      const X2 = new Array(np);
      for (let q = 0; q < np; q++) {
        const v = q * 6, s = q * 3;
        if (L >= 0) for (let a = 0; a < 2; a++) for (let k = 0; k < 3; k++) step[s + k] -= WL[v + a * 3 + k] * b[L + a];
        X2[q] = Float64Array.of(
          X[q][0] + VI[v] * step[s] + VI[v + 1] * step[s + 1] + VI[v + 2] * step[s + 2],
          X[q][1] + VI[v + 1] * step[s] + VI[v + 3] * step[s + 1] + VI[v + 4] * step[s + 2],
          X[q][2] + VI[v + 2] * step[s] + VI[v + 4] * step[s + 1] + VI[v + 5] * step[s + 2]);
      }
      const then = cost(T2, X2, lens2);
      if (then < now) {
        better = true;
        const gain = (now - then) / now;
        T = T2; X = X2; now = then; damp = Math.max(damp / 5, 1e-8);
        if (L >= 0) { lens.f = lens2.f; lens.k = lens2.k; }
        if (gain < 1e-4) it = rounds;
      } else damp *= 8;
    }
    if (!better) break;
  }
  cams.forEach((c, i) => c.T = T[i]);
  for (let q = 0; q < np; q++) points[q] = X[q];
  return Math.sqrt(now / m);
}

// Which way is up? A phone may tilt up or down, but it is mostly held level, so "up" is square to the left-right axis of
// every photo. The photos' own upward axes only settle what that leaves open. `turned`: quarter turns for sideways clips.
export function level(poses, turned = 0) {
  const pick = (P, k) => [[-P[3], -P[4], -P[5]], [-P[0], -P[1], -P[2]], [P[3], P[4], P[5]], [P[0], P[1], P[2]]][k % 4], n = poses.length;
  const tops = poses.map(P => pick(P, turned)), sides = poses.map(P => pick(P, turned + 1)), mean = unit(tops.reduce((s, v) => add(s, v), [0, 0, 0]));
  let u = mean;
  for (let i = 0; i < 300; i++) u = unit(add(sides.reduce((s, v) => add(s, v, -dot(v, u) / n), u), add(mean, u, -1), .02));
  return u;
}
