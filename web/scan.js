// Turns a playing video or a live camera into a splat scene: frames go to the tracker, the tracker's photos go to the
// trainer, and the growing scene goes to the view.
import { Splats, seeds } from "./splats.js";
import { fromTrainer } from "./view.js";

const nap = ms => new Promise(r => setTimeout(r, ms));
export const PER_SECOND = 15, MAX_SECONDS = 60, MAX_PHOTOS = 220;
const LOST = "The camera got lost, so film a little slower.", STILL = "Step sideways while you film, so depth shows.";

// a photo boiled down to 16 by 12 colors: [x, y, red, green, blue, ...], leaving out the parts without a picture
function dab(pixels, w, h) {
  const out = [];
  for (let b = 0; b < 12; b++) for (let a = 0; a < 16; a++) {
    const sum = [0, 0, 0]; let n = 0;
    for (let y = Math.floor(b * h / 12); y < (b + 1) * h / 12; y += 4) for (let x = Math.floor(a * w / 16); x < (a + 1) * w / 16; x += 4) { const i = (y * w + x) * 4; if (pixels[i + 3]) { n++; for (let k = 0; k < 3; k++) sum[k] += pixels[i + k]; } }
    if (n) out.push((a + .5) * w / 16, (b + .5) * h / 12, ...sum.map(v => v / n));
  }
  return out;
}

// A quick look at a few frames (RGBA, w by h). light: 0 to 255. moved: how much the picture changes from one frame
// to the next, as a share of its own contrast.
export function glance(frames, w, h) {
  const middle = a => a.sort((x, y) => x - y)[a.length >> 1], gray = frames.map(d => Float32Array.from({ length: w * h / 4 }, (_, i) => (d[i * 16] + 2 * d[i * 16 + 1] + d[i * 16 + 2]) / 4));
  const light = gray.map(g => g.reduce((a, b) => a + b, 0) / g.length), moved = [];
  for (let n = 1; n < gray.length; n++) {
    let change = 0, contrast = 0;
    gray[n].forEach((v, i) => { contrast += Math.abs(v - light[n]); change += Math.abs(v - light[n] - gray[n - 1][i] + light[n - 1]); });
    moved.push(change / (contrast || 1));
  }
  return { light: middle(light), moved: middle(moved) };
}
// what is wrong with a clip, in a few words, or nothing
export function unsuited({ light, moved }, seconds) {
  if (seconds < 4) return "This clip is too short, so film for 15 seconds or more.";
  if (light < 22) return "This clip is too dark, so turn on some lights.";
  if (moved < .15) return "The camera hardly moves, so walk around while you film.";
}

// a map point or a patch of photo as a round splat, for the view
export function round(list) {
  const out = new Float32Array(list.length * 12), color = new Uint32Array(out.buffer);
  list.forEach((s, i) => {
    const o = i * 12, [r, g, b] = s.color.map(v => Math.round(v * 255));
    out.set(s.X, o); color[o + 3] = r | g << 8 | b << 16;
    out.set([s.size, s.size, s.size, s.opacity ?? .9, 0, 0, 0, 1], o + 4);
  });
  return out;
}

export class Scan {
  // on: { state({phase, ...}), scene(data), pose(T, poses), dots(dots, w, h) }
  constructor(video, { live, small, on, gpu = true }) {
    Object.assign(this, { video, live, small, on, gpu, photos: [], incoming: [], phase: "starting", steps: 0, frames: 0, lost: 0, ended: false });
    this.limit = small ? 60000 : 150000;
  }

  async run() {
    const { video } = this, side = this.small && this.live ? 480 : 640, scale = side / Math.max(video.videoWidth, video.videoHeight);
    const w = this.w = Math.round(video.videoWidth * scale / 2) * 2, h = this.h = Math.round(video.videoHeight * scale / 2) * 2;
    if (this.gpu) this.splats = await Splats.create(this.limit).catch(() => null);
    if (this.ended) return this.splats?.destroy();
    if (this.splats) {
      this.splats.view = this.splats.canvas(w, h, true);
      this.splats.lost.then(() => { if (!this.ended) this.fail("Your device ran out of memory, so try a shorter clip."); });
    }
    const canvas = new OffscreenCanvas(w, h), ctx = canvas.getContext("2d", { willReadFrequently: true });
    const seek = t => new Promise((ok, no) => { video.onseeked = ok; video.onerror = () => no(new Error("The video could not be read to the end.")); video.currentTime = t; });
    let end;
    if (!this.live) {   // is it worth the wait?
      this.on.state({ phase: "starting", tracking: "starting", photos: 0, progress: null });
      if (!Number.isFinite(video.duration)) await seek(1e6);   // some recordings don't say how long they are until asked for the end
      const length = Number.isFinite(video.duration) ? video.duration : video.currentTime, frames = [];
      end = Math.min(length, MAX_SECONDS);
      for (let i = 0; i < 12 && !this.ended; i++) { await seek(end * (i + .5) / 12); ctx.drawImage(video, 0, 0, w, h); frames.push(ctx.getImageData(0, 0, w, h).data); }
      if (this.ended) return;
      const wrong = unsuited(glance(frames, w, h), length);
      if (wrong) return this.fail(wrong);
    }
    this.worker = new Worker(new URL("track-worker.js", import.meta.url), { type: "module" });
    this.worker.onerror = e => this.fail("The scan stopped, so please try again.");
    this.worker.postMessage({ start: { w, h } });
    let last = -1, waiting = false, answered = null;
    const grab = time => {
      ctx.drawImage(video, 0, 0, w, h);
      const { data } = ctx.getImageData(0, 0, w, h);
      waiting = true;
      this.worker.postMessage({ frame: data.buffer, time }, [data.buffer]);
    };
    this.worker.onmessage = ({ data }) => {
      if (this.ended) return;
      if (data.done) { this.finished?.(data); return; }
      if (data.again) { this.photos.length = this.incoming.length = 0; this.restart = true; return; }
      waiting = false;
      answered?.();
      this.frames++;
      if (data.state === "lost") this.lost++;
      if (data.state !== "starting") this.began = true;
      this.incoming.push(...data.keys);
      if (data.poses) { this.poses = data.poses; this.cloud = data.cloud; this.fresh = true; }
      this.on.dots(data.dots, w, h);
      if (data.T) this.on.pose(data.T, this.poses);
      if (this.phase === "scanning" || this.phase === "starting") {
        this.phase = data.state === "starting" ? "starting" : "scanning";
        this.on.state({ phase: this.phase, tracking: data.state, photos: this.poses?.length ?? 0, progress: this.live ? null : this.share ?? 0 });
        if ((this.poses?.length ?? 0) >= MAX_PHOTOS) this.stop();
      }
    };
    this.train().catch(e => { if (!this.ended) this.fail("The scan stopped, so please try again."); });
    if (this.live) {   // the camera won't wait: frames that arrive while the tracker is busy are dropped
      const onFrame = (_, meta) => {
        if (this.ended || this.closing) return;
        if (!waiting && meta.mediaTime - last >= 1 / PER_SECOND - .008) { last = meta.mediaTime; grab(last); }
        video.requestVideoFrameCallback(onFrame);
      };
      video.requestVideoFrameCallback(onFrame);
      return video.play();
    }
    // a file is stepped through, so no frame is lost on a slow device or in a hidden tab
    for (let t = 0; t < end && !this.closing && !this.ended; t += 1 / PER_SECOND) {
      await seek(t + .001);
      if (Math.abs(video.currentTime - t) > .5) throw new Error("This browser can't play that video.");
      if (waiting) await new Promise(ok => answered = ok);
      if (this.closing || this.ended) return;
      this.share = t / end;
      if (this.share > .4 && !this.began) return this.fail(STILL);
      grab(t);
    }
    if (waiting) await new Promise(ok => answered = ok);
    this.stop();
  }

  // no more frames: adjust everything once more, then polish
  async stop() {
    if (this.closing || this.ended) return;
    this.closing = true;
    this.video.pause();
    this.phase = "finishing";
    this.on.state({ phase: "finishing", photos: this.poses?.length ?? 0 });
    const result = await new Promise(done => { this.finished = done; this.worker.postMessage({ finish: true }); });
    this.worker.terminate();
    if (this.ended) return;
    if (result.keys.length < 6 || this.lost > .4 * this.frames) return this.fail(this.began ? LOST : STILL);
    this.poses = result.keys.map(k => k.T);
    this.shots = result.keys.map(k => ({ T: k.T, lens: k.lens, small: dab(k.pixels, this.w, this.h) }));
    this.cloud = result.cloud;
    this.incoming = result.keys;
    this.phase = "polishing";
  }

  async addPhoto(key) {
    const S = this.splats, known = this.photos[key.id];
    if (known) {   // same photo, better pose and lens
      S.device.queue.writeBuffer(known.data, 0, key.pixels);
      known.T = key.T; known.lens = key.lens;
      return;
    }
    const drawn = S.count ? await S.look(S.view, key.T, key.lens.f, key.lens.cx, key.lens.cy) : null;
    const photo = S.addPhoto(key.pixels, key.T);
    photo.lens = key.lens;
    this.photos[key.id] = photo;
    S.add(seeds(key.pixels, drawn, key.depths, { T: key.T, ...key.lens, w: this.w, h: this.h }));
  }

  async train() {
    const S = this.splats;
    if (!S) return this.sketch();
    let batch = 2, tidied = 0, shown = 0, began = 0, from = 0;
    const total = this.small ? 2500 : 5000, longest = this.small ? 60000 : 45000;
    while (!this.ended) {
      if (this.restart) { this.restart = false; this.photos = []; S.clear(); this.on.scene(new Float32Array(0)); }
      while (this.incoming.length) await this.addPhoto(this.incoming.shift());
      const photos = this.photos.filter(Boolean);
      if (photos.length < 3) { await nap(30); continue; }
      if (this.fresh && this.phase === "scanning") { this.fresh = false; this.poses.forEach((T, i) => { if (this.photos[i]) this.photos[i].T = T; }); }
      let share = 0;
      if (this.phase === "polishing") {
        if (!began) { began = performance.now(); from = this.steps; }
        share = Math.min(1, Math.max((this.steps - from) / total, (performance.now() - began) / longest));
      }
      const t0 = performance.now();
      for (let i = 0; i < batch; i++) {
        const recent = this.phase === "scanning" && Math.random() < .4 ? Math.max(0, photos.length - 5) : 0;
        const p = photos[recent + Math.floor(Math.random() * (photos.length - recent))];
        S.step(p, p.lens, { rate: .004 * .03 ** share });
        this.steps++;
      }
      await S.device.queue.onSubmittedWorkDone();
      const took = performance.now() - t0;
      batch = Math.max(1, Math.min(40, Math.round(batch * Math.max(.5, Math.min(2, 60 / took)))));
      if (this.steps - tidied > 150 && share < .6) { tidied = this.steps; await S.tidy(this.limit, .1); }
      if (performance.now() - shown > 700 || share === 1) {
        shown = performance.now();
        this.on.scene(this.data = fromTrainer(new Float32Array(await S.read(S.splats, S.count * 64)), S.count));
        if (this.phase === "polishing") this.on.state({ phase: "polishing", progress: share, photos: photos.length, splats: this.data.length / 12 });
      }
      if (share === 1) return this.finish();
      await nap(0);
    }
  }

  // Without WebGPU there is no training: show the map, then a rough surface stretched between its points.
  async sketch() {
    while (!this.ended) {
      const list = [], c = this.cloud ?? [];
      for (let i = 0; i < c.length; i += 6) list.push({ X: c.subarray(i, i + 3), color: [...c.subarray(i + 3, i + 6)], size: .006 });
      if (this.phase === "polishing") {
        const every = Math.ceil(this.incoming.length / 10);
        this.incoming.forEach((k, i) => { if (i % every === 0) for (const s of seeds(k.pixels, null, k.depths, { T: k.T, ...k.lens, w: this.w, h: this.h }, 6)) list.push({ ...s, opacity: .5 }); });
      }
      if (this.fresh || this.phase === "polishing") { this.fresh = false; this.on.scene(this.data = round(list)); }
      if (this.phase === "polishing") return this.finish();
      await nap(300);
    }
  }

  finish() {
    this.phase = "done";
    this.on.state({ phase: "done", photos: this.poses.length, splats: this.data.length / 12, lost: this.lost / this.frames, trained: !!this.splats });
    this.close();
  }
  fail(message) { if (this.ended) return; this.on.state({ phase: "failed", message }); this.close(); }
  close() {
    this.ended = true;
    this.video.pause();
    this.worker?.terminate();
    this.splats?.destroy();
    this.photos = this.incoming = [];
  }
}

// the standard .ply most splat viewers open
export function ply(data) {
  const n = data.length / 12, colors = new Uint32Array(data.buffer, data.byteOffset, data.length);
  const names = ["x", "y", "z", "f_dc_0", "f_dc_1", "f_dc_2", "opacity", "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"];
  const head = `ply\nformat binary_little_endian 1.0\nelement vertex ${n}\n${names.map(p => `property float ${p}\n`).join("")}end_header\n`;
  const body = new Float32Array(n * 14);
  for (let i = 0; i < n; i++) {
    const o = i * 12, a = Math.min(.999, Math.max(.001, data[o + 7])), c = [0, 8, 16].map(s => ((colors[o + 3] >> s & 255) / 255 - .5) / .28209479);
    body.set([data[o], data[o + 1], data[o + 2], ...c, Math.log(a / (1 - a)), ...[4, 5, 6].map(k => Math.log(data[o + k])), data[o + 11], data[o + 8], data[o + 9], data[o + 10]], i * 14);
  }
  return new Blob([head, body], { type: "application/octet-stream" });
}
