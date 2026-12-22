import assert from 'node:assert/strict';
import test from 'node:test';
import { copy } from '../examples/agent/pages/call/copy.js';
import { copy as chinese } from '../shengwang/agent/pages/call/copy.js';
import { createDirections, decodeShape } from '../examples/server/directions.js';
import {
  createNavigator,
  presentProgress,
  presentRoute,
} from '../examples/agent/pages/call/navigation.js';
import { createRouteTool, createStopRouteTool } from '../examples/agent/pages/call/tools.js';

// Three points heading north from Gwanghwamun Square, as Valhalla encodes them (precision 6).
function encodeShape(points) {
  let previous = [0, 0];
  let text = '';
  for (const point of points) {
    for (const axis of [0, 1]) {
      let value = Math.round(point[axis] * 1e6) - Math.round(previous[axis] * 1e6);
      value = value < 0 ? ~(value << 1) : value << 1;
      while (value >= 32) {
        text += String.fromCharCode((32 | (value & 31)) + 63);
        value >>= 5;
      }
      text += String.fromCharCode(value + 63);
    }
    previous = point;
  }
  return text;
}
const line = [
  [37.5759, 126.9769],
  [37.5778, 126.9772],
  [37.5796, 126.977],
];
const origin = { latitude: 37.5759, longitude: 126.9769 };

function services(overrides = {}) {
  const requests = [];
  const fetch = async (url, options = {}) => {
    const target = new URL(url);
    requests.push({ target, options });
    const reply = (body) => new Response(JSON.stringify(body));
    if (target.hostname === 'search.test')
      return reply(
        overrides.places ?? [{ name: 'Gyeongbokgung Palace', lat: '37.5797', lon: '126.9767' }],
      );
    if (target.hostname === 'route.test')
      return (
        overrides.route?.() ??
        reply({
          trip: {
            summary: { length: 0.591, time: 456 },
            legs: [
              {
                shape: encodeShape(line),
                maneuvers: [
                  { type: 1, instruction: 'Walk north on Sejong-daero.', length: 0.4 },
                  {
                    type: 15,
                    instruction: 'Turn left onto Sajik-ro.',
                    length: 0.191,
                    begin_shape_index: 1,
                  },
                  {
                    type: 4,
                    instruction: 'You have arrived at your destination.',
                    length: 0,
                    begin_shape_index: 2,
                  },
                ],
              },
            ],
          },
        })
      );
    return overrides.tiles?.() ?? reply({ tiles: ['https://tiles.test/v1/{z}/{x}/{y}.pbf'] });
  };
  const directions = createDirections({
    fetch,
    language: overrides.language,
    endpoints: {
      search: 'https://search.test/search',
      routing: 'https://route.test/route',
      tiles: 'https://tiles.test/planet',
    },
  });
  return { directions, requests };
}

test('a named place becomes a walking route that fits the lens map', async () => {
  const { directions, requests } = services();
  const route = await directions.route({ origin, destination: ' Gyeongbokgung Palace ' });
  assert.deepEqual(route.destination, { name: 'Gyeongbokgung Palace' });
  assert.equal(route.distanceMeters, 591);
  assert.equal(route.durationSeconds, 456);
  assert.deepEqual(route.points, line);
  assert.deepEqual(route.steps, [
    { instruction: 'Walk north on Sejong-daero.', distanceMeters: 400, turn: 'straight', at: 0 },
    { instruction: 'Turn left onto Sajik-ro.', distanceMeters: 191, turn: 'left', at: 1 },
    {
      instruction: 'You have arrived at your destination.',
      distanceMeters: 0,
      turn: 'arrive',
      at: 2,
    },
  ]);
  assert.equal(route.map.tileURL, 'https://tiles.test/v1/{z}/{x}/{y}.pbf');

  const search = requests.find((request) => request.target.hostname === 'search.test');
  const routing = requests.find((request) => request.target.hostname === 'route.test');
  assert.equal(search.target.searchParams.get('q'), 'Gyeongbokgung Palace');
  // The public search service requires an identifying User-Agent.
  assert.match(search.options.headers['User-Agent'], /seoul-guide/);
  assert.equal(search.target.searchParams.get('accept-language'), 'en');
  assert.equal(JSON.parse(routing.options.body).costing, 'pedestrian');
  assert.equal(JSON.parse(routing.options.body).directions_options.language, 'en-US');

  // The tile sheet is read once and reused.
  await directions.route({ origin, destination: 'Gyeongbokgung Palace' });
  assert.equal(requests.filter((request) => request.target.hostname === 'tiles.test').length, 1);
});

test('directions fail with stable codes and survive missing map tiles', async () => {
  await assert.rejects(services({ places: [] }).directions.route({ origin, destination: 'x' }), {
    code: 'PLACE_NOT_FOUND',
  });
  await assert.rejects(
    services({ route: () => new Response('', { status: 503 }) }).directions.route({
      origin,
      destination: 'x',
    }),
    { code: 'DIRECTIONS_UNAVAILABLE' },
  );
  const untiled = services({ tiles: () => new Response('', { status: 500 }) });
  assert.equal((await untiled.directions.route({ origin, destination: 'x' })).map, null);
  for (const bad of [
    { origin: { latitude: 91, longitude: 0 }, destination: 'x' },
    { origin, destination: '' },
    { origin, destination: 'x'.repeat(121) },
    { destination: 'x' },
  ])
    await assert.rejects(services().directions.route(bad), { code: 'INVALID_ROUTE_REQUEST' });
});

test('the shape decoder restores the encoded points', () => {
  assert.deepEqual(decodeShape(encodeShape(line)), line);
});

test('the navigator follows the wearer along the route and counts down to each turn', async () => {
  const { directions } = services();
  const route = await directions.route({ origin, destination: 'Gyeongbokgung Palace' });
  const walk = createNavigator(route);
  assert.ok(Math.abs(walk.total - 412) < 3);

  const start = walk.at(0);
  assert.equal(start.turn, 'left');
  assert.equal(start.turnText, 'Turn left onto Sajik-ro');
  assert.equal(start.turnDistance, '210 m');
  assert.equal(start.percent, 0);
  assert.equal(start.arrived, false);

  // Exactly at the turn the arrow has moved on to the next thing, which is arrival.
  const afterTurn = walk.at(213);
  assert.equal(afterTurn.turn, 'arrive');
  assert.equal(afterTurn.turnText, 'Arrive at Gyeongbokgung Palace');
  assert.equal(afterTurn.turnDistance, '200 m');
  assert.equal(walk.at(205).turn, 'left');

  const end = walk.at(walk.total - 5);
  assert.deepEqual([end.arrived, end.turn, end.turnText], [true, 'arrive', 'You have arrived']);
  assert.deepEqual(walk.positionAt(0), origin);
  assert.deepEqual(walk.positionAt(1e9), { latitude: 37.5796, longitude: 126.977 });

  const fields = presentProgress(start);
  assert.equal(fields.navTurn, 'left');
  assert.equal(fields.navDistance, '210 m');
  assert.match(fields.navRemaining, /^410 m · \d+ min$/);
  assert.equal(presentProgress(end).navDistance, '');
});

test('the route view and the spoken summary come from one route', async () => {
  const { directions } = services();
  const route = await directions.route({ origin, destination: 'Gyeongbokgung Palace' });
  const { card, summary } = presentRoute(route);
  assert.equal(card.routeName, 'Gyeongbokgung Palace');
  assert.match(card.routeGpx, /<trkpt lat="37.5759" lon="126.9769"\/>/);
  assert.equal(card.routeTiles, 'https://tiles.test/v1/{z}/{x}/{y}.pbf');
  assert.deepEqual(summary, {
    destination: 'Gyeongbokgung Palace',
    distance: '590 m',
    walkingMinutes: 8,
    firstSteps: ['Turn left onto Sajik-ro.'],
  });
  assert.equal(presentRoute({ ...route, distanceMeters: 2740 }).summary.distance, '2.7 km');

  // The AI always gets an answer it can speak, even when the route fails.
  const tool = createRouteTool(async () => {
    throw new Error('offline');
  });
  assert.deepEqual(await tool.execute({ destination: 'x' }, {}), {
    error: 'No walking route was found.',
  });
  let stopped = 0;
  assert.deepEqual(createStopRouteTool(() => stopped++).execute(), { stopped: true });
  assert.equal(stopped, 1);
});

test('the lens and walking distance use Simplified Chinese', async (t) => {
  assert.equal(chinese.name, '首尔导游');
  assert.equal(chinese.start, '开始聊天');
  const { directions, requests } = services({
    language: 'zh-CN',
    places: [{ name: '景福宫', lat: '37.5797', lon: '126.9767' }],
  });
  const route = await directions.route({ origin, destination: 'Gyeongbokgung Palace' });
  const search = requests.find((request) => request.target.hostname === 'search.test');
  const routing = requests.find((request) => request.target.hostname === 'route.test');
  assert.equal(search.target.searchParams.get('accept-language'), 'zh-CN');
  assert.equal(JSON.parse(routing.options.body).directions_options.language, 'zh-CN');

  // Use the same navigation code with the overlay's route labels.
  const english = copy.route;
  t.after(() => {
    copy.route = english;
  });
  copy.route = chinese.route;
  const distanceText = (distanceMeters) =>
    presentRoute({ ...route, distanceMeters }).summary.distance;
  assert.equal(distanceText(500), '500 米');
  assert.equal(distanceText(2700), '2.7 公里');
  const walk = createNavigator(route);
  assert.equal(walk.at(213).turnText, '到达景福宫');
  assert.equal(walk.at(walk.total).turnText, '已到达目的地');
  assert.equal(presentProgress(walk.at(0)).navRemaining, '410 米 · 8 分钟');
});
