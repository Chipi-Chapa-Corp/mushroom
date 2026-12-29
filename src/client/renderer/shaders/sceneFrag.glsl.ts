export const SCENE_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform vec2 uResolution;
uniform vec2 uCameraCenterMm;
uniform vec2 uViewSizeMm;
uniform float uTime;
uniform float uSeed;

uniform sampler2D uGeologyTex;
uniform sampler2D uRockNormTex;
uniform sampler2D uSurfaceTex;
uniform sampler2D uDynamicTex;

uniform vec2 uSunSkyPos;
uniform float uSunAltDeg;
uniform vec2 uMoonSkyPos;
uniform float uMoonAltDeg;
uniform float uMoonPhase;
uniform float uMoonIllum;
uniform float uDaylight;
uniform float uTwilight;
uniform float uCloudCover;
uniform float uRainIntensity;
uniform float uWindSpeed;
uniform vec2 uCursorWorldMm;
uniform float uCursorActive;

const float WORLD_W = 640.0;
const float WORLD_HALF_W = 320.0;
const float WORLD_D = 1280.0;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash12(i + vec2(0.0, 0.0)), hash12(i + vec2(1.0, 0.0)), u.x),
    mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 5; i++) {
    v += a * noise(p);
    p = rot * p * 2.03 + vec2(17.1, 31.7);
    a *= 0.5;
  }
  return v;
}

float fbm3(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 3; i++) {
    v += a * noise(p);
    p = rot * p * 2.05 + vec2(11.3, 23.9);
    a *= 0.5;
  }
  return v;
}

// Band-limited circular jittered mineral grit (fades out cleanly before sub-pixel Nyquist aliasing!)
float grainDots(vec2 p, float density, float minR, float maxR) {
  vec2 fw = fwidth(p);
  float pxCell = max(fw.x, fw.y);
  float vis = 1.0 - smoothstep(minR * 0.65, maxR * 1.45, pxCell);
  if (vis <= 0.001) return 0.0;
  vec2 cell = floor(p);
  vec2 loc = fract(p) - 0.5;
  vec2 rnd = hash22(cell + 17.3);
  if (rnd.x < 1.0 - density) return 0.0;
  vec2 off = (hash22(cell + 89.1) - 0.5) * 0.55;
  float r = mix(minR, maxR, rnd.y);
  float d = length(loc - off);
  float aa = max(pxCell * 0.85, r * 0.45);
  return (1.0 - smoothstep(max(0.0, r - aa), r + aa, d)) * vis;
}

float sampleSurfaceY(float xMm) {
  float u = clamp((xMm + WORLD_HALF_W) / WORLD_W, 0.0, 1.0);
  vec4 enc = texture(uSurfaceTex, vec2(u, 0.5));
  float norm = (enc.r * 255.0 * 256.0 + enc.g * 255.0) / 65535.0;
  return norm * 32.0 - 16.0;
}

vec3 renderSkyAndForest(vec2 worldMm, float surfY) {
  // Isotropic millimeter sky coordinates (zero aspect distortion for Sun, Moon, bokeh!)
  float skyH = 215.0;
  float sy = clamp((surfY - worldMm.y) / skyH, 0.0, 1.35);
  float sx = worldMm.x / WORLD_W + 0.5;

  float rainDim = clamp(uRainIntensity * 0.24, 0.0, 0.58);
  float overcast = clamp(uCloudCover * 0.72 + rainDim * 0.48, 0.0, 0.92);

  // Authentic Czech forest sky palette
  vec3 nightZenith = vec3(0.010, 0.018, 0.044);
  vec3 nightHorizon = vec3(0.032, 0.052, 0.095);
  vec3 dawnZenith = vec3(0.09, 0.14, 0.28);
  vec3 dawnHorizon = vec3(0.82, 0.42, 0.24);
  vec3 dayZenith = vec3(0.14, 0.34, 0.64);
  vec3 dayHorizon = vec3(0.58, 0.73, 0.84);
  vec3 overcastSky = mix(vec3(0.048, 0.062, 0.084), vec3(0.36, 0.41, 0.44), uDaylight);

  vec3 zenith = mix(nightZenith, dayZenith, uDaylight);
  vec3 horizon = mix(nightHorizon, dayHorizon, uDaylight);
  zenith = mix(zenith, dawnZenith, uTwilight * 0.85);
  horizon = mix(horizon, dawnHorizon, uTwilight * 0.90);

  vec3 sky = mix(horizon, zenith, pow(clamp(sy, 0.0, 1.0), 0.55));
  sky = mix(sky, overcastSky * (0.76 + 0.24 * (1.0 - sy)), overcast * 0.72);

  // Crisp natural Czech night stars
  float starVis = (1.0 - smoothstep(0.0, 0.24, uDaylight)) * (1.0 - overcast * 0.85) * smoothstep(0.18, 0.52, sy);
  if (starVis > 0.01) {
    vec2 sGrid = floor(worldMm * 0.38);
    vec2 sLoc = fract(worldMm * 0.38) - 0.5;
    float rnd = hash12(sGrid + 13.7);
    if (rnd > 0.988) {
      float twinkle = 0.68 + 0.32 * sin(uTime * (1.4 + rnd * 3.8) + rnd * 90.0);
      float d = length(sLoc);
      float core = exp(-d * d * 56.0) * twinkle * starVis * (0.45 + (rnd - 0.988) * 60.0);
      vec3 sCol = mix(vec3(0.76, 0.86, 1.0), vec3(1.0, 0.92, 0.80), fract(rnd * 97.0));
      sky += sCol * core;
    }
  }

  // Real visible Sun in isotropic mm coordinates (100% circular!)
  vec2 sunWorldMm = vec2(
    (uSunSkyPos.x - 0.5) * 560.0,
    surfY - clamp(uSunSkyPos.y, 0.30, 0.86) * skyH
  );
  float sunDistMm = length(worldMm - sunWorldMm);
  float sunVis = smoothstep(-4.0, 3.0, uSunAltDeg);

  if (sunVis > 0.005) {
    vec3 sunCol = mix(vec3(1.0, 0.48, 0.20), vec3(1.0, 0.95, 0.84), smoothstep(0.0, 18.0, uSunAltDeg));
    float cloudAtten = 1.0 - overcast * 0.68;
    float mieGlow = exp(-sunDistMm * 0.009) * 0.46 + exp(-sunDistMm * 0.032) * 0.72;
    float sunDisk = smoothstep(12.5, 9.2, sunDistMm);
    sky += sunCol * mieGlow * sunVis * (0.4 + 0.6 * cloudAtten);
    sky += sunCol * sunDisk * 2.1 * sunVis * (1.0 - overcast * 0.82);
  }

  // Real visible cratered Moon in isotropic mm coordinates (100% circular, accurate Czech lunar phase!)
  float moonVis = smoothstep(-5.0, 2.0, uMoonAltDeg) * (1.0 - uDaylight * 0.78);
  vec2 moonWorldMm = vec2(
    (uMoonSkyPos.x - 0.5) * 540.0,
    surfY - clamp(max(uMoonSkyPos.y, 0.74), 0.68, 0.86) * skyH
  );
  if (moonVis > 0.01) {
    vec2 toMoon = worldMm - moonWorldMm;
    float moonR = 13.5;
    float mDist = length(toMoon);
    float cloudAtten = 1.0 - overcast * 0.55;

    // Soft dreamy photographic lunar Mie halo (zero spiky stripes!)
    vec3 haloCol = vec3(0.58, 0.70, 0.90);
    float halo = exp(-mDist * 0.011) * 0.22 + exp(-mDist * 0.042) * 0.34;
    sky += haloCol * halo * (0.28 + 0.72 * uMoonIllum) * moonVis * cloudAtten;

    if (mDist < moonR * 1.05) {
      vec2 mp = vec2(toMoon.x, -toMoon.y) / moonR;
      float r2 = dot(mp, mp);
      if (r2 < 1.0) {
        float mz = sqrt(max(0.0, 1.0 - r2));
        vec3 n = vec3(mp.x, mp.y, mz);

        float phaseAng = (uMoonPhase - 0.5) * 6.2831853;
        vec3 sunDir = normalize(vec3(sin(phaseAng), 0.12, cos(phaseAng)));
        float ndl = dot(n, sunDir);
        float lit = smoothstep(-0.07, 0.14, ndl);

        float maria = fbm(mp * 2.9 + vec2(2.4, -1.3));
        float craters = fbm3(mp * 10.5 - vec2(5.1, 3.2));
        float micro = noise(mp * 26.0);
        float albedo = 0.80 - smoothstep(0.45, 0.72, maria) * 0.34 - (1.0 - craters) * 0.12 + micro * 0.05;
        vec3 moonCol = vec3(0.95, 0.94, 0.89) * albedo;
        vec3 earthshine = vec3(0.07, 0.10, 0.16) * albedo * 0.45;

        float limb = smoothstep(1.0, 0.87, sqrt(r2));
        vec3 finalMoon = mix(earthshine, moonCol * (0.58 + 0.62 * clamp(ndl, 0.0, 1.0)), lit);
        sky = mix(sky, finalMoon * (1.12 * cloudAtten + 0.25), limb * moonVis);
      }
    }
  }

  // Soft drifting Czech clouds
  float cloudDrift = uTime * (0.004 + uWindSpeed * 0.0016);
  vec2 cPos = vec2(worldMm.x * 0.0062 + cloudDrift, sy * 2.8);
  float cNoise = fbm(cPos + vec2(fbm3(cPos * 1.4 - cloudDrift * 0.6) * 0.6));
  float cloudThreshold = mix(0.66, 0.24, clamp(uCloudCover, 0.0, 1.0));
  float cloudMask = smoothstep(cloudThreshold, cloudThreshold + 0.34, cNoise) * smoothstep(0.14, 0.42, sy);
  vec3 cloudLit = mix(vec3(0.11, 0.14, 0.21), vec3(0.90, 0.92, 0.95), uDaylight);
  cloudLit = mix(cloudLit, vec3(0.95, 0.64, 0.42), uTwilight * 0.78);
  vec3 cloudShadow = mix(vec3(0.025, 0.036, 0.065), vec3(0.36, 0.42, 0.49), uDaylight);
  float cloudShade = smoothstep(0.32, 0.78, fbm3(cPos + vec2(0.0, 0.35)));
  vec3 cloudColor = mix(cloudShadow, cloudLit, cloudShade * (1.0 - rainDim * 0.65));
  sky = mix(sky, cloudColor, cloudMask * (0.42 + 0.42 * uCloudCover));

  // DEEP PHOTOGRAPHIC BLURRED CZECH WOODLAND BACKDROP (f/1.8 shallow DOF!)
  // Rich shadowed woodland greens behind the clearing make the light mushroom POP dramatically!
  vec3 deepWoods = mix(vec3(0.012, 0.024, 0.024), vec3(0.065, 0.135, 0.065), uDaylight);
  deepWoods = mix(deepWoods, vec3(0.10, 0.075, 0.070), uTwilight * 0.55);

  // Layer 1: distant misty spruce forest silhouette
  float ridgeH = 0.54 + 0.14 * sin(sx * 6.8 + 1.3) + 0.09 * fbm3(vec2(sx * 14.0, 1.2));
  float ridgeMask = smoothstep(ridgeH + 0.12, ridgeH - 0.08, sy);
  vec3 ridgeCol = mix(deepWoods * 1.15, sky * 0.65, 0.32);
  sky = mix(sky, ridgeCol, ridgeMask * 0.80);

  // Layer 2: defocused vertical tree trunks (birch/spruce) & lush dark blurred canopy
  float trunkWave =
    smoothstep(0.76, 0.94, sin(worldMm.x * 0.042 + 0.6)) +
    smoothstep(0.80, 0.96, sin(worldMm.x * 0.068 - 2.1)) * 0.85;
  float trunks = clamp(trunkWave, 0.0, 1.0) * smoothstep(0.92, 0.16, sy);
  vec3 trunkCol = mix(vec3(0.010, 0.016, 0.018), vec3(0.075, 0.068, 0.055), uDaylight);
  sky = mix(sky, trunkCol, trunks * 0.52);

  float canopyEdge = 0.58 + 0.18 * fbm3(vec2(worldMm.x * 0.0085 + 3.1, 2.7));
  float canopyMask = smoothstep(canopyEdge + 0.18, canopyEdge - 0.14, sy);
  float foliageDapple = fbm3(vec2(worldMm.x * 0.016, sy * 6.5));
  vec3 midForest = deepWoods * (0.55 + 0.75 * foliageDapple);
  sky = mix(sky, midForest, canopyMask * 0.68);

  // Layer 3: creamy circular f/1.8 optical bokeh orbs (strictly inside cell bounds so zero edge clipping!)
  float bokehVis = smoothstep(0.68, 0.14, sy) * smoothstep(0.06, 0.22, sy) * (0.04 + 0.96 * uDaylight);
  vec2 bCoord = worldMm / 42.0;
  vec2 bi = floor(bCoord);
  vec2 bf = fract(bCoord) - 0.5;
  vec2 bo = (hash22(bi + 41.3) - 0.5) * 0.26;
  float bR = 0.11 + hash12(bi + 77.1) * 0.14;
  float bd = length(bf - bo);
  float bokehDisc = smoothstep(bR + 0.08, bR - 0.03, bd) * (0.65 + 0.35 * smoothstep(bR * 0.3, bR, bd));
  float bokehMask = step(0.64, hash12(bi + 19.4)) * bokehDisc * bokehVis;
  vec3 bokehCol = mix(
    vec3(0.32, 0.44, 0.62),
    mix(vec3(0.95, 0.88, 0.56), vec3(0.58, 0.80, 0.38), hash12(bi + 5.2)),
    uDaylight
  );
  sky += bokehCol * bokehMask * (0.24 * (1.0 - overcast * 0.68));

  // Layer 4: dark mossy forest floor bank behind the mushroom clearing
  float moundH = 0.22 + 0.065 * sin(sx * 5.2 - 0.9) + 0.035 * fbm3(vec2(worldMm.x * 0.015, 4.1));
  float moundMask = smoothstep(moundH + 0.10, moundH - 0.04, sy);
  vec3 moundCol = mix(vec3(0.014, 0.025, 0.016), vec3(0.075, 0.135, 0.048), uDaylight);
  moundCol = mix(moundCol, vec3(0.10, 0.075, 0.045), uTwilight * 0.45);
  moundCol *= 0.70 + 0.55 * fbm3(vec2(worldMm.x * 0.022, sy * 12.0));
  sky = mix(sky, moundCol, moundMask * 0.92);

  // Subtle diagonal volumetric sunbeams slanting DOWN through forest canopy (daytime only, never cartoon pinwheel!)
  if (sunVis > 0.05 && overcast < 0.85) {
    float slantDir = clamp((uSunSkyPos.x - 0.5) * 1.4, -0.85, 0.85);
    float beamCoord = (worldMm.x + (surfY - worldMm.y) * slantDir) * 0.016;
    float shaftNoise =
      pow(0.5 + 0.5 * sin(beamCoord * 2.1 + 0.6), 2.5) * 0.55 +
      pow(0.5 + 0.5 * sin(beamCoord * 4.3 - 1.4 + fbm3(vec2(beamCoord, 1.2))), 3.0) * 0.45;
    float shaftFade = smoothstep(0.0, 0.35, sy) * smoothstep(1.25, 0.25, sy) * exp(-abs(worldMm.x - sunWorldMm.x * 0.4) * 0.0022);
    vec3 beamCol = mix(vec3(1.0, 0.74, 0.42), vec3(1.0, 0.95, 0.78), smoothstep(2.0, 20.0, uSunAltDeg));
    sky += beamCol * shaftNoise * shaftFade * sunVis * (1.0 - overcast * 0.82) * 0.24;
  }

  // Rain atmospheric mist
  if (rainDim > 0.01) {
    vec3 mistCol = mix(vec3(0.042, 0.052, 0.070), vec3(0.38, 0.42, 0.45), uDaylight);
    sky = mix(sky, mistCol, rainDim * 0.46 * smoothstep(0.90, 0.0, sy));
  }

  return sky;
}

vec3 shadeRock(vec2 worldMm, float kindNorm, float rockHash, vec2 rockNorm2d, float crest, float wet, vec3 lightDir) {
  vec2 p = worldMm * 0.16 + vec2(rockHash * 91.0, rockHash * 47.0);
  float grainFine = noise(worldMm * 1.9 + rockHash * 33.0);
  float grainMed = fbm3(p * 1.8);
  float crack = smoothstep(0.46, 0.54, abs(fbm3(p * 1.1 + vec2(0.0, grainMed * 0.9)) - 0.5) * 2.0);
  float strata = sin(worldMm.y * 0.35 + worldMm.x * 0.08 + grainMed * 3.8) * 0.5 + 0.5;

  vec3 col;
  float rockPxMm = max(uViewSizeMm.x / max(uResolution.x, 1.0), 0.01);
  float rockSpeckVis = 1.0 - smoothstep(0.18, 0.45, rockPxMm);
  if (kindNorm < 0.17) {
    // Granite: natural Czech grey-taupe crystalline feldspar & dark biotite mica
    float speckLight = smoothstep(0.64, 0.78, noise(worldMm * 2.6 + rockHash * 19.0)) * rockSpeckVis;
    float speckDark = smoothstep(0.68, 0.82, noise(worldMm * 3.1 - rockHash * 41.0)) * rockSpeckVis;
    col = mix(vec3(0.24, 0.22, 0.20), vec3(0.38, 0.35, 0.32), grainMed);
    col = mix(col, vec3(0.50, 0.47, 0.42), speckLight * 0.38);
    col = mix(col, vec3(0.10, 0.10, 0.10), speckDark * 0.46);
  } else if (kindNorm < 0.50) {
    // Sandstone: warm weathered ochre-buff sedimentary cobble
    col = mix(vec3(0.36, 0.27, 0.17), vec3(0.50, 0.39, 0.25), strata * 0.65 + grainMed * 0.35);
    col *= 0.86 + 0.28 * grainFine;
  } else if (kindNorm < 0.83) {
    // Quartz pebble: earthy weathered cream-grey river stone
    col = mix(vec3(0.44, 0.40, 0.35), vec3(0.60, 0.56, 0.49), grainMed);
    col = mix(col, vec3(0.72, 0.69, 0.63), (1.0 - crack) * 0.32);
  } else {
    // Slate: dark blue-charcoal fractured stone
    col = mix(vec3(0.15, 0.17, 0.19), vec3(0.26, 0.28, 0.31), strata * 0.5 + grainMed * 0.5);
    col = mix(col, vec3(0.38, 0.40, 0.42), (1.0 - crack) * 0.20);
  }

  // Crisp micro-fractured 3D bevel normal
  float eps = 0.6;
  float h0 = fbm3(p * 2.4) * 0.7 + grainFine * 0.3;
  float hx = fbm3((worldMm + vec2(eps, 0.0)) * 0.16 * 2.4 + vec2(rockHash * 91.0, rockHash * 47.0)) * 0.7 + noise((worldMm + vec2(eps, 0.0)) * 1.9 + rockHash * 33.0) * 0.3;
  float hy = fbm3((worldMm + vec2(0.0, eps)) * 0.16 * 2.4 + vec2(rockHash * 91.0, rockHash * 47.0)) * 0.7 + noise((worldMm + vec2(0.0, eps)) * 1.9 + rockHash * 33.0) * 0.3;
  vec3 bump = vec3((h0 - hx) * 1.6, (h0 - hy) * 1.6, 1.0);
  float bevelWeight = smoothstep(0.72, 0.0, crest);
  vec3 N = normalize(vec3(rockNorm2d * bevelWeight * 1.35, 0.62 + crest * 0.90) + bump * 0.36);

  // Packed soil & clay crust clinging organically around rock perimeter
  float rimCrust = smoothstep(0.32, 0.0, crest) * (0.45 + 0.55 * grainMed);
  col = mix(col, vec3(0.14, 0.10, 0.068), rimCrust * 0.58);

  // Wet rock optical darkening + glossy mineral specular
  col = pow(col, vec3(1.0 + wet * 0.42)) * mix(1.0, 0.54, wet);

  float diff = clamp(dot(N, lightDir) * 0.65 + 0.42, 0.14, 1.15);
  vec3 halfDir = normalize(lightDir + vec3(0.0, 0.0, 1.0));
  float spec = pow(max(dot(N, halfDir), 0.0), mix(14.0, 58.0, wet)) * mix(0.05, 0.42, wet);

  return col * diff + vec3(0.72, 0.78, 0.86) * spec;
}

vec3 renderSoil(vec2 worldMm, float surfY) {
  float depth = worldMm.y - surfY;
  vec2 worldUv = vec2((worldMm.x + WORLD_HALF_W) / WORLD_W, clamp(worldMm.y / WORLD_D, 0.0, 1.0));

  vec4 geo = texture(uGeologyTex, worldUv);
  vec4 rNorm = texture(uRockNormTex, worldUv);

  // Pore-scale moisture perturbation so rain fronts finger organically between dirt particles!
  vec2 poreWarp = (vec2(fbm3(worldMm * 0.085), fbm3(worldMm * 0.085 + 19.3)) - 0.5) * vec2(0.009, 0.005);
  vec4 dyn = texture(uDynamicTex, clamp(worldUv + poreWarp, 0.0, 1.0));
  vec4 dynCrisp = texture(uDynamicTex, worldUv);

  float rockSdfMm = (geo.g - 0.5) * 48.0;
  float rockKind = geo.b;
  float rockHash = geo.a;

  float moisture = dyn.r;
  float fertilizer = dynCrisp.g;
  float burrow = dynCrisp.b;
  float rootDepl = dynCrisp.a;

  // CONTINUOUS PROCEDURAL GEOLOGICAL HORIZONS (ZERO quantized seams or halos!)
  vec2 warp = (vec2(
    fbm3(worldMm * 0.0045 + vec2(3.1, 1.7)),
    fbm3(worldMm * 0.0042 + vec2(12.4, 5.2))
  ) - 0.5) * vec2(58.0, 44.0);
  vec2 sp = vec2(worldMm.x + warp.x, depth + warp.y);

  // Multi-scale photographic earth micro-grain (band-limited to pixel footprint so scroll never shimmers!)
  float mmPerPx = max(uViewSizeMm.x / max(uResolution.x, 1.0), 0.01);
  float fineVis = 1.0 - smoothstep(0.14, 0.36, mmPerPx);
  float ultraVis = 1.0 - smoothstep(0.06, 0.16, mmPerPx);
  float medVis = 1.0 - smoothstep(0.45, 1.10, mmPerPx);
  float grainUltra = mix(0.5, fbm3(worldMm * 4.2), ultraVis);
  float grainFineRaw = mix(0.5, fbm3(worldMm * 1.35), fineVis);
  float grainFine = mix(grainFineRaw, grainFineRaw * 0.62 + grainUltra * 0.38, ultraVis);
  float grainMed = mix(0.5, fbm3(worldMm * 0.45 + 4.3), medVis);
  float grainCoarse = fbm3(worldMm * 0.14);
  float clodMottle = fbm(worldMm * 0.042 + vec2(2.7, 9.1));
  float strataWave = fbm(vec2(worldMm.x * 0.018, worldMm.y * 0.052));
  float microPebble =
    grainDots(worldMm * 0.58 + vec2(15.2, 6.8), 0.36, 0.12, 0.26) +
    grainDots(worldMm * 1.45 - vec2(4.7, 9.1), 0.42, 0.10, 0.22) * 0.7;
  microPebble = clamp(microPebble, 0.0, 1.0);
  float darkHumusSpeck =
    grainDots(worldMm * 0.72 - vec2(8.1, 11.4), 0.42, 0.14, 0.30) +
    grainDots(worldMm * 1.85 + vec2(3.3, 1.9), 0.48, 0.10, 0.24) * 0.65;
  darkHumusSpeck = clamp(darkHumusSpeck, 0.0, 1.0);

  // Smooth continuous horizon weights matching our geological profile
  float humusDepth = 28.0 + (fbm3(vec2(worldMm.x * 0.015, 2.5)) - 0.5) * 18.0 + (grainCoarse - 0.5) * 8.0;
  float wHumus = 1.0 - smoothstep(humusDepth - 10.0, humusDepth + 12.0, depth);

  float sandPocket = fbm3(sp * 0.0082 + vec2(7.2, 2.1));
  float sandBand1 = exp(-pow((sp.y - (145.0 + sp.x * 0.14)) / 36.0, 2.0));
  float sandBand2 = exp(-pow((sp.y - (440.0 - sp.x * 0.18)) / 54.0, 2.0));
  float sandRaw = max(
    max(sandBand1 * smoothstep(0.28, 0.52, sandPocket), sandBand2 * smoothstep(0.26, 0.50, sandPocket)),
    smoothstep(0.66, 0.78, sandPocket) * smoothstep(160.0, 240.0, depth) * smoothstep(820.0, 680.0, depth)
  );
  float wSand = smoothstep(0.32, 0.62, sandRaw + (grainCoarse - 0.5) * 0.16) * smoothstep(38.0, 68.0, depth);

  float clayStart = 240.0 + (fbm3(vec2(worldMm.x * 0.006, 5.1)) - 0.5) * 90.0;
  float wClay = smoothstep(clayStart - 35.0, clayStart + 55.0, depth) * (1.0 - wSand * 0.85);

  float ridge = 1.0 - abs(fbm3(sp * 0.007 + 4.0) * 2.0 - 1.0);
  float vein1 = exp(-pow((sp.y - (685.0 + sp.x * 0.16)) / 34.0, 2.0)) * smoothstep(0.45, 0.68, ridge);
  float vein2 = exp(-pow((sp.y - (1040.0 - sp.x * 0.11)) / 62.0, 2.0)) * smoothstep(0.35, 0.60, ridge);
  float deepBed = smoothstep(1090.0, 1170.0, depth + (fbm3(vec2(worldMm.x * 0.009, 8.4)) - 0.5) * 75.0);
  float wSandstone = clamp(max(max(vein1, vein2), deepBed), 0.0, 1.0);

  // Rich, authentic Czech forest earth palettes (linear space — deep, rich, photographic!)
  // O-Horizon Humus: velvety espresso forest leaf-mold with tiny decomposing organic fibers
  vec3 humusCol = mix(vec3(0.055, 0.038, 0.026), vec3(0.115, 0.078, 0.048), clodMottle * 0.6 + grainCoarse * 0.4);
  humusCol = mix(humusCol, vec3(0.22, 0.155, 0.088), smoothstep(0.84, 0.96, noise(worldMm * 1.15)) * 0.36 * fineVis);
  humusCol *= 0.82 + 0.34 * grainMed;

  // A-Horizon Topsoil Loam: rich Czech cambisol umber with fine quartz silt & organic crumbs
  vec3 loamCol = mix(vec3(0.135, 0.088, 0.054), vec3(0.225, 0.150, 0.092), clodMottle * 0.55 + strataWave * 0.45);
  loamCol *= 0.84 + 0.24 * grainCoarse + 0.14 * grainFine;
  loamCol = mix(loamCol, vec3(0.06, 0.042, 0.028), darkHumusSpeck * 0.24);
  loamCol = mix(loamCol, vec3(0.36, 0.29, 0.21), microPebble * 0.22);

  // Golden-Ochre Quartz Sand Lenses: warm realistic mineral sand (NOT chalk white!), sparkling fine grains on zoom
  float sandRipple = 0.5 + 0.5 * sin(worldMm.y * 0.26 + worldMm.x * 0.05 + strataWave * 4.5);
  vec3 sandCol = mix(vec3(0.28, 0.21, 0.125), vec3(0.42, 0.325, 0.195), sandRipple * 0.5 + grainMed * 0.5);
  float sandSparkle = smoothstep(0.82, 0.98, noise(worldMm * 3.4)) * ultraVis;
  sandCol = mix(sandCol, vec3(0.19, 0.135, 0.082), darkHumusSpeck * 0.24);
  sandCol += vec3(0.12, 0.10, 0.07) * sandSparkle;

  // B-Horizon Clay Subsoil: rich terracotta-sienna bedded clay with iron-oxide mottling
  float clayBed = 0.5 + 0.5 * sin(worldMm.y * 0.16 - worldMm.x * 0.03 + strataWave * 4.2);
  vec3 clayCol = mix(vec3(0.19, 0.105, 0.062), vec3(0.31, 0.175, 0.102), clayBed * 0.6 + grainCoarse * 0.4);
  float ironMottle = smoothstep(0.58, 0.84, fbm3(worldMm * 0.045 + 14.0));
  clayCol = mix(clayCol, vec3(0.35, 0.165, 0.075), ironMottle * 0.38);
  clayCol *= 0.88 + 0.22 * grainFine;

  // C-Horizon Sandstone Veins: stratified warm weathered rock bands
  float bedLine = 0.5 + 0.5 * sin(worldMm.y * 0.52 + strataWave * 3.5);
  vec3 sandstoneCol = mix(vec3(0.24, 0.185, 0.125), vec3(0.37, 0.295, 0.205), bedLine * 0.65 + grainFine * 0.35);

  // Seamless organic blend across all horizons
  vec3 soilAlbedo = loamCol;
  soilAlbedo = mix(soilAlbedo, clayCol, wClay);
  soilAlbedo = mix(soilAlbedo, sandCol, wSand);
  soilAlbedo = mix(soilAlbedo, sandstoneCol, wSandstone);
  soilAlbedo = mix(soilAlbedo, humusCol, wHumus);

  // Mossy turf root-mat right at the top 0..6mm rim
  float mossEdge = smoothstep(6.8, 0.0, depth) * (0.45 + 0.55 * fbm3(vec2(worldMm.x * 0.16, depth * 0.3)));
  vec3 mossCol = mix(vec3(0.025, 0.055, 0.020), vec3(0.085, 0.145, 0.045), uDaylight);
  soilAlbedo = mix(soilAlbedo, mossCol, mossEdge * 0.72);

  // Organic fertilizer from decayed severed roots -> deep fertile dark-humus enrichment
  float fertVis = clamp(fertilizer * 1.15, 0.0, 1.0);
  soilAlbedo = mix(soilAlbedo, vec3(0.048, 0.042, 0.024), fertVis * 0.50 * (0.65 + 0.35 * grainMed));

  // Smooth band-limited tactile normal (no 2x2 quad specular fireflies on scroll!)
  float hSoil = grainCoarse * 0.56 + grainMed * 0.28 + grainFine * 0.16 + microPebble * 0.12 * fineVis;
  float normalGain = mix(1.8, 3.2, fineVis);
  vec3 soilN = normalize(vec3(-dFdx(hSoil) * normalGain, -dFdy(hSoil) * normalGain, 1.0));

  float surfaceSun = mix(0.42, 1.0, uDaylight) * (1.0 - clamp(uRainIntensity * 0.09, 0.0, 0.24));
  float depthShade = mix(1.0, 0.70, smoothstep(50.0, 1180.0, depth));
  vec3 lightDir = normalize(vec3((uSunSkyPos.x - 0.5) * 0.55, -0.80, 0.64));
  float soilDiff = clamp(dot(soilN, lightDir) * 0.42 + 0.68, 0.38, 1.16);

  // PHYSICALLY-BASED WETNESS OPTICAL MODEL (refractive darkening + richer chroma + smooth damp sheen)
  float effectiveWet = clamp(moisture - rootDepl * 0.14, 0.0, 1.0);
  float wetDark = smoothstep(0.18, 0.90, effectiveWet);
  vec3 wetAlbedo = pow(max(soilAlbedo, vec3(0.001)), vec3(1.0 + wetDark * 0.44)) * mix(1.0, 0.48, wetDark);
  wetAlbedo = mix(wetAlbedo, soilAlbedo * 1.14, clamp(rootDepl * 0.36, 0.0, 0.30));

  vec3 halfDir = normalize(lightDir + vec3(0.0, 0.0, 1.0));
  float wetSheen =
    pow(max(dot(soilN, halfDir), 0.0), mix(10.0, 22.0, wetDark)) *
    smoothstep(0.46, 0.94, effectiveWet) *
    (0.06 + 0.10 * (grainCoarse * 0.6 + grainMed * 0.4));

  vec3 soilCol = wetAlbedo * soilDiff + vec3(0.58, 0.68, 0.80) * wetSheen * (0.45 + 0.55 * surfaceSun);

  // Soft soil contact AO around embedded stones & boulders
  float rockAo = smoothstep(0.0, 8.5, rockSdfMm);
  soilCol *= mix(0.42, 1.0, rockAo);

  // Crisp anti-aliased stones with micro-roughened perimeter so dirt hugs them seamlessly!
  float roughSdf = rockSdfMm + (grainMed - 0.5) * 0.85;
  float aa = max(fwidth(roughSdf), 0.32);
  float rockMask = 1.0 - smoothstep(-aa, aa, roughSdf);
  if (rockMask > 0.001) {
    vec2 rn = rNorm.rg * 2.0 - 1.0;
    float crest = rNorm.b;
    vec3 rockColor = shadeRock(worldMm, rockKind, rockHash, rn, crest, wetDark * 0.9, lightDir);
    soilCol = mix(soilCol, rockColor, rockMask);
  }

  // Earthworm carved burrows: crisp granular crumbly recessed walls (stays sharp even on 5x macro zoom!)
  float burrowRough = clamp(burrow + (grainMed - 0.5) * 0.26 + (grainFine - 0.5) * 0.14, 0.0, 1.0);
  if (burrowRough > 0.08 && burrow > 0.02 && rockMask < 0.5) {
    vec2 texel = vec2(1.0 / 160.0, 1.0 / 320.0);
    float bUp = texture(uDynamicTex, clamp(worldUv + vec2(0.0, -texel.y), 0.0, 1.0)).b;
    float bDn = texture(uDynamicTex, clamp(worldUv + vec2(0.0, texel.y), 0.0, 1.0)).b;
    float cavity = smoothstep(0.14, 0.68, burrowRough);
    float topShadow = clamp((burrow - bUp) * 2.8, 0.0, 1.0);
    float botRim = clamp((burrow - bDn) * 2.2, 0.0, 1.0);

    vec3 cavityCol = soilCol * (0.15 + 0.16 * grainFine);
    soilCol = mix(soilCol, cavityCol, cavity * 0.90);
    soilCol *= 1.0 - topShadow * 0.38;
    soilCol += soilCol * botRim * 0.24;
  }

  // Soft dark glass-lip shadow right under meadow turf & subtle subterranean lighting
  float topLipAo = mix(0.62, 1.0, smoothstep(0.0, 12.0, depth));
  // Keep nighttime soil realistically dimmer & moodier while still clearly legible for root-watching!
  float diurnalSoil = mix(0.56, 1.0, uDaylight);
  soilCol *= topLipAo * depthShade * diurnalSoil;

  // Subtle glass-wall observation highlight near cursor when inspecting underground soil & rocks
  if (uCursorActive > 0.5 && uCursorWorldMm.y > surfY - 12.0) {
    float cDist = length(worldMm - uCursorWorldMm);
    float spot = exp(-cDist * cDist / (54.0 * 54.0));
    vec3 cursorDir = normalize(vec3((uCursorWorldMm - worldMm) * 0.045, 0.85));
    float relief = clamp(dot(soilN, cursorDir), 0.0, 1.0);
    soilCol += soilCol * spot * (0.20 + 0.24 * relief) + vec3(0.10, 0.09, 0.075) * spot * wetDark * 0.14;
  }

  float wallDist = 1.0 - smoothstep(WORLD_HALF_W - 26.0, WORLD_HALF_W, abs(worldMm.x));
  soilCol *= mix(0.76, 1.0, wallDist);

  return soilCol;
}

void main() {
  float worldX = uCameraCenterMm.x + (vUv.x - 0.5) * uViewSizeMm.x;
  float worldY = uCameraCenterMm.y + (0.5 - vUv.y) * uViewSizeMm.y;
  vec2 worldMm = vec2(worldX, worldY);

  float surfY = sampleSurfaceY(worldX);
  float microContour = (fbm3(vec2(worldX * 0.22, 3.7)) - 0.5) * 2.8 + (noise(vec2(worldX * 0.9, 1.1)) - 0.5) * 1.0;
  float exactSurfY = surfY + microContour;

  float edgePx = max(fwidth(worldY - exactSurfY), 0.35);
  float soilMask = smoothstep(-edgePx, edgePx, worldY - exactSurfY);

  vec3 col;
  if (soilMask <= 0.001) {
    col = renderSkyAndForest(worldMm, exactSurfY);
  } else if (soilMask >= 0.999) {
    col = renderSoil(worldMm, exactSurfY);
  } else {
    vec3 sky = renderSkyAndForest(worldMm, exactSurfY);
    vec3 soil = renderSoil(worldMm, exactSurfY);
    col = mix(sky, soil, soilMask);
  }

  fragColor = vec4(col, 1.0);
}
`;
