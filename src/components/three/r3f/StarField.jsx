import { useRef, useEffect, useMemo } from 'react';
import * as THREE from 'three';
import gsap from 'gsap';
import tinycolor from 'tinycolor2';
import { STAGES, V0, V1 } from '../stars/telescopes';

// One field of the hero's stars, drawn as Orrery draws its sky: every star is
// an instanced quad showing the telescope's photo star (stars/telescopes.js) at
// the stage its size on screen calls for. Far off it is a small solid star
// with the telescope's points; nearer, its spikes lengthen, and the nearest
// carry the halo, the ripple along the spikes and the rings.
//
// The field itself moves as the sprite fields it replaces did: the same
// scatter, the same slow breathing on each axis, the same turn, the same
// fade in and the same retiring.

// The photo star's body, as a share of the old sprite's square. Orrery draws
// it at 0.6 of this same sprite, but there the sprite's whole glow was what
// showed; here the far stars are what fill the sky, and at 0.6 each came out
// twice the width of the sprite's disc and solid where it was faint, so the
// hero went from a haze of dots to a field of stars. At this size a far star
// is about as wide as that disc.
const BODY = 0.32;

// Each field comes up in a tint of its own: two or three hues spun round
// the wheel from the site's lime, running out from the star's centre, as the
// old sprite's radial gradient did. The gradient spanned the old sprite's
// whole square, so it reaches 1 / BODY of the star's half-size, and anything
// past that (the spikes' far reach) holds its last hue.
function fieldTint() {
  const count = 2 + Math.round(Math.random());
  const hues = Array.from({ length: count }, () => {
    const { r, g, b } = tinycolor('#CCFF00').spin(Math.round(Math.random() * 360)).toRgb();
    // Unconverted, as the canvas sprite's texels were: that is the colour the
    // hero has always shown.
    return new THREE.Vector3(r / 255, g / 255, b / 255);
  });
  while (hues.length < 3) hues.push(hues[hues.length - 1].clone());
  return { hues, count };
}

const VERTEX = /* glsl */ `
  #define STAGES ${STAGES}
  uniform float uSize;            // the old point size: share of frame height x 2 x distance
  uniform float uDetail;          // stages as if the star were this many times nearer
  uniform float uReach[STAGES];   // how far each stage reaches, in half-sizes
  attribute vec3 aPos;
  varying vec2 vP;
  varying vec2 vStage;            // stage, blend to the next
  varying vec2 vK;                // 1 / reach of the stage and the next
  void main() {
    vec4 mv = modelViewMatrix * vec4(aPos, 1.0);
    float d = -mv.z;
    if (d < 0.05 || uSize <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
    // How tall the star looks, as a share of the frame's height, picks its
    // stage, brought nearer by uDetail.
    float v = ${BODY.toFixed(2)} * uSize * uDetail / (2.0 * d);
    float f = clamp(log2(v / ${V0.toFixed(5)}) / ${Math.log2(V1 / V0).toFixed(5)}, 0.0, 1.0) * ${(STAGES - 1).toFixed(1)};
    int i = int(min(floor(f), ${(STAGES - 2).toFixed(1)}));
    vec2 r = vec2(uReach[i], uReach[i + 1]);
    vP = position.xy * max(r.x, r.y);
    vStage = vec2(float(i), f - float(i));
    vK = 1.0 / r;
    // The body's size in view space, square on screen whatever the aspect.
    float body = ${BODY.toFixed(2)} * uSize / projectionMatrix[1][1];
    mv.xy += vP * body * 0.5;
    gl_Position = projectionMatrix * mv;
  }
`;

const FRAGMENT = /* glsl */ `
  precision highp sampler2DArray;
  uniform sampler2DArray uAtlas;
  uniform float uOpacity, uTintCount;
  uniform vec3 uTint[3];
  varying vec2 vP;
  varying vec2 vStage;
  varying vec2 vK;
  float stage(float i, float k) {
    vec2 q = vP * k;
    return texture(uAtlas, vec3(vec2(q.x, -q.y) * 0.5 + 0.5, i)).r * step(max(abs(q.x), abs(q.y)), 1.0);
  }
  vec3 tint(float t) {
    float x = clamp(t * uTintCount, 0.0, uTintCount - 1.0);
    return mix(mix(uTint[0], uTint[1], clamp(x, 0.0, 1.0)), uTint[2], clamp(x - 1.0, 0.0, 1.0));
  }
  void main() {
    float i = floor(vStage.x + 0.5);
    float a = mix(stage(i, vK.x), stage(i + 1.0, vK.y), vStage.y) * uOpacity;
    if (a < 0.003) discard;
    gl_FragColor = vec4(tint(length(vP) * ${BODY.toFixed(2)}), a);
    #include <colorspace_fragment>
  }
`;

// One quad, shared by every field.
const QUAD = new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3);

// How long a field takes to leave, and to come back if the governor changes its
// mind. Leaving is the quicker of the two: a field on its way out is being
// removed because the device is struggling, and drawing it for another second
// and a half to be polite about it defeats the point.
const RETIRE_DURATION = 0.9;
const REVIVE_DURATION = 1.4;

export default function StarField({
  particleNum = 500,
  atlas,
  size = 1,
  // How much nearer than it is the star's stage is picked for: above 1, a
  // star shows its spikes, halo and rings from farther off, at the same size.
  detail = 1,
  opacity = 0.4,
  containerSize = { x: 200, y: 250, z: 200 },
  retiring = false,
  onRetired,
}) {
  const meshRef = useRef();

  // Kept in a ref so the fade effect does not need it as a dependency: callers
  // pass a closure over the entry id, which is a fresh function every render,
  // and re-running the effect would restart the fade from wherever it had got
  // to on every parent render.
  const retiredRef = useRef(onRetired);
  retiredRef.current = onRetired;

  const geometry = useMemo(() => {
    const positions = new Float32Array(particleNum * 3);
    for (let p = 0; p < particleNum; p++) {
      positions[p * 3] = -containerSize.x + Math.random() * (containerSize.x * 2);
      positions[p * 3 + 1] = -containerSize.y + Math.random() * (containerSize.y * 2);
      // Bias Z distribution toward negative values (in front of camera at z=130)
      // Using power distribution to cluster more particles closer to camera
      const zRandom = Math.pow(Math.random(), 1.5); // Bias toward 0
      positions[p * 3 + 2] = -containerSize.z + zRandom * (containerSize.z * 2);
    }
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', QUAD);
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    geo.setAttribute('aPos', new THREE.InstancedBufferAttribute(positions, 3));
    geo.instanceCount = particleNum;
    return geo;
  }, [particleNum, containerSize]);

  // The atlas is shared by every field and outlives them all: only the
  // material is this field's to dispose.
  const material = useMemo(() => {
    const { hues, count } = fieldTint();
    return new THREE.ShaderMaterial({
      uniforms: {
        uAtlas: { value: atlas.tex },
        uReach: { value: atlas.reach },
        uSize: { value: size },
        uDetail: { value: detail },
        uOpacity: { value: opacity },
        uTint: { value: hues },
        uTintCount: { value: count },
      },
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    // Built once per field: size and opacity are tweened from here on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atlas]);

  // What the tweens move: the two uniforms, under the names the sprite
  // material gave them.
  const look = useMemo(() => {
    const u = material.uniforms;
    return {
      get size() { return u.uSize.value; },
      set size(x) { u.uSize.value = x; },
      get opacity() { return u.uOpacity.value; },
      set opacity(x) { u.uOpacity.value = x; },
    };
  }, [material]);

  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => material.dispose(), [material]);

  useEffect(() => {
    const mesh = meshRef.current;
    if (!mesh) return undefined;

    // Initial fade-in animation
    gsap.from(look, {
      duration: 2,
      opacity: 0,
      size: 0,
      ease: 'quad.inOut',
      delay: 0.5,
    });

    // Scale animations on each axis
    const scaleXTween = gsap.to(mesh.scale, {
      duration: 30 + Math.random() * 20,
      x: 1 + Math.random() * 2,
      yoyo: true,
      repeat: -1,
      ease: 'back.inOut',
    });

    const scaleYTween = gsap.to(mesh.scale, {
      duration: 30 + Math.random() * 20,
      y: 1 + Math.random() * 2,
      yoyo: true,
      repeat: -1,
      ease: 'back.inOut',
    });

    const scaleZTween = gsap.to(mesh.scale, {
      duration: 30 + Math.random() * 20,
      z: 1 + Math.random() * 2,
      yoyo: true,
      repeat: -1,
      ease: 'back.inOut',
    });

    // Rotation animation
    const rotationTween = gsap.to(mesh.rotation, {
      duration: 100,
      y: -Math.PI * 2,
      repeat: -1,
      ease: 'none',
    });

    return () => {
      gsap.killTweensOf(look);
      scaleXTween.kill();
      scaleYTween.kill();
      scaleZTween.kill();
      rotationTween.kill();
    };
  }, [look]);

  // Fading, rather than unmounting, is the whole reason this prop exists: see
  // useRetiringCount. The parent keeps the field mounted until onRetired fires.
  const settled = useRef(false);

  useEffect(() => {
    // Mount arrives here with retiring false, which is not a revival -- the
    // intro tween above is already handling that frame.
    if (!retiring && !settled.current) return undefined;
    settled.current = true;

    // Takes the intro tween with it if the field is retired before it has
    // finished arriving, which is common: the governor's first verdict can land
    // while the later fields are still fading in.
    gsap.killTweensOf(look);

    const tween = gsap.to(look, {
      duration: retiring ? RETIRE_DURATION : REVIVE_DURATION,
      opacity: retiring ? 0 : opacity,
      size: retiring ? 0 : size,
      ease: retiring ? 'quad.in' : 'quad.out',
      onComplete: () => {
        if (retiring) retiredRef.current?.();
      },
    });

    return () => tween.kill();
  }, [retiring, opacity, size, look]);

  // Positions come from the shader, so three's bounds would cull it wrongly.
  return <mesh ref={meshRef} geometry={geometry} material={material} frustumCulled={false} />;
}
