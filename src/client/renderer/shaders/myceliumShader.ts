export const MYCELIUM_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aSegPos;
layout(location = 2) in vec4 aSegRadii;
layout(location = 3) in vec4 aSegFlow;

uniform vec2 uCameraCenterMm;
uniform vec2 uViewSizeMm;

out vec2 vLocal;
out vec2 vWorldMm;
out float vRadius;
out float vSegLen;
out float vAlive;
out float vDecay;
out float vFlow;
out float vCumLen;
out float vIsTip;

void main() {
  vec2 p0 = aSegPos.xy;
  vec2 p1 = aSegPos.zw;
  vec2 delta = p1 - p0;
  float segLen = max(length(delta), 0.01);
  vec2 dir = delta / segLen;
  vec2 perp = vec2(-dir.y, dir.x);

  float r = mix(aSegRadii.x, aSegRadii.y, aCorner.y);
  float pad = max(r * 3.0 + 2.4, 3.2);
  float endPad = pad * 0.55;

  float along = mix(-endPad, segLen + endPad, aCorner.y);
  vec2 worldMm = p0 + dir * along + perp * (aCorner.x * pad);

  vec2 ndc;
  ndc.x = ((worldMm.x - uCameraCenterMm.x) / uViewSizeMm.x) * 2.0;
  ndc.y = ((uCameraCenterMm.y - worldMm.y) / uViewSizeMm.y) * 2.0;
  gl_Position = vec4(ndc, 0.0, 1.0);

  vLocal = vec2(aCorner.x * pad, along);
  vWorldMm = worldMm;
  vRadius = r;
  vSegLen = segLen;
  vAlive = aSegRadii.z;
  vDecay = aSegRadii.w;
  vFlow = aSegFlow.x;
  vCumLen = mix(aSegFlow.y, aSegFlow.z, aCorner.y);
  vIsTip = aSegFlow.w;
}
`;

export const MYCELIUM_FRAG = `#version 300 es
precision highp float;

in vec2 vLocal;
in vec2 vWorldMm;
in float vRadius;
in float vSegLen;
in float vAlive;
in float vDecay;
in float vFlow;
in float vCumLen;
in float vIsTip;

out vec4 fragColor;

uniform sampler2D uSurfaceTex;
uniform float uTime;
uniform float uDaylight;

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

void main() {
  float surfY = sampleSurfaceY(vWorldMm.x);
  if (vWorldMm.y < surfY + 1.0) discard;

  // Organic sinusoidal sinuosity (vanishes smoothly at segment joints so chains stay connected!)
  float segT = clamp(vLocal.y / max(vSegLen, 0.1), 0.0, 1.0);
  float jointEnv = sin(segT * 3.14159265);
  float wiggle = (sin(vCumLen * 0.42) * 0.48 + sin(vCumLen * 1.15) * 0.22) * jointEnv;
  float lx = vLocal.x + wiggle;

  float clampedY = clamp(vLocal.y, 0.0, vSegLen);
  vec2 diff = vec2(lx, vLocal.y - clampedY);
  float dist = length(diff);

  // Taper fine growing tips gracefully to a hair-thin point!
  float tipTaper = vIsTip > 0.5 ? mix(1.0, 0.22, smoothstep(0.25, 1.0, segT)) : 1.0;
  float knot = sin(vCumLen * 1.35) * 0.10 + (noise(vWorldMm * 0.7) - 0.5) * 0.14;
  float effR = max(0.16, vRadius * 0.74 * tipTaper * (1.0 - vDecay * 0.48) * (1.0 + knot));

  // Subtle soft soil embedding AO (gentle, never a harsh black stroke!)
  float aoDist = length(diff - vec2(0.0, 0.45));
  float soilAo = exp(-aoDist * aoDist / max(0.9, (effR * 2.4 + 1.1) * (effR * 2.4 + 1.1))) * 0.30 * (1.0 - vDecay * 0.8);

  float aa = max(fwidth(dist), 0.15);
  float coreMask = 1.0 - smoothstep(effR - aa, effR + aa, dist);

  // Delicate cottony mycelial fuzz / fine absorbing root-hair aura around live hyphae!
  float fuzzNoise = 0.55 + 0.45 * noise(vWorldMm * 2.2);
  float fuzz = exp(-max(0.0, dist - effR) * (1.5 / max(0.28, effR + 0.25))) * (0.34 + 0.24 * vIsTip) * vAlive * fuzzNoise;

  if (coreMask < 0.005 && fuzz < 0.012 && soilAo < 0.015) discard;

  float cylNorm = clamp(lx / max(effR, 0.14), -1.0, 1.0);
  float cylZ = sqrt(max(0.0, 1.0 - cylNorm * cylNorm));
  float shade = 0.46 + 0.54 * cylZ - cylNorm * 0.12;

  // Natural warm earthy-ivory rhizomorph cords (tinted subtly by surrounding soil dust!)
  vec3 thickCordCol = vec3(0.68, 0.61, 0.50);
  vec3 fineHyphaCol = vec3(0.76, 0.73, 0.66);
  vec3 aliveCol = mix(fineHyphaCol, thickCordCol, smoothstep(0.25, 1.35, vRadius));

  // Subtle dirt-clinging mottling so roots feel genuinely embedded INSIDE packed soil!
  float soilDust = noise(vWorldMm * 0.38);
  aliveCol *= 0.82 + 0.26 * soilDust;

  // Subtle luminous upward hydraulic water pulse flowing from tips -> mushroom stipe!
  float flowIntensity = clamp(vFlow * 2.4, 0.0, 1.0) * vAlive;
  float pulse = pow(0.5 + 0.5 * sin(vCumLen * 0.24 + uTime * 2.2), 5.0);
  aliveCol += vec3(0.14, 0.20, 0.18) * pulse * flowIntensity * 0.6;

  // Active apical growth tip silvery glow
  if (vIsTip > 0.5 && vAlive > 0.5) {
    aliveCol = mix(aliveCol, vec3(0.86, 0.84, 0.78), smoothstep(0.35, 1.0, segT) * 0.42);
  }

  // Severed root decay color: pale -> bruised ochre-amber -> dark composted humus
  vec3 bruisedCol = vec3(0.42, 0.28, 0.15);
  vec3 rottedCol = vec3(0.14, 0.095, 0.055);
  vec3 deadCol = mix(bruisedCol, rottedCol, smoothstep(0.15, 0.85, vDecay));
  vec3 baseCol = mix(deadCol, aliveCol, vAlive);

  float depthDim = mix(1.0, 0.76, smoothstep(60.0, 1180.0, vWorldMm.y)) * mix(0.62, 1.0, uDaylight);
  vec3 rootCol = baseCol * shade * depthDim;

  // Fine hyphae are semi-translucent cottony filaments; thick primary cords are opaque braided ropes
  float opacity = mix(0.78, 0.96, smoothstep(0.25, 1.0, vRadius));
  // Occasional tiny soil-grain overlap occluding parts of the root for real glass-wall immersion!
  float soilCover = smoothstep(0.78, 0.94, noise(vWorldMm * 0.55 + 11.7)) * 0.38;
  float bodyAlpha = clamp((coreMask * opacity * (1.0 - vDecay * 0.72) + fuzz * 0.48) * (1.0 - soilCover), 0.0, 1.0);
  float totalAlpha = clamp(soilAo * (1.0 - bodyAlpha) + bodyAlpha, 0.0, 1.0);
  vec3 finalCol = mix(vec3(0.025, 0.018, 0.012), rootCol, bodyAlpha / max(totalAlpha, 0.001));

  fragColor = vec4(finalCol, totalAlpha);
}
`;
