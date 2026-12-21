import { add, backing, center, cross, dot, fade, filmed, give, level, solve, surroundings, toCamera, unit } from "./geometry.js";
import { View, shuffle, unpack } from "./view.js";
import { MAX_SECONDS, Scan, ply } from "./scan.js";

const $ = id => document.getElementById(id), stage = $("stage"), video = $("video");
const touch = matchMedia("(pointer: coarse)").matches, small = touch || innerWidth < 800 || (navigator.deviceMemory ?? 8) < 8;
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const say = (text, count = "", hint = false) => {
  if ($("title").textContent !== text) $("title").textContent = text;
  $("count").classList.toggle("hint", hint);
  $("count").textContent = count;
};
const nap = ms => new Promise(ok => setTimeout(ok, ms)), DUST = 30000;

// ---- walking around ----
// The camera circles `target`. Controls move `goal`, and `now` eases after it.
let up = [0, -1, 0], zoom = 1.15, seen = zoom, sway = null, following = null, tight = 1, ticks = 0;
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
const hands = () => {
  sway = following = null;
  if ($("count").classList.contains("hint")) say($("title").textContent);
};
// A scan only looks right near where it was filmed. Steps away from there shrink, and letting go eases back.
let near = null, wheeled = 0;
const eyeOf = c => add(c.target, axes(c)[2], -c.dist);
// `near` is what the scan can show: { shots, w, h, path, backing, fit, good }
function focal(w, h) {   // fill the screen with what the photos saw, no wider
  const { shots, fit } = near, [W, H] = turned % 2 ? [near.h, near.w] : [near.w, near.h];
  return shots[0].lens.f * Math.max(w / W, h / H) * fit;
}
function missing(c, tight = 1) { const w = canvas.clientWidth, h = canvas.clientHeight, f = focal(w, h) * tight; return near.backing(pose(c), w / 2 / f, h / 2 / f); }
// Away from the start the view zooms in a little, just enough to keep what nobody filmed off the screen. Only where that
// no longer helps does moving get harder.
const TIGHT = [1, 1.08, 1.17, 1.26, 1.36, 1.47, 1.6], most = TIGHT.at(-1);
const snug = () => TIGHT.find(z => missing(goal, z) <= .025) ?? most;
const stray = () => Math.max(near.path(eyeOf(goal)), missing(goal, most) / .045);
function walk(size, step) {   // small steps, so a fast drag meets the same resistance as a slow one
  const n = near ? Math.max(1, Math.ceil(Math.abs(size) / .03)) : 1;
  let far = near ? stray() : 0;
  for (let i = 0; i < n; i++) {
    const was = goal;
    goal = { ...was }; step(1 / n);
    if (!near) continue;
    let next = stray();
    if (next > 1 && next > far) {
      const k = give(Math.max(far, 1));
      goal = { ...was }; if (k) step(k / n);
      next = stray();
      if (next > 1.6 && next > far) { goal = was; return; }
    }
    far = next;
  }
}
function settle(dt) {
  if (!near || sway || fingers.size || held.size || performance.now() - wheeled < 250 || stray() <= 1) return;
  const k = 1 - Math.exp(-dt * 4), eye = eyeOf(goal), [, , z] = axes(goal);   // back to the closest view that looks right
  const to = near.good.reduce((a, g) => { const d = Math.hypot(...add(g.eye, eye, -1)) + 1 - dot(g.ahead, z); return d < a.d ? { d, g } : a; }, { d: Infinity }).g;
  aim(add(eye, add(to.eye, eye, -1), k), add(goal.target, add(add(to.eye, to.ahead, goal.dist), goal.target, -1), k));
}
function turn(dx, dy) {
  hands();
  const s = near ? .003 : .006;
  walk(dx * s, k => goal.yaw += dx * s * k);
  walk(dy * s, k => goal.pitch = Math.max(-1.5, Math.min(1.5, goal.pitch + dy * s * k)));
}
function slide(...by) { hands(); by.forEach((v, i) => walk(v, k => goal.target = add(goal.target, axes(goal)[i], v * goal.dist * k))); }
function closer(by) {
  hands();
  walk(Math.log(by), k => {
    goal.dist *= by ** k;
    if (goal.dist < .12) { goal.target = add(goal.target, axes(goal)[2], .12 - goal.dist); goal.dist = .12; }
    goal.dist = Math.min(goal.dist, 40);
  });
}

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
canvas.addEventListener("wheel", e => { if (!e.ctrlKey && document.activeElement !== canvas) return; e.preventDefault(); wheeled = performance.now(); closer(Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * (e.ctrlKey ? .01 : .002))); }, { passive: false });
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
try { view = new View(canvas); } catch { stage.classList.add("flat"); $("start").hidden = true; stage.dataset.mode = "scene"; say("This browser can't show 3D graphics."); }
canvas.addEventListener("webglcontextlost", () => { view = null; leave(); buttons([]); stage.dataset.mode = "scene"; say("Reload the page to restart the 3D view."); });
new IntersectionObserver(([e]) => visible = e.isIntersecting).observe(stage);
function frame(t) {
  requestAnimationFrame(frame);
  const dt = Math.min(.1, (t - last) / 1000);
  last = t;
  if (!visible || !view) return;
  keys(dt);
  settle(dt);
  if (sway) { sway.t += dt; goal.yaw = sway.yaw + (sway.wide ? sway.t * .12 : Math.sin(sway.t * .35) * sway.arc); goal.pitch = sway.pitch + Math.sin(sway.t * .23) * (sway.wide ? .07 : .05); }
  gather(dt);
  const k = 1 - Math.exp(-dt * (following ? 4 : 10));
  let far = 0;
  for (const n of ["yaw", "pitch", "dist"]) { const d = goal[n] - now[n]; far += Math.abs(d); now[n] += d * k; }
  now.target = now.target.map((v, i) => { const d = goal.target[i] - v; far += Math.abs(d); return v + d * k; });
  const w = Math.round(canvas.clientWidth * quality), h = Math.round(canvas.clientHeight * quality);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; view.dirty = true; }
  if (near && ++ticks % 6 === 0) tight = snug();
  const lens = near ? focal(w, h) / h * tight : zoom * Math.min(1, Math.max(.62, w / h));
  seen += (lens - seen) * (near && !still ? k / 3 : 1); far += Math.abs(lens - seen);
  if (far > 1e-5 || view.dirty) view.draw(pose(now), seen);
  // too slow for a full second: draw fewer pixels (not while a scan is using the graphics chip)
  slow = dt > .045 && !scan ? slow + dt : Math.max(0, slow - dt);
  if (slow > 1 && quality > .6) { quality *= .75; slow = 0; }
}
requestAnimationFrame(frame);
// loose dots on their way into the scene: a ready-made one takes a few seconds, a scan's new dots set off as they are made
let arriving = null;
function gather(dt) {
  view.cloud = [...now.target, now.dist * 1.5];
  if (!view.loose) return;
  if (still) { view.settled = view.full; view.dirty = true; return; }
  view.time += dt;
  view.dirty = true;
  if (arriving?.load) {
    const share = arriving.share = Math.min(1, arriving.share + (view.real ? dt / 5.5 : 0)), rest = (1 - share) ** 3;
    view.settled = view.full * Math.max(0, share * 1.2 - .2);
    if (share === 1) view.settled = view.full;
    if (sway) goal.dist = sway.dist * (1 + .45 * rest);
  } else {
    view.settled += (view.full - view.settled) * (1 - Math.exp(-dt * 1.4));
    if (view.full - view.settled < view.band * .01) view.settled = view.full;
  }
}

// ---- ready-made scenes ----
const GARDEN = { up: unit([.0873, -.8966, -.4341]), zoom: 1.05, start: { target: [0, .27, .24], yaw: 0, pitch: .42, dist: .8 } };
let loading = 0, scan = null, current = null, data = null;
function buttons(which) { for (const id of ["start", "during", "after"]) $(id).hidden = id !== which; }
async function garden() {
  if (!view) return;
  const ticket = ++loading;
  leave();
  stage.dataset.mode = "idle";
  buttons("start");
  say("");
  ({ up, zoom } = GARDEN);
  goal = structuredClone(GARDEN.start); jump();
  sway = still ? null : { ...goal, t: 0, wide: true };
  following = null;
  arriving = { load: true, share: 0 };
  Object.assign(view, { settled: 0, band: 80000, crowd: DUST });
  view.setPath(null); view.surround(null);
  view.set(new Float32Array(0), still ? 0 : DUST);
  for (const f of small ? ["garden-small.bin"] : ["garden-small.bin", "garden.bin"]) {
    try {
      while (view?.real && view.loose && ticket === loading) await nap(100);   // fetch the sharper one only once the first has settled
      if (ticket !== loading) return;
      const r = await fetch(f);
      if (!r.ok) throw 0;
      const d = shuffle(await unpack(r));
      if (ticket !== loading) return;
      view?.set(d);
      stage.classList.add("ready");
    } catch { if (ticket === loading && view && !view.real) problem("The garden didn't load.", "Reload the page to try again."); return; }
  }
}

// ---- scanning ----
const FILMING = { starting: "Step slowly sideways.", tracking: "Keep circling, slowly.", lost: "Point back at something you filmed." };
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
  data = near = null;
  $("camera").hidden = true;
  $("progress").hidden = true;
  $("dots").getContext("2d").clearRect(0, 0, 9999, 9999);
  lock?.release().catch(() => {});
  lock = null;
}
let lock = null;
async function begin(live) {
  stage.classList.add("ready");
  $("camera").hidden = false;
  stage.dataset.mode = live ? "starting" : "scanning";
  sway = null; following = true; up = [0, -1, 0]; turned = 0; zoom = 1.15;
  goal = { target: [0, 0, 1], yaw: 0, pitch: 0, dist: 1.3 };
  arriving = null;
  if (view) { Object.assign(view, { settled: 0, band: 12000, crowd: Infinity }); view.set(new Float32Array(0), DUST); view.setPath(null); view.surround(null); }
  buttons("during");
  $("stop").hidden = false;
  lock = await navigator.wakeLock?.request("screen").catch(() => null);
  const mine = scan = new Scan(video, { live, small, gpu: !!navigator.gpu, on: {
    state: s => scan === mine && progress(s, live),
    scene: d => { if (scan !== mine) return; data = d; view?.set(d, DUST); if (d.length && stage.dataset.mode === "starting") stage.dataset.mode = "scanning"; },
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
let track = [], turned = 0;
function home() {   // start at the filmed view with the least missing, near the middle of the path, facing what the camera circled
  const eyes = track.map(center), mid = [0, 1, 2].map(k => eyes.reduce((s, e) => s + e[k], 0) / eyes.length);
  const far = eyes.map(e => Math.hypot(...add(e, mid, -1))), wide = Math.max(...far) || 1;
  const A = new Float64Array(9), b = new Float64Array(3), p = [0, 0, 0];   // the spot nearest to every line of sight
  track.forEach((P, n) => { for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) { const v = (r === c) - P[6 + r] * P[6 + c]; A[r * 3 + c] += v; b[r] += v * eyes[n][c]; } });
  const found = solve(A, b, 3);
  let best = { cost: Infinity };
  near.fit = 1.04; near.good = [];
  const every = Math.ceil(track.length / 40);
  track.forEach((T, i) => {
    if (i % every) return;
    const ahead = [T[6], T[7], T[8]], ways = [ahead];
    if (found) { toCamera(T, b, p); if (p[2] > .3 && p[2] < 3 && Math.hypot(p[0], p[1]) < p[2] * .7) ways.push(add([...b], eyes[i], -1)); }
    ways.forEach((d, way) => {
      aim(eyes[i], add(eyes[i], d));
      const gap = missing(goal), cost = gap + .15 * far[i] / wide - .02 * way;
      if (gap < .05) near.good.push({ eye: eyes[i], ahead: unit(d) });
      if (cost < best.cost) best = { cost, eye: eyes[i], to: goal.target, gap };
    });
  });
  aim(best.eye, best.to);
  if (!near.good.length) near.good.push({ eye: best.eye, ahead: axes(goal)[2] });
  for (const fit of [.7, .76, .82, .88, .94, 1]) { near.fit = fit; if (missing(goal) <= Math.max(.02, best.gap)) break; near.fit = 1.04; }
}
function swing() {   // look around a little, as far as the footage allows
  const { yaw } = goal;
  for (const arc of [.25, .18, .12, .08, .05]) {
    const ok = [-arc, arc].every(a => { goal.yaw = yaw + a; return stray() <= 1; });
    goal.yaw = yaw;
    if (ok || arc === .05) return { ...goal, t: 0, arc };
  }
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
    g.fillStyle = on ? "#f5b84a" : "#ffffffb0";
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
    if (live) { bar.hidden = true; say(FILMING[s.tracking], s.photos >= 40 ? "Seen it all? Press Finish now." : ""); }
    else say("Following the camera.", Number.isFinite(video.duration) && video.duration > MAX_SECONDS + 1 ? "Only the first minute is used." : "");
  } else {
    stage.dataset.mode = "scanning";
    $("camera").hidden = true;
    view?.setPath(null);
    $("stop").hidden = true;
    say("Building your scene.", s.splats ? `${s.splats.toLocaleString("en")} dots` : "");
  }
}
function finished(s) {
  stage.dataset.mode = "scene";
  $("progress").hidden = true;
  buttons("after");
  const { shots, w, h } = scan;
  track = scan.poses;   // the final path, even if the visitor has already taken over the view
  if (shots && data) {
    data = fade(data, shots, w, h);
    near = { shots, w, h, path: filmed(track), backing: backing(shots, w, h, data), fit: 1.04, good: [] };
  }
  view?.set(data);
  view?.surround(near && surroundings(shots));
  say(!s.trained ? "This browser can only sketch the scene." : s.lost > .1 ? `The camera got lost for ${Math.round(s.lost * 100)}% of the video.` : "Step inside.",
    touch ? "Drag to look around. Pinch to move closer." : "Drag to look around. Scroll to move closer.", true);
  canvas.focus({ preventScroll: true });
  if (following) { up = level(track); home(); sway = still ? null : swing(); }
  else { const mine = goal; home(); goal = mine; }   // still work out what looks right
  following = null;
  const keep = [data, near];
  scan = null; leave(); [data, near] = keep;
}
function problem(message, advice) { leave(); arriving = null; view?.setPath(null); stage.dataset.mode = "error"; buttons("start"); say(message, advice); }

$("film").onclick = async () => {
  if (!navigator.mediaDevices?.getUserMedia || !video.requestVideoFrameCallback) return problem("This browser has no camera to offer.", "Choose a video instead.");
  loading++; leave(); stage.dataset.mode = "scene"; buttons(null); say("Allow the camera to start filming.");
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 960 }, frameRate: { ideal: 30 } } });
    video.srcObject = stream;
    stream.getVideoTracks()[0].onended = () => scan?.stop();
    await new Promise((ok, no) => { video.onloadedmetadata = ok; video.onerror = () => no(0); });
    begin(true);
  } catch (e) {
    problem(...(e.name === "NotAllowedError" ? ["Your browser blocked the camera.", "Allow it beside the web address, then try again."]
      : e.name === "NotFoundError" ? ["No camera was found.", "Connect one, or choose a video."] : ["The camera couldn't start.", "Close other apps that use it, then try again."]));
  }
};
async function open(src) {
  const ticket = ++loading;
  leave();
  stage.dataset.mode = "scene"; buttons(null); say("Opening the video.");
  const bad = ["This browser can't play that video.", { cause: "Try an MP4 or MOV file." }];
  try {
    if (typeof src === "string") { const r = await fetch(src).catch(() => null); if (!r?.ok) throw new Error("The example didn't load."); src = await r.blob(); }   // whole file first: jumping around in it needs that
    if (ticket !== loading) return;
    video.src = current = URL.createObjectURL(src);
    await new Promise((ok, no) => { video.onloadeddata = ok; video.onerror = () => no(new Error(...bad)); video.load(); });
    if (!video.videoWidth) throw new Error(...bad);
    if (video.duration < 2) throw new Error("That video is too short.", { cause: "Film for at least five seconds." });
    begin(false);
  } catch (e) { if (ticket === loading) problem(e.message, e.cause); }
}
$("file").onchange = e => { const f = e.target.files[0]; e.target.value = ""; if (f) open(f); };
addEventListener("dragover", e => { e.preventDefault(); document.body.classList.add("drop"); });
addEventListener("dragleave", e => { if (!e.relatedTarget) document.body.classList.remove("drop"); });
addEventListener("drop", e => { e.preventDefault(); document.body.classList.remove("drop"); const f = e.dataTransfer.files[0]; if (f) open(f); });
$("stop").onclick = () => scan?.stop();
$("cancel").onclick = garden;
$("pick").onclick = () => $("file").click();
$("example").onclick = () => { stage.scrollIntoView({ behavior: still ? "auto" : "smooth" }); canvas.focus({ preventScroll: true }); open("example.mp4"); };
$("roll").onclick = () => { turned = (turned + 1) % 4; up = level(track, turned); sway = null; home(); jump(); };
$("again").onclick = garden;
$("save").onclick = () => { const a = document.createElement("a"), url = URL.createObjectURL(ply(data)); a.href = url; a.download = "scan.ply"; a.click(); setTimeout(() => URL.revokeObjectURL(url), 9999); };
document.addEventListener("visibilitychange", () => { if (document.hidden && scan?.live && scan.phase !== "polishing") scan.stop(); });

if (touch) { $("film").className = "main"; $("pick").className = ""; $("start").prepend($("film")); }   // a phone films, a computer opens a file
garden();
