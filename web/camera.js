// Where the viewer's camera may be. A camera is { eye, ahead, up, depth }: the place, two directions, and how far away the
// subject is. Lengths are in "usual distance to the subject". In a pose (12 numbers, world to camera) y points down.
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const add = (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const unit = a => { const l = Math.hypot(...a) || 1; return a.map(v => v / l); };
const spin = (v, axis, a) => add(add(v.map(x => x * Math.cos(a)), cross(axis, v), Math.sin(a)), axis, dot(axis, v) * (1 - Math.cos(a)));

export function cameraOf(T, depth) {
  return { eye: [0, 1, 2].map(c => -(T[c] * T[9] + T[3 + c] * T[10] + T[6 + c] * T[11])), ahead: [T[6], T[7], T[8]], up: [-T[3], -T[4], -T[5]], depth };
}
export function poseOf({ eye, ahead, up }) {
  const z = unit(ahead), x = unit(cross(z, up)), y = cross(z, x);
  return [...x, ...y, ...z, -dot(x, eye), -dot(y, eye), -dot(z, eye)];
}
export function mix(a, b, k) {
  return { eye: add(a.eye, add(b.eye, a.eye, -1), k), ahead: unit(add(a.ahead, add(b.ahead, a.ahead, -1), k)), up: unit(add(a.up, add(b.up, a.up, -1), k)), depth: a.depth + (b.depth - a.depth) * k };
}

// shots: [{ frame, eye, ahead, up, depth }] in the order they were filmed
export function filmedAt(shots, frame) {
  let i = shots.findIndex(s => s.frame > frame);
  if (i < 0) i = shots.length - 1;
  if (!i) return shots[0];
  const a = shots[i - 1], b = shots[i];
  return mix(a, b, Math.max(0, Math.min(1, (frame - a.frame) / (b.frame - a.frame))));
}
// How different two views are: 1 is a tenth of the distance to the subject, or 8 degrees.
const apart = (a, b) => { const d = add(a.eye, b.eye, -1); return dot(d, d) / .01 + (1 - dot(a.ahead, b.ahead)) / .0097; };
export const nearest = (shots, cam) => shots.reduce((best, s) => { const d = apart(cam, s); return d < best.d ? { d, s } : best; }, { d: Infinity }).s;

// The scene is only sharp near where it was filmed, so every scene has a limit: how far a view may go from the filmed views
// around it, in depths, as [sideways, up, down]. Inside it nothing is held back. Outside, a view keeps `give` times the limit
// at most, and less of every further step, so a drag stretches. With give 0 it comes back to the edge.
export function keep(shots, cam, room, give = 0) {
  const far = shots.map(s => apart(cam, s)), least = Math.min(...far), sum = { eye: [0, 0, 0], ahead: [0, 0, 0], up: [0, 0, 0], depth: 0 };
  let all = 0;
  shots.forEach((s, i) => {
    const w = Math.exp((least - far[i]) / 2);
    for (const k of ["eye", "ahead", "up"]) sum[k] = add(sum[k], s[k], w);
    sum.depth += s.depth * w; all += w;
  });
  const eye = sum.eye.map(v => v / all), ahead = unit(sum.ahead), up = unit(sum.up);
  const held = (v, rise) => {
    const l = Math.hypot(rise / (rise > 0 ? room[1] : room[2]), Math.sqrt(Math.max(0, dot(v, v) - rise * rise)) / room[0]);
    return l > 1 ? (1 + (give && give * Math.tanh((l - 1) / give))) / l : 1;
  };
  const off = add(cam.eye, eye, -1), aim = add(cam.ahead, ahead, -1);
  return { eye: add(eye, off, held(off, dot(off, up))), ahead: unit(add(ahead, aim, held(aim, -dot(aim, up)))), up, depth: sum.depth / all };   // a view from higher up looks further down
}

// Swing around the subject: right and down are angles
export function swing(cam, up, right, down) {
  const pivot = add(cam.eye, cam.ahead, cam.depth), side = unit(cross(cam.ahead, cam.up));
  let { eye, ahead } = cam;
  for (const [axis, a] of [[up, -right], [side, -down]]) { ahead = unit(spin(ahead, axis, a)); eye = add(pivot, spin(add(eye, pivot, -1), axis, a)); }
  return { ...cam, eye, ahead };
}
// The same, staying where it was filmed. Small steps, so a fast drag follows the path instead of cutting across it.
export function drag(shots, cam, up, right, down, room) {
  const n = Math.max(1, Math.ceil(Math.hypot(right, down) / .02));
  for (let i = 0; i < n; i++) cam = keep(shots, swing(cam, up, right / n, down / n), room, .35);
  return cam;
}
