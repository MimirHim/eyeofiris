/** Programmatic dot-for-dot verification of the extracted ink layer. */
import sharp from "sharp";

const OUT = 4096;
const N = 2048;
const DISCR = 869, CX = 1023, CY = 1023;
const T1 = 30.099300384521484, T2 = 110;

// native reference mask, recomputed with the same deterministic pipeline
const { data, info } = await sharp("assets/eye-source.img").raw().toBuffer({ resolveWithObject: true });
const W = info.width, chn = info.channels;
const lum = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const ref = new Uint8Array(W * W);
for (let y = 0; y < W; y++)
  for (let x = 0; x < W; x++) {
    const rr = Math.hypot(x - CX, y - CY);
    let a = rr > DISCR * 0.975 ? 0 : (T2 - lum(data[(y * W + x) * chn], data[(y * W + x) * chn + 1], data[(y * W + x) * chn + 2])) / (T2 - T1);
    a = Math.max(0, Math.min(1, a));
    a = (a - 0.055) / 0.945;
    a = Math.max(0, Math.min(1, a));
    if (a < 0.5) a *= 0.42;
    ref[y * W + x] = (a * 255) | 0;
  }

// output alpha resampled onto the native grid CORRECTLY: the extractor's
// square starts at native (left=154, top=154) and spans 1738 native px → 4096px
const a4096 = await sharp("assets/eye-ink-4096.png").extractChannel(3).raw().toBuffer();
const aN = new Uint8Array(W * W);
const left0 = 154, top0 = 154, span = 2 * DISCR;
const toOut = (v) => Math.max(0, Math.min(OUT - 1, Math.round(((v - left0) * OUT) / span)));
const topAdj = top0 - left0; // square top vs y0: both 154, no skew
for (let y = top0 + topAdj; y < Math.min(W, top0 + topAdj + span); y++)
  for (let x = left0; x < Math.min(W, left0 + span); x++) {
    aN[y * W + x] = a4096[toOut(y) * OUT + toOut(x)];
  }

// 1) mask aggreement over the whole disc
let sXX = 0, sYY = 0, sXY = 0, n = 0;
for (let y = 0; y < W; y += 1)
  for (let x = 0; x < W; x += 1) {
    const u = aN[y * W + x], v = ref[y * W + x];
    sXX += u * u; sYY += v * v; sXY += u * v; n++;
  }
const rN = (sXY / n) / Math.sqrt((sXX / n) * (sYY / n)) || 0;
// mean coverage agreement
let diff = 0;
for (let i = 0; i < W * W; i++) diff += Math.abs(aN[i] - ref[i]);
console.log("mask check:", { pearson: +rN.toFixed(4), meanAbsDiff: +(diff / n).toFixed(2), samples: n });

// 2) dot structure: connected-component census in three dense windows
function comps(buf, size, x0, y0, w, h, th) {
  const seen = new Uint8Array(w * h);
  let c = 0;
  const st = [];
  for (let yy = 0; yy < h; yy++)
    for (let xx = 0; xx < w; xx++) {
      const i = yy * w + xx;
      if (seen[i]) continue;
      const v = buf[(y0 + yy) * size + (x0 + xx)];
      if (v <= th) { seen[i] = 1; continue; }
      c++; st.push(i); seen[i] = 1;
      while (st.length) {
        const q = st.pop(), qy = (q / w) | 0, qx = q % w;
        for (const [dy, dx] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const ny = qy + dy, nx = qx + dx;
          if (ny < 0 || nx < 0 || ny >= h || nx >= w) continue;
          const j = ny * w + nx;
          if (!seen[j] && buf[(y0 + ny) * size + (x0 + nx)] > th) { seen[j] = 1; st.push(j); }
        }
      }
    }
  return c;
}
// same-artwork-window comparisons (out native-mapped vs ref, window size 512)
for (const [x0, y0, label] of [[500, 850, "iris/wing"], [150, 1100, "wing"], [1250, 550, "lashes"], [1250, 1500, "lower-lid"]]) {
  const a = comps(aN, W, x0, y0, 512, 512, 96);
  const b = comps(ref, W, x0, y0, 512, 512, 96);
  console.log(label, { out: a, ref: b });
}

console.log("expected: pearson ≈ 1.00 (same physical ink), component counts within ~±25% (lanczos rounding)");
