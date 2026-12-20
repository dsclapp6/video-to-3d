// The second screen: one handle takes a video frame apart into loose dots and brings them together as the scene.
import { View, shuffle, unpack } from "./view.js";
import { add, compose, cross, dot } from "./geometry.js";

// Frame 34 of the example scan: where its camera stood, its lens (as a share of the picture's height), and what it circled.
const T = [.93783, -.07388, .33915, .06893, .99727, .02663, -.34019, -.0016, .94036, -.3073, .02409, -.01948], LENS = 502.2 / 480;
const UP = [-.0527, -.9979, -.0383], MIDDLE = [-.0338, -.1457, 1.0152];
const box = document.getElementById("how"), canvas = document.getElementById("demo"), photo = document.getElementById("frame"), handle = document.getElementById("handle"), captions = [...box.querySelectorAll("figcaption span")];
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const ease = (a, b, v) => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

function around(angle, lift) {   // the same camera after walking around the plant and rising a little
  const c = Math.cos(angle), s = Math.sin(angle), R = [0, 1, 2].flatMap(r => [0, 1, 2].map(k => {
    const e = [0, 0, 0]; e[k] = 1;
    return e[r] * c + cross(UP, e)[r] * s + UP[r] * UP[k] * (1 - c);
  }));
  const from = add(MIDDLE, UP, lift), t = [0, 1, 2].map(r => MIDDLE[r] - dot(R.slice(r * 3, r * 3 + 3), from));
  return compose(T, [...R, ...t]);
}

let view, at = still ? 1 : 0, shown = at, touched = still, seen = false, near = false, last = 0;
function frame(time) {
  if (!near) return;
  requestAnimationFrame(frame);
  const dt = Math.min(.1, (time - last) / 1000);
  last = time;
  if (!touched && seen && view.real) handle.value = at = Math.min(.5, at + dt * .16);   // takes itself apart once, then waits for a hand
  const gap = at - shown;
  shown = Math.abs(gap) < 1e-4 ? at : shown + gap * (1 - Math.exp(-dt * 9));
  const w = Math.round(canvas.clientWidth * Math.min(devicePixelRatio, 1.5)), h = Math.round(canvas.clientHeight * Math.min(devicePixelRatio, 1.5));
  const together = shown < .5 ? 1 - ease(.1, .45, shown) : ease(.52, .97, shown), moved = canvas.width !== w || canvas.height !== h;
  if (moved) { canvas.width = w; canvas.height = h; }
  handle.style.setProperty("--at", shown);
  photo.style.opacity = view.real ? 1 - ease(.02, .14, shown) : 1;
  captions.forEach((c, i) => c.classList.toggle("on", i === Math.round(shown * 2)));
  if (!moved && !gap && !view.dirty && together === 1) return;
  view.settled = view.full * together;
  view.time += still ? 0 : dt;
  // the frame and the drawing fill the screen the same way, a little oversized to hide the frame's edges
  const cover = Math.max(w / 640, h / 480) * 1.05, walk = ease(.3, 1, shown);
  view.draw(around(walk * .62, walk * .1), LENS * 480 * cover / h);
}
async function load() {
  try {
    view = new View(canvas);
    Object.assign(view, { cloud: [...MIDDLE, 1.5], band: 100000 });
    const r = await fetch("example.bin");
    if (!r.ok) throw 0;
    view.set(shuffle(await unpack(r)));
  } catch { box.classList.add("flat"); return false; }   // nothing to drag, so the section goes
  return true;
}
let loaded;
new IntersectionObserver(async ([e]) => {
  if (!e.isIntersecting) { near = false; return; }
  if (!await (loaded ??= load()) || near) return;
  near = true; last = performance.now(); requestAnimationFrame(frame);
}, { rootMargin: "50%" }).observe(box);
new IntersectionObserver(([e]) => seen = e.isIntersecting, { threshold: .6 }).observe(box);
handle.addEventListener("keydown", e => {   // a whole step for a key press: twenty from end to end
  const d = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
  if (!d) return;
  e.preventDefault(); touched = true;
  handle.value = at = Math.max(0, Math.min(1, at + d * .05));
});
handle.addEventListener("input", () => { touched = true; at = +handle.value; });
handle.value = at;
