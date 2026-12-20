// Sorts splats from far to near with a counting sort on depth.
let spots = null, n = 0;
onmessage = ({ data }) => {
  if (data.places) { spots = data.places; n = spots.length / 3; return; }
  const [a, b, c] = data.look, z = new Float32Array(n), K = 65536, count = new Uint32Array(K + 1), order = new Uint32Array(n);
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n; i++) { const d = z[i] = a * spots[i * 3] + b * spots[i * 3 + 1] + c * spots[i * 3 + 2]; if (d < lo) lo = d; if (d > hi) hi = d; }
  const s = (K - 1) / (hi - lo || 1), key = new Uint16Array(n);
  for (let i = 0; i < n; i++) count[(key[i] = K - 1 - ((z[i] - lo) * s | 0)) + 1]++;
  for (let i = 0; i < K; i++) count[i + 1] += count[i];
  for (let i = 0; i < n; i++) order[count[key[i]]++] = i;
  postMessage(order, [order.buffer]);
};
