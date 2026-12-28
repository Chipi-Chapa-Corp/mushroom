import { clamp, smoothstep } from './noise';
import type { SkyAstronomy } from './types';

const PRAGUE_LAT = 50.0755;
const PRAGUE_LON = 14.4378;
const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;
const OBLIQUITY = 23.4397 * RAD;

function toDaysJ2000(ms: number): number {
  return ms / 86400000 - 10957.5;
}

function rightAscension(l: number, b: number): number {
  return Math.atan2(Math.sin(l) * Math.cos(OBLIQUITY) - Math.tan(b) * Math.sin(OBLIQUITY), Math.cos(l));
}

function declination(l: number, b: number): number {
  return Math.asin(Math.sin(b) * Math.cos(OBLIQUITY) + Math.cos(b) * Math.sin(OBLIQUITY) * Math.sin(l));
}

function siderealTime(d: number, lw: number): number {
  return RAD * (280.16 + 360.9856235 * d) - lw;
}

function horizontalCoords(ra: number, dec: number, d: number): { altDeg: number; azDeg: number } {
  const lw = -PRAGUE_LON * RAD;
  const phi = PRAGUE_LAT * RAD;
  const H = siderealTime(d, lw) - ra;
  const sinAlt = Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H);
  const alt = Math.asin(clamp(sinAlt, -1, 1));
  const az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi));
  const azNorthDeg = (((az * DEG) + 180) % 360 + 360) % 360;
  return { altDeg: alt * DEG, azDeg: azNorthDeg };
}

function sunEquatorial(d: number): { ra: number; dec: number; lon: number } {
  const M = RAD * (357.5291 + 0.98560028 * d);
  const C = RAD * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
  const P = RAD * 102.9372;
  const L = M + C + P + Math.PI;
  return { ra: rightAscension(L, 0), dec: declination(L, 0), lon: L };
}

function moonEquatorial(d: number): { ra: number; dec: number; distKm: number } {
  const L = RAD * (218.316 + 13.176396 * d);
  const M = RAD * (134.963 + 13.064993 * d);
  const F = RAD * (93.272 + 13.22935 * d);
  const l = L + RAD * 6.289 * Math.sin(M);
  const b = RAD * 5.128 * Math.sin(F);
  const distKm = 385001 - 20905 * Math.cos(M);
  return { ra: rightAscension(l, b), dec: declination(l, b), distKm };
}

function computeMoonIllumination(
  sun: { ra: number; dec: number },
  moon: { ra: number; dec: number; distKm: number },
): { fraction: number; phase: number; name: string } {
  const sdist = 149598000;
  const phi = Math.acos(
    clamp(
      Math.sin(sun.dec) * Math.sin(moon.dec) +
        Math.cos(sun.dec) * Math.cos(moon.dec) * Math.cos(sun.ra - moon.ra),
      -1,
      1,
    ),
  );
  const inc = Math.atan2(sdist * Math.sin(phi), moon.distKm - sdist * Math.cos(phi));
  const angle = Math.atan2(
    Math.cos(sun.dec) * Math.sin(sun.ra - moon.ra),
    Math.sin(sun.dec) * Math.cos(moon.dec) -
      Math.cos(sun.dec) * Math.sin(moon.dec) * Math.cos(sun.ra - moon.ra),
  );
  const fraction = (1 + Math.cos(inc)) / 2;
  const phase = 0.5 + (0.5 * inc * (angle < 0 ? -1 : 1)) / Math.PI;

  let name = 'Full Moon';
  if (phase < 0.03 || phase > 0.97) name = 'New Moon';
  else if (phase < 0.22) name = 'Waxing Crescent';
  else if (phase < 0.28) name = 'First Quarter';
  else if (phase < 0.47) name = 'Waxing Gibbous';
  else if (phase < 0.53) name = 'Full Moon';
  else if (phase < 0.72) name = 'Waning Gibbous';
  else if (phase < 0.78) name = 'Last Quarter';
  else name = 'Waning Crescent';

  return { fraction, phase, name };
}

function mapAzimuthToSkyX(azDeg: number): number {
  const eastToWest = (azDeg - 180) / 105;
  return clamp(0.5 + eastToWest * 0.44, 0.08, 0.92);
}

function mapAltitudeToSkyY(altDeg: number): number {
  return clamp(0.06 + (altDeg / 65) * 0.82, -0.25, 0.9);
}

const pragueClockFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Prague',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const pragueDateFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Prague',
  year: 'numeric',
  month: 'short',
  day: '2-digit',
});

const pragueHourFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Prague',
  hour: '2-digit',
  hour12: false,
});

export function computePragueAstronomy(timestampMs: number): SkyAstronomy {
  const date = new Date(timestampMs);
  const d = toDaysJ2000(timestampMs);
  const sunEq = sunEquatorial(d);
  const moonEq = moonEquatorial(d);
  const sunHoriz = horizontalCoords(sunEq.ra, sunEq.dec, d);
  const moonHoriz = horizontalCoords(moonEq.ra, moonEq.dec, d);
  const illum = computeMoonIllumination(sunEq, moonEq);

  const daylight = smoothstep(-6, 12, sunHoriz.altDeg);
  const twilight =
    smoothstep(-14, -1, sunHoriz.altDeg) * (1 - smoothstep(4, 16, sunHoriz.altDeg));

  const pragueHour = Number(pragueHourFmt.format(date));
  const morning = pragueHour < 12;

  let phaseLabel: string;
  if (sunHoriz.altDeg < -12) phaseLabel = 'Night';
  else if (sunHoriz.altDeg < -6) phaseLabel = morning ? 'Nautical Dawn' : 'Nautical Dusk';
  else if (sunHoriz.altDeg < -0.5) phaseLabel = morning ? 'Civil Dawn' : 'Twilight';
  else if (sunHoriz.altDeg < 6) phaseLabel = morning ? 'Sunrise' : 'Golden Hour';
  else if (sunHoriz.altDeg < 18) phaseLabel = morning ? 'Morning' : 'Late Afternoon';
  else phaseLabel = 'Daylight';

  return {
    pragueTimeIso: date.toISOString(),
    pragueClock: pragueClockFmt.format(date),
    pragueDate: pragueDateFmt.format(date),
    sunAltitudeDeg: sunHoriz.altDeg,
    sunAzimuthDeg: sunHoriz.azDeg,
    sunX: mapAzimuthToSkyX(sunHoriz.azDeg),
    sunY: mapAltitudeToSkyY(sunHoriz.altDeg),
    moonAltitudeDeg: moonHoriz.altDeg,
    moonAzimuthDeg: moonHoriz.azDeg,
    moonX: mapAzimuthToSkyX(moonHoriz.azDeg),
    moonY: mapAltitudeToSkyY(moonHoriz.altDeg),
    moonPhase: illum.phase,
    moonIllumination: illum.fraction,
    moonPhaseName: illum.name,
    daylight,
    twilight,
    phaseLabel,
  };
}
