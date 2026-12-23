// Checks where the page lets its 3D camera go, on every published scene:  node check-web.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import { add, cameraOf, dot, drag, filmedAt, keep, nearest, poseOf } from "./web/camera.js";

const far = (a, b) => Math.hypot(...add(a.eye, b.eye, -1)), angle = (a, b) => Math.acos(Math.min(1, dot(a.ahead, b.ahead))) * 180 / Math.PI;
for (const file of fs.readdirSync("web/scenes").filter(f => f.endsWith(".json"))) {
  const { shots: raw, up, frames, points, room } = JSON.parse(fs.readFileSync(`web/scenes/${file}`)), shots = raw.map(s => ({ ...s, ...cameraOf(s.pose, s.depth) }));
  // a pose survives the way there and back, apart from the leveling, and playing passes through every filmed place
  for (const s of shots) {
    poseOf(s).forEach((v, i) => assert(Math.abs(v - s.pose[i]) < 1e-3, `${file} pose`));
    assert(far(filmedAt(shots, s.frame), s) < 1e-6 && far(nearest(shots, s), s) < .01);
    assert(s.frame < frames && Math.max(...s.sees) < points.length / 6);
  }
  // wherever a visitor drags, the view stays within the scene's limit once it has eased back, and nearly all of the path can be reached
  let off = 0, aim = 0;
  const met = new Set();
  for (let start = 0; start < shots.length; start += 12) {
    for (let way = 0; way < 8; way++) {
      let cam = shots[start];
      for (let i = 0; i < 40; i++) {
        const a = way * Math.PI / 4 + Math.sin(i / 6) * .5;
        cam = drag(shots, cam, up, Math.cos(a) * .06, Math.sin(a) * .06, room);
        shots.forEach((s, k) => { if (far(s, cam) < .12 && angle(s, cam) < 14) met.add(k); });
      }
      for (let i = 0; i < 30; i++) cam = keep(shots, cam, room);
      off = Math.max(off, Math.min(...shots.map(s => far(s, cam)))); aim = Math.max(aim, angle(nearest(shots, cam), cam));
    }
  }
  console.log(`${file}: at most ${(off * 100).toFixed(0)}% of the distance to the subject and ${aim.toFixed(0)} degrees from a filmed view; ${Math.round(met.size / shots.length * 100)}% of the path met`);
  const most = Math.max(...room);
  assert(off < most * 1.15 && off > most * .5 && aim < most * 75 + 5 && met.size / shots.length > .6, file);
}

// a visitor's own file: one splat written as .ply and as .splat reads back the same
import { parse } from "./web/file.js";
const names = ["x", "y", "z", "f_dc_0", "f_dc_1", "f_dc_2", "opacity", "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"];
const head = Buffer.from(`ply\nformat binary_little_endian 1.0\nelement vertex 1\n${names.map(n => `property float ${n}`).join("\n")}\nend_header\n`);
const ply = Uint8Array.from(Buffer.concat([head, Buffer.from(Float32Array.of(1, 2, 3, 0, 0, 0, 0, ...[.1, .2, .3].map(Math.log), 2, 0, 0, 0).buffer)])).buffer;
const splat = new ArrayBuffer(32);
new Float32Array(splat).set([1, 2, 3, .1, .2, .3]);
new Uint8Array(splat).set([128, 128, 128, 128, 255, 128, 128, 128], 24);
const [a, b] = [parse(ply, "a.ply"), parse(splat, "a.splat")];
for (const k of [0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11]) assert(Math.abs(a[k] - b[k]) < .01, `number ${k}`);
assert.throws(() => parse(ply.slice(0, -8), "a.ply"), /cut short/);
assert.throws(() => parse(new ArrayBuffer(33), "a.splat"));
console.log("own files: ok");
