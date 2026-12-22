// Walk a route: for a distance along it, the position, the next turn, and how far that is.
// Pure geometry, so it runs the same on the glasses, in the simulator and in tests.

import { copy } from './copy.js';

const EARTH = 6371000;
const radians = (degrees) => (degrees * Math.PI) / 180;

function distance([lat1, lon1], [lat2, lon2]) {
  const x = radians(lon2 - lon1) * Math.cos(radians((lat1 + lat2) / 2));
  const y = radians(lat2 - lat1);
  return Math.sqrt(x * x + y * y) * EARTH;
}

function distanceText(meters) {
  if (meters < 1000) return copy.route.meters(Math.max(10, Math.round(meters / 10) * 10));
  return copy.route.kilometers((meters / 1000).toFixed(meters < 10_000 ? 1 : 0));
}

/** `route` is the backend's reply: points, steps with `turn` and `at`, distance and duration. */
export function createNavigator(route) {
  const points = route.points;
  // Distance from the start to each point.
  const along = [0];
  for (let i = 1; i < points.length; i++)
    along.push(along[i - 1] + distance(points[i - 1], points[i]));
  const total = along[along.length - 1] || 1;
  // A walker cares about turns. "Continue" and "take the stairs" stay on the same heading.
  const turns = route.steps
    .filter((step) => step.turn === 'left' || step.turn === 'right')
    .map((step) => ({
      turn: step.turn,
      text: step.instruction.replace(/\.$/, ''),
      at: along[Math.min(Math.max(step.at, 0), along.length - 1)],
    }));
  turns.push({ turn: 'arrive', text: copy.route.arriveAt(route.destination.name), at: total });

  /** The coordinate at a distance along the route. */
  function positionAt(progress) {
    const target = Math.max(0, Math.min(total, progress));
    let i = 1;
    while (i < along.length - 1 && along[i] < target) i++;
    const span = along[i] - along[i - 1] || 1;
    const t = (target - along[i - 1]) / span;
    return {
      latitude: points[i - 1][0] + (points[i][0] - points[i - 1][0]) * t,
      longitude: points[i - 1][1] + (points[i][1] - points[i - 1][1]) * t,
    };
  }

  /** Everything the lens shows for a distance along the route. */
  function at(progress) {
    const done = Math.max(0, Math.min(total, progress));
    const remaining = total - done;
    const arrived = remaining < 15;
    // Skip a turn once the walker is past it.
    const next = turns.find((turn) => turn.at > done) || turns[turns.length - 1];
    return {
      arrived,
      turn: arrived ? 'arrive' : next.turn,
      turnDistance: distanceText(Math.max(0, next.at - done)),
      turnText: arrived ? copy.route.arrived : next.text,
      remaining: distanceText(remaining),
      minutes: Math.max(1, Math.round((route.durationSeconds * (remaining / total)) / 60)),
      // 0 to 100, for the progress bar.
      percent: Math.round((done / total) * 100),
      position: positionAt(done),
    };
  }

  return { total, positionAt, at };
}

// Streets stay quiet and the route is the brightest thing on a single-colour lens.
export const routeMapStyle = JSON.stringify({
  background: '#000000',
  land: '#000000',
  water: '#0d2a14',
  road: '#3d8f50',
  building: '#000000',
  boundary: '#000000',
  labelPoint: '#000000',
  lineWidth: 1.5,
  pointRadius: 0,
});

/** Fixed page fields for a route, and a short summary for the AI to speak. */
export function presentRoute(route) {
  const minutes = Math.max(1, Math.round(route.durationSeconds / 60));
  const distance = distanceText(route.distanceMeters);
  const track = route.points
    .map(([latitude, longitude]) => `<trkpt lat="${latitude}" lon="${longitude}"/>`)
    .join('');
  return {
    card: {
      routeShown: true,
      routeName: route.destination.name,
      routeGpx: `<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg>${track}</trkseg></trk></gpx>`,
      routeTiles: route.map?.tileURL || '',
    },
    summary: {
      destination: route.destination.name,
      distance,
      walkingMinutes: minutes,
      firstSteps: route.steps
        .filter((step) => step.turn === 'left' || step.turn === 'right')
        .slice(0, 2)
        .map((step) => step.instruction),
    },
  };
}

/** Page fields that change as the wearer walks. `state` comes from the navigator. */
export function presentProgress(state) {
  return {
    navTurn: state.turn,
    navDistance: state.arrived ? '' : state.turnDistance,
    navText: state.turnText,
    navRemaining: state.arrived ? '' : copy.route.remaining(state.remaining, state.minutes),
    navPercent: state.percent,
    routeLatitude: Number(state.position.latitude.toFixed(5)),
    routeLongitude: Number(state.position.longitude.toFixed(5)),
  };
}
