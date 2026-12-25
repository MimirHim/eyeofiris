/* ------------------------------------------------------------------ */
/* Disc face — halftone eye + fresnel-driven iridescent diffraction   */
/* ------------------------------------------------------------------ */

export const discVertex = /* glsl */ `
varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vNormalW;

void main() {
  vUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const discFragment = /* glsl */ `
precision highp float;

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vNormalW;

uniform sampler2D uEye;
uniform float uTime;
uniform float uInkFade;
uniform vec3 uBase;
uniform float uFlash;
uniform float uFlashGain;
uniform vec2 uFlashDir;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

vec3 hsv2rgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

void main() {
  vec2 p = vUv - 0.5;
  float r = length(p) * 2.0; // 0 hub -> 1 rim

  vec3 N = normalize(vNormalW);
  vec3 V = normalize(cameraPosition - vWorldPos);
  float facing = clamp(dot(N, V), 0.0, 1.0);
  float fres = pow(1.0 - facing, 2.6);

  vec3 Nv = normalize((viewMatrix * vec4(N, 0.0)).xyz);
  float nAz = atan(Nv.y, Nv.x);

  float n1 = vnoise(vWorldPos.xy * 2.6 + uTime * 0.04);
  float n2 = vnoise(vWorldPos.xy * 7.0);

  /* --- iridescent diffraction bands (anchored to view/light) --- */
  float band = sin(r * 13.0 + nAz * 2.6 + facing * 3.2 + n1 * 2.4 + n2 * 0.7);
  float irid = smoothstep(0.16, 0.92, band * 0.5 + 0.5);
  irid *= mix(0.30, 1.0, smoothstep(0.28, 0.96, r));
  float topBias = smoothstep(-0.8, 0.9, vWorldPos.y + 0.5 * sin(nAz * 2.0 + uTime * 0.2));
  irid *= mix(0.55, 1.0, topBias);

  float hue = fract(0.58 + r * 0.55 + facing * 0.9 + nAz * 0.32 + n1 * 0.09);
  vec3 rainbow = hsv2rgb(vec3(hue, 0.52, 1.0));
  rainbow = mix(vec3(0.62, 0.60, 0.68), rainbow, 0.8); /* pastelize */

  /* --- soft key + rim lighting --- */
  vec3 L1 = normalize(vec3(0.5, 0.8, 0.6));
  vec3 L2 = normalize(vec3(-0.75, 0.30, -0.60));
  float diff = max(dot(N, L1), 0.0) * 0.60 + max(dot(N, L2), 0.0) * 0.28 + 0.22;
  vec3 H1 = normalize(L1 + V);
  float spec = pow(max(dot(N, H1), 0.0), 40.0);

  vec3 col = uBase * (0.62 + 0.55 * diff);
  col = mix(col, rainbow * (0.45 + 0.85 * diff), irid * 0.60);

  /* --- rim bevel: aged silver band + hot specular catch --- */
  float rimBand = smoothstep(0.945, 0.985, r) * (1.0 - smoothstep(0.996, 1.0, r));
  col = mix(col, vec3(0.70, 0.68, 0.64), rimBand * 0.6);
  float rimSpec = pow(max(dot(N, normalize(L2 + V)), 0.0), 22.0);
  col += vec3(1.0, 0.96, 0.88) * rimSpec * (rimBand * 1.5 + fres * 0.4);
  col += vec3(1.0, 0.97, 0.92) * spec * 0.35 * smoothstep(0.86, 1.0, r);
  col = mix(col, vec3(0.93, 0.90, 0.86), smoothstep(0.993, 1.0, r) * 0.55);

  /* --- aged print grain (applied below the ink: the shader never touches it) --- */
  col *= 0.982 + 0.036 * hash21(floor(vUv * 620.0));

  /* --- hidden easter egg: one rainbow band sweeping edge to edge, once ---
     uFlash is the sweep's 0..1 progress (outside the range = off) and
     uFlashGain its smoothed intensity, so a mid-sweep re-trigger never
     pops. The band brightens the holographic base only; the ink composite
     below still replaces the colour under the print, so the black
     halftone eye never changes. -------------------------------------- */
  if (uFlashGain > 0.001 && uFlash > 0.0 && uFlash < 1.0) {
    float d = dot(p, normalize(uFlashDir)) * 2.0;
    float center = mix(-1.3, 1.3, uFlash);
    float band = exp(-(d - center) * (d - center) * 24.0);
    float ends = smoothstep(0.02, 0.12, uFlash) * (1.0 - smoothstep(0.8, 1.0, uFlash));
    float fhue = fract(0.55 + d * 0.55 + center * 0.22);
    vec3 frain = hsv2rgb(vec3(fhue, 0.68, 1.0));
    col += frain * band * ends * uFlashGain * 1.15;
  }

  /* --- printed eye: full-opacity composite of the extracted ink layer ---
     uEye is the source's own black-ink layer (thresholded off the lavender
     ground, halftone dots preserved as alpha). Its alpha crosses over the
     base exactly where the print does; no shader value modulates it.  --- */
  vec4 ink = texture2D(uEye, vUv);
  col = mix(col, ink.rgb, ink.a * uInkFade);

  gl_FragColor = vec4(col, 1.0);
}
`;

/* ------------------------------------------------------------------ */
/* Aged lavender-to-paper backdrop                                    */
/* ------------------------------------------------------------------ */

export const backdropVertex = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const backdropFragment = /* glsl */ `
precision highp float;

varying vec2 vUv;
uniform float uTime;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

void main() {
  vec2 uv = vUv;
  vec3 top = vec3(0.735, 0.655, 0.80);  /* muted lavender */
  vec3 mid = vec3(0.82, 0.77, 0.83);
  vec3 bot = vec3(0.895, 0.845, 0.765); /* aged paper cream */

  vec3 col = mix(bot, mid, smoothstep(0.0, 0.55, uv.y));
  col = mix(col, top, smoothstep(0.42, 1.0, uv.y));

  /* soft halo behind the plate */
  vec2 c = uv - vec2(0.5, 0.58);
  col += vec3(0.055, 0.045, 0.05) * exp(-dot(c, c) * 7.0);

  /* aged mottling */
  float m = vnoise(uv * 3.0) * 0.5 + vnoise(uv * 7.5) * 0.5;
  col *= 0.972 + m * 0.05;

  /* vignette + paper grain */
  vec2 v = uv - 0.5;
  col *= 1.0 - dot(v, v) * 0.5;
  col += (hash21(uv * vec2(1024.0, 768.0)) - 0.5) * 0.02;

  gl_FragColor = vec4(col, 1.0);
}
`;

/* ------------------------------------------------------------------ */
/* Dust motes                                                         */
/* ------------------------------------------------------------------ */

export const dustVertex = /* glsl */ `
attribute float aSeed;
attribute float aSize;

uniform float uTime;
uniform float uPixelRatio;

varying float vFade;
varying float vSeed;

void main() {
  vec3 pos = position;
  float cycle = 8.0;
  float speed = 0.10 + aSeed * 0.16;
  pos.y = -3.9 + mod(pos.y + 3.9 + uTime * speed, cycle);
  pos.x += sin(uTime * 0.28 + aSeed * 21.0) * 0.35;
  pos.z += cos(uTime * 0.2 + aSeed * 13.0) * 0.2;

  float c01 = clamp((pos.y + 3.9) / cycle, 0.0, 1.0);
  vFade = sin(c01 * 3.14159);
  vSeed = aSeed;

  vec4 mv = modelViewMatrix * vec4(pos, 1.0);
  gl_PointSize = aSize * uPixelRatio * (340.0 / max(0.4, -mv.z));
  gl_Position = projectionMatrix * mv;
}
`;

export const dustFragment = /* glsl */ `
precision highp float;

uniform float uTime;
varying float vFade;
varying float vSeed;

void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c);
  float a = smoothstep(0.5, 0.1, d);
  a *= vFade;
  a *= 0.55 + 0.45 * sin(uTime * (1.2 + vSeed * 2.0) + vSeed * 40.0);
  vec3 warm = vec3(0.96, 0.92, 0.84);
  vec3 lave = vec3(0.84, 0.78, 0.92);
  vec3 col = mix(warm, lave, fract(vSeed * 7.13));
  gl_FragColor = vec4(col, a * 0.42);
}
`;
