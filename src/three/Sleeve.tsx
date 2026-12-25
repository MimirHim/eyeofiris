import { useEffect, useMemo } from "react";
import { RoundedBox } from "@react-three/drei";
import { createSoftShadowTexture, createStickerTexture } from "./textures";

export function Sleeve() {
  const stickerTex = useMemo(() => createStickerTexture(), []);
  const shadowTex = useMemo(() => createSoftShadowTexture(), []);

  useEffect(() => {
    return () => {
      stickerTex.dispose();
      shadowTex.dispose();
    };
  }, [stickerTex, shadowTex]);

  return (
    <group>
      {/* faint drop shadow cast onto the backdrop */}
      <mesh position={[0.42, -0.52, -0.8]} renderOrder={-1}>
        <planeGeometry args={[6.4, 6.4]} />
        <meshBasicMaterial
          map={shadowTex}
          transparent
          depthWrite={false}
          opacity={0.5}
          color="#5a4433"
          toneMapped={false}
        />
      </mesh>

      {/* rounded glass card — pale pink-lavender sleeve, glossy and
          semi-transparent; pink cast in the highlights and rim reflections */}
      <RoundedBox args={[3.7, 3.7, 0.16]} radius={0.34} smoothness={6} position={[0, 0, -0.17]}>
        <meshPhysicalMaterial
          transmission={1}
          thickness={0.28}
          roughness={0.13}
          ior={1.48}
          color="#EED9F5"
          attenuationColor="#f0c9ef"
          attenuationDistance={1.9}
          clearcoat={1}
          clearcoatRoughness={0.28}
          envMapIntensity={1.15}
          specularIntensity={1}
          specularColor="#ffd9f4"
        />
      </RoundedBox>

      {/* parental advisory decal, flat on the glass */}
      <mesh position={[1.15, 1.16, -0.086]} rotation={[0, 0, -0.13]}>
        <planeGeometry args={[0.62, 0.31]} />
        <meshBasicMaterial map={stickerTex} transparent toneMapped={false} />
      </mesh>
    </group>
  );
}
