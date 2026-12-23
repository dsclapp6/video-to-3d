// Reads the visitor's own scene file into the 12 numbers per splat that view.js draws. Two common formats:
// .ply as written by 3D Gaussian splatting tools, and .splat with 32 bytes per splat.
const MOST = 4e6;                                    // shortcut: more splats than this need over 200 MB of graphics memory; sort and send them in parts if anyone needs it
const TYPES = { float: [4, "getFloat32"], float32: [4, "getFloat32"], double: [8, "getFloat64"], uchar: [1, "getUint8"], uint8: [1, "getUint8"], char: [1, "getInt8"], int8: [1, "getInt8"], short: [2, "getInt16"], int16: [2, "getInt16"], ushort: [2, "getUint16"], uint16: [2, "getUint16"], int: [4, "getInt32"], int32: [4, "getInt32"], uint: [4, "getUint32"], uint32: [4, "getUint32"] };
const byte = (v) => Math.max(0, Math.min(255, Math.round(v * 170)));      // 170 is full brightness in view.js

export function parse(buffer, name) {
  return /\.ply$/i.test(name) ? ply(buffer) : splat(buffer);
}

function check(n, bytes, have) {
  if (!n) throw Error("There are no splats in this file.");
  if (n > MOST) throw Error(`This scene has ${(n / 1e6).toFixed(1)} million splats. The viewer takes up to 4 million.`);
  if (bytes > have) throw Error("This file is cut short.");
}

function ply(buffer) {
  const head = new TextDecoder("latin1").decode(new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 65536))), end = head.match(/end_header\r?\n/);
  if (!head.startsWith("ply") || !end) throw Error("This is not a PLY file.");
  if (!head.includes("format binary_little_endian")) throw Error("Only binary PLY files can be read.");
  let n = 0, stride = 0, inside = false;
  const at = {};
  for (const line of head.slice(0, end.index).split(/\r?\n/)) {
    const w = line.trim().split(/\s+/);
    if (w[0] === "element") {
      if (w[1] !== "vertex" && !n) throw Error("This PLY file is laid out in a way the viewer can't read.");
      inside = w[1] === "vertex"; if (inside) n = +w[2];
    }
    if (w[0] === "property" && inside) {
      const type = TYPES[w[1]];
      if (!type) throw Error("This PLY file is laid out in a way the viewer can't read.");
      at[w[2]] = [stride, type[1]]; stride += type[0];
    }
  }
  const need = ["x", "y", "z", "f_dc_0", "f_dc_1", "f_dc_2", "opacity", "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"];
  if (need.some((k) => !at[k])) throw Error("This PLY file holds points or a mesh. The viewer needs a Gaussian splatting scene.");
  const start = end.index + end[0].length, view = new DataView(buffer);
  check(n, start + n * stride, buffer.byteLength);
  const out = new Float32Array(n * 12), pack = new Uint32Array(out.buffer);
  const get = need.map((k) => at[k]);
  for (let i = 0; i < n; i++) {
    const o = start + i * stride, [x, y, z, r, g, b, a, s0, s1, s2, qw, qx, qy, qz] = get.map(([d, f]) => view[f](o + d, true));
    put(out, pack, i, x, y, z, 0.5 + 0.28209479 * r, 0.5 + 0.28209479 * g, 0.5 + 0.28209479 * b, 1 / (1 + Math.exp(-a)), Math.exp(s0), Math.exp(s1), Math.exp(s2), qw, qx, qy, qz);
  }
  return out;
}

function splat(buffer) {
  const n = buffer.byteLength / 32;
  if (n % 1) throw Error("This is not a .splat file.");
  check(n, 0, 0);
  const f = new Float32Array(buffer), c = new Uint8Array(buffer), out = new Float32Array(n * 12), pack = new Uint32Array(out.buffer);
  for (let i = 0; i < n; i++) {
    const o = i * 8, b = i * 32 + 24, q = (k) => (c[b + 4 + k] - 128) / 128;
    put(out, pack, i, f[o], f[o + 1], f[o + 2], c[b] / 255, c[b + 1] / 255, c[b + 2] / 255, c[b + 3] / 255, f[o + 3], f[o + 4], f[o + 5], q(0), q(1), q(2), q(3));
  }
  return out;
}

function put(out, pack, i, x, y, z, r, g, b, a, s0, s1, s2, qw, qx, qy, qz) {
  const p = i * 12, ok = [x, y, z, s0, s1, s2, qw, qx, qy, qz].every(Number.isFinite), long = Math.hypot(qw, qx, qy, qz) || 1;
  if (!ok) return;                                   // left at zero, which draws nothing
  out[p] = x; out[p + 1] = y; out[p + 2] = z; pack[p + 3] = byte(r) | byte(g) << 8 | byte(b) << 16;
  out[p + 4] = s0; out[p + 5] = s1; out[p + 6] = s2; out[p + 7] = a;
  out[p + 8] = qx / long; out[p + 9] = qy / long; out[p + 10] = qz / long; out[p + 11] = qw / long;
}

/** Middle of the scene and how far most of it reaches, ignoring stray splats. */
export function extent(data) {
  const n = data.length / 12, step = Math.max(1, Math.floor(n / 20000)), cols = [[], [], []];
  for (let i = 0; i < n; i += step) if (data[i * 12 + 7] > 0.1) for (let k = 0; k < 3; k++) cols[k].push(data[i * 12 + k]);
  if (!cols[0].length) throw Error("There is nothing to see in this file.");
  cols.forEach((c) => c.sort((a, b) => a - b));
  const at = (f) => cols.map((c) => c[Math.floor(f * (c.length - 1))]), low = at(0.1), high = at(0.9);
  return { middle: at(0.5), reach: Math.max(1e-3, Math.hypot(...high.map((v, k) => v - low[k])) / 2) };
}
