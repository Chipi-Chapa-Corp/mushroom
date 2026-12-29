export const MYCELIUM_VERT = `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aCtrl0;
layout(location = 2) in vec4 aCtrl1;
layout(location = 3) in vec4 aMeta0;
layout(location = 4) in vec4 aMeta1;

uniform vec2 uCameraCenterMm;
uniform vec2 uViewSizeMm;
uniform vec2 uResolution;
uniform int uPass;

out vec2 vWorldMm;
flat out vec2 vP0;
flat out vec2 vPc;
flat out vec2 vP1;
flat out vec2 vRadii;
flat out vec4 vMeta0;
flat out vec4 vMeta1;

void main() {
  float kind = aMeta0.w;
  bool keep = (uPass == 0 && kind < 0.5) || (uPass == 1 && kind > 0.5) || (uPass == 2 && kind < 0.5);
  if (!keep) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    return;
  }

  vec2 p0 = aCtrl0.xy;
  vec2 pc = aCtrl0.zw;
  vec2 p1 = aCtrl1.xy;
  float r0 = aCtrl1.z;
  float r1 = aCtrl1.w;

  vec2 bMin = min(min(p0, pc), p1);
  vec2 bMax = max(max(p0, pc), p1);
  float maxR = max(r0, r1);
  float pxMm = max(uViewSizeMm.x / max(uResolution.x, 1.0), 0.01);
  float pad = uPass == 0
    ? max(maxR * 3.4 + 1.2, pxMm * 3.5)
    : max(maxR * 1.9 + pxMm * 2.5, pxMm * 3.2);
  bMin -= vec2(pad);
  bMax += vec2(pad);

  vec2 uvBox = vec2(aCorner.x * 0.5 + 0.5, aCorner.y);
  vec2 worldMm = mix(bMin, bMax, uvBox);

  vec2 ndc;
  ndc.x = ((worldMm.x - uCameraCenterMm.x) / uViewSizeMm.x) * 2.0;
  ndc.y = ((uCameraCenterMm.y - worldMm.y) / uViewSizeMm.y) * 2.0;
  gl_Position = vec4(ndc, 0.0, 1.0);

  vWorldMm = worldMm;
  vP0 = p0;
  vPc = pc;
  vP1 = p1;
  vRadii = vec2(r0, r1);
  vMeta0 = aMeta0;
  vMeta1 = aMeta1;
}
`;

export const MYCELIUM_FRAG = `#version 300 es
precision highp float;
precision highp int;

in vec2 vWorldMm;
flat in vec2 vP0;
flat in vec2 vPc;
flat in vec2 vP1;
flat in vec2 vRadii;
flat in vec4 vMeta0;
flat in vec4 vMeta1;

out vec4 fragColor;

uniform sampler2D uSurfaceTex;
uniform float uTime;
uniform float uDaylight;
uniform int uPass;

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

float dot2(vec2 v) {
  return dot(v, v);
}

// Exact distance & closest parameter t in [0, 1] to quadratic Bezier (A, B, C)
vec2 sdBezier(vec2 pos, vec2 A, vec2 B, vec2 C) {
  vec2 a = B - A;
  vec2 b = A - 2.0 * B + C;
  if (dot2(b) < 1e-6) {
    vec2 ac = C - A;
    float t = clamp(dot(pos - A, ac) / max(dot2(ac), 1e-6), 0.0, 1.0);
    return vec2(length(pos - mix(A, C, t)), t);
  }
  vec2 c = a * 2.0;
  vec2 d = A - pos;

  float kk = 1.0 / dot(b, b);
  float kx = kk * dot(a, b);
  float ky = kk * (2.0 * dot(a, a) + dot(d, b)) / 3.0;
  float kz = kk * dot(d, a);

  float res = 0.0;
  float bestT = 0.0;

  float p = ky - kx * kx;
  float p3 = p * p * p;
  float q = kx * (2.0 * kx * kx - 3.0 * ky) + kz;
  float h = q * q + 4.0 * p3;

  if (h >= 0.0) {
    h = sqrt(h);
    vec2 x = (vec2(h, -h) - q) * 0.5;
    vec2 uv = sign(x) * pow(abs(x), vec2(1.0 / 3.0));
    float t = clamp(uv.x + uv.y - kx, 0.0, 1.0);
    vec2 qos = d + (c + b * t) * t;
    res = dot2(qos);
    bestT = t;
  } else {
    float z = sqrt(-p);
    float v = acos(clamp(q / (p * z * 2.0), -1.0, 1.0)) / 3.0;
    float m = cos(v);
    float n = sin(v) * 1.732050808;
    vec3 t = clamp(vec3(m + m, -n - m, n - m) * z - kx, 0.0, 1.0);
    vec2 q0 = d + (c + b * t.x) * t.x;
    vec2 q1 = d + (c + b * t.y) * t.y;
    vec2 q2 = d + (c + b * t.z) * t.z;
    float d0 = dot2(q0);
    float d1 = dot2(q1);
    float d2 = dot2(q2);
    res = d0;
    bestT = t.x;
    if (d1 < res) { res = d1; bestT = t.y; }
    if (d2 < res) { res = d2; bestT = t.z; }
  }

  return vec2(sqrt(max(res, 0.0)), bestT);
}

void main() {
  float surfY = sampleSurfaceY(vWorldMm.x);
  if (vWorldMm.y < surfY + 1.0) discard;

  int capFlags = int(vMeta1.z + 0.5);
  float kind = vMeta0.w;

  // Exact half-plane partition at C1 shared midpoints -> ZERO double-blended joint seams!
  if ((capFlags & 1) != 0) {
    vec2 sTan = normalize(vPc - vP0 + vec2(1e-5, 0.0));
    if (dot(vWorldMm - vP0, sTan) < 0.0) discard;
  }
  if ((capFlags & 2) != 0) {
    vec2 eTan = normalize(vP1 - vPc + vec2(1e-5, 0.0));
    if (dot(vWorldMm - vP1, eTan) >= 0.0) discard;
  }

  float alive = vMeta0.x;
  float decay = vMeta0.y;
  float flow = vMeta0.z;
  float pxMm = max(fwidth(vWorldMm.x), fwidth(vWorldMm.y));

  vec2 bez = sdBezier(vWorldMm, vP0, vPc, vP1);
  float dist = bez.x;
  float t = bez.y;

  float cumLen = mix(vMeta1.x, vMeta1.y, t);
  float baseR = mix(vRadii.x, vRadii.y, t);

  // Subtle organic irregularity (uses only continuous world/arc coords on cords so midpoints stay C1 seamless!)
  float organicVar = kind < 0.5
    ? (1.0 + sin(cumLen * 0.95) * 0.06 + (noise(vWorldMm * 0.85) - 0.5) * 0.14)
    : (1.0 + (noise(vWorldMm * 1.4 + vMeta1.w * 7.0) - 0.5) * 0.18);

  // Anastomosis bridges gently waist-pinch near their center like real fused hyphae
  float bridgePinch = (kind > 0.5 && kind < 1.5) ? (1.0 - 0.22 * sin(t * 3.14159265)) : 1.0;
  float effR = max(0.015, baseR * organicVar * bridgePinch * (1.0 - decay * 0.46));

  // PASS 0: Subtle soil contact AO strictly underneath all cords
  if (uPass == 0) {
    vec2 offPos = vWorldMm - vec2(0.0, 0.35);
    float aoD = sdBezier(offPos, vP0, vPc, vP1).x;
    float aoSpread = max(effR * 2.5 + 0.55, 0.75);
    float soilAo = exp(-(aoD * aoD) / (aoSpread * aoSpread)) * 0.32 * (1.0 - decay * 0.82);
    if (soilAo < 0.012) discard;
    fragColor = vec4(0.022, 0.016, 0.010, soilAo);
    return;
  }

  // Subtle microscopic cottony edge on fine hyphae (never neon bloom, purely delicate organic silkiness)
  float minR = pxMm * 0.62;
  float drawR = max(effR, minR);
  float coverage = clamp(effR / drawR, 0.0, 1.0);
  float aa = max(pxMm * 0.75, drawR * (kind > 1.5 ? 0.36 : 0.22));
  float coreMask = 1.0 - smoothstep(max(0.0, drawR - aa), drawR + aa, dist);
  float cottonEdge = kind > 0.5
    ? exp(-max(0.0, dist - drawR) * (1.8 / max(0.14, drawR * 1.8 + pxMm))) * (0.14 + 0.14 * noise(vWorldMm * 2.6)) * alive
    : 0.0;
  if (coreMask < 0.008 && cottonEdge < 0.015) discard;

  // Compute signed cross-section coordinate for cylindrical & braided multi-fiber shading
  vec2 q = mix(mix(vP0, vPc, t), mix(vPc, vP1, t), t);
  vec2 tang = normalize(mix(vPc - vP0, vP1 - vPc, t) + vec2(1e-5, 0.0));
  vec2 perp = vec2(-tang.y, tang.x);
  float side = dot(vWorldMm - q, perp);
  float sideNorm = clamp(side / max(drawR, 0.03), -1.0, 1.0);
  float cylZ = sqrt(max(0.0, 1.0 - sideNorm * sideNorm));

  // Braided longitudinal hyphal bundle striations visible on macro zoom of thick cords
  float braidVis = smoothstep(0.14, 0.38, effR) * (1.0 - smoothstep(0.09, 0.26, pxMm));
  float fiberWave = sin(sideNorm * 9.5 + noise(vec2(cumLen * 0.38, sideNorm * 1.4)) * 2.6) * 0.5 + 0.5;
  float braidShade = mix(1.0, 0.80 + 0.26 * fiberWave, braidVis);

  float cylShade = mix(0.76, 0.56 + 0.44 * cylZ - sideNorm * 0.10, smoothstep(0.08, 0.28, effR));

  // Authentic matte warm ivory / cream fungal coloration (strictly below bloom knee so ZERO neon glow!)
  vec3 cordCol = vec3(0.62, 0.58, 0.50);
  vec3 bridgeCol = vec3(0.66, 0.63, 0.57);
  vec3 hyphaCol = vec3(0.69, 0.67, 0.61);

  vec3 aliveCol = kind < 0.5
    ? mix(hyphaCol, cordCol, smoothstep(0.14, 0.44, effR))
    : (kind < 1.5 ? bridgeCol : hyphaCol);

  // Subtle soil-clinging mottling so strands look genuinely embedded inside damp forest earth
  float soilDust = noise(vWorldMm * 0.55);
  aliveCol *= 0.84 + 0.22 * soilDust;

  // Delicate subtle hydraulic translocation shimmer inside active cords (never over-bright)
  float flowIntensity = clamp(flow * 1.8, 0.0, 1.0) * alive;
  float pulse = pow(0.5 + 0.5 * sin(cumLen * 0.22 + uTime * 2.0), 6.0);
  aliveCol += vec3(0.07, 0.09, 0.08) * pulse * flowIntensity * (kind < 0.5 ? 0.55 : 0.25);

  // Severed root decay color: pale -> bruised ochre-amber -> dark composted humus
  vec3 bruisedCol = vec3(0.38, 0.25, 0.14);
  vec3 rottedCol = vec3(0.13, 0.088, 0.052);
  vec3 deadCol = mix(bruisedCol, rottedCol, smoothstep(0.15, 0.85, decay));
  vec3 baseCol = mix(deadCol, aliveCol, alive);

  float depthDim = mix(1.0, 0.76, smoothstep(60.0, 1180.0, vWorldMm.y)) * mix(0.60, 1.0, uDaylight);
  vec3 finalCol = baseCol * cylShade * braidShade * depthDim;

  // Natural opacity: braided cords are nearly opaque matte fibers; outer hyphal web is delicate gossamer
  float kindOpacity = kind < 0.5
    ? mix(0.84, 0.96, smoothstep(0.14, 0.36, effR))
    : (kind < 1.5 ? 0.72 : 0.62);

  // Softly taper terminal hypha tips into soil so fine web merges organically into earth
  float tipFade = (kind > 1.5 && (capFlags & 2) == 0) ? smoothstep(1.0, 0.68, t) : 1.0;

  // Occasional microscopic soil particles occluding tiny sections of strand for glass-wall depth
  float soilCover = smoothstep(0.80, 0.95, noise(vWorldMm * 0.72 + 11.7)) * (kind < 0.5 ? 0.22 : 0.34);

  // Gentle perceptual boost for sub-pixel coverage so fine web stays legible without looking chunky
  float covAlpha = pow(coverage, 0.78);
  float shapeMask = clamp(coreMask + cottonEdge * 0.55, 0.0, 1.0);
  float alpha = clamp(shapeMask * kindOpacity * covAlpha * tipFade * (1.0 - decay * 0.72) * (1.0 - soilCover), 0.0, 1.0);
  if (alpha < 0.008) discard;

  fragColor = vec4(finalCol, alpha);
}
`;
