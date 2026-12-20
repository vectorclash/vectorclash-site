import { forwardRef, useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { STAGES, coreFraction, stageV } from '../stars/telescopes';

// The halo a bright light carries: the telescope's photo star, as the hero's
// stars are drawn (StarField.jsx), but always the nearest stage, every layer
// in: the spikes at full length, the halo that is the telescope's own mirror,
// the ripple and the rings. The lights are the brightest stars in the sky, so
// they are the ones that show all of it.
//
// A billboard at the light's centre, scaled with its parents as a sprite is,
// tinted to the light. Additive and unfogged; depth-tested, so a light that
// has orbited behind the cluster does not glow through it.

const LAST = STAGES - 1;

// The star's core as a share of its half-size, at that stage. The halo is
// sized from it, so the core lands on the light's sphere.
export const HALO_CORE = coreFraction(stageV(LAST));

const VERTEX = /* glsl */ `
  uniform float uBody;   // the star's body, in the light's own units
  uniform float uReach;  // how far the stage reaches, in half-sizes
  varying vec2 vP;
  void main() {
    vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    // Scaled with the groups it sits in, as three's sprites are.
    float scale = length(modelViewMatrix[0].xyz);
    vP = position.xy * uReach;
    mv.xy += vP * uBody * scale * 0.5;
    gl_Position = projectionMatrix * mv;
  }
`;

const FRAGMENT = /* glsl */ `
  precision highp sampler2DArray;
  uniform sampler2DArray uAtlas;
  uniform float uReach, uOpacity;
  uniform vec3 uColor;
  varying vec2 vP;
  void main() {
    vec2 q = vP / uReach;
    float a = texture(uAtlas, vec3(vec2(q.x, -q.y) * 0.5 + 0.5, ${LAST.toFixed(1)})).r * uOpacity;
    if (a < 0.003) discard;
    gl_FragColor = vec4(uColor, a);
    #include <colorspace_fragment>
  }
`;

const QUAD = new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3);
const geometry = new THREE.BufferGeometry();
geometry.setAttribute('position', QUAD);
geometry.setIndex([0, 1, 2, 0, 2, 3]);

// `body`: the star's size across, in the light's units. The ref is the
// material, whose `color` the light writes each frame.
const StarHalo = forwardRef(function StarHalo({ atlas, body, color, opacity = 0.85 }, ref) {
  const material = useMemo(() => {
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uAtlas: { value: atlas.tex },
        uReach: { value: atlas.reach[LAST] },
        uBody: { value: body },
        uOpacity: { value: opacity },
        uColor: { value: new THREE.Color().copy(color) },
      },
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    // As a sprite material's: the light copies its colour in here.
    mat.color = mat.uniforms.uColor.value;
    return mat;
    // Built once per atlas: body and opacity are fixed for a light's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atlas]);

  useEffect(() => () => material.dispose(), [material]);

  // Positions come from the shader, so three's bounds would cull it wrongly.
  return (
    <mesh geometry={geometry} frustumCulled={false}>
      <primitive object={material} attach="material" ref={ref} />
    </mesh>
  );
});

export default StarHalo;
