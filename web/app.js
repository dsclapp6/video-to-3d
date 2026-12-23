import { makePlayer } from "./player.js";
import { View, unpack } from "./view.js";
import { extent, parse } from "./file.js";
import { add, cameraOf, cross, dot, drag, filmedAt, keep, mix, nearest, poseOf, swing, unit } from "./camera.js";

const SCENES = [["trolley", "Tea trolley", "filmed by phone"], ["pots", "Teapots", "filmed by phone"], ["stage", "Concert stage", "filmed by drone"], ["home", "Living room", "227 photos"]];
const $ = id => document.getElementById(id), canvas = $("view"), over = $("over"), still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const ACCENT = [.1, .55, 1];

let view, scene = null, wanted = 0;
let free = false;        // true while the visitor steers, false while the camera follows the clip
let sway = 0;            // seconds into the short swing off the filmed path that shows the scene is 3D, 0 when there is none
let now = null, goal = null, outside = null, points = 0, showPoints = false, hurry = 0;
try { view = new View(canvas); } catch { note("This browser cannot show 3D graphics. The clip still plays."); }
canvas.addEventListener("webglcontextlost", () => { view = null; note("The 3D view stopped. Reload the page to start it again."); });
function note(text) { $("wait").textContent = text; $("wait").hidden = !text; }

// ---- the clip ----
const player = makePlayer({ video: $("video"), controls: $("controls"), draw: () => {} });
const follow = () => { if (free || sway) { free = false; sway = hurry = 0; } };
const show3D = () => { if (scene && view && !still && !free && !showPoints) sway = 1e-3; };
player.video.loop = false;   // the swing comes between two rounds
player.video.addEventListener("play", follow);
player.video.addEventListener("pause", () => { if (!player.video.seeking) show3D(); });
$("controls").addEventListener("input", follow);
addEventListener("pointerdown", e => {   // any touch ends the swing, and a touch on the scene takes over from there
  if (!sway) return;
  if (e.target === canvas) { free = true; goal = now; sway = 0; } else follow();
}, true);
addEventListener("keydown", e => { if (/^Arrow(Left|Right)$/.test(e.key)) follow(); });

let own = null;          // the visitor's own scene, seen from a camera that circles it
async function open(name) {
  const mine = ++wanted;
  own = null; document.body.classList.remove("own");
  for (const b of $("clips").querySelectorAll("button")) b.setAttribute("aria-pressed", b.dataset.name === name);
  scene = null; free = false; sway = 0;
  if (view) note("Loading the scene");
  try {
    const got = async (path, how) => { const r = await fetch(path); if (!r.ok) throw Error(path); return how(r); };
    const info = await got(`scenes/${name}.json`, r => r.json());
    const [data] = await Promise.all([view && got(`scenes/${name}.bin`, unpack), player.load(`scenes/${name}.mp4`, { fps: info.fps, play: false })]);
    if (mine !== wanted) return;
    document.documentElement.style.setProperty("--shape", info.aspect);
    const shots = info.shots.map(s => ({ ...s, ...cameraOf(s.pose, s.depth) }));
    scene = { ...info, filmed: name === "home" ? "The photos" : "The video", shots, spots: spread(info.points) };
    now = goal = filmedAt(shots, 0);
    outside = overview(scene);
    if (view) { view.set(data, info.height); view.put("points", "POINTS", scene.spots); view.put("path", "LINE_STRIP", shots.flatMap(s => [...s.eye, ...ACCENT])); }
    if (view) note("");
    if (view) show3D(); else if (!still) player.video.play().catch(() => {});
  } catch (e) { if (mine === wanted) note("This scene did not load. Choose it again to retry."); }
}
async function openFile(file) {
  if (!file || !view) return;
  const mine = ++wanted;
  document.body.classList.add("own");
  for (const b of $("clips").querySelectorAll("button")) b.setAttribute("aria-pressed", "false");
  player.video.pause(); scene = own = null; free = false; sway = 0;
  note(`Opening ${file.name}`);
  try {
    const data = parse(await file.arrayBuffer(), file.name), { middle, reach } = extent(data);
    if (mine !== wanted) return;
    view.set(data, 1080);
    own = look({ target: middle, flat: [0, 0, -1], up: [0, -1, 0], turn: .5, tilt: .25, far: reach * 2.2 });
    $("own-name").textContent = `${file.name}, ${(data.length / 12).toLocaleString("en-US")} splats`;
    $("hint").hidden = false;
    note("");
  } catch (e) { if (mine === wanted) note(e.message); }
}
const zoom = by => { if (own) own = look({ ...own, far: own.far * by }); };
const UPS = [[[0, -1, 0], [0, 0, -1]], [[0, 0, 1], [0, -1, 0]], [[0, 1, 0], [0, 0, 1]], [[1, 0, 0], [0, 0, 1]], [[0, 0, -1], [0, 1, 0]], [[-1, 0, 0], [0, 0, 1]]];
$("file").onchange = e => { openFile(e.target.files[0]); e.target.value = ""; };
$("pick").onclick = () => $("file").click();
$("closer").onclick = () => zoom(.8);
$("farther").onclick = () => zoom(1.25);
$("upright").onclick = () => { if (own) { const [up, flat] = UPS[(UPS.findIndex(u => u[0].join() === own.up.join()) + 1) % UPS.length]; own = look({ ...own, up, flat }); } };
canvas.addEventListener("wheel", e => { if (own) { e.preventDefault(); zoom(Math.exp(e.deltaY * .0015)); } }, { passive: false });
$("demo").addEventListener("dragover", e => e.preventDefault());
$("demo").addEventListener("drop", e => { e.preventDefault(); openFile(e.dataTransfer.files[0]); });
function spread(p) { const out = new Float32Array(p.length); for (let i = 0; i < p.length; i++) out[i] = i % 6 < 3 ? p[i] : p[i] / 255; return out; }

// ---- steering ----
function overview({ shots, up }) {   // from behind and above the camera path, looking at what it filmed
  const mean = f => [0, 1, 2].map(k => shots.reduce((s, c) => s + f(c)[k], 0) / shots.length);
  const eyes = mean(c => c.eye), subject = mean(c => add(c.eye, c.ahead, c.depth)), back = add(eyes, subject, -1), flat = unit(add(back, up, -dot(back, up)));
  const wide = Math.max(...shots.map(c => Math.hypot(...add(c.eye, subject, -1))));
  return look({ target: add(subject, back, .3), flat, up, turn: .5, tilt: .5, far: wide * 1.6 });
}
function look(o) {
  const side = cross(o.up, o.flat), out = add(add(o.flat.map(v => v * Math.cos(o.turn) * Math.cos(o.tilt)), side, Math.sin(o.turn) * Math.cos(o.tilt)), o.up, Math.sin(o.tilt));
  return { ...o, cam: { eye: add(o.target, out, o.far), ahead: out.map(v => -v), up: o.up, depth: o.far } };
}
function steer(right, down) {
  if (own) { $("hint").hidden = true; own = look({ ...own, turn: own.turn - right, tilt: Math.max(-1.45, Math.min(1.45, own.tilt + down)) }); return; }
  if (!scene) return;
  $("hint").hidden = true;
  if (showPoints) { outside = look({ ...outside, turn: outside.turn - right, tilt: Math.max(-.1, Math.min(1.45, outside.tilt + down)) }); return; }
  if (!free) { player.video.pause(); free = true; goal = now; }
  goal = drag(scene.shots, goal, scene.up, right, down, scene.room);
}
const PER_PIXEL = .0045, SWAY = 6;
let held = null;
canvas.addEventListener("pointerdown", e => { if (e.button) return; canvas.setPointerCapture(e.pointerId); held = [e.clientX, e.clientY]; });
canvas.addEventListener("pointermove", e => { if (!held) return; steer((e.clientX - held[0]) * PER_PIXEL, (e.clientY - held[1]) * PER_PIXEL); held = [e.clientX, e.clientY]; });
for (const n of ["pointerup", "pointercancel"]) canvas.addEventListener(n, () => held = null);
canvas.addEventListener("keydown", e => {
  const by = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
  if (!by || e.metaKey || e.ctrlKey || e.altKey) return;
  e.preventDefault(); e.stopPropagation();   // elsewhere on the page the arrows step through the clip
  steer(by[0] * .06, by[1] * .06);
});
for (const b of $("show").children) b.onclick = () => {
  showPoints = b.value === "points";
  for (const o of $("show").children) o.setAttribute("aria-pressed", o === b);
};

// ---- drawing ----
let last = 0, slow = 0, quality = Math.min(devicePixelRatio, 2), visible = true, drawn = "";
new IntersectionObserver(([e]) => visible = e.isIntersecting).observe($("demo"));
function frame(t) {
  requestAnimationFrame(frame);
  const dt = Math.min(.1, (t - last) / 1000);
  last = t;
  if (own && visible) return paint(own.cam, 1.2, 0, dt);
  if (!visible || !scene) return;
  const ease = still ? 1 : 1 - Math.exp(-dt * 12);
  let shot;
  if (sway && (sway += dt) >= SWAY) { sway = 0; if (player.video.ended || !player.video.currentTime) player.video.play().catch(() => {}); }   // it was waiting for the swing, before the first round or between two
  if (free) {
    if (!held) goal = mix(goal, keep(scene.shots, goal, scene.room), still ? 1 : 1 - Math.exp(-dt * 5));   // let go past the limit and it eases back
    now = mix(now, goal, ease);
    shot = nearest(scene.shots, now);
    if (!player.video.seeking && Math.abs(player.video.currentTime * scene.fps - shot.frame) > .9) player.seek((shot.frame + .5) / scene.fps);
  } else {
    hurry = Math.min(1, hurry + dt / .8);   // glide back to the clip, then stay locked to it
    const filmed = filmedAt(scene.shots, player.time * scene.fps - .5);
    now = mix(now, sway ? swayed(filmed) : filmed, still ? 1 : hurry ** 3);
    shot = nearest(scene.shots, now);
  }
  points += Math.sign(showPoints - points) * Math.min(Math.abs(showPoints - points), still ? 1 : dt / .9);
  const k = points * points * (3 - 2 * points), cam = k ? mix(now, outside.cam, k) : now;
  clip(shot, k);
  const caption = scene.filmed + (free ? ", at the nearest filmed moment" : "");
  if ($("caption").textContent !== caption) $("caption").textContent = caption;
  if (!view) return;
  if (points) view.put("camera", "LINES", outline(now));
  paint(cam, scene.lens * (1 + .04 * free * (1 - k)), k, dt);
}
function paint(cam, lens, k, dt) {
  const w = Math.round(canvas.clientWidth * quality), h = Math.round(canvas.clientHeight * quality), T = poseOf(cam), sum = T.map(v => v.toFixed(5)) + k + lens;
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; view.dirty = true; }
  if (view.dirty || sum !== drawn) view.draw(T, lens, k);
  drawn = sum;
  slow = dt > .03 ? slow + dt : Math.max(0, slow - dt);   // too slow for a full second: draw fewer pixels
  if (slow > 1 && quality > .7) { quality *= .8; slow = 0; }
}
function swayed(cam) {   // one slow round: to one side, over the top, to the other side and back
  const a = sway / SWAY * 2 * Math.PI, [side, high] = scene.room;
  return keep(scene.shots, swing(cam, scene.up, side * .7 * Math.sin(a), high * .35 * (1 - Math.cos(a))), scene.room);
}
function outline(cam) {   // the camera as a small pyramid
  const [a, b, c, d, e, f] = poseOf(cam), size = .16, h = size / scene.lens / 2, w = h * scene.aspect;
  const corner = (x, y) => add(add(add(cam.eye, cam.ahead, size), [a, b, c], x * w), [d, e, f], y * h), all = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
  return all.flatMap((p, i) => [cam.eye, p, p, all[(i + 1) % 4]]).flatMap(p => [...p, 1, 1, 1]);
}
let marked = false;
function clip(shot, k) {   // the points this frame shares with others, drawn on the clip
  if (!k && !marked) return;
  const w = over.width = over.clientWidth * Math.min(devicePixelRatio, 2), h = over.height = over.clientHeight * Math.min(devicePixelRatio, 2), g = over.getContext("2d"), T = poseOf(now), f = scene.lens * h, r = h / 160;
  marked = k > 0;
  g.fillStyle = `rgb(26 140 255 / ${k})`; g.strokeStyle = `rgb(255 255 255 / ${k})`; g.lineWidth = r / 3;
  for (const n of k ? shot.sees : []) {
    const [x, y, z] = scene.points.slice(n * 6, n * 6 + 3), p = [0, 3, 6].map((o, i) => T[o] * x + T[o + 1] * y + T[o + 2] * z + T[9 + i]);
    g.beginPath(); g.arc(p[0] / p[2] * f + w / 2, p[1] / p[2] * f + h / 2, r, 0, 7); g.fill(); g.stroke();
  }
}

// ---- the page ----
$("clips").innerHTML = SCENES.map(([name, title, by]) => `<li><button type="button" data-name="${name}" aria-pressed="false"><img src="scenes/${name}.jpg" alt="" width="160" height="120">${title}, ${by}</button></li>`).join("");
$("clips").onclick = e => { const b = e.target.closest("button"); if (b) open(b.dataset.name); };
open(SCENES.some(s => s[0] === location.hash.slice(1)) ? location.hash.slice(1) : SCENES[0][0]);
requestAnimationFrame(frame);
