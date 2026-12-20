import { center, solve, toCamera } from "./geometry.js";
import { View, unpack } from "./view.js";
import { Scan, ply } from "./scan.js";

const $ = id => document.getElementById(id), stage = $("stage"), video = $("video");
const touch = matchMedia("(pointer: coarse)").matches, small = touch || innerWidth < 800 || (navigator.deviceMemory ?? 8) < 8;
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const say = (title, detail = "") => { $("title").textContent = title; $("detail").textContent = detail; };

// ---- walking around ----
// The camera circles `target`. Controls move `goal`, and `now` eases after it.
const add = (a, b, s = 1) => a.map((v, i) => v + b[i] * s), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], unit = a => { const l = Math.hypot(...a) || 1; return a.map(v => v / l); };
let up = [0, -1, 0], zoom = 1.15, sway = null, following = null;
let now = { target: [0, 0, 1], yaw: 0, pitch: .3, dist: 1 }, goal = structuredClone(now);

function basis() { const e = unit(cross(up, Math.abs(up[0]) < .9 ? [1, 0, 0] : [0, 0, 1])); return [e, cross(e, up)]; }
function outward({ yaw, pitch }) { const [e, n] = basis(); return add(add(up.map(v => v * Math.sin(pitch)), e, Math.cos(pitch) * Math.cos(yaw)), n, Math.cos(pitch) * Math.sin(yaw)); }
function axes(c) { const z = outward(c).map(v => -v), x = unit(cross(z, up)); return [x, cross(z, x), z]; }
function pose(c) {
  const [x, y, z] = axes(c), eye = add(c.target, z, -c.dist);
  return Float64Array.of(...x, ...y, ...z, -dot(x, eye), -dot(y, eye), -dot(z, eye));
}
function aim(eye, target) {   // set the goal from a place to stand and a place to look at
  const d = add(eye, target, -1), dist = Math.hypot(...d), o = d.map(v => v / dist), [e, n] = basis();
  let yaw = Math.atan2(dot(o, n), dot(o, e));
  yaw += Math.round((now.yaw - yaw) / (2 * Math.PI)) * 2 * Math.PI;   // the short way round
  goal = { target, dist, yaw, pitch: Math.asin(Math.max(-1, Math.min(1, dot(o, up)))) };
}
const jump = () => { now = structuredClone(goal); if (view) view.dirty = true; };   // nothing is left to ease, so ask for a redraw
const hands = () => { sway = following = null; };   // the visitor has taken over
function turn(dx, dy) { hands(); goal.yaw += dx * .006; goal.pitch = Math.max(-1.5, Math.min(1.5, goal.pitch + dy * .006)); }
function slide(x, y, z) { hands(); const a = axes(goal), s = goal.dist; goal.target = add(add(add(goal.target, a[0], x * s), a[1], y * s), a[2], z * s); }
function closer(k) { hands(); goal.dist *= k; if (goal.dist < .12) { goal.target = add(goal.target, axes(goal)[2], .12 - goal.dist); goal.dist = .12; } goal.dist = Math.min(goal.dist, 40); }

const canvas = $("view"), fingers = new Map();
canvas.addEventListener("pointerdown", e => { canvas.setPointerCapture(e.pointerId); fingers.set(e.pointerId, [e.clientX, e.clientY]); });
canvas.addEventListener("pointermove", e => {
  const old = fingers.get(e.pointerId);
  if (!old) return;
  const dx = e.clientX - old[0], dy = e.clientY - old[1], h = canvas.clientHeight;
  if (fingers.size === 1) e.shiftKey || e.buttons & 2 ? slide(-dx / h, -dy / h, 0) : turn(dx, dy);
  else {
    const other = [...fingers].find(([id]) => id !== e.pointerId)[1], a = Math.hypot(old[0] - other[0], old[1] - other[1]), b = Math.hypot(e.clientX - other[0], e.clientY - other[1]);
    if (a > 5 && b > 5) closer(a / b);
    slide(-dx / h / 2, -dy / h / 2, 0);
  }
  fingers.set(e.pointerId, [e.clientX, e.clientY]);
});
for (const n of ["pointerup", "pointercancel"]) canvas.addEventListener(n, e => fingers.delete(e.pointerId));
canvas.addEventListener("contextmenu", e => e.preventDefault());
// a plain wheel scrolls the page unless the visitor has clicked into the scene; a trackpad pinch always zooms
canvas.addEventListener("wheel", e => { if (!e.ctrlKey && document.activeElement !== canvas) return; e.preventDefault(); closer(Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * (e.ctrlKey ? .01 : .002))); }, { passive: false });
const held = new Set(), KEYS = ["w", "a", "s", "d", "q", "e", "arrowleft", "arrowright", "arrowup", "arrowdown", "+", "=", "-"];
// a quick tap moves too, even if the key is up again before the next frame
canvas.addEventListener("keydown", e => { const k = e.key.toLowerCase(); if (KEYS.includes(k) && !e.ctrlKey && !e.metaKey) { if (!held.has(k)) { held.add(k); keys(.07); } e.preventDefault(); } });
canvas.addEventListener("keyup", e => held.delete(e.key.toLowerCase()));
canvas.addEventListener("blur", () => held.clear());
function keys(dt) {
  const on = (...k) => k.some(v => held.has(v)) ? 1 : 0, s = dt * .7;
  if (!held.size) return;
  const x = on("d") - on("a"), y = on("q") - on("e"), z = on("w") - on("s"), u = on("arrowleft") - on("arrowright"), v = on("arrowup") - on("arrowdown"), c = on("-") - on("+", "=");
  if (x || y || z) slide(x * s, y * s, z * s);
  if (u || v) turn(u * dt * 200, v * dt * 200);
  if (c) closer(Math.exp(c * dt));
}

// ---- drawing ----
let view, quality = Math.min(devicePixelRatio, small ? 1.5 : 2), slow = 0, last = 0, visible = true;
try { view = new View(canvas); } catch (e) { say("The 3D view can't start.", e.message); }
canvas.addEventListener("webglcontextlost", () => { view = null; leave(); buttons([]); say("The 3D view was stopped by the browser.", "Reload the page to start it again."); });
new IntersectionObserver(([e]) => visible = e.isIntersecting).observe(stage);
function frame(t) {
  requestAnimationFrame(frame);
  const dt = Math.min(.1, (t - last) / 1000);
  last = t;
  if (!visible || !view) return;
  keys(dt);
  if (sway) { sway.t += dt; goal.yaw = sway.yaw + (sway.wide ? sway.t * .12 : Math.sin(sway.t * .35) * sway.arc); goal.pitch = sway.pitch + Math.sin(sway.t * .23) * (sway.wide ? .07 : .05); }
  const k = 1 - Math.exp(-dt * (following ? 4 : 10));
  let far = 0;
  for (const n of ["yaw", "pitch", "dist"]) { const d = goal[n] - now[n]; far += Math.abs(d); now[n] += d * k; }
  now.target = now.target.map((v, i) => { const d = goal.target[i] - v; far += Math.abs(d); return v + d * k; });
  const w = Math.round(canvas.clientWidth * quality), h = Math.round(canvas.clientHeight * quality);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; view.dirty = true; }
  if (far > 1e-5 || view.dirty) view.draw(pose(now), zoom * Math.min(1, Math.max(.62, w / h)));
  // too slow for a full second: draw fewer pixels (not while a scan is using the graphics chip)
  slow = dt > .045 && !scan ? slow + dt : Math.max(0, slow - dt);
  if (slow > 1 && quality > .6) { quality *= .75; slow = 0; }
}
requestAnimationFrame(frame);

// ---- ready-made scenes ----
const SCENES = {
  garden: { files: small ? ["garden-small.bin"] : ["garden-small.bin", "garden.bin"], label: "Garden.",
    text: "Built from 185 photos, trained ahead of time. Drag to look around.", credit: ["Photos: ", ["Mip-NeRF 360", "https://jonbarron.info/mipnerf360/"], ", Barron et al., CC BY 4.0"], wide: true,
    up: unit([.0873, -.8966, -.4341]), zoom: 1.05, start: { target: [0, .27, .24], yaw: 0, pitch: .42, dist: .8 } },
  example: { files: ["example.bin"], clip: "example.mp4", label: "A phone scan, made on this page.", text: "The video is on the right, the 3D scene is behind it.", arc: .3,
    credit: ["Video: ", ["Spectacular AI smartphone dataset", "https://zenodo.org/records/10848124"], ", O. Seiskari and J. Ylilammi, ", ["CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0/"], ". Changed: made smaller, sound removed, wall screen painted over. The scene made from it is under the same license."],
    up: [-0.04, -0.998, -0.048], zoom: 1.15, start: { target: [-0.072, -0.13, 0.946], yaw: -3.129, pitch: 0.267, dist: 1.2 } },
};
let loading = 0, scan = null, current = null, data = null, showing = null;
function credit(parts) { $("credit").replaceChildren(...(parts ?? []).map(p => typeof p === "string" ? p : Object.assign(document.createElement("a"), { textContent: p[0], href: p[1] }))); }
function buttons(which) {
  for (const id of ["start", "during", "after"]) $(id).hidden = ![].concat(which).includes(id);
  $("garden").setAttribute("aria-pressed", showing === "garden");
  $("example").textContent = showing === "example" ? "Watch it being built" : "Example scan";
}
async function show(name) {
  const s = SCENES[name], ticket = ++loading;
  leave();
  showing = name;
  if (name !== "garden") $("poster").classList.add("gone");
  stage.dataset.mode = "scene";
  buttons("start");
  credit(s.credit);
  say(s.label, "Loading…");
  ({ up, zoom } = s);
  goal = structuredClone(s.start); jump();
  sway = still ? null : { ...goal, t: 0, wide: s.wide, arc: s.arc };
  view?.setPath(null);
  view?.set(new Float32Array(0));
  if (s.clip) { $("camera").hidden = false; video.src = s.clip; video.loop = true; video.play().catch(() => {}); }
  for (const f of s.files) {
    try {
      const r = await fetch(f);
      if (!r.ok) throw new Error(`error ${r.status}`);
      const d = await unpack(r);
      if (ticket !== loading) return;
      view.set(d);
      $("poster").classList.add("gone");
      say(s.label, s.text);
    } catch (e) { if (ticket === loading && view && !view.count) say("The scene didn't load.", `Check your connection and try again (${e.message}).`); return; }
  }
}

// ---- scanning ----
const FILMING = { starting: ["Step slowly sideways.", "Looking for depth…"], tracking: ["Got it.", "Keep moving around it, slowly."], lost: ["Lost the way.", "Point back at something you already filmed."] };
function leave() {   // let go of whatever is running
  if (scan) scan.close();
  scan = null;
  video.srcObject?.getTracks().forEach(t => t.stop());
  video.srcObject = null;
  video.loop = false;
  video.pause();
  video.removeAttribute("src");
  if (current) URL.revokeObjectURL(current);
  current = null;
  data = null;
  $("camera").hidden = true;
  $("progress").hidden = true;
  $("dots").getContext("2d").clearRect(0, 0, 9999, 9999);
  lock?.release().catch(() => {});
  lock = null;
}
let lock = null;
async function begin(live) {
  $("poster").classList.add("gone");
  $("camera").hidden = false;
  stage.dataset.mode = "starting";
  sway = null; following = true; up = [0, -1, 0]; turned = 0; zoom = 1.15; showing = null;
  goal = { target: [0, 0, 1], yaw: 0, pitch: 0, dist: 1.3 };
  view?.set(new Float32Array(0)); view?.setPath(null);
  buttons("during");
  $("stop").textContent = live ? "Stop filming" : "That's enough";
  lock = await navigator.wakeLock?.request("screen").catch(() => null);
  const mine = scan = new Scan(video, { live, small, gpu: !!navigator.gpu, on: {
    state: s => scan === mine && progress(s, live),
    scene: d => { if (scan !== mine) return; data = d; view?.set(d); if (d.length && stage.dataset.mode === "starting") stage.dataset.mode = "scanning"; },
    pose: (T, poses) => { if (scan === mine) follow(T, poses); },
    dots: (d, w, h) => { if (scan === mine) dots(d, w, h); },
  } });
  mine.run().catch(e => { if (scan === mine) problem(e.message); });
}
function follow(T, poses) {
  if (poses?.length) up = level(track = poses);
  view?.setPath(poses ? [...poses.flatMap(center), ...center(T)] : null);
  if (!following) return;
  const eye = center(T), ahead = [T[6], T[7], T[8]];   // from a little behind and above the phone
  aim(add(add(eye, ahead, -.35), up, .12), add(eye, ahead, 1));
}
// Which way is up? A phone may tilt up or down, but it is mostly held level, so "up" is square to the left-right axis of
// every photo. The photos' own upward axes only settle what that leaves open. `turned`: quarter turns for sideways clips.
let track = [], turned = 0;
function level(poses, turned = 0) {
  const pick = (P, k) => [[-P[3], -P[4], -P[5]], [-P[0], -P[1], -P[2]], [P[3], P[4], P[5]], [P[0], P[1], P[2]]][k % 4], n = poses.length;
  const tops = poses.map(P => pick(P, turned)), sides = poses.map(P => pick(P, turned + 1)), mean = unit(tops.reduce((s, v) => add(s, v), [0, 0, 0]));
  let u = mean;
  for (let i = 0; i < 300; i++) u = unit(add(sides.reduce((s, v) => add(s, v, -dot(v, u) / n), u), add(mean, u, -1), .02));
  return u;
}
function home(poses) {   // stand where the middle of the path was, and face what the camera circled
  const eyes = poses.map(center), mid = [0, 1, 2].map(k => eyes.reduce((s, e) => s + e[k], 0) / eyes.length);
  const far = eyes.map(e => Math.hypot(...add(e, mid, -1))), i = far.indexOf(Math.min(...far)), T = poses[i];
  const A = new Float64Array(9), b = new Float64Array(3), p = [0, 0, 0];   // the spot nearest to every line of sight
  poses.forEach((P, n) => { for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) { const v = (r === c) - P[6 + r] * P[6 + c]; A[r * 3 + c] += v; b[r] += v * eyes[n][c]; } });
  const found = solve(A, b, 3) && toCamera(T, b, p) && p[2] > .3 && p[2] < 3 && Math.hypot(p[0], p[1]) < p[2];
  const target = found ? [...b] : add(eyes[i], [T[6], T[7], T[8]]);
  aim(add(eyes[i], unit(add(target, eyes[i], -1)), -.2), target);
}
function dots(d, w, h) {
  const c = $("dots"), g = c.getContext("2d");
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  // the full-size preview is letterboxed, so line the dots up with the picture
  const box = video.getBoundingClientRect(), fit = getComputedStyle(video).objectFit === "cover" ? Math.max : Math.min, s = fit(box.width / w, box.height / h);
  g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, w, h);
  const outer = c.getBoundingClientRect(), kx = w / outer.width, ky = h / outer.height;
  g.setTransform(s * kx, 0, 0, s * ky, (box.left - outer.left + (box.width - w * s) / 2) * kx, (box.top - outer.top + (box.height - h * s) / 2) * ky);
  for (const on of [0, 1]) {
    g.fillStyle = on ? "#58a6ff" : "#ffffffb0";
    g.beginPath();
    for (let i = 0; i < d.length; i += 3) if (d[i + 2] === on) { g.moveTo(d[i] + 3, d[i + 1]); g.arc(d[i], d[i + 1], on ? 3 : 2, 0, 7); }
    g.fill();
  }
}
function progress(s, live) {
  const bar = $("progress");
  if (s.phase === "failed") return problem(s.message);
  if (s.phase === "done") return finished(s);
  bar.hidden = false;
  if (s.progress == null) bar.removeAttribute("value"); else bar.value = s.progress;
  if (s.phase === "starting" || s.phase === "scanning") {
    if (live) { bar.hidden = true; say(...FILMING[s.tracking]); if (s.photos) $("detail").textContent += ` ${s.photos} photos so far.`; }
    else say("Finding the camera.", s.tracking === "lost" ? "Lost it here, looking for a place it knows…" : s.photos ? `${s.photos} photos placed in 3D.` : "Looking for sideways movement…");
  } else {
    stage.dataset.mode = "scanning";
    $("camera").hidden = true;
    view?.setPath(null);
    $("stop").hidden = true;
    say(s.phase === "finishing" ? "Straightening the path…" : "Sharpening.", s.splats ? `${s.splats.toLocaleString("en")} splats. You can already look around.` : "");
  }
}
function finished(s) {
  stage.dataset.mode = "scene";
  $("progress").hidden = true;
  $("stop").hidden = false;
  buttons("after");
  const missed = s.lost > .1 ? ` It lost the camera for ${Math.round(s.lost * 100)}% of the video, so that part is missing.` : "";
  say("Done.", (s.trained ? `${s.photos} photos, ${s.splats.toLocaleString("en")} splats. Drag to look around.` : "A rough sketch: this browser has no WebGPU, so the scene could not be trained.") + missed);
  if (following) { following = null; up = level(track = scan.poses); home(track); sway = still ? null : { ...goal, t: 0, arc: .25 }; }
  const keep = data;
  scan = null; leave(); data = keep;
}
function problem(message) { leave(); $("stop").hidden = false; stage.dataset.mode = "scene"; buttons("start"); say("That didn't work.", message); }

$("film").onclick = async () => {
  if (!navigator.mediaDevices?.getUserMedia || !video.requestVideoFrameCallback) return say("No camera here.", "This browser doesn't offer one. You can use a video instead.");
  loading++; leave(); say("Waiting for the camera…", "Your browser will ask for permission.");
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 960 }, frameRate: { ideal: 30 } } });
    video.srcObject = stream;
    stream.getVideoTracks()[0].onended = () => scan?.stop();
    await new Promise((ok, no) => { video.onloadedmetadata = ok; video.onerror = () => no(new Error("the camera sent no picture")); });
    credit(null);
    begin(true);
  } catch (e) {
    problem(e.name === "NotAllowedError" ? "The camera is blocked. Allow it in your browser's settings for this site, or use a video instead."
      : e.name === "NotFoundError" ? "No camera found. You can use a video instead." : `The camera couldn't start: ${e.message}.`);
  }
};
async function open(src, label) {
  const ticket = ++loading;
  leave();
  say("Opening the video…");
  const bad = "This browser can't play that file. MP4 (H.264) works everywhere; iPhone videos open best in Safari.";
  try {
    if (typeof src === "string") src = await (await fetch(src)).blob();   // whole file first: jumping around in it needs that
    if (ticket !== loading) return;
    video.src = current = URL.createObjectURL(src);
    await new Promise((ok, no) => { video.onloadeddata = ok; video.onerror = () => no(new Error(bad)); video.load(); });
    if (!video.videoWidth) throw new Error(bad);
    if (video.duration < 2) throw new Error("That clip is too short. Film for at least 5 seconds while stepping sideways.");
    credit(label ? SCENES.example.credit : null);
    begin(false);
  } catch (e) { problem(e.message); }
}
$("file").onchange = e => { const f = e.target.files[0]; e.target.value = ""; if (f) open(f); };
addEventListener("dragover", e => { e.preventDefault(); document.body.classList.add("drop"); });
addEventListener("dragleave", e => { if (!e.relatedTarget) document.body.classList.remove("drop"); });
addEventListener("drop", e => { e.preventDefault(); document.body.classList.remove("drop"); const f = e.dataTransfer.files[0]; if (f) open(f); });
$("stop").onclick = () => scan?.stop();
$("cancel").onclick = () => { $("stop").hidden = false; show("garden"); };
$("garden").onclick = () => show("garden");
$("example").onclick = () => showing === "example" ? open(SCENES.example.clip, true) : show("example");
$("roll").onclick = () => { turned = (turned + 1) % 4; up = level(track, turned); sway = null; home(track); jump(); };
$("again").onclick = () => buttons("start");
$("save").onclick = () => { const a = document.createElement("a"), url = URL.createObjectURL(ply(data)); a.href = url; a.download = "scan.ply"; a.click(); setTimeout(() => URL.revokeObjectURL(url), 9999); };
document.addEventListener("visibilitychange", () => { if (document.hidden && scan?.live && scan.phase !== "polishing") scan.stop(); });

navigator.gpu?.requestAdapter().then(a => { if (!a) throw 0; $("gpu").textContent = "Your browser has it."; }).catch(() => $("gpu").textContent = "Your browser says it has none.");
if (!navigator.gpu) $("gpu").textContent = "Your browser doesn't have it.";
if (view) show("garden");
