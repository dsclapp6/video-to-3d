// Draws the scene in any browser with WebGL 2. Each splat is a stretched square with a soft round falloff, painted from
// far to near. A worker keeps them sorted, so moving stays smooth. Also draws the plain points and the camera path.

const VERTEX = /* glsl */`#version 300 es
precision highp float; precision highp int;
uniform highp sampler2D spots; uniform mat4 view; uniform vec3 lens; uniform vec2 screen; uniform float share, soft;
in vec2 corner; in uint which;
out vec2 at; out vec4 tint;
mat3 turn(vec4 q) {
  float x = q.x, y = q.y, z = q.z, w = q.w;
  return mat3(1. - 2. * (y * y + z * z), 2. * (x * y + w * z), 2. * (x * z - w * y),
              2. * (x * y - w * z), 1. - 2. * (x * x + z * z), 2. * (y * z + w * x),
              2. * (x * z + w * y), 2. * (y * z - w * x), 1. - 2. * (x * x + y * y));
}
vec4 spot(int k) { int i = int(which) * 3 + k; return texelFetch(spots, ivec2(i % 3072, i / 3072), 0); }
void main() {
  vec4 a = spot(0), b = spot(1), q = spot(2);   // place + packed color, size + opacity, turn
  vec3 p = (view * vec4(a.xyz, 1)).xyz;
  gl_Position = vec4(0, 0, 2, 1);
  if (p.z < .04) return;
  float f = lens.x / p.z;
  vec2 edge = .65 * screen / lens.x, lean = clamp(p.xy / p.z, -edge, edge);   // past the picture's edge the flat stretch would smear a splat across it
  mat3 M = mat3(view) * turn(normalize(q)); M[0] *= b.x; M[1] *= b.y; M[2] *= b.z;
  vec3 u = f * (vec3(M[0].x, M[1].x, M[2].x) - lean.x * vec3(M[0].z, M[1].z, M[2].z));
  vec3 v = f * (vec3(M[0].y, M[1].y, M[2].y) - lean.y * vec3(M[0].z, M[1].z, M[2].z));
  float xx = dot(u, u) + soft, xy = dot(u, v), yy = dot(v, v) + soft;
  float mid = (xx + yy) / 2., gap = length(vec2((xx - yy) / 2., xy)), big = sqrt(mid + gap), small = sqrt(max(mid - gap, .05));
  vec2 m = f * p.xy + lens.yz;
  if (any(greaterThan(abs(m / screen - .5), vec2(.5) + 3. * big / screen)) || big > screen.x * 2.) return;
  vec2 axis = gap < 1e-5 ? vec2(1, 0) : normalize(abs(xy) < 1e-6 * gap ? (xx > yy ? vec2(1, 0) : vec2(0, 1)) : vec2(xy, mid + gap - xx));
  vec2 s = m + 3. * (corner.x * big * axis + corner.y * small * vec2(-axis.y, axis.x));
  gl_Position = vec4(s.x / screen.x * 2. - 1., 1. - s.y / screen.y * 2., 0, 1);
  uint c = floatBitsToUint(a.w);
  at = corner * 3.;
  tint = vec4(float(c & 255u) / 170., float((c >> 8) & 255u) / 170., float((c >> 16) & 255u) / 170., b.w * share);
}`;
const FRAGMENT = /* glsl */`#version 300 es
precision highp float;
in vec2 at; in vec4 tint; out vec4 color;
void main() { float d = dot(at, at); if (d > 9.) discard; float a = tint.a * exp(-.5 * d); color = vec4(tint.rgb * a, a); }`;
const FLAT = [/* glsl */`#version 300 es
uniform mat4 view; uniform vec3 lens; uniform vec2 screen; uniform float size; in vec3 place; in vec3 paint; out vec3 ink;
void main() {
  vec4 p = view * vec4(place, 1); ink = paint; gl_PointSize = size;
  gl_Position = vec4((lens.x * p.x + lens.y * p.z) / screen.x * 2. - p.z, p.z - (lens.x * p.y + lens.z * p.z) / screen.y * 2., 0, p.z);
}`,
/* glsl */`#version 300 es
precision mediump float; uniform float share; in vec3 ink; out vec4 color; void main() { color = vec4(ink * share, share); }`];

export class View {
  constructor(canvas) {
    const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "high-performance" });
    if (!gl) throw new Error("WebGL 2 is missing");
    Object.assign(this, { canvas, gl, count: 0, shown: 0, sorted: null, busy: false, dirty: true, batches: {} });
    this.program = this.build(VERTEX, FRAGMENT, ["corner", "which"]);
    this.flat = this.build(...FLAT, ["place", "paint"]);
    this.shape = gl.createVertexArray();
    gl.bindVertexArray(this.shape);
    this.fill(gl.createBuffer(), Float32Array.of(-1, -1, 1, -1, -1, 1, 1, 1));
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.order = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.order);
    gl.enableVertexAttribArray(1); gl.vertexAttribIPointer(1, 1, gl.UNSIGNED_INT, 0, 0); gl.vertexAttribDivisor(1, 1);
    this.texture = gl.createTexture();
    this.worker = new Worker(new URL("sort-worker.js", import.meta.url));
    this.worker.onmessage = ({ data }) => {
      this.busy = false;
      if (data.length !== this.count) { this.sorted = null; return; }   // sorted for the scene before this one
      this.fill(this.order, data, gl.DYNAMIC_DRAW);
      this.shown = data.length;
      this.dirty = true;
    };
  }
  build(vertex, fragment, names) {
    const gl = this.gl, p = gl.createProgram();
    for (const [type, code] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) { const s = gl.createShader(type); gl.shaderSource(s, code); gl.compileShader(s); gl.attachShader(p, s); }
    names.forEach((n, i) => gl.bindAttribLocation(p, i, n));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? "the shaders did not link");
    return { p, at: new Proxy({}, { get: (o, n) => o[n] ??= gl.getUniformLocation(p, n) }) };
  }
  fill(buffer, data, use = this.gl.STATIC_DRAW) { this.gl.bindBuffer(this.gl.ARRAY_BUFFER, buffer); this.gl.bufferData(this.gl.ARRAY_BUFFER, data, use); }

  // data: 12 numbers per splat: place, color (RGB packed in 4 bytes), size, opacity, turn (a quaternion)
  // trained: the height of the pictures it was trained on
  set(data, trained) {
    this.trained = trained;
    const gl = this.gl, n = this.count = data.length / 12, rows = Math.ceil(n / 1024) || 1, full = new Float32Array(rows * 3072 * 4), places = new Float32Array(n * 3);
    full.set(data);
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) places[i * 3 + k] = data[i * 12 + k];
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 3072, rows, 0, gl.RGBA, gl.FLOAT, full);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
    this.shown = 0;
    this.sorted = null;
    this.worker.postMessage({ places }, [places.buffer]);
    this.dirty = true;
  }
  // Something flat to draw on top. data: 6 numbers per corner, place and color. kind: "POINTS", "LINES" or "LINE_STRIP"
  put(name, kind, data) {
    const gl = this.gl, b = this.batches[name] ??= { shape: gl.createVertexArray(), buffer: gl.createBuffer() };
    Object.assign(b, { kind: gl[kind], count: data.length / 6 });
    gl.bindVertexArray(b.shape);
    this.fill(b.buffer, Float32Array.from(data), gl.DYNAMIC_DRAW);
    for (const k of [0, 1]) { gl.enableVertexAttribArray(k); gl.vertexAttribPointer(k, 3, gl.FLOAT, false, 24, k * 12); }
    this.dirty = true;
  }

  // T: world to camera, 12 numbers: rotation row by row, then shift. zoom: focal length as a share of the picture's height.
  // points: 0 shows the scene, 1 the points and the path, and between the two one fades into the other
  draw(T, zoom, points) {
    const { gl, canvas } = this, w = canvas.width, h = canvas.height, look = [T[6], T[7], T[8]];
    if (this.count && !this.busy && !(this.sorted && this.sorted.every((v, i) => Math.abs(v - look[i]) < .004))) {
      this.busy = true; this.sorted = look;
      this.worker.postMessage({ look });
    }
    gl.viewport(0, 0, w, h);
    gl.clearColor(.067, .075, .078, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const M = [T[0], T[3], T[6], 0, T[1], T[4], T[7], 0, T[2], T[5], T[8], 0, T[9], T[10], T[11], 1];
    const ready = ({ p, at }, share) => { gl.useProgram(p); gl.uniformMatrix4fv(at.view, false, M); gl.uniform3f(at.lens, zoom * h, w / 2, h / 2); gl.uniform2f(at.screen, w, h); gl.uniform1f(at.share, share); return at; };
    if (this.shown && points < 1) {
      const at = ready(this.program, 1 - points);
      gl.uniform1i(at.spots, 0);
      gl.uniform1f(at.soft, Math.max(.1, .3 * (h / this.trained) ** 2));   // training blurs each splat by .3 of its own pixels, squared
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.bindVertexArray(this.shape);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.shown);
    }
    if (points > 0) {
      const at = ready(this.flat, points);
      gl.uniform1f(at.size, Math.max(2, h / 320));
      for (const b of Object.values(this.batches)) { gl.bindVertexArray(b.shape); gl.drawArrays(b.kind, 0, b.count); }
    }
    this.dirty = false;
  }
}

// ---- the scene file, written by make_site.py: 16 bytes per splat, in blocks of 256 neighbors, gzipped ----
// header: count. Then per block 6 floats (corner and size of its box). Then columns: place 3 x 2 bytes, size 3, turn 3, color 3 (170 is full brightness, so highlights can go over it), opacity 1.
const SMALL = -12, LARGE = 4;   // log sizes

export async function unpack(response) {
  const data = await new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  const n = new Uint32Array(data, 0, 1)[0], blocks = Math.ceil(n / 256), box = new Float32Array(data, 4, blocks * 6);
  let o = 4 + blocks * 24;
  const col = (k, bytes) => Array.from({ length: k }, () => { const a = new Uint8Array(data, o, n * bytes); o += a.length; return a; });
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
