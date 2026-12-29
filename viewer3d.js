import * as THREE from './vendor/three.module.js';

const rootEl = document.getElementById('viewer-root');
const canvas = document.getElementById('card-canvas');
const closeBtn = document.getElementById('close-btn');
const switchBtn = document.getElementById('switch-btn');
const topbarEl = rootEl?.querySelector('.viewer-topbar');
const hudEl = document.getElementById('card-hud');
const hudTitle = document.getElementById('hud-title');

let renderer;
let scene;
let camera;
let cardGroup;
let hitMeshes = [];
let animatedShaders = [];
let animFrameId = null;
let isVisible = false;
let activeCardFrame = null;

// Rotation state (radians) with framerate-independent inertia (rad/s)
let rotY = 0;
let rotX = 0;
let velY = 0;
let velX = 0;
let lastMoveTime = 0;
let targetRotY = null;
let targetRotX = null;

// Entrance shimmer animation state
let entranceProgress = 1;

// Active card load & texture disposal tracking
let activeLoadSeq = 0;
let activeLoadedTextures = [];

// Pointer drag / double-tap state
let isPointerDown = false;
let startedOnCard = false;
let hasDragged = false;
let lastPointerX = 0;
let lastPointerY = 0;
let downPointerX = 0;
let downPointerY = 0;
let lastTapTime = 0;
let lastTapX = 0;
let lastTapY = 0;

const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();

const MAX_TILT_X = THREE.MathUtils.degToRad(78);

function createRoundedRectShape(width, height, radius) {
  const x = -width / 2;
  const y = -height / 2;
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  const shape = new THREE.Shape();
  if (r <= 0.0001) {
    shape.moveTo(x, y);
    shape.lineTo(x + width, y);
    shape.lineTo(x + width, y + height);
    shape.lineTo(x, y + height);
    shape.closePath();
    return shape;
  }
  shape.moveTo(x + r, y);
  shape.lineTo(x + width - r, y);
  shape.quadraticCurveTo(x + width, y, x + width, y + r);
  shape.lineTo(x + width, y + height - r);
  shape.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  shape.lineTo(x + r, y + height);
  shape.quadraticCurveTo(x, y + height, x, y + height - r);
  shape.lineTo(x, y + r);
  shape.quadraticCurveTo(x, y, x + r, y);
  return shape;
}

function createRectHolePath(cx, cy, width, height, radius = 0.015) {
  const x = cx - width / 2;
  const y = cy - height / 2;
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  const hole = new THREE.Path();
  if (r <= 0.0001) {
    hole.moveTo(x, y);
    hole.lineTo(x, y + height);
    hole.lineTo(x + width, y + height);
    hole.lineTo(x + width, y);
    hole.closePath();
    return hole;
  }
  hole.moveTo(x + r, y);
  hole.quadraticCurveTo(x, y, x, y + r);
  hole.lineTo(x, y + height - r);
  hole.quadraticCurveTo(x, y + height, x + r, y + height);
  hole.lineTo(x + width - r, y + height);
  hole.quadraticCurveTo(x + width, y + height, x + width, y + height - r);
  hole.lineTo(x + width, y + r);
  hole.quadraticCurveTo(x + width, y, x + width - r, y);
  hole.closePath();
  return hole;
}

function normalizeShapeUVs(geometry, width, height) {
  const pos = geometry.attributes.position;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const px = pos.getX(i);
    const py = pos.getY(i);
    uv[i * 2] = (px + width / 2) / width;
    uv[i * 2 + 1] = (py + height / 2) / height;
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

// Authentic Panini Silver Prizm (正银折) liquid mirror-chrome + embossed dot diffraction shader
function createSilverPrizmFrontMaterial(frontTex, foilMaskTex, shaderCfg = {}) {
  const holoIntensity = shaderCfg.holoIntensity ?? 0.94;
  const specularIntensity = shaderCfg.specularIntensity ?? 0.88;
  const rainbowScale = shaderCfg.rainbowScale ?? 1.25;

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uFrontMap: { value: frontTex },
      uFoilMask: { value: foilMaskTex },
      uHoloIntensity: { value: holoIntensity },
      uSpecularIntensity: { value: specularIntensity },
      uRainbowScale: { value: rainbowScale },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vUv = uv;
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPosition.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uFrontMap;
      uniform sampler2D uFoilMask;
      uniform float uHoloIntensity;
      uniform float uSpecularIntensity;
      uniform float uRainbowScale;
      uniform float uTime;

      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      // Vivid authentic Panini Silver Prizm optical diffraction spectrum
      // (electric green -> gold -> crimson-orange -> magenta -> royal blue -> bright cyan)
      vec3 prizmSpectrum(float t) {
        vec3 a = vec3(0.50, 0.50, 0.52);
        vec3 b = vec3(0.50, 0.50, 0.48);
        vec3 c = vec3(1.0, 1.0, 1.0);
        vec3 d = vec3(0.00, 0.33, 0.67);
        vec3 col = clamp(a + b * cos(6.2831853 * (c * t + d)), 0.0, 1.0);
        // Push chroma cleanly without clipping into muddy white
        float luma = dot(col, vec3(0.299, 0.587, 0.114));
        return clamp(mix(vec3(luma), col, 1.38), 0.0, 1.0);
      }

      void main() {
        vec4 texSample = texture2D(uFrontMap, vUv, -0.75);
        vec3 baseColor = texSample.rgb;
        vec3 maskSample = texture2D(uFoilMask, vUv).rgb;
        float chromeMask = maskSample.r;     // 1.0 on pure silver chrome wings, 4 inner beams, PRIZM shield, name
        float subtleFoil = maskSample.g;     // 0.3-0.42 on dark diamond mesh & crimson pipes (0.0 on player!)
        float dotRelief  = maskSample.b;     // 1.0 on embossed Prizm silver dot matrices

        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);

        vec3 L1 = normalize(vec3(-0.46, 0.58, 0.86));
        vec3 L2 = normalize(vec3(0.66, -0.24, 0.72));
        vec3 L3 = normalize(vec3(0.12, 0.84, 0.54));

        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        float ndotl1 = max(dot(N, L1), 0.0);
        float ndotl2 = max(dot(N, L2), 0.0);

        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);
        vec3 H3 = normalize(L3 + V);

        // Crisp neutral studio illumination preserving exact player & mirror-silver values
        float diffuse = 0.78 + 0.18 * ndotl1 + 0.06 * ndotl2;
        vec3 litColor = baseColor * diffuse;

        vec3 R = reflect(-V, N);
        float tiltAngle = 1.0 - ndotv;
        float tiltDrive = R.x * 1.15 - R.y * 0.78 + tiltAngle * 1.10;

        // Smooth, wide, liquid Silver Prizm diffraction rainbow sweeping diagonally across mirror chrome
        float diagCoord = vUv.x * 0.82 + vUv.y * 0.64;
        float phaseMain = diagCoord * uRainbowScale + tiltDrive * 1.35 + 0.18;
        float phaseCross = (vUv.x * 0.42 - vUv.y * 0.72) * uRainbowScale + tiltDrive * 1.65 + 0.52;
        vec3 rainbow = mix(prizmSpectrum(phaseMain), prizmSpectrum(phaseCross), 0.22);

        // Smooth sweeping liquid-chrome reflection bands (wide + crisp secondary band)
        float band1 = exp(-pow((fract(diagCoord * 0.62 + tiltDrive * 0.58 + 0.25) - 0.5) * 3.2, 2.0));
        float band2 = exp(-pow((fract(diagCoord * 0.62 + tiltDrive * 0.58 + 0.76) - 0.5) * 4.4, 2.0)) * 0.68;
        float specL1 = pow(max(dot(N, H1), 0.0), 6.0);
        float specL2 = pow(max(dot(N, H2), 0.0), 7.5);
        float fresnel = pow(1.0 - ndotv, 2.4);

        // Head-on: clean symmetric mirror-silver with subtle, authentic prismatic edge shimmer;
        // Tilted: explodes into vivid liquid full-spectrum Silver Prizm rainbow fire!
        float tiltRamp = smoothstep(0.015, 0.34, tiltAngle);
        float sweepEnergy = clamp(0.24 + 0.62 * band1 + 0.42 * band2 + 0.32 * specL1 + 0.22 * specL2 + 0.36 * fresnel, 0.0, 1.35);

        // 1) Pure Silver Chrome Diffraction (outer wings, 4 inner beams, PRIZM shield, SCOTTIE BARNES letters)
        float chromeStrength = chromeMask * uHoloIntensity * sweepEnergy * (0.28 + 0.72 * tiltRamp);
        // Physically tinted metallic refraction: multiplies silver albedo by vivid spectrum + luminous rainbow sheen
        vec3 chromeRefract = mix(
          litColor * (0.58 + 0.82 * rainbow),
          litColor * 0.48 + rainbow * 0.62,
          0.52
        );
        vec3 color = mix(litColor, chromeRefract, clamp(chromeStrength * 0.88, 0.0, 0.90));

        // 2) Embossed Prizm Silver Dot Sparkle Rings (like neon-green/gold/cyan dots in real Silver Prizm!)
        vec3 dotRainbow = prizmSpectrum(phaseMain + 0.22 + dotRelief * 0.14);
        float dotSparkle = dotRelief * (0.35 + 0.85 * band1 + 0.55 * specL1) * (0.35 + 0.65 * tiltRamp);
        color += mix(vec3(0.95, 0.98, 1.0), dotRainbow, 0.78) * dotSparkle * uHoloIntensity * 0.36;

        // 3) Subtle Metallic Foil Shimmer on Dark Diamond-Weave & Crimson Pipes (ZERO on Scottie Barnes!)
        float bgShimmer = subtleFoil * uHoloIntensity * (0.18 + 0.55 * band1 + 0.35 * specL1) * (0.22 + 0.78 * tiltRamp);
        color += mix(litColor * 0.6 + vec3(0.18), rainbow, 0.55) * bgShimmer * 0.30;

        // 4) Liquid Mirror-Chrome Specular Highlights on silver surfaces
        float chromeSpec = pow(max(dot(N, H1), 0.0), 22.0) * 0.68
                         + pow(max(dot(N, H2), 0.0), 18.0) * 0.42
                         + pow(max(dot(N, H3), 0.0), 30.0) * 0.34;
        color += mix(vec3(0.96, 0.98, 1.0), rainbow, 0.48) * chromeSpec * chromeMask * uSpecularIntensity * (0.35 + 0.65 * tiltRamp) * 0.62;

        // 5) Clean glossy Prizm card clearcoat reflection (white specular over whole card incl. player)
        float clearcoat = pow(max(dot(N, H1), 0.0), 72.0) * 0.26 + pow(max(dot(N, H3), 0.0), 88.0) * 0.14;
        color += vec3(0.98, 0.99, 1.0) * clearcoat * uSpecularIntensity;

        // 6) Crisp silver-prismatic grazing rim glow
        color += mix(vec3(0.86, 0.92, 1.0), rainbow, 0.52) * fresnel * (0.04 + 0.30 * chromeMask + 0.10 * subtleFoil);

        gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
      }
    `,
  });
  animatedShaders.push(mat);
  return mat;
}

// Authentic Panini Red Cracked Ice (红碎冰) Shattered Voronoi Facet Shader
function createRedCrackedIceFrontMaterial(frontTex, foilMaskTex, shaderCfg = {}) {
  const holoIntensity = shaderCfg.holoIntensity ?? 0.95;
  const specularIntensity = shaderCfg.specularIntensity ?? 0.92;
  const facetScale = shaderCfg.facetScale ?? 6.8;
  const rainbowScale = shaderCfg.rainbowScale ?? 1.1;

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uFrontMap: { value: frontTex },
      uFoilMask: { value: foilMaskTex },
      uHoloIntensity: { value: holoIntensity },
      uSpecularIntensity: { value: specularIntensity },
      uFacetScale: { value: facetScale },
      uRainbowScale: { value: rainbowScale },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      varying vec3 vWorldTangent;
      varying vec3 vWorldBitangent;

      void main() {
        vUv = uv;
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPosition.xyz;
        mat3 nMat = mat3(modelMatrix);
        vWorldNormal = normalize(nMat * normal);
        vWorldTangent = normalize(nMat * vec3(1.0, 0.0, 0.0));
        vWorldBitangent = normalize(nMat * vec3(0.0, 1.0, 0.0));
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uFrontMap;
      uniform sampler2D uFoilMask;
      uniform float uHoloIntensity;
      uniform float uSpecularIntensity;
      uniform float uFacetScale;
      uniform float uRainbowScale;
      uniform float uTime;

      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      varying vec3 vWorldTangent;
      varying vec3 vWorldBitangent;

      vec2 hash22(vec2 p) {
        p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
        return fract(sin(p) * 43758.5453);
      }

      // Cellular Voronoi returning (cellId.x, cellId.y, edgeDist)
      vec3 crackedIceCell(vec2 uv, float scale) {
        vec2 p = uv * vec2(scale, scale * 1.4);
        vec2 n = floor(p);
        vec2 f = fract(p);

        float md1 = 8.0;
        float md2 = 8.0;
        vec2 bestId = vec2(0.0);

        for (int j = -1; j <= 1; j++) {
          for (int i = -1; i <= 1; i++) {
            vec2 g = vec2(float(i), float(j));
            vec2 rnd = hash22(n + g);
            vec2 o = g + 0.12 + 0.76 * rnd - f;
            float d = dot(o, o);
            if (d < md1) {
              md2 = md1;
              md1 = d;
              bestId = n + g;
            } else if (d < md2) {
              md2 = d;
            }
          }
        }
        float edge = sqrt(md2) - sqrt(md1);
        return vec3(bestId, edge);
      }

      // Deep fiery crimson-ruby & golden-orange Cracked Ice spectrum (zero pale milky tones!)
      vec3 redIceSpectrum(float t) {
        vec3 deepRuby = vec3(1.0, 0.10, 0.08);
        vec3 fieryGold = vec3(1.0, 0.56, 0.12);
        vec3 prism = clamp(vec3(0.55, 0.25, 0.35) + vec3(0.45, 0.42, 0.50) * cos(6.2831853 * (t + vec3(0.0, 0.18, 0.58))), 0.0, 1.0);
        vec3 warm = mix(deepRuby, fieryGold, 0.5 + 0.5 * sin(t * 6.2831853));
        return mix(warm, prism, 0.32);
      }

      void main() {
        vec3 baseColor = texture2D(uFrontMap, vUv, -0.75).rgb;
        float foilMask = texture2D(uFoilMask, vUv).r;

        vec3 N = normalize(vWorldNormal);
        vec3 T = normalize(vWorldTangent);
        vec3 B = normalize(vWorldBitangent);
        vec3 V = normalize(cameraPosition - vWorldPos);

        vec3 L1 = normalize(vec3(-0.46, 0.60, 0.85));
        vec3 L2 = normalize(vec3(0.66, -0.22, 0.72));
        vec3 L3 = normalize(vec3(0.10, 0.85, 0.52));

        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        float fresnel = pow(1.0 - ndotv, 2.8);

        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);
        vec3 H3 = normalize(L3 + V);

        // Preserve 100% original rich blacks, deep red & natural skin tones head-on
        float ndotl1 = max(dot(N, L1), 0.0);
        float ndotl2 = max(dot(N, L2), 0.0);
        float diffuse = 0.70 + 0.24 * ndotl1 + 0.06 * ndotl2;
        vec3 litColor = baseColor * diffuse;

        // Layer 1 (large shattered ice shards) + Layer 2 (finer crystal sub-facets)
        vec3 cellA = crackedIceCell(vUv, uFacetScale);
        vec3 cellB = crackedIceCell(vUv * 1.35 + vec2(0.37, 0.19), uFacetScale * 1.45);

        vec2 rndA = hash22(cellA.xy + 11.7);
        vec2 rndB = hash22(cellB.xy + 53.3);

        vec2 tiltA = (rndA - 0.5) * 0.96;
        vec2 tiltB = (rndB - 0.5) * 0.78;
        vec3 facetNA = normalize(N + T * tiltA.x + B * tiltA.y);
        vec3 facetNB = normalize(N + T * tiltB.x + B * tiltB.y);

        // High-contrast crisp shard flashes ONLY where shard normals catch spotlights (no foggy veil!)
        float flashA = pow(max(dot(facetNA, H1), 0.0), 26.0) * 1.15
                     + pow(max(dot(facetNA, H2), 0.0), 22.0) * 0.85
                     + pow(max(dot(facetNA, H3), 0.0), 28.0) * 0.55;
        float flashB = pow(max(dot(facetNB, H1), 0.0), 32.0) * 0.75
                     + pow(max(dot(facetNB, H2), 0.0), 26.0) * 0.55;

        // Sharp crystalline edge glint ONLY on actively flashing shards when tilted
        float crackEdge = (1.0 - smoothstep(0.0, 0.042, cellA.z)) * 0.65;

        vec3 R = reflect(-V, facetNA);
        float shardPhase = rndA.x * 1.4 + (R.x * 0.9 - R.y * 0.65) * uRainbowScale + vUv.y * 0.45;
        vec3 shardColorA = redIceSpectrum(shardPhase);
        vec3 shardColorB = redIceSpectrum(rndB.y * 1.5 + R.x * 1.2 + 0.35);

        // Head-on: 0% fog, crystal-clear original photo! Tilted: vivid ruby/gold Cracked Ice fire!
        float tiltAngle = 1.0 - ndotv;
        float tiltBoost = smoothstep(0.02, 0.34, tiltAngle);
        float lum = dot(baseColor, vec3(0.299, 0.587, 0.114));
        float textProtect = 1.0 - 0.78 * smoothstep(0.70, 0.92, lum);

        // Pure additive metallic shard fire (never lifts unlit dark background pixels -> zero fog!)
        vec3 shardFire = (shardColorA * flashA + shardColorB * flashB * 0.68) * foilMask * uHoloIntensity * (0.12 + 0.88 * tiltBoost) * textProtect;
        vec3 edgeGlint = shardColorA * crackEdge * flashA * foilMask * uHoloIntensity * tiltBoost * textProtect * 0.55;

        vec3 color = litColor + shardFire * 0.72 + edgeGlint;

        // Crisp pinpoint ruby-gold specular spark on peak tilted crystal shards
        float hotSpark = pow(max(dot(facetNA, H1), 0.0), 64.0) * 0.75 + pow(max(dot(facetNB, H2), 0.0), 54.0) * 0.48;
        color += mix(vec3(1.0, 0.62, 0.36), vec3(1.0, 0.92, 0.85), 0.45) * hotSpark * foilMask * uSpecularIntensity * tiltBoost * textProtect * 0.58;

        // Tight opti-chrome gloss highlight weighted away from player face/body so Giannis never washes out white
        float clearcoat = pow(max(dot(N, H1), 0.0), 108.0) * 0.22 + pow(max(dot(N, H3), 0.0), 120.0) * 0.10;
        color += vec3(1.0, 0.95, 0.95) * clearcoat * uSpecularIntensity * tiltBoost * (0.10 + 0.90 * foilMask);

        // Rich ruby rim catchlight only at grazing angles on foil regions
        color += vec3(1.0, 0.16, 0.10) * fresnel * (0.02 + 0.28 * foilMask);

        gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
      }
    `,
  });
  animatedShaders.push(mat);
  return mat;
}

// Authentic non-refractor printed paperboard / satin cardstock shader (zero rainbow / zero foil)
function createBaseCardFrontMaterial(frontTex, shaderCfg = {}) {
  const gloss = shaderCfg.gloss ?? 0.14;

  return new THREE.ShaderMaterial({
    uniforms: {
      uFrontMap: { value: frontTex },
      uGloss: { value: gloss },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vUv = uv;
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPosition.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uFrontMap;
      uniform float uGloss;

      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vec3 baseColor = texture2D(uFrontMap, vUv, -0.75).rgb;
        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);

        vec3 L1 = normalize(vec3(-0.46, 0.58, 0.85));
        vec3 L2 = normalize(vec3(0.65, -0.24, 0.72));

        float ndotl1 = max(dot(N, L1), 0.0);
        float ndotl2 = max(dot(N, L2), 0.0);
        float ndotv = clamp(dot(N, V), 0.0, 1.0);

        vec3 H1 = normalize(L1 + V);

        // True-to-photo printed cardstock shading (zero color shift, zero haze, zero refraction)
        float diffuse = 0.74 + 0.22 * ndotl1 + 0.07 * ndotl2;
        vec3 color = baseColor * diffuse;

        // Subtle satin paper sheen only when angled into the light
        float tilt = smoothstep(0.04, 0.35, 1.0 - ndotv);
        float satinSpec = pow(max(dot(N, H1), 0.0), 42.0) * uGloss * (0.25 + 0.75 * tilt);
        float fresnel = pow(1.0 - ndotv, 3.6) * 0.05;
        color += vec3(0.98, 0.98, 1.0) * (satinSpec + fresnel);

        gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
      }
    `,
  });
}

// Authentic 2023-24 Panini Prizm Fractal vertical micro-grating holographic shimmer shader
function createFractalShimmerFrontMaterial(frontTex, foilMaskTex, shaderCfg = {}) {
  const holoIntensity = shaderCfg.holoIntensity ?? 0.94;
  const specularIntensity = shaderCfg.specularIntensity ?? 0.90;
  const gratingFreq = shaderCfg.gratingFreq ?? 145.0;
  const rainbowScale = shaderCfg.rainbowScale ?? 1.35;

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uFrontMap: { value: frontTex },
      uFoilMask: { value: foilMaskTex },
      uHoloIntensity: { value: holoIntensity },
      uSpecularIntensity: { value: specularIntensity },
      uGratingFreq: { value: gratingFreq },
      uRainbowScale: { value: rainbowScale },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vUv = uv;
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPosition.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uFrontMap;
      uniform sampler2D uFoilMask;
      uniform float uHoloIntensity;
      uniform float uSpecularIntensity;
      uniform float uGratingFreq;
      uniform float uRainbowScale;
      uniform float uTime;

      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      // Vivid electric Prizm rainbow diffraction spectrum (cyan, gold, magenta, emerald, electric blue)
      vec3 fractalSpectrum(float t) {
        vec3 a = vec3(0.52, 0.50, 0.54);
        vec3 b = vec3(0.48, 0.48, 0.46);
        vec3 c = vec3(1.0, 1.0, 1.0);
        vec3 d = vec3(0.05, 0.35, 0.68);
        return clamp(a + b * cos(6.2831853 * (c * t + d)), 0.0, 1.0);
      }

      void main() {
        vec3 baseColor = texture2D(uFrontMap, vUv, -0.75).rgb;
        float foilMask = texture2D(uFoilMask, vUv).r;

        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);

        vec3 L1 = normalize(vec3(-0.46, 0.60, 0.85));
        vec3 L2 = normalize(vec3(0.66, -0.22, 0.72));
        vec3 L3 = normalize(vec3(0.12, 0.85, 0.52));

        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        float fresnel = pow(1.0 - ndotv, 2.6);

        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);
        vec3 H3 = normalize(L3 + V);

        // Clean high-contrast base lighting (zero fog head-on, keeps Giannis & print razor sharp)
        float ndotl1 = max(dot(N, L1), 0.0);
        float ndotl2 = max(dot(N, L2), 0.0);
        float diffuse = 0.72 + 0.23 * ndotl1 + 0.06 * ndotl2;
        vec3 litColor = baseColor * diffuse;

        vec3 R = reflect(-V, N);
        float tiltAngle = 1.0 - ndotv;
        float tiltBoost = smoothstep(0.02, 0.32, tiltAngle);

        // Signature vertical holographic diffraction grating lines + fine vertical pixel-sparkle shimmer
        float colIndex = floor(vUv.x * uGratingFreq);
        float colPhase = hash21(vec2(colIndex, 3.7));
        float verticalRib = 0.5 + 0.5 * sin(vUv.x * uGratingFreq * 6.2831853 + R.x * 14.0);
        float fineSparkle = hash21(floor(vUv * vec2(uGratingFreq * 1.4, uGratingFreq * 2.4)));
        float sparklePeak = smoothstep(0.55, 0.98, fineSparkle);

        // Radial vortex modulation echoing the Fractal concentric rays
        vec2 centerVec = vUv - vec2(0.48, 0.45);
        float radialWave = 0.5 + 0.5 * sin(length(centerVec) * 26.0 - R.x * 5.0 + R.y * 4.0);

        // Gliding horizontal & diagonal holographic rainbow sweep across vertical ridges
        float specBand1 = pow(max(dot(N, H1), 0.0), 14.0) * 1.05 + pow(max(dot(N, H2), 0.0), 12.0) * 0.78;
        float sweepWave = pow(clamp(sin((vUv.x * 2.2 + vUv.y * 0.55 + R.x * 1.5 - R.y * 0.65) * 3.1415926) * 0.5 + 0.5, 0.0, 1.0), 3.0);

        float spectrumPhase = vUv.x * uRainbowScale + R.x * 1.45 - R.y * 0.55 + colPhase * 0.42;
        vec3 prismColor = fractalSpectrum(spectrumPhase);
        vec3 prismColor2 = fractalSpectrum(spectrumPhase + 0.28 + radialWave * 0.22);

        float lum = dot(baseColor, vec3(0.299, 0.587, 0.114));
        float textProtect = 1.0 - 0.68 * smoothstep(0.76, 0.94, lum);

        // Vertical micro-diffraction shimmer bursts as you rotate, ZERO haze when straight-on!
        float gratingEnergy = (0.35 + 0.65 * verticalRib) * (0.45 * sweepWave + 0.75 * specBand1 + 0.35 * radialWave * sweepWave);
        vec3 holoGlow = mix(prismColor, prismColor2, 0.45) * gratingEnergy * foilMask * uHoloIntensity * (0.08 + 0.92 * tiltBoost) * textProtect;

        // Crisp vertical glitter micro-pinpoints catching spotlights
        float glitterFire = sparklePeak * verticalRib * (pow(max(dot(N, H1), 0.0), 22.0) + pow(max(dot(N, H2), 0.0), 18.0) * 0.8 + sweepWave * 0.65);
        vec3 glitterRGB = mix(prismColor, vec3(1.0), 0.38) * glitterFire * foilMask * uSpecularIntensity * tiltBoost * textProtect * 0.85;

        vec3 color = litColor + holoGlow * 0.62 + glitterRGB;

        // Tight opti-chrome clearcoat weighted off player face/body
        float clearcoat = pow(max(dot(N, H1), 0.0), 96.0) * 0.22 + pow(max(dot(N, H3), 0.0), 110.0) * 0.12;
        color += vec3(0.96, 0.99, 1.0) * clearcoat * uSpecularIntensity * tiltBoost * (0.10 + 0.90 * foilMask);

        // Prismatic electric rim glint only at grazing angles on foil regions
        color += mix(vec3(0.55, 0.85, 1.0), prismColor, 0.6) * fresnel * (0.02 + 0.30 * foilMask);

        gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
      }
    `,
  });
  animatedShaders.push(mat);
  return mat;
}

// Authentic Topps Chrome Green Refractor shader (silky concentric chrome rainbow + emerald metallic rails)
function createGreenRefractorFrontMaterial(frontTex, foilMaskTex, shaderCfg = {}) {
  const holoIntensity = shaderCfg.holoIntensity ?? 0.90;
  const specularIntensity = shaderCfg.specularIntensity ?? 0.88;
  const rainbowScale = shaderCfg.rainbowScale ?? 1.25;

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uFrontMap: { value: frontTex },
      uFoilMask: { value: foilMaskTex },
      uHoloIntensity: { value: holoIntensity },
      uSpecularIntensity: { value: specularIntensity },
      uRainbowScale: { value: rainbowScale },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vUv = uv;
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPosition.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uFrontMap;
      uniform sampler2D uFoilMask;
      uniform float uHoloIntensity;
      uniform float uSpecularIntensity;
      uniform float uRainbowScale;
      uniform float uTime;

      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      vec3 chromeSpectrum(float t) {
        vec3 a = vec3(0.50, 0.56, 0.54);
        vec3 b = vec3(0.48, 0.44, 0.46);
        vec3 c = vec3(1.0, 1.0, 1.0);
        vec3 d = vec3(0.18, 0.45, 0.78);
        return clamp(a + b * cos(6.2831853 * (c * t + d)), 0.0, 1.0);
      }

      void main() {
        vec3 baseColor = texture2D(uFrontMap, vUv, -0.75).rgb;
        float foilMask = texture2D(uFoilMask, vUv).r;

        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);

        vec3 L1 = normalize(vec3(-0.46, 0.60, 0.85));
        vec3 L2 = normalize(vec3(0.66, -0.22, 0.72));
        vec3 L3 = normalize(vec3(0.10, 0.85, 0.52));

        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        float fresnel = pow(1.0 - ndotv, 2.6);

        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);
        vec3 H3 = normalize(L3 + V);

        // Zero-fog crisp studio lighting preserving authentic ink, skin tones, and emerald saturation
        float ndotl1 = max(dot(N, L1), 0.0);
        float ndotl2 = max(dot(N, L2), 0.0);
        float diffuse = 0.72 + 0.23 * ndotl1 + 0.06 * ndotl2;
        vec3 litColor = baseColor * diffuse;

        vec3 R = reflect(-V, N);
        float tiltAngle = 1.0 - ndotv;
        float tiltBoost = smoothstep(0.02, 0.34, tiltAngle);

        // Concentric Stratospheric refractor ring + classic Topps Chrome diagonal rainbow sweep
        vec2 ringDelta = (vUv - vec2(0.50, 0.53)) * vec2(1.0, 1.38);
        float ringDist = length(ringDelta);
        float diagCoord = vUv.x * 0.75 + vUv.y * 0.55;
        float phase = (diagCoord * 0.75 + ringDist * 0.95) * uRainbowScale + R.x * 1.25 - R.y * 0.72;
        vec3 rainbow = chromeSpectrum(phase);

        // Detect emerald-green border & swirls so they gleam rich metallic emerald-aqua instead of washing out
        float isEmerald = smoothstep(0.06, 0.28, baseColor.g - baseColor.r);
        vec3 emeraldTint = mix(rainbow, vec3(0.18, 1.0, 0.56), 0.58);
        vec3 refractColor = mix(rainbow, emeraldTint, isEmerald);

        // Smooth gliding Topps Chrome refractor bands (zero haze head-on!)
        float band1 = pow(clamp(sin((diagCoord * 1.85 + R.x * 1.45 - R.y * 0.75) * 3.1415926) * 0.5 + 0.5, 0.0, 1.0), 3.0);
        float specBand = pow(max(dot(N, H1), 0.0), 16.0) * 0.95 + pow(max(dot(N, H2), 0.0), 14.0) * 0.68;

        float lum = dot(baseColor, vec3(0.299, 0.587, 0.114));
        float whiteProtect = 1.0 - 0.65 * smoothstep(0.76, 0.94, lum);

        vec3 chromeGlow = refractColor * (0.48 * band1 + 0.72 * specBand) * foilMask * uHoloIntensity * (0.06 + 0.94 * tiltBoost) * whiteProtect;

        // Crisp liquid chrome specular sweep
        float chromeSpec = pow(max(dot(N, H1), 0.0), 36.0) * 0.65 + pow(max(dot(N, H2), 0.0), 28.0) * 0.42;
        vec3 specRGB = mix(vec3(0.95, 1.0, 0.97), refractColor, 0.48) * chromeSpec * foilMask * uSpecularIntensity * tiltBoost * whiteProtect;

        vec3 color = litColor + chromeGlow * 0.56 + specRGB * 0.72;

        // Tight chrome clearcoat weighted off player & autograph sticker
        float clearcoat = pow(max(dot(N, H1), 0.0), 96.0) * 0.22 + pow(max(dot(N, H3), 0.0), 110.0) * 0.12;
        color += vec3(0.96, 1.0, 0.98) * clearcoat * uSpecularIntensity * tiltBoost * (0.10 + 0.90 * foilMask);

        // Emerald-prismatic rim catchlight at grazing angles
        color += mix(vec3(0.28, 0.98, 0.62), rainbow, 0.42) * fresnel * (0.02 + 0.28 * foilMask);

        gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
      }
    `,
  });
  animatedShaders.push(mat);
  return mat;
}

// Authentic Panini Origins thick matte art-paper cardstock with stamped champagne-gold foil & on-card ink sheen
function createMatteGoldFoilFrontMaterial(frontTex, foilMaskTex, shaderCfg = {}) {
  const foilIntensity = shaderCfg.foilIntensity ?? 0.92;
  const inkGloss = shaderCfg.inkGloss ?? 0.28;
  const paperGloss = shaderCfg.paperGloss ?? 0.06;

  return new THREE.ShaderMaterial({
    uniforms: {
      uFrontMap: { value: frontTex },
      uFoilMask: { value: foilMaskTex },
      uFoilIntensity: { value: foilIntensity },
      uInkGloss: { value: inkGloss },
      uPaperGloss: { value: paperGloss },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vUv = uv;
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPosition.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uFrontMap;
      uniform sampler2D uFoilMask;
      uniform float uFoilIntensity;
      uniform float uInkGloss;
      uniform float uPaperGloss;

      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      float paperGrain(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }

      void main() {
        vec3 baseColor = texture2D(uFrontMap, vUv, -0.75).rgb;
        vec3 maskSample = texture2D(uFoilMask, vUv).rgb;
        float foilMask = smoothstep(0.08, 0.72, maskSample.r);
        float inkMask = smoothstep(0.28, 0.85, maskSample.g);

        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);

        vec3 L1 = normalize(vec3(-0.45, 0.58, 0.85));
        vec3 L2 = normalize(vec3(0.66, -0.22, 0.72));
        vec3 L3 = normalize(vec3(0.12, 0.84, 0.52));

        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        float ndotl1 = max(dot(N, L1), 0.0);
        float ndotl2 = max(dot(N, L2), 0.0);

        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);
        vec3 H3 = normalize(L3 + V);

        // True-to-photo velvety matte Origins art-paper diffuse (zero haze, zero plastic glare)
        float grain = (paperGrain(floor(vUv * vec2(520.0, 720.0))) - 0.5) * 0.014;
        float diffuse = 0.76 + 0.19 * ndotl1 + 0.06 * ndotl2;
        vec3 color = baseColor * (diffuse + grain * (1.0 - foilMask));

        float tilt = smoothstep(0.03, 0.34, 1.0 - ndotv);
        float fresnel = pow(1.0 - ndotv, 3.4);

        // Subtle soft matte-cotton paper sheen only at steeper angles
        float paperSpec = pow(max(dot(N, H1), 0.0), 26.0) * uPaperGloss * tilt * (1.0 - foilMask);
        color += vec3(0.98, 0.97, 0.96) * (paperSpec + fresnel * 0.035 * (1.0 - foilMask));

        // Hot-stamped champagne-gold / antique-bronze metallic foil on ORIGINS, RC badge, accent arcs & name
        vec3 R = reflect(-V, N);
        float diagSweep = pow(clamp(sin((vUv.x * 2.1 + vUv.y * 0.85 + R.x * 1.45 - R.y * 0.65) * 3.1415926) * 0.5 + 0.5, 0.0, 1.0), 4.0);
        float foilSpec =
          pow(max(dot(N, H1), 0.0), 24.0) * 0.95 +
          pow(max(dot(N, H2), 0.0), 20.0) * 0.65 +
          pow(max(dot(N, H3), 0.0), 32.0) * 0.45 +
          diagSweep * 0.55;
        vec3 goldTint = mix(vec3(0.96, 0.80, 0.46), vec3(1.0, 0.94, 0.76), clamp(diagSweep * 0.75 + 0.25, 0.0, 1.0));
        color += goldTint * foilSpec * foilMask * uFoilIntensity * (0.14 + 0.86 * tilt);
        color += vec3(0.98, 0.86, 0.56) * fresnel * foilMask * 0.30;

        // Crisp glossy sheen on the on-card blue Sharpie autograph strokes
        float inkSpec = (pow(max(dot(N, H1), 0.0), 68.0) * 0.85 + pow(max(dot(N, H3), 0.0), 84.0) * 0.45) * uInkGloss * tilt;
        color += vec3(0.86, 0.94, 1.0) * inkSpec * inkMask;

        gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
      }
    `,
  });
}

// Authentic Topps Chrome full-spectrum liquid rainbow refractor shader (vivid cyan/emerald/magenta/violet sweep)
function createToppsChromeRefractorFrontMaterial(frontTex, foilMaskTex, shaderCfg = {}) {
  const holoIntensity = shaderCfg.holoIntensity ?? 0.96;
  const specularIntensity = shaderCfg.specularIntensity ?? 0.92;
  const rainbowScale = shaderCfg.rainbowScale ?? 1.32;

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uFrontMap: { value: frontTex },
      uFoilMask: { value: foilMaskTex },
      uHoloIntensity: { value: holoIntensity },
      uSpecularIntensity: { value: specularIntensity },
      uRainbowScale: { value: rainbowScale },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vUv = uv;
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPosition.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uFrontMap;
      uniform sampler2D uFoilMask;
      uniform float uHoloIntensity;
      uniform float uSpecularIntensity;
      uniform float uRainbowScale;
      uniform float uTime;

      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      // Rich Topps Chrome optical refractor rainbow (emerald, electric blue, magenta, gold)
      vec3 toppsChromeSpectrum(float t) {
        vec3 a = vec3(0.50, 0.48, 0.54);
        vec3 b = vec3(0.50, 0.50, 0.46);
        vec3 c = vec3(1.0, 1.0, 1.0);
        vec3 d = vec3(0.08, 0.40, 0.72);
        vec3 raw = clamp(a + b * cos(6.2831853 * (c * t + d)), 0.0, 1.0);
        float l = dot(raw, vec3(0.3333));
        return clamp(mix(vec3(l), raw, 1.38), 0.0, 1.0);
      }

      void main() {
        vec3 baseColor = texture2D(uFrontMap, vUv, -0.75).rgb;
        float foilMask = texture2D(uFoilMask, vUv).r;

        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);

        vec3 L1 = normalize(vec3(-0.46, 0.60, 0.85));
        vec3 L2 = normalize(vec3(0.66, -0.22, 0.72));
        vec3 L3 = normalize(vec3(0.12, 0.86, 0.50));

        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        float fresnel = pow(1.0 - ndotv, 2.5);

        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);
        vec3 H3 = normalize(L3 + V);

        float ndotl1 = max(dot(N, L1), 0.0);
        float ndotl2 = max(dot(N, L2), 0.0);
        float diffuse = 0.74 + 0.22 * ndotl1 + 0.06 * ndotl2;
        vec3 litColor = baseColor * diffuse;

        vec3 R = reflect(-V, N);
        float tiltAngle = 1.0 - ndotv;
        float tiltBoost = smoothstep(0.015, 0.30, tiltAngle);

        // Broad, silky Topps Chrome refractor wave sweeping across the silver bokeh arena
        float diagCoord = vUv.x * 0.86 + vUv.y * 0.46;
        float waveWarp = sin(vUv.y * 4.2 + R.x * 2.4) * 0.14;
        float phase = (diagCoord + waveWarp) * uRainbowScale + R.x * 1.45 - R.y * 0.68;
        vec3 rainbow = toppsChromeSpectrum(phase);

        float band1 = pow(clamp(sin((diagCoord * 1.75 + R.x * 1.55 - R.y * 0.70) * 3.1415926) * 0.5 + 0.5, 0.0, 1.0), 2.2);
        float specBand = pow(max(dot(N, H1), 0.0), 12.0) * 0.95 + pow(max(dot(N, H2), 0.0), 11.0) * 0.75;

        // Blend liquid metallic rainbow onto monochrome silver-chrome background without milky washout
        float holoPower = foilMask * uHoloIntensity * (0.42 * band1 + 0.68 * specBand + 0.32 * fresnel) * (0.10 + 0.90 * tiltBoost);
        vec3 chromeTint = mix(litColor * (0.58 + 0.95 * rainbow), litColor + rainbow * 0.52, 0.48);
        vec3 color = mix(litColor, chromeTint, clamp(holoPower * 0.92, 0.0, 0.88));

        // Mirror-like Topps Chrome liquid specular highlight
        float chromeSpec = pow(max(dot(N, H1), 0.0), 34.0) * 0.72 + pow(max(dot(N, H2), 0.0), 26.0) * 0.48;
        color += mix(vec3(0.97, 0.99, 1.0), rainbow, 0.52) * chromeSpec * foilMask * uSpecularIntensity * tiltBoost * 0.72;

        // Crisp glossy chrome clearcoat weighted off Giannis's face/jersey
        float clearcoat = pow(max(dot(N, H1), 0.0), 96.0) * 0.24 + pow(max(dot(N, H3), 0.0), 110.0) * 0.12;
        color += vec3(0.97, 0.99, 1.0) * clearcoat * uSpecularIntensity * tiltBoost * (0.08 + 0.92 * foilMask);

        // Prismatic chrome rim glint at grazing angles
        color += mix(vec3(0.84, 0.92, 1.0), rainbow, 0.55) * fresnel * (0.02 + 0.34 * foilMask);

        gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
      }
    `,
  });
  animatedShaders.push(mat);
  return mat;
}

// Authentic Panini Impeccable Stainless Stars solid brushed stainless steel shader (anodized purple + raw brushed steel + blue ink)
function createStainlessSteelFrontMaterial(frontTex, foilMaskTex, shaderCfg = {}) {
  const metalIntensity = shaderCfg.metalIntensity ?? 0.94;
  const inkGloss = shaderCfg.inkGloss ?? 0.30;

  return new THREE.ShaderMaterial({
    uniforms: {
      uFrontMap: { value: frontTex },
      uFoilMask: { value: foilMaskTex },
      uMetalIntensity: { value: metalIntensity },
      uInkGloss: { value: inkGloss },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      varying vec3 vWorldTangent;

      void main() {
        vUv = uv;
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPosition.xyz;
        mat3 nMat = mat3(modelMatrix);
        vWorldNormal = normalize(nMat * normal);
        vWorldTangent = normalize(nMat * vec3(1.0, 0.0, 0.0));
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uFrontMap;
      uniform sampler2D uFoilMask;
      uniform float uMetalIntensity;
      uniform float uInkGloss;

      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      varying vec3 vWorldTangent;

      float hash11(float p) {
        return fract(sin(p * 127.1) * 43758.5453123);
      }

      float brushedSteelGrain(vec2 uv) {
        // Ultra-fine hairline brushed stainless steel streaks (preserves HD 1280x1792 sharpness)
        float row1 = hash11(floor(uv.y * 1120.0));
        float row2 = hash11(floor(uv.y * 620.0 + uv.x * 24.0));
        return (row1 * 0.65 + row2 * 0.35 - 0.5);
      }

      // Ward/Kajiya-style anisotropic metallic specular stretched perpendicular to brush lines
      float anisoSteelSpec(vec3 N, vec3 T, vec3 H, float power) {
        float tdh = dot(T, H);
        float sinTH = sqrt(max(0.0, 1.0 - tdh * tdh));
        float ndh = max(dot(N, H), 0.0);
        return pow(sinTH, power * 0.45) * pow(ndh, power * 0.55);
      }

      void main() {
        vec3 baseColor = texture2D(uFrontMap, vUv, -0.75).rgb;
        vec3 maskSample = texture2D(uFoilMask, vUv).rgb;
        float metalMask = maskSample.r;
        float inkMask = smoothstep(0.25, 0.85, maskSample.g);
        float purpleMask = maskSample.b;

        vec3 N = normalize(vWorldNormal);
        vec3 T = normalize(vWorldTangent);
        vec3 V = normalize(cameraPosition - vWorldPos);

        vec3 L1 = normalize(vec3(-0.46, 0.58, 0.85));
        vec3 L2 = normalize(vec3(0.68, -0.22, 0.70));
        vec3 L3 = normalize(vec3(0.10, 0.85, 0.52));

        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        float ndotl1 = max(dot(N, L1), 0.0);
        float ndotl2 = max(dot(N, L2), 0.0);
        float fresnel = pow(1.0 - ndotv, 2.5);

        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);
        vec3 H3 = normalize(L3 + V);

        float grain = brushedSteelGrain(vUv);
        float diffuse = 0.78 + 0.18 * ndotl1 + 0.06 * ndotl2;
        vec3 litColor = baseColor * (diffuse + grain * 0.022 * metalMask);

        vec3 R = reflect(-V, N);
        float tiltAngle = 1.0 - ndotv;
        float tiltBoost = smoothstep(0.015, 0.30, tiltAngle);

        // Broad brushed-metal directional sweep band gliding across the steel plate
        float sweepCoord = vUv.x * 0.82 + vUv.y * 0.48 + R.x * 1.35 - R.y * 0.65;
        float steelBand1 = exp(-pow((fract(sweepCoord * 0.55 + 0.20) - 0.5) * 4.6, 2.0));
        float steelBand2 = exp(-pow((fract(sweepCoord * 0.55 + 0.68) - 0.5) * 7.2, 2.0)) * 0.62;

        float aniso1 = anisoSteelSpec(N, T, H1, 24.0) * 0.95;
        float aniso2 = anisoSteelSpec(N, T, H2, 20.0) * 0.68;
        float aniso3 = anisoSteelSpec(N, T, H3, 30.0) * 0.45;
        float metalEnergy = (0.48 * (steelBand1 + steelBand2) + 0.72 * (aniso1 + aniso2 + aniso3)) * (0.94 + 0.14 * grain);

        // Jewel-deep anodized royal-violet sheen on purple steel (never chalky pastel!) vs cool platinum-silver sheen on raw steel
        vec3 rawSilverSheen = vec3(0.92, 0.96, 1.0);
        float purplePeak = pow(clamp(steelBand1 * 0.72 + aniso1 * 0.55, 0.0, 1.0), 2.3);
        vec3 purpleSteelSheen = mix(vec3(0.66, 0.10, 0.98), vec3(0.94, 0.38, 1.0), clamp(steelBand1 * 0.75 + aniso1 * 0.5, 0.0, 1.0));
        purpleSteelSheen = mix(purpleSteelSheen, vec3(1.0, 0.76, 1.0), purplePeak * 0.52);
        vec3 sheenTint = mix(rawSilverSheen, purpleSteelSheen, purpleMask);

        vec3 color = litColor + sheenTint * metalEnergy * metalMask * uMetalIntensity * (0.04 + 0.96 * tiltBoost) * 0.54;

        // Crisp metallic grazing rim reflection (deep anodized royal violet on purple steel)
        color += mix(vec3(0.82, 0.88, 0.96), vec3(0.78, 0.28, 1.0), purpleMask) * fresnel * (0.03 + 0.30 * metalMask);

        // Subtle crisp glossy sheen on blue Sharpie on-card autograph strokes
        float inkSpec = (pow(max(dot(N, H1), 0.0), 68.0) * 0.85 + pow(max(dot(N, H3), 0.0), 84.0) * 0.45) * uInkGloss * tiltBoost;
        color += vec3(0.84, 0.93, 1.0) * inkSpec * inkMask;

        gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
      }
    `,
  });
}

// Authentic Panini National Treasures Jumbo Prime Patch shader:
// - Crisp matte museum cotton cardstock + deep crimson panels
// - Lustrous champagne-gold & subtle holo-gold stamped foil (R channel)
// - Recessed die-cut 3-color woven cloth patch window with smooth rim-safe parallax depth + fabric velvet sheen (G channel)
// - Optional spot-gloss UV varnish (B channel; 0.0 on matte National Treasures stock so player has zero plastic glare)
function createNationalTreasuresPatchMaterial(frontTex, foilMaskTex, shaderCfg = {}) {
  const goldIntensity = shaderCfg.goldIntensity ?? 0.92;
  const patchDepth = shaderCfg.patchDepth ?? 0.0045;
  const spotGloss = shaderCfg.spotGloss ?? 0.0;

  return new THREE.ShaderMaterial({
    uniforms: {
      uFrontMap: { value: frontTex },
      uFoilMask: { value: foilMaskTex },
      uGoldIntensity: { value: goldIntensity },
      uPatchDepth: { value: patchDepth },
      uSpotGloss: { value: spotGloss },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      varying vec3 vWorldTangent;
      varying vec3 vWorldBitangent;

      void main() {
        vUv = uv;
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPosition.xyz;
        mat3 nMat = mat3(modelMatrix);
        vWorldNormal = normalize(nMat * normal);
        vWorldTangent = normalize(nMat * vec3(1.0, 0.0, 0.0));
        vWorldBitangent = normalize(nMat * vec3(0.0, 1.0, 0.0));
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uFrontMap;
      uniform sampler2D uFoilMask;
      uniform float uGoldIntensity;
      uniform float uPatchDepth;
      uniform float uSpotGloss;

      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      varying vec3 vWorldTangent;
      varying vec3 vWorldBitangent;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 T = normalize(vWorldTangent);
        vec3 B = normalize(vWorldBitangent);
        vec3 V = normalize(cameraPosition - vWorldPos);

        vec3 maskSample = texture2D(uFoilMask, vUv).rgb;
        float goldMask = smoothstep(0.18, 0.78, maskSample.r);
        float patchMask = smoothstep(0.15, 0.85, maskSample.g);
        float playerMask = smoothstep(0.25, 0.80, maskSample.b);

        // Smooth rim-safe recessed die-cut patch window parallax (zero edge fold or interior seam!)
        vec2 viewTan = vec2(dot(V, T), dot(V, B));
        vec2 rawOffset = viewTan * (uPatchDepth * patchMask);
        float insideFull = texture2D(uFoilMask, vUv - rawOffset).g;
        float insideHalf = texture2D(uFoilMask, vUv - rawOffset * 0.5).g;
        float safeParallax = smoothstep(0.10, 0.90, min(insideFull, insideHalf)) * patchMask;
        vec2 sampleUv = vUv - rawOffset * safeParallax;

        vec3 baseColor = texture2D(uFrontMap, sampleUv, -0.25).rgb;

        vec3 L1 = normalize(vec3(-0.46, 0.60, 0.85));
        vec3 L2 = normalize(vec3(0.66, -0.22, 0.72));
        vec3 L3 = normalize(vec3(0.12, 0.86, 0.52));

        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        float ndotl1 = max(dot(N, L1), 0.0);
        float ndotl2 = max(dot(N, L2), 0.0);
        float fresnel = pow(1.0 - ndotv, 2.5);
        float tiltBoost = smoothstep(0.015, 0.30, 1.0 - ndotv);

        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);
        vec3 H3 = normalize(L3 + V);

        // Clean matte National Treasures museum cotton cardstock diffuse (zero artificial noise or plastic sheen!)
        float paperGrain = (hash21(floor(vUv * 960.0)) - 0.5) * 0.005 * (1.0 - goldMask) * (1.0 - patchMask);
        float diffuse = 0.84 + 0.13 * ndotl1 + 0.05 * ndotl2;
        vec3 color = baseColor * (diffuse + paperGrain);

        // Subtle inner bevel contact shadow strictly along the die-cut rim
        float rimSampleA = texture2D(uFoilMask, vUv + vec2(0.0025, -0.0035)).g;
        float rimSampleB = texture2D(uFoilMask, vUv + vec2(-0.0025, 0.0035)).g;
        float innerRimEdge = clamp((1.0 - min(rimSampleA, rimSampleB)) * patchMask, 0.0, 1.0);
        color *= (1.0 - innerRimEdge * 0.12);

        // Soft woven jersey cloth grazing velvet sheen inside the jumbo patch window (zero plastic glare!)
        float clothVelvet = pow(1.0 - ndotv, 2.0) * (0.5 + 0.5 * ndotl1) * patchMask;
        color += mix(baseColor, vec3(1.0, 0.97, 0.95), 0.20) * clothVelvet * 0.10;

        // Lustrous champagne-gold stamped foil + subtle holo-gold shimmer (matching NT beveled rim & stamped lettering!)
        vec3 R = reflect(-V, N);
        float sweepCoord = vUv.x * 0.90 + vUv.y * 0.55 + R.x * 1.25 - R.y * 0.65;
        float goldBand = exp(-pow((fract(sweepCoord * 0.58 + 0.22) - 0.5) * 4.2, 2.0));
        float goldSpec = pow(max(dot(N, H1), 0.0), 26.0) * 0.90
                       + pow(max(dot(N, H2), 0.0), 20.0) * 0.55
                       + pow(max(dot(N, H3), 0.0), 34.0) * 0.45;
        // Rich champagne gold -> bright liquid gold + authentic NT holo-foil prism whisper on tilt
        vec3 goldTint = mix(vec3(0.96, 0.78, 0.34), vec3(1.0, 0.95, 0.74), clamp(goldBand * 0.7 + goldSpec * 0.5, 0.0, 1.0));
        vec3 holoWhisper = 0.5 + 0.5 * cos(6.2831853 * (sweepCoord * 0.95 + vec3(0.0, 0.33, 0.67)));
        goldTint = mix(goldTint, holoWhisper, 0.24 * tiltBoost);
        color += goldTint * (0.38 * goldBand + 0.72 * goldSpec) * goldMask * uGoldIntensity * (0.12 + 0.88 * tiltBoost) * 0.64;
        color += vec3(0.98, 0.84, 0.44) * fresnel * goldMask * 0.26;

        // Optional spot-gloss UV varnish (disabled when uSpotGloss == 0.0 on matte NT cards)
        if (uSpotGloss > 0.001 && playerMask > 0.001) {
          float spotSpec = (pow(max(dot(N, H1), 0.0), 56.0) * 0.75 + pow(max(dot(N, H3), 0.0), 72.0) * 0.40) * uSpotGloss;
          color += vec3(0.99, 0.98, 0.96) * spotSpec * playerMask;
        }

        gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
      }
    `,
  });
}

// Authentic Panini Noir Shadow Signatures shader:
// thick matte-satin white stock + holographic prismatic silver foil + glossy on-card blue Sharpie ink + subtle embossed NOIR relief
function createNoirShadowAutoFrontMaterial(frontTex, foilMaskTex, shaderCfg = {}) {
  const foilIntensity = shaderCfg.foilIntensity ?? 0.94;
  const inkGloss = shaderCfg.inkGloss ?? 0.34;
  const embossStrength = shaderCfg.embossStrength ?? 0.22;
  const paperGloss = shaderCfg.paperGloss ?? 0.045;

  return new THREE.ShaderMaterial({
    uniforms: {
      uFrontMap: { value: frontTex },
      uFoilMask: { value: foilMaskTex },
      uFoilIntensity: { value: foilIntensity },
      uInkGloss: { value: inkGloss },
      uEmbossStrength: { value: embossStrength },
      uPaperGloss: { value: paperGloss },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vUv = uv;
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPosition.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uFrontMap;
      uniform sampler2D uFoilMask;
      uniform float uFoilIntensity;
      uniform float uInkGloss;
      uniform float uEmbossStrength;
      uniform float uPaperGloss;

      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      float paperGrain(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }

      vec3 holoSpectrum(float t) {
        return 0.52 + 0.48 * cos(6.28318 * (t + vec3(0.0, 0.33, 0.67)));
      }

      void main() {
        vec3 baseColor = texture2D(uFrontMap, vUv, -0.65).rgb;
        vec3 maskSample = texture2D(uFoilMask, vUv).rgb;
        float foilMask = smoothstep(0.08, 0.65, maskSample.r);
        float inkMask = smoothstep(0.24, 0.82, maskSample.g);
        float embossMask = smoothstep(0.10, 0.72, maskSample.b);

        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);

        vec3 L1 = normalize(vec3(-0.46, 0.58, 0.85));
        vec3 L2 = normalize(vec3(0.68, -0.20, 0.71));
        vec3 L3 = normalize(vec3(0.10, 0.86, 0.50));

        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        float ndotl1 = max(dot(N, L1), 0.0);
        float ndotl2 = max(dot(N, L2), 0.0);

        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);
        vec3 H3 = normalize(L3 + V);

        // Clean gallery-white thick Noir matte-satin cardstock (zero plastic glare on player)
        float grain = (paperGrain(floor(vUv * vec2(680.0, 950.0))) - 0.5) * 0.007;
        float diffuse = 0.78 + 0.17 * ndotl1 + 0.06 * ndotl2;
        vec3 color = baseColor * (diffuse + grain * (1.0 - foilMask));

        float tilt = smoothstep(0.03, 0.32, 1.0 - ndotv);
        float rainbowGate = smoothstep(0.035, 0.24, 1.0 - ndotv);
        float fresnel = pow(1.0 - ndotv, 3.4);

        // Very subtle cotton-satin sheen only at steeper angles (kept off player & foil)
        float paperSpec = pow(max(dot(N, H1), 0.0), 32.0) * uPaperGloss * tilt * (1.0 - foilMask);
        color += vec3(0.99, 0.99, 1.0) * (paperSpec + fresnel * 0.025 * (1.0 - foilMask));

        // Tactile paper-embossed relief bevel on the giant vertical NOIR watermark letters
        vec3 R = reflect(-V, N);
        float embossCatch = (0.35 + 0.65 * pow(max(dot(N, H1), 0.0), 18.0)) * (0.25 + 0.75 * tilt);
        float embossDir = clamp(R.x * 0.6 + R.y * 0.4 + 0.5, 0.0, 1.0);
        color += vec3(0.97, 0.98, 1.0) * embossMask * embossCatch * embossDir * uEmbossStrength;

        // Default pure metallic silver straight-on -> vivid dynamic rainbow holo refraction when tilted!
        float holoPhase = vUv.y * 2.15 + vUv.x * 0.85 + R.x * 1.35 - R.y * 0.95;
        vec3 prism = holoSpectrum(holoPhase);
        vec3 prismVivid = clamp((prism - 0.5) * 1.35 + 0.52, 0.05, 1.0);

        float sweep = pow(clamp(sin((vUv.x * 2.0 + vUv.y * 1.25 + R.x * 1.65 - R.y * 0.85) * 3.1415926) * 0.5 + 0.5, 0.0, 1.0), 3.0);
        float foilSpec =
          pow(max(dot(N, H1), 0.0), 28.0) * 0.88 +
          pow(max(dot(N, H2), 0.0), 22.0) * 0.58 +
          pow(max(dot(N, H3), 0.0), 34.0) * 0.46 +
          sweep * 0.68;

        // Straight-on: crisp neutral silver sheen; Tilted: rich prismatic rainbow chroma + silver glint
        vec3 refractedFoil = mix(vec3(0.88, 0.91, 0.95), prismVivid, 0.88) * (0.48 + 0.58 * sweep + 0.35 * foilSpec);
        color = mix(color, refractedFoil, foilMask * rainbowGate * 0.76 * uFoilIntensity);

        vec3 glintTint = mix(vec3(0.94, 0.96, 1.0), prismVivid, rainbowGate * 0.85);
        color += glintTint * foilSpec * foilMask * uFoilIntensity * (0.08 + 0.56 * tilt);
        color += mix(vec3(0.90, 0.94, 1.0), prismVivid, rainbowGate * 0.80) * fresnel * foilMask * 0.36;

        // Crisp glossy sheen on the on-card blue Sharpie autograph strokes
        float inkSpec = (pow(max(dot(N, H1), 0.0), 72.0) * 0.92 + pow(max(dot(N, H3), 0.0), 96.0) * 0.52) * uInkGloss * tilt;
        color += vec3(0.84, 0.93, 1.0) * inkSpec * inkMask;

        gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
      }
    `,
  });
}

// Clean 2021-22 Panini Crown Royale Kaboom! Starburst Metallic + Special Blue-Refraction Shader
// Built on the silky metallic Fanatical sweep: crisp etched silver foil + targeted electric cyan-blue
// special refraction on the glowing starburst zones matching the real card under light (zero glass look).
function createKaboomStarburstFrontMaterial(frontTex, foilMaskTex, shaderCfg = {}) {
  const holoIntensity = shaderCfg.holoIntensity ?? 0.96;
  const specularIntensity = shaderCfg.specularIntensity ?? 0.92;
  const rainbowScale = shaderCfg.rainbowScale ?? 1.32;

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uFrontMap: { value: frontTex },
      uFoilMask: { value: foilMaskTex },
      uHoloIntensity: { value: holoIntensity },
      uSpecularIntensity: { value: specularIntensity },
      uRainbowScale: { value: rainbowScale },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vUv = uv;
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPosition.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uFrontMap;
      uniform sampler2D uFoilMask;
      uniform float uHoloIntensity;
      uniform float uSpecularIntensity;
      uniform float uRainbowScale;
      uniform float uTime;

      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      // Silky Topps Chrome / Fanatical metallic prism spectrum (for etched silver foil)
      vec3 silverHoloSpectrum(float t) {
        vec3 a = vec3(0.50, 0.48, 0.54);
        vec3 b = vec3(0.50, 0.50, 0.46);
        vec3 c = vec3(1.0, 1.0, 1.0);
        vec3 d = vec3(0.08, 0.40, 0.72);
        vec3 raw = clamp(a + b * cos(6.2831853 * (c * t + d)), 0.0, 1.0);
        float l = dot(raw, vec3(0.3333));
        return clamp(mix(vec3(l), raw, 1.32), 0.0, 1.0);
      }

      // Special electric cyan-blue -> sapphire -> icy white-cyan -> azure-violet Kaboom diffraction spectrum
      vec3 kaboomBlueSpectrum(float t) {
        vec3 cCobalt   = vec3(0.05, 0.44, 0.98);
        vec3 cElectric = vec3(0.04, 0.86, 1.00);
        vec3 cIceCyan  = vec3(0.42, 0.96, 1.00);
        vec3 cPrismInd = vec3(0.36, 0.62, 1.00);
        float s = fract(t);
        if (s < 0.28) return mix(cCobalt, cElectric, s / 0.28);
        if (s < 0.58) return mix(cElectric, cIceCyan, (s - 0.28) / 0.30);
        if (s < 0.82) return mix(cIceCyan, cPrismInd, (s - 0.58) / 0.24);
        return mix(cPrismInd, cCobalt, (s - 0.82) / 0.18);
      }

      void main() {
        vec3 baseColor = texture2D(uFrontMap, vUv, -0.75).rgb;
        vec3 maskSample = texture2D(uFoilMask, vUv).rgb;
        float foilMask = maskSample.r;       // 1.0 on starburst foil background, 0.0 strictly on foreground
        float specialBlue = maskSample.g;    // 1.0 on glowing-blue special-refraction starbursts
        float relief = maskSample.b;         // Metallic foil contrast / RC letter accent
        float rcAccent = (1.0 - foilMask) * relief;

        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);

        vec3 L1 = normalize(vec3(-0.46, 0.60, 0.85));
        vec3 L2 = normalize(vec3(0.66, -0.22, 0.72));
        vec3 L3 = normalize(vec3(0.12, 0.86, 0.50));

        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        float fresnel = pow(1.0 - ndotv, 2.5);

        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);
        vec3 H3 = normalize(L3 + V);

        float ndotl1 = max(dot(N, L1), 0.0);
        float ndotl2 = max(dot(N, L2), 0.0);
        float diffuse = 0.76 + 0.19 * ndotl1 + 0.06 * ndotl2;
        vec3 litColor = baseColor * diffuse;

        vec3 R = reflect(-V, N);
        float tiltAngle = 1.0 - ndotv;
        float tiltBoost = smoothstep(0.015, 0.28, tiltAngle);

        // Smooth Fanatical-style metallic diagonal sweep wave across the card
        float diagCoord = vUv.x * 0.84 + vUv.y * 0.48;
        float waveWarp = sin(vUv.y * 3.8 + R.x * 2.1) * 0.11;
        float phase = (diagCoord + waveWarp) * uRainbowScale + R.x * 1.45 - R.y * 0.68;

        float band1 = pow(clamp(sin((diagCoord * 1.75 + R.x * 1.55 - R.y * 0.70) * 3.1415926) * 0.5 + 0.5, 0.0, 1.0), 2.2);
        float band2 = pow(clamp(sin((vUv.x * 1.35 - vUv.y * 1.10 + R.x * 1.85 + R.y * 0.65) * 3.1415926) * 0.5 + 0.5, 0.0, 1.0), 2.8);
        float specBand = pow(max(dot(N, H1), 0.0), 12.0) * 0.95 + pow(max(dot(N, H2), 0.0), 11.0) * 0.72;

        // 1) Etched Metallic Silver Foil (foilMask = 1, specialBlue = 0):
        //    Pure crisp etched pewter/silver head-on -> sleek Fanatical chrome sweep on tilt
        vec3 silverPrism = silverHoloSpectrum(phase);
        vec3 refinedSilverHolo = mix(vec3(0.92, 0.95, 0.99), silverPrism, 0.40);
        float silverPower = foilMask * (1.0 - specialBlue) * uHoloIntensity
                          * (0.48 * band1 + 0.72 * specBand + 0.28 * fresnel)
                          * tiltBoost;
        vec3 silverChromeTint = mix(litColor * (0.68 + 0.70 * refinedSilverHolo), litColor * 0.74 + refinedSilverHolo * 0.38, 0.46);
        vec3 color = mix(litColor, silverChromeTint, clamp(silverPower * 0.84, 0.0, 0.74));

        // 2) Special Electric-Blue Starburst Diffraction (foilMask = 1, specialBlue = 1):
        //    Matches the glowing cyan-blue starburst bursts in the photo!
        //    Rich electric sapphire-cyan luster -> moving bright metallic azure/cyan flash band on tilt!
        vec3 bluePrism = kaboomBlueSpectrum(phase * 1.12 + relief * 0.30 + R.x * 0.85);
        vec3 blueShifted = mix(bluePrism, silverPrism, 0.16 * band2);
        float blueSweepMod = 0.28 + 0.88 * band1 + 0.95 * specBand + 0.26 * band2;
        float specialDrive = (0.16 + 0.84 * tiltBoost) * blueSweepMod;
        float specialStrength = foilMask * specialBlue * uHoloIntensity * specialDrive;
        vec3 blueFoilTint = mix(
          litColor * (0.34 + 1.08 * blueShifted),
          litColor * 0.48 + blueShifted * (0.36 + 0.48 * band1 + 0.24 * relief),
          0.56
        );
        color = mix(color, blueFoilTint, clamp(specialStrength * 0.88, 0.0, 0.92));

        // 3) Crisp Metallic Specular Sweep (gleaming silver highlight on silver, icy cyan-white flash on special bursts)
        float chromeSpec = pow(max(dot(N, H1), 0.0), 30.0) * 0.68 + pow(max(dot(N, H2), 0.0), 24.0) * 0.46;
        vec3 specTint = mix(
          mix(vec3(0.97, 0.98, 1.0), refinedSilverHolo, 0.32),
          mix(vec3(0.84, 0.98, 1.0), blueShifted, 0.62),
          specialBlue
        );
        color += specTint * chromeSpec * foilMask * uSpecularIntensity * (0.14 + 0.86 * tiltBoost) * (0.45 + 0.55 * relief) * 0.70;

        // 4) Subtle silver-chrome sheen on ROOKIE RC CARD silver lettering
        if (rcAccent > 0.01) {
          float rcPower = rcAccent * (0.28 + 0.65 * specBand) * tiltBoost;
          color = mix(color, litColor * 0.72 + refinedSilverHolo * 0.42, clamp(rcPower * 0.62, 0.0, 0.52));
        }

        // 5) Crisp glossy clearcoat weighted off player face/body
        float clearcoat = pow(max(dot(N, H1), 0.0), 96.0) * 0.22 + pow(max(dot(N, H3), 0.0), 110.0) * 0.12;
        color += vec3(0.97, 0.99, 1.0) * clearcoat * uSpecularIntensity * tiltBoost * (0.08 + 0.92 * foilMask);

        // 6) Grazing metallic silver / electric-cyan rim glint on foil
        vec3 rimTint = mix(mix(vec3(0.88, 0.93, 0.98), refinedSilverHolo, 0.35), vec3(0.24, 0.88, 1.0), specialBlue * 0.78);
        color += rimTint * fresnel * (0.02 + 0.34 * foilMask);

        gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
      }
    `,
  });
  animatedShaders.push(mat);
  return mat;
}

// Authentic Topps Golden Mirror Image Variation SSP Front Shader:
// Crisp flagship glossy paperboard front + hot-stamped 24K gold foil strictly on the Topps logo (R channel)
function createGoldenMirrorFrontMaterial(frontTex, foilMaskTex, shaderCfg = {}) {
  const gloss = shaderCfg.frontGloss ?? 0.18;
  const foilIntensity = shaderCfg.frontFoilIntensity ?? 0.96;

  return new THREE.ShaderMaterial({
    uniforms: {
      uFrontMap: { value: frontTex },
      uFoilMask: { value: foilMaskTex },
      uGloss: { value: gloss },
      uFoilIntensity: { value: foilIntensity },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vUv = uv;
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPosition.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uFrontMap;
      uniform sampler2D uFoilMask;
      uniform float uGloss;
      uniform float uFoilIntensity;

      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vec3 baseColor = texture2D(uFrontMap, vUv, -0.75).rgb;
        float goldMask = smoothstep(0.10, 0.72, texture2D(uFoilMask, vUv).r);

        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);

        vec3 L1 = normalize(vec3(-0.46, 0.58, 0.85));
        vec3 L2 = normalize(vec3(0.66, -0.22, 0.72));
        vec3 L3 = normalize(vec3(0.12, 0.86, 0.50));

        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        float ndotl1 = max(dot(N, L1), 0.0);
        float ndotl2 = max(dot(N, L2), 0.0);
        float tilt = smoothstep(0.03, 0.34, 1.0 - ndotv);
        float fresnel = pow(1.0 - ndotv, 3.2);

        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);
        vec3 H3 = normalize(L3 + V);

        // True-to-photo crisp Topps flagship glossy paperboard lighting
        float diffuse = 0.75 + 0.20 * ndotl1 + 0.06 * ndotl2;
        vec3 color = baseColor * diffuse;

        // Clean glossy flagship card sheen on tilt (zero rainbow on front!)
        float glossSpec = (pow(max(dot(N, H1), 0.0), 56.0) * 0.85 + pow(max(dot(N, H3), 0.0), 72.0) * 0.40) * uGloss * (0.20 + 0.80 * tilt);
        color += vec3(0.98, 0.99, 1.0) * (glossSpec + fresnel * 0.045 * (1.0 - goldMask));

        // Hot-stamped 24K metallic gold foil glint strictly on the Topps logo
        vec3 R = reflect(-V, N);
        float diagSweep = pow(clamp(sin((vUv.x * 2.4 + vUv.y * 1.1 + R.x * 1.65 - R.y * 0.75) * 3.1415926) * 0.5 + 0.5, 0.0, 1.0), 3.6);
        float foilSpec =
          pow(max(dot(N, H1), 0.0), 22.0) * 0.95 +
          pow(max(dot(N, H2), 0.0), 18.0) * 0.65 +
          pow(max(dot(N, H3), 0.0), 30.0) * 0.45 +
          diagSweep * 0.62;
        vec3 goldTint = mix(vec3(0.98, 0.80, 0.30), vec3(1.0, 0.95, 0.74), clamp(diagSweep * 0.7 + 0.25, 0.0, 1.0));
        color += goldTint * foilSpec * goldMask * uFoilIntensity * (0.16 + 0.84 * tilt) * 0.78;
        color += vec3(1.0, 0.86, 0.42) * fresnel * goldMask * 0.34;

        gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
      }
    `,
  });
}

// Authentic Topps Golden Mirror Image Variation SSP Back Shader ("金背"):
// - Straight-on: pure, luxurious 24K metallic gold across the entire back (zero green/cyan/red resting artifacts!)
// - Tilted in 3D:
//   * R channel (outer bare mirror border): vivid liquid Golden Mirror prismatic refraction (24K gold -> emerald-cyan -> chartreuse -> fiery amber-orange)
//   * G channel (inner satin-gold stat panel, zero on text & NBA logo): sleek vertical brushed satin-gold metallic sheen
//   * B channel (antique nameplate & stitched Raptors ribbon): warm textured metallic gold glint
function createGoldenMirrorBackMaterial(backTex, backFoilMaskTex, shaderCfg = {}) {
  const holoIntensity = shaderCfg.backHoloIntensity ?? 0.94;
  const specularIntensity = shaderCfg.backSpecularIntensity ?? 0.92;
  const rainbowScale = shaderCfg.rainbowScale ?? 1.28;

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uBackMap: { value: backTex },
      uBackFoilMask: { value: backFoilMaskTex },
      uHoloIntensity: { value: holoIntensity },
      uSpecularIntensity: { value: specularIntensity },
      uRainbowScale: { value: rainbowScale },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vUv = uv;
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPosition.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uBackMap;
      uniform sampler2D uBackFoilMask;
      uniform float uHoloIntensity;
      uniform float uSpecularIntensity;
      uniform float uRainbowScale;
      uniform float uTime;

      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      // Authentic Topps Golden Mirror rainbow diffraction palette anchored in 24K gold
      // (luminous gold -> emerald-cyan -> bright chartreuse-gold -> fiery amber-orange -> gold)
      vec3 goldenMirrorSpectrum(float t) {
        float s = fract(t);
        vec3 cGold1   = vec3(1.00, 0.84, 0.24);
        vec3 cEmerald = vec3(0.14, 0.93, 0.56);
        vec3 cCyan    = vec3(0.12, 0.88, 0.80);
        vec3 cLimeGld = vec3(0.92, 0.94, 0.22);
        vec3 cAmber   = vec3(1.00, 0.46, 0.16);
        vec3 cRoseGld = vec3(0.98, 0.60, 0.34);
        if (s < 0.18) return mix(cGold1, cEmerald, s / 0.18);
        if (s < 0.34) return mix(cEmerald, cCyan, (s - 0.18) / 0.16);
        if (s < 0.54) return mix(cCyan, cLimeGld, (s - 0.34) / 0.20);
        if (s < 0.72) return mix(cLimeGld, cGold1, (s - 0.54) / 0.18);
        if (s < 0.88) return mix(cGold1, cAmber, (s - 0.72) / 0.16);
        return mix(cAmber, cGold1, (s - 0.88) / 0.12);
      }

      void main() {
        vec3 baseColor = texture2D(uBackMap, vUv, -0.75).rgb;
        vec3 maskSample = texture2D(uBackFoilMask, vUv).rgb;
        float mirrorMask = maskSample.r;     // Outer bare Golden Mirror foil border (0 on '98' ink!)
        float satinMask  = maskSample.g;     // Inner satin-gold stat panel (0 on text & NBA/Topps/NBPA logos!)
        float accentMask = maskSample.b;     // Nameplate & stitched Raptors gold ribbons

        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);

        vec3 L1 = normalize(vec3(-0.46, 0.58, 0.86));
        vec3 L2 = normalize(vec3(0.66, -0.24, 0.72));
        vec3 L3 = normalize(vec3(0.12, 0.84, 0.54));

        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        float ndotl1 = max(dot(N, L1), 0.0);
        float ndotl2 = max(dot(N, L2), 0.0);

        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);
        vec3 H3 = normalize(L3 + V);

        // Crisp studio illumination preserving authentic 24K gold head-on
        float diffuse = 0.77 + 0.18 * ndotl1 + 0.06 * ndotl2;
        vec3 litColor = baseColor * diffuse;

        vec3 R = reflect(-V, N);
        float tiltAngle = 1.0 - ndotv;
        // Strictly ZERO rainbow head-on (pure gold resting appearance!), blooming smoothly on tilt!
        float rainbowGate = smoothstep(0.030, 0.21, tiltAngle);
        float sheenGate   = smoothstep(0.015, 0.22, tiltAngle);
        float fresnel = pow(1.0 - ndotv, 2.5);

        float tiltDrive = R.x * 1.32 - R.y * 0.90 + tiltAngle * 1.25;
        float diagCoord = vUv.x * 0.78 + vUv.y * 0.92;
        float phaseMain = diagCoord * uRainbowScale + tiltDrive * 1.38 + 0.12;
        float phaseCross = (vUv.x * 0.45 - vUv.y * 0.76) * uRainbowScale + tiltDrive * 1.62 + 0.48;
        vec3 prism = mix(goldenMirrorSpectrum(phaseMain), goldenMirrorSpectrum(phaseCross), 0.22);

        // Sweeping liquid metallic mirror bands
        float band1 = exp(-pow((fract(diagCoord * 0.62 + tiltDrive * 0.58 + 0.22) - 0.5) * 3.1, 2.0));
        float band2 = exp(-pow((fract(diagCoord * 0.62 + tiltDrive * 0.58 + 0.74) - 0.5) * 4.4, 2.0)) * 0.68;
        float specL1 = pow(max(dot(N, H1), 0.0), 7.0);
        float specL2 = pow(max(dot(N, H2), 0.0), 8.0);
        float sweepEnergy = clamp(0.28 + 0.65 * band1 + 0.42 * band2 + 0.34 * specL1 + 0.22 * specL2 + 0.36 * fresnel, 0.0, 1.35);

        vec3 color = litColor;

        // 1) Outer Bare Golden Mirror Foil Border:
        //    Pure 24K metallic gold straight-on -> dazzling emerald/cyan/gold/amber mirror refraction on tilt!
        float mirrorStrength = mirrorMask * uHoloIntensity * sweepEnergy * rainbowGate;
        vec3 mirrorRefract = mix(
          litColor * (0.50 + 0.92 * prism),
          litColor * 0.42 + prism * 0.66,
          0.54
        );
        color = mix(color, mirrorRefract, clamp(mirrorStrength * 0.86, 0.0, 0.88));

        // Crisp liquid mirror-gold specular flashes on outer border
        float mirrorSpec = pow(max(dot(N, H1), 0.0), 22.0) * 0.72
                         + pow(max(dot(N, H2), 0.0), 18.0) * 0.44
                         + pow(max(dot(N, H3), 0.0), 30.0) * 0.34;
        vec3 mirrorSpecTint = mix(vec3(1.0, 0.94, 0.72), prism, 0.48 * rainbowGate);
        color += mirrorSpecTint * mirrorSpec * mirrorMask * uSpecularIntensity * (0.18 + 0.82 * sheenGate) * 0.64;

        // 2) Inner Satin-Gold Stat Panel:
        //    Silky vertical brushed-gold metallic sheen moving across the gold field (0% glare over text & NBA logo!)
        float satinSweep = exp(-pow((fract(vUv.x * 0.78 + R.x * 0.95 - R.y * 0.25 + 0.28) - 0.5) * 3.6, 2.0));
        float satinSpec = pow(max(dot(N, H1), 0.0), 18.0) * 0.55 + pow(max(dot(N, H2), 0.0), 16.0) * 0.36 + satinSweep * 0.48;
        vec3 satinGoldTint = mix(vec3(1.0, 0.88, 0.46), vec3(1.0, 0.96, 0.76), clamp(satinSweep * 0.7 + 0.25, 0.0, 1.0));
        // Subtle warm gold shimmer + tiny prismatic whisper only at steep angles
        vec3 satinTint = mix(satinGoldTint, prism, 0.14 * rainbowGate);
        color += satinTint * satinSpec * satinMask * uSpecularIntensity * (0.06 + 0.94 * sheenGate) * 0.26;

        // 3) Antique-Gold Nameplate & Brushed Stitched Raptors Ribbon:
        float accentSweep = exp(-pow((fract(vUv.x * 0.92 + vUv.y * 0.45 + R.x * 1.15 + 0.18) - 0.5) * 4.2, 2.0));
        float accentSpec = pow(max(dot(N, H1), 0.0), 22.0) * 0.70 + pow(max(dot(N, H2), 0.0), 18.0) * 0.45 + accentSweep * 0.52;
        vec3 accentGold = mix(vec3(0.99, 0.84, 0.40), vec3(1.0, 0.95, 0.76), clamp(accentSweep * 0.65 + 0.25, 0.0, 1.0));
        color += mix(accentGold, prism, 0.20 * rainbowGate) * accentSpec * accentMask * uSpecularIntensity * (0.10 + 0.90 * sheenGate) * 0.36;

        // 4) Clean glossy foil-board clearcoat reflection
        float clearcoat = pow(max(dot(N, H1), 0.0), 84.0) * 0.20 + pow(max(dot(N, H3), 0.0), 96.0) * 0.10;
        color += vec3(1.0, 0.98, 0.92) * clearcoat * uSpecularIntensity * (0.25 + 0.75 * sheenGate);

        // 5) Luminous 24K gold / prismatic grazing rim glow
        vec3 rimTint = mix(vec3(1.0, 0.86, 0.40), prism, 0.48 * mirrorMask * rainbowGate);
        color += rimTint * fresnel * (0.04 + 0.32 * mirrorMask + 0.10 * satinMask + 0.16 * accentMask);

        gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
      }
    `,
  });
  animatedShaders.push(mat);
  return mat;
}

// Authentic Panini NBA Hoops Presentations SSP shader:
// - R channel: ultra-fine silver confetti/glitter holo border (neutral silver straight-on, vivid micro-sparkle prism fire on tilt)
// - G channel: hot-stamped 24K gold glitter foil strictly on the NBA HOOPS logo
// - Unmasked inner comic artwork & white nameplate: crisp glossy/satin painted cardstock (zero glitter, zero rainbow)
function createGlitterBorderFrontMaterial(frontTex, foilMaskTex, shaderCfg = {}) {
  const holoIntensity = shaderCfg.holoIntensity ?? 0.94;
  const specularIntensity = shaderCfg.specularIntensity ?? 0.96;
  const goldFoilIntensity = shaderCfg.goldFoilIntensity ?? 0.92;
  const gloss = shaderCfg.gloss ?? 0.16;
  const rainbowScale = shaderCfg.rainbowScale ?? 1.38;

  return new THREE.ShaderMaterial({
    uniforms: {
      uFrontMap: { value: frontTex },
      uFoilMask: { value: foilMaskTex },
      uHoloIntensity: { value: holoIntensity },
      uSpecularIntensity: { value: specularIntensity },
      uGoldFoilIntensity: { value: goldFoilIntensity },
      uGloss: { value: gloss },
      uRainbowScale: { value: rainbowScale },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vUv = uv;
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPosition.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uFrontMap;
      uniform sampler2D uFoilMask;
      uniform float uHoloIntensity;
      uniform float uSpecularIntensity;
      uniform float uGoldFoilIntensity;
      uniform float uGloss;
      uniform float uRainbowScale;

      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      vec2 hash22(vec2 p) {
        p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
        return fract(sin(p) * 43758.5453123);
      }

      float hash21(vec2 p) {
        p = fract(p * vec2(234.34, 435.345));
        p += dot(p, p + 34.23);
        return fract(p.x * p.y);
      }

      vec3 spectralRainbow(float t) {
        // Authentic silver-glitter pastel-vivid prism palette (ice cyan, magenta, violet, chartreuse gold)
        return clamp(0.54 + 0.46 * cos(6.28318 * (t + vec3(0.0, 0.33, 0.67))), 0.0, 1.0);
      }

      vec2 glitterLayer(vec2 uv, vec2 grid, vec3 H, vec3 V, float sharpness) {
        vec2 st = uv * grid;
        vec2 cell = floor(st);
        vec2 f = fract(st) - 0.5;
        vec2 rnd = hash22(cell);
        vec2 rnd2 = hash22(cell + vec2(41.7, 19.3));

        // Slightly jittered micro-flake center and soft diamond/round falloff
        vec2 offset = (rnd - 0.5) * 0.42;
        float dist = length((f - offset) * vec2(1.0 + 0.35 * rnd2.x, 1.0 + 0.35 * rnd2.y));
        float shape = smoothstep(0.46, 0.14, dist);

        // Random tilted micro-facet normal per flake
        vec3 facetN = normalize(vec3((rnd.x - 0.5) * 1.15, (rnd.y - 0.5) * 1.15, 1.0));
        float align = max(dot(facetN, H), 0.0);
        float flash = pow(align, sharpness) * shape;

        // Second cross-angle response so flakes sparkle continuously across view angles
        float phase = fract(rnd2.x + dot(V.xy, vec2(1.85, -1.55)) + dot(uv, vec2(0.8, 0.6)) * uRainbowScale);
        return vec2(flash, phase);
      }

      void main() {
        vec3 baseColor = texture2D(uFrontMap, vUv, -0.75).rgb;
        vec3 maskSample = texture2D(uFoilMask, vUv).rgb;
        float silverMask = smoothstep(0.08, 0.72, maskSample.r);
        float goldMask = smoothstep(0.10, 0.72, maskSample.g) * (1.0 - silverMask);
        float artMask = clamp(1.0 - silverMask - goldMask, 0.0, 1.0);

        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);

        vec3 L1 = normalize(vec3(-0.46, 0.58, 0.85));
        vec3 L2 = normalize(vec3(0.66, -0.22, 0.72));
        vec3 L3 = normalize(vec3(0.12, 0.86, 0.50));

        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        float ndotl1 = max(dot(N, L1), 0.0);
        float ndotl2 = max(dot(N, L2), 0.0);
        float tilt = smoothstep(0.025, 0.30, 1.0 - ndotv);
        float fresnel = pow(1.0 - ndotv, 3.2);

        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);
        vec3 H3 = normalize(L3 + V);

        // True-to-photo crisp cardstock lighting
        float diffuse = 0.78 + 0.17 * ndotl1 + 0.06 * ndotl2;
        vec3 color = baseColor * diffuse;

        // Clean glossy satin clearcoat on inner comic artwork & white nameplate (zero glitter, zero rainbow)
        float artSpec = (pow(max(dot(N, H1), 0.0), 54.0) * 0.85 + pow(max(dot(N, H3), 0.0), 70.0) * 0.42) * uGloss * (0.18 + 0.82 * tilt);
        color += vec3(0.98, 0.99, 1.0) * (artSpec + fresnel * 0.04) * artMask;

        // --- Outer Silver Glitter / Confetti Holo Border (R channel) ---
        if (silverMask > 0.005) {
          vec3 R = reflect(-V, N);
          float luma = dot(baseColor, vec3(0.299, 0.587, 0.114));
          // Enhance subtle bright-vs-dark micro-flake contrast from the real scanned photo
          float flakeRelief = smoothstep(0.45, 0.95, luma);

          // Underlying smooth liquid silver prism band across the border
          float prismWave = fract((vUv.x * 0.85 - vUv.y * 0.65) * uRainbowScale + R.x * 0.95 - R.y * 0.72);
          vec3 prismHue = spectralRainbow(prismWave);
          float sweepBand = pow(clamp(sin((vUv.x * 2.2 + vUv.y * 1.4 + R.x * 1.8 - R.y * 0.9) * 3.1415926) * 0.5 + 0.5, 0.0, 1.0), 3.4);

          // Dual-density micro-glitter sparkle layers (aligned with real Presentations flake scale)
          vec2 g1a = glitterLayer(vUv, vec2(150.0, 210.0), H1, V, 11.0);
          vec2 g1b = glitterLayer(vUv + vec2(0.13, 0.27), vec2(220.0, 308.0), H2, V, 14.0);
          vec2 g2  = glitterLayer(vUv + vec2(0.41, 0.09), vec2(310.0, 434.0), H3, V, 16.0);

          // Diamond-white specular pinpoints on top of the colored prism flakes
          float whiteGlint = (pow(g1a.x, 1.5) * 1.2 + pow(g1b.x, 1.5) * 1.0 + pow(g2.x, 1.4) * 1.4);

          // Subtle ambient rainbow shimmer even at gentle tilt, exploding into vibrant glitter fire as you turn
          // Gently deepen silver base under angle so individual rainbow & diamond glitter flakes pop without clipping to flat white
          float borderDrive = (0.14 + 0.86 * tilt);
          vec3 silverBase = mix(baseColor * diffuse, baseColor * diffuse * (0.76 + 0.20 * flakeRelief), borderDrive * 0.62);
          vec3 borderPrism = prismHue * (0.10 + 0.34 * sweepBand) * (0.35 + 0.65 * flakeRelief) * uHoloIntensity * borderDrive;
          vec3 borderSparks = (spectralRainbow(g1a.y) * pow(g1a.x, 1.15) * 1.45 + spectralRainbow(g1b.y + 0.25) * pow(g1b.x, 1.15) * 1.30 + spectralRainbow(g2.y + 0.55) * pow(g2.x, 1.15) * 1.20) * uSpecularIntensity * (0.28 + 0.72 * borderDrive);
          vec3 borderWhite = vec3(1.0, 0.99, 1.0) * (whiteGlint * 0.34 + sweepBand * 0.08 * flakeRelief) * uSpecularIntensity * borderDrive;
          // Soft Fresnel rim sheen without blowing out the glitter texture
          vec3 rimGlow = mix(vec3(0.82, 0.90, 1.0), prismHue, 0.65) * fresnel * 0.20;
          vec3 litSilver = silverBase + borderPrism + borderSparks + borderWhite + rimGlow;
          // Soft highlight shoulder compression preserves crisp rainbow micro-glitter on bright corners
          litSilver = litSilver / (1.0 + max(litSilver - vec3(0.82), vec3(0.0)) * 0.85);
          color = mix(color, litSilver, silverMask);
        }

        // --- Hot-stamped 24K Gold Glitter Foil strictly on "NBA HOOPS" (G channel) ---
        if (goldMask > 0.005) {
          vec3 R = reflect(-V, N);
          vec2 gg1 = glitterLayer(vUv, vec2(260.0, 364.0), H1, V, 10.0);
          vec2 gg2 = glitterLayer(vUv + vec2(0.31, 0.17), vec2(380.0, 532.0), H2, V, 13.0);
          float diag = pow(clamp(sin((vUv.x * 3.0 + vUv.y * 1.2 + R.x * 1.75 - R.y * 0.8) * 3.1415926) * 0.5 + 0.5, 0.0, 1.0), 3.0);
          float goldSpec =
            pow(max(dot(N, H1), 0.0), 20.0) * 0.9 +
            pow(max(dot(N, H2), 0.0), 18.0) * 0.65 +
            diag * 0.60;
          vec3 goldBase = mix(vec3(0.98, 0.78, 0.26), vec3(1.0, 0.94, 0.68), clamp(diag * 0.7 + 0.25, 0.0, 1.0));
          float goldSpark = (gg1.x * 1.5 + gg2.x * 1.3);
          color += (goldBase * goldSpec * 0.72 + mix(vec3(1.0, 0.84, 0.34), vec3(1.0, 0.98, 0.85), 0.45) * goldSpark * 0.85) * goldMask * uGoldFoilIntensity * (0.20 + 0.80 * tilt);
          color += vec3(1.0, 0.86, 0.40) * fresnel * goldMask * 0.28;
        }

        gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
      }
    `,
  });
}

// Authentic 2025-26 Topps Comic Court SSP rainbow foilboard shader:
// R = bare silver rainbow foilboard (outer border, comic panel gutters, top slash)
// G = dark green comic panels printed over foil (deep emerald satin luster, zero washout)
// B = metallic foil lettering (BUCKS, Milwaukee script, embossed Topps logo)
// Opaque white-ink cutouts (Giannis, speech bubble, $1.79 US, ISSUE #34, Bucks circle) stay pure glossy cardstock
function createComicCourtFrontMaterial(frontTex, foilMaskTex, shaderCfg = {}) {
  const holoIntensity = shaderCfg.holoIntensity ?? 0.96;
  const panelFoilIntensity = shaderCfg.panelFoilIntensity ?? 0.34;
  const specularIntensity = shaderCfg.specularIntensity ?? 0.92;
  const gloss = shaderCfg.gloss ?? 0.16;
  const rainbowScale = shaderCfg.rainbowScale ?? 1.38;

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uFrontMap: { value: frontTex },
      uFoilMask: { value: foilMaskTex },
      uHoloIntensity: { value: holoIntensity },
      uPanelFoilIntensity: { value: panelFoilIntensity },
      uSpecularIntensity: { value: specularIntensity },
      uGloss: { value: gloss },
      uRainbowScale: { value: rainbowScale },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vUv = uv;
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPosition.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uFrontMap;
      uniform sampler2D uFoilMask;
      uniform float uHoloIntensity;
      uniform float uPanelFoilIntensity;
      uniform float uSpecularIntensity;
      uniform float uGloss;
      uniform float uRainbowScale;
      uniform float uTime;

      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      // Vivid authentic Topps flagship rainbow foilboard spectrum (cyan, emerald, gold, magenta, electric blue)
      vec3 comicRainbowSpectrum(float t) {
        vec3 a = vec3(0.52, 0.50, 0.54);
        vec3 b = vec3(0.48, 0.50, 0.46);
        vec3 c = vec3(1.0, 1.0, 1.0);
        vec3 d = vec3(0.05, 0.37, 0.70);
        vec3 raw = clamp(a + b * cos(6.2831853 * (c * t + d)), 0.0, 1.0);
        float l = dot(raw, vec3(0.3333));
        return clamp(mix(vec3(l), raw, 1.42), 0.0, 1.0);
      }

      void main() {
        vec3 baseColor = texture2D(uFrontMap, vUv, -0.75).rgb;
        vec3 maskSample = texture2D(uFoilMask, vUv).rgb;
        float bareMask = smoothstep(0.06, 0.65, maskSample.r);
        float panelMask = smoothstep(0.08, 0.68, maskSample.g) * (1.0 - bareMask);
        float textMask = smoothstep(0.08, 0.68, maskSample.b) * (1.0 - bareMask);
        float artMask = clamp(1.0 - bareMask - panelMask - textMask, 0.0, 1.0);

        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 R = reflect(-V, N);

        vec3 L1 = normalize(vec3(-0.46, 0.58, 0.85));
        vec3 L2 = normalize(vec3(0.66, -0.22, 0.72));
        vec3 L3 = normalize(vec3(0.12, 0.86, 0.50));

        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        float ndotl1 = max(dot(N, L1), 0.0);
        float ndotl2 = max(dot(N, L2), 0.0);
        float tilt = smoothstep(0.015, 0.28, 1.0 - ndotv);
        float fresnel = pow(1.0 - ndotv, 2.7);

        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);
        vec3 H3 = normalize(L3 + V);

        float diffuse = 0.76 + 0.19 * ndotl1 + 0.06 * ndotl2;
        vec3 litColor = baseColor * diffuse;
        vec3 color = litColor;

        // Grounded satin non-glary finish on opaque cutouts & Giannis (zero rainbow bleed, zero whitewash glare)
        if (artMask > 0.005) {
          float artDiffuse = 0.74 + 0.14 * ndotl1 + 0.04 * ndotl2;
          vec3 litArt = baseColor * artDiffuse;
          float artLuma = dot(baseColor, vec3(0.299, 0.587, 0.114));
          // Suppress specular glare on bright white sleeve/tights/skin highlights so player stays crisp & easy on the eyes
          float hiGuard = smoothstep(0.92, 0.45, artLuma);
          float artSpec = (pow(max(dot(N, H1), 0.0), 76.0) * 0.65 + pow(max(dot(N, H3), 0.0), 96.0) * 0.30) * uGloss * 0.28 * (0.14 + 0.86 * tilt) * hiGuard;
          litArt += vec3(0.98, 0.99, 1.0) * (artSpec + fresnel * 0.015 * hiGuard);
          // Velvety highlight shoulder prevents bright white/skin blowouts under grazing lights
          litArt = litArt / (1.0 + max(litArt - vec3(0.80), vec3(0.0)) * 0.48);
          color = mix(color, litArt, artMask);
        }

        // Smooth diagonal + subtly warped rainbow diffraction wave matching Topps flagship foilboard
        float diagCoord = vUv.x * 0.82 + vUv.y * 0.54;
        float crossCoord = vUv.x * 0.38 - vUv.y * 0.78;
        float waveWarp = sin(vUv.y * 4.8 + R.x * 2.3) * 0.11;
        float phase = (diagCoord + waveWarp) * uRainbowScale + R.x * 1.48 - R.y * 0.72;
        float phase2 = crossCoord * uRainbowScale * 1.15 - R.x * 0.95 + R.y * 1.25 + 0.36;
        vec3 rainbow = mix(comicRainbowSpectrum(phase), comicRainbowSpectrum(phase2), 0.28);

        float band1 = pow(clamp(sin((diagCoord * 1.85 + R.x * 1.60 - R.y * 0.72) * 3.1415926) * 0.5 + 0.5, 0.0, 1.0), 2.1);
        float band2 = pow(clamp(sin((crossCoord * 1.55 - R.x * 1.35 + R.y * 0.92) * 3.1415926) * 0.5 + 0.5, 0.0, 1.0), 2.6);
        float specBand = pow(max(dot(N, H1), 0.0), 12.0) * 0.92 + pow(max(dot(N, H2), 0.0), 10.0) * 0.72;

        // 1) Bare silver rainbow foilboard (outer border, comic panel gutters, top slash)
        if (bareMask > 0.005) {
          float maxC = max(max(baseColor.r, baseColor.g), baseColor.b);
          // Protect jet-black comic ink cracks, panel borders & outlines so they never wash out under rainbow glare
          float inkGuard = smoothstep(0.14, 0.44, maxC);
          float foilSweep = (0.30 + 0.70 * band1 + 0.32 * band2 + 0.58 * specBand) * (0.20 + 0.80 * tilt);
          float holoStrength = bareMask * inkGuard * uHoloIntensity * foilSweep;

          // Rich liquid rainbow reflection tinted naturally onto silver foilboard
          vec3 foilRefract = mix(
            litColor * (0.48 + 1.08 * rainbow),
            litColor * 0.44 + rainbow * 0.68,
            0.56
          );
          vec3 litBare = mix(litColor, foilRefract, clamp(holoStrength * 0.90, 0.0, 0.88));

          // Gleaming liquid-foil specular flash & prismatic rim glint
          float foilSpec = pow(max(dot(N, H1), 0.0), 28.0) * 0.70 + pow(max(dot(N, H2), 0.0), 22.0) * 0.46;
          litBare += mix(vec3(0.97, 0.99, 1.0), rainbow, 0.58) * foilSpec * inkGuard * uSpecularIntensity * (0.22 + 0.78 * tilt) * 0.58;
          litBare += mix(vec3(0.84, 0.94, 1.0), rainbow, 0.62) * fresnel * inkGuard * 0.30;
          // Gentle highlight shoulder keeps intense rainbow waves rich instead of clipping flat white
          litBare = litBare / (1.0 + max(litBare - vec3(0.84), vec3(0.0)) * 0.78);
          color = mix(color, litBare, bareMask);
        }

        // 2) Dark green comic panels printed over foilboard (subtle emerald-iridescent sheen, preserves deep ink)
        if (panelMask > 0.005) {
          float pLuma = dot(baseColor, vec3(0.299, 0.587, 0.114));
          float pInk = smoothstep(0.06, 0.32, pLuma);
          vec3 emeraldSheen = mix(vec3(0.18, 0.88, 0.48), rainbow, 0.42);
          float pEnergy = (0.38 * band1 + 0.52 * specBand + 0.25 * band2) * tilt * pInk;
          vec3 litPanel = litColor + emeraldSheen * pEnergy * uPanelFoilIntensity * 0.46;
          float pSpec = (pow(max(dot(N, H1), 0.0), 46.0) * 0.65 + pow(max(dot(N, H3), 0.0), 60.0) * 0.35) * uGloss * (0.18 + 0.82 * tilt);
          litPanel += mix(vec3(0.92, 1.0, 0.95), rainbow, 0.35) * (pSpec + fresnel * 0.08 * pInk);
          color = mix(color, litPanel, panelMask);
        }

        // 3) Metallic foil lettering (BUCKS, Milwaukee script, embossed Topps logo)
        if (textMask > 0.005) {
          float tLuma = dot(baseColor, vec3(0.299, 0.587, 0.114));
          float tBright = smoothstep(0.38, 0.82, tLuma);
          float tSpec = pow(max(dot(N, H1), 0.0), 22.0) * 0.75 + pow(max(dot(N, H2), 0.0), 18.0) * 0.55 + band1 * 0.38;
          vec3 tRainbow = mix(vec3(0.98, 0.99, 0.96), rainbow, 0.42);
          vec3 litText = mix(litColor, litColor * 0.62 + tRainbow * 0.52, clamp(tBright * tSpec * tilt * 0.62, 0.0, 0.58));
          litText += tRainbow * fresnel * tBright * 0.18;
          color = mix(color, litText, textMask);
        }

        gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
      }
    `,
  });
  animatedShaders.push(mat);
  return mat;
}

// Authentic Panini Chronicles Hometown Heroes Red Prizm /149 shader
// (liquid silver mirror halo & frame + anodized crimson crosshatch metallic field + rainbow foil name stamp)
function createRedPrizmFrontMaterial(frontTex, foilMaskTex, shaderCfg = {}) {
  const holoIntensity = shaderCfg.holoIntensity ?? 0.96;
  const redFoilIntensity = shaderCfg.redFoilIntensity ?? 0.62;
  const specularIntensity = shaderCfg.specularIntensity ?? 0.90;
  const gloss = shaderCfg.gloss ?? 0.16;
  const rainbowScale = shaderCfg.rainbowScale ?? 1.32;

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uFrontMap: { value: frontTex },
      uFoilMask: { value: foilMaskTex },
      uHoloIntensity: { value: holoIntensity },
      uRedFoilIntensity: { value: redFoilIntensity },
      uSpecularIntensity: { value: specularIntensity },
      uGloss: { value: gloss },
      uRainbowScale: { value: rainbowScale },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vUv = uv;
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPosition.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uFrontMap;
      uniform sampler2D uFoilMask;
      uniform float uHoloIntensity;
      uniform float uRedFoilIntensity;
      uniform float uSpecularIntensity;
      uniform float uGloss;
      uniform float uRainbowScale;
      uniform float uTime;

      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      // Vivid authentic Panini Silver Prizm optical diffraction spectrum
      vec3 redPrizmSpectrum(float t) {
        vec3 a = vec3(0.51, 0.50, 0.53);
        vec3 b = vec3(0.49, 0.50, 0.47);
        vec3 c = vec3(1.0, 1.0, 1.0);
        vec3 d = vec3(0.02, 0.35, 0.68);
        vec3 raw = clamp(a + b * cos(6.2831853 * (c * t + d)), 0.0, 1.0);
        float l = dot(raw, vec3(0.299, 0.587, 0.114));
        return clamp(mix(vec3(l), raw, 1.40), 0.0, 1.0);
      }

      void main() {
        vec3 baseColor = texture2D(uFrontMap, vUv, -0.75).rgb;
        vec3 maskSample = texture2D(uFoilMask, vUv).rgb;
        float silverMask = smoothstep(0.05, 0.65, maskSample.r);
        float metalFieldMask = smoothstep(0.06, 0.65, maskSample.g) * (1.0 - silverMask);
        float textMask = smoothstep(0.06, 0.62, maskSample.b) * (1.0 - silverMask);
        float artMask = clamp(1.0 - silverMask - metalFieldMask - textMask, 0.0, 1.0);

        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 R = reflect(-V, N);

        vec3 L1 = normalize(vec3(-0.46, 0.58, 0.86));
        vec3 L2 = normalize(vec3(0.66, -0.22, 0.72));
        vec3 L3 = normalize(vec3(0.12, 0.84, 0.54));

        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        float ndotl1 = max(dot(N, L1), 0.0);
        float ndotl2 = max(dot(N, L2), 0.0);
        float tilt = smoothstep(0.015, 0.30, 1.0 - ndotv);
        float fresnel = pow(1.0 - ndotv, 2.5);

        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);
        vec3 H3 = normalize(L3 + V);

        float diffuse = 0.78 + 0.18 * ndotl1 + 0.05 * ndotl2;
        vec3 litColor = baseColor * diffuse;
        vec3 color = litColor;

        // Grounded crisp satin chrome finish on Giannis cutout, HH crest & white ribbon (zero glare)
        if (artMask > 0.005) {
          float artDiffuse = 0.76 + 0.16 * ndotl1 + 0.05 * ndotl2;
          vec3 litArt = baseColor * artDiffuse;
          float artLuma = dot(baseColor, vec3(0.299, 0.587, 0.114));
          float hiGuard = smoothstep(0.94, 0.48, artLuma);
          float artSpec = (pow(max(dot(N, H1), 0.0), 74.0) * 0.65 + pow(max(dot(N, H3), 0.0), 96.0) * 0.32) * uGloss * 0.42 * (0.16 + 0.84 * tilt) * hiGuard;
          litArt += vec3(0.98, 0.99, 1.0) * (artSpec + fresnel * 0.025 * hiGuard);
          litArt = litArt / (1.0 + max(litArt - vec3(0.86), vec3(0.0)) * 0.35);
          color = mix(color, litArt, artMask);
        }

        // Smooth liquid Silver Prizm diffraction waves
        float diagCoord = vUv.x * 0.84 + vUv.y * 0.56;
        float crossCoord = vUv.x * 0.40 - vUv.y * 0.78;
        float tiltDrive = R.x * 1.38 - R.y * 0.74;
        float phase = diagCoord * uRainbowScale + tiltDrive + 0.16;
        float phaseCross = crossCoord * uRainbowScale * 1.12 - R.x * 0.92 + R.y * 1.18 + 0.48;
        vec3 rainbow = mix(redPrizmSpectrum(phase), redPrizmSpectrum(phaseCross), 0.25);

        float band1 = exp(-pow((fract(diagCoord * 0.65 + tiltDrive * 0.46 + 0.25) - 0.5) * 3.1, 2.0));
        float band2 = exp(-pow((fract(crossCoord * 0.55 - R.x * 0.48 + R.y * 0.40 + 0.62) - 0.5) * 4.0, 2.0)) * 0.64;
        float specBand = pow(max(dot(N, H1), 0.0), 10.0) * 0.90 + pow(max(dot(N, H2), 0.0), 9.0) * 0.66;

        // 1) Pure Mirror Silver Prizm halo, double rounded frame, vertical gold lines & side bars
        if (silverMask > 0.005) {
          float sweep = (0.28 + 0.72 * band1 + 0.35 * band2 + 0.50 * specBand) * (0.22 + 0.78 * tilt);
          float holoStrength = silverMask * uHoloIntensity * sweep;
          vec3 silverRefract = mix(
            litColor * (0.54 + 0.92 * rainbow),
            litColor * 0.46 + rainbow * 0.64,
            0.52
          );
          vec3 litSilver = mix(litColor, silverRefract, clamp(holoStrength * 0.88, 0.0, 0.86));

          float silverSpec = pow(max(dot(N, H1), 0.0), 24.0) * 0.68 + pow(max(dot(N, H2), 0.0), 18.0) * 0.44 + pow(max(dot(N, H3), 0.0), 32.0) * 0.32;
          litSilver += mix(vec3(0.97, 0.99, 1.0), rainbow, 0.50) * silverSpec * uSpecularIntensity * (0.24 + 0.76 * tilt) * 0.56;
          litSilver += mix(vec3(0.86, 0.93, 1.0), rainbow, 0.58) * fresnel * 0.28;
          litSilver = litSilver / (1.0 + max(litSilver - vec3(0.86), vec3(0.0)) * 0.65);
          color = mix(color, litSilver, silverMask);
        }

        // 2) Anodized Red Prizm crosshatch metallic field + royal blue BUCKS ribbon
        if (metalFieldMask > 0.005) {
          // Subtle tinted metallic luster preserves vivid crimson red & deep royal blue without washing to rainbow white
          float fieldEnergy = (0.34 * band1 + 0.26 * band2 + 0.58 * specBand) * (0.14 + 0.86 * tilt);
          float isBlue = smoothstep(0.04, 0.22, baseColor.b - baseColor.r);
          vec3 crimsonSheen = mix(vec3(1.0, 0.28, 0.22), rainbow, 0.36);
          vec3 sapphireSheen = mix(vec3(0.32, 0.58, 1.0), rainbow, 0.34);
          vec3 metalTint = mix(crimsonSheen, sapphireSheen, isBlue);

          // Multiply subtle shimmer into the crosshatch luminance so micro-texture sparkles crisply
          float fLuma = dot(baseColor, vec3(0.299, 0.587, 0.114));
          vec3 litField = litColor + metalTint * (0.45 + 0.85 * fLuma) * fieldEnergy * uRedFoilIntensity * 0.44;
          float fSpec = (pow(max(dot(N, H1), 0.0), 32.0) * 0.66 + pow(max(dot(N, H2), 0.0), 26.0) * 0.42) * uSpecularIntensity * (0.16 + 0.84 * tilt);
          litField += mix(vec3(1.0, 0.86, 0.84), mix(vec3(0.86, 0.94, 1.0), rainbow, 0.45), max(isBlue, 0.35)) * fSpec * 0.36;
          litField += mix(metalTint, rainbow, 0.42) * fresnel * 0.16;
          litField = litField / (1.0 + max(litField - vec3(0.88), vec3(0.0)) * 0.45);
          color = mix(color, litField, metalFieldMask);
        }

        // 3) Rainbow foil-stamped GIANNIS ANTETOKOUNMPO lettering & crisp silver BUCKS letters
        if (textMask > 0.005) {
          vec3 letterRainbow = redPrizmSpectrum(vUv.x * 2.15 + R.x * 1.65 - R.y * 0.80 + 0.12);
          float lSweep = (0.38 + 0.62 * band1 + 0.55 * specBand) * (0.28 + 0.72 * tilt);
          vec3 litText = mix(litColor, litColor * 0.42 + letterRainbow * 0.74, clamp(lSweep * uHoloIntensity * 0.88, 0.0, 0.86));
          float lSpec = pow(max(dot(N, H1), 0.0), 22.0) * 0.72 + pow(max(dot(N, H2), 0.0), 18.0) * 0.48;
          litText += mix(vec3(1.0), letterRainbow, 0.55) * lSpec * uSpecularIntensity * tilt * 0.42;
          color = mix(color, litText, textMask);
        }

        gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
      }
    `,
  });
  animatedShaders.push(mat);
  return mat;
}

// Authentic 2025-26 Topps Chrome Black Refractor /299 shader
// (deep liquid obsidian-chrome ribbons + gunmetal dotted halftone refraction + crimson logo + silver foil stamp)
function createChromeBlackRefractorFrontMaterial(frontTex, foilMaskTex, shaderCfg = {}) {
  const holoIntensity = shaderCfg.holoIntensity ?? 0.94;
  const specularIntensity = shaderCfg.specularIntensity ?? 0.92;
  const gloss = shaderCfg.gloss ?? 0.16;
  const rainbowScale = shaderCfg.rainbowScale ?? 1.36;

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uFrontMap: { value: frontTex },
      uFoilMask: { value: foilMaskTex },
      uHoloIntensity: { value: holoIntensity },
      uSpecularIntensity: { value: specularIntensity },
      uGloss: { value: gloss },
      uRainbowScale: { value: rainbowScale },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vUv = uv;
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPosition.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uFrontMap;
      uniform sampler2D uFoilMask;
      uniform float uHoloIntensity;
      uniform float uSpecularIntensity;
      uniform float uGloss;
      uniform float uRainbowScale;
      uniform float uTime;

      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      // Sleek Topps Chrome Black liquid rainbow spectrum (ice blue, violet, emerald, gold, magenta)
      vec3 chromeBlackSpectrum(float t) {
        vec3 a = vec3(0.50, 0.50, 0.54);
        vec3 b = vec3(0.50, 0.48, 0.46);
        vec3 c = vec3(1.0, 1.0, 1.0);
        vec3 d = vec3(0.06, 0.38, 0.72);
        vec3 raw = clamp(a + b * cos(6.2831853 * (c * t + d)), 0.0, 1.0);
        float l = dot(raw, vec3(0.299, 0.587, 0.114));
        return clamp(mix(vec3(l), raw, 1.36), 0.0, 1.0);
      }

      void main() {
        vec3 baseColor = texture2D(uFrontMap, vUv, -0.75).rgb;
        vec3 maskSample = texture2D(uFoilMask, vUv).rgb;
        float chromeMask = smoothstep(0.05, 0.65, maskSample.r);
        float redLogoMask = smoothstep(0.08, 0.65, maskSample.g) * (1.0 - chromeMask);
        float stampMask = smoothstep(0.08, 0.62, maskSample.b);
        float artMask = clamp(1.0 - chromeMask - redLogoMask - stampMask, 0.0, 1.0);

        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 R = reflect(-V, N);

        vec3 L1 = normalize(vec3(-0.46, 0.58, 0.86));
        vec3 L2 = normalize(vec3(0.66, -0.22, 0.72));
        vec3 L3 = normalize(vec3(0.12, 0.86, 0.52));

        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        float ndotl1 = max(dot(N, L1), 0.0);
        float ndotl2 = max(dot(N, L2), 0.0);
        float tilt = smoothstep(0.015, 0.30, 1.0 - ndotv);
        float fresnel = pow(1.0 - ndotv, 2.5);

        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);
        vec3 H3 = normalize(L3 + V);

        float diffuse = 0.78 + 0.18 * ndotl1 + 0.05 * ndotl2;
        vec3 litColor = baseColor * diffuse;
        vec3 color = litColor;

        // Crisp grounded satin finish on Scottie Barnes cutout & white/silver nameplate
        if (artMask > 0.005) {
          float artDiffuse = 0.76 + 0.16 * ndotl1 + 0.05 * ndotl2;
          vec3 litArt = baseColor * artDiffuse;
          float artLuma = dot(baseColor, vec3(0.299, 0.587, 0.114));
          float hiGuard = smoothstep(0.92, 0.48, artLuma);
          float artSpec = (pow(max(dot(N, H1), 0.0), 76.0) * 0.65 + pow(max(dot(N, H3), 0.0), 96.0) * 0.30) * uGloss * 0.36 * (0.14 + 0.86 * tilt) * hiGuard;
          litArt += vec3(0.98, 0.99, 1.0) * (artSpec + fresnel * 0.02 * hiGuard);
          litArt = litArt / (1.0 + max(litArt - vec3(0.86), vec3(0.0)) * 0.35);
          color = mix(color, litArt, artMask);
        }

        // Smooth curved liquid refractor wave sweeping across obsidian chrome & halftone dots
        float diagCoord = vUv.x * 0.86 + vUv.y * 0.50;
        float waveWarp = sin(vUv.y * 4.4 + R.x * 2.3) * 0.12;
        float phase = (diagCoord + waveWarp) * uRainbowScale + R.x * 1.48 - R.y * 0.68;
        vec3 rainbow = chromeBlackSpectrum(phase);

        float band1 = pow(clamp(sin((diagCoord * 1.85 + R.x * 1.62 - R.y * 0.72) * 3.1415926) * 0.5 + 0.5, 0.0, 1.0), 2.3);
        float band2 = exp(-pow((fract((vUv.x * 0.42 - vUv.y * 0.78) * 0.58 - R.x * 0.48 + R.y * 0.40 + 0.55) - 0.5) * 4.2, 2.0)) * 0.62;
        float specBand = pow(max(dot(N, H1), 0.0), 12.0) * 0.95 + pow(max(dot(N, H2), 0.0), 10.0) * 0.72;

        // 1) Obsidian black & silver metallic Chrome Black refractor surface
        if (chromeMask > 0.005) {
          float cLuma = dot(baseColor, vec3(0.299, 0.587, 0.114));
          // Preserve rich deep obsidian-black shadows head-on while letting metallic highlights explode into rainbow on tilt
          float metalWeight = 0.24 + 0.76 * smoothstep(0.04, 0.62, cLuma);
          float holoEnergy = (0.36 * band1 + 0.28 * band2 + 0.62 * specBand) * (0.12 + 0.88 * tilt) * uHoloIntensity;

          vec3 chromeTint = mix(litColor * (0.58 + 0.96 * rainbow), litColor + rainbow * (0.44 * metalWeight + 0.10), 0.50);
          vec3 litChrome = mix(litColor, chromeTint, clamp(holoEnergy * (0.58 + 0.42 * metalWeight), 0.0, 0.88));

          // Liquid glass-chrome specular flash across glossy black curves
          float chromeSpec = pow(max(dot(N, H1), 0.0), 30.0) * 0.78 + pow(max(dot(N, H2), 0.0), 22.0) * 0.50 + pow(max(dot(N, H3), 0.0), 40.0) * 0.34;
          litChrome += mix(vec3(0.96, 0.98, 1.0), rainbow, 0.52) * chromeSpec * uSpecularIntensity * (0.18 + 0.82 * tilt) * 0.64;
          litChrome += mix(vec3(0.84, 0.91, 1.0), rainbow, 0.56) * fresnel * 0.32;
          litChrome = litChrome / (1.0 + max(litChrome - vec3(0.86), vec3(0.0)) * 0.62);
          color = mix(color, litChrome, chromeMask);
        }

        // 2) Glossy metallic crimson Raptors logo
        if (redLogoMask > 0.005) {
          float rEnergy = (0.34 * band1 + 0.56 * specBand) * (0.16 + 0.84 * tilt);
          vec3 rubyTint = mix(vec3(1.0, 0.24, 0.20), rainbow, 0.28);
          vec3 litLogo = litColor + rubyTint * rEnergy * 0.34;
          float rSpec = pow(max(dot(N, H1), 0.0), 28.0) * 0.65 * uSpecularIntensity * tilt;
          litLogo += mix(vec3(1.0, 0.86, 0.84), rainbow, 0.35) * rSpec * 0.36;
          color = mix(color, litLogo, redLogoMask);
        }

        // 3) Brushed platinum-silver Topps Chrome BLACK logo & 130/299 serial foil stamp
        if (stampMask > 0.005) {
          float sLuma = dot(baseColor, vec3(0.299, 0.587, 0.114));
          float sBright = smoothstep(0.32, 0.80, sLuma);
          float sEnergy = (0.38 * band1 + 0.65 * specBand) * (0.22 + 0.78 * tilt);
          vec3 sTint = mix(vec3(0.98, 0.97, 0.92), rainbow, 0.40);
          vec3 litStamp = mix(litColor, litColor * 0.60 + sTint * 0.56, clamp(sBright * sEnergy * 0.68, 0.0, 0.64));
          litStamp += sTint * fresnel * sBright * 0.22;
          color = mix(color, litStamp, stampMask);
        }

        gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
      }
    `,
  });
  animatedShaders.push(mat);
  return mat;
}

// Authentic 2020-21 Panini Donruss Optic My House! Holo shader
// (liquid silver Optic Holo border/starburst/letters + anodized Suns orange comic halftone metallic field)
function createOpticMyHouseFrontMaterial(frontTex, foilMaskTex, shaderCfg = {}) {
  const holoIntensity = shaderCfg.holoIntensity ?? 0.96;
  const orangeFoilIntensity = shaderCfg.orangeFoilIntensity ?? 0.64;
  const specularIntensity = shaderCfg.specularIntensity ?? 0.92;
  const gloss = shaderCfg.gloss ?? 0.16;
  const rainbowScale = shaderCfg.rainbowScale ?? 1.34;

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uFrontMap: { value: frontTex },
      uFoilMask: { value: foilMaskTex },
      uHoloIntensity: { value: holoIntensity },
      uOrangeFoilIntensity: { value: orangeFoilIntensity },
      uSpecularIntensity: { value: specularIntensity },
      uGloss: { value: gloss },
      uRainbowScale: { value: rainbowScale },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vUv = uv;
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPosition.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uFrontMap;
      uniform sampler2D uFoilMask;
      uniform float uHoloIntensity;
      uniform float uOrangeFoilIntensity;
      uniform float uSpecularIntensity;
      uniform float uGloss;
      uniform float uRainbowScale;
      uniform float uTime;

      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      // Vivid authentic Panini Donruss Optic Holo optical diffraction spectrum
      vec3 opticHoloSpectrum(float t) {
        vec3 a = vec3(0.51, 0.50, 0.53);
        vec3 b = vec3(0.49, 0.50, 0.47);
        vec3 c = vec3(1.0, 1.0, 1.0);
        vec3 d = vec3(0.00, 0.34, 0.67);
        vec3 raw = clamp(a + b * cos(6.2831853 * (c * t + d)), 0.0, 1.0);
        float l = dot(raw, vec3(0.299, 0.587, 0.114));
        return clamp(mix(vec3(l), raw, 1.42), 0.0, 1.0);
      }

      void main() {
        vec3 baseColor = texture2D(uFrontMap, vUv, -0.75).rgb;
        vec3 maskSample = texture2D(uFoilMask, vUv).rgb;
        float letterMask = smoothstep(0.06, 0.62, maskSample.b);
        float silverBase = smoothstep(0.05, 0.65, max(maskSample.r, maskSample.b));
        float orangeFieldMask = smoothstep(0.06, 0.65, maskSample.g) * (1.0 - silverBase);
        float artMask = clamp(1.0 - silverBase - orangeFieldMask, 0.0, 1.0);

        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 R = reflect(-V, N);

        vec3 L1 = normalize(vec3(-0.46, 0.58, 0.86));
        vec3 L2 = normalize(vec3(0.66, -0.22, 0.72));
        vec3 L3 = normalize(vec3(0.12, 0.84, 0.54));

        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        float ndotl1 = max(dot(N, L1), 0.0);
        float ndotl2 = max(dot(N, L2), 0.0);
        float tilt = smoothstep(0.015, 0.30, 1.0 - ndotv);
        float fresnel = pow(1.0 - ndotv, 2.5);

        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);
        vec3 H3 = normalize(L3 + V);

        float diffuse = 0.78 + 0.18 * ndotl1 + 0.05 * ndotl2;
        vec3 litColor = baseColor * diffuse;
        vec3 color = litColor;

        // Grounded crisp satin chrome finish on Devin Booker cutout, black ink strokes & printed logos
        if (artMask > 0.005) {
          float artDiffuse = 0.76 + 0.16 * ndotl1 + 0.05 * ndotl2;
          vec3 litArt = baseColor * artDiffuse;
          float artLuma = dot(baseColor, vec3(0.299, 0.587, 0.114));
          float hiGuard = smoothstep(0.94, 0.48, artLuma);
          float artSpec = (pow(max(dot(N, H1), 0.0), 74.0) * 0.65 + pow(max(dot(N, H3), 0.0), 96.0) * 0.32) * uGloss * 0.40 * (0.16 + 0.84 * tilt) * hiGuard;
          litArt += vec3(0.98, 0.99, 1.0) * (artSpec + fresnel * 0.025 * hiGuard);
          litArt = litArt / (1.0 + max(litArt - vec3(0.86), vec3(0.0)) * 0.35);
          color = mix(color, litArt, artMask);
        }

        // Smooth liquid Optic Holo diffraction waves (radial border energy + diagonal sweep)
        float diagCoord = vUv.x * 0.82 + vUv.y * 0.58;
        float crossCoord = vUv.x * 0.38 - vUv.y * 0.80;
        float tiltDrive = R.x * 1.42 - R.y * 0.76;
        float phase = diagCoord * uRainbowScale + tiltDrive + letterMask * 0.08 + 0.14;
        float phaseCross = crossCoord * uRainbowScale * 1.12 - R.x * 0.94 + R.y * 1.20 + 0.46;
        vec3 rainbow = mix(opticHoloSpectrum(phase), opticHoloSpectrum(phaseCross), 0.24);

        float band1 = exp(-pow((fract(diagCoord * 0.64 + tiltDrive * 0.48 + 0.24) - 0.5) * 3.0, 2.0));
        float band2 = exp(-pow((fract(crossCoord * 0.54 - R.x * 0.48 + R.y * 0.42 + 0.62) - 0.5) * 4.0, 2.0)) * 0.64;
        float specBand = pow(max(dot(N, H1), 0.0), 10.0) * 0.92 + pow(max(dot(N, H2), 0.0), 9.0) * 0.68;

        // 1) Pure Mirror Silver Optic Holo border, starburst, MY HOUSE! letters, light banner & logo rims
        if (silverBase > 0.005) {
          float letterPop = 1.0 + letterMask * 0.16;
          float sweep = (0.26 + 0.72 * band1 + 0.35 * band2 + 0.52 * specBand) * (0.20 + 0.80 * tilt) * letterPop;
          float holoStrength = silverBase * uHoloIntensity * sweep;
          vec3 silverRefract = mix(
            litColor * (0.54 + 0.94 * rainbow),
            litColor * 0.45 + rainbow * 0.66,
            0.52
          );
          vec3 litSilver = mix(litColor, silverRefract, clamp(holoStrength * 0.88, 0.0, 0.86));

          float silverSpec = pow(max(dot(N, H1), 0.0), 24.0) * 0.70 + pow(max(dot(N, H2), 0.0), 18.0) * 0.46 + pow(max(dot(N, H3), 0.0), 32.0) * 0.32;
          litSilver += mix(vec3(0.97, 0.99, 1.0), rainbow, 0.52) * silverSpec * uSpecularIntensity * (0.22 + 0.78 * tilt) * (0.56 + letterMask * 0.12);
          litSilver += mix(vec3(0.86, 0.93, 1.0), rainbow, 0.58) * fresnel * 0.30;
          litSilver = litSilver / (1.0 + max(litSilver - vec3(0.86), vec3(0.0)) * 0.65);
          color = mix(color, litSilver, silverBase);
        }

        // 2) Anodized Metallic Suns Orange comic halftone field & solid orange inner frame
        if (orangeFieldMask > 0.005) {
          float fieldEnergy = (0.34 * band1 + 0.26 * band2 + 0.58 * specBand) * (0.14 + 0.86 * tilt);
          vec3 orangeSheen = mix(vec3(1.0, 0.50, 0.16), rainbow, 0.38);
          float fLuma = dot(baseColor, vec3(0.299, 0.587, 0.114));
          vec3 litField = litColor + orangeSheen * (0.45 + 0.85 * fLuma) * fieldEnergy * uOrangeFoilIntensity * 0.44;
          float fSpec = (pow(max(dot(N, H1), 0.0), 32.0) * 0.66 + pow(max(dot(N, H2), 0.0), 26.0) * 0.42) * uSpecularIntensity * (0.16 + 0.84 * tilt);
          litField += mix(vec3(1.0, 0.90, 0.80), rainbow, 0.44) * fSpec * 0.36;
          litField += mix(orangeSheen, rainbow, 0.42) * fresnel * 0.16;
          litField = litField / (1.0 + max(litField - vec3(0.88), vec3(0.0)) * 0.45);
          color = mix(color, litField, orangeFieldMask);
        }

        gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
      }
    `,
  });
  animatedShaders.push(mat);
  return mat;
}

function createFrontMaterialForCard(frontTex, foilMaskTex, shaderCfg = {}) {
  if (shaderCfg.type === 'optic_my_house') {
    return createOpticMyHouseFrontMaterial(frontTex, foilMaskTex, shaderCfg);
  }
  if (shaderCfg.type === 'chrome_black_refractor') {
    return createChromeBlackRefractorFrontMaterial(frontTex, foilMaskTex, shaderCfg);
  }
  if (shaderCfg.type === 'red_prizm') {
    return createRedPrizmFrontMaterial(frontTex, foilMaskTex, shaderCfg);
  }
  if (shaderCfg.type === 'comic_court') {
    return createComicCourtFrontMaterial(frontTex, foilMaskTex, shaderCfg);
  }
  if (shaderCfg.type === 'glitter_border') {
    return createGlitterBorderFrontMaterial(frontTex, foilMaskTex, shaderCfg);
  }
  if (shaderCfg.type === 'golden_mirror') {
    return createGoldenMirrorFrontMaterial(frontTex, foilMaskTex, shaderCfg);
  }
  if (shaderCfg.type === 'kaboom_starburst') {
    return createKaboomStarburstFrontMaterial(frontTex, foilMaskTex, shaderCfg);
  }
  if (shaderCfg.type === 'base_card') {
    return createBaseCardFrontMaterial(frontTex, shaderCfg);
  }
  if (shaderCfg.type === 'matte_gold_foil') {
    return createMatteGoldFoilFrontMaterial(frontTex, foilMaskTex, shaderCfg);
  }
  if (shaderCfg.type === 'noir_shadow_auto') {
    return createNoirShadowAutoFrontMaterial(frontTex, foilMaskTex, shaderCfg);
  }
  if (shaderCfg.type === 'national_treasures_patch') {
    return createNationalTreasuresPatchMaterial(frontTex, foilMaskTex, shaderCfg);
  }
  if (shaderCfg.type === 'stainless_steel') {
    return createStainlessSteelFrontMaterial(frontTex, foilMaskTex, shaderCfg);
  }
  if (shaderCfg.type === 'red_cracked_ice') {
    return createRedCrackedIceFrontMaterial(frontTex, foilMaskTex, shaderCfg);
  }
  if (shaderCfg.type === 'fractal_shimmer') {
    return createFractalShimmerFrontMaterial(frontTex, foilMaskTex, shaderCfg);
  }
  if (shaderCfg.type === 'green_refractor') {
    return createGreenRefractorFrontMaterial(frontTex, foilMaskTex, shaderCfg);
  }
  if (shaderCfg.type === 'topps_chrome_refractor') {
    return createToppsChromeRefractorFrontMaterial(frontTex, foilMaskTex, shaderCfg);
  }
  return createSilverPrizmFrontMaterial(frontTex, foilMaskTex, shaderCfg);
}

function createCardBackMaterial(backTex, shaderCfg = {}, backFoilMaskTex = null) {
  if (shaderCfg?.type === 'golden_mirror') {
    return createGoldenMirrorBackMaterial(backTex, backFoilMaskTex || createFallbackMaskTexture(), shaderCfg);
  }
  const isSteelBack = shaderCfg?.type === 'stainless_steel';
  return new THREE.ShaderMaterial({
    uniforms: {
      uBackMap: { value: backTex },
      uSteelBack: { value: isSteelBack ? 1.0 : 0.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vUv = uv;
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPosition.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uBackMap;
      uniform float uSteelBack;

      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      float hash11(float p) {
        return fract(sin(p * 127.1) * 43758.5453123);
      }

      void main() {
        vec3 baseColor = texture2D(uBackMap, vUv, -0.75).rgb;
        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);

        vec3 L1 = normalize(vec3(-0.48, 0.58, 0.85));
        vec3 L2 = normalize(vec3(0.65, -0.25, 0.72));

        float ndotl1 = max(dot(N, L1), 0.0);
        float ndotl2 = max(dot(N, L2), 0.0);
        float ndotv = clamp(dot(N, V), 0.0, 1.0);

        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);

        float diffuse = 0.74 + 0.22 * ndotl1 + 0.08 * ndotl2;
        vec3 color = baseColor * diffuse;

        if (uSteelBack > 0.5) {
          float lum = dot(baseColor, vec3(0.299, 0.587, 0.114));
          float steelArea = smoothstep(0.32, 0.66, lum);
          float grain = hash11(floor(vUv.y * 1080.0)) - 0.5;
          float tilt = smoothstep(0.02, 0.32, 1.0 - ndotv);
          vec3 R = reflect(-V, N);
          float sweep = exp(-pow((fract((vUv.x * 0.78 + vUv.y * 0.45 + R.x * 1.25 - R.y * 0.60) * 0.55 + 0.25) - 0.5) * 4.8, 2.0));
          float metalSpec = (pow(max(dot(N, H1), 0.0), 22.0) * 0.75 + pow(max(dot(N, H2), 0.0), 20.0) * 0.50 + sweep * 0.55) * (0.94 + 0.14 * grain);
          color += baseColor * grain * 0.018 * steelArea;
          color += vec3(0.92, 0.96, 1.0) * metalSpec * steelArea * (0.06 + 0.94 * tilt) * 0.36;
          color += vec3(0.86, 0.92, 0.98) * pow(1.0 - ndotv, 2.6) * (0.04 + 0.22 * steelArea);
        } else {
          float satinSpec = pow(max(dot(N, H1), 0.0), 42.0) * 0.12;
          float fresnel = pow(1.0 - ndotv, 3.4) * 0.06;
          color += vec3(0.98, 0.98, 1.0) * (satinSpec + fresnel);
        }

        gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
      }
    `,
  });
}

function createPsaLabelMaterial(labelTex, holoRect) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: labelTex },
      uHoloRect: { value: new THREE.Vector4(holoRect.x0, holoRect.y0, holoRect.x1, holoRect.y1) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vUv = uv;
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPosition.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform vec4 uHoloRect;

      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      float hash21(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
      }

      void main() {
        vec3 baseColor = texture2D(uMap, vUv).rgb;
        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);

        vec3 L1 = normalize(vec3(-0.48, 0.58, 0.85));
        vec3 L2 = normalize(vec3(0.65, -0.25, 0.72));
        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);

        float ndotl1 = max(dot(N, L1), 0.0);
        float ndotl2 = max(dot(N, L2), 0.0);
        float diffuse = 0.82 + 0.20 * ndotl1 + 0.10 * ndotl2;
        vec3 color = baseColor * diffuse;

        float inX = step(uHoloRect.x, vUv.x) * step(vUv.x, uHoloRect.z);
        float inY = step(uHoloRect.y, vUv.y) * step(vUv.y, uHoloRect.w);
        float isFoil = inX * inY;
        if (isFoil > 0.5) {
          float lum = dot(baseColor, vec3(0.299, 0.587, 0.114));
          float silverPart = smoothstep(0.38, 0.62, lum);
          float sparkle = hash21(floor(vUv * vec2(260.0, 90.0)));
          vec3 R = reflect(-V, N);
          float angleGlint = pow(max(dot(N, H1), 0.0), 14.0) * 0.75 + pow(max(dot(N, H2), 0.0), 12.0) * 0.45;
          float foilShimmer = silverPart * (angleGlint * (0.65 + 0.7 * sparkle) + 0.14 * sin(R.x * 8.0 + vUv.x * 24.0) * sparkle);
          color += vec3(0.92, 0.96, 1.0) * max(foilShimmer, 0.0) * 0.65;
        }

        gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
      }
    `,
  });
}

function createAcrylicChassisMaterial(slabCfg) {
  const bevelS = 0.010;
  const halfW = slabCfg.width / 2;
  const halfH = slabCfg.height / 2;
  const cardHolePad = 0.024;
  const labelHolePad = 0.018;
  const cardHoleHalfW = slabCfg.cardWidth / 2 + cardHolePad;
  const cardHoleHalfH = slabCfg.cardHeight / 2 + cardHolePad;
  const labelHoleHalfW = slabCfg.labelWidth / 2 + labelHolePad;
  const labelHoleHalfH = slabCfg.labelHeight / 2 + labelHolePad;
  const dividerY = (slabCfg.cardCenterY + cardHoleHalfH + (slabCfg.labelCenterY - labelHoleHalfH)) * 0.5 + 0.012;

  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: true,
    side: THREE.FrontSide,
    uniforms: {
      uOuterHalf: { value: new THREE.Vector2(halfW + bevelS, halfH + bevelS) },
      uOuterRadius: { value: (slabCfg.cornerRadius || 0.085) + bevelS },
      uCardHole: { value: new THREE.Vector4(cardHoleHalfW, cardHoleHalfH, 0.0, slabCfg.cardCenterY) },
      uLabelHole: { value: new THREE.Vector4(labelHoleHalfW, labelHoleHalfH, 0.0, slabCfg.labelCenterY) },
      uDividerY: { value: dividerY },
      uSlabHalfThick: { value: slabCfg.thickness * 0.5 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      varying vec3 vLocalPos;
      varying vec3 vLocalNormal;

      void main() {
        vLocalPos = position;
        vLocalNormal = normal;
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPosition.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec2 uOuterHalf;
      uniform float uOuterRadius;
      uniform vec4 uCardHole;
      uniform vec4 uLabelHole;
      uniform float uDividerY;
      uniform float uSlabHalfThick;

      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      varying vec3 vLocalPos;
      varying vec3 vLocalNormal;

      float hash21(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }

      float valueNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }

      float sdRoundBox(vec2 p, vec2 b, float r) {
        vec2 q = abs(p) - b + vec2(r);
        return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
      }

      float sdSegment(vec2 p, vec2 a, vec2 b) {
        vec2 pa = p - a;
        vec2 ba = b - a;
        float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
        return length(pa - ba * h);
      }

      float gaussianBand(float x, float center, float halfWidth) {
        float t = (x - center) / max(halfWidth, 1e-5);
        return exp(-t * t);
      }

      float boxPulse(float x, float lo, float hi, float soft) {
        return smoothstep(lo - soft, lo + soft, x) * (1.0 - smoothstep(hi - soft, hi + soft, x));
      }

      float embossPsaMark(vec2 uv) {
        // Subtle italicized "PSA" molded mark in bottom-right margin
        vec2 p = vec2(uv.x - uv.y * 0.22, uv.y);
        float d = 10.0;
        // P
        d = min(d, sdSegment(p, vec2(-0.78, -0.45), vec2(-0.78, 0.45)));
        d = min(d, sdSegment(p, vec2(-0.78, 0.45), vec2(-0.38, 0.45)));
        d = min(d, sdSegment(p, vec2(-0.38, 0.45), vec2(-0.34, 0.22)));
        d = min(d, sdSegment(p, vec2(-0.34, 0.22), vec2(-0.40, 0.02)));
        d = min(d, sdSegment(p, vec2(-0.40, 0.02), vec2(-0.78, 0.02)));
        // S
        d = min(d, sdSegment(p, vec2(0.20, 0.42), vec2(-0.14, 0.45)));
        d = min(d, sdSegment(p, vec2(-0.14, 0.45), vec2(-0.20, 0.14)));
        d = min(d, sdSegment(p, vec2(-0.20, 0.14), vec2(0.18, -0.04)));
        d = min(d, sdSegment(p, vec2(0.18, -0.04), vec2(0.14, -0.42)));
        d = min(d, sdSegment(p, vec2(0.14, -0.42), vec2(-0.22, -0.44)));
        // A
        d = min(d, sdSegment(p, vec2(0.32, -0.45), vec2(0.56, 0.45)));
        d = min(d, sdSegment(p, vec2(0.56, 0.45), vec2(0.80, -0.45)));
        d = min(d, sdSegment(p, vec2(0.41, -0.10), vec2(0.71, -0.10)));
        return 1.0 - smoothstep(0.055, 0.135, d);
      }

      float embossMoldNum(vec2 p) {
        // Subtle "11" cavity mark molded in bottom-left margin
        float d = 10.0;
        d = min(d, sdSegment(p, vec2(-0.28, -0.42), vec2(-0.28, 0.42)));
        d = min(d, sdSegment(p, vec2(-0.42, 0.25), vec2(-0.28, 0.42)));
        d = min(d, sdSegment(p, vec2(0.26, -0.42), vec2(0.26, 0.42)));
        d = min(d, sdSegment(p, vec2(0.12, 0.25), vec2(0.26, 0.42)));
        return 1.0 - smoothstep(0.06, 0.15, d);
      }

      void main() {
        vec2 p = vLocalPos.xy;
        vec3 baseN = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float ndotv = clamp(abs(dot(baseN, V)), 0.0, 1.0);
        float fresnel = pow(max(1.0 - ndotv, 0.0), 2.15);

        float isSideOrBevel = 1.0 - smoothstep(0.62, 0.94, abs(vLocalNormal.z));
        float isFrontFace = smoothstep(0.008, 0.04, vLocalPos.z);

        // Exact signed distances to outer silhouette, card hole, and label hole
        float dOuter = sdRoundBox(p, uOuterHalf, uOuterRadius);
        float outerIn = max(-dOuter, 0.0);

        float dCard = sdRoundBox(p - vec2(uCardHole.z, uCardHole.w), uCardHole.xy, 0.012);
        float dLabel = sdRoundBox(p - vec2(uLabelHole.z, uLabelHole.w), uLabelHole.xy, 0.012);
        float cardOut = max(dCard, 0.0);
        float labelOut = max(dLabel, 0.0);

        // Corner proximity boosts milky scattering where orthogonal walls/welds overlap
        float outerCornerX = smoothstep(uOuterHalf.x - 0.34, uOuterHalf.x - 0.05, abs(p.x));
        float outerCornerY = smoothstep(uOuterHalf.y - 0.34, uOuterHalf.y - 0.05, abs(p.y));
        float outerCorner = outerCornerX * outerCornerY;

        vec2 cp = abs(p - vec2(uCardHole.z, uCardHole.w));
        float cardCorner = smoothstep(uCardHole.x - 0.16, uCardHole.x + 0.01, cp.x) *
                           smoothstep(uCardHole.y - 0.16, uCardHole.y + 0.01, cp.y);

        vec2 lp = abs(p - vec2(uLabelHole.z, uLabelHole.w));
        float labelCorner = smoothstep(uLabelHole.x - 0.16, uLabelHole.x + 0.01, lp.x) *
                            smoothstep(uLabelHole.y - 0.16, uLabelHole.y + 0.01, lp.y);

        // Structural zones (matching real PSA polycarbonate ultrasonic slab cross-section)
        float outerRimLip = 1.0 - smoothstep(0.010, 0.025, outerIn);
        float outerClearTrough = boxPulse(outerIn, 0.020, 0.048, 0.008);
        float weldBand = boxPulse(outerIn, 0.048, 0.122, 0.010);
        float weldOuterRidge = gaussianBand(outerIn, 0.052, 0.010);
        float weldInnerRidge = gaussianBand(outerIn, 0.118, 0.011);
        float weldInnerShadow = gaussianBand(outerIn, 0.132, 0.010);

        // Raised inner card-well retaining rail (0.044 wide, frames the recessed air-gap moat)
        float cardRail = boxPulse(cardOut, 0.0, 0.044, 0.006);
        float cardRailInnerLip = gaussianBand(cardOut, 0.005, 0.008);
        float cardRailOuterRidge = gaussianBand(cardOut, 0.041, 0.009);
        float cardRailShadow = gaussianBand(cardOut, 0.053, 0.010);

        // Raised inner label-well retaining rail (0.036 wide)
        float labelRail = boxPulse(labelOut, 0.0, 0.036, 0.006);
        float labelRailInnerLip = gaussianBand(labelOut, 0.005, 0.007);
        float labelRailOuterRidge = gaussianBand(labelOut, 0.033, 0.008);
        float labelRailShadow = gaussianBand(labelOut, 0.044, 0.009);

        // Horizontal ultrasonic divider rib between label well and card well
        float inDividerSpan = 1.0 - smoothstep(uOuterHalf.x - 0.126, uOuterHalf.x - 0.104, abs(p.x));
        float divDist = abs(p.y - uDividerY);
        float dividerBody = (1.0 - smoothstep(0.028, 0.040, divDist)) * inDividerSpan;
        float dividerRidges = (gaussianBand(p.y, uDividerY + 0.031, 0.008) +
                               gaussianBand(p.y, uDividerY - 0.031, 0.008)) * inDividerSpan;
        float dividerCenterChannel = gaussianBand(p.y, uDividerY, 0.012) * inDividerSpan;
        float dividerShadow = (gaussianBand(p.y, uDividerY + 0.046, 0.009) +
                               gaussianBand(p.y, uDividerY - 0.046, 0.009)) * inDividerSpan;

        // Multi-scale molded micro-frost stipple (finer in weld seam, satin in flat field)
        float fineSpeck = hash21(floor(p * 180.0 + vLocalPos.z * 95.0)) - 0.5;
        float satinNoise = valueNoise(p * 48.0 + vec2(vLocalPos.z * 14.0)) - 0.5;
        float weldStipple = (valueNoise(vec2(p.x * 95.0, p.y * 95.0)) - 0.5) * 0.65 + fineSpeck * 0.55;
        float weldBandsTex = sin(outerIn * 210.0) * 0.5 + 0.5;

        // Analytical height gradient for subtle 3D catch-light on molded ribs and weld edges
        float ridgeGradScale = (1.0 - isSideOrBevel) * 0.28;
        vec2 nGrad = vec2(0.0);
        if (abs(vLocalNormal.z) > 0.5) {
          float dxEdge = abs(p.x) - uOuterHalf.x;
          float dyEdge = abs(p.y) - uOuterHalf.y;
          float onSide = step(dyEdge, dxEdge);
          nGrad += vec2(sign(p.x) * onSide, sign(p.y) * (1.0 - onSide)) * (weldOuterRidge - weldInnerRidge) * 0.65;
          nGrad.y += ((p.y - uDividerY) / max(divDist, 0.008)) * dividerRidges * 0.72;
        }
        vec3 N = normalize(baseN + vec3(nGrad * ridgeGradScale, 0.0));

        // Neutral daylight studio rig (avoids artificial blue cast)
        vec3 L1 = normalize(vec3(-0.48, 0.64, 0.84));
        vec3 L2 = normalize(vec3(0.68, -0.20, 0.70));
        vec3 L3 = normalize(vec3(0.05, 0.90, -0.42));
        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);
        vec3 H3 = normalize(L3 + V);

        float diff = 0.64 + 0.20 * max(dot(N, L1), 0.0) + 0.11 * max(dot(N, L2), 0.0) + 0.08 * max(dot(N, L3), 0.0);
        float verticalTone = 0.95 + 0.08 * clamp(p.y / uOuterHalf.y, -1.0, 1.0);
        diff *= verticalTone;

        // Subtle molded embossed marks on front bottom satin margin only
        float embossHighlight = 0.0;
        float embossShadow = 0.0;
        if (isFrontFace > 0.1 && isSideOrBevel < 0.25) {
          vec2 psaPos = (p - vec2(uOuterHalf.x - 0.34, -uOuterHalf.y + 0.225)) / vec2(0.115, 0.072);
          float inPsa = step(abs(psaPos.x), 1.15) * step(abs(psaPos.y), 1.0);
          if (inPsa > 0.5) {
            float m = embossPsaMark(psaPos);
            float mUp = embossPsaMark(psaPos + vec2(0.06, -0.09));
            embossHighlight += m * isFrontFace * 0.15;
            embossShadow += max(mUp - m, 0.0) * isFrontFace * 0.12;
          }
          vec2 numPos = (p - vec2(-uOuterHalf.x + 0.32, -uOuterHalf.y + 0.225)) / vec2(0.080, 0.062);
          float inNum = step(abs(numPos.x), 1.1) * step(abs(numPos.y), 1.0);
          if (inNum > 0.5) {
            float n = embossMoldNum(numPos);
            float nUp = embossMoldNum(numPos + vec2(0.08, -0.10));
            embossHighlight += n * isFrontFace * 0.14;
            embossShadow += max(nUp - n, 0.0) * isFrontFace * 0.10;
          }
        }

        // Compose overlap/frosted-white weight vs transparent single-wall satin field
        float overlapMask = clamp(
          weldBand * (0.72 + 0.24 * weldBandsTex + 0.16 * outerCorner) +
          cardRail * (0.82 + 0.16 * cardCorner) +
          labelRail * (0.76 + 0.16 * labelCorner) +
          dividerBody * (0.70 - 0.20 * dividerCenterChannel),
          0.0,
          1.0
        );
        float ridgeBoost = clamp(
          weldOuterRidge * 0.72 +
          weldInnerRidge * 0.80 +
          cardRailInnerLip * 0.88 +
          cardRailOuterRidge * 0.62 +
          labelRailInnerLip * 0.80 +
          labelRailOuterRidge * 0.58 +
          dividerRidges * 0.72 +
          outerRimLip * 0.52,
          0.0,
          1.0
        );
        float shadowTrough = clamp(
          outerClearTrough * 0.58 +
          weldInnerShadow * 0.34 +
          cardRailShadow * 0.44 +
          labelRailShadow * 0.36 +
          dividerShadow * 0.32,
          0.0,
          1.0
        );

        // Single-wall flat polycarbonate is neutral translucent frosted gray-silver (NOT slate blue!)
        vec3 satinCol = vec3(0.84, 0.85, 0.86) + vec3(satinNoise * 0.048 + fineSpeck * 0.032);
        vec3 troughCol = vec3(0.50, 0.52, 0.55);
        // Overlapping welds, rails, tabs & sidewalls scatter neutral creamy/cool frosted white
        vec3 overlapCol = vec3(0.92, 0.93, 0.94) + vec3(weldStipple * 0.055);
        vec3 ridgeCol = vec3(0.96, 0.97, 0.98);
        vec3 sideCol = vec3(0.89, 0.90, 0.92) + vec3(fineSpeck * 0.025);

        vec3 baseCol = mix(satinCol, troughCol, shadowTrough * 0.68);
        baseCol = mix(baseCol, overlapCol, overlapMask * 0.88);
        baseCol = mix(baseCol, ridgeCol, ridgeBoost * 0.72);
        baseCol = mix(baseCol, sideCol, isSideOrBevel);
        baseCol = clamp(baseCol + vec3(embossHighlight - embossShadow), 0.0, 1.0);

        vec3 color = baseCol * diff;

        // Subtle crisp glossy highlights on bevels, weld ridges, and tilted planes
        float specSharp = pow(max(dot(N, H1), 0.0), 76.0) * 0.48 +
                          pow(max(dot(N, H2), 0.0), 48.0) * 0.24 +
                          pow(max(dot(N, H3), 0.0), 56.0) * 0.16;
        float specBroad = pow(max(dot(N, H1), 0.0), 20.0) * 0.10;
        float edgeSheen = fresnel * (0.20 + 0.34 * isSideOrBevel + 0.18 * ridgeBoost);
        color += vec3(0.98, 0.99, 1.0) * (specSharp + specBroad + edgeSheen * 0.52);

        // Alpha encodes optical thickness: transparent single-wall satin field vs milky white overlap
        float flatAlpha = 0.165 + satinNoise * 0.018 + fineSpeck * 0.012;
        flatAlpha = mix(flatAlpha, 0.115, shadowTrough * 0.62);
        float weldAndRailAlpha = mix(flatAlpha, 0.47 + 0.08 * outerCorner + weldStipple * 0.032, overlapMask);
        float ridgeAlpha = mix(weldAndRailAlpha, 0.72, ridgeBoost * 0.68);
        float sideAlpha = 0.54 + 0.18 * fresnel;

        float alpha = mix(ridgeAlpha, sideAlpha, isSideOrBevel);
        alpha += fresnel * (0.14 + 0.12 * overlapMask) + specSharp * 0.16 + embossHighlight * 0.12;
        alpha = clamp(alpha, 0.10, 0.86);

        gl_FragColor = vec4(clamp(color, 0.0, 1.0), alpha);
      }
    `,
  });
}

function createAcrylicGlassPlateMaterial(slabCfg) {
  const halfW = slabCfg.width / 2;
  const halfH = slabCfg.height / 2;
  const cardHolePad = 0.024;
  const labelHolePad = 0.018;
  const dividerY =
    (slabCfg.cardCenterY + (slabCfg.cardHeight / 2 + cardHolePad) +
      (slabCfg.labelCenterY - (slabCfg.labelHeight / 2 + labelHolePad))) * 0.5 + 0.012;

  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    uniforms: {
      uSlabHalfSize: { value: new THREE.Vector2(halfW, halfH) },
      uOuterRadius: { value: (slabCfg.cornerRadius || 0.085) + 0.008 },
      uCardBox: {
        value: new THREE.Vector4(slabCfg.cardWidth / 2, slabCfg.cardHeight / 2, 0.0, slabCfg.cardCenterY),
      },
      uLabelBox: {
        value: new THREE.Vector4(slabCfg.labelWidth / 2, slabCfg.labelHeight / 2, 0.0, slabCfg.labelCenterY),
      },
      uDividerY: { value: dividerY },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec2 vLocalXY;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vUv = uv;
        vLocalXY = position.xy;
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPosition.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec2 uSlabHalfSize;
      uniform float uOuterRadius;
      uniform vec4 uCardBox;
      uniform vec4 uLabelBox;
      uniform float uDividerY;

      varying vec2 vUv;
      varying vec2 vLocalXY;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      float sdBox(vec2 p, vec2 b) {
        vec2 d = abs(p) - b;
        return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
      }

      float sdRoundBox(vec2 p, vec2 b, float r) {
        vec2 q = abs(p) - b + vec2(r);
        return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
      }

      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);

        vec3 L1 = normalize(vec3(-0.46, 0.62, 0.85));
        vec3 L2 = normalize(vec3(0.66, -0.22, 0.72));
        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);

        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        float fresnel = pow(max(1.0 - ndotv, 0.0), 3.0);

        vec3 R = reflect(-V, N);
        float diag = (vUv.x * 0.85 + vUv.y * 0.55) + R.x * 0.65 - R.y * 0.45;
        float glassStreak1 = exp(-pow((fract(diag * 0.55 + 0.15) - 0.5) * 9.0, 2.0)) * 0.13;
        float glassStreak2 = exp(-pow((fract(diag * 0.55 + 0.58) - 0.5) * 16.0, 2.0)) * 0.07;
        float tiltMask = smoothstep(0.05, 0.36, 1.0 - ndotv) * 0.82 + 0.06;

        // Straight-on view stays crystal-clear over card & PSA label
        float dCardRaw = sdBox(vLocalXY - vec2(uCardBox.z, uCardBox.w), uCardBox.xy);
        float dLabelRaw = sdBox(vLocalXY - vec2(uLabelBox.z, uLabelBox.w), uLabelBox.xy);
        float overContent = 1.0 - smoothstep(-0.03, 0.035, min(dCardRaw, dLabelRaw));
        float contentClear = mix(1.0, 0.24 + 0.76 * smoothstep(0.09, 0.38, 1.0 - ndotv), overContent);

        float spec = (pow(max(dot(N, H1), 0.0), 104.0) * 0.38 + pow(max(dot(N, H2), 0.0), 70.0) * 0.16) * contentClear;

        // Crisp glossy outer shell step lines offset in Z for real 3D parallax over the chassis
        float dOuter = sdRoundBox(vLocalXY, uSlabHalfSize - vec2(0.004), uOuterRadius);
        float outerGlint = exp(-pow(abs(dOuter + 0.008) / 0.009, 2.0)) * 0.46;
        float outerWeldLine = exp(-pow(abs(dOuter + 0.048) / 0.008, 2.0)) * 0.28;
        float innerWeldLine = exp(-pow(abs(dOuter + 0.118) / 0.009, 2.0)) * 0.24;

        float dCard = sdRoundBox(vLocalXY - vec2(uCardBox.z, uCardBox.w), uCardBox.xy + vec2(0.028), 0.014);
        float cardRim = exp(-pow(abs(dCard) / 0.010, 2.0)) * 0.36;

        float dLabel = sdRoundBox(vLocalXY - vec2(uLabelBox.z, uLabelBox.w), uLabelBox.xy + vec2(0.021), 0.013);
        float labelRim = exp(-pow(abs(dLabel) / 0.009, 2.0)) * 0.30;

        float divEdge = abs(abs(vLocalXY.y - uDividerY) - 0.031);
        float inSlabX = 1.0 - smoothstep(uSlabHalfSize.x - 0.125, uSlabHalfSize.x - 0.105, abs(vLocalXY.x));
        float dividerGroove = exp(-pow(divEdge / 0.009, 2.0)) * inSlabX * 0.24;

        float ridges = clamp(outerGlint + outerWeldLine + innerWeldLine + cardRim + labelRim + dividerGroove, 0.0, 1.0);
        float ridgeLight = ridges * (0.42 + 0.56 * max(dot(N, H1), 0.0) + 0.38 * fresnel);

        float baseClear = mix(0.016, 0.006, overContent);
        float glassAlpha = baseClear + (glassStreak1 + glassStreak2) * tiltMask * contentClear + spec * 0.44 + fresnel * 0.16 + ridgeLight * 0.34;
        glassAlpha = clamp(glassAlpha, 0.0, 0.58);

        vec3 glassColor = vec3(0.96, 0.97, 0.99) * (0.90 + 0.16 * spec) + vec3(0.92, 0.94, 0.97) * ridgeLight * 0.20;
        gl_FragColor = vec4(clamp(glassColor, 0.0, 1.0), glassAlpha);
      }
    `,
  });
}

function createDiamondCardWellHolePath(cx, cy, width, height, cornerNotch = 0.095, pocketOut = 0.048) {
  const x0 = cx - width / 2;
  const x1 = cx + width / 2;
  const y0 = cy - height / 2;
  const y1 = cy + height / 2;
  const c = cornerNotch;
  const d = pocketOut;
  const hole = new THREE.Path();
  // Clockwise winding (matches createRectHolePath) with 45-deg diamond corner pockets protecting sharp card corners
  hole.moveTo(x0 + c, y0);
  hole.lineTo(x0 + 0.014, y0 - d);
  hole.lineTo(x0 - d, y0 + 0.014);
  hole.lineTo(x0, y0 + c);
  hole.lineTo(x0, y1 - c);
  hole.lineTo(x0 - d, y1 - 0.014);
  hole.lineTo(x0 + 0.014, y1 + d);
  hole.lineTo(x0 + c, y1);
  hole.lineTo(x1 - c, y1);
  hole.lineTo(x1 - 0.014, y1 + d);
  hole.lineTo(x1 + d, y1 - 0.014);
  hole.lineTo(x1, y1 - c);
  hole.lineTo(x1, y0 + c);
  hole.lineTo(x1 + d, y0 + 0.014);
  hole.lineTo(x1 - 0.014, y0 - d);
  hole.lineTo(x1 - c, y0);
  hole.closePath();
  return hole;
}

function createOneTouchAcrylicChassisMaterial(slabCfg) {
  const bevelS = 0.009;
  const halfW = slabCfg.width / 2;
  const halfH = slabCfg.height / 2;
  const isVertical = slabCfg.height > slabCfg.width;
  const cardCx = slabCfg.cardCenterX ?? (isVertical ? 0.0 : -0.14);
  const cardCy = slabCfg.cardCenterY ?? (isVertical ? -0.14 : 0.0);
  const cardHoleHalfW = (slabCfg.cardWidth + 0.046) / 2;
  const cardHoleHalfH = (slabCfg.cardHeight + 0.046) / 2;
  const magX = slabCfg.magnetX ?? (isVertical ? 0.0 : halfW - 0.30);
  const magY = slabCfg.magnetY ?? (isVertical ? halfH - 0.30 : 0.0);
  const magR = slabCfg.magnetRadius ?? 0.155;
  const hinge1 = isVertical ? new THREE.Vector2(-0.90, -halfH + 0.12) : new THREE.Vector2(-halfW + 0.12, -0.90);
  const hinge2 = isVertical ? new THREE.Vector2(0.90, -halfH + 0.12) : new THREE.Vector2(-halfW + 0.12, 0.90);
  const hingeHalf = isVertical ? new THREE.Vector2(0.145, 0.064) : new THREE.Vector2(0.064, 0.145);

  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    uniforms: {
      uOuterHalf: { value: new THREE.Vector2(halfW + bevelS, halfH + bevelS) },
      uOuterRadius: { value: (slabCfg.cornerRadius ?? 0.065) + bevelS },
      uCardHole: { value: new THREE.Vector4(cardHoleHalfW, cardHoleHalfH, cardCx, cardCy) },
      uMagnet: { value: new THREE.Vector3(magX, magY, magR) },
      uHinge1: { value: hinge1 },
      uHinge2: { value: hinge2 },
      uHingeHalf: { value: hingeHalf },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      varying vec3 vLocalPos;
      varying vec3 vLocalNormal;

      void main() {
        vLocalPos = position;
        vLocalNormal = normal;
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPosition.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec2 uOuterHalf;
      uniform float uOuterRadius;
      uniform vec4 uCardHole;
      uniform vec3 uMagnet;
      uniform vec2 uHinge1;
      uniform vec2 uHinge2;
      uniform vec2 uHingeHalf;

      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      varying vec3 vLocalPos;
      varying vec3 vLocalNormal;

      float hash21(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }

      float sdBox(vec2 p, vec2 b) {
        vec2 d = abs(p) - b;
        return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
      }

      float sdRoundBox(vec2 p, vec2 b, float r) {
        vec2 q = abs(p) - b + vec2(r);
        return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
      }

      float sdDiamondWell(vec2 p, vec4 cardHole) {
        vec2 q = abs(p - vec2(cardHole.z, cardHole.w));
        float dRect = sdBox(q, cardHole.xy);
        vec2 qc = q - vec2(cardHole.x - 0.014, cardHole.y - 0.014);
        vec2 qrot = vec2(qc.x + qc.y, qc.x - qc.y) * 0.70710678;
        float dPocket = sdBox(qrot, vec2(0.047, 0.047));
        return min(dRect, dPocket);
      }

      float gaussianBand(float x, float center, float halfWidth) {
        float t = (x - center) / max(halfWidth, 1e-5);
        return exp(-t * t);
      }

      float boxPulse(float x, float lo, float hi, float soft) {
        return smoothstep(lo - soft, lo + soft, x) * (1.0 - smoothstep(hi - soft, hi + soft, x));
      }

      void main() {
        vec2 p = vLocalPos.xy;
        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float ndotv = clamp(abs(dot(N, V)), 0.0, 1.0);
        float fresnel = pow(max(1.0 - ndotv, 0.0), 2.35);

        float isSideOrBevel = 1.0 - smoothstep(0.64, 0.95, abs(vLocalNormal.z));

        // Distances from thick crystal outer perimeter, diamond-cut card well, magnet socket, and hinge nests
        float dOuter = sdRoundBox(p, uOuterHalf, uOuterRadius);
        float outerIn = max(-dOuter, 0.0);

        float dWell = sdDiamondWell(p, uCardHole);
        float wellOut = max(dWell, 0.0);

        float dMag = length(p - uMagnet.xy) - uMagnet.z;
        float dHinge = min(sdBox(p - uHinge1, uHingeHalf), sdBox(p - uHinge2, uHingeHalf));

        // Structural optical zones (crystal clear flat face vs frosted-white overlapping walls/steps)
        float outerChamfer = 1.0 - smoothstep(0.010, 0.024, outerIn);
        float outerClearSlot = boxPulse(outerIn, 0.020, 0.044, 0.007);
        float outerStepFlange = boxPulse(outerIn, 0.044, 0.092, 0.009);
        float outerStepOuterRidge = gaussianBand(outerIn, 0.048, 0.009);
        float outerStepInnerRidge = gaussianBand(outerIn, 0.089, 0.010);

        float cornerGlow = smoothstep(uOuterHalf.x - 0.28, uOuterHalf.x - 0.03, abs(p.x)) *
                           smoothstep(uOuterHalf.y - 0.28, uOuterHalf.y - 0.03, abs(p.y));

        // Card-well retaining lip wrapping tightly around the 45-deg diamond corner pockets
        float wellLip = boxPulse(wellOut, 0.0, 0.038, 0.006);
        float wellInnerEdge = gaussianBand(wellOut, 0.004, 0.007);
        float wellOuterEdge = gaussianBand(wellOut, 0.035, 0.008);
        float wellShadowSlot = gaussianBand(wellOut, 0.046, 0.009);

        // Frosted-white cylindrical magnet socket collar & subtle hinge interlock cavities
        float magCollar = boxPulse(dMag, -0.006, 0.056, 0.008);
        float magOuterRidge = gaussianBand(dMag, 0.050, 0.009);
        float magInnerRidge = gaussianBand(dMag, 0.004, 0.007);
        float hingeSocket = boxPulse(dHinge, -0.022, 0.028, 0.008);
        float hingeRim = gaussianBand(dHinge, 0.012, 0.008);

        // Sidewall midplane parting line where the two magnetic halves meet
        float partingLine = gaussianBand(vLocalPos.z, 0.0, 0.010) * isSideOrBevel;

        float fineFrost = (hash21(floor(p * 175.0 + vLocalPos.z * 90.0)) - 0.5) * 0.028;

        // Neutral crystal studio lighting (clean cool-white acrylic, no dull blue-grey slab look)
        vec3 L1 = normalize(vec3(-0.48, 0.64, 0.85));
        vec3 L2 = normalize(vec3(0.68, -0.22, 0.70));
        vec3 L3 = normalize(vec3(0.08, 0.88, -0.44));
        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);
        vec3 H3 = normalize(L3 + V);

        float diff = 0.66 + 0.19 * max(dot(N, L1), 0.0) + 0.11 * max(dot(N, L2), 0.0) + 0.08 * max(dot(N, L3), 0.0);

        float overlapMask = clamp(
          outerStepFlange * (0.72 + 0.22 * cornerGlow) +
          wellLip * 0.86 +
          magCollar * 0.84 +
          hingeSocket * 0.52,
          0.0,
          1.0
        );
        float ridgeBoost = clamp(
          outerChamfer * 0.68 +
          outerStepOuterRidge * 0.76 +
          outerStepInnerRidge * 0.62 +
          wellInnerEdge * 0.90 +
          wellOuterEdge * 0.64 +
          magOuterRidge * 0.72 +
          magInnerRidge * 0.82 +
          hingeRim * 0.50 +
          partingLine * 0.68,
          0.0,
          1.0
        );
        float shadowTrough = clamp(outerClearSlot * 0.66 + wellShadowSlot * 0.44, 0.0, 1.0);

        // Crystal-clear acrylic field stays bright-neutral and very transparent
        vec3 clearCol = vec3(0.84, 0.86, 0.89);
        vec3 troughCol = vec3(0.46, 0.49, 0.54);
        // Overlapping thick walls, diamond pocket rims & magnet socket scatter crisp frosted white
        vec3 overlapCol = vec3(0.93, 0.94, 0.96) + vec3(fineFrost);
        vec3 ridgeCol = vec3(0.97, 0.98, 1.0);
        vec3 sideCol = vec3(0.90, 0.92, 0.95) + vec3(fineFrost * 0.7);

        vec3 baseCol = mix(clearCol, troughCol, shadowTrough * 0.70);
        baseCol = mix(baseCol, overlapCol, overlapMask * 0.88);
        baseCol = mix(baseCol, ridgeCol, ridgeBoost * 0.74);
        baseCol = mix(baseCol, sideCol, isSideOrBevel);

        vec3 color = baseCol * diff;

        float spec1 = pow(max(dot(N, H1), 0.0), 82.0) * 0.52;
        float spec2 = pow(max(dot(N, H2), 0.0), 50.0) * 0.24;
        float spec3 = pow(max(dot(N, H3), 0.0), 60.0) * 0.18;
        color += vec3(0.98, 0.99, 1.0) * (spec1 + spec2 + spec3);
        color += vec3(0.93, 0.95, 0.99) * fresnel * (0.20 + 0.34 * isSideOrBevel + 0.16 * ridgeBoost);

        // Clearer than PSA in the flat body (~0.105), distinctly milky white at overlapping rims (~0.38..0.72)
        float flatAlpha = 0.105;
        flatAlpha = mix(flatAlpha, 0.075, shadowTrough * 0.65);
        float overlapAlpha = mix(flatAlpha, 0.39 + 0.07 * cornerGlow + fineFrost * 0.5, overlapMask);
        float ridgeAlpha = mix(overlapAlpha, 0.68, ridgeBoost * 0.68);
        float sideAlpha = 0.46 + 0.22 * fresnel + 0.18 * partingLine;

        float alpha = mix(ridgeAlpha, sideAlpha, isSideOrBevel);
        alpha += fresnel * (0.14 + 0.12 * overlapMask) + spec1 * 0.18;
        alpha = clamp(alpha, 0.06, 0.82);

        gl_FragColor = vec4(clamp(color, 0.0, 1.0), alpha);
      }
    `,
  });
}

function createOneTouchGlassPlateMaterial(slabCfg, flipX = false) {
  const halfW = slabCfg.width / 2;
  const halfH = slabCfg.height / 2;
  const isVertical = slabCfg.height > slabCfg.width;
  const xSign = flipX ? -1.0 : 1.0;
  const cardCx = (slabCfg.cardCenterX ?? (isVertical ? 0.0 : -0.14)) * xSign;
  const cardCy = slabCfg.cardCenterY ?? (isVertical ? -0.14 : 0.0);
  const cardHoleHalfW = (slabCfg.cardWidth + 0.046) / 2;
  const cardHoleHalfH = (slabCfg.cardHeight + 0.046) / 2;
  const magX = (slabCfg.magnetX ?? (isVertical ? 0.0 : halfW - 0.30)) * xSign;
  const magY = slabCfg.magnetY ?? (isVertical ? halfH - 0.30 : 0.0);
  const magR = slabCfg.magnetRadius ?? 0.155;

  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    uniforms: {
      uSlabHalfSize: { value: new THREE.Vector2(halfW, halfH) },
      uOuterRadius: { value: (slabCfg.cornerRadius ?? 0.065) + 0.008 },
      uCardBox: {
        value: new THREE.Vector4(slabCfg.cardWidth / 2, slabCfg.cardHeight / 2, cardCx, cardCy),
      },
      uCardHole: {
        value: new THREE.Vector4(cardHoleHalfW, cardHoleHalfH, cardCx, cardCy),
      },
      uMagnet: { value: new THREE.Vector3(magX, magY, magR) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec2 vLocalXY;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vUv = uv;
        vLocalXY = position.xy;
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPosition.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec2 uSlabHalfSize;
      uniform float uOuterRadius;
      uniform vec4 uCardBox;
      uniform vec4 uCardHole;
      uniform vec3 uMagnet;

      varying vec2 vUv;
      varying vec2 vLocalXY;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      float sdBox(vec2 p, vec2 b) {
        vec2 d = abs(p) - b;
        return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
      }

      float sdRoundBox(vec2 p, vec2 b, float r) {
        vec2 q = abs(p) - b + vec2(r);
        return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
      }

      float sdDiamondWell(vec2 p, vec4 cardHole) {
        vec2 q = abs(p - vec2(cardHole.z, cardHole.w));
        float dRect = sdBox(q, cardHole.xy);
        vec2 qc = q - vec2(cardHole.x - 0.014, cardHole.y - 0.014);
        vec2 qrot = vec2(qc.x + qc.y, qc.x - qc.y) * 0.70710678;
        float dPocket = sdBox(qrot, vec2(0.047, 0.047));
        return min(dRect, dPocket);
      }

      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);

        vec3 L1 = normalize(vec3(-0.46, 0.62, 0.85));
        vec3 L2 = normalize(vec3(0.66, -0.22, 0.72));
        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);

        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        float fresnel = pow(max(1.0 - ndotv, 0.0), 3.0);

        // Crystal-clear UV acrylic window over the card; soft glassy streak when tilted
        vec3 R = reflect(-V, N);
        float diag = (vUv.x * 0.85 + vUv.y * 0.55) + R.x * 0.72 - R.y * 0.45;
        float glassStreak1 = exp(-pow((fract(diag * 0.52 + 0.14) - 0.5) * 9.5, 2.0)) * 0.11;
        float glassStreak2 = exp(-pow((fract(diag * 0.52 + 0.57) - 0.5) * 16.0, 2.0)) * 0.055;
        float tiltMask = smoothstep(0.05, 0.38, 1.0 - ndotv) * 0.85 + 0.05;

        float dCardRaw = sdBox(vLocalXY - vec2(uCardBox.z, uCardBox.w), uCardBox.xy);
        float overCard = 1.0 - smoothstep(-0.035, 0.035, dCardRaw);
        float cardClearFactor = mix(1.0, 0.20 + 0.80 * smoothstep(0.09, 0.38, 1.0 - ndotv), overCard);

        float spec = (pow(max(dot(N, H1), 0.0), 112.0) * 0.34 + pow(max(dot(N, H2), 0.0), 76.0) * 0.14) * cardClearFactor;

        // Crisp outer crystal bevel, stepped nesting line, diamond-pocket card well rim, and magnet ring
        float dOuter = sdRoundBox(vLocalXY, uSlabHalfSize - vec2(0.004), uOuterRadius);
        float outerGlint = exp(-pow(abs(dOuter + 0.008) / 0.009, 2.0)) * 0.44;
        float outerStep = exp(-pow(abs(dOuter + 0.048) / 0.009, 2.0)) * 0.26;
        float innerBevel = exp(-pow(abs(dOuter + 0.089) / 0.009, 2.0)) * 0.20;

        float dWell = sdDiamondWell(vLocalXY, uCardHole);
        float cardRim = exp(-pow(abs(dWell - 0.006) / 0.010, 2.0)) * 0.36;

        float dMag = abs(length(vLocalXY - uMagnet.xy) - (uMagnet.z + 0.048));
        float magRing = exp(-pow(dMag / 0.010, 2.0)) * 0.30;

        float ridges = clamp(outerGlint + outerStep + innerBevel + cardRim + magRing, 0.0, 1.0);
        float ridgeLight = ridges * (0.42 + 0.56 * max(dot(N, H1), 0.0) + 0.36 * fresnel);

        float baseClear = mix(0.012, 0.005, overCard);
        float glassAlpha = baseClear + (glassStreak1 + glassStreak2) * tiltMask * cardClearFactor + spec * 0.40 + fresnel * 0.15 + ridgeLight * 0.32;
        glassAlpha = clamp(glassAlpha, 0.0, 0.54);

        vec3 glassColor = vec3(0.95, 0.97, 1.0) * (0.90 + 0.16 * spec) + vec3(0.92, 0.95, 0.98) * ridgeLight * 0.20;
        gl_FragColor = vec4(clamp(glassColor, 0.0, 1.0), glassAlpha);
      }
    `,
  });
}

function createPaniniSealCanvasTexture(kind, vertical = false) {
  const c = document.createElement('canvas');
  if (vertical) {
    c.width = 504;
    c.height = kind === 'spine' ? 265 : 540;
  } else {
    c.width = kind === 'spine' ? 256 : 512;
    c.height = 768;
  }
  const ctx = c.getContext('2d');
  const w = c.width;
  const h = c.height;

  ctx.clearRect(0, 0, w, h);

  if (vertical) {
    // Vertical One-Touch seal: same die-cut white/red/CS strip rotated vertically over the top edge
    const drawBottomRoundedTab = (roundBottom) => {
      const r = 74;
      ctx.beginPath();
      if (roundBottom) {
        ctx.moveTo(8, 0);
        ctx.lineTo(w - 8, 0);
        ctx.lineTo(w - 8, h - r);
        ctx.quadraticCurveTo(w - 8, h - 8, w - r, h - 8);
        ctx.lineTo(r, h - 8);
        ctx.quadraticCurveTo(8, h - 8, 8, h - r);
        ctx.closePath();
      } else {
        ctx.rect(8, 0, w - 16, h);
      }
      ctx.fillStyle = '#f6f5f1';
      ctx.fill();
      ctx.strokeStyle = '#d6d2c9';
      ctx.lineWidth = 6;
      ctx.stroke();
    };

    const bx = Math.round(w * 0.20);
    const bw = w - bx * 2;

    if (kind === 'front') {
      // Top front flap: narrow vertical white tab rounded at bottom, vertical red outlined box with rotated 'PAN'
      drawBottomRoundedTab(true);
      const boxBottom = h - 66;
      ctx.strokeStyle = '#c4242c';
      ctx.lineWidth = 18;
      ctx.strokeRect(bx, -20, bw, boxBottom + 20);
      ctx.save();
      ctx.translate(w * 0.505, boxBottom * 0.52);
      ctx.rotate(-Math.PI / 2);
      ctx.fillStyle = '#c4242c';
      ctx.font = '900 172px "Arial Black", Arial, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      ctx.fillText('PAN', 0, 0);
      ctx.restore();
    } else if (kind === 'spine') {
      // Top thick acrylic spine wrap: continues vertical red box + rotated 'INI' seamlessly from front to back
      drawBottomRoundedTab(false);
      ctx.strokeStyle = '#c4242c';
      ctx.lineWidth = 18;
      ctx.strokeRect(bx, -20, bw, h + 40);
      ctx.save();
      ctx.translate(w * 0.505, h * 0.50);
      ctx.rotate(-Math.PI / 2);
      ctx.fillStyle = '#c4242c';
      ctx.font = '900 144px "Arial Black", Arial, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      ctx.fillText('INI', 0, 0);
      ctx.restore();
    } else {
      // Top back flap: narrow vertical white tab rounded at bottom, vertical solid red box with rotated 'CS'
      drawBottomRoundedTab(true);
      const by = 54;
      const bh = 356;
      const rr = 30;
      ctx.beginPath();
      ctx.moveTo(bx + rr, by);
      ctx.lineTo(bx + bw - rr, by);
      ctx.quadraticCurveTo(bx + bw, by, bx + bw, by + rr);
      ctx.lineTo(bx + bw, by + bh - rr);
      ctx.quadraticCurveTo(bx + bw, by + bh, bx + bw - rr, by + bh);
      ctx.lineTo(bx + rr, by + bh);
      ctx.quadraticCurveTo(bx, by + bh, bx, by + bh - rr);
      ctx.lineTo(bx, by + rr);
      ctx.quadraticCurveTo(bx, by, bx + rr, by);
      ctx.closePath();
      ctx.fillStyle = '#c4242c';
      ctx.fill();
      ctx.save();
      ctx.translate(w * 0.495, by + bh * 0.50);
      ctx.rotate(Math.PI / 2);
      ctx.fillStyle = '#f8f7f4';
      ctx.font = '900 184px "Arial Black", Arial, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      ctx.fillText('CS', 0, 0);
      ctx.restore();
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.NoColorSpace;
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    tex.needsUpdate = true;
    return tex;
  }

  const drawRoundedTab = (roundLeft, roundRight) => {
    const r = 74;
    ctx.beginPath();
    if (roundLeft) {
      ctx.moveTo(r, 8);
      ctx.lineTo(w, 8);
      ctx.lineTo(w, h - 8);
      ctx.lineTo(r, h - 8);
      ctx.quadraticCurveTo(8, h - 8, 8, h - r);
      ctx.lineTo(8, r);
      ctx.quadraticCurveTo(8, 8, r, 8);
    } else if (roundRight) {
      ctx.moveTo(0, 8);
      ctx.lineTo(w - r, 8);
      ctx.quadraticCurveTo(w - 8, 8, w - 8, r);
      ctx.lineTo(w - 8, h - r);
      ctx.quadraticCurveTo(w - 8, h - 8, w - r, h - 8);
      ctx.lineTo(0, h - 8);
      ctx.closePath();
    } else {
      ctx.rect(0, 8, w, h - 16);
    }
    ctx.closePath();
    ctx.fillStyle = '#f6f5f1';
    ctx.fill();
    ctx.strokeStyle = '#d6d2c9';
    ctx.lineWidth = 6;
    ctx.stroke();
  };

  if (kind === 'front') {
    // Front right edge flap: matte white paper rounded on left, red outlined box with bold red 'PAN'
    drawRoundedTab(true, false);
    const bx = 66;
    const by = Math.round(h * 0.34);
    const bh = Math.round(h * 0.32);
    ctx.strokeStyle = '#c4242c';
    ctx.lineWidth = 16;
    ctx.strokeRect(bx, by, w - bx + 20, bh);
    ctx.fillStyle = '#c4242c';
    ctx.font = '900 176px "Arial Black", Arial, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText('PAN', bx + 36, h * 0.512);
  } else if (kind === 'spine') {
    // Right thick acrylic spine wrap: matte white seal continuing red box + 'INI' seamlessly across the magnetic seam
    drawRoundedTab(false, false);
    const by = Math.round(h * 0.34);
    const bh = Math.round(h * 0.32);
    ctx.strokeStyle = '#c4242c';
    ctx.lineWidth = 14;
    ctx.strokeRect(-18, by, w + 4, bh);
    ctx.fillStyle = '#c4242c';
    ctx.font = '900 162px "Arial Black", Arial, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.fillText('INI', w * 0.46, h * 0.512);
  } else {
    // Back left edge flap (rotated 180 deg): flat edge on left (outer brick edge), rounded tab on right, red solid rounded box with white 'CS'
    drawRoundedTab(false, true);
    const bx = 54;
    const bw = 340;
    const by = Math.round(h * 0.33);
    const bh = Math.round(h * 0.34);
    const rr = 30;
    ctx.beginPath();
    ctx.moveTo(bx + rr, by);
    ctx.lineTo(bx + bw - rr, by);
    ctx.quadraticCurveTo(bx + bw, by, bx + bw, by + rr);
    ctx.lineTo(bx + bw, by + bh - rr);
    ctx.quadraticCurveTo(bx + bw, by + bh, bx + bw - rr, by + bh);
    ctx.lineTo(bx + rr, by + bh);
    ctx.quadraticCurveTo(bx, by + bh, bx, by + bh - rr);
    ctx.lineTo(bx, by + rr);
    ctx.quadraticCurveTo(bx, by, bx + rr, by);
    ctx.closePath();
    ctx.fillStyle = '#c4242c';
    ctx.fill();
    ctx.fillStyle = '#f8f7f4';
    ctx.font = '900 182px "Arial Black", Arial, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.fillText('CS', bx + bw * 0.5, h * 0.512);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  tex.needsUpdate = true;
  return tex;
}

function createPaniniOneTouchAssembly(card, textures) {
  const s = card.slab;
  const root = new THREE.Group();
  const meshes = [];
  const isVertical = s.height > s.width;
  const cardCx = s.cardCenterX ?? (isVertical ? 0.0 : -0.14);
  const cardCy = s.cardCenterY ?? (isVertical ? -0.14 : 0.0);
  const halfW = s.width / 2;
  const halfH = s.height / 2;

  // 1) Inner National Treasures 3D card core sitting snugly inside the recessed One-Touch well
  const innerCard = createCardCore(
    s.cardWidth,
    s.cardHeight,
    s.cardThickness ?? (card.dimensions?.thickness ?? 0.118),
    card.dimensions?.cornerRadius ?? 0.022,
    textures.front,
    textures.back,
    textures.foilMask,
    card.shader,
    card.dimensions?.edgeColor,
    textures.backFoilMask
  );
  innerCard.group.position.set(cardCx, cardCy, 0);
  innerCard.meshes.forEach((m) => {
    m.renderOrder = 0;
  });
  root.add(innerCard.group);
  meshes.push(...innerCard.meshes);

  // 2) Thick crystal-clear acrylic outer chassis with iconic 45-degree diamond-cut corner pockets
  const outerShape = createRoundedRectShape(s.width, s.height, s.cornerRadius);
  const diamondWell = createDiamondCardWellHolePath(
    cardCx,
    cardCy,
    s.cardWidth + 0.046,
    s.cardHeight + 0.046,
    0.095,
    0.052
  );
  outerShape.holes.push(diamondWell);

  const bevelT = 0.009;
  const bevelS = 0.009;
  const coreDepth = Math.max(0.05, s.thickness - bevelT * 2);
  const chassisGeom = new THREE.ExtrudeGeometry(outerShape, {
    depth: coreDepth,
    bevelEnabled: true,
    bevelThickness: bevelT,
    bevelSize: bevelS,
    bevelSegments: 3,
    curveSegments: 16,
  });
  chassisGeom.translate(0, 0, -coreDepth / 2);

  const chassisMat = createOneTouchAcrylicChassisMaterial(s);
  const chassisMesh = new THREE.Mesh(chassisGeom, chassisMat);
  chassisMesh.renderOrder = 1;
  root.add(chassisMesh);
  meshes.push(chassisMesh);

  // 3) Subtle midplane parting seam around the thick crystal outer perimeter (two-piece magnetic case)
  const seamShape = createRoundedRectShape(s.width + bevelS * 2.02, s.height + bevelS * 2.02, s.cornerRadius + bevelS);
  const seamPts = seamShape.getPoints(48).map((p) => new THREE.Vector3(p.x, p.y, 0));
  const seamGeom = new THREE.BufferGeometry().setFromPoints(seamPts);
  const seamMat = new THREE.LineBasicMaterial({
    color: 0xeaf0f6,
    transparent: true,
    opacity: 0.46,
  });
  const seamLoop = new THREE.LineLoop(seamGeom, seamMat);
  seamLoop.renderOrder = 2;
  root.add(seamLoop);

  // 4) Dual interlock hinge posts (bottom rim for vertical One-Touch, left rim for horizontal One-Touch)
  const hingeMat = new THREE.MeshPhysicalMaterial({
    color: 0xebeff4,
    transparent: true,
    opacity: 0.46,
    roughness: 0.34,
    metalness: 0.02,
  });
  if (isVertical) {
    const hingeGeom = new THREE.BoxGeometry(0.26, 0.10, s.thickness * 0.56);
    for (const hx of [-0.90, 0.90]) {
      const post = new THREE.Mesh(hingeGeom, hingeMat);
      post.position.set(hx, -halfH + 0.12, 0);
      post.renderOrder = 1;
      root.add(post);
    }
  } else {
    const hingeGeom = new THREE.BoxGeometry(0.10, 0.26, s.thickness * 0.56);
    for (const hy of [-0.90, 0.90]) {
      const post = new THREE.Mesh(hingeGeom, hingeMat);
      post.position.set(-halfW + 0.12, hy, 0);
      post.renderOrder = 1;
      root.add(post);
    }
  }

  // 5) Embedded circular chrome neodymium magnet + frosted socket sleeve (top rim for vertical, right rim for horizontal)
  const magX = s.magnetX ?? (isVertical ? 0.0 : halfW - 0.30);
  const magY = s.magnetY ?? (isVertical ? halfH - 0.30 : 0.0);
  const magR = s.magnetRadius ?? 0.155;

  const magnetGeom = new THREE.CylinderGeometry(magR, magR, s.thickness * 0.50, 36);
  magnetGeom.rotateX(Math.PI / 2);
  const magnetMat = new THREE.MeshStandardMaterial({
    color: 0xd0d8e2,
    metalness: 0.88,
    roughness: 0.20,
  });
  const magnetMesh = new THREE.Mesh(magnetGeom, magnetMat);
  magnetMesh.position.set(magX, magY, 0);
  magnetMesh.renderOrder = 1;
  root.add(magnetMesh);
  meshes.push(magnetMesh);

  const socketGeom = new THREE.RingGeometry(magR + 0.006, magR + 0.036, 36);
  const socketMat = new THREE.MeshBasicMaterial({
    color: 0xeff2f6,
    transparent: true,
    opacity: 0.44,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const socketF = new THREE.Mesh(socketGeom, socketMat);
  socketF.position.set(magX, magY, s.thickness * 0.26);
  socketF.renderOrder = 1;
  const socketB = new THREE.Mesh(socketGeom, socketMat);
  socketB.position.set(magX, magY, -s.thickness * 0.26);
  socketB.renderOrder = 1;
  root.add(socketF, socketB);

  // 6) Front & back ultra-clear optical acrylic glass plates (back plate flips X to align off-center card & magnet!)
  const glassW = s.width + bevelS * 1.45;
  const glassH = s.height + bevelS * 1.45;
  const glassShape = createRoundedRectShape(glassW, glassH, s.cornerRadius + 0.008);

  const glassFrontGeom = new THREE.ShapeGeometry(glassShape, 16);
  normalizeShapeUVs(glassFrontGeom, glassW, glassH);
  const glassFrontMat = createOneTouchGlassPlateMaterial(s, false);
  const glassFront = new THREE.Mesh(glassFrontGeom, glassFrontMat);
  glassFront.position.z = s.thickness / 2 + 0.002;
  glassFront.renderOrder = 2;

  const glassBackGeom = new THREE.ShapeGeometry(glassShape, 16);
  normalizeShapeUVs(glassBackGeom, glassW, glassH);
  const glassBackMat = createOneTouchGlassPlateMaterial(s, true);
  const glassBack = new THREE.Mesh(glassBackGeom, glassBackMat);
  glassBack.rotation.y = Math.PI;
  glassBack.position.z = -(s.thickness / 2 + 0.002);
  glassBack.renderOrder = 2;

  root.add(glassFront, glassBack);
  meshes.push(glassFront, glassBack);

  // 7) Authentic 3D wrap-around Panini Factory Seal Sticker ("原封贴")
  const outerZ = s.thickness / 2 + 0.0055;
  const sealFrontTex = createPaniniSealCanvasTexture('front', isVertical);
  const sealSpineTex = createPaniniSealCanvasTexture('spine', isVertical);
  const sealBackTex = createPaniniSealCanvasTexture('back', isVertical);

  const makeSealMat = (tex) =>
    new THREE.MeshStandardMaterial({
      map: tex,
      transparent: true,
      alphaTest: 0.08,
      roughness: 0.72,
      metalness: 0.02,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });

  let frontFlap;
  let spineFlap;
  let backFlap;

  if (isVertical) {
    // Vertical One-Touch: narrow vertical seal strip wrapped over top center edge (front PAN -> top spine INI -> back CS)
    const sealW = 0.42;
    const flapH = 0.45;
    const outerY = halfH + bevelS;

    frontFlap = new THREE.Mesh(new THREE.PlaneGeometry(sealW, flapH), makeSealMat(sealFrontTex));
    frontFlap.position.set(0, outerY - flapH / 2 + 0.002, outerZ);
    frontFlap.renderOrder = 3;

    spineFlap = new THREE.Mesh(new THREE.PlaneGeometry(sealW, outerZ * 2), makeSealMat(sealSpineTex));
    spineFlap.rotation.x = -Math.PI / 2;
    spineFlap.position.set(0, outerY + 0.0025, 0);
    spineFlap.renderOrder = 3;

    backFlap = new THREE.Mesh(new THREE.PlaneGeometry(sealW, flapH), makeSealMat(sealBackTex));
    backFlap.rotation.y = Math.PI;
    backFlap.position.set(0, outerY - flapH / 2 + 0.002, -outerZ);
    backFlap.renderOrder = 3;
  } else {
    // Horizontal One-Touch: wraps over right edge (front PAN -> right spine INI -> back CS)
    const sealH = 0.68;
    const flapW = 0.45;
    const outerX = halfW + bevelS;

    frontFlap = new THREE.Mesh(new THREE.PlaneGeometry(flapW, sealH), makeSealMat(sealFrontTex));
    frontFlap.position.set(outerX - flapW / 2 + 0.002, 0, outerZ);
    frontFlap.renderOrder = 3;

    spineFlap = new THREE.Mesh(new THREE.PlaneGeometry(outerZ * 2, sealH), makeSealMat(sealSpineTex));
    spineFlap.rotation.y = Math.PI / 2;
    spineFlap.position.set(outerX + 0.0025, 0, 0);
    spineFlap.renderOrder = 3;

    backFlap = new THREE.Mesh(new THREE.PlaneGeometry(flapW, sealH), makeSealMat(sealBackTex));
    backFlap.rotation.y = Math.PI;
    backFlap.position.set(outerX - flapW / 2 + 0.002, 0, -outerZ);
    backFlap.renderOrder = 3;
  }

  root.add(frontFlap, spineFlap, backFlap);
  meshes.push(frontFlap, spineFlap, backFlap);

  return { group: root, meshes };
}

function loadTexture(loader, url) {
  return new Promise((resolve, reject) => {
    loader.load(
      url,
      (tex) => {
        tex.colorSpace = THREE.NoColorSpace;
        tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.needsUpdate = true;
        resolve(tex);
      },
      undefined,
      reject
    );
  });
}

function createFallbackMaskTexture() {
  const data = new Uint8Array([220, 220, 220, 255]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.needsUpdate = true;
  return tex;
}

function createCardCore(width, height, thickness, cornerRadius, frontTex, backTex, foilMaskTex, shaderCfg, edgeHex, backFoilMaskTex = null) {
  const group = new THREE.Group();
  const shape = createRoundedRectShape(width, height, cornerRadius);

  const bevelThickness = cornerRadius > 0.001 ? 0.004 : 0.002;
  const bevelSize = cornerRadius > 0.001 ? 0.004 : 0.002;
  const innerDepth = Math.max(0.004, thickness - bevelThickness * 2);

  const edgeGeom = new THREE.ExtrudeGeometry(shape, {
    depth: innerDepth,
    bevelEnabled: true,
    bevelThickness,
    bevelSize,
    bevelSegments: 2,
    curveSegments: cornerRadius > 0.001 ? 12 : 1,
  });
  edgeGeom.translate(0, 0, -innerDepth / 2);

  const isSteel = shaderCfg?.type === 'stainless_steel';
  const edgeMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(edgeHex || '#d9dee6'),
    metalness: isSteel ? 0.82 : 0.38,
    roughness: isSteel ? 0.22 : 0.36,
  });
  const edgeMesh = new THREE.Mesh(edgeGeom, edgeMat);

  const frontGeom = new THREE.ShapeGeometry(shape, cornerRadius > 0.001 ? 12 : 1);
  normalizeShapeUVs(frontGeom, width, height);
  const frontMat = createFrontMaterialForCard(frontTex, foilMaskTex, shaderCfg);
  const frontMesh = new THREE.Mesh(frontGeom, frontMat);
  frontMesh.position.z = thickness / 2 + 0.0005;

  const backGeom = new THREE.ShapeGeometry(shape, cornerRadius > 0.001 ? 12 : 1);
  normalizeShapeUVs(backGeom, width, height);
  const backMat = createCardBackMaterial(backTex, shaderCfg, backFoilMaskTex);
  const backMesh = new THREE.Mesh(backGeom, backMat);
  backMesh.rotation.y = Math.PI;
  backMesh.position.z = -(thickness / 2 + 0.0005);

  group.add(edgeMesh, frontMesh, backMesh);
  return { group, meshes: [edgeMesh, frontMesh, backMesh] };
}

function createPsaSlabAssembly(card, textures) {
  const s = card.slab;
  const root = new THREE.Group();
  const meshes = [];

  const innerCard = createCardCore(
    s.cardWidth,
    s.cardHeight,
    s.cardThickness,
    0.0,
    textures.front,
    textures.back,
    textures.foilMask,
    card.shader,
    card.dimensions?.edgeColor,
    textures.backFoilMask
  );
  innerCard.group.position.set(0, s.cardCenterY, 0);
  innerCard.meshes.forEach((m) => {
    m.renderOrder = 0;
  });
  root.add(innerCard.group);
  meshes.push(...innerCard.meshes);

  if (textures.labelFront && textures.labelBack) {
    const labelGroup = new THREE.Group();
    const labelEdgeGeom = new THREE.BoxGeometry(s.labelWidth, s.labelHeight, s.labelThickness);
    const labelEdgeMat = new THREE.MeshStandardMaterial({
      color: 0xf0f2f5,
      roughness: 0.65,
      metalness: 0.05,
    });
    const labelEdge = new THREE.Mesh(labelEdgeGeom, labelEdgeMat);

    const lfGeom = new THREE.PlaneGeometry(s.labelWidth, s.labelHeight);
    const lfMat = createPsaLabelMaterial(textures.labelFront, { x0: 0.43, y0: 0.0, x1: 0.57, y1: 0.31 });
    const lfMesh = new THREE.Mesh(lfGeom, lfMat);
    lfMesh.position.z = s.labelThickness / 2 + 0.0006;

    const lbGeom = new THREE.PlaneGeometry(s.labelWidth, s.labelHeight);
    const lbMat = createPsaLabelMaterial(textures.labelBack, { x0: 0.39, y0: 0.42, x1: 0.60, y1: 1.0 });
    const lbMesh = new THREE.Mesh(lbGeom, lbMat);
    lbMesh.rotation.y = Math.PI;
    lbMesh.position.z = -(s.labelThickness / 2 + 0.0006);

    labelGroup.add(labelEdge, lfMesh, lbMesh);
    labelGroup.position.set(0, s.labelCenterY, 0);
    [labelEdge, lfMesh, lbMesh].forEach((m) => {
      m.renderOrder = 0;
    });
    root.add(labelGroup);
    meshes.push(labelEdge, lfMesh, lbMesh);
  }

  const outerShape = createRoundedRectShape(s.width, s.height, s.cornerRadius);
  const cardWellHole = createRectHolePath(0, s.cardCenterY, s.cardWidth + 0.048, s.cardHeight + 0.048, 0.012);
  const labelWellHole = createRectHolePath(0, s.labelCenterY, s.labelWidth + 0.036, s.labelHeight + 0.036, 0.012);
  outerShape.holes.push(cardWellHole, labelWellHole);

  const bevelT = 0.009;
  const bevelS = 0.010;
  const coreDepth = Math.max(0.03, s.thickness - bevelT * 2);
  const chassisGeom = new THREE.ExtrudeGeometry(outerShape, {
    depth: coreDepth,
    bevelEnabled: true,
    bevelThickness: bevelT,
    bevelSize: bevelS,
    bevelSegments: 3,
    curveSegments: 14,
  });
  chassisGeom.translate(0, 0, -coreDepth / 2);

  const chassisMat = createAcrylicChassisMaterial(s);
  const chassisMesh = new THREE.Mesh(chassisGeom, chassisMat);
  chassisMesh.renderOrder = 1;
  root.add(chassisMesh);
  meshes.push(chassisMesh);

  const tabMat = new THREE.MeshPhysicalMaterial({
    color: 0xeef1f5,
    transparent: true,
    opacity: 0.62,
    roughness: 0.36,
    metalness: 0.02,
  });
  const tabDepth = s.thickness * 0.42;
  const horizTabGeom = new THREE.BoxGeometry(0.11, 0.022, tabDepth);
  const vertTabGeom = new THREE.BoxGeometry(0.022, 0.11, tabDepth);
  const halfCW = s.cardWidth / 2 + 0.012;
  const halfCH = s.cardHeight / 2 + 0.012;
  const tabPositions = [
    [horizTabGeom, -0.68, s.cardCenterY + halfCH],
    [horizTabGeom, 0.68, s.cardCenterY + halfCH],
    [horizTabGeom, -0.68, s.cardCenterY - halfCH],
    [horizTabGeom, 0.68, s.cardCenterY - halfCH],
    [vertTabGeom, -halfCW, s.cardCenterY + 0.85],
    [vertTabGeom, -halfCW, s.cardCenterY - 0.85],
    [vertTabGeom, halfCW, s.cardCenterY + 0.85],
    [vertTabGeom, halfCW, s.cardCenterY - 0.85],
  ];
  for (const [geom, tx, ty] of tabPositions) {
    const tab = new THREE.Mesh(geom, tabMat);
    tab.position.set(tx, ty, 0);
    tab.renderOrder = 1;
    root.add(tab);
  }

  const glassShape = createRoundedRectShape(s.width + bevelS * 1.4, s.height + bevelS * 1.4, s.cornerRadius + 0.008);
  const glassFrontGeom = new THREE.ShapeGeometry(glassShape, 14);
  normalizeShapeUVs(glassFrontGeom, s.width + bevelS * 1.4, s.height + bevelS * 1.4);
  const glassMat = createAcrylicGlassPlateMaterial(s);

  const glassFront = new THREE.Mesh(glassFrontGeom, glassMat);
  glassFront.position.z = s.thickness / 2 + 0.002;
  glassFront.renderOrder = 2;

  const glassBackGeom = new THREE.ShapeGeometry(glassShape, 14);
  normalizeShapeUVs(glassBackGeom, s.width + bevelS * 1.4, s.height + bevelS * 1.4);
  const glassBack = new THREE.Mesh(glassBackGeom, glassMat);
  glassBack.rotation.y = Math.PI;
  glassBack.position.z = -(s.thickness / 2 + 0.002);
  glassBack.renderOrder = 2;

  root.add(glassFront, glassBack);
  meshes.push(glassFront, glassBack);

  return { group: root, meshes };
}

function disposeObjectTree(obj) {
  if (!obj) return;
  const disposedTextures = new Set();
  const disposeMaterial = (mat) => {
    if (!mat) return;
    if (mat.map && mat.map.isTexture && !disposedTextures.has(mat.map)) {
      disposedTextures.add(mat.map);
      mat.map.dispose();
    }
    if (mat.uniforms) {
      for (const uniform of Object.values(mat.uniforms)) {
        const val = uniform?.value;
        if (val && val.isTexture && !disposedTextures.has(val)) {
          disposedTextures.add(val);
          val.dispose();
        }
      }
    }
    mat.dispose();
  };

  obj.traverse((child) => {
    if (child.geometry) child.geometry.dispose();
    if (child.material) {
      if (Array.isArray(child.material)) {
        child.material.forEach(disposeMaterial);
      } else {
        disposeMaterial(child.material);
      }
    }
  });
}

function disposeTextureList(textures) {
  const seen = new Set();
  for (const tex of textures) {
    if (tex && tex.isTexture && !seen.has(tex)) {
      seen.add(tex);
      tex.dispose();
    }
  }
}

function clearCurrentCard() {
  if (cardGroup) {
    scene.remove(cardGroup);
    disposeObjectTree(cardGroup);
    cardGroup = null;
  }
  disposeTextureList(activeLoadedTextures);
  activeLoadedTextures = [];
  hitMeshes = [];
  animatedShaders = [];
  activeViewerCard = null;
  if (renderer && scene && camera) {
    renderer.clear();
  }
}

async function buildCard(card, loadSeq) {
  const loader = new THREE.TextureLoader();
  loader.setCrossOrigin('anonymous');

  const useSlab = Boolean(card.slabEnabled && card.slab);

  const loadedTextures = await Promise.all([
    loadTexture(loader, card.urls.front),
    loadTexture(loader, card.urls.back),
    card.urls.foilMask
      ? loadTexture(loader, card.urls.foilMask).catch(() => createFallbackMaskTexture())
      : Promise.resolve(createFallbackMaskTexture()),
    card.urls.backFoilMask
      ? loadTexture(loader, card.urls.backFoilMask).catch(() => null)
      : Promise.resolve(null),
    useSlab && card.urls.labelFront ? loadTexture(loader, card.urls.labelFront).catch(() => null) : Promise.resolve(null),
    useSlab && card.urls.labelBack ? loadTexture(loader, card.urls.labelBack).catch(() => null) : Promise.resolve(null),
  ]);

  if (loadSeq !== activeLoadSeq) {
    disposeTextureList(loadedTextures);
    return false;
  }

  const [frontTex, backTex, foilMaskTex, backFoilMaskTex, labelFrontTex, labelBackTex] = loadedTextures;

  if (cardGroup) {
    scene.remove(cardGroup);
    disposeObjectTree(cardGroup);
    cardGroup = null;
  }
  disposeTextureList(activeLoadedTextures);
  activeLoadedTextures = loadedTextures;
  hitMeshes = [];
  animatedShaders = [];

  if (useSlab) {
    const isOneTouch = card.slab?.type === 'panini_onetouch';
    const built = isOneTouch
      ? createPaniniOneTouchAssembly(card, {
          front: frontTex,
          back: backTex,
          foilMask: foilMaskTex,
          backFoilMask: backFoilMaskTex,
        })
      : createPsaSlabAssembly(card, {
          front: frontTex,
          back: backTex,
          foilMask: foilMaskTex,
          backFoilMask: backFoilMaskTex,
          labelFront: labelFrontTex,
          labelBack: labelBackTex,
        });
    cardGroup = built.group;
    hitMeshes = built.meshes;
    activeCardFrame = {
      width: Number(card.slab?.width) || 2.94,
      height: Number(card.slab?.height) || 4.95,
    };
    camera.position.set(0, 0, 10.2);
  } else {
    const dims = card.dimensions || {};
    const cardW = dims.width ?? 2.5;
    const cardH = dims.height ?? 3.5;
    const built = createCardCore(
      cardW,
      cardH,
      dims.thickness ?? 0.034,
      dims.cornerRadius ?? 0.0,
      frontTex,
      backTex,
      foilMaskTex,
      card.shader,
      dims.edgeColor,
      backFoilMaskTex
    );
    cardGroup = built.group;
    hitMeshes = built.meshes;
    activeCardFrame = { width: cardW, height: cardH };
    camera.position.set(0, 0, 8.35);
  }
  applyCameraFit();

  scene.add(cardGroup);
  renderer.render(scene, camera);
  return true;
}

function getSafeViewportMetrics() {
  const vw = Math.max(1, rootEl?.clientWidth || window.innerWidth);
  const vh = Math.max(1, rootEl?.clientHeight || window.innerHeight);
  const topOccupied = topbarEl && topbarEl.offsetHeight > 0
    ? Math.max(0, topbarEl.offsetTop + topbarEl.offsetHeight)
    : 64;
  const bottomOccupied = hudEl && hudEl.offsetHeight > 0
    ? Math.max(0, vh - hudEl.offsetTop)
    : 162;
  const gapY = 14;
  const padX = 16;
  const safeTop = Math.min(vh * 0.36, topOccupied + gapY);
  const safeBottom = Math.min(vh * 0.44, bottomOccupied + gapY);
  const safeHeight = Math.max(120, vh - safeTop - safeBottom);
  const safeWidth = Math.max(120, vw - padX * 2);
  const safeCenterY = safeTop + safeHeight * 0.5;
  return { vw, vh, safeTop, safeBottom, safeWidth, safeHeight, safeCenterY };
}

function computeFittedCameraZ(metrics = getSafeViewportMetrics()) {
  if (!activeCardFrame) return 10.2;
  const { vw, vh, safeWidth, safeHeight } = metrics;
  const aspect = Math.max(0.2, vw / vh);
  const verticalTan = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
  const horizontalTan = verticalTan * aspect;
  // Margin keeps slight 3D tilt/rotation comfortably clear of the topbar and bottom HUD
  const margin = 1.12;
  const usableWidthRatio = Math.max(0.25, safeWidth / vw);
  const usableHeightRatio = Math.max(0.25, safeHeight / vh);
  const distanceByWidth = (activeCardFrame.width * 0.5 * margin) / (horizontalTan * usableWidthRatio);
  const distanceByHeight = (activeCardFrame.height * 0.5 * margin) / (verticalTan * usableHeightRatio);
  return Math.max(distanceByWidth, distanceByHeight);
}

function applyCameraFit() {
  if (!camera || !activeCardFrame) return;
  const metrics = getSafeViewportMetrics();
  camera.aspect = Math.max(0.2, metrics.vw / metrics.vh);
  camera.position.z = computeFittedCameraZ(metrics);
  // Shift the optical center to the safe area's vertical midpoint without keystone tilt
  const offsetY = metrics.vh * 0.5 - metrics.safeCenterY;
  if (Math.abs(offsetY) > 0.5) {
    camera.setViewOffset(metrics.vw, metrics.vh, 0, offsetY, metrics.vw, metrics.vh);
  } else {
    camera.clearViewOffset();
  }
}

function syncRendererSize() {
  if (!renderer || !camera) return;
  const w = Math.max(1, rootEl?.clientWidth || window.innerWidth);
  const h = Math.max(1, rootEl?.clientHeight || window.innerHeight);
  camera.aspect = Math.max(0.2, w / h);
  if (activeCardFrame) {
    applyCameraFit();
  } else {
    camera.clearViewOffset();
  }
  const maxPixelRatio = 2;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxPixelRatio));
  renderer.setSize(w, h, false);
}

function setupScene() {
  renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.setClearColor(0x000000, 0);

  scene = new THREE.Scene();

  camera = new THREE.PerspectiveCamera(34, window.innerWidth / window.innerHeight, 0.1, 100);
  camera.position.set(0, 0, 10.2);
  syncRendererSize();

  const ambient = new THREE.AmbientLight(0xffffff, 1.05);
  scene.add(ambient);

  const keyLight = new THREE.DirectionalLight(0xffffff, 1.45);
  keyLight.position.set(-3, 4, 6);
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(0xcbe2ff, 0.95);
  rimLight.position.set(4, -2, 4);
  scene.add(rimLight);

  const backRim = new THREE.DirectionalLight(0xeef5ff, 0.7);
  backRim.position.set(0, 3, -5);
  scene.add(backRim);
}

function updatePointerNDC(e) {
  const rect = canvas.getBoundingClientRect();
  pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
}

function isPointerOverCard(e) {
  if (!hitMeshes.length) return false;
  updatePointerNDC(e);
  raycaster.setFromCamera(pointerNDC, camera);
  return raycaster.intersectObjects(hitMeshes, false).length > 0;
}

function startRenderLoop() {
  if (animFrameId !== null) return;
  let lastTime = performance.now();

  const tick = (now) => {
    if (!isVisible) {
      animFrameId = null;
      return;
    }
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;

    for (const mat of animatedShaders) {
      if (mat.uniforms?.uTime) {
        mat.uniforms.uTime.value = now * 0.001;
      }
    }

    if (cardGroup) {
      if (entranceProgress < 1) {
        entranceProgress = Math.min(1, entranceProgress + dt * 2.8);
        const eased = 1 - Math.pow(1 - entranceProgress, 3);
        const scale = 0.90 + 0.10 * eased;
        cardGroup.scale.setScalar(scale);
        if (!isPointerDown && targetRotY === null) {
          rotY = (1 - eased) * -0.34;
          rotX = (1 - eased) * 0.08;
        }
      } else if (!isPointerDown && (targetRotY !== null || targetRotX !== null)) {
        const blend = 1 - Math.exp(-10.5 * dt);
        if (targetRotY !== null) {
          const diffY = targetRotY - rotY;
          if (Math.abs(diffY) < 0.002) {
            rotY = targetRotY;
            targetRotY = null;
          } else {
            rotY += diffY * blend;
          }
        }
        if (targetRotX !== null) {
          const diffX = targetRotX - rotX;
          if (Math.abs(diffX) < 0.002) {
            rotX = targetRotX;
            targetRotX = null;
          } else {
            rotX += diffX * blend;
          }
        }
        velY = 0;
        velX = 0;
      } else if (!isPointerDown) {
        rotY += velY * dt;
        rotX += velX * dt;
        const damping = Math.exp(-6.5 * dt);
        velY *= damping;
        velX *= damping;
        if (Math.abs(velY) < 0.005) velY = 0;
        if (Math.abs(velX) < 0.005) velX = 0;
      }

      if (rotX > MAX_TILT_X) {
        rotX = MAX_TILT_X;
        velX = 0;
      } else if (rotX < -MAX_TILT_X) {
        rotX = -MAX_TILT_X;
        velX = 0;
      }

      cardGroup.rotation.order = 'YXZ';
      cardGroup.rotation.y = rotY;
      cardGroup.rotation.x = rotX;
    }

    renderer.render(scene, camera);
    animFrameId = requestAnimationFrame(tick);
  };

  animFrameId = requestAnimationFrame(tick);
}

function setViewerVisible(visible) {
  isVisible = Boolean(visible);
  rootEl.classList.toggle('hidden', !isVisible);

  if (isVisible) {
    syncRendererSize();
    rotY = -0.34;
    rotX = 0.08;
    velY = 0;
    velX = 0;
    targetRotY = null;
    targetRotX = null;
    entranceProgress = 0;
    startRenderLoop();
  }
}

let requestedCloseHandler = () => {};
let requestedSwitchHandler = () => {};
let activeViewerCard = null;

function bindEvents() {
  const syncSize = () => syncRendererSize();
  window.addEventListener('resize', syncSize);
  window.visualViewport?.addEventListener('resize', syncSize);
  window.addEventListener('orientationchange', () => window.setTimeout(syncSize, 120));
  if (typeof ResizeObserver === 'function') {
    const chromeObserver = new ResizeObserver(() => {
      if (isVisible && activeCardFrame) applyCameraFit();
    });
    if (topbarEl) chromeObserver.observe(topbarEl);
    if (hudEl) chromeObserver.observe(hudEl);
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    isPointerDown = true;
    hasDragged = false;
    startedOnCard = isPointerOverCard(e);
    downPointerX = e.clientX;
    downPointerY = e.clientY;
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    lastMoveTime = performance.now();

    if (startedOnCard) {
      entranceProgress = 1;
      if (cardGroup) cardGroup.scale.setScalar(1);
      targetRotY = null;
      targetRotX = null;
      velY = 0;
      velX = 0;
      canvas.classList.add('dragging');
      canvas.setPointerCapture(e.pointerId);
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!isPointerDown) {
      canvas.classList.toggle('hover-card', isPointerOverCard(e));
      return;
    }

    const totalDist = Math.hypot(e.clientX - downPointerX, e.clientY - downPointerY);
    const dragThreshold = e.pointerType === 'touch' ? 6 : 4;
    if (totalDist > dragThreshold) hasDragged = true;

    if (startedOnCard) {
      const now = performance.now();
      const dtMove = Math.max(0.008, (now - lastMoveTime) / 1000);
      lastMoveTime = now;

      const dx = e.clientX - lastPointerX;
      const dy = e.clientY - lastPointerY;
      const sensitivity = e.pointerType === 'touch' ? 0.0086 : 0.0075;
      const stepY = dx * sensitivity;
      const stepX = dy * sensitivity;

      rotY += stepY;
      rotX = Math.max(-MAX_TILT_X, Math.min(MAX_TILT_X, rotX + stepX));

      const instVelY = Math.max(-10, Math.min(10, stepY / dtMove));
      const instVelX = Math.max(-6, Math.min(6, stepX / dtMove));
      velY = velY * 0.45 + instVelY * 0.55;
      velX = velX * 0.45 + instVelX * 0.55;
    }

    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
  });

  const endPointer = (e) => {
    if (!isPointerDown) return;
    const wasOnCard = startedOnCard;
    const didDrag = hasDragged;
    if (performance.now() - lastMoveTime > 75) {
      velY = 0;
      velX = 0;
    }
    isPointerDown = false;
    startedOnCard = false;
    hasDragged = false;
    canvas.classList.remove('dragging');
    if (e && canvas.hasPointerCapture(e.pointerId)) {
      canvas.releasePointerCapture(e.pointerId);
    }

    if (!wasOnCard && !didDrag) {
      closeCardViewer();
    } else if (wasOnCard && !didDrag && e) {
      const now = performance.now();
      if (now - lastTapTime < 280 && Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY) < 28) {
        flipViewerCard();
        lastTapTime = 0;
      } else {
        lastTapTime = now;
        lastTapX = e.clientX;
        lastTapY = e.clientY;
      }
    }
  };

  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  closeBtn?.addEventListener('click', closeCardViewer);
  switchBtn?.addEventListener('click', (event) => {
    event.stopPropagation();
    requestedSwitchHandler();
  });

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isVisible) closeCardViewer();
  });
}

export async function initViewer({ onClose, onSwitch } = {}) {
  requestedCloseHandler = typeof onClose === 'function' ? onClose : () => {};
  requestedSwitchHandler = typeof onSwitch === 'function' ? onSwitch : () => {};
  setupScene();
  bindEvents();
}

export async function setViewerCard(card) {
  if (!card) return false;
  if (card === activeViewerCard && cardGroup) return true;
  const loadSeq = ++activeLoadSeq;
  if (hudTitle) hudTitle.textContent = card.title || card.name || '3D 球星卡';
  targetRotY = null;
  targetRotX = null;
  velY = 0;
  velX = 0;
  // Clear old card right away so users never confuse a previous card with the loading one
  clearCurrentCard();
  try {
    const applied = await buildCard(card, loadSeq);
    if (!applied || loadSeq !== activeLoadSeq) return false;
    activeViewerCard = card;
    rotY = -0.34;
    rotX = 0.08;
    entranceProgress = isVisible ? 0 : 1;
    if (cardGroup) cardGroup.scale.setScalar(isVisible ? 0.9 : 1);
    return true;
  } catch (error) {
    if (loadSeq === activeLoadSeq) clearCurrentCard();
    throw error;
  }
}

export async function openCardViewer(card) {
  setViewerVisible(true);
  if (card) return setViewerCard(card);
  return true;
}

export function closeCardViewer() {
  if (!isVisible) return;
  activeLoadSeq += 1;
  setViewerVisible(false);
  requestedCloseHandler();
}

export function flipViewerCard() {
  if (!cardGroup) return;
  entranceProgress = 1;
  cardGroup.scale.setScalar(1);
  velY = 0;
  velX = 0;
  const norm = Math.cos(rotY);
  const baseTurns = Math.round(rotY / (Math.PI * 2)) * Math.PI * 2;
  if (norm >= 0) {
    targetRotY = baseTurns + Math.PI;
  } else {
    targetRotY = baseTurns;
  }
  targetRotX = 0;
}

export function resetViewerAngle() {
  if (!cardGroup) return;
  entranceProgress = 1;
  cardGroup.scale.setScalar(1);
  velY = 0;
  velX = 0;
  targetRotY = Math.round(rotY / (Math.PI * 2)) * Math.PI * 2;
  targetRotX = 0;
}

export function isCardViewerOpen() {
  return isVisible;
}
