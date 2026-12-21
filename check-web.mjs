// Fast checks of the camera math in the website and the viewer against made-up scenes with known answers: node check-web.mjs
import assert from "node:assert/strict";
import { backing, bundle, center, fade, filmed, findPose, give, identity, level, nudge, project, surroundings } from "./web/geometry.js";
import { pyramid, slide } from "./web/tracker.js";
import { shuffle } from "./web/view.js";
import { glance, unsuited } from "./web/scan.js";

let s = 1;
const random = () => (s = (s * 16807) % 2147483647) / 2147483647 - .5;

// 12 cameras looking at 300 points through a known lens; positions start off wrong and must come back
const lens = { f: 500, k: -.05, cx: 320, cy: 240 }, seen = [];
const points = Array.from({ length: 300 }, () => Float64Array.of(random() * 4, random() * 3, 3 + random() * 2));
const cams = Array.from({ length: 12 }, (_, c) => ({ T: nudge(identity(), [random() * .2, random() * .2, random() * .1, (c - 6) * .12, random() * .5, random() * .5]), fixed: !c }));
cams.forEach((cam, c) => points.forEach((X, n) => {
  const p = project(cam.T, X, lens);
  if (p && p[0] > 0 && p[0] < 640 && p[1] > 0 && p[1] < 480) seen.push(c, n, p[0] + random() * .5, p[1] + random() * .5);
}));
const guess = { f: 430, k: 0, cx: 320, cy: 240 };
const off = cams.map((c, i) => ({ T: i ? nudge(c.T, Array.from({ length: 6 }, () => random() * .06)) : c.T, fixed: !i }));
const error = bundle(off, points.map(X => X.map(v => v + random() * .3)), new Float64Array(seen), guess, { rounds: 30, freeLens: true });
assert(error < .5 && Math.abs(guess.f - 500) < 5, `error ${error}, focal length ${guess.f}`);

// one camera, with a quarter of the matches wrong
const pairs = points.map(X => ({ X, q: project(cams[7].T, X, lens) })).filter(p => p.q)
  .map(({ X, q }, i) => ({ X, x: q[0] + (i % 4 ? 0 : 80 * random()), y: q[1], row: q[1] / 480 - .5 }));
const found = findPose(nudge(cams[7].T, [.1, -.1, .05, .2, .1, .1]), pairs, lens);
assert(found.T.every((v, i) => Math.abs(v - cams[7].T[i]) < .01));

// a picture moved by 40 and -25 pixels and turned by 0.08 radians
const w = 640, h = 480, blobs = Array.from({ length: 150 }, () => [random() * 900 + 320, random() * 700 + 240, 15 + 30 * (random() + .5), 200 * random()]);
const draw = (dx, dy, turn) => {
  const out = new Uint8Array(w * h * 4), c = Math.cos(turn), q = Math.sin(turn);
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 4) {
    const X = x - 320 - dx, Y = y - 240 - dy, u = c * X + q * Y + 320, v = c * Y - q * X + 240;
    let light = 128;
    for (const [bx, by, size, b] of blobs) light += b * Math.exp(-((u - bx) ** 2 + (v - by) ** 2) / (2 * size * size));
    out[i] = out[i + 1] = out[i + 2] = Math.max(0, Math.min(255, light));
  }
  return pyramid(out, w, h);
};
const [dx, dy, turn] = slide(draw(0, 0, 0), draw(40, -25, .08));
assert(Math.abs(dx - 40) < 2 && Math.abs(dy + 25) < 2 && Math.abs(turn - .08) < .01, `moved ${dx} ${dy}, turned ${turn}`);

// "up" for cameras that circle a thing and look 34 degrees down at it, held upright and then turned a quarter
const held = turned => Array.from({ length: 9 }, (_, i) => {
  const a = i * .25, c = Math.cos(a), q = Math.sin(a), C = Math.cos(.6), S = Math.sin(.6);
  const right = [c, 0, -q], down = [-S * q, C, -S * c], ahead = [C * q, S, C * c];   // the world's y axis points down
  return [...(turned ? down.map(v => -v) : right), ...(turned ? right : down), ...ahead, 0, 0, 0];
});
for (const [turned, quarters] of [[0, 0], [1, 3]]) {
  const error = Math.acos(-level(held(turned), quarters)[1]) * 180 / Math.PI;
  assert(error < 3, `"up" is off by ${error.toFixed(1)} degrees`);
}
// the limit on looking around: filmed views pass, and stepping back, looking away and widening the view all count against it
{
  const lens = { f: 500, cx: 319.5, cy: 239.5 }, shots = Array.from({ length: 12 }, (_, i) => ({ T: [1, 0, 0, 0, 1, 0, 0, 0, 1, -i * .04, 0, 0], lens })), P = shots[6].T;
  const wall = new Float32Array(3000 * 12);   // a flat wall two units ahead, wider than what was filmed
  for (let i = 0; i < 3000; i++) wall.set([(i % 60 - 30) / 8 + .22, (Math.floor(i / 60) - 25) / 8, 2, 0, .02, .02, .02, 1], i * 12);
  const gap = backing(shots, 640, 480, wall), away = [-1, 0, 0, 0, 1, 0, 0, 0, -1, 0, 0, 0], near = filmed(shots.map(s => s.T));
  assert(gap(P, .5, .38) < .02, "a filmed view is backed up");
  assert(gap(P, 1.2, .38) > .3, "a view wider than the photos is not");
  assert(gap([...P.slice(0, 11), 1.5], .5, .38) > .3, "nor is one from far behind");
  assert(gap(away, .5, .38) > .99, "nor is looking away");
  assert(near(center(P)) < 1e-9 && give(near([.22, 0, -.05])) === 1 && give(near([.22, 0, -1])) === 0);
  // blobs no photo saw disappear, as do ones right in front of the camera; the wall stays
  const odd = wall.slice(0, 36); odd.set([.22, 0, 2], 0); odd.set([0, 0, -3], 12); odd.set([.24, 0, .03], 24);
  const kept = fade(odd, shots, 640, 480);
  assert(kept.length === 12 && kept[2] === 2 && kept[7] === 1);
  // the surroundings keep the color of what was filmed and fill the rest without holes
  const map = surroundings(shots.map(s => ({ ...s, small: [320, 240, 200, 100, 50] })));
  assert(map.length === 48 * 24 * 4 && map.every((v, i) => v === [200, 100, 50, 255][i % 4]));
}
// mixing up the dots keeps every one of them, bit for bit
for (const n of [1, 2, 1000, 1001]) {
  const bits = Uint32Array.from({ length: n * 12 }, (_, i) => i % 12 === 3 ? 0xffc00000 + (i / 12 | 0) : i), mixed = new Uint32Array(shuffle(new Float32Array(bits.buffer)).buffer);
  const row = (a, i) => a.slice(i * 12, i * 12 + 12).join(), rows = a => Array.from({ length: n }, (_, i) => row(a, i)).sort().join("|");
  assert.equal(rows(mixed), rows(bits));
}
// the look at a clip before the wait: a moving, lit clip passes; dark, still and short ones are named
{
  const shot = (shift, light = 1) => Uint8ClampedArray.from({ length: 64 * 48 * 4 }, (_, i) => { const n = i >> 2, x = n % 64 + shift, y = n >> 6; return i % 4 === 3 ? 255 : light * (128 + 90 * Math.sin(x * .3) * Math.cos(y * .25)); });
  const clip = (step, light) => glance(Array.from({ length: 6 }, (_, i) => shot(i * step, light)), 64, 48);
  assert.equal(unsuited(clip(6), 15), undefined);
  assert.match(unsuited(clip(6, .1), 15), /dark/);
  assert.match(unsuited(clip(.05), 15), /hardly moves/);
  assert.match(unsuited(clip(6), 2), /short/);
}
console.log("all checks passed");
