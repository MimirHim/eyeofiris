import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import * as THREE from "three";
import { discFragment, discVertex } from "./shaders";
import eyeInkUrl from "../../assets/eye-ink-4096.png";

const DISC_R = 1.55;
const HOLE_R = 0.125;
const EJECT_Y = 1.6;
const EJECT_Z = 0.55;

/* ------------------------------------------------------------------ *
 * Motion model: the disc's motion is split into two independent parts
 * composed as tilt × spin every frame.
 *   SPIN — rotation about the disc's own normal (local Z): constant
 *          speed, always running, never stops; spinning can never show
 *          the back side. The spin always turns around the disc's own
 *          center axis, wherever the lean points, so steering the lean
 *          dynamically moves the spin axis.
 *   TILT — how far the disc leans away from the camera, kept as a 2D
 *          vector (rotation around world X and world Y), hard-clamped
 *          to 35° total so the front face is always visible. The casing
 *          does NOT lean with it (and does not lift with the eject): it
 *          stays level and only pans slightly — fed from the same lean
 *          to PanningSleeve in DiscScene.tsx.
 * There is no accumulated Euler anywhere: the lean becomes a fresh
 * axis-angle quaternion each frame.
 *
 * TARGET-ONLY INPUTS: nothing in an event handler ever moves a rotation.
 * Pointer, pen, drag, sensor and release-drift all only WRITE a target
 * lean / target spin speed; the render loop is the single mover, chasing
 * the target through a frame-rate-independent critically damped exp
 * curve (~0.12 s, no overshoot, no stepping, no jitter), then applying
 * the 35° lean clamp and the 2× spin cap AFTER smoothing.
 * ------------------------------------------------------------------ */
const Z_AXIS = new THREE.Vector3(0, 0, 1);

/** Constant spin speed (rad/s) — the spin always runs at or eases to this. */
const SPIN_SPEED = 0.22;
/** Spin hard cap: however hard the input, spin never exceeds 2× constant. */
const SPIN_CAP = SPIN_SPEED * 2;
/** Release spin eases from its release magnitude to the constant speed. */
const SPIN_SETTLE = 0.6;

/** Total lean limit (rad): the front face always stays visible. */
const LEAN_LIMIT = THREE.MathUtils.degToRad(35);
/** Outer fraction of the limit where outward drift eases to zero (bumper). */
const LEAN_BUMPER = 0.2;
/** Full-viewport drag ≈ this much lean target (before the 35° clamp).
 *  Loosened from the shipped 50° so a normal drag reaches the 35° cap
 *  sooner — the lean reads stronger without changing its bounds. */
const LEAN_GAIN = THREE.MathUtils.degToRad(62);
/** Release drift cap (rad/s ≈ 250°/s) and exponential fade rate (1/s). */
const DRIFT_CAP = THREE.MathUtils.degToRad(250);
const DRIFT_DECAY = 2.2;

/* ------------------------------------------------------------------ *
 * One smoothing system for every input (mouse, touch, pen, sensor):
 * the actual lean / spin speed / sleeve pan chase their targets with
 * 1 - exp(-dt / TC). ~0.1 s response with no overshoot; the sleeve pan
 * gets a slower constant so it trails the disc by ~80 ms for depth.
 * ------------------------------------------------------------------ */
const TILT_TC = 0.105;
const SPIN_TC = 0.12;
const PAN_TC = 0.2;
/** Sleeve pan: up to ~2% of the 3.7-wide sleeve, in the lean's direction.
 *  The casing never leans or spins (and never joins the eject) — this
 *  slight sideways pan, applied by PanningSleeve in DiscScene.tsx, is its
 *  ONLY motion. */
export const SLEEVE_PAN_MAX = 0.074;
/** Sleeve pan chase constant: trails the disc's lean by ~80 ms for depth. */
export const SLEEVE_PAN_TC = 0.2;

/* ------------------------------------------------------------------ *
 * Phone tilt steering: the device orientation sensor writes the same
 * target everyone else writes — lean and spin only, nothing else.
 * ------------------------------------------------------------------ */
/** Low-pass time constant on the raw sensor deltas (tremor smoothing). */
const SENSOR_LP = 0.1;
/** Dead zone (deg) so hand tremor doesn't jitter the lean or spin. */
const SENSOR_DEAD = 1;
/** Phone tilt (deg) mapped to the full 35° lean. */
const SENSOR_SPAN = 30;
/** Sensor blends back in over this long after a drag release. */
const SENSOR_BLEND = 0.3;
/** Spin steering easing time constant. */
const SENSOR_SPIN_EASE = 0.5;
/** Spin speed floor (× constant) near the direction-crossing zero point. */
const SPIN_EPS = 0.06;
/** Gentle gain on the drag's spin steering: the spin ramps up sooner
 *  during a drag (still always within [constant, 2× constant]). */
const DRAG_SPIN_GAIN = 1.4;
const SENSOR_SPAN_RAD = THREE.MathUtils.degToRad(SENSOR_SPAN);

/* ------------------------------------------------------------------ *
 * Hidden easter egg: two qualifying taps (each < TAP_DUR ms, moved < 
 * TAP_MOVE px, neither a drag) within TAP_DT of each other trigger a
 * ~1.2 s effect — one rainbow band sweeping the holographic base edge
 * to edge over ~0.9 s, and a spin burst up to the 2× cap in ~0.2 s that
 * eases back to the constant over ~1 s. No hint, no label, no sound.
 * ------------------------------------------------------------------ */
const FLASH_T = 0.9;
const BURST_RISE = 0.2;
const BURST_TOTAL = 1.2;
const TAP_DT = 300;
const TAP_DUR = 200;
const TAP_MOVE = 10;

/** Shared easter-egg state: the trigger writes it, both frame loops read. */
const egg = {
  /** performance-seconds the flash sweep started (−∞ = never). */
  flashStart: -1e9,
  /** performance-seconds the spin burst started (−∞ = never). Kept
   *  running untouched across a mid-effect re-tap, so the speed never
   *  jumps once on its way back to the constant. */
  burstStart: -1e9,
  /** Re-tap mid-sweep: fade the band out first, then restart it cleanly. */
  rearm: false,
  /** Spin magnitude the burst rises from: the CURRENT speed at burst
   *  start, so it never starts with a jump. */
  mStart: SPIN_SPEED,
  /** Burst direction: the spin never reverses during the effect. */
  dirSign: 1 as 1 | -1,
  /** 0..1 sweep progress + smoothed flash gain for the shader. */
  progress: 0,
  gain: 0,
  /** Sweep axis, unit, in the disc's own (spinning) frame — follows lean. */
  dir: { x: 1, y: 0 },
};

/** Shared pan state: the Disc loop only WRITES the target here (from the
 *  lean — on mobile that lean is the device's rotation sensor; on desktop
 *  the drag), and PanningSleeve in DiscScene chases it with the same exp
 *  curve. The sleeve itself never leans or lifts. */
export const sleevePan = { x: 0, target: 0 };

/** Burst magnitude at burst-time `bt`, rising from mStart to the cap in
 *  ~0.2 s, then easing back to the constant speed over ~1 s. */
const burstMag = (bt: number, mStart: number) => {
  if (bt < BURST_RISE) {
    const s = THREE.MathUtils.smoothstep(bt / BURST_RISE, 0, 1);
    return mStart + (SPIN_CAP - mStart) * s;
  }
  const s = THREE.MathUtils.smoothstep((bt - BURST_RISE) / (BURST_TOTAL - BURST_RISE), 0, 1);
  return SPIN_CAP + (SPIN_SPEED - SPIN_CAP) * s;
};

/** Wrap an angle difference into (-180, 180]. */
const wrapDeg = (d: number) => {
  let r = d % 360;
  if (r > 180) r -= 360;
  else if (r <= -180) r += 360;
  return r;
};

/** 1° dead zone: values inside never steer; outside, the zone is removed. */
const deadZone = (v: number) =>
  Math.abs(v) <= SENSOR_DEAD ? 0 : Math.sign(v) * (Math.abs(v) - SENSOR_DEAD);

/**
 * Module-level sensor store shared by the listeners and the render loop —
 * the sensor writes only the lean/spin targets, like every other input;
 * it never moves anything else in the scene.
 */
const tiltSensor = {
  /** `deviceorientation` listener attached (permission-gated on iOS). */
  listening: false,
  /** Latest raw gamma (x) / beta (y), degrees. */
  raw: { x: 0, y: 0 },
  /** Calibrated neutral pose: however the phone was held at the first
   *  reading (and after each screen-orientation change) is face-on. */
  base: null as { x: number; y: number } | null,
  /** Re-capture the neutral pose at the next reading. */
  recalibrate: true,
  /** Low-passed deltas from the neutral pose, degrees. */
  filt: { x: 0, y: 0 },
  /** Saw at least one real reading with non-null angles. */
  has: false,
};

const sensorSample = (e: DeviceOrientationEvent) => {
  if (e.gamma == null || e.beta == null) return;
  tiltSensor.raw.x = e.gamma;
  tiltSensor.raw.y = e.beta;
  if (tiltSensor.recalibrate || !tiltSensor.base) {
    tiltSensor.base = { x: e.gamma, y: e.beta };
    tiltSensor.filt.x = 0;
    tiltSensor.filt.y = 0;
    tiltSensor.recalibrate = false;
  }
  tiltSensor.has = true;
};

/** Start (once) sampling the orientation sensor. Android needs no
 *  permission; iOS is attached only after a granted permission prompt. */
const sensorStart = () => {
  if (tiltSensor.listening) return;
  tiltSensor.listening = true;
  window.addEventListener("deviceorientation", sensorSample);
};

/**
 * Consume one frame of sensor data: low-pass the wrapped deltas, rotate
 * them into screen space using the screen orientation angle, apply the
 * dead zone, and map 30° of phone tilt to the full 35° lean with the
 * same 2D clamp as the drag rules. Writes the lean target (rad) into
 * `out` and returns the lateral steer in [-1, 1] (right-tilt positive),
 * or null when no sensor data is available.
 */
const sensorTargetScratch = new THREE.Vector2();
const sensorRead = (dt: number, out: THREE.Vector2) => {
  const s = tiltSensor;
  if (!s.has || !s.base) return null;
  const k = 1 - Math.exp(-dt / SENSOR_LP);
  const dx = wrapDeg(s.raw.x - s.base.x);
  const dy = wrapDeg(s.raw.y - s.base.y);
  s.filt.x += (dx - s.filt.x) * k;
  s.filt.y += (dy - s.filt.y) * k;

  // device deltas → screen space, using the screen orientation angle
  // (0/90/180/270 or window.orientation on older iOS) — swapped axes in
  // landscape come out of the same 2D rotation
  const angDeg =
    (typeof screen !== "undefined" ? screen.orientation?.angle : null) ??
    (window as unknown as { orientation?: number }).orientation ??
    0;
  const a = (angDeg * Math.PI) / 180;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const sx = deadZone(s.filt.x * ca + s.filt.y * sa);
  const sy = deadZone(-s.filt.x * sa + s.filt.y * ca);

  // ~30° of phone tilt == the full 35° lean; identical 2D clamp
  const gain = LEAN_LIMIT / SENSOR_SPAN_RAD;
  out.set(THREE.MathUtils.degToRad(sx) * gain, -THREE.MathUtils.degToRad(sy) * gain);
  const len = out.length();
  if (len > LEAN_LIMIT) out.multiplyScalar(LEAN_LIMIT / len);

  return { steer: THREE.MathUtils.clamp(sx / SENSOR_SPAN, -1, 1) };
};

/* Scratch objects: reused every frame — nothing allocated in the render loop. */
const rotAxis = new THREE.Vector3();
const tiltQuat = new THREE.Quaternion();
const spinQuat = new THREE.Quaternion();
const worldQuat = new THREE.Quaternion();
const worldNormal = new THREE.Vector3();
const worldPos = new THREE.Vector3();
const camDir = new THREE.Vector3();

/**
 * Rebuild the lean group's orientation from the lean vector ONLY (no
 * spin): a fresh axis-angle quaternion (lean.x = world-Y rotation,
 * lean.y = world-X rotation, |lean| radians of lean away from the
 * camera). The disc's own spin is composed on the child group after
 * this — the sleeve never spins, and both tilt together as one object.
 * Normalizes the result; never touches rotation.x/y/z and never wraps.
 */
const composeLean = (target: THREE.Object3D, lean: THREE.Vector2) => {
  const len = Math.hypot(lean.x, lean.y);
  if (len > 1e-9) {
    rotAxis.set(lean.y / len, lean.x / len, 0);
    tiltQuat.setFromAxisAngle(rotAxis, len);
  } else {
    tiltQuat.identity();
  }
  target.quaternion.copy(tiltQuat);
};

const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

/**
 * Kick off the eye-ink decode the instant this module is imported — before
 * the 3D scene finishes initializing. ImageBitmapLoader runs fetch +
 * createImageBitmap off the main thread; the texture object is created once
 * here and reused for the lifetime of the session. Fails soft: if the
 * decode or fetch dies, the disc renders its holographic base only.
 */
const eyeBitmap = new THREE.ImageBitmapLoader()
  .setOptions({ imageOrientation: "flipY", colorSpaceConversion: "none" })
  .loadAsync(eyeInkUrl)
  .then((bitmap) => new THREE.Texture(bitmap))
  .catch(() => null);

/**
 * The printed eye — the source image's own ink layer (scripts/
 * extract-eye.mjs: thresholded black off the lavender ground, halftone dots
 * as alpha, 4096px, hole centred), planar-mapped via the ring geometry's
 * 0–1 UVs. Settings per spec: mipmaps (generated once on the single upload),
 * max anisotropy, LinearMipmapLinear filtering, sRGB so dots don't moiré.
 */
function DiscFace() {
  const gl = useThree((s) => s.gl);
  const ringGeo = useMemo(() => new THREE.RingGeometry(HOLE_R, 1, 256, 2), []);
  const fading = useRef(false);

  const material = useMemo(() => {
    // one material for the disc's whole life; a 1×1 transparent placeholder
    // keeps the ink sampler valid from frame one, so the scene renders
    // immediately instead of waiting on the decode
    const placeholder = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    placeholder.needsUpdate = true;
    return new THREE.ShaderMaterial({
      vertexShader: discVertex,
      fragmentShader: discFragment,
      uniforms: {
        uEye: { value: placeholder },
        uTime: { value: 0 },
        uInkFade: { value: 0 },
        uBase: { value: new THREE.Color("#cdbfdc") },
        uFlash: { value: -1 },
        uFlashGain: { value: 0 },
        uFlashDir: { value: new THREE.Vector2(1, 0) },
      },
    });
  }, []);

  // swap in the decoded bitmap when it lands; start the ~300 ms fade
  useEffect(() => {
    let disposed = false;
    eyeBitmap.then((tex) => {
      if (disposed || !tex) return;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.generateMipmaps = true;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.anisotropy = gl.capabilities.getMaxAnisotropy();
      tex.needsUpdate = true;
      material.uniforms.uEye.value = tex;
      fading.current = true;
    });
    return () => {
      disposed = true;
    };
  }, [gl, material]);

  useFrame((_state, rawDt) => {
    material.uniforms.uTime.value = _state.clock.elapsedTime;
    if (fading.current && material.uniforms.uInkFade.value < 1) {
      material.uniforms.uInkFade.value = Math.min(
        1,
        material.uniforms.uInkFade.value + Math.min(rawDt, 0.05) / 0.32
      );
    }
    // easter-egg flash uniforms, straight off the shared egg state
    material.uniforms.uFlash.value = egg.progress;
    material.uniforms.uFlashGain.value = egg.gain;
    (material.uniforms.uFlashDir.value as THREE.Vector2).set(egg.dir.x, egg.dir.y);
  });

  useEffect(() => {
    return () => {
      material.dispose();
      ringGeo.dispose();
    };
  }, [material, ringGeo]);

  return (
    <mesh
      geometry={ringGeo}
      material={material}
      position={[0, 0, 0.017]}
      scale={DISC_R}
    />
  );
}

/**
 * Wire up the tilt sensor for this page. Android/desktop attach outright;
 * iOS gates the sensor behind a permission prompt that only counts as
 * valid inside a click or touchend handler — so a silent tap-catcher
 * (no visible text; the OS prompt is the only UI) asks on the first tap.
 * Denied or unavailable → pointer/touch drag remains the steering input
 * (no sensor = the same single tilt system, just input-driven).
 * A screen-orientation change re-zeros the calibrated neutral pose.
 */
function useTiltSensor() {
  useEffect(() => {
    interface DOEAllowingPermission {
      requestPermission?: () => Promise<"granted" | "denied">;
    }
    const DOE = window.DeviceOrientationEvent as unknown as
      | DOEAllowingPermission
      | undefined;
    if (!DOE) return; // no orientation sensor anywhere — drag-only fallback

    const onOrientChange = () => {
      tiltSensor.recalibrate = true; // re-zero on screen rotation
    };

    if (typeof DOE.requestPermission !== "function") {
      // Android (and everything else): no permission gate.
      sensorStart();
    } else {
      // iOS: catch the first click/touchend anywhere — silent, no text.
      const stopTap = () => {
        window.removeEventListener("click", tryRequest);
        window.removeEventListener("touchend", tryRequest);
      };
      const tryRequest = () => {
        DOE.requestPermission
          ?.()
          .then((res) => {
            if (res === "granted") sensorStart();
            // denied → touch drag stays the steering input
          })
          .catch(() => {})
          .finally(stopTap); // asked once; never re-prompt
      };
      window.addEventListener("click", tryRequest);
      window.addEventListener("touchend", tryRequest);
      return () => stopTap();
    }

    window.addEventListener("orientationchange", onOrientChange);
    screen.orientation?.addEventListener("change", onOrientChange);
    return () => {
      window.removeEventListener("orientationchange", onOrientChange);
      screen.orientation?.removeEventListener("change", onOrientChange);
    };
  }, []);
}

/**
 * Hidden double-tap detector — Pointer Events only, no device branching:
 * two quick pointerup events within TAP_DT (300 ms), each press shorter
 * than TAP_DUR (200 ms), each moving less than TAP_MOVE (10 px), and
 * neither a drag (a drag kills the chain). The first tap still does its
 * normal job (e.g. the iOS sensor permission request comes from its own
 * independent click/touchend listener) — the double tap only adds the
 * effect on top. Retriggering mid-effect restarts the flash smoothly.
 */
function useEasterEgg(spinSpeed: React.RefObject<number>) {
  const gl = useThree((s) => s.gl);
  useEffect(() => {
    // deaden the browser's own double-tap zoom & selection so nothing
    // zooms or highlights while the egg is being discovered on the canvas
    const el = gl.domElement;
    el.style.touchAction = "none";
    el.style.userSelect = "none";
    el.style.setProperty("-webkit-user-select", "none");
    el.style.setProperty("-webkit-tap-highlight-color", "transparent");

    const press = { seen: false, t: 0, x: 0, y: 0 };
    let lastUp = -Infinity;

    const trigger = () => {
      const nowS = performance.now() / 1000;
      const fp = (nowS - egg.flashStart) / FLASH_T;
      // mid-sweep re-tap: re-arm — the band fades out first, then the
      // sweep restarts from its edge; never a visible pop
      egg.rearm = fp >= 0 && fp <= 1;
      if (!egg.rearm) egg.flashStart = nowS;
      // the burst only (re)starts when it is NOT already running, rising
      // from the CURRENT speed — never a jump, never a reversal
      const bt = nowS - egg.burstStart;
      if (bt < 0 || bt >= BURST_TOTAL) {
        egg.burstStart = nowS;
        egg.mStart = Math.max(Math.abs(spinSpeed.current), SPIN_EPS * SPIN_SPEED);
        egg.dirSign = spinSpeed.current < 0 ? -1 : 1;
      }
    };

    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return; // primary button / touch / pen tip only
      press.seen = true;
      press.t = performance.now();
      press.x = e.clientX;
      press.y = e.clientY;
    };
    const onUp = (e: PointerEvent) => {
      if (!press.seen) return;
      press.seen = false;
      const t = performance.now();
      const dur = t - press.t;
      const dist = Math.hypot(e.clientX - press.x, e.clientY - press.y);
      const isTap = dur < TAP_DUR && dist < TAP_MOVE;
      if (!isTap) {
        lastUp = -Infinity; // anything that counts as a drag never triggers
        return;
      }
      if (t - lastUp < TAP_DT) {
        trigger();
        lastUp = -Infinity; // consumed pair; a third tap starts a new chain
      } else {
        lastUp = t; // first tap: armed, waiting for its partner
      }
    };
    const onCancel = () => {
      press.seen = false;
      lastUp = -Infinity;
    };

    window.addEventListener("pointerdown", onDown);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    };
  }, [gl, spinSpeed]);
}

export function Disc() {
  const gl = useThree((s) => s.gl);
  useTiltSensor();

  const hubGeo = useMemo(
    () => new THREE.RingGeometry(HOLE_R * DISC_R + 0.004, 0.3 * DISC_R, 96, 1),
    []
  );
  const reverseGeo = useMemo(() => new THREE.RingGeometry(HOLE_R, 1, 256, 2), []);

  useEffect(() => {
    gl.domElement.style.cursor = "auto";
    return () => {
      hubGeo.dispose();
      reverseGeo.dispose();
      gl.domElement.style.cursor = "auto";
    };
  }, [gl, hubGeo, reverseGeo]);

  /** Eject/return lift — the casing stays put and sees nothing of it;
   *  the disc alone rises out of it and settles back in. */
  const outerRef = useRef<THREE.Group>(null);
  /** Lean group: the disc's own lean — the casing never leans with it. */
  const leanRef = useRef<THREE.Group>(null);
  /** Disc group: its ONLY independent motion is the spin, around its
   *  own center axis. */
  const rotRef = useRef<THREE.Group>(null);

  /** Tilt as a 2D lean vector (rad): x → world-Y rotation, y → world-X
   *  rotation; |lean| is the lean away from the camera, hard-clamped to 35°
   *  AFTER smoothing, every frame. */
  const lean = useRef(new THREE.Vector2(0, 0));
  /** WHERE every input wants the lean to be. Handlers only write this. */
  const leanTarget = useRef(new THREE.Vector2(0, 0));
  /** Release drift velocity (rad/s) — keeps pushing the TARGET the way
   *  the finger or cursor was moving, fades to zero, lean then holds. */
  const driftVel = useRef(new THREE.Vector2(0, 0));
  /** Disc/lean and spin rate refs — the casing's motion lives elsewhere. */
  /** Sensor influence 0..1: zero while dragging, ramps in over ~0.3 s. */
  const sensorWeight = useRef(0);
  /** Actual signed spin speed (rad/s): + counter-clockwise from the
   *  camera, − clockwise. spinAngle accumulates unbounded — never wrapped. */
  const spinSpeed = useRef(SPIN_SPEED);
  /** Spin-speed target — inputs write it, the loop chases it smoothly. */
  const spinTarget = useRef(SPIN_SPEED);
  /** Spin target while a drag steers (written by the move handler). */
  const dragSpinTarget = useRef(SPIN_SPEED);
  const spinAngle = useRef(0);
  /** Spin carry: keeps the release direction, eases magnitude to constant. */
  const spinCarry = useRef({ active: false, sign: 1, m0: SPIN_SPEED, t: 0 });

  const drag = useRef({
    active: false,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    lastT: 0,
    upPx: 0,
    vx: 0,
    vy: 0,
  });
  const eject = useRef({ phase: 0 as 0 | 1 | 2 | 3, t: 0, y: 0, z: 0, vy: 0 });

  useEasterEgg(spinSpeed);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = drag.current;
      if (!d.active) return;
      const now = performance.now();
      const dt = Math.max(4, now - d.lastT) / 1000;
      d.upPx = Math.max(d.upPx, d.startY - e.clientY);
      // smoothed cursor velocity (viewport fractions per second)
      const ivx = (e.clientX - d.lastX) / window.innerWidth / dt;
      const ivy = (e.clientY - d.lastY) / window.innerHeight / dt;
      d.vx = d.vx * 0.55 + ivx * 0.45;
      d.vy = d.vy * 0.55 + ivy * 0.45;

      // TILT target: absolute lean from the cursor's distance to the drag
      // start, clamped to 35° total. This only WRITES the target — the
      // render loop does all moving.
      const sx = (e.clientX - d.startX) / window.innerWidth;
      const sy = (e.clientY - d.startY) / window.innerHeight;
      leanTarget.current.set(sx * LEAN_GAIN, sy * LEAN_GAIN);
      const tLen = leanTarget.current.length();
      if (tLen > LEAN_LIMIT) leanTarget.current.multiplyScalar(LEAN_LIMIT / tLen);

      // SPIN target follows the horizontal cursor motion (right =
      // clockwise); magnitude stays within [constant, 2× constant]. Also
      // only a target — same curve for mouse, touch and pen.
      if (Math.abs(d.vx) > 0.05) {
        const dir = d.vx > 0 ? -1 : 1; // +Z spin reads counter-clockwise
        dragSpinTarget.current =
          dir * Math.min(Math.max(Math.abs(d.vx) * DRAG_SPIN_GAIN, SPIN_SPEED), SPIN_CAP);
      }

      d.lastX = e.clientX;
      d.lastY = e.clientY;
      d.lastT = now;
    };
    const onUp = () => {
      const d = drag.current;
      if (!d.active) return;
      d.active = false;
      if (eject.current.phase === 0) gl.domElement.style.cursor = "grab";

      // Release drift: the TARGET keeps moving the way the cursor was
      // moving, capped, then fades out — the smoothed lean follows it and
      // the disc holds whatever lean it ends on. It never snaps back to
      // face-on and never flips. Touch and pen get exactly this behaviour.
      driftVel.current.set(d.vx * LEAN_GAIN, d.vy * LEAN_GAIN);
      const vLen = driftVel.current.length();
      if (vLen > DRIFT_CAP) driftVel.current.multiplyScalar(DRIFT_CAP / vLen);

      // Spin keeps the release direction; its TARGET eases to the constant
      // speed over ~0.6 s, always ≥ constant, never stopping.
      spinCarry.current = {
        active: true,
        sign: spinSpeed.current < 0 ? -1 : 1,
        m0: Math.min(Math.abs(spinSpeed.current), SPIN_CAP),
        t: 0,
      };

      const threshold = window.innerHeight * 0.11;
      if (d.upPx > threshold || d.vy < -0.52) {
        eject.current.phase = 1;
        eject.current.t = 0;
        eject.current.y = 0;
        eject.current.z = 0;
        eject.current.vy = 0;
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    window.addEventListener("blur", onUp);
    // capture lost (released outside the page, or cancelled) = normal release
    gl.domElement.addEventListener("lostpointercapture", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("blur", onUp);
      gl.domElement.removeEventListener("lostpointercapture", onUp);
    };
  }, [gl]);

  const onPointerDown = (e: ThreeEvent<PointerEvent>) => {
    if (eject.current.phase !== 0) return;
    e.stopPropagation();
    spinCarry.current.active = false; // a new grab takes over the spin steer
    driftVel.current.set(0, 0);
    // drag steering re-arms from the actual spin: keep direction, never
    // below the constant, never above the cap
    dragSpinTarget.current =
      (spinSpeed.current >= 0 ? 1 : -1) *
      Math.min(Math.max(Math.abs(spinSpeed.current), SPIN_SPEED), SPIN_CAP);
    spinTarget.current = dragSpinTarget.current;
    try {
      // capture the pointer so leaving the window / releasing outside the
      // page still ends the drag exactly like a normal release
      gl.domElement.setPointerCapture(e.pointerId);
    } catch {
      /* capture unsupported — the window listeners still handle release */
    }
    const now = performance.now();
    drag.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      lastT: now,
      upPx: 0,
      vx: 0,
      vy: 0,
    };
    gl.domElement.style.cursor = "grabbing";
  };

  useFrame((state, rawDt) => {
    // ignore any frame whose delta time tops 1/30 s
    if (!(rawDt > 0 && rawDt <= 1 / 30)) return;
    const dt = rawDt;
    const d = drag.current;
    const ej = eject.current;

    // one exp chase for everything input-driven — frame-rate independent,
    // critically damped (no overshoot), so uneven input rates can never
    // produce stepping or jitter
    const kTilt = 1 - Math.exp(-dt / TILT_TC);
    const kSpin = 1 - Math.exp(-dt / SPIN_TC);
    const nowS = performance.now() / 1000;

    // --- phone tilt: consume the sensor -----------------------------------
    // A finger drag takes over from the sensor while dragging; the sensor
    // blends back in over ~0.3 s after release. It never moves anything
    // but the lean and spin targets.
    if (d.active) {
      sensorWeight.current = 0;
    } else {
      sensorWeight.current = Math.min(1, sensorWeight.current + dt / SENSOR_BLEND);
    }
    const w = sensorWeight.current;
    const sensor = w > 0 ? sensorRead(dt, sensorTargetScratch) : null;

    // --- lean: the loop is the only mover ----------------------------------
    if (!d.active) {
      // release drift pushes the TARGET along the way the pointer was
      // moving, with a soft bumper easing outward travel near the 35° limit
      const v = driftVel.current;
      if (v.lengthSq() > 1e-12) {
        const T = leanTarget.current;
        const TL = T.length();
        const start = LEAN_LIMIT * (1 - LEAN_BUMPER);
        let sxx = v.x * dt;
        let syy = v.y * dt;
        if (TL > start) {
          const ux = T.x / TL;
          const uy = T.y / TL;
          const outward = v.x * ux + v.y * uy;
          if (outward > 0) {
            const ramp = THREE.MathUtils.smoothstep(TL, start, LEAN_LIMIT);
            sxx -= ux * outward * dt * ramp;
            syy -= uy * outward * dt * ramp;
          }
        }
        T.set(T.x + sxx, T.y + syy);
        const nLen = T.length();
        if (nLen > LEAN_LIMIT) T.multiplyScalar(LEAN_LIMIT / nLen);
        const damp = Math.exp(-DRIFT_DECAY * dt);
        v.x *= damp;
        v.y *= damp;
        if (v.lengthSq() < 1e-12) v.set(0, 0);
      }
      // sensor magnetism: the TARGET eases toward wherever the phone tilts,
      // influence growing with the blend-in weight over ~0.3 s
      if (sensor && w > 0) {
        leanTarget.current.lerp(sensorTargetScratch, w);
      }
    }
    // critically damped chase toward the target
    lean.current.x += (leanTarget.current.x - lean.current.x) * kTilt;
    lean.current.y += (leanTarget.current.y - lean.current.y) * kTilt;

    // clamp AFTER smoothing: total lean ≤ 35°, never per-axis
    const LNow = lean.current.length();
    if (LNow > LEAN_LIMIT) lean.current.multiplyScalar(LEAN_LIMIT / LNow);
    if (!Number.isFinite(lean.current.x) || !Number.isFinite(lean.current.y))
      lean.current.set(0, 0);

    // --- sleeve pan target --------------------------------------------
    // The casing stays level — its ONLY motion is this slight sideways
    // pan, ≤~2% of its width, in the direction of the lean. On mobile the
    // lean comes from the device's rotation sensor; on desktop, the drag.
    // PanningSleeve in DiscScene.tsx chases this target with the same exp
    // curve, lagging the disc by ~80 ms for depth.
    sleevePan.target =
      Math.max(-1, Math.min(1, lean.current.x / LEAN_LIMIT)) * SLEEVE_PAN_MAX;

    // --- the easter egg's flash bookkeeping --------------------------------
    // raw sweep progress + smoothed gain, shared with DiscFace's uniforms;
    // a mid-sweep re-tap re-arms: the band fades out (~0.1 s), then the
    // sweep restarts from the edge — no pop — while the spin burst runs
    // on untouched, so its speed never jumps either
    if (egg.rearm && egg.gain < 0.08) {
      egg.rearm = false;
      egg.flashStart = nowS;
    }
    egg.progress = (nowS - egg.flashStart) / FLASH_T;
    const gainTarget =
      !egg.rearm && egg.progress >= 0 && egg.progress <= 1 ? 1 : 0;
    egg.gain += (gainTarget - egg.gain) * (1 - Math.exp(-dt / 0.1));
    // sweep axis follows the current lean, expressed in the disc's own
    // (spinning) frame so the band tracks the tilt, not the texture spin
    {
      const L = lean.current.length();
      if (L > 1e-6) {
        const cs = Math.cos(spinAngle.current);
        const sn = Math.sin(spinAngle.current);
        egg.dir.x = (lean.current.x * cs + lean.current.y * sn) / L;
        egg.dir.y = (-lean.current.x * sn + lean.current.y * cs) / L;
      }
    }

    // --- spin: pick the current target --------------------------------------
    let tgt: number;
    if (d.active) {
      // a drag owns the spin steer while it lasts
      tgt = dragSpinTarget.current;
    } else {
      const bt = nowS - egg.burstStart;
      if (bt >= 0 && bt < BURST_TOTAL) {
        // easter-egg burst: to the 2× cap in ~0.2 s, ease back over ~1 s;
        // never stops, never exceeds the cap, never reverses
        tgt = egg.dirSign * burstMag(bt, egg.mStart);
      } else {
        tgt = spinTarget.current;
        if (spinCarry.current.active) {
          const c = spinCarry.current;
          c.t = Math.min(c.t + dt, SPIN_SETTLE);
          const s = c.t / SPIN_SETTLE;
          const ease = s * s * (3 - 2 * s); // smoothstep
          tgt = c.sign * (c.m0 + (SPIN_SPEED - c.m0) * ease);
          if (c.t >= SPIN_SETTLE) {
            c.active = false;
          }
        }
        if (sensor) {
          // tilt-steered spin: tilting right eases toward clockwise, left
          // toward counter-clockwise; level eases back to the constant
          // speed. Capped at 2× either way, with a small floor at the
          // crossing so the spin never rests.
          const lateral = 1 - 3 * sensor.steer; // level → +1 (constant, CCW)
          const sign = lateral < 0 ? -1 : 1;
          const st = THREE.MathUtils.clamp(
            sign * Math.max(Math.abs(lateral), SPIN_EPS) * SPIN_SPEED,
            -SPIN_CAP,
            SPIN_CAP
          );
          tgt += (st - tgt) * (1 - Math.exp(-dt / SENSOR_SPIN_EASE)) * w;
        }
      }
    }
    spinTarget.current = tgt;

    // the actual spin speed chases the target through the same exp curve —
    // a burst or re-trigger can change fast, but never step
    spinSpeed.current += (tgt - spinSpeed.current) * kSpin;
    // clamp AFTER smoothing: never past 2× constant, either direction,
    // and never fully at rest (tiny floor at the sign crossing)
    spinSpeed.current = THREE.MathUtils.clamp(spinSpeed.current, -SPIN_CAP, SPIN_CAP);
    const sFloor = SPIN_EPS * SPIN_SPEED;
    if (Math.abs(spinSpeed.current) < sFloor)
      spinSpeed.current = (spinSpeed.current >= 0 ? 1 : -1) * sFloor;
    spinAngle.current += spinSpeed.current * dt;
    if (ej.phase === 2) spinAngle.current += 0.35 * dt; // eject flourish (unchanged)
    if (!Number.isFinite(spinAngle.current)) spinAngle.current = 0;

    if (ej.phase === 1) {
      ej.t += dt / 0.55;
      const k = easeOutCubic(Math.min(ej.t, 1));
      ej.y = EJECT_Y * k;
      ej.z = EJECT_Z * k;
      if (ej.t >= 1) {
        ej.phase = 2;
        ej.t = 0;
      }
    } else if (ej.phase === 2) {
      ej.t += dt;
      ej.y = EJECT_Y + Math.sin(ej.t * 3.4) * 0.05;
      if (ej.t > 0.55) ej.phase = 3;
    } else if (ej.phase === 3) {
      const k = 52;
      const c = 7.0;
      ej.vy += (-k * ej.y - c * ej.vy) * dt;
      ej.y += ej.vy * dt;
      ej.z *= Math.exp(-7 * dt);
      if (Math.abs(ej.y) < 0.015 && Math.abs(ej.vy) < 0.25) {
        ej.y = 0;
        ej.z = 0;
        ej.vy = 0;
        ej.phase = 0;
      }
    }

    if (outerRef.current) {
      outerRef.current.position.y = ej.y;
      outerRef.current.position.z = ej.z;
    }
    if (leanRef.current) {
      // build the shared lean fresh each frame: sleeve and disc as one
      composeLean(leanRef.current, lean.current);
      if (rotRef.current) {
        // the disc's own leaf: spin only, always around its center axis
        spinQuat.setFromAxisAngle(Z_AXIS, spinAngle.current);
        rotRef.current.quaternion.copy(spinQuat);
      }

      // safety net: if the front normal somehow ends up more than 35° from
      // the camera, pull the lean back to the limit before rendering
      leanRef.current.getWorldQuaternion(worldQuat);
      worldNormal.set(0, 0, 1).applyQuaternion(worldQuat);
      leanRef.current.getWorldPosition(worldPos);
      camDir.copy(state.camera.position).sub(worldPos).normalize();
      const dev = worldNormal.angleTo(camDir);
      if (Number.isFinite(dev) && dev > LEAN_LIMIT) {
        lean.current.multiplyScalar(LEAN_LIMIT / dev);
        composeLean(leanRef.current, lean.current);
      }
    }
  });

  return (
    <group ref={outerRef}>
      <group ref={leanRef}>
        <group
          ref={rotRef}
          onPointerDown={onPointerDown}
          onPointerOver={() => {
            if (!drag.current.active) gl.domElement.style.cursor = "grab";
          }}
          onPointerOut={() => {
            if (!drag.current.active) gl.domElement.style.cursor = "auto";
          }}
        >
          {/* printed holographic face — renders immediately, ink fades in when decoded */}
          <DiscFace />
          {/* silver reverse */}
          <mesh geometry={reverseGeo} position={[0, 0, -0.017]} scale={DISC_R}>
            <meshStandardMaterial
              color="#b6b0a4"
              metalness={0.95}
              roughness={0.3}
              side={THREE.DoubleSide}
              envMapIntensity={1.1}
            />
          </mesh>
          {/* outer + inner edge walls (the physical bevel) */}
          <mesh position={[0, 0, 0]}>
            <cylinderGeometry args={[DISC_R, DISC_R, 0.036, 128, 1, true]} />
            <meshStandardMaterial
              color="#b9b3a7"
              metalness={1}
              roughness={0.24}
              side={THREE.DoubleSide}
              envMapIntensity={1.4}
            />
          </mesh>
          <mesh position={[0, 0, 0]}>
            <cylinderGeometry
              args={[HOLE_R * DISC_R, HOLE_R * DISC_R, 0.036, 64, 1, true]}
            />
            <meshStandardMaterial
              color="#b9b3a7"
              metalness={1}
              roughness={0.24}
              side={THREE.DoubleSide}
              envMapIntensity={1.4}
            />
          </mesh>
          {/* raised clear hub ring */}
          <mesh geometry={hubGeo} position={[0, 0, 0.022]}>
            <meshPhysicalMaterial
              transmission={0.92}
              thickness={0.12}
              roughness={0.06}
              ior={1.5}
              clearcoat={1}
              clearcoatRoughness={0.15}
              color="#eef0f4"
              attenuationColor="#dcd2e8"
              attenuationDistance={1.4}
              envMapIntensity={1.2}
            />
          </mesh>
        </group>
      </group>
    </group>
  );
}
