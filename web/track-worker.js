// Runs the tracker off the main thread, so the page stays smooth.
import { Tracker } from "./tracker.js";

let t, sent;
const start = ({ w, h }) => { t = new Tracker(w, h); sent = 0; };
const pack = (f, id) => ({ id, pixels: t.photo(f), depths: t.depths(f), T: f.T, lens: { ...t.lens } });

onmessage = ({ data }) => {
  if (data.start) return start(data.start);
  if (data.finish) {
    const error = t.finish();
    const keys = t.frames.map(pack);
    return postMessage({ done: true, keys, cloud: t.cloud(), error, lens: t.lens }, keys.map(k => k.pixels.buffer));
  }
  const r = t.add(new Uint8Array(data.frame), data.time);
  // lost early and for good: what there is so far is too little to keep, so begin again from here
  if (r.state === "lost" && t.lostFor > 30 && t.frames.length < 15) { start(t); postMessage({ again: true }); }
  const keys = t.frames.slice(sent).map((f, i) => pack(f, sent + i));
  sent = t.frames.length;
  postMessage({ ...r, T: r.state === "tracking" ? t.T : null, dots: t.dots(), keys,
    poses: keys.length ? t.frames.map(f => f.T) : null, cloud: keys.length ? t.cloud() : null }, keys.map(k => k.pixels.buffer));
};
