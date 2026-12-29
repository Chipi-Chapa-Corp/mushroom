export const GRASS_VERT = `#version 300 es
precision highp float;

// Blade mesh grid: aVert.x in [-1..1], aVert.y in [0..1] (0=root, 1=tip)
layout(location = 0) in vec2 aVert;
// Per-blade instance attributes
layout(location = 1) in vec4 aBladeGeom;  // (x, y, height, width)
layout(location = 2) in vec4 aBladeStyle; // (angle, hueShift, shade, layer)

uniform vec2 uCameraCenterMm;
uniform vec2 uViewSizeMm;

out vec2 vBladeUv;
out float vHue;
out float vShade;
out float vLayer;
out float vAngle;

void main() {
  float t = aVert.y;
  float h = aBladeGeom.z;
  float w = aBladeGeom.w;
  float ang = aBladeStyle.x;

  // Natural curved parabolic grass blade bending gracefully toward tip
  float bend = ang * (0.35 * t + 0.65 * t * t);
  float dx = sin(bend) * h * t;
  float dy = -cos(bend * 0.85) * h * t;

  // Tangent & perpendicular along curve
  float tangentAng = ang * (0.35 + 1.3 * t);
  vec2 perp = vec2(cos(tangentAng), sin(tangentAng));

  // Taper smoothly to a razor-sharp botanical grass tip
  float taper = pow(max(0.0, 1.0 - t), 0.82) * (1.0 - 0.15 * (1.0 - t) * (1.0 - t));
  vec2 worldMm = aBladeGeom.xy + vec2(dx, dy) + perp * (aVert.x * w * 0.5 * taper);

  vec2 ndc;
  ndc.x = ((worldMm.x - uCameraCenterMm.x) / uViewSizeMm.x) * 2.0;
  ndc.y = ((uCameraCenterMm.y - worldMm.y) / uViewSizeMm.y) * 2.0;
  gl_Position = vec4(ndc, 0.0, 1.0);

  vBladeUv = vec2(aVert.x * 0.5 + 0.5, t);
  vHue = aBladeStyle.y;
  vShade = aBladeStyle.z;
  vLayer = aBladeStyle.w;
  vAngle = ang;
}
`;

export const GRASS_FRAG = `#version 300 es
precision highp float;

in vec2 vBladeUv;
in float vHue;
in float vShade;
in float vLayer;
in float vAngle;

out vec4 fragColor;

uniform float uDaylight;
uniform float uTwilight;
uniform vec3 uKeyLightCol;
uniform float uRainIntensity;

void main() {
  float t = vBladeUv.y;
  float across = abs(vBladeUv.x - 0.5) * 2.0;

  // Central botanical midrib crease & soft anti-aliased edge
  float midrib = 1.0 - smoothstep(0.0, 0.25, across) * 0.16;
  float edgeAlpha = 1.0 - smoothstep(0.84, 1.0, across);

  // Authentic European forest meadow palette (deep forest emerald -> olive -> occasional golden dry straw!)
  vec3 baseGreen = vec3(0.045, 0.085, 0.028);
  vec3 midGreen = vec3(0.115, 0.215, 0.062) + vec3(0.025, 0.020, -0.008) * clamp(vHue, -0.6, 0.6);
  vec3 tipGreen = vec3(0.24, 0.30, 0.095);
  vec3 dryStraw = vec3(0.32, 0.26, 0.13);

  vec3 col = mix(baseGreen, midGreen, smoothstep(0.0, 0.55, t));
  col = mix(col, tipGreen, smoothstep(0.60, 1.0, t) * 0.55);
  float strawMask = smoothstep(0.70, 1.10, vHue);
  col = mix(col, dryStraw * (0.65 + 0.45 * t), strawMask * (0.45 + 0.45 * t));

  // Day/twilight/night lighting + translucent backlit sun glow through grass tips!
  float ambient = mix(0.20, 0.92, uDaylight);
  vec3 nightTint = vec3(0.45, 0.58, 0.78);
  vec3 lightTint = mix(nightTint, vec3(1.0, 0.98, 0.92), uDaylight);
  lightTint = mix(lightTint, vec3(1.0, 0.68, 0.44), uTwilight * 0.65);

  float translucency = smoothstep(0.25, 0.95, t) * (0.25 + 0.55 * uDaylight);
  float wetGloss = clamp(uRainIntensity * 0.25, 0.0, 0.35) * (1.0 - across) * 0.35;

  // Background layer slightly softer & cooler for authentic macro depth separation
  float layerFade = vLayer < 0.5 ? 0.78 : 1.0;
  col *= vShade * midrib * ambient * lightTint * layerFade;
  col += uKeyLightCol * translucency * vec3(0.20, 0.28, 0.07) * vShade;
  col += vec3(0.55, 0.64, 0.74) * wetGloss * (0.4 + 0.6 * uDaylight);

  // Slight darkening at root junction where grass enters dark humus
  col *= mix(0.55, 1.0, smoothstep(0.0, 0.22, t));

  fragColor = vec4(col, edgeAlpha * (vLayer < 0.5 ? 0.92 : 0.98));
}
`;

export const WEATHER_VERT = `#version 300 es
precision highp float;

// Unit quad [-1..1] x [-1..1]
layout(location = 0) in vec2 aCorner;
// Per-particle instance: (x0, y0, x1, y1) in mm
layout(location = 1) in vec4 aPos;
// (radiusMm, alpha, kind [0=rain streak, 1=falling droplet, 2=splash], reserved)
layout(location = 2) in vec4 aMeta;

uniform vec2 uCameraCenterMm;
uniform vec2 uViewSizeMm;

out vec2 vLocal;
out float vAlpha;
out float vKind;
out float vTone;

void main() {
  vec2 p0 = aPos.xy;
  vec2 p1 = aPos.zw;
  float r = aMeta.x;
  float kind = aMeta.z;

  vec2 worldMm;
  if (kind < 0.5) {
    // Slanted rain streak segment
    vec2 delta = p1 - p0;
    float len = max(length(delta), 0.1);
    vec2 dir = delta / len;
    vec2 perp = vec2(-dir.y, dir.x);
    float along = (aCorner.y * 0.5 + 0.5) * len;
    worldMm = p0 + dir * along + perp * (aCorner.x * r);
  } else if (kind > 2.5) {
    // Falling subterranean soil/sand crumb
    worldMm = p0 + aCorner * r;
  } else {
    // Spherical water droplet or splash bead (slightly teardrop-elongated along velocity!)
    vec2 vel = p1 - p0;
    float spd = length(vel);
    vec2 dir = spd > 0.01 ? vel / spd : vec2(0.0, 1.0);
    vec2 perp = vec2(-dir.y, dir.x);
    float stretch = kind < 1.5 ? 1.0 + clamp(spd * 0.04, 0.0, 0.85) : 1.0;
    worldMm = p0 + perp * (aCorner.x * r) + dir * (aCorner.y * r * stretch);
  }

  vec2 ndc;
  ndc.x = ((worldMm.x - uCameraCenterMm.x) / uViewSizeMm.x) * 2.0;
  ndc.y = ((uCameraCenterMm.y - worldMm.y) / uViewSizeMm.y) * 2.0;
  gl_Position = vec4(ndc, 0.0, 1.0);

  vLocal = aCorner;
  vAlpha = aMeta.y;
  vKind = kind;
  vTone = aMeta.w;
}
`;

export const WEATHER_FRAG = `#version 300 es
precision highp float;

in vec2 vLocal;
in float vAlpha;
in float vKind;
in float vTone;

out vec4 fragColor;

uniform float uDaylight;

void main() {
  if (vKind > 2.5) {
    // Granular soil / sand / clay crumb
    float d = length(vLocal);
    if (d > 1.0) discard;
    float edge = 1.0 - smoothstep(0.55, 1.0, d);
    vec3 cHumus = vec3(0.09, 0.062, 0.040);
    vec3 cLoam = vec3(0.22, 0.145, 0.090);
    vec3 cSand = vec3(0.46, 0.36, 0.22);
    vec3 cClay = vec3(0.32, 0.175, 0.10);
    vec3 base = vTone < 0.2 ? cHumus : vTone < 0.5 ? cLoam : vTone < 0.82 ? cSand : cClay;
    float lit = 0.72 + 0.35 * (-vLocal.y);
    fragColor = vec4(base * lit * mix(0.60, 1.0, uDaylight), edge * vAlpha);
    return;
  }

  vec3 tint = mix(vec3(0.68, 0.78, 0.94), vec3(0.92, 0.96, 1.0), uDaylight);

  if (vKind < 0.5) {
    // Rain streak: crisp translucent water thread tapering at both ends
    float across = 1.0 - smoothstep(0.15, 1.0, abs(vLocal.x));
    float along = smoothstep(-1.0, 0.25, vLocal.y) * smoothstep(1.0, 0.45, vLocal.y);
    float a = across * along * vAlpha;
    if (a < 0.005) discard;
    fragColor = vec4(tint, a);
    return;
  }

  // Falling mushroom droplet / splash bead with glistening Fresnel highlight!
  float d = length(vLocal);
  if (d > 1.0) discard;
  float edge = 1.0 - smoothstep(0.72, 1.0, d);
  float fresnel = pow(d, 2.2);
  float spec = exp(-dot(vLocal - vec2(-0.28, -0.32), vLocal - vec2(-0.28, -0.32)) * 18.0);

  vec3 col = mix(tint * 0.62, tint * 1.15, fresnel) + vec3(1.0) * spec * 1.4;
  float a = edge * vAlpha * (0.58 + 0.42 * fresnel + spec * 0.4);
  fragColor = vec4(col, clamp(a, 0.0, 1.0));
}
`;
