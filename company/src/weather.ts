import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

// Live weather for the office's city view. The place comes from the laptop's own location (passed in by the
// desktop app as OFFICE_LAT / OFFICE_LON, rounded to about 1 km) or from data/weather-settings.json.
// The forecast comes from Open-Meteo, a free service that needs no key. Nothing about the owner is sent
// except the rounded coordinates. Without a place, or when the service fails, the office falls back to the season.

export type WeatherKind = "clear" | "partly" | "cloudy" | "fog" | "drizzle" | "rain" | "snow" | "storm";

export type WeatherNow = {
  kind: WeatherKind;
  label: string;
  temperatureC: number;
  cloudCover: number;
  precipitation: number;
  snowfall: number;
  windKmh: number;
  isDay: boolean;
  fetchedAt: string;
};

export type Place = { latitude: number; longitude: number };

export function placeFrom(env: Readonly<Record<string, string | undefined>>, eventLog: string): Place | null {
  const lat = Number(env.OFFICE_LAT);
  const lon = Number(env.OFFICE_LON);
  if (env.OFFICE_LAT !== undefined && env.OFFICE_LON !== undefined && validPlace(lat, lon)) return round({ latitude: lat, longitude: lon });
  const file = join(dirname(eventLog), "weather-settings.json");
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { latitude?: unknown; longitude?: unknown };
    const a = Number(parsed.latitude);
    const b = Number(parsed.longitude);
    return validPlace(a, b) ? round({ latitude: a, longitude: b }) : null;
  } catch {
    return null;
  }
}

function validPlace(lat: number, lon: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}

function round(place: Place): Place {
  return { latitude: Math.round(place.latitude * 100) / 100, longitude: Math.round(place.longitude * 100) / 100 };
}

// WMO weather codes, as Open-Meteo reports them.
export function kindOf(code: number): { kind: WeatherKind; label: string } {
  if (code === 0) return { kind: "clear", label: "Clear" };
  if (code === 1 || code === 2) return { kind: "partly", label: "Partly cloudy" };
  if (code === 3) return { kind: "cloudy", label: "Cloudy" };
  if (code === 45 || code === 48) return { kind: "fog", label: "Fog" };
  if (code >= 51 && code <= 57) return { kind: "drizzle", label: "Drizzle" };
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return { kind: "rain", label: code === 61 || code === 80 ? "Light rain" : "Rain" };
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return { kind: "snow", label: code === 71 || code === 85 ? "Light snow" : "Snow" };
  if (code >= 95) return { kind: "storm", label: "Thunderstorm" };
  return { kind: "cloudy", label: "Cloudy" };
}

export function weatherUrl(place: Place): string {
  const query = new URLSearchParams({
    latitude: String(place.latitude),
    longitude: String(place.longitude),
    current: "temperature_2m,weather_code,cloud_cover,precipitation,snowfall,is_day,wind_speed_10m",
    timezone: "auto",
  });
  return `https://api.open-meteo.com/v1/forecast?${query.toString()}`;
}

export function parseWeather(body: unknown, now: Date): WeatherNow | null {
  if (typeof body !== "object" || body === null) return null;
  const current = (body as { current?: Record<string, unknown> }).current;
  if (current === undefined || current === null) return null;
  const num = (key: string): number | null => (typeof current[key] === "number" && Number.isFinite(current[key]) ? (current[key] as number) : null);
  const code = num("weather_code");
  const temp = num("temperature_2m");
  if (code === null || temp === null) return null;
  const { kind, label } = kindOf(code);
  return {
    kind,
    label,
    temperatureC: Math.round(temp * 10) / 10,
    cloudCover: Math.max(0, Math.min(100, num("cloud_cover") ?? 0)),
    precipitation: Math.max(0, num("precipitation") ?? 0),
    snowfall: Math.max(0, num("snowfall") ?? 0),
    windKmh: Math.max(0, num("wind_speed_10m") ?? 0),
    isDay: num("is_day") === 1,
    fetchedAt: now.toISOString(),
  };
}

export type WeatherFetch = (url: string) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

// Keeps the latest weather, refreshed every 15 minutes. Failures keep the last good reading.
export function weatherWatcher(place: Place | null, fetchImpl: WeatherFetch | undefined, now: () => Date): { current: () => WeatherNow | null; refresh: () => Promise<void>; stop: () => void } {
  let latest: WeatherNow | null = null;
  const refresh = async (): Promise<void> => {
    if (place === null || fetchImpl === undefined) return;
    try {
      const response = await fetchImpl(weatherUrl(place));
      if (!response.ok) return;
      const parsed = parseWeather(await response.json(), now());
      if (parsed !== null) latest = parsed;
    } catch {
      // keep the last reading
    }
  };
  let timer: ReturnType<typeof setInterval> | undefined;
  if (place !== null && fetchImpl !== undefined) {
    void refresh();
    timer = setInterval(() => void refresh(), 15 * 60 * 1000);
    timer.unref();
  }
  return { current: () => latest, refresh, stop: () => { if (timer !== undefined) clearInterval(timer); } };
}
