export const MUSHROOM_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform vec2 uCameraCenterMm;
uniform vec2 uViewSizeMm;
uniform float uTime;

uniform vec2 uBasePosMm;
uniform float uHeightMm;
uniform float uCapRadiusMm;
uniform float uCapOpenness;
uniform float uStipeRadiusMm;
uniform float uVeilTear;
uniform float uGillExposure;
uniform float uStipeCurve;
uniform float uTurgor;

uniform float uWobbleAngle;
uniform float uWobbleSquash;

uniform int uDropletCount;
uniform vec4 uDroplets[24];

uniform vec3 uKeyLightDir;
uniform vec3 uKeyLightCol;
uniform vec3 uAmbientCol;
uniform float uDaylight;
uniform float uRainIntensity;

const float MAT_NONE = 0.0;
const float MAT_CAP = 1.0;
const float MAT_STIPE = 2.0;
const float MAT_GILLS = 3.0;
const float MAT_ANNULUS = 4.0;
const float MAT_WATER = 5.0;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float noise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n0 = hash12(i.xy + i.z * 37.0);
  float n1 = hash12(i.xy + vec2(1.0, 0.0) + i.z * 37.0);
  float n2 = hash12(i.xy + vec2(0.0, 1.0) + i.z * 37.0);
  float n3 = hash12(i.xy + vec2(1.0, 1.0) + i.z * 37.0);
  float n4 = hash12(i.xy + (i.z + 1.0) * 37.0);
  float n5 = hash12(i.xy + vec2(1.0, 0.0) + (i.z + 1.0) * 37.0);
  float n6 = hash12(i.xy + vec2(0.0, 1.0) + (i.z + 1.0) * 37.0);
  float n7 = hash12(i.xy + vec2(1.0, 1.0) + (i.z + 1.0) * 37.0);
  return mix(
    mix(mix(n0, n1, f.x), mix(n2, n3, f.x), f.y),
    mix(mix(n4, n5, f.x), mix(n6, n7, f.x), f.y),
    f.z
  );
}

float smin(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / k;
  return min(a, b) - h * h * k * 0.25;
}

float smax(float a, float b, float k) {
  return -smin(-a, -b, k);
}

float stemCenterX(float y) {
  float h = clamp(y / max(uHeightMm, 1.0), 0.0, 1.2);
  return sin(h * 2.5) * uStipeCurve * uHeightMm * 0.16;
}

vec3 unwarpWobble(vec3 p) {
  float h = clamp(p.y / max(uHeightMm, 1.0), 0.0, 1.35);
  float bend = uWobbleAngle * pow(h, 1.55);
  float c = cos(-bend);
  float s = sin(-bend);
  vec3 q = p;
  q.y /= (1.0 + uWobbleSquash * h);
  q.x = p.x * c - p.y * s * 0.42;
  return q;
}

vec2 mapMushroom(vec3 worldP) {
  vec3 p = unwarpWobble(worldP);

  float stemH = max(uHeightMm * mix(0.58, 0.72, uCapOpenness), 1.5);
  float capR = max(uCapRadiusMm, 1.0);
  float capH = capR * mix(0.92, 0.54, uCapOpenness);
  float stipeR = max(uStipeRadiusMm, 1.2);

  // 1. Plump fibrous stipe with bulbous base nestled deep into humus
  float yClamped = clamp(p.y, -6.0, stemH + capH * 0.35);
  float syNorm = clamp(p.y / max(stemH, 1.0), 0.0, 1.0);
  float sx = stemCenterX(p.y);
  vec2 stipeXZ = vec2(p.x - sx, p.z);
  float stipeAng = atan(stipeXZ.y, stipeXZ.x);
  float bulb = exp(-pow((p.y - 4.0) / max(stipeR * 1.45, 3.0), 2.0)) * stipeR * 0.34;
  float taper = mix(1.06, 0.80, syNorm);
  float fiberFlute = sin(stipeAng * 20.0 + p.y * 0.07) * stipeR * 0.014;
  float curStipeR = stipeR * taper + bulb + fiberFlute;
  float dStipe = length(vec3(stipeXZ.x, p.y - yClamped, stipeXZ.y)) - curStipeR;

  // 2. Delicate drooping papery annulus skirt hugging the upper stem!
  float dAnnulus = 1e5;
  if (uVeilTear > 0.10 && stemH > 16.0) {
    float ringY = stemH - capH * 0.16 - uVeilTear * stemH * 0.14;
    float ringScale = smoothstep(0.10, 0.70, uVeilTear);
    float rDist = length(stipeXZ);
    float skirtR = stipeR * (1.02 + 0.44 * ringScale);
    // Thin flared papery cone drooping softly down around the stem
    float droop = max(0.0, rDist - stipeR * 0.85) * 0.82;
    float softWave = sin(stipeAng * 5.0 + 0.4) * 0.55 * ringScale;
    float dy = p.y - (ringY - droop + softWave);
    float radialClip = max(rDist - skirtR, stipeR * 0.72 - rDist);
    dAnnulus = max(abs(dy) - 0.72, radialClip) - 0.15;
  }

  // 3. Sculptural Velvety Cap Dome with natural wild silhouette
  float capBaseY = stemH - capH * mix(0.28, 0.08, uCapOpenness);
  vec3 cp = vec3(p.x - stemCenterX(stemH), p.y - capBaseY, p.z);
  float radial = length(cp.xz);
  float capAng = atan(cp.z, cp.x);

  float wildWave =
    1.0 +
    0.030 * sin(capAng * 3.0 + 0.7) * uCapOpenness +
    0.016 * cos(capAng * 5.0 - 1.4) * uCapOpenness;
  float effCapR = capR * wildWave;

  vec3 domeScale = vec3(effCapR, capH, effCapR);
  float dDomeOuter = (length(cp / domeScale) - 1.0) * min(effCapR, capH);

  // Subtle natural crown umbo
  float umboR = radial / max(effCapR, 1.0);
  dDomeOuter -= exp(-umboR * umboR * 6.0) * capH * 0.075 * uCapOpenness;

  // Deep hollowed underside cavity to showcase radiating gills!
  float underHeight = mix(-capH * 0.40, capH * 0.18, uCapOpenness);
  float marginThickness = mix(capR * 0.17, capR * 0.08, uCapOpenness);
  vec3 innerCenter = vec3(cp.x, cp.y - underHeight + capH * 0.45, cp.z);
  vec3 innerScale = vec3(max(1.0, effCapR - marginThickness), capH * 0.74, max(1.0, effCapR - marginThickness));
  float dUnderCarve = (length(innerCenter / innerScale) - 1.0) * min(innerScale.x, innerScale.y);

  float lipY = mix(-capH * 0.12, 0.0, uCapOpenness) + sin(capAng * 4.0) * 0.65 * uCapOpenness;
  float dBottomClip = -(cp.y - lipY);

  float dCap = smax(dDomeOuter, -dUnderCarve, max(1.1, capR * 0.055));
  dCap = smax(dCap, dBottomClip, max(1.3, capR * 0.065));

  // 4. Real 3D Radiating Gills (Lamellae)
  float dGills = 1e5;
  if (uGillExposure > 0.05 && capR > 8.0) {
    float gillOuter = effCapR - marginThickness * 0.78;
    float gillInner = stipeR * 0.90;
    float gillBand = max(radial - gillOuter, gillInner - radial);
    float gillTop = cp.y - capH * 0.46;
    float gillBot = -(cp.y - (lipY + 0.35));
    float gillBox = max(gillBand, max(gillTop, gillBot));

    float bladeWave = abs(sin(capAng * 28.0)) * 0.65 + abs(sin(capAng * 56.0)) * 0.35;
    float bladeDist = (bladeWave - 0.30) * max(0.36, radial * 0.022);
    dGills = max(gillBox, max(dDomeOuter + 0.65, bladeDist));
  }

  float dBody = smin(dStipe, dCap, max(1.4, stipeR * 0.24));
  float mat = MAT_CAP;
  if (dStipe < dCap - 0.1) mat = MAT_STIPE;
  if (dAnnulus < dBody) {
    dBody = smin(dBody, dAnnulus, 0.65);
    if (dAnnulus < dStipe && dAnnulus < dCap) mat = MAT_ANNULUS;
  }
  if (dGills < dBody) {
    dBody = dGills;
    mat = MAT_GILLS;
  }

  // 5. Crisp 3D Water Droplets perched directly on cap dome curvature
  // Fast early-out: only evaluate droplet loop when ray is within 4.5mm of outer cap surface!
  if (uDropletCount > 0 && capR > 8.0 && dDomeOuter < 4.5 && dDomeOuter > -4.5) {
    for (int i = 0; i < 24; i++) {
      if (i >= uDropletCount) break;
      vec4 dr = uDroplets[i];
      if (dr.w < 0.5) continue;
      float nx = dr.x;
      float nz = sqrt(max(0.05, 1.0 - nx * nx)) * (0.26 + 0.68 * dr.y);
      float rHoriz = length(vec2(nx, nz));
      float rClamped = min(rHoriz, 0.92);
      vec2 xzDir = rHoriz > 0.001 ? vec2(nx, nz) / rHoriz : vec2(0.0, 1.0);
      float dropX = xzDir.x * rClamped * capR;
      float dropZ = xzDir.y * rClamped * capR;
      float dropY = sqrt(max(0.02, 1.0 - rClamped * rClamped)) * capH;

      vec3 qd = cp - vec3(dropX, dropY, dropZ);
      qd.y *= 1.18;
      float dDrop = length(qd) - dr.z * 1.15;
      if (dDrop < dBody) {
        dBody = dDrop;
        mat = MAT_WATER;
      }
    }
  }

  float dGround = -(p.y + 4.5);
  dBody = max(dBody, dGround);

  return vec2(dBody, mat);
}

vec3 calcNormal(vec3 p) {
  const vec2 e = vec2(0.25, -0.25);
  return normalize(
    e.xyy * mapMushroom(p + e.xyy).x +
    e.yyx * mapMushroom(p + e.yyx).x +
    e.yxy * mapMushroom(p + e.yxy).x +
    e.xxx * mapMushroom(p + e.xxx).x
  );
}

float calcAO(vec3 pos, vec3 nor) {
  float occ = 0.0;
  float sca = 1.0;
  for (int i = 0; i < 3; i++) {
    float h = 1.1 + 3.4 * float(i);
    float d = mapMushroom(pos + h * nor).x;
    occ += (h - d) * sca;
    sca *= 0.58;
  }
  return clamp(1.0 - 0.17 * occ, 0.14, 1.0);
}

void main() {
  if (uHeightMm < 0.35 || uCapRadiusMm < 0.35) {
    discard;
  }

  float worldX = uCameraCenterMm.x + (vUv.x - 0.5) * uViewSizeMm.x;
  float worldY = uCameraCenterMm.y + (0.5 - vUv.y) * uViewSizeMm.y;
  vec2 localXY = vec2(worldX - uBasePosMm.x, uBasePosMm.y - worldY);

  float maxW = max(uCapRadiusMm * 1.50, uStipeRadiusMm * 2.6) + abs(uWobbleAngle) * uHeightMm + 16.0;
  float maxH = uHeightMm + uCapRadiusMm * 0.72 + 16.0;
  if (abs(localXY.x) > maxW || localXY.y < -14.0 || localXY.y > maxH) {
    discard;
  }

  // Soft realistic cast shadow on the dark mossy soil under the cap
  float groundShadow = 0.0;
  if (localXY.y > -10.0 && localXY.y < 10.0) {
    float shR = max(uCapRadiusMm * 0.95, uStipeRadiusMm * 1.7);
    vec2 shP = vec2((localXY.x + uKeyLightDir.x * 12.0) / shR, (localXY.y + 1.2) / 5.2);
    groundShadow = exp(-dot(shP, shP) * 2.2) * (0.30 + 0.36 * uDaylight) * smoothstep(2.0, 22.0, uHeightMm);
  }

  // Subtle upward low-angle macro lens so underside gills peek out sculpturally!
  float camZ = 225.0;
  vec3 ro = vec3(localXY.x, localXY.y - 6.5, camZ);
  vec3 rd = normalize(vec3(localXY.x * 0.00075, 0.072, -1.0));

  float boundR = max(uHeightMm, uCapRadiusMm) * 1.38 + 14.0;
  float t = max(0.0, camZ - boundR);
  float tMax = camZ + boundR;

  float hitMat = MAT_NONE;
  vec3 hitPos = vec3(0.0);
  float minD = 1e5;

  for (int i = 0; i < 52; i++) {
    vec3 pos = ro + rd * t;
    vec2 res = mapMushroom(pos);
    minD = min(minD, res.x);
    if (res.x < 0.14) {
      hitPos = pos;
      hitMat = res.y;
      break;
    }
    t += res.x * 0.92;
    if (t > tMax) break;
  }

  if (hitMat < 0.5) {
    if (groundShadow > 0.004) {
      fragColor = vec4(0.015, 0.02, 0.015, groundShadow);
      return;
    }
    discard;
  }

  vec3 N = calcNormal(hitPos);
  vec3 V = -rd;
  vec3 L = normalize(uKeyLightDir);
  float ao = calcAO(hitPos, N);

  vec3 wp = unwarpWobble(hitPos);
  float radialNorm = clamp(length(wp.xz) / max(uCapRadiusMm, 1.0), 0.0, 1.0);
  float hNorm = clamp(wp.y / max(uHeightMm, 1.0), 0.0, 1.0);

  float microTex = noise3(wp * 0.42) * 0.55 + noise3(wp * 1.45) * 0.45;
  float radialFiber = noise3(vec3(atan(wp.z, wp.x) * 18.0, length(wp.xz) * 0.16, wp.y * 0.10));
  float capScales = smoothstep(0.62, 0.88, noise3(wp * 0.24 + vec3(4.1, 2.3, 1.7)));

  vec3 col;
  float alpha = 1.0;

  if (hitMat > 4.5) {
    // 3D GLISTENING CRYSTAL WATER DROPLET (dark refracted rim + piercing specular highlight!)
    float fresnel = pow(1.0 - max(dot(N, V), 0.0), 2.6);
    vec3 H = normalize(L + V);
    float spec1 = pow(max(dot(N, H), 0.0), 160.0) * 3.0;
    float spec2 = pow(max(dot(N, normalize(vec3(-0.4, 0.8, 0.55))), 0.0), 42.0) * 0.55;
    vec3 skyRefl = mix(vec3(0.38, 0.48, 0.65), vec3(0.92, 0.96, 1.0), uDaylight);
    // Subtle dark refraction rim so beads read crisply even on creamy light cap!
    vec3 interior = mix(vec3(0.28, 0.27, 0.25), skyRefl * 0.82, clamp(dot(N, L) * 0.5 + 0.5, 0.0, 1.0));
    col = mix(interior, skyRefl, 0.22 + fresnel * 0.62);
    col += uKeyLightCol * spec1 + skyRefl * spec2;
  } else {
    vec3 microN = normalize(N + vec3(microTex - 0.5, radialFiber - 0.5, 0.0) * (hitMat == MAT_STIPE ? 0.16 : 0.11));

    vec3 albedo;
    float sssAmount = 0.0;
    float specStrength = 0.08;
    float specPower = 18.0;

    if (hitMat < 1.5) {
      // LUSCIOUS LIGHT CREAMY CAP (never blown-out white! Rich warm ivory, toasted-almond umbo, silky scales)
      vec3 pearlIvory = vec3(0.68, 0.63, 0.54);
      vec3 warmAlmond = vec3(0.50, 0.41, 0.30);
      vec3 softMargin = vec3(0.74, 0.70, 0.62);
      float crownMask = exp(-radialNorm * radialNorm * 2.8);
      albedo = mix(softMargin, pearlIvory, smoothstep(1.0, 0.30, radialNorm));
      albedo = mix(albedo, warmAlmond, crownMask * (0.42 + 0.35 * uCapOpenness));
      // Delicate silky brownish-cream wild cuticle flecks & fibers
      albedo = mix(albedo, warmAlmond * 0.88, capScales * 0.24 * (1.0 - radialNorm * 0.5));
      albedo *= 0.91 + 0.14 * radialFiber + (microTex - 0.5) * 0.06;

      float wetCap = clamp(uRainIntensity * 0.35 + (uDropletCount > 0 ? 0.28 : 0.0), 0.0, 0.85);
      specStrength = mix(0.08, 0.32, wetCap);
      specPower = mix(20.0, 56.0, wetCap);
      sssAmount = mix(0.45, 0.85, radialNorm) * (0.7 + 0.3 * uTurgor);
    } else if (hitMat < 2.5) {
      // FIBROUS CREAM STIPE WITH EARTHY SOIL-STAINED BULBOUS BASE
      vec3 stipeIvory = vec3(0.62, 0.57, 0.49);
      vec3 baseHumus = vec3(0.22, 0.16, 0.11);
      float dirtSpeck = smoothstep(0.60, 0.86, microTex) * smoothstep(0.26, 0.0, hNorm);
      albedo = mix(baseHumus, stipeIvory, smoothstep(0.0, 0.22, hNorm));
      albedo = mix(albedo, vec3(0.14, 0.10, 0.06), dirtSpeck * 0.65);
      albedo *= 0.88 + 0.16 * radialFiber;
      sssAmount = 0.28;
      specStrength = 0.06;
    } else if (hitMat < 3.5) {
      // AUTHENTIC RADIATING GILLS (warm dusty rose-cinnamon Agaricus lamellae with deep depth AO!)
      vec3 youngGill = vec3(0.56, 0.45, 0.40);
      vec3 matureGill = vec3(0.26, 0.17, 0.14);
      albedo = mix(youngGill, matureGill, uGillExposure * 0.80);
      albedo *= 0.42 + 0.58 * ao;
      sssAmount = 0.35;
      specStrength = 0.03;
    } else {
      // DELICATE PAPERY ANNULUS SKIRT
      albedo = vec3(0.66, 0.61, 0.53) * (0.88 + 0.16 * microTex);
      sssAmount = 0.62;
      specStrength = 0.04;
    }

    // Sculptural directional lighting (strong contrast so 3D form reads unmistakably!)
    float ndl = dot(microN, L);
    float diff = clamp((ndl + 0.16) / 1.16, 0.0, 1.0);
    // Self-shadowing under cap overhang on upper stem
    float underCapShadow = hitMat == MAT_STIPE ? smoothstep(0.45, 0.88, hNorm) * uCapOpenness * 0.52 : 0.0;
    float shadeAo = ao * (1.0 - underCapShadow);

    // Warm honey-amber Subsurface Scattering through thin translucent cap rim
    float backLit = pow(clamp(dot(V, -L) * 0.5 + 0.5, 0.0, 1.0), 2.2) * 0.4 + clamp(-ndl * 0.5 + 0.5, 0.0, 1.0) * 0.6;
    vec3 sssCol = vec3(0.95, 0.68, 0.36) * sssAmount * backLit * uKeyLightCol * 0.34;

    // Warm earthy upward bounce light illuminating gills & lower cap
    float bounce = clamp(-microN.y * 0.72 + 0.28, 0.0, 1.0);
    vec3 bounceCol = vec3(0.24, 0.18, 0.11) * bounce * (0.35 + 0.65 * uDaylight) * 0.42;

    // Tactile velvety Fresnel rim highlight
    float rim = pow(1.0 - max(dot(microN, V), 0.0), 3.4);
    vec3 rimCol = mix(uAmbientCol * 1.2, uKeyLightCol * 0.75, 0.5) * rim * 0.24;

    vec3 H = normalize(L + V);
    float spec = pow(max(dot(microN, H), 0.0), specPower) * specStrength;

    col = albedo * (uAmbientCol * (0.42 + 0.58 * shadeAo) + uKeyLightCol * diff * (0.28 + 0.72 * shadeAo) + bounceCol);
    col += sssCol * albedo + rimCol + uKeyLightCol * spec;

    alpha = smoothstep(0.32, 0.02, minD);
  }

  fragColor = vec4(col, alpha);
}
`;
