import { clamp } from '../shared/noise';
import type { CzechWeather, RainStationReport } from '../shared/types';

interface CzechStation {
  name: string;
  lat: number;
  lon: number;
}

const CZECH_STATIONS: readonly CzechStation[] = [
  { name: 'Praha', lat: 50.08, lon: 14.43 },
  { name: 'Brno', lat: 49.19, lon: 16.61 },
  { name: 'Ostrava', lat: 49.82, lon: 18.26 },
  { name: 'Plzeň', lat: 49.74, lon: 13.38 },
  { name: 'Liberec', lat: 50.77, lon: 15.05 },
  { name: 'České Budějovice', lat: 48.97, lon: 14.47 },
  { name: 'Hradec Králové', lat: 50.21, lon: 15.83 },
  { name: 'Olomouc', lat: 49.59, lon: 17.25 },
  { name: 'Ústí nad Labem', lat: 50.66, lon: 14.03 },
  { name: 'Zlín', lat: 49.22, lon: 17.67 },
  { name: 'Karlovy Vary', lat: 50.23, lon: 12.87 },
  { name: 'Jihlava', lat: 49.4, lon: 15.59 },
  { name: 'Pardubice', lat: 50.04, lon: 15.78 },
  { name: 'Šumava (Churáňov)', lat: 49.07, lon: 13.61 },
  { name: 'Krkonoše (Pec)', lat: 50.7, lon: 15.73 },
  { name: 'Beskydy (Lysá hora)', lat: 49.55, lon: 18.45 },
];

interface OpenMeteoEntry {
  current?: {
    precipitation?: number;
    rain?: number;
    showers?: number;
    weather_code?: number;
    cloud_cover?: number;
    temperature_2m?: number;
    relative_humidity_2m?: number;
    wind_speed_10m?: number;
    wind_direction_10m?: number;
  };
}

function isWetWmoCode(code: number): boolean {
  return (
    (code >= 51 && code <= 67) ||
    (code >= 80 && code <= 82) ||
    (code >= 95 && code <= 99)
  );
}

export async function fetchCzechWeather(previous: CzechWeather): Promise<CzechWeather> {
  const lats = CZECH_STATIONS.map((s) => s.lat.toFixed(2)).join(',');
  const lons = CZECH_STATIONS.map((s) => s.lon.toFixed(2)).join(',');
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}` +
    `&current=precipitation,rain,showers,weather_code,cloud_cover,temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m` +
    `&wind_speed_unit=ms&timezone=Europe%2FPrague`;

  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(9000),
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      throw new Error(`Open-Meteo HTTP ${res.status}`);
    }
    const raw = (await res.json()) as OpenMeteoEntry[] | OpenMeteoEntry;
    const entries = Array.isArray(raw) ? raw : [raw];
    if (entries.length === 0) {
      throw new Error('Empty Open-Meteo response');
    }

    const rainingStations: RainStationReport[] = [];
    let cloudSum = 0;
    let tempSum = 0;
    let humSum = 0;
    let windSum = 0;
    let windDirSum = 0;
    let validCount = 0;
    let maxRainMmH = 0;

    for (let i = 0; i < entries.length && i < CZECH_STATIONS.length; i++) {
      const cur = entries[i]?.current;
      const station = CZECH_STATIONS[i]!;
      if (!cur) continue;
      validCount++;

      const precip = Math.max(cur.precipitation ?? 0, cur.rain ?? 0, cur.showers ?? 0);
      const code = cur.weather_code ?? 0;
      const tempC = cur.temperature_2m ?? 7;
      const hum = clamp((cur.relative_humidity_2m ?? 72) / 100, 0.1, 1);

      cloudSum += clamp((cur.cloud_cover ?? 45) / 100, 0, 1);
      tempSum += tempC;
      humSum += hum;
      windSum += Math.max(0, cur.wind_speed_10m ?? 2.2);
      windDirSum += cur.wind_direction_10m ?? 240;

      if (precip > 0.02 || isWetWmoCode(code)) {
        // Open-Meteo current precipitation is mm over 15-min interval -> multiply by 4 for mm/h rate
        const mmH = precip > 0.02 ? Math.max(0.35, precip * 4) : code >= 80 ? 2.4 : 0.7;
        if (mmH > maxRainMmH) maxRainMmH = mmH;
        rainingStations.push({
          name: station.name,
          mmH: Number(mmH.toFixed(2)),
          code,
          tempC,
          humidity: hum,
        });
      }
    }

    if (validCount === 0) {
      throw new Error('No valid current weather entries');
    }

    rainingStations.sort((a, b) => b.mmH - a.mmH);
    const raining = rainingStations.length > 0;

    return {
      fetchedAtMs: Date.now(),
      raining,
      rainIntensityMmH: raining ? Number(clamp(maxRainMmH, 0.35, 16).toFixed(2)) : 0,
      rainingStations,
      totalStationsPolled: validCount,
      cloudCover: clamp(cloudSum / validCount, 0, 1),
      temperatureC: Number((tempSum / validCount).toFixed(1)),
      humidity: clamp(humSum / validCount, 0.15, 1),
      windSpeedMs: Number((windSum / validCount).toFixed(1)),
      windDirDeg: Math.round(windDirSum / validCount),
      source: 'open-meteo',
    };
  } catch (err) {
    console.warn('[weather] Czech Open-Meteo sync failed, keeping cached weather:', err);
    return previous;
  }
}
