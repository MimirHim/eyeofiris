import { DiscScene } from "@/three/DiscScene";

export default function Landing() {
  return (
    <div className="fixed inset-0 overflow-hidden select-none bg-[#c5b5d9]">
      {/* 3D plate */}
      <div className="sepia-wash absolute inset-0">
        <DiscScene />
      </div>

      {/* texture, above everything */}
      <div className="vignette-overlay absolute inset-0 z-20" />
      <div className="grain-overlay absolute inset-0 z-20" />
    </div>
  );
}
