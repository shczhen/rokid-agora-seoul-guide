import { ServiceError } from './errors.js';

// Walking directions from free OpenStreetMap services. No account or key is needed.
// Each public service has a usage policy: identify the app, cache, and keep traffic low.
// Replace the endpoints with your own instances before you serve real users.
const DEFAULTS = {
  search: 'https://nominatim.openstreetmap.org/search',
  routing: 'https://valhalla1.openstreetmap.de/route',
  tiles: 'https://tiles.openfreemap.org/planet',
};
const MAX_POINTS = 400;
function coordinate(value) {
  const { latitude, longitude } = value ?? {};
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    Math.abs(latitude) > 85 ||
    Math.abs(longitude) > 180
  )
    throw new ServiceError(400, 'INVALID_ROUTE_REQUEST');
  return { latitude, longitude };
}

/** Decode Valhalla's polyline with six decimal places. */
export function decodeShape(shape) {
  const points = [];
  let index = 0;
  let latitude = 0;
  let longitude = 0;
  const next = () => {
    let result = 0;
    let shift = 0;
    let byte;
    do {
      byte = shape.charCodeAt(index++) - 63;
      result |= (byte & 31) << shift;
      shift += 5;
    } while (byte >= 32 && index < shape.length);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (index < shape.length) {
    latitude += next();
    longitude += next();
    points.push([latitude / 1e6, longitude / 1e6]);
  }
  return points;
}

/** Keep the first and last point and an even sample of the rest. Returns the kept indexes. */
function thin(points, limit = MAX_POINTS) {
  if (points.length <= limit) return points.map((_, index) => index);
  const step = (points.length - 1) / (limit - 1);
  return Array.from({ length: limit }, (_, i) => Math.round(i * step));
}

// Valhalla maneuver types, reduced to the arrow the lens can draw.
const RIGHT = new Set([9, 10, 11, 12, 18, 20, 23]);
const LEFT = new Set([13, 14, 15, 16, 19, 21, 24]);
function turnOf(type) {
  if (type >= 4 && type <= 6) return 'arrive';
  if (RIGHT.has(type)) return 'right';
  if (LEFT.has(type)) return 'left';
  return 'straight';
}

export function createDirections({
  fetch: fetcher = globalThis.fetch,
  endpoints = DEFAULTS,
  language = 'en-US',
  // Nominatim requires an identifying User-Agent.
  userAgent = 'rokid-agora-seoul-guide/1.1 (https://github.com/shczhen/rokid-agora-seoul-guide)',
  now = Date.now,
  // The glasses wait five seconds for a tool. Search and routing share most of that.
  timeout = 2200,
} = {}) {
  let tiles;

  async function read(url, options = {}) {
    const response = await fetcher(url, {
      ...options,
      headers: { 'User-Agent': userAgent, Accept: 'application/json', ...options.headers },
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) throw new Error('Directions service replied ' + response.status);
    return response.json();
  }

  async function findPlace(name, origin) {
    const url = new URL(endpoints.search);
    url.search = new URLSearchParams({
      q: name,
      format: 'jsonv2',
      limit: '1',
      'accept-language': language === 'en-US' ? 'en' : language,
      // Prefer places near the wearer, without excluding the rest.
      viewbox: [
        origin.longitude - 0.4,
        origin.latitude + 0.3,
        origin.longitude + 0.4,
        origin.latitude - 0.3,
      ].join(','),
    });
    const [match] = await read(url);
    if (!match) return null;
    return {
      name: String(match.name || match.display_name || name)
        .split(',')[0]
        .slice(0, 60),
      latitude: Number(match.lat),
      longitude: Number(match.lon),
    };
  }

  async function tileURL() {
    if (tiles && now() - tiles.at < 6 * 3600_000) return tiles.url;
    const sheet = await read(endpoints.tiles);
    const url = sheet?.tiles?.[0];
    if (typeof url !== 'string' || !url.includes('{z}')) throw new Error('No vector tiles.');
    tiles = { url, at: now() };
    return url;
  }

  return {
    /** Walking route from a coordinate to a named place. */
    async route({ origin, destination } = {}) {
      const from = coordinate(origin);
      if (typeof destination !== 'string' || !destination.trim() || destination.length > 120)
        throw new ServiceError(400, 'INVALID_ROUTE_REQUEST');
      // The map is optional. A route without tiles is still worth speaking.
      const tileSheet = tileURL().catch(() => null);
      let place;
      let trip;
      try {
        place = await findPlace(destination.trim(), from);
        if (!place) throw new ServiceError(404, 'PLACE_NOT_FOUND');
        ({ trip } = await read(endpoints.routing, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            locations: [
              { lat: from.latitude, lon: from.longitude },
              { lat: place.latitude, lon: place.longitude },
            ],
            costing: 'pedestrian',
            units: 'kilometers',
            directions_options: { language },
          }),
        }));
      } catch (error) {
        if (error instanceof ServiceError) throw error;
        throw new ServiceError(502, 'DIRECTIONS_UNAVAILABLE');
      }
      const leg = trip?.legs?.[0];
      const shape = decodeShape(String(leg?.shape ?? ''));
      const kept = thin(shape);
      const points = kept.map((index) => shape[index]);
      if (
        !leg ||
        points.length < 2 ||
        !Array.isArray(leg.maneuvers) ||
        !Number.isFinite(trip.summary?.length) ||
        !Number.isFinite(trip.summary.time)
      )
        throw new ServiceError(502, 'DIRECTIONS_UNAVAILABLE');
      // The index in `points` at or after a step's first shape point.
      const indexOf = (begin) => {
        const index = kept.findIndex((original) => original >= begin);
        return index < 0 ? points.length - 1 : index;
      };
      const tile = await tileSheet;
      return {
        destination: { name: place.name },
        distanceMeters: Math.round(trip.summary.length * 1000),
        durationSeconds: Math.round(trip.summary.time),
        // `at` is the index in `points` where the step begins, so the glasses can follow along.
        steps: leg.maneuvers.slice(0, 200).map((step) => ({
          instruction: String(step.instruction).slice(0, 160),
          distanceMeters: Math.round(step.length * 1000),
          turn: turnOf(step.type),
          at: indexOf(step.begin_shape_index ?? 0),
        })),
        points,
        map: tile ? { tileURL: tile } : null,
      };
    },
  };
}
