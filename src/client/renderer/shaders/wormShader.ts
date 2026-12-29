export const WORM_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform vec2 uCameraCenterMm;
uniform vec2 uViewSizeMm;
uniform sampler2D uSurfaceTex;
uniform float uDaylight;
uniform float uTime;

// Single continuous spline-tube earthworm (zero overlapping capsule seams!)
uniform int uPtCount;
uniform vec2 uPts[16];
uniform float uRadiusMm;
uniform float uPhase;
uniform vec2 uWormTone; // (toneHue [-1..1], toneDarkness [0..1])
uniform vec4 uBoundsMm; // (minX, minY, maxX, maxY) tight bounding box

const float WORLD_W = 640.0;
const float WORLD_HALF_W = 320.0;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x),
    mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float sampleSurfaceY(float xMm) {
  float u = clamp((xMm + WORLD_HALF_W) / WORLD_W, 0.0, 1.0);
  vec4 enc = texture(uSurfaceTex, vec2(u, 0.5));
  float norm = (enc.r * 255.0 * 256.0 + enc.g * 255.0) / 65535.0;
  return norm * 32.0 - 16.0;
}

// Smooth Catmull-Rom evaluation along spline for zero polygonal corners
vec2 catmullRom(vec2 p0, vec2 p1, vec2 p2, vec2 p3, float t) {
  float t2 = t * t;
  float t3 = t2 * t;
  return 0.5 * (
    (2.0 * p1) +
    (-p0 + p2) * t +
    (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2 +
    (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3
  );
}

void main() {
  if (uPtCount < 2) discard;

  float worldX = uCameraCenterMm.x + (vUv.x - 0.5) * uViewSizeMm.x;
  float worldY = uCameraCenterMm.y + (0.5 - vUv.y) * uViewSizeMm.y;
  vec2 p = vec2(worldX, worldY);

  // Tight bounding box early-out
  if (p.x < uBoundsMm.x || p.x > uBoundsMm.z || p.y < uBoundsMm.y || p.y > uBoundsMm.w) {
    discard;
  }

  if (p.y < sampleSurfaceY(p.x) + 1.5) discard;

  // Find exact closest point on the smooth Catmull-Rom spine!
  float minDist2 = 1e9;
  float bestT = 0.0;
  float bestSigned = 0.0;
  vec2 bestTan = vec2(1.0, 0.0);

  int segs = uPtCount - 1;
  float invSegs = 1.0 / float(segs);

  // Subdivide each spine segment into 2 smooth quadratic sub-segments for silk-smooth curvature
  for (int i = 0; i < 15; i++) {
    if (i >= segs) break;
    vec2 p0 = uPts[max(0, i - 1)];
    vec2 p1 = uPts[i];
    vec2 p2 = uPts[i + 1];
    vec2 p3 = uPts[min(uPtCount - 1, i + 2)];

    vec2 mid = catmullRom(p0, p1, p2, p3, 0.5);

    // Sub-segment A: p1 -> mid
    {
      vec2 ab = mid - p1;
      float ab2 = max(dot(ab, ab), 1e-4);
      float h = clamp(dot(p - p1, ab) / ab2, 0.0, 1.0);
      vec2 closest = p1 + ab * h;
      vec2 diff = p - closest;
      float d2 = dot(diff, diff);
      if (d2 < minDist2) {
        minDist2 = d2;
        bestT = (float(i) + h * 0.5) * invSegs;
        bestTan = normalize(ab);
        bestSigned = diff.x * (-bestTan.y) + diff.y * bestTan.x;
      }
    }
    // Sub-segment B: mid -> p2
    {
      vec2 ab = p2 - mid;
      float ab2 = max(dot(ab, ab), 1e-4);
      float h = clamp(dot(p - mid, ab) / ab2, 0.0, 1.0);
      vec2 closest = mid + ab * h;
      vec2 diff = p - closest;
      float d2 = dot(diff, diff);
      if (d2 < minDist2) {
        minDist2 = d2;
        bestT = (float(i) + 0.5 + h * 0.5) * invSegs;
        bestTan = normalize(ab);
        bestSigned = diff.x * (-bestTan.y) + diff.y * bestTan.x;
      }
    }
  }

  float dist = sqrt(minDist2);
  float bodyT = clamp(bestT, 0.0, 1.0);

  // Authentic Lumbricus terrestris anatomical profile:
  // Pointed prostomium head (t=0) -> muscular anterior -> smooth swollen clitellum (t=0.24..0.34) -> gently tapering flat-ish tail (t=1)
  float headCone = pow(smoothstep(0.0, 0.10, bodyT), 0.55);
  float tailTaper = pow(smoothstep(1.0, 0.86, bodyT), 0.62);
  float profile = (0.28 + 0.72 * headCone) * (0.35 + 0.65 * tailTaper);

  // Clitellum saddle (smooth swollen band around 24%..34% from head)
  float clitellum = exp(-pow((bodyT - 0.285) / 0.052, 2.0));

  // Peristaltic muscular wave traveling from head toward tail
  float waveArg = bodyT * 19.0 - uPhase;
  float peristalsis = sin(waveArg) * 0.10 * (1.0 - clitellum * 0.65);

  // ~92 true fine anatomical annuli (muscle rings) compressed by the peristaltic wave!
  float ringPhase = bodyT * 580.0 + cos(waveArg) * 2.2;
  float ringSin = sin(ringPhase);
  float ringRidge = pow(0.5 + 0.5 * ringSin, 0.65); // plump rounded ring crest, crisp narrow groove!
  float ringDepth = (1.0 - clitellum * 0.85) * smoothstep(0.01, 0.05, bodyT) * smoothstep(0.99, 0.94, bodyT);

  float effR = uRadiusMm * profile * (1.0 + peristalsis + clitellum * 0.14 + (ringRidge - 0.5) * 0.065 * ringDepth);

  // Soft dark contact burrow shadow underneath the worm
  float shDist = max(0.0, dist - effR * 0.45);
  float shadow = exp(-(shDist * shDist) / max(1.2, effR * effR * 1.45)) * 0.54;

  float aa = max(fwidth(dist), 0.09);
  float bodyMask = 1.0 - smoothstep(effR - aa, effR + aa, dist);
  if (bodyMask < 0.004 && shadow < 0.01) discard;

  // True 3D cylindrical normal + tangent-space annuli ring bump + organic skin micro-dimples!
  float across = clamp(bestSigned / max(effR, 0.15), -1.0, 1.0);
  float cylZ = sqrt(max(0.001, 1.0 - across * across));
  vec2 perp = vec2(-bestTan.y, bestTan.x);

  // Ring groove derivative along spine tangent gives genuine 3D sculpted segment lighting!
  float ringSlope = cos(ringPhase) * 0.34 * ringDepth;
  float skinMicro = (noise(vec2(bodyT * 140.0, across * 16.0)) - 0.5) * 0.10;
  vec3 N = normalize(vec3(
    perp * (across + skinMicro) + bestTan * ringSlope,
    cylZ
  ));

  vec3 V = vec3(0.0, 0.0, 1.0);
  vec3 L1 = normalize(vec3(0.22, -0.68, 0.70));
  vec3 L2 = normalize(vec3(-0.35, -0.35, 0.86));

  // Authentic species-diverse earthworm palettes driven by (uWormTone.x = hue, uWormTone.y = darkness):
  // Pale grey-rose subsoil worm (-0.8) <-> classic rosy-terracotta (0.0) <-> deep crimson-copper forest worm (+0.8)
  float hue = uWormTone.x;
  float dark = uWormTone.y;

  vec3 paleHead = vec3(0.58, 0.44, 0.42);
  vec3 classicHead = vec3(0.48, 0.19, 0.16);
  vec3 crimsonHead = vec3(0.38, 0.11, 0.12);

  vec3 paleTail = vec3(0.68, 0.56, 0.52);
  vec3 classicTail = vec3(0.64, 0.36, 0.30);
  vec3 crimsonTail = vec3(0.50, 0.20, 0.18);

  vec3 headCol = hue < 0.0
    ? mix(classicHead, paleHead, clamp(-hue, 0.0, 1.0))
    : mix(classicHead, crimsonHead, clamp(hue, 0.0, 1.0));
  vec3 tailCol = hue < 0.0
    ? mix(classicTail, paleTail, clamp(-hue, 0.0, 1.0))
    : mix(classicTail, crimsonTail, clamp(hue, 0.0, 1.0));

  vec3 midCol = mix(headCol, tailCol, 0.46) * vec3(1.04, 0.98, 0.96);
  vec3 clitCol = mix(vec3(0.80, 0.64, 0.54), vec3(0.66, 0.43, 0.34), dark * 0.65);

  vec3 skin = mix(headCol, midCol, smoothstep(0.04, 0.38, bodyT));
  skin = mix(skin, tailCol, smoothstep(0.45, 0.92, bodyT));
  skin *= mix(1.14, 0.72, dark);
  skin = mix(skin, clitCol, clitellum * 0.72);

  // Fine dark inter-segmental annuli grooves (gives unmistakable realistic earthworm texture!)
  float grooveAo = mix(1.0, 0.66 + 0.34 * ringRidge, ringDepth);
  skin *= grooveAo;

  // Translucent dark-crimson pulsing dorsal blood vessel running along the center spine!
  float vesselPulse = 0.85 + 0.15 * sin(bodyT * 14.0 - uPhase * 1.4);
  float vesselMask = exp(-pow((across + 0.05) / 0.17, 2.0)) * smoothstep(0.04, 0.12, bodyT) * (1.0 - clitellum * 0.78);
  skin = mix(skin, vec3(0.24, 0.055, 0.055), vesselMask * 0.42 * vesselPulse);

  // Subtle dark ingested soil visible inside the semi-translucent posterior gut!
  float gutSoil = exp(-pow(across / 0.46, 2.0)) * smoothstep(0.38, 0.72, bodyT) * smoothstep(0.98, 0.82, bodyT);
  float gutClump = 0.55 + 0.45 * noise(vec2(bodyT * 28.0, 2.1));
  skin = mix(skin, vec3(0.16, 0.11, 0.085), gutSoil * gutClump * 0.32);

  // Tiny clinging soil specks on the moist mucus coat
  float dirtSpeck = smoothstep(0.78, 0.92, noise(vec2(bodyT * 95.0, across * 9.0 + 4.3)));
  skin = mix(skin, vec3(0.11, 0.075, 0.048), dirtSpeck * 0.42);

  // Subsurface scattering (warm fleshy translucent pink-orange edges!)
  float ndl = dot(N, L1);
  float wrapDiff = clamp((ndl + 0.25) / 1.25, 0.16, 1.05);
  float rim = pow(1.0 - max(dot(N, V), 0.0), 2.4);
  vec3 sssRim = vec3(0.74, 0.30, 0.22) * rim * 0.34;

  // Double wet mucus specular + faint natural earthworm cuticle iridescence (blue-violet-green sheen!)
  vec3 H1 = normalize(L1 + V);
  vec3 H2 = normalize(L2 + V);
  float wetBroad = pow(max(dot(N, H1), 0.0), 28.0) * 0.32;
  float wetSharp = pow(max(dot(N, H1), 0.0), 140.0) * 0.85 + pow(max(dot(N, H2), 0.0), 90.0) * 0.28;
  // Subtle rainbow/oil-slick cuticle iridescence typical of real Lumbricus terrestris!
  vec3 irid = 0.5 + 0.5 * cos(vec3(0.0, 2.1, 4.2) + rim * 5.2 + bodyT * 8.0);
  vec3 wetSpec = mix(vec3(0.95, 0.90, 0.88), irid, 0.24) * (wetBroad + wetSharp) * (1.0 - dirtSpeck * 0.75);

  float depthDim = mix(1.0, 0.76, smoothstep(80.0, 1100.0, p.y)) * mix(0.62, 1.0, uDaylight);
  vec3 wormCol = (skin * wrapDiff + sssRim + wetSpec) * depthDim;

  // Softly darken edges of worm body where it sits in recessed burrow cavity
  wormCol *= 0.84 + 0.16 * cylZ;

  float totalAlpha = clamp(bodyMask + shadow * (1.0 - bodyMask), 0.0, 1.0);
  vec3 finalCol = mix(vec3(0.015, 0.010, 0.007), wormCol, bodyMask / max(totalAlpha, 0.001));
  fragColor = vec4(finalCol, totalAlpha);
}
`;
