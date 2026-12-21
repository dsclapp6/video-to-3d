// Draws splats in any browser with WebGL 2. Each splat is a stretched square with a soft round falloff, painted from far
// to near. A worker keeps them sorted, so moving stays smooth.

const VERTEX = /* glsl */`#version 300 es
precision highp float; precision highp int;
uniform highp sampler2D spots; uniform mat4 view; uniform vec4 lens; uniform vec2 screen; uniform float reveal, calm;
uniform vec4 cloud, arrive;   // the loose cloud's middle and size; dots in place, dots on the way, loose dots to show, seconds
in vec2 corner; in uint which;
out vec2 at; out vec4 tint;
mat3 turn(vec4 q) {
  float x = q.x, y = q.y, z = q.z, w = q.w;
  return mat3(1. - 2. * (y * y + z * z), 2. * (x * y + w * z), 2. * (x * z - w * y),
              2. * (x * y - w * z), 1. - 2. * (x * x + z * z), 2. * (y * z + w * x),
              2. * (x * z + w * y), 2. * (y * z - w * x), 1. - 2. * (x * x + y * y));
}
vec4 spot(int k) { int i = int(which) * 3 + k; return texelFetch(spots, ivec2(i % 3072, i / 3072), 0); }
vec3 chance(uint n) {   // three numbers from 0 to 1 that depend only on the dot's number
  uvec3 v = uvec3(n, n + 7919u, n + 104729u) * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return vec3(v >> 8) / 16777216.;
}
void main() {
  vec4 a = spot(0), b = spot(1), q = spot(2);   // place + packed color, size + opacity, turn
  bool dust = b.x == 0.;   // a loose dot that belongs to no scene yet
  float g = dust ? 0. : smoothstep(0., 1., (arrive.x - float(which)) / arrive.y), gold = 1. - smoothstep(.35, .95, g);
  if (dust) q = vec4(0, 0, 0, 1);
  if (g < 1. && b.w > 0.) {
    vec3 h = chance(which), high = -vec3(view[0].y, view[1].y, view[2].y);
    float t = h.x * 6.2832, c = h.y * 2. - 1., s = cloud.w * (.0011 + .0035 * pow(h.z, 9.));
    vec3 off = cloud.w * pow(h.z, .4) * vec3(sqrt(1. - c * c) * vec2(cos(t), sin(t)), c).xzy;
    off += cloud.w * .05 * sin(arrive.w * vec3(.31, .23, .27) + h.zxy * 40.);
    a.xyz = mix(cloud.xyz + off, a.xyz, g) + cross(high, off) * g * (1. - g);
    b = vec4(mix(vec3(s), b.xyz, g * g), mix(float(which) < arrive.z ? .85 : 0., b.w, g));
  }
  vec3 p = (view * vec4(a.xyz, 1)).xyz;
  gl_Position = vec4(0, 0, 2, 1);
  if (p.z < .04 || b.w <= 0.) return;
  float f = lens.x / p.z;
  mat3 M = mat3(view) * turn(normalize(q)); M[0] *= b.x; M[1] *= b.y; M[2] *= b.z;
  vec3 u = f * (vec3(M[0].x, M[1].x, M[2].x) - p.x / p.z * vec3(M[0].z, M[1].z, M[2].z));
  vec3 v = f * (vec3(M[0].y, M[1].y, M[2].y) - p.y / p.z * vec3(M[0].z, M[1].z, M[2].z));
  float xx = dot(u, u) + .1, xy = dot(u, v), yy = dot(v, v) + .1;
  float mid = (xx + yy) / 2., gap = length(vec2((xx - yy) / 2., xy)), big = sqrt(mid + gap), small = sqrt(max(mid - gap, .05));
  vec2 m = vec2(f * p.x, f * p.y) + lens.yz;
  if (any(greaterThan(abs(m / screen - .5), vec2(.5) + 3. * big / screen)) || big > screen.x * 2.) return;
  vec2 axis = gap < 1e-5 ? vec2(1, 0) : normalize(abs(xy) < 1e-6 * gap ? (xx > yy ? vec2(1, 0) : vec2(0, 1)) : vec2(xy, mid + gap - xx));
  vec2 s = m + 3. * (corner.x * big * axis + corner.y * small * vec2(-axis.y, axis.x));
  gl_Position = vec4(s.x / screen.x * 2. - 1., 1. - s.y / screen.y * 2., 0, 1);
  uint c = floatBitsToUint(a.w);
  at = corner * 3.;
  tint = vec4(float(c & 255u), float((c >> 8) & 255u), float((c >> 16) & 255u), 0) / 255.;
  tint.rgb = mix(tint.rgb, vec3(1., .74, .34) * (.6 + .5 * chance(which).y), gold);
  tint.a = b.w * mix(1., clamp(4. / big, .08, 1.), gold) * clamp((reveal - length(a.xyz - vec3(0, 0, 1)) * .2) * 3., 0., 1.);
  if (calm > 0.) tint.a *= (1. - smoothstep(.06, .16, small / screen.x)) * smoothstep(.04, .2, p.z);   // a blob right in front of the eye hides the rest
}`;
const FRAGMENT = /* glsl */`#version 300 es
precision highp float;
in vec2 at; in vec4 tint; out vec4 color;
void main() { float d = dot(at, at); if (d > 9.) discard; float a = tint.a * exp(-.5 * d); color = vec4(tint.rgb * a, a); }`;
// the blurred surroundings, behind everything: one big triangle
const BEHIND = [/* glsl */`#version 300 es
in vec2 corner; out vec2 at; void main() { at = corner * 2. + 1.; gl_Position = vec4(at, 0, 1); }`,
/* glsl */`#version 300 es
precision highp float; uniform sampler2D around; uniform mat4 view; uniform vec4 lens; uniform vec2 screen; uniform float share; in vec2 at; out vec4 color;
void main() {
  vec3 d = normalize(vec3(at.x * screen.x / 2., -at.y * screen.y / 2., lens.x)) * mat3(view);
  vec2 uv = vec2(atan(d.x, d.z) / 6.28318531 + .5, acos(clamp(-d.y, -1., 1.)) / 3.14159265);
  color = vec4(mix(vec3(.071, .059, .043), textureLod(around, uv, 0.).rgb, share), 1);
}`];
const LINES = [/* glsl */`#version 300 es
uniform mat4 view; uniform vec4 lens; uniform vec2 screen; in vec3 place; uniform float dot_;
void main() { vec4 p = view * vec4(place, 1); gl_PointSize = dot_; gl_Position = vec4((lens.x * p.x + lens.y * p.z) / screen.x * 2. - p.z, p.z - (lens.x * p.y + lens.z * p.z) / screen.y * 2., 0, p.z); }`,
/* glsl */`#version 300 es
precision mediump float; uniform vec4 ink; out vec4 color; void main() { color = ink; }`];

export class View {
  constructor(canvas) {
    const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "high-performance" });
    if (!gl) throw new Error("This browser cannot show 3D graphics (WebGL 2 is missing or turned off).");
    Object.assign(this, { canvas, gl, count: 0, shown: 0, scale: 1, reveal: 99, path: null, real: 0, settled: 0, band: 1, crowd: 30000, cloud: [0, 0, 1, 1], time: 0, around: 0 });
    this.program = this.build(VERTEX, FRAGMENT, ["corner", "which"]);
    this.lines = this.build(...LINES, ["place"]);
    this.behind = this.build(...BEHIND, ["corner"]);
    this.shape = gl.createVertexArray();
    gl.bindVertexArray(this.shape);
    this.fill(gl.ARRAY_BUFFER, gl.createBuffer(), Float32Array.of(-1, -1, 1, -1, -1, 1, 1, 1));
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.order = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.order);
    gl.enableVertexAttribArray(1); gl.vertexAttribIPointer(1, 1, gl.UNSIGNED_INT, 0, 0); gl.vertexAttribDivisor(1, 1);
    this.track = gl.createVertexArray();
    gl.bindVertexArray(this.track);
    this.trackData = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.trackData);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    this.texture = gl.createTexture();
    this.sky = gl.createTexture();
    this.worker = new Worker(new URL("sort-worker.js", import.meta.url));
    this.worker.onmessage = ({ data }) => {
      this.busy = false;
      if (data.length !== this.count) { this.sorted = null; return; }
      this.fill(gl.ARRAY_BUFFER, this.order, data, gl.DYNAMIC_DRAW);
      this.shown = data.length;
      this.dirty = true;
    };
  }
  build(vertex, fragment, names) {
    const gl = this.gl, p = gl.createProgram();
    for (const [type, code] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) { const s = gl.createShader(type); gl.shaderSource(s, code); gl.compileShader(s); gl.attachShader(p, s); }
    names.forEach((n, i) => gl.bindAttribLocation(p, i, n));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`The 3D view could not start. ${gl.getProgramInfoLog(p) ?? ""}`);
    return { p, at: new Proxy({}, { get: (o, n) => o[n] ??= gl.getUniformLocation(p, n) }) };
  }
  fill(kind, buffer, data, use = this.gl.STATIC_DRAW) { this.gl.bindBuffer(kind, buffer); this.gl.bufferData(kind, data, use); }

  // data: 12 numbers per splat: place, color (RGB packed in 4 bytes), size, opacity, turn (a quaternion)
  // dust: fill up to this many dots with loose ones
  set(data, dust = 0) {
    this.real = data.length / 12;
    this.settled = Math.min(this.settled, this.full);
    const gl = this.gl, n = Math.max(this.real, dust), rows = Math.ceil(n / 1024) || 1, full = new Float32Array(rows * 1024 * 12), places = new Float32Array(n * 3);
    full.set(data);
    for (let i = this.real; i < n; i++) full[i * 12 + 7] = 1;
    for (let i = 0; i < this.real; i++) places.set(data.subarray(i * 12, i * 12 + 3), i * 3);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 3072, rows, 0, gl.RGBA, gl.FLOAT, full);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
    if (!n) this.shown = 0;   // otherwise keep the old order until the new one is ready; splats that are gone read as empty
    this.count = n;
    this.sorted = null;
    this.worker.postMessage({ places }, [places.buffer]);
    this.dirty = true;
  }
  // what to show behind the splats: a 48 by 24 map from surroundings(), or nothing
  surround(map) {
    const gl = this.gl;
    this.around = 0; this.aim = map ? 1 : 0; this.dirty = true;
    if (!map) return;
    gl.bindTexture(gl.TEXTURE_2D, this.sky);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 48, 24, 0, gl.RGBA, gl.UNSIGNED_BYTE, map);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.REPEAT], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  }
  get full() { return this.real ? this.real + this.band : 0; }   // `settled` when every dot is in place
  get loose() { return this.count > this.real || this.settled < this.full; }
  setPath(places) { this.path = places?.length ? places.length / 3 : 0; if (this.path) this.fill(this.gl.ARRAY_BUFFER, this.trackData, Float32Array.from(places), this.gl.DYNAMIC_DRAW); this.dirty = true; }

  // T: world to camera (see geometry.js). `zoom`: focal length as a share of the picture's height.
  draw(T, zoom) {
    const { gl, canvas } = this, w = canvas.width, h = canvas.height, look = [T[6], T[7], T[8]];
    if (this.count && !this.busy && !(this.sorted && this.sorted.every((v, i) => Math.abs(v - look[i]) < .004))) {
      this.busy = true; this.sorted = look;
      this.worker.postMessage({ look });
    }
    gl.viewport(0, 0, w, h);
    gl.clearColor(.071, .059, .043, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const M = [T[0], T[3], T[6], 0, T[1], T[4], T[7], 0, T[2], T[5], T[8], 0, T[9], T[10], T[11], 1];
    const ready = ({ p, at }) => { gl.useProgram(p); gl.uniformMatrix4fv(at.view, false, M); gl.uniform4f(at.lens, zoom * h, w / 2, h / 2, 0); gl.uniform2f(at.screen, w, h); return at; };
    if (this.aim) {   // fades in over about half a second
      this.around = Math.min(1, this.around + .035);
      const at = ready(this.behind);
      gl.uniform1i(at.around, 0); gl.uniform1f(at.share, this.around);
      gl.bindTexture(gl.TEXTURE_2D, this.sky);
      gl.bindVertexArray(this.shape);
      gl.disable(gl.BLEND);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.enable(gl.BLEND);
    }
    if (this.shown) {
      const at = ready(this.program);
      gl.uniform1i(at.spots, 0); gl.uniform1f(at.reveal, this.reveal);
      gl.uniform1f(at.calm, this.aim ?? 0);
      gl.uniform4f(at.cloud, ...this.cloud); gl.uniform4f(at.arrive, this.settled, this.band, this.crowd, this.time);
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.bindVertexArray(this.shape);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.shown);
    }
    if (this.path) {
      const at = ready(this.lines);
      gl.bindVertexArray(this.track);
      gl.uniform4f(at.ink, .961, .722, .290, 1); gl.uniform1f(at.dot_, 1);
      gl.drawArrays(gl.LINE_STRIP, 0, this.path);
      gl.uniform1f(at.dot_, Math.max(6, h / 90));
      gl.drawArrays(gl.POINTS, this.path - 1, 1);
    }
    this.dirty = this.around < this.aim;
  }
}

// ---- the scene file: 16 bytes per splat, in blocks of 256 neighbors, gzipped ----
// header: count. Then per block 6 floats (corner and size of its box). Then columns: place 3 x 2 bytes, size 3, turn 3, color 3, opacity 1.
const SMALL = -12, LARGE = 4;   // log sizes

// Neighbors in the file are neighbors in space. Mixed up, the dots gather everywhere at once.
export function shuffle(data) {
  const colors = new Uint32Array(data.buffer), out = new Uint32Array(data.length), n = data.length / 12;   // whole numbers, so no packed color changes on the way
  let step = Math.floor(n * .618) || 1;
  const shared = (a, b) => b ? shared(b, a % b) : a;
  while (shared(step, n) > 1) step++;   // sharing no factor with n, the steps visit every dot once
  for (let i = 0; i < n; i++) { const k = i * step % n * 12; out.set(colors.subarray(k, k + 12), i * 12); }
  return new Float32Array(out.buffer);
}

export async function unpack(response) {
  const data = await new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  const n = new Uint32Array(data, 0, 1)[0], blocks = Math.ceil(n / 256), box = new Float32Array(data, 4, blocks * 6);
  let o = 4 + blocks * 24;
  const col = (k, bytes) => Array.from({ length: k }, () => { const a = bytes === 2 ? new Uint8Array(data, o, n * 2) : new Uint8Array(data, o, n); o += a.length; return a; });
  const place = col(3, 2), size = col(3, 1), spin = col(3, 1), color = col(3, 1), [opacity] = col(1, 1);
  const out = new Float32Array(n * 12), pack = new Uint32Array(out.buffer);
  for (let i = 0; i < n; i++) {
    const b = (i >> 8) * 6, p = i * 12;
    for (let k = 0; k < 3; k++) {
      out[p + k] = box[b + k] + (place[k][i] + place[k][n + i] * 256) / 65535 * box[b + 3 + k];
      out[p + 4 + k] = Math.exp(SMALL + size[k][i] / 255 * (LARGE - SMALL));
      out[p + 8 + k] = spin[k][i] / 127.5 - 1;
    }
    pack[p + 3] = color[0][i] | color[1][i] << 8 | color[2][i] << 16;
    out[p + 7] = opacity[i] / 255;
    out[p + 11] = Math.sqrt(Math.max(0, 1 - out[p + 8] ** 2 - out[p + 9] ** 2 - out[p + 10] ** 2));
  }
  return out;
}

export async function pack(data) {   // data as for View.set
  const n = data.length / 12, colors = new Uint32Array(data.buffer, data.byteOffset, data.length), lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { const v = squash(data[i * 12 + k]); lo[k] = Math.min(lo[k], v); hi[k] = Math.max(hi[k], v); }
  const code = new Float64Array(n);   // neighbors in space get neighboring numbers
  for (let i = 0; i < n; i++) {
    let c = 0;
    const q = [0, 1, 2].map(k => (squash(data[i * 12 + k]) - lo[k]) / (hi[k] - lo[k] || 1) * 65535 | 0);
    for (let b = 15; b >= 0; b--) for (let k = 0; k < 3; k++) c = c * 2 + (q[k] >> b & 1);
    code[i] = c;
  }
  const order = Uint32Array.from({ length: n }, (_, i) => i).sort((a, b) => code[a] - code[b]), blocks = Math.ceil(n / 256);
  const out = new Uint8Array(4 + blocks * 24 + n * 16), box = new Float32Array(out.buffer, 4, blocks * 6), start = 4 + blocks * 24;
  new Uint32Array(out.buffer, 0, 1)[0] = n;
  const byte = v => Math.max(0, Math.min(255, Math.round(v)));
  for (let b = 0; b < blocks; b++) {
    const ids = order.subarray(b * 256, b * 256 + 256);
    for (let k = 0; k < 3; k++) { let a = Infinity, z = -Infinity; for (const i of ids) { a = Math.min(a, data[i * 12 + k]); z = Math.max(z, data[i * 12 + k]); } box[b * 6 + k] = a; box[b * 6 + 3 + k] = z - a || 1e-9; }
  }
  for (let j = 0; j < n; j++) {
    const i = order[j] * 12, b = (j >> 8) * 6, flip = data[i + 11] < 0 ? -1 : 1, c = colors[i + 3];
    for (let k = 0; k < 3; k++) {
      const v = Math.round((data[i + k] - box[b + k]) / box[b + 3 + k] * 65535);
      out[start + k * 2 * n + j] = v & 255; out[start + k * 2 * n + n + j] = v >> 8;
      out[start + (6 + k) * n + j] = byte((Math.log(data[i + 4 + k]) - SMALL) / (LARGE - SMALL) * 255);
      out[start + (9 + k) * n + j] = byte((data[i + 8 + k] * flip + 1) * 127.5);
      out[start + (12 + k) * n + j] = c >> k * 8 & 255;
    }
    out[start + 15 * n + j] = byte(data[i + 7] * 255);
  }
  return new Response(new Blob([out]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
}
const squash = v => Math.sign(v) * Math.log1p(Math.abs(v));

// from the trainer's 16 numbers per splat to the 12 used here
export function fromTrainer(data, n) {
  const out = new Float32Array(n * 12), color = new Uint32Array(out.buffer);
  let m = 0;
  for (let i = 0; i < n; i++) {
    const s = i * 16, alpha = 1 / (1 + Math.exp(-data[s + 3]));
    if (data[s + 7] < .5 || alpha < .02) continue;
    const o = m++ * 12, c = k => Math.max(0, Math.min(255, Math.round(data[s + 12 + k] * 255)));
    for (let k = 0; k < 3; k++) { out[o + k] = data[s + k]; out[o + 4 + k] = Math.exp(data[s + 4 + k]); }
    color[o + 3] = c(0) | c(1) << 8 | c(2) << 16;
    out[o + 7] = alpha;
    for (let k = 0; k < 4; k++) out[o + 8 + k] = data[s + 8 + k];
  }
  return out.slice(0, m * 12);
}
