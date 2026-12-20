// A small Gaussian splat trainer on WebGPU.
//
// A splat is a soft, colored ellipsoid. To draw a picture, every splat is projected to a 2D ellipse, listed in the
// 16 x 16 pixel tiles it touches, sorted near to far inside each tile and blended. To train, the picture is compared
// with a real frame, the error is traced back to every splat that caused it, and each one is nudged (the Adam rule).

const TILE = 16, CAP = 2048;   // pixels per tile side; most splats a tile will blend

const COMMON = /* wgsl */`
struct Camera { r0: vec4f, r1: vec4f, r2: vec4f, f: f32, cx: f32, cy: f32, w: u32, h: u32, tx: u32, ty: u32, n: u32, step: f32, rate: f32, ssim: f32, spare: f32 };
struct Flat { at: vec4f, inv: vec4f, color: vec4f };   // x y depth alpha | inverse shape, seen | color
fn turn(q: vec4f) -> mat3x3f {
  let x = q.x; let y = q.y; let z = q.z; let w = q.w;
  return mat3x3f(1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y),
                 2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x),
                 2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y));
}
fn lens(cam: Camera, p: vec3f) -> mat3x2f {   // how a small move in the world shows up in the picture
  let k = cam.f / p.z;
  let a = k * (cam.r0.xyz - cam.r2.xyz * p.x / p.z);
  let b = k * (cam.r1.xyz - cam.r2.xyz * p.y / p.z);
  return mat3x2f(vec2f(a.x, b.x), vec2f(a.y, b.y), vec2f(a.z, b.z));
}`;

const PROJECT = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> cam: Camera;
@group(0) @binding(1) var<storage, read> splats: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> flats: array<Flat>;
@group(0) @binding(3) var<storage, read_write> counts: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read_write> lists: array<u32>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= cam.n) { return; }
  flats[i].inv = vec4f(0);
  let a = splats[i * 4]; let b = splats[i * 4 + 1];
  if (b.w < .5) { return; }
  let p = vec3f(dot(cam.r0.xyz, a.xyz) + cam.r0.w, dot(cam.r1.xyz, a.xyz) + cam.r1.w, dot(cam.r2.xyz, a.xyz) + cam.r2.w);
  if (p.z < .05) { return; }
  let m = vec2f(cam.f * p.x / p.z + cam.cx, cam.f * p.y / p.z + cam.cy);
  let J = lens(cam, p); let R = turn(splats[i * 4 + 2]); let s = exp(b.xyz);
  let x = J * R[0] * s.x; let y = J * R[1] * s.y; let z = J * R[2] * s.z;
  let xx = x.x * x.x + y.x * y.x + z.x * z.x + .1;   // never thinner than about a third of a pixel
  let xy = x.x * x.y + y.x * y.y + z.x * z.y;
  let yy = x.y * x.y + y.y * y.y + z.y * z.y + .1;
  let det = xx * yy - xy * xy;
  let reach = 3 * sqrt(vec2f(xx, yy));
  let lo = vec2i(floor((m - reach) / ${TILE})); let hi = vec2i(floor((m + reach) / ${TILE}));
  if (!(det > 0) || hi.x < 0 || hi.y < 0 || lo.x >= i32(cam.tx) || lo.y >= i32(cam.ty) || max(reach.x, reach.y) > 4 * f32(cam.w)) { return; }
  flats[i] = Flat(vec4f(m, p.z, 1 / (1 + exp(-a.w))), vec4f(yy, -xy, xx, det) / det, splats[i * 4 + 3]);
  let start = vec2u(max(lo, vec2i(0))); let end = vec2u(min(hi, vec2i(i32(cam.tx), i32(cam.ty)) - 1));
  for (var v = start.y; v <= end.y; v++) { for (var u = start.x; u <= end.x; u++) {
    let t = v * cam.tx + u; let slot = atomicAdd(&counts[t], 1);
    if (slot < ${CAP}) { lists[t * ${CAP} + slot] = i; }
  } }
}`;

const BLEND = /* wgsl */`
fn cover(s: Flat, p: vec2f) -> vec4f {   // how much this splat covers a pixel, and the direction that changes it
  let d = p - s.at.xy; let u = vec2f(s.inv.x * d.x + s.inv.y * d.y, s.inv.y * d.x + s.inv.z * d.y); let q = dot(d, u);
  return vec4f(select(0., min(s.at.w * exp(-.5 * q), .995), q < 9), u, 0);
}`;

const DRAW = COMMON + BLEND + /* wgsl */`
@group(0) @binding(0) var<uniform> cam: Camera;
@group(0) @binding(1) var<storage, read> flats: array<Flat>;
@group(0) @binding(2) var<storage, read_write> counts: array<u32>;
@group(0) @binding(3) var<storage, read> lists: array<u32>;
@group(0) @binding(4) var<storage, read_write> order: array<u32>;
@group(0) @binding(5) var<storage, read_write> picture: array<vec4f>;
var<workgroup> keys: array<u32, ${CAP}>;
var<workgroup> size: u32;
var<workgroup> open: atomic<u32>;
var<workgroup> going: u32;
@compute @workgroup_size(${TILE}, ${TILE}) fn main(@builtin(workgroup_id) g: vec3u, @builtin(local_invocation_index) me: u32, @builtin(global_invocation_id) id: vec3u) {
  let tile = g.y * cam.tx + g.x; let base = tile * ${CAP};
  if (me == 0) { size = min(counts[tile], ${CAP}); counts[tile] = size; }
  let n = workgroupUniformLoad(&size);
  var full = 1u; while (full < n) { full *= 2; }
  for (var k = me; k < full; k += ${TILE * TILE}) {   // sort by depth: 21 bits of depth, 11 bits of slot
    if (k < n) { let z = flats[lists[base + k]].at.z; keys[k] = (u32(clamp(log2(z / .05) / 16, 0, 1) * 2097150) << 11) | k; } else { keys[k] = 0xffffffff; }
  }
  workgroupBarrier();
  for (var len = 2u; len <= full; len *= 2) { for (var gap = len / 2; gap > 0; gap /= 2) {
    for (var c = me; c < full / 2; c += ${TILE * TILE}) {
      let i = (c / gap) * gap * 2 + c % gap;
      let j = select(i + gap, i ^ (len - 1), gap == len / 2);
      if (keys[i] > keys[j]) { let t = keys[i]; keys[i] = keys[j]; keys[j] = t; }
    }
    workgroupBarrier();
  } }
  for (var k = me; k < n; k += ${TILE * TILE}) { order[base + k] = lists[base + (keys[k] & 2047)]; }
  storageBarrier(); workgroupBarrier();
  let p = vec2f(id.xy); var c = vec3f(0); var light = 1.; var depth = 0.;
  let inside = id.x < cam.w && id.y < cam.h;
  for (var k = 0u; k < n; k += 32) {
    if (inside && light > .004) {
      atomicStore(&open, 1);
      for (var e = k; e < min(k + 32, n); e++) {
        let s = flats[order[base + e]]; let a = cover(s, p).x;
        if (a > .002) { c += light * a * s.color.rgb; depth += light * a * s.at.z; light *= 1 - a; }
      }
    }
    workgroupBarrier();
    if (me == 0) { going = atomicLoad(&open); atomicStore(&open, 0); }
    if (workgroupUniformLoad(&going) == 0) { break; }
  }
  if (inside) { picture[id.y * cam.w + id.x] = vec4f(c, light); picture[cam.w * cam.h + id.y * cam.w + id.x] = vec4f(depth / max(1 - light, .001), 0, 0, 0); }
}`;

// error of the picture: the plain difference, plus how local contrast and structure differ (SSIM)
const COMPARE = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> cam: Camera;
@group(0) @binding(1) var<storage, read_write> picture: array<vec4f>;
@group(0) @binding(2) var<storage, read> photo: array<u32>;
@group(0) @binding(3) var<storage, read_write> slope: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> A: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> B: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> total: array<atomic<u32>>;
const W = array<f32, 6>(.2665, .2129, .1087, .0353, .0072, .0009);   // a soft window of 11 pixels
fn px(x: i32, y: i32) -> u32 { return u32(clamp(y, 0, i32(cam.h) - 1)) * cam.w + u32(clamp(x, 0, i32(cam.w) - 1)); }
fn truth(i: u32) -> vec3f { return unpack4x8unorm(photo[i]).rgb; }
const L = vec3f(.299, .587, .114);
// A: x, y, xx, yy    B: xy    (brightness only)
@compute @workgroup_size(8, 8) fn across(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= cam.w || id.y >= cam.h) { return; }
  var a = vec4f(0); var b = 0.;
  for (var k = -5; k <= 5; k++) { let i = px(i32(id.x) + k, i32(id.y)); let x = dot(picture[i].rgb, L); let y = dot(truth(i), L); let w = W[abs(k)]; a += w * vec4f(x, y, x * x, y * y); b += w * x * y; }
  let i = id.y * cam.w + id.x; A[i] = a; B[i].x = b;
}
@compute @workgroup_size(8, 8) fn down(@builtin(global_invocation_id) id: vec3u) {   // the slope of SSIM, not yet spread back
  if (id.x >= cam.w || id.y >= cam.h) { return; }
  var a = vec4f(0); var b = 0.;
  for (var k = -5; k <= 5; k++) { let i = px(i32(id.x), i32(id.y) + k); a += W[abs(k)] * A[i]; b += W[abs(k)] * B[i].x; }
  let mx = a.x; let my = a.y; let sx = a.z - mx * mx; let sy = a.w - my * my; let sxy = b - mx * my;
  let p = 2 * mx * my + .0001; let q = 2 * sxy + .0009; let r = mx * mx + my * my + .0001; let s = sx + sy + .0009;
  let S = p * q / (r * s);
  // dS/d(mean of x), dS/d(mean of xx), dS/d(mean of xy)
  let dxx = -S / s; let dxy = 2 * p / (r * s); let dm = 2 * my * q / (r * s) - S * 2 * mx / r - 2 * mx * dxx - my * dxy;
  let i = id.y * cam.w + id.x; B[i] = vec4f(B[i].x, dm, dxx, dxy);
  A[i + cam.w * cam.h] = vec4f(dm, dxx, dxy, S);
}
@compute @workgroup_size(8, 8) fn back(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= cam.w || id.y >= cam.h) { return; }
  var a = vec3f(0);
  for (var k = -5; k <= 5; k++) { a += W[abs(k)] * A[px(i32(id.x) + k, i32(id.y)) + cam.w * cam.h].xyz; }
  B[id.y * cam.w + id.x + cam.w * cam.h] = vec4f(a, 0);
}
@compute @workgroup_size(8, 8) fn finish(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= cam.w || id.y >= cam.h) { return; }
  let i = id.y * cam.w + id.x; let d = picture[i].rgb - truth(i);
  var g = (1 - cam.ssim) * d / (abs(d) + .01) / 3;
  if (cam.ssim > 0) {
    var a = vec3f(0);
    for (var k = -5; k <= 5; k++) { a += W[abs(k)] * B[px(i32(id.x), i32(id.y) + k) + cam.w * cam.h].xyz; }
    g -= cam.ssim * .5 * L * (a.x + 2 * a.y * dot(picture[i].rgb, L) + a.z * dot(truth(i), L));
  }
  let err = dot(d, d) / 3;
  slope[i] = vec4f(g, err);
  atomicAdd(&total[0], u32(min(err, 1) * 4096));
}`;

const TRACE = COMMON + BLEND + /* wgsl */`
@group(0) @binding(0) var<uniform> cam: Camera;
@group(0) @binding(1) var<storage, read> flats: array<Flat>;
@group(0) @binding(2) var<storage, read> counts: array<u32>;
@group(0) @binding(3) var<storage, read> order: array<u32>;
@group(0) @binding(4) var<storage, read> picture: array<vec4f>;
@group(0) @binding(5) var<storage, read> slope: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> blame: array<atomic<u32>>;
const M = 28u;
var<workgroup> sums: array<atomic<i32>, M * 9>;
var<workgroup> open: atomic<u32>;
var<workgroup> size: u32;
var<workgroup> going: u32;
fn add(i: u32, v: f32) {
  var old = atomicLoad(&blame[i]);
  loop { let r = atomicCompareExchangeWeak(&blame[i], old, bitcast<u32>(bitcast<f32>(old) + v)); if (r.exchanged) { break; } old = r.old_value; }
}
@compute @workgroup_size(${TILE}, ${TILE}) fn main(@builtin(workgroup_id) g: vec3u, @builtin(local_invocation_index) me: u32, @builtin(global_invocation_id) id: vec3u) {
  let tile = g.y * cam.tx + g.x; let base = tile * ${CAP};
  if (me == 0) { size = counts[tile]; }
  let n = workgroupUniformLoad(&size); let p = vec2f(id.xy); let inside = id.x < cam.w && id.y < cam.h;
  let i = min(id.y, cam.h - 1) * cam.w + min(id.x, cam.w - 1);
  let whole = picture[i].rgb; let wrong = slope[i].rgb; var front = vec3f(0); var light = 1.;
  for (var k = 0u; k < n; k += M) {
    if (inside && light > .004) {
      atomicStore(&open, 1);
      for (var e = k; e < min(k + M, n); e++) {
        let s = flats[order[base + e]]; let c = cover(s, p); let a = c.x;
        if (a > .002) {
          let behind = ((whole - front) / light - a * s.color.rgb) / (1 - a);
          let h = light * dot(wrong, s.color.rgb - behind) * a * 8192; let u = c.yz; let o = (e - k) * 9; let t = light * a * wrong * 8192;
          atomicAdd(&sums[o], i32(h)); atomicAdd(&sums[o + 1], i32(h * u.x)); atomicAdd(&sums[o + 2], i32(h * u.y));
          atomicAdd(&sums[o + 3], i32(h * u.x * u.x)); atomicAdd(&sums[o + 4], i32(h * u.x * u.y)); atomicAdd(&sums[o + 5], i32(h * u.y * u.y));
          atomicAdd(&sums[o + 6], i32(t.x)); atomicAdd(&sums[o + 7], i32(t.y)); atomicAdd(&sums[o + 8], i32(t.z));
          front += light * a * s.color.rgb; light *= 1 - a;
        }
      }
    }
    workgroupBarrier();
    if (me < M * 9) { let v = atomicExchange(&sums[me], 0); if (v != 0 && k + me / 9 < n) { add(order[base + k + me / 9] * 9 + me % 9, f32(v) / 8192); } }
    if (me == 0) { going = atomicLoad(&open); atomicStore(&open, 0); }
    if (workgroupUniformLoad(&going) == 0) { break; }
  }
}`;

const LEARN = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> cam: Camera;
@group(0) @binding(1) var<storage, read_write> splats: array<vec4f>;
@group(0) @binding(2) var<storage, read> flats: array<Flat>;
@group(0) @binding(3) var<storage, read_write> blame: array<f32>;
@group(0) @binding(4) var<storage, read_write> memory: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> watch: array<vec4f>;
fn adam(i: u32, g: vec4f, t: f32) -> vec4f {
  let m = mix(g, memory[i], .9); let v = mix(g * g, memory[i + 1], .99);
  memory[i] = m; memory[i + 1] = v;
  return m / (1 - pow(.9, t)) / (sqrt(v / (1 - pow(.99, t))) + 1e-8);
}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= cam.n) { return; }
  var b: array<f32, 9>;
  for (var k = 0u; k < 9; k++) { b[k] = blame[i * 9 + k]; blame[i * 9 + k] = 0; }
  if (flats[i].inv.w == 0) { return; }
  let a = splats[i * 4]; let size = splats[i * 4 + 1]; let q = splats[i * 4 + 2];
  let p = vec3f(dot(cam.r0.xyz, a.xyz) + cam.r0.w, dot(cam.r1.xyz, a.xyz) + cam.r1.w, dot(cam.r2.xyz, a.xyz) + cam.r2.w);
  let J = lens(cam, p); let Jt = transpose(J); let G = .5 * mat2x2f(b[3], b[4], b[4], b[5]);
  let R = turn(q); let s = exp(size.xyz); let alpha = flats[i].at.w;
  var ds = vec3f(0); var spin = vec3f(0);
  for (var k = 0; k < 3; k++) { let A = R[k] * s[k]; let d = 2 * (Jt * (G * (J * A))); ds[k] = dot(d, A); spin += cross(A, d); }
  let t = watch[i].z + 1; let o = i * 8;
  let move1 = adam(o, vec4f(Jt * vec2f(b[1], b[2]), b[0] * (1 - alpha) + .02 * alpha * (1 - alpha)), t);
  let move2 = adam(o + 2, vec4f(ds, 0), t);
  let move3 = adam(o + 4, vec4f(spin, 0), t);
  let move4 = adam(o + 6, vec4f(b[6], b[7], b[8], 0), t);
  splats[i * 4] = vec4f(a.xyz - cam.rate * min(p.z, 3) * move1.xyz, clamp(a.w - .03 * move1.w, -8, 8));
  splats[i * 4 + 1] = vec4f(clamp(size.xyz - .006 * move2.xyz, vec3f(-10), vec3f(3)), size.w);
  let w = -.002 * move3.xyz;
  splats[i * 4 + 2] = normalize(q + .5 * vec4f(w * q.w + cross(w, q.xyz), -dot(w, q.xyz)));
  splats[i * 4 + 3] = vec4f(clamp(splats[i * 4 + 3].rgb - .004 * move4.xyz, vec3f(0), vec3f(1)), 0);
  watch[i] = vec4f(watch[i].x + length(vec2f(b[1], b[2])), watch[i].y + 1, t, alpha);
}`;

// copy splat `from` into slot `to`; big ones are split in two, small ones doubled
const GROW = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> cam: Camera;
@group(0) @binding(1) var<storage, read_write> splats: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> memory: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> watch: array<vec4f>;
@group(0) @binding(4) var<storage, read> plan: array<vec4u>;   // from, to, random bits; from = to removes it
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= cam.n) { return; }
  let e = plan[id.x]; let a = e.x; let b = e.y;
  if (a == b) { splats[a * 4 + 1].w = 0; watch[a] = vec4f(0); return; }
  let s = exp(splats[a * 4 + 1].xyz);
  let dice = (unpack4x8unorm(e.z).xyz + unpack4x8unorm(e.w).xyz - 1) * 1.6;
  let shift = turn(splats[a * 4 + 2]) * (s * dice);
  for (var k = 0u; k < 4; k++) { splats[b * 4 + k] = splats[a * 4 + k]; }
  splats[a * 4] += vec4f(shift, 0); splats[b * 4] -= vec4f(shift, 0);
  splats[a * 4 + 1] -= vec4f(vec3f(.36), 0); splats[b * 4 + 1] -= vec4f(vec3f(.36), 0);
  for (var k = 0u; k < 8; k++) { memory[a * 8 + k] = vec4f(0); memory[b * 8 + k] = vec4f(0); }
  watch[a] = vec4f(0); watch[b] = vec4f(0);
}`;

const { STORAGE, COPY_DST, COPY_SRC, UNIFORM, MAP_READ } = globalThis.GPUBufferUsage ?? {};

export class Splats {
  // capacity: the most splats there will ever be
  static async create(capacity) {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) return null;
    const want = Math.min(adapter.limits.maxStorageBufferBindingSize, 2 ** 29);
    const device = await adapter.requestDevice({ requiredLimits: { maxStorageBufferBindingSize: want, maxBufferSize: Math.min(adapter.limits.maxBufferSize, 2 ** 29) } });
    const s = new Splats();
    await s.setup(device, capacity);
    return s;
  }

  async setup(device, capacity) {
    Object.assign(this, { device, capacity, count: 0, steps: 0, free: [], photos: [], biggest: 2 });
    this.lost = device.lost;
    const pipe = async (code, entryPoint = "main") => device.createComputePipelineAsync({ layout: "auto", compute: { module: device.createShaderModule({ code }), entryPoint } });
    const names = ["project", "draw", "trace", "learn", "grow", "across", "down", "back", "finish"];
    const made = await Promise.all([pipe(PROJECT), pipe(DRAW), pipe(TRACE), pipe(LEARN), pipe(GROW), ...["across", "down", "back", "finish"].map(e => pipe(COMPARE, e))]);
    this.pipes = Object.fromEntries(names.map((n, i) => [n, made[i]]));
    this.splats = this.buffer(capacity * 64);
    this.flats = this.buffer(capacity * 48);
    this.blame = this.buffer(capacity * 36);
    this.memory = this.buffer(capacity * 128);
    this.watch = this.buffer(capacity * 16);
  }

  buffer(size, usage = STORAGE | COPY_DST | COPY_SRC) { return this.device.createBuffer({ size, usage }); }
  bind(pipe, ...buffers) { return this.device.createBindGroup({ layout: this.pipes[pipe].getBindGroupLayout(0), entries: buffers.map((buffer, binding) => buffer && { binding, resource: buffer.size ? { buffer } : buffer }).filter(Boolean) }); }

  // everything that depends on the picture size
  canvas(w, h, training = false) {
    const tx = Math.ceil(w / TILE), ty = Math.ceil(h / TILE), v = { w, h, tx, ty };
    v.camera = this.buffer(96, UNIFORM | COPY_DST);
    v.counts = this.buffer(tx * ty * 4);
    v.lists = this.buffer(tx * ty * CAP * 4);
    v.order = this.buffer(tx * ty * CAP * 4);
    v.picture = this.buffer(w * h * 32);
    v.project = this.bind("project", v.camera, this.splats, this.flats, v.counts, v.lists);
    v.draw = this.bind("draw", v.camera, this.flats, v.counts, v.lists, v.order, v.picture);
    if (training) {
      v.slope = this.buffer(w * h * 16);
      v.A = this.buffer(w * h * 32);
      v.B = this.buffer(w * h * 32);
      v.total = this.buffer(4);
      v.trace = this.bind("trace", v.camera, this.flats, v.counts, v.order, v.picture, v.slope, this.blame);
      v.learn = this.bind("learn", v.camera, this.splats, this.flats, this.blame, this.memory, this.watch);
    }
    return v;
  }

  aim(view, T, f, cx, cy, { rate = 0, ssim = 0 } = {}) {
    const a = new ArrayBuffer(96), F = new Float32Array(a), U = new Uint32Array(a);
    for (let r = 0; r < 3; r++) F.set([T[r * 3], T[r * 3 + 1], T[r * 3 + 2], T[9 + r]], r * 4);
    F.set([f, cx, cy], 12);
    U.set([view.w, view.h, view.tx, view.ty, this.count], 15);
    F.set([this.steps, rate, ssim], 20);
    this.device.queue.writeBuffer(view.camera, 0, a);
  }

  run(pass, name, group, x, y = 1) { pass.setPipeline(this.pipes[name]); pass.setBindGroup(0, group); pass.dispatchWorkgroups(x, y); }
  paint(encoder, view) {
    encoder.clearBuffer(view.counts);
    const pass = encoder.beginComputePass();
    this.run(pass, "project", view.project, Math.ceil(this.count / 64));
    this.run(pass, "draw", view.draw, view.tx, view.ty);
    return pass;
  }

  // photos all share one size. `pixels` is RGBA.
  addPhoto(pixels, T) {
    const w = this.view.w, h = this.view.h, data = this.buffer(w * h * 4, STORAGE | COPY_DST), v = this.view;
    this.device.queue.writeBuffer(data, 0, pixels);
    const p = { data, T, compare: {} };
    p.compare.across = this.bind("across", v.camera, v.picture, data, null, v.A, v.B);
    p.compare.down = this.bind("down", v.camera, null, null, null, v.A, v.B);
    p.compare.back = this.bind("back", v.camera, null, null, null, v.A, v.B);
    p.compare.finish = this.bind("finish", v.camera, v.picture, data, v.slope, null, v.B, v.total);
    this.photos.push(p);
    return p;
  }

  // one training step against one photo
  step(photo, lens, { rate = .004, ssim = .2 } = {}) {
    this.steps++;
    const v = this.view, e = this.device.createCommandEncoder(), gx = Math.ceil(v.w / 8), gy = Math.ceil(v.h / 8);
    this.aim(v, photo.T, lens.f, lens.cx, lens.cy, { rate, ssim });
    const pass = this.paint(e, v);
    for (const name of ssim ? ["across", "down", "back", "finish"] : ["finish"]) this.run(pass, name, photo.compare[name], gx, gy);
    this.run(pass, "trace", v.trace, v.tx, v.ty);
    this.run(pass, "learn", v.learn, Math.ceil(this.count / 64));
    pass.end();
    this.device.queue.submit([e.finish()]);
  }

  // new splats: [{ X, color, size, flat? }]
  add(list, opacity = .3) {
    list = list.slice(0, this.free.length + this.capacity - this.count);
    const q = this.device.queue, logit = Math.log(opacity / (1 - opacity)), zero = new Float32Array(32);
    const row = new Float32Array(16), fresh = list.length - this.free.length, block = fresh > 0 ? new Float32Array(fresh * 16) : null;
    let o = 0;
    for (const s of list) {
      const l = Math.log(s.size);
      row.set([...s.X, logit, l, l, l, 1, 0, 0, 0, 1, ...s.color, 0]);
      if (this.free.length) {
        const i = this.free.pop();
        q.writeBuffer(this.splats, i * 64, row); q.writeBuffer(this.memory, i * 128, zero); q.writeBuffer(this.watch, i * 16, zero, 0, 4);
      } else { block.set(row, o * 16); o++; }
    }
    if (o) { q.writeBuffer(this.splats, this.count * 64, block, 0, o * 16); this.count += o; }
  }

  clear() {
    for (const p of this.photos) p.data.destroy();
    const e = this.device.createCommandEncoder();
    for (const b of [this.splats, this.memory, this.watch]) e.clearBuffer(b);
    this.device.queue.submit([e.finish()]);
    Object.assign(this, { count: 0, steps: 0, free: [], photos: [] });
  }

  async read(buffer, size = buffer.size) {
    const copy = this.buffer(size, MAP_READ | COPY_DST), e = this.device.createCommandEncoder();
    e.copyBufferToBuffer(buffer, 0, copy, 0, size);
    this.device.queue.submit([e.finish()]);
    await copy.mapAsync(GPUMapMode.READ);
    const out = copy.getMappedRange().slice(0);
    copy.destroy();
    return out;
  }

  // Drop splats that faded away and split the ones the pictures pull at hardest, up to `limit` in all.
  async tidy(limit, share = .08) {
    const n = this.count;
    if (!n) return;
    const watch = new Float32Array(await this.read(this.watch, n * 16)), data = new Float32Array(await this.read(this.splats, n * 64));
    const plan = [], pull = [];
    let alive = 0;
    for (let i = 0; i < n; i++) {
      if (data[i * 16 + 7] < .5) continue;
      const seen = watch[i * 4 + 1], big = Math.exp(Math.max(data[i * 16 + 4], data[i * 16 + 5], data[i * 16 + 6]));
      if ((watch[i * 4 + 2] > 20 && data[i * 16 + 3] < -4) || big > this.biggest || !Number.isFinite(data[i * 16])) { plan.push(i, i, 0, 0); this.free.push(i); continue; }
      alive++;
      if (seen > 3) pull.push([watch[i * 4] / seen, i]);
    }
    pull.sort((a, b) => b[0] - a[0]);
    const room = Math.max(0, Math.min(limit - alive, Math.floor(alive * share), this.free.length + this.capacity - n, pull.length)), dead = plan.length / 4;
    const bits = () => Math.random() * 2 ** 32 >>> 0, slots = this.free.splice(0, Math.min(room, this.free.length));
    for (let k = 0; k < room; k++) plan.push(pull[k][1], slots[k] ?? this.count++, bits(), bits());
    this.alive = alive + room;
    const q = this.device.queue, jobs = [[0, dead], [dead, room]];
    for (const [from, size] of jobs) {   // removals first, so their slots can be reused
      if (!size) continue;
      const list = this.buffer(size * 16), camera = this.buffer(96, UNIFORM | COPY_DST), head = new Uint32Array(24);
      head[19] = size;
      q.writeBuffer(camera, 0, head);
      q.writeBuffer(list, 0, Uint32Array.from(plan.slice(from * 4, (from + size) * 4)));
      const e = this.device.createCommandEncoder(), pass = e.beginComputePass();
      this.run(pass, "grow", this.bind("grow", camera, this.splats, this.memory, this.watch, list), Math.ceil(size / 64));
      pass.end();
      q.submit([e.finish()]);
    }
  }

  // Draw from any viewpoint and hand back what was drawn: color + light left over, and depth.
  async look(view, T, f, cx, cy) {
    this.aim(view, T, f, cx, cy);
    const e = this.device.createCommandEncoder();
    this.paint(e, view).end();
    this.device.queue.submit([e.finish()]);
    return new Float32Array(await this.read(view.picture));
  }

  destroy() { this.device.destroy(); }
}

// Starting splats for a new photo: a grid over the parts nothing covers yet, each as far away as the tracked points
// around it. `drawn` is what look() returned for this view; `depths` is [x, y, depth, ...].
export function seeds(pixels, drawn, depths, { T, f, cx, cy, w, h }, gap = 5) {
  const out = [], n = depths.length / 3, K = 4, near = new Float64Array(K), z = new Float64Array(K);
  if (n < K) return out;
  for (let y = gap >> 1; y < h; y += gap) for (let x = gap >> 1; x < w; x += gap) {
    const i = y * w + x;
    if (!pixels[i * 4 + 3] || (drawn && drawn[i * 4 + 3] < .8)) continue;
    near.fill(Infinity);
    for (let j = 0; j < n; j++) {   // the few nearest tracked points
      let d = (depths[j * 3] - x) ** 2 + (depths[j * 3 + 1] - y) ** 2, v = depths[j * 3 + 2];
      for (let k = 0; k < K; k++) if (d < near[k]) { [near[k], d] = [d, near[k]]; [z[k], v] = [v, z[k]]; }
    }
    let a = 0, b = 0;
    for (let k = 0; k < K; k++) { const m = 1 / (near[k] + 25); a += m / z[k]; b += m; }
    const d = b / a, p = [(x - cx) / f * d - T[9], (y - cy) / f * d - T[10], d - T[11]];
    out.push({ X: [0, 1, 2].map(c => T[c] * p[0] + T[3 + c] * p[1] + T[6 + c] * p[2]), size: gap * .5 * d / f, color: [0, 1, 2].map(c => pixels[i * 4 + c] / 255) });
  }
  return out;
}
