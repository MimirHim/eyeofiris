import { useEffect, useMemo, useRef, type ReactNode } from "react";
import {
  Canvas,
  events as defaultPointerEvents,
  useFrame,
  useThree,
} from "@react-three/fiber";
import { Environment, Lightformer } from "@react-three/drei";
import * as THREE from "three";
import { Backdrop, Dust } from "./Atmosphere";
import { Disc, SLEEVE_PAN_TC, sleevePan } from "./Disc";
import { Sleeve } from "./Sleeve";
import eyeInkUrl from "../../assets/eye-ink-4096.png";

/**
 * Pointer-event manager with a null guard on `connect`.
 *
 * fiber 9.7 wires events from an async `root.configure()` continuation: it
 * awaits configuration, then calls `events.connect(divRef.current)`. If the
 * <Canvas> unmounts in that gap (route change, an error boundary swapping the
 * page out) the wrapper div is already detached, the ref is null, and the
 * stock manager calls `target.addEventListener` on it without checking —
 * "Cannot read properties of null (reading 'addEventListener')", thrown from
 * outside React so no boundary can catch it.
 *
 * Its own `disconnect` is null-guarded, and skipping a null target is safe: the
 * next connect() disconnects and re-attaches every handler from scratch.
 */
function guardedPointerEvents(
  store: Parameters<typeof defaultPointerEvents>[0],
) {
  const manager = defaultPointerEvents(store);
  const connect = manager.connect;
  return {
    ...manager,
    connect: (target: HTMLElement | null) => {
      if (!target) return;
      connect?.(target);
    },
  };
}

/** Payload-compile every scene shader before the first visible frame. */
function SceneCompiler() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  useEffect(() => {
    gl.compile(scene, camera);
  }, [gl, scene, camera]);
  return null;
}

/** Pointer parallax (mouse/finger), gentle idle wobble, responsive scale.
 *  Phone tilt deliberately does NOT drive this layer: the device rotation
 *  sensor steers the disc itself (Disc.tsx), and the casing's only motion
 *  is the slight pan it inherits from that lean via PanningSleeve. */
function Rig({ children }: { children: ReactNode }) {
  const outer = useRef<THREE.Group>(null);
  const inner = useRef<THREE.Group>(null);
  const target = useRef({ rx: 0, ry: 0, px: 0, py: 0 });
  const viewport = useThree((s) => s.viewport);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const nx = e.clientX / window.innerWidth - 0.5;
      const ny = e.clientY / window.innerHeight - 0.5;
      target.current = {
        rx: ny * 0.16,
        ry: -nx * 0.22,
        px: -nx * 0.28,
        py: ny * 0.18,
      };
    };
    window.addEventListener("pointermove", onMove);
    return () => {
      window.removeEventListener("pointermove", onMove);
    };
  }, []);

  useFrame((state, rawDt) => {
    const dt = Math.min(rawDt, 0.05);
    const g = outer.current;
    const w = inner.current;
    if (!g || !w) return;
    const k = 1 - Math.exp(-3.2 * dt);
    g.rotation.x += (target.current.rx - g.rotation.x) * k;
    g.rotation.y += (target.current.ry - g.rotation.y) * k;
    g.position.x += (target.current.px - g.position.x) * k;
    g.position.y += (target.current.py - g.position.y) * k;
    const s = Math.min(1, viewport.width / 4.9);
    g.scale.setScalar(THREE.MathUtils.lerp(g.scale.x, s, k));

    const t = state.clock.elapsedTime;
    w.rotation.x = Math.sin(t * 0.32) * 0.045;
    w.rotation.z = -0.1 + Math.sin(t * 0.21) * 0.022;
    w.position.y = Math.sin(t * 0.5) * 0.05;
  });

  return (
    <group ref={outer}>
      <group ref={inner}>{children}</group>
    </group>
  );
}

/** The casing stays level and never spins — its ONLY motion is a slight
 *  sideways pan (≤~2% of its width, in the lean's direction), lagging the
 *  disc ~80 ms for depth. The pan target lives in Disc.tsx's shared store;
 *  on mobile the lean that feeds it is the device's rotation sensor. */
function PanningSleeve() {
  const g = useRef<THREE.Group>(null);
  useFrame((_state, rawDt) => {
    const dt = Math.min(rawDt, 0.05);
    const k = 1 - Math.exp(-dt / SLEEVE_PAN_TC);
    sleevePan.x += (sleevePan.target - sleevePan.x) * k;
    if (g.current) g.current.position.x = sleevePan.x;
  });
  return (
    <group ref={g}>
      <Sleeve />
    </group>
  );
}

/**
 * Some preview/embedding environments deny the GPU path outright; asking for
 * a "high-performance" context there aborts creation with "Error creating
 * WebGL context". Probe for support first and degrade to a static plate if
 * the canvas can't be made — never a blank screen or a thrown error.
 */
function webglSupported() {
  try {
    const probe = document.createElement("canvas");
    return !!(probe.getContext("webgl2") ?? probe.getContext("webgl"));
  } catch {
    return false;
  }
}

/**
 * Static fallback: the same lavender card with the real extracted ink layer
 * as the disc face (no shader, no render loop). Replaces the 3D plate when
 * the GL context is unavailable, so the page still reads as designed.
 */
function StaticPlate() {
  return (
    <div
      className="absolute inset-0 flex items-center justify-center"
      style={{ background: "#c5b5d9" }}
    >
      <style>{`@keyframes plate-drift { from { transform: rotate(-2deg);} to { transform: rotate(2deg);} }`}</style>
      <div
        className="relative aspect-square w-[min(72vmin,600px)] overflow-hidden rounded-full"
        style={{
          background: "linear-gradient(135deg, #e9d7f4 0%, #d5c3ea 55%, #b9a8d6 100%)",
          boxShadow:
            "inset 0 0 70px rgba(255,255,255,0.55), inset 0 -30px 60px rgba(90,60,120,0.18), 0 45px 90px rgba(58,42,80,0.28)",
          animation: "plate-drift 7s ease-in-out infinite alternate",
        }}
      >
        <img
          src={eyeInkUrl}
          alt="Holographic eye disc"
          className="absolute inset-0 h-full w-full object-cover"
          style={{ opacity: 0.92 }}
        />
        <div
          className="absolute inset-0"
          style={{
            background:
              "radial-gradient(1.2px 1.2px at 18% 12%, rgba(255,255,255,0.9), transparent 100%), radial-gradient(circle at 30% 22%, rgba(255,255,255,0.35), transparent 45%)",
          }}
        />
      </div>
    </div>
  );
}

export function DiscScene() {
  const supported = useMemo(webglSupported, []);
  if (!supported) return <StaticPlate />;

  return (
    <Canvas
      dpr={[1, 2]} // capped at min(devicePixelRatio, 2)
      gl={{ antialias: true, alpha: false }}
      events={guardedPointerEvents}
      camera={{ position: [0, 0.1, 7.6], fov: 32 }}
      onCreated={({ gl }) => gl.setClearColor("#c5b5d9")}
    >
      <SceneCompiler />
      <Rig>
        <Backdrop />
        <Dust count={130} />
        <group position={[0, 0.12, 0]}>
          {/* the casing mounts beside the disc, level and separate: it
              never leans or lifts with it — it only pans slightly */}
          <PanningSleeve />
          <Disc />
        </group>
      </Rig>

      <ambientLight intensity={0.55} color="#f6ecdc" />
      <directionalLight position={[2.6, 4.2, 3.4]} intensity={1.5} color="#fff3e0" />
      <directionalLight position={[-4, 1.6, -2.6]} intensity={1.05} color="#d8c6ff" />
      <directionalLight position={[-2.4, -1.6, 2.6]} intensity={0.35} color="#ffdcb4" />

      <Environment resolution={256} frames={1}>
        <color attach="background" args={["#241d1a"]} />
        <Lightformer intensity={2.4} position={[0, 5, -3]} scale={[7, 2.4, 1]} color="#fff3de" />
        <Lightformer
          intensity={1.5}
          position={[-5, 1, 2]}
          rotation-y={Math.PI / 2}
          scale={[5, 1.4, 1]}
          color="#e6d6ff"
        />
        <Lightformer
          intensity={1.1}
          position={[5, -1, 1.5]}
          rotation-y={-Math.PI / 2}
          scale={[4, 1, 1]}
          color="#ffe6c4"
        />
        <Lightformer
          intensity={0.8}
          position={[0, -4, 2]}
          rotation-x={Math.PI / 2}
          scale={[6, 1, 1]}
          color="#cabce2"
        />
      </Environment>
    </Canvas>
  );
}
