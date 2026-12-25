import * as THREE from "three";

/** Deterministic PRNG so the artwork is identical on every load. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Pt = [number, number];

function qPoint(p0: Pt, pc: Pt, p1: Pt, t: number): Pt {
  const u = 1 - t;
  return [
    u * u * p0[0] + 2 * u * t * pc[0] + t * t * p1[0],
    u * u * p0[1] + 2 * u * t * pc[1] + t * t * p1[1],
  ];
}
function qTangent(p0: Pt, pc: Pt, p1: Pt, t: number): Pt {
  const x = 2 * (1 - t) * (pc[0] - p0[0]) + 2 * t * (p1[0] - pc[0]);
  const y = 2 * (1 - t) * (pc[1] - p0[1]) + 2 * t * (p1[1] - pc[1]);
  const l = Math.hypot(x, y) || 1;
  return [x / l, y / l];
}
/** Outward normal of the curve (points away from the eye interior). */
function qNormalOut(p0: Pt, pc: Pt, p1: Pt, t: number, up: boolean): Pt {
  const tan = qTangent(p0, pc, p1, t);
  let nx = -tan[1];
  let ny = tan[0];
  if (up ? ny > 0 : ny < 0) {
    nx = -nx;
    ny = -ny;
  }
  return [nx, ny];
}

/** Tapered, slightly curved spike (lash). */
function drawSpike(
  ctx: CanvasRenderingContext2D,
  base: Pt,
  ang: number,
  len: number,
  halfW: number,
  curve: number
) {
  const dx = Math.cos(ang);
  const dy = Math.sin(ang);
  const px = -dy;
  const py = dx;
  const tipX = base[0] + dx * len;
  const tipY = base[1] + dy * len;
  const midX = base[0] + dx * len * 0.55 + px * curve;
  const midY = base[1] + dy * len * 0.55 + py * curve;
  ctx.beginPath();
  ctx.moveTo(base[0] - px * halfW, base[1] - py * halfW);
  ctx.quadraticCurveTo(
    midX - px * halfW * 0.3,
    midY - py * halfW * 0.3,
    tipX,
    tipY
  );
  ctx.quadraticCurveTo(
    midX + px * halfW * 0.3,
    midY + py * halfW * 0.3,
    base[0] + px * halfW,
    base[1] + py * halfW
  );
  ctx.closePath();
  ctx.fill();
}

/** Classic RIAA-style advisory sticker for the sleeve corner. */
export function createStickerTexture(): THREE.CanvasTexture {
  const w = 512;
  const h = 256;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;

  const r = 12;
  ctx.beginPath();
  ctx.roundRect(6, 6, w - 12, h - 12, r);
  ctx.fillStyle = "#0b0a0c";
  ctx.fill();
  ctx.lineWidth = 5;
  ctx.strokeStyle = "#f4f0e8";
  ctx.beginPath();
  ctx.roundRect(10, 10, w - 20, h - 20, r - 3);
  ctx.stroke();

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#f4f0e8";
  ctx.font = "800 68px 'Arial Narrow', 'Helvetica Neue', Arial, sans-serif";
  ctx.fillText("PARENTAL", w / 2, 82);
  ctx.fillText("ADVISORY", w / 2, 148);

  ctx.fillRect(26, 188, w - 52, 44);
  ctx.fillStyle = "#0b0a0c";
  ctx.font = "800 30px 'Arial Narrow', 'Helvetica Neue', Arial, sans-serif";
  ctx.fillText("EXPLICIT CONTENT", w / 2, 211);

  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/** Soft radial blob used as the sleeve's faint drop shadow. */
export function createSoftShadowTexture(): THREE.CanvasTexture {
  const S = 256;
  const canvas = document.createElement("canvas");
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext("2d")!;
  const g = ctx.createRadialGradient(S / 2, S / 2, 8, S / 2, S / 2, S / 2);
  g.addColorStop(0, "rgba(48, 34, 26, 0.85)");
  g.addColorStop(0.55, "rgba(48, 34, 26, 0.28)");
  g.addColorStop(1, "rgba(48, 34, 26, 0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}
