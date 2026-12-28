export const WORM_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aSegPos;   // (x0, y0, x1, y1) mm
layout(location = 2) in vec4 aSegMeta;  // (r0, r1, t0, t1) t in [0=head .. 1=tail]
layout(location = 3) in float aPhase;

uniform vec2 uCameraCenterMm;
uniform vec2 uViewSizeMm;

out vec2 vLocal;
out vec2 vWorldMm;
out float vRadius;
out float vSegLen;
out float vBodyT;
out float vPhase;

void main() {
  vec2 p0 = aSegPos.xy;
  vec2 p1 = aSegPos.zw;
  vec2 delta = p1 - p0;
  float segLen = max(length(delta), 0.01);
  vec2 dir = delta / segLen;
  vec2 perp = vec2(-dir.y, dir.x);

  float r = mix(aSegMeta.x, aSegMeta.y, aCorner.y);
  float pad = r * 1.9 + 1.8;
  float along = mix(-pad * 0.55, segLen + pad * 0.55, aCorner.y);
  vec2 worldMm = p0 + dir * along + perp * (aCorner.x * pad);

  vec2 ndc;
  ndc.x = ((worldMm.x - uCameraCenterMm.x) / uViewSizeMm.x) * 2.0;
  ndc.y = ((uCameraCenterMm.y - worldMm.y) / uViewSizeMm.y) * 2.0;
  gl_Position = vec4(ndc, 0.0, 1.0);

  vLocal = vec2(aCorner.x * pad, along);
  vWorldMm = worldMm;
  vRadius = r;
  vSegLen = segLen;
  vBodyT = mix(aSegMeta.z, aSegMeta.w, aCorner.y);
  vPhase = aPhase;
}
`;

export const WORM_FRAG = `#version 300 es
precision highp float;

in vec2 vLocal;
in vec2 vWorldMm;
in float vRadius;
in float vSegLen;
in float vBodyT;
in float vPhase;

out vec4 fragColor;

uniform sampler2D uSurfaceTex;
uniform float uDaylight;

const float WORLD_W = 640.0;
const float WORLD_HALF_W = 320.0;

float sampleSurfaceY(float xMm) {
  float u = clamp((xMm + WORLD_HALF_W) / WORLD_W, 0.0, 1.0);
  vec4 enc = texture(uSurfaceTex, vec2(u, 0.5));
  float norm = (enc.r * 255.0 * 256.0 + enc.g * 255.0) / 65535.0;
  return norm * 32.0 - 16.0;
}

void main() {
  if (vWorldMm.y < sampleSurfaceY(vWorldMm.x) + 2.0) discard;

  float clampedY = clamp(vLocal.y, 0.0, vSegLen);
  vec2 diff = vec2(vLocal.x, vLocal.y - clampedY);
  float dist = length(diff);

  // Peristaltic muscular wave + slightly swollen clitellum saddle band around 26%-36% from head
  float peristalsis = sin(vBodyT * 18.0 - vPhase) * 0.11;
  float clitellum = exp(-pow((vBodyT - 0.30) / 0.065, 2.0));
  float headTailTaper = smoothstep(0.0, 0.08, vBodyT) * smoothstep(1.0, 0.88, vBodyT);
  float effR = vRadius * (0.55 + 0.45 * headTailTaper) * (1.0 + peristalsis + clitellum * 0.16);

  // Annuli segmentation rings
  float rings = sin(vBodyT * 115.0 + sin(vBodyT * 18.0 - vPhase) * 1.4);
  effR *= 1.0 + rings * 0.035 * (1.0 - clitellum * 0.7);

  float aa = max(fwidth(dist), 0.18);
  float mask = 1.0 - smoothstep(effR - aa, effR + aa, dist);
  float shadow = exp(-dot(diff - vec2(0.0, 0.9), diff - vec2(0.0, 0.9)) / max(1.5, effR * effR * 2.8)) * 0.45;
  if (mask < 0.005 && shadow < 0.015) discard;

  float cylX = clamp(vLocal.x / max(effR, 0.2), -1.0, 1.0);
  float cylZ = sqrt(max(0.0, 1.0 - cylX * cylX));
  vec3 N = normalize(vec3(cylX, -0.25, cylZ));
  vec3 L = normalize(vec3(0.25, -0.7, 0.65));
  vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));

  // Authentic Lumbricus terrestris earthworm palette: rosy-terracotta dorsal, pale pinkish-tan clitellum
  vec3 bodyCol = mix(vec3(0.54, 0.27, 0.24), vec3(0.66, 0.37, 0.32), smoothstep(0.0, 0.8, vBodyT));
  bodyCol = mix(bodyCol, vec3(0.74, 0.56, 0.47), clitellum * 0.62);
  // Subtle dorsal blood-vessel darker stripe & annuli groove shading
  bodyCol *= 0.88 + 0.12 * smoothstep(-0.2, 0.6, rings) * (1.0 - clitellum * 0.5);
  bodyCol *= 1.0 - exp(-cylX * cylX * 14.0) * 0.16;

  float diffLight = clamp(dot(N, L) * 0.65 + 0.42, 0.22, 1.1);
  // Wet glistening mucus specular highlight
  float wetSpec = pow(max(dot(N, H), 0.0), 34.0) * 0.48;

  float depthDim = mix(1.0, 0.76, smoothstep(80.0, 1100.0, vWorldMm.y)) * (0.72 + 0.28 * uDaylight);
  vec3 col = (bodyCol * diffLight + vec3(0.95, 0.88, 0.85) * wetSpec) * depthDim;

  float alpha = clamp(mask + shadow * (1.0 - mask), 0.0, 1.0);
  vec3 finalCol = mix(vec3(0.02, 0.015, 0.01), col, mask / max(alpha, 0.001));
  fragColor = vec4(finalCol, alpha);
}
`;
