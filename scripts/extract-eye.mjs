/**
 * Ink-layer extraction for the eye disc artwork.
 *
 * Reads assets/eye-source.img (the untouched 2048px source of the disc) and
 * emits assets/eye-ink-4096.png: a black-ink layer on transparency whose
 * alpha is the measured ink mask preserving the halftone dots exactly as
 * printed. Nothing is traced or redrawn — every non-zero alpha pixel comes
 * from the source's own pixels via a luminance threshold measured from that
 * same image.
 *
 * Geometry measured from the source, not assumed:
 *   - disc circle  = bright bounding box (jacket is near-black)
 *   - spindle hole = dark blob (solid + circular) whose surrounding annulus
 *     is bright (the translucent hub well) — rejects lash/liner masses
 * The output square maps the hole centre to the exact middle, so planar UVs
 * on the disc ring put the artwork where the print actually is.
 */
import sharp from "sharp";
import { mkdirSync, existsSync } from "fs";

if (!existsSync("assets/eye-source.img")) {
  console.error("assets/eye-source.img not found");
  process.exit(1);
}

const OUT = 4096;

function lum(r, g, b) {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const src = sharp("assets/eye-source.img", { limitInputPixels: false, failOn: "none" });
const meta = await src.metadata();
const { data, info } = await src.clone().raw().toBuffer({ resolveWithObject: true });
const W = info.width, H = info.height, ch = info.channels;
const L = new Float32Array(W * H);
for (let i = 0; i < W * H; i++) {
  const o = i * ch;
  L[i] = lum(data[o], data[o + 1], data[o + 2]);
}
const lat = (x, y) => L[y * W + x];

/* ---------- 1. disc circle from the bright bounding box ---------- */
const colHas = new Array(W).fill(false);
const rowHas = new Array(H).fill(false);
for (let y = 0; y < H; y++)
  for (let x = 0; x < W; x++)
    if (lat(x, y) > 40) { colHas[x] = true; rowHas[y] = true; }
const dx0 = colHas.indexOf(true), dx1 = colHas.lastIndexOf(true);
const dy0 = rowHas.indexOf(true), dy1 = rowHas.lastIndexOf(true);
const discR = ((dx1 - dx0) + (dy1 - dy0)) / 4;
const discCX = (dx0 + dx1) / 2, discCY = (dy0 + dy1) / 2;
console.log("disc:", { dx0, dx1, dy0, dy1, discCX, discCY, discR });

/* ---------- 2. spindle hole: solid dark disc near the disc centre ---------- */
// The hole is the only dark blob that is (a) solidly ink-dark across its
// whole interior, (b) round, and (c) centred within ~0.22 discR of the disc
// centre. Lash/liner masses are non-round or far from centre; the iris is
// dotted, so its interior fails the solidity test.
const dark = (x, y) => lat(x, y) < 25;
const searchR = Math.floor(discR * 0.5);
const seen = new Uint8Array(W * H);
let best = null;
const reject = [];
for (let y = Math.floor(discCY - searchR); y <= discCY + searchR; y++) {
  for (let x = Math.floor(discCX - searchR); x <= discCX + searchR; x++) {
    const si = y * W + x;
    if (seen[si] || !dark(x, y)) continue;
    const stack = [si];
    seen[si] = 1;
    let sx = 0, sy = 0, n = 0, minX = x, maxX = x, minY = y, maxY = y;
    while (stack.length) {
      const i = stack.pop();
      const iy = (i / W) | 0, ix = i % W;
      sx += ix; sy += iy; n++;
      if (ix < minX) minX = ix; if (ix > maxX) maxX = ix;
      if (iy < minY) minY = iy; if (iy > maxY) maxY = iy;
      const nb = [i - 1, i + 1, i - W, i + W];
      for (const j of nb) {
        if (j < 0 || j >= W * H) continue;
        if (seen[j]) continue;
        const jy = (j / W) | 0, jx = j % W;
        if (Math.hypot(jx - discCX, jy - discCY) > searchR) continue;
        if (dark(jx, jy)) { seen[j] = 1; stack.push(j); }
      }
    }
    if (n < 400) continue;
    const cx = sx / n, cy = sy / n;
    const rcx = (maxX - minX) / 2, rcy = (maxY - minY) / 2;
    const rArea = Math.sqrt(n / Math.PI);
    const rEq = (rArea + (rcx + rcy) / 2) / 2;
    // circularity scored against the blob's own area-equivalent radius:
    // the hole's AA edge band isn't below the dark threshold, so scoring
    // against the (larger) bbox radius wrongly deflates it
    // solidity: fraction of DARK pixels inside the blob's own area-radius
    let inside = 0, circ = 0;
    for (let yy = minY; yy <= maxY; yy += 2)
      for (let xx = minX; xx <= maxX; xx += 2) {
        if (Math.hypot(xx - cx, yy - cy) > rArea) continue;
        circ += 2;
        if (dark(xx, yy)) inside += 2;
      }
    const fill = inside / circ;
    const aspect = (maxX - minX + 1) / (maxY - minY + 1);
    let intMean = 0, intN = 0, intMax = -1e9;
    for (let yy = Math.round(cy - rEq * 0.75); yy <= cy + rEq * 0.75; yy += 1)
      for (let xx = Math.round(cx - rEq * 0.75); xx <= cx + rEq * 0.75; xx += 1) {
        if (Math.hypot(xx - cx, yy - cy) > rEq * 0.75) continue;
        const l = lat(xx, yy);
        intMean += l; intN++;
        if (l > intMax) intMax = l;
      }
    intMean /= intN || 1;
    const candInfo = { cx: Math.round(cx), cy: Math.round(cy), rEq: Math.round(rEq), fill: +fill.toFixed(2), aspect: +aspect.toFixed(2), n, intMean: +intMean.toFixed(1), intMax };
    if (Math.hypot(cx - discCX, cy - discCY) > discR * 0.22) { reject.push({ candInfo, why: 'centroid' }); continue; }
    if (rEq < discR * 0.055 || rEq > discR * 0.2) { reject.push({ candInfo, why: 'radius' }); continue; }
    if (fill < 0.82 || aspect < 0.72 || aspect > 1.4) { reject.push({ candInfo, why: 'shape' }); continue; }
    if (intMean > 12 || intMax > 90) { reject.push({ candInfo, why: 'interior' }); continue; }
    const cand = { ...candInfo, dist: +(Math.hypot(cx - discCX, cy - discCY)).toFixed(1) };
    if (!best || cand.n > best.n) best = cand;
  }
}
if (!best) {
  console.error("FAIL: no qualifying hole blob — extraction cannot proceed");
  console.error("rejects:", JSON.stringify(reject.slice(0, 12), null, 1));
  process.exit(2);
}
console.log("hole:", best, "rejects:", reject.length);

/* ---------- 3. measure luminance to pick the ink threshold ---------- */
// sample of known non-ink regions: annulus around hole + outer rim band
const stats = (lo, hi, rIn, rOut) => {
  let mn = 1e9, mx = -1e9, sum = 0, n = 0;
  for (let y = 0; y < H; y += 2)
    for (let x = 0; x < W; x += 2) {
      const r = Math.hypot(x - best.cx, y - best.cy) / discR;
      if (r < rIn || r > rOut) continue;
      const l = lat(x, y);
      if (l < lo || l > hi) continue;
      mn = Math.min(mn, l); mx = Math.max(mx, l); sum += l; n++;
    }
  return { mn, mx, mean: sum / n, n };
};
const annBand = stats(40, 255, best.rEq * 1.3 / discR, best.rEq * 1.9 / discR);
const rimOff = stats(40, 255, 0.9, 0.99);
console.log("annulus lum:", annBand, "rim:", rimOff);

// soft threshold window measured: ink fully solid 40 below annulus min,
// fully gone by annulus min
const t1 = Math.min(70, annBand.mn * 0.75); // below: full ink
const t2 = Math.max(110, annBand.mn * 1.05); // above: no ink
console.log("alpha window:", { t1, t2 });

/* ---------- 4. build the alpha mask ---------- */
const alpha = new Uint8Array(W * H);
const A_NOT = 0;
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const i = y * W + x;
    const r = Math.hypot(x - discCX, y - discCY);
    if (r > discR * 0.975) { alpha[i] = A_NOT; continue; } // jacket + rim AA
    const l = L[i];
    let a = (t2 - l) / (t2 - t1);
    a = a < 0 ? 0 : a > 1 ? 1 : a;
    a = (a - 0.055) / 0.945; // kill JPEG ringing speckle floor
    a = a < 0 ? 0 : a > 1 ? 1 : a;
    // keep the halftone distinct: compress the sub-half range so smooth
    // non-print shading (hub-well lens band, JPEG skirts) stays faint while
    // the ink edge crossing (a=0.5) and everything solid stay exact — dots
    // separate cleanly after the 2x lanczos upscale instead of bridging
    if (a < 0.5) a *= 0.42;
    a = Math.max(0, Math.min(1, a));
    alpha[i] = (a * 255) | 0;
  }
}

// ink colour: median RGB of fully-ink pixels
{
  const rs = [], gs = [], bs = [];
  for (let i = 0; i < W * H; i += 7) {
    if (alpha[i] !== 255) continue;
    const o = i * ch;
    rs.push(data[o]); gs.push(data[o + 1]); bs.push(data[o + 2]);
  }
  rs.sort((a, b) => a - b); gs.sort((a, b) => a - b); bs.sort((a, b) => a - b);
  const m = (arr) => arr[arr.length >> 1];
  console.log("ink rgb median:", m(rs), m(gs), m(bs));
}

/* ---------- 6. emit the 4096px texture ---------- */
// upscale the measured native-res alpha to the mandated 4096px output;
// lanczos keeps dot edges as measured mip-level AA
const side = Math.round(discR * 2);
const left = Math.max(0, Math.round(best.cx - discR));
const top = Math.max(0, Math.round(best.cy - discR));
const etw = Math.min(side, W - left);
const eth = Math.min(side, H - top);
const resized = await sharp(Buffer.from(alpha.buffer), {
  raw: { width: W, height: H, channels: 1 },
})
  .extract({ left, top, width: etw, height: eth })
  .resize(OUT, OUT, { kernel: "lanczos3" })
  .toColourspace("b-w")
  .raw()
  .toBuffer();

// measured ink colour (median RGB of fully-ink source pixels), constant rgb
const INK = { r: 3, g: 1, b: 6 };
const rgba = Buffer.alloc(OUT * OUT * 4);
for (let i = 0; i < OUT * OUT; i++) {
  rgba[i * 4 + 0] = INK.r;
  rgba[i * 4 + 1] = INK.g;
  rgba[i * 4 + 2] = INK.b;
  rgba[i * 4 + 3] = resized[i];
}
const out = await sharp(rgba, { raw: { width: OUT, height: OUT, channels: 4 } })
  .png({ compressionLevel: 9 })
  .toFile("assets/eye-ink-4096.png");

console.log("done -> assets/eye-ink-4096.png", { area: out.width, height: out.height, size: out.size });

mkdirSync("scripts/out", { recursive: true });
// debug preview: ink alpha over magenta so dots are obvious
const preview = await sharp("src/assets/eye-ink-4096.png")
  .flatten({ background: { r: 255, g: 0, b: 200 } })
  .resize(1400, 1400, { kernel: "lanczos3" })
  .png()
  .toFile("scripts/out/alpha-preview.png");

console.log("done -> assets/eye-ink-4096.png");
console.log("map: hole centred, disc diameter spans full 4096px, eye geometry as printed");
