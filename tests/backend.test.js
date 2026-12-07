import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import accessToken from 'agora-token/src/AccessToken2.js';
import { createSessionService, participantUids } from '../examples/server/sessions.js';
import { createVoiceHandler, bearerAuthorizer } from '../examples/server/http.js';
import { createAgoraAgentFactory } from '../examples/server/agora.js';
import {
  guideInstructions,
  seoulGuideGreeting,
  seoulGuideInstructions,
} from '../examples/server/seoul-guide-prompt.js';
import { createWhipToken } from '../examples/server/token.js';
import { createHttpVoiceBackend, createAgoraVoiceSession } from '../src/index.js';
import { deferred, fakeRuntime, tick } from './helpers.js';
import { transcriptSnapshot } from '../src/transcripts.js';

const credentials = { appId: '1'.repeat(32), certificate: '2'.repeat(32) };
const demoToken = 'test-business-api-token-not-a-real-secret';
const defaults = { ...credentials, baseURL: 'https://whip.example.test' };

test('managed participant accounts are distinct and respect the UTF-8 byte limit', () => {
  for (const seed of ['example', 'a'.repeat(249)]) {
    const { uid, botUid } = participantUids(seed);
    assert.equal(uid, `aiui-${seed}`);
    assert.equal(botUid, `agent-${seed}`);
    assert.notEqual(uid, botUid);
  }
  for (const seed of [0, '', 'a'.repeat(250), '界'.repeat(84), NaN])
    assert.throws(() => participantUids(seed), RangeError);
});

test('string-account WHIP JWT authorizes the channel without a numeric uid claim', () => {
  const { token } = createWhipToken({ ...credentials, channel: 'example', uid: 'aiui-test' });
  const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
  assert.equal(claims.streamID, 'example');
  assert.equal(claims.enableSubAuth, true);
  assert.equal('uid' in claims, false);
  assert.throws(() => createWhipToken({ ...credentials, channel: 'example', uid: '' }));
});

function service(options = {}) {
  const events = [];
  return {
    events,
    store: createSessionService({
      ...defaults,
      createAgent: () => ({
        async start() {
          events.push('start');
        },
        async stop() {
          events.push('stop');
        },
      }),
      ...options,
    }),
  };
}

async function listen(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  );
  return `http://127.0.0.1:${server.address().port}`;
}

test('WHIP JWT uses certificate text, numeric UID and duplex claims with seconds exp', () => {
  const result = createWhipToken({
    ...credentials,
    channel: 'example',
    uid: 123,
    now: 1_700_000_000_000,
  });
  const [header, payload, signature] = result.token.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url')), { alg: 'HS256', typ: 'JWT' });
  assert.deepEqual(JSON.parse(Buffer.from(payload, 'base64url')), {
    version: '1.0',
    appID: credentials.appId,
    streamID: 'example',
    uid: '123',
    exp: 1_700_000_600,
    action: 'pub',
    enableSubAuth: true,
  });
  assert.equal(result.tokenExpiresAt, 1_700_000_600_000);
  assert.equal(
    signature,
    createHmac('sha256', credentials.certificate)
      .update(`${header}.${payload}`)
      .digest('base64url'),
  );
  assert.throws(() => createWhipToken({ ...credentials, channel: 'a', uid: 0 }));
});

test('reservation creates string participants and starts once, stop is idempotent', async () => {
  const { store, events } = service();
  const reservation = store.createSession('alice');
  assert.equal(events.length, 0);
  assert.equal(typeof reservation.whip.uid, 'string');
  assert.equal(reservation.whip.channel.length, 41);
  await Promise.all([
    store.startAgent(reservation.id, 'alice'),
    store.startAgent(reservation.id, 'alice'),
  ]);
  assert.deepEqual(events, ['start']);
  await Promise.all([
    store.stopSession(reservation.id, 'alice'),
    store.stopSession(reservation.id, 'alice'),
  ]);
  assert.deepEqual(events, ['start', 'stop']);
  await assert.rejects(store.startAgent(reservation.id, 'alice'), { status: 410 });
  assert.throws(() => store.refreshToken(reservation.id, 'bob'), { status: 404 });
});

test('stop during delayed cloud start waits and closes the eventual cloud agent', async () => {
  const gate = deferred();
  let stops = 0;
  const { store } = service({
    createAgent: () => ({
      start: () => gate.promise,
      async stop() {
        stops++;
      },
    }),
  });
  const { id } = store.createSession('alice');
  const starting = assert.rejects(store.startAgent(id, 'alice'), { status: 410 });
  await tick();
  const stopping = store.stopSession(id, 'alice');
  assert.equal(stops, 0);
  gate.resolve();
  await Promise.all([starting, stopping]);
  assert.equal(stops, 1);
});

test('lease renewal, abandoned reservations and absolute duration are enforced', async () => {
  let clock = 0;
  const { store, events } = service({ now: () => clock, leaseMs: 100, maxDurationMs: 250 });
  const { id } = store.createSession('alice');
  await store.startAgent(id, 'alice');
  clock = 80;
  assert.equal(store.renewSession(id, 'alice').lease.expiresAt, 180);
  clock = 160;
  assert.equal(store.renewSession(id, 'alice').lease.expiresAt, 250);
  clock = 251;
  await store.sweep();
  assert.deepEqual(events, ['start', 'stop']);
  assert.throws(() => store.renewSession(id, 'alice'), { status: 410 });
  const abandoned = store.createSession('alice');
  clock = 400;
  await store.sweep();
  await assert.rejects(store.startAgent(abandoned.id, 'alice'), { status: 410 });
  await store.close();
  assert.throws(() => store.createSession('alice'), { status: 503 });
});

test('failed cloud cleanup stays unconfirmed and is retried by the sweeper', async () => {
  let stops = 0;
  const { store } = service({
    createAgent: () => ({
      async start() {},
      async stop() {
        if (++stops === 1) throw new Error('upstream credentials');
      },
    }),
  });
  const { id } = store.createSession('alice');
  await store.startAgent(id, 'alice');
  await assert.rejects(store.stopSession(id, 'alice'), { code: 'AGENT_STOP_UNCONFIRMED' });
  await store.sweep();
  assert.equal(stops, 2);
  assert.deepEqual(await store.stopSession(id, 'alice'), { stopped: true });
});

test('actual HTTP adapter and handler perform a managed SDK call without exposing secrets', async (t) => {
  const runtime = fakeRuntime(t);
  const { store, events } = service();
  const baseURL = await listen(
    t,
    createVoiceHandler({ service: store, authorize: bearerAuthorizer(demoToken) }),
  );
  const backend = createHttpVoiceBackend({
    baseURL,
    authorization: async () => `Bearer ${demoToken}`,
  });
  const voice = createAgoraVoiceSession({ backend });
  t.after(() => voice.stop());
  await voice.start();
  assert.deepEqual(events, ['start']);
  const authorization = await runtime.whips[0].options.authorization();
  const jwt = JSON.parse(Buffer.from(authorization.split('.')[1], 'base64url'));
  const endpoint = new URL(runtime.whips[0].endpoint);
  assert.equal('uid' in jwt, false);
  assert.equal(endpoint.searchParams.has('Uid'), false);
  assert.match(endpoint.searchParams.get('stringuid'), /^aiui-/);
  assert.equal(jwt.streamID, decodeURIComponent(endpoint.pathname.slice('/pub/'.length)));
  await voice.stop();
  assert.deepEqual(events, ['start', 'stop']);
  assert(!JSON.stringify(voice.getState()).includes(credentials.certificate));
});

test('business API requires authentication, checks CORS and rejects untyped payloads', async (t) => {
  const { store } = service();
  const baseURL = await listen(
    t,
    createVoiceHandler({
      service: store,
      authorize: bearerAuthorizer(demoToken),
      allowedOrigins: ['https://agent.example.test'],
    }),
  );
  const route = `${baseURL}/voice/sessions`;
  assert.equal((await fetch(route, { method: 'POST' })).status, 401);
  const headers = { Authorization: `Bearer ${demoToken}`, Origin: 'https://evil.example.test' };
  assert.equal((await fetch(route, { method: 'POST', headers })).status, 403);
  headers.Origin = 'https://agent.example.test';
  const response = await fetch(route, { method: 'POST', headers });
  assert.equal(response.status, 201);
  assert.equal(response.headers.get('access-control-allow-origin'), headers.Origin);
  assert(!JSON.stringify(await response.json()).includes(credentials.certificate));
  assert.equal((await fetch(route, { method: 'POST', headers, body: '{}' })).status, 415);
  assert.equal(
    (await fetch(route, { method: 'OPTIONS', headers: { Origin: headers.Origin } })).status,
    204,
  );
});

test('live captions deliver partial and final text with isolated revisions and no history polling', async (t) => {
  let callbacks;
  let connection;
  let closed = 0;
  const { store } = service({
    captionBrowser: {
      subscribe(account, observer) {
        connection = account;
        callbacks = observer;
        return { ready: Promise.resolve(), close: () => closed++ };
      },
    },
  });
  t.after(() => store.close());
  const base = await listen(
    t,
    createVoiceHandler({ service: store, authorize: bearerAuthorizer(demoToken) }),
  );
  const headers = { Authorization: `Bearer ${demoToken}`, 'Content-Type': 'application/json' };
  const response = await fetch(base + '/voice/sessions', {
    method: 'POST',
    headers,
    body: JSON.stringify({ captionMode: 'relay' }),
  });
  assert.equal(response.status, 201);
  const session = await response.json();
  assert.equal(session.captionMode, 'relay');
  assert.equal(connection.userId, session.rtm.userId);
  assert.equal(connection.channel, session.rtm.channel);
  assert.ok(connection.token());
  const route = `${base}/voice/sessions/${session.id}/captions`;
  const request = (after) => fetch(route + '?after=' + after, { method: 'POST', headers });
  for (const after of ['-1', '1.5', 'wrong', '9999999999999999', '0&after=1'])
    assert.equal((await request(after)).status, 400);
  assert.equal((await fetch(route + '?after=0', { method: 'POST' })).status, 401);
  await assert.rejects(store.getLiveCaptions(session.id, 'other', 0), { status: 404 });
  const state = store.getLiveCaptions(session.id, 'demo-user', 0);
  callbacks.onState({ status: 'connected' });
  assert.deepEqual(await state, { revision: 1, status: 'connected', messages: [] });
  const update = request(1);
  const entry = { id: 'user:0', role: 'user', text: 'Live', status: 'in-progress' };
  callbacks.onUpdate([entry]);
  const partial = await (await update).json();
  assert.equal(partial.revision, 2);
  assert.deepEqual(partial.messages, [{ ...entry, interrupted: false }]);
  const next = store.getLiveCaptions(session.id, 'demo-user', partial.revision);
  callbacks.onUpdate([{ ...entry, text: 'Live music', status: 'final' }]);
  assert.equal((await next).messages[0].text, 'Live music');
  assert.equal((await (await request(0)).json()).revision, 3);
  const pending = assert.rejects(store.getLiveCaptions(session.id, 'demo-user', 3), {
    status: 410,
  });
  await store.stopSession(session.id, 'demo-user');
  await pending;
  assert.equal(closed, 1);
  assert.throws(() => connection.token(), { status: 410 });
});

test('photo HTTP routes bind an active relay to its owner and acknowledge one image at a time', async (t) => {
  const sent = deferred();
  const ack = deferred();
  const { store } = service({
    captionBrowser: {
      subscribe(account, observer) {
        observer.onState('connected');
        return {
          ready: Promise.resolve(),
          close: async () => {},
          async sendPhoto(image, type) {
            sent.resolve({ image, type });
            return ack.promise;
          },
        };
      },
    },
  });
  t.after(() => store.close());
  const base = await listen(
    t,
    createVoiceHandler({ service: store, authorize: bearerAuthorizer(demoToken) }),
  );
  const { id } = store.createSession('demo-user', { captionMode: 'relay' });
  const route = `${base}/voice/sessions/${id}/photo`;
  const headers = { Authorization: `Bearer ${demoToken}`, 'Content-Type': 'application/json' };
  const photo = Buffer.concat([Buffer.from([255, 216, 255]), Buffer.alloc(65536)]).toString(
    'base64',
  );
  const post = (image, h = headers) =>
    fetch(route, { method: 'POST', headers: h, body: JSON.stringify({ image }) });
  assert.equal((await post(photo, { 'Content-Type': 'application/json' })).status, 401);
  assert.equal((await post(photo)).status, 409);
  await store.startAgent(id, 'demo-user');
  await assert.rejects(store.sendPhoto(id, 'other', photo), { status: 404 });
  assert.equal((await post('bm90IGFuIGltYWdl')).status, 400);
  assert.equal((await post(photo + '+')).status, 400);
  assert.equal((await post(photo, { ...headers, 'Content-Type': 'image/jpeg' })).status, 415);
  const uploading = post(photo);
  assert.deepEqual(await sent.promise, { image: photo, type: 'image/jpeg' });
  assert.equal((await post(photo)).status, 409);
  ack.resolve('received');
  const response = await uploading;
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { received: true });
  const legacy = store.createSession('demo-user');
  await assert.rejects(store.sendPhoto(legacy.id, 'demo-user', photo), { status: 404 });
  await store.stopSession(id, 'demo-user');
  assert.equal((await post(photo)).status, 410);
});

test('photo trial labels opt in to per-image measurements without changing the acknowledgement', async (t) => {
  const logs = [];
  const calls = [];
  const sample = { width: 640, height: 360, mean: 1, p95: 1, nearBlackPct: 99 };
  const { store } = service({
    log: (event, data) => logs.push({ event, data }),
    captionBrowser: {
      subscribe(account, observer) {
        observer.onState('connected');
        return {
          ready: Promise.resolve(),
          close: async () => {},
          async sendPhoto(image, mimeType, trial) {
            calls.push(trial);
            if (trial) observer.onPhotoLuminance(trial, sample, sample);
            return 'received';
          },
        };
      },
    },
  });
  t.after(() => store.close());
  const baseURL = await listen(
    t,
    createVoiceHandler({ service: store, authorize: bearerAuthorizer(demoToken) }),
  );
  const backend = createHttpVoiceBackend({ baseURL, authorization: `Bearer ${demoToken}` });
  const { id } = store.createSession('demo-user', { captionMode: 'relay' });
  await store.startAgent(id, 'demo-user');
  const image = Buffer.from([255, 216, 255, 42, 42, 42]).toString('base64');
  for (const capturePhase of [undefined, 'before-call', 'during-call']) {
    assert.deepEqual(await backend.sendPhoto({ sessionId: id, image, capturePhase }), {
      received: true,
    });
  }
  await assert.rejects(
    backend.sendPhoto({ sessionId: id, image, capturePhase: 'invalid' }),
    TypeError,
  );
  for (const extra of [
    { photoTrial: 'other' },
    { photoTrial: null },
    { photoTrial: {} },
    { unexpected: 'value' },
  ]) {
    const response = await fetch(`${baseURL}/voice/sessions/${id}/photo`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${demoToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ image, ...extra }),
    });
    assert.equal(response.status, 400);
  }
  assert.deepEqual(
    calls.map((trial) => trial?.photoTrial),
    [undefined, '1.0.9/before-call', '1.0.9/during-call'],
  );
  assert.notEqual(calls[1].photoId, calls[2].photoId);
  const samples = logs
    .filter((entry) => entry.event === 'photo.luminance')
    .map((entry) => entry.data);
  assert.deepEqual(
    samples,
    calls.slice(1).map((trial) => ({ sessionId: id, ...trial, source: sample, sent: sample })),
  );
  const receipts = logs
    .filter((entry) => entry.event === 'photo.received')
    .map((entry) => entry.data);
  assert.equal('photoId' in receipts[0], false);
  assert.deepEqual(
    receipts.slice(1).map((x) => x.photoId),
    samples.map((x) => x.photoId),
  );
  assert.equal(JSON.stringify(logs).includes(image), false);
});

test('ink-camera accepts bounded WebP and returns only the recognized darkness error to the SDK', async (t) => {
  const webp = Buffer.from(
    'UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoCAAIAAUAmJaQAA3AA/vz0AAA=',
    'base64',
  );
  const images = [];
  let reply = 'received';
  const { store } = service({
    captionBrowser: {
      subscribe(account, observer) {
        observer.onState('connected');
        return {
          ready: Promise.resolve(),
          close: async () => {},
          async sendPhoto(image, type, trial) {
            images.push([type, trial?.photoTrial]);
            return reply;
          },
        };
      },
    },
  });
  t.after(() => store.close());
  const baseURL = await listen(
    t,
    createVoiceHandler({ service: store, authorize: bearerAuthorizer(demoToken) }),
  );
  const backend = createHttpVoiceBackend({ baseURL, authorization: `Bearer ${demoToken}` });
  const { id } = store.createSession('demo-user', { captionMode: 'relay' });
  await store.startAgent(id, 'demo-user');
  const upload = (bytes, capturePhase = 'ink-camera') =>
    backend.sendPhoto({ sessionId: id, image: bytes.toString('base64'), capturePhase });
  assert.deepEqual(await upload(webp), { received: true });
  assert.deepEqual(images, [['image/webp', '1.0.10/ink-camera']]);
  const invalid = [
    webp.subarray(0, 12),
    webp.subarray(0, -1),
    Buffer.concat([webp, Buffer.alloc(2)]),
  ];
  for (const offset of [0, 8, 12, 16]) {
    const broken = Buffer.from(webp);
    broken[offset] = 0xff;
    invalid.push(broken);
  }
  for (const bytes of invalid) await assert.rejects(upload(bytes), { code: 'BACKEND' });
  assert.equal(images.length, 1);
  reply = 'dark';
  await assert.rejects(upload(webp), { code: 'PHOTO_DARK' });
  await assert.rejects(upload(webp, 'during-call'), { code: 'BACKEND' });
  const other = createHttpVoiceBackend({
    baseURL,
    authorization: 'Bearer demo',
    fetch: async () =>
      new Response(JSON.stringify({ error: 'SOME_UNRELATED_REASON' }), { status: 422 }),
  });
  await assert.rejects(
    other.sendPhoto({ sessionId: id, image: webp.toString('base64'), capturePhase: 'ink-camera' }),
    { code: 'BACKEND' },
  );
});

test('quiet caption polls return a heartbeat within the glasses request window', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store } = service({
    captionBrowser: { subscribe: () => ({ ready: Promise.resolve(), close() {} }) },
  });
  const { id } = store.createSession('owner', { captionMode: 'relay' });
  const pending = store.getLiveCaptions(id, 'owner', 0);
  t.mock.timers.tick(3000);
  assert.equal((await pending).revision, 0);
  await store.close();
});

test('caption readers release waiters on disconnect and expiry and bound outstanding requests', async () => {
  let now = Date.now();
  let closed = 0;
  const { store } = service({
    now: () => now,
    leaseMs: 500,
    captionBrowser: { subscribe: () => ({ ready: Promise.resolve(), close: () => closed++ }) },
  });
  const { id } = store.createSession('owner', { captionMode: 'relay' });
  const controller = new AbortController();
  const aborted = store.getLiveCaptions(id, 'owner', 0, controller.signal);
  const held = Array.from({ length: 3 }, () => store.getLiveCaptions(id, 'owner', 0));
  await assert.rejects(store.getLiveCaptions(id, 'owner', 0), { status: 429 });
  controller.abort();
  assert.equal((await aborted).revision, 0);
  held.push(store.getLiveCaptions(id, 'owner', 0));
  const checks = held.map((wait) => assert.rejects(wait, { status: 410 }));
  now += 501;
  await store.sweep();
  await Promise.all(checks);
  assert.equal(closed, 1);
});

test('missing or failing live captions leave voice available and legacy sessions unchanged', async () => {
  const { store } = service();
  const old = store.createSession('owner');
  const fallback = store.createSession('owner', { captionMode: 'relay' });
  assert.equal(old.captionMode, undefined);
  assert.equal(fallback.captionMode, 'unavailable');
  await assert.rejects(store.getLiveCaptions(old.id, 'owner', 0), { status: 404 });
  assert.deepEqual(await store.startAgent(fallback.id, 'owner'), { agent: 'running' });
  await store.close();
  const failing = service({
    captionBrowser: {
      subscribe: () => ({ ready: Promise.reject(new Error('offline')), close() {} }),
    },
  });
  const session = failing.store.createSession('owner', { captionMode: 'relay' });
  assert.deepEqual(await failing.store.startAgent(session.id, 'owner'), { agent: 'running' });
  assert.equal((await failing.store.getLiveCaptions(session.id, 'owner', 0)).status, 'failed');
  await failing.store.close();
});

test('HTTP responses are capped while reading chunks and cancelled on overflow', async () => {
  let cancelled = false;
  const backend = createHttpVoiceBackend({
    baseURL: 'https://backend.example.test',
    authorization: 'Bearer demo',
    fetch: async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.enqueue(new Uint8Array(40_000));
          },
          cancel() {
            cancelled = true;
          },
        }),
      ),
  });
  await assert.rejects(backend.createSession(), { code: 'BACKEND' });
  assert(cancelled);
});

test('hanging authorization is bounded and backend errors are redacted', async () => {
  const backend = createHttpVoiceBackend({
    baseURL: 'https://backend.example.test',
    authorization: () => new Promise(() => {}),
    timeout: 10,
  });
  await assert.rejects(backend.createSession(), { code: 'BACKEND' });
  const denied = createHttpVoiceBackend({
    baseURL: 'https://backend.example.test',
    authorization: 'Bearer demo',
    fetch: async () => new Response('provider-secret', { status: 500 }),
  });
  await assert.rejects(
    denied.createSession(),
    (error) => !error.message.includes('provider-secret'),
  );
});

test('HTTP success without an explicit agent acknowledgement is not treated as cloud success', async () => {
  const backend = createHttpVoiceBackend({
    baseURL: 'https://backend.example.test',
    authorization: 'Bearer demo',
    fetch: async () => Response.json({}),
  });
  await assert.rejects(backend.startAgent({ sessionId: 'test' }), { code: 'BACKEND' });
  await assert.rejects(backend.stopSession({ sessionId: 'test' }), { code: 'BACKEND' });
});

test('official Agora server SDK preserves string accounts in join, auth and RTC tokens', async (t) => {
  const requests = [];
  let stopAttempts = 0;
  const upstream = await listen(t, async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    requests.push({
      method: request.method,
      path: request.url,
      authorization: request.headers.authorization,
      body: body ? JSON.parse(body) : null,
    });
    response.setHeader('Content-Type', 'application/json');
    if (request.url.endsWith('/leave') && ++stopAttempts === 1) {
      response.writeHead(500);
      response.end(JSON.stringify({ message: 'Retry this stop.' }));
      return;
    }
    response.end(
      JSON.stringify(
        request.method === 'POST' && request.url.endsWith('/join')
          ? { agent_id: 'test-cloud-agent' }
          : request.url.endsWith('/history')
            ? {
                contents: [
                  { role: 'user', turn_id: 1, content: 'Hi.', metadata: { private: 'hidden' } },
                  { role: 'assistant', turn_id: 1, content: 'Hello.' },
                ],
              }
            : {},
      ),
    );
  });
  const previous = process.env.AGORA_AGENTS_API_BASE_URL;
  process.env.AGORA_AGENTS_API_BASE_URL = upstream;
  t.after(() => {
    if (previous === undefined) delete process.env.AGORA_AGENTS_API_BASE_URL;
    else process.env.AGORA_AGENTS_API_BASE_URL = previous;
  });
  const factory = createAgoraAgentFactory({
    ...credentials,
    pipelineId: 'test-pipeline',
    area: 'AP',
    enableRtm: true,
    enableInterruption: true,
    asrLanguage: 'zh-CN',
  });
  const bot = factory({
    sessionId: 'test',
    channel: 'test-channel',
    uid: 'aiui-test',
    botUid: 'agent-test',
    maxDurationSeconds: 600,
  });
  await bot.start();
  const text = await bot.getTranscripts();
  assert.deepEqual(
    text.map((entry) => entry.text),
    ['Hi.', 'Hello.'],
  );
  assert(!JSON.stringify(text).includes('hidden'));
  await assert.rejects(bot.stop(), { statusCode: 500 });
  await bot.stop();
  assert.equal(requests.length, 4);
  assert.match(requests[0].path, /\/projects\/[\da-f]+\/join$/);
  assert.match(requests[0].authorization, /^agora token=/);
  const payload = requests[0].body;
  assert.equal(payload.pipeline_id, 'test-pipeline');
  assert.equal(payload.properties.channel, 'test-channel');
  assert.equal(payload.properties.agent_rtc_uid, 'agent-test');
  assert.deepEqual(payload.properties.remote_rtc_uids, ['aiui-test']);
  assert.equal(payload.properties.enable_string_uid, true);
  assert.deepEqual(payload.properties.interruption, { enable: true });
  assert.equal(payload.properties.advanced_features.enable_rtm, true);
  assert.equal(payload.properties.parameters.data_channel, 'rtm');
  assert.deepEqual(payload.properties.asr, { language: 'zh-CN' });
  for (const encoded of [
    payload.properties.token,
    requests[0].authorization.slice('agora token='.length),
    ...requests.slice(1).map((request) => request.authorization.slice('agora token='.length)),
  ]) {
    const parsed = new accessToken.AccessToken2();
    assert.equal(parsed.from_string(encoded), true);
    assert.equal(parsed.appId.toString(), credentials.appId);
    assert.equal(parsed.getServices(1)[0].__channel_name.toString(), 'test-channel');
    assert.equal(parsed.getServices(1)[0].__uid.toString(), 'agent-test');
    assert.equal(parsed.getServices(2)[0].__user_id.toString(), 'agent-test');
    assert.equal(parsed.getServices(9).length, 1);
  }
  assert.match(requests[1].path, /\/agents\/test-cloud-agent\/history$/);
  assert.equal(requests[1].method, 'GET');
  assert.match(requests[2].path, /\/agents\/test-cloud-agent\/leave$/);
  assert.equal(requests[3].path, requests[2].path);
});

test('China service uses the CN API path and a ConvoAI token with string accounts', async (t) => {
  const requests = [];
  const origin = await listen(t, async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    requests.push({
      path: request.url,
      authorization: request.headers.authorization,
      body: body ? JSON.parse(body) : null,
    });
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(request.url.endsWith('/join') ? { agent_id: 'cn-agent' } : {}));
  });
  const previous = process.env.AGORA_AGENTS_API_BASE_URL;
  process.env.AGORA_AGENTS_API_BASE_URL = origin;
  t.after(() => {
    if (previous === undefined) delete process.env.AGORA_AGENTS_API_BASE_URL;
    else process.env.AGORA_AGENTS_API_BASE_URL = previous;
  });
  const factory = createAgoraAgentFactory({
    ...credentials,
    pipelineId: 'cn-pipeline',
    area: 'CN',
    enableRtm: true,
  });
  const bot = factory({
    sessionId: 'cn-test',
    channel: 'cn-channel',
    uid: 'aiui-client',
    botUid: 'aiui-agent',
    maxDurationSeconds: 600,
  });
  await bot.start();
  await bot.stop();
  assert.equal(requests.length, 2);
  assert.equal(
    requests[0].path,
    `/cn/api/conversational-ai-agent/v2/projects/${credentials.appId}/join`,
  );
  assert.match(
    requests[1].path,
    /\/cn\/api\/conversational-ai-agent\/v2\/projects\/.*\/agents\/cn-agent\/leave$/,
  );
  assert.equal(requests[0].body.pipeline_id, 'cn-pipeline');
  assert.equal(requests[0].body.properties.enable_string_uid, true);
  assert.equal(requests[0].body.properties.agent_rtc_uid, 'aiui-agent');
  assert.deepEqual(requests[0].body.properties.remote_rtc_uids, ['aiui-client']);
  for (const encoded of [
    requests[0].body.properties.token,
    ...requests.map((request) => request.authorization.slice('agora token='.length)),
  ]) {
    const parsed = new accessToken.AccessToken2();
    assert.equal(parsed.from_string(encoded), true);
    assert.equal(parsed.getServices(9).length, 1);
    assert.equal(parsed.getServices(1)[0].__channel_name.toString(), 'cn-channel');
    assert.equal(parsed.getServices(1)[0].__uid.toString(), 'aiui-agent');
    assert.equal(parsed.getServices(2)[0].__user_id.toString(), 'aiui-agent');
  }
});

test('the China reference server requires an explicitly enabled WHIP origin', () => {
  const result = spawnSync(process.execPath, ['examples/server/main.js'], {
    cwd: new URL('../', import.meta.url),
    env: { ...process.env, AGORA_AREA: 'CN', AGORA_WHIP_BASE_URL: '' },
    encoding: 'utf8',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Set AGORA_WHIP_BASE_URL/);
});

test('managed voice calls route through the China backend with matching identities', async (t) => {
  const requests = [];
  const upstream = await listen(t, async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    requests.push({ path: request.url, body: body ? JSON.parse(body) : null });
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(request.url.endsWith('/join') ? { agent_id: 'cn-agent' } : {}));
  });
  const previous = process.env.AGORA_AGENTS_API_BASE_URL;
  process.env.AGORA_AGENTS_API_BASE_URL = upstream;
  t.after(() => {
    if (previous === undefined) delete process.env.AGORA_AGENTS_API_BASE_URL;
    else process.env.AGORA_AGENTS_API_BASE_URL = previous;
  });
  const createAgent = createAgoraAgentFactory({
    ...credentials,
    area: 'CN',
    pipelineId: 'cn-pipeline',
    enableRtm: true,
  });
  const store = createSessionService({ ...defaults, createAgent });
  t.after(() => store.close());
  const baseURL = await listen(
    t,
    createVoiceHandler({ service: store, authorize: bearerAuthorizer(demoToken) }),
  );
  const runtime = fakeRuntime(t);
  const backend = createHttpVoiceBackend({ baseURL, authorization: `Bearer ${demoToken}` });
  const voice = createAgoraVoiceSession({ backend });
  t.after(() => voice.stop());
  await voice.start();
  const endpoint = new URL(runtime.whips[0].endpoint);
  const payload = requests[0].body;
  assert.match(requests[0].path, /^\/cn\/api\/conversational-ai-agent\/v2\/projects\/.*\/join$/);
  assert.equal(payload.pipeline_id, 'cn-pipeline');
  assert.equal(
    payload.properties.channel,
    decodeURIComponent(endpoint.pathname.slice('/pub/'.length)),
  );
  assert.deepEqual(payload.properties.remote_rtc_uids, [endpoint.searchParams.get('stringuid')]);
  assert.notEqual(payload.properties.agent_rtc_uid, endpoint.searchParams.get('stringuid'));
  assert.equal(payload.properties.enable_string_uid, true);
  await voice.stop();
  assert.match(requests[1].path, /\/agents\/cn-agent\/leave$/);
});

test('RTM credentials match the reservation and refresh only for its owner while active', async (t) => {
  const { store } = service();
  t.after(() => store.close());
  let refreshes = 0;
  const handler = createVoiceHandler({ service: store, authorize: bearerAuthorizer(demoToken) });
  const baseURL = await listen(t, (request, response) => {
    if (request.url.endsWith('/rtm-token')) refreshes++;
    return handler(request, response);
  });
  const backend = createHttpVoiceBackend({ baseURL, authorization: `Bearer ${demoToken}` });
  const reservation = await backend.createSession({ signal: new AbortController().signal });
  assert.equal(reservation.rtm.channel, reservation.whip.channel);
  assert.equal(reservation.rtm.userId, reservation.whip.uid);
  assert.notEqual(reservation.rtm.agentUserId, reservation.rtm.userId);
  for (let call = 0; call < 2; call++) {
    const encoded = await reservation.rtm.token({ signal: new AbortController().signal });
    const parsed = new accessToken.AccessToken2();
    assert.equal(parsed.from_string(encoded), true);
    assert.equal(parsed.getServices(2)[0].__user_id.toString(), reservation.whip.uid);
    assert.equal(refreshes, call);
  }
  assert.throws(() => store.refreshRtmToken(reservation.id, 'another-owner'), { status: 404 });
  await backend.stopSession({ sessionId: reservation.id, signal: new AbortController().signal });
  await assert.rejects(reservation.rtm.token({ signal: new AbortController().signal }), {
    code: 'BACKEND',
  });
});

test('transcript HTTP reads enforce ownership, coalesce requests and redact closed reservations', async (t) => {
  const runtime = fakeRuntime(t);
  let reads = 0;
  let release;
  const { store } = service({
    createAgent: () => ({
      async start() {},
      async stop() {},
      async getTranscripts() {
        reads++;
        if (release) await release.promise;
        return transcriptSnapshot([{ id: 'assistant:1', role: 'assistant', text: 'Hello.' }]);
      },
    }),
  });
  t.after(() => store.close());
  const baseURL = await listen(
    t,
    createVoiceHandler({ service: store, authorize: bearerAuthorizer(demoToken) }),
  );
  const backend = createHttpVoiceBackend({ baseURL, authorization: `Bearer ${demoToken}` });
  const voice = createAgoraVoiceSession({ backend });
  t.after(() => voice.stop());
  await voice.start();
  const text = await voice.getTranscripts();
  assert.equal(text[0].text, 'Hello.');
  const other = store.createSession('alice');
  await store.startAgent(other.id, 'alice');
  await assert.rejects(store.getTranscripts(other.id, 'someone-else'), { status: 404 });
  release = deferred();
  const first = store.getTranscripts(other.id, 'alice');
  const second = store.getTranscripts(other.id, 'alice');
  const rejected = Promise.all([
    assert.rejects(first, { status: 410 }),
    assert.rejects(second, { status: 410 }),
  ]);
  await tick();
  assert.equal(reads, 2, 'parallel readers share one upstream history request');
  await store.stopSession(other.id, 'alice');
  release.resolve();
  await rejected;
  await voice.stop();
  await assert.rejects(voice.getTranscripts(), { code: 'ABORTED' });
});

test('Seoul guide starts and stops from the glasses client without a Studio pipeline', async (t) => {
  let join;
  let stopped = false;
  const upstream = await listen(t, async (request, response) => {
    if (request.url.endsWith('/join')) {
      let body = '';
      for await (const chunk of request) body += chunk;
      join = JSON.parse(body);
    }
    if (request.url.endsWith('/leave')) stopped = true;
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(request.url.endsWith('/join') ? { agent_id: 'local-guide' } : {}));
  });
  const previous = process.env.AGORA_AGENTS_API_BASE_URL;
  process.env.AGORA_AGENTS_API_BASE_URL = upstream;
  t.after(() => {
    if (previous === undefined) delete process.env.AGORA_AGENTS_API_BASE_URL;
    else process.env.AGORA_AGENTS_API_BASE_URL = previous;
  });
  const createAgent = createAgoraAgentFactory({
    ...credentials,
    seoulGuide: true,
    enableInterruption: true,
  });
  const store = createSessionService({ ...defaults, createAgent });
  t.after(() => store.close());
  const baseURL = await listen(
    t,
    createVoiceHandler({ service: store, authorize: bearerAuthorizer(demoToken) }),
  );
  const runtime = fakeRuntime(t);
  const backend = createHttpVoiceBackend({ baseURL, authorization: `Bearer ${demoToken}` });
  const voice = createAgoraVoiceSession({ backend });
  t.after(() => voice.stop());
  await voice.start();
  const endpoint = new URL(runtime.whips[0].endpoint);
  assert.equal(join.pipeline_id, undefined);
  assert.equal(join.preset, 'deepgram_nova_3,openai_gpt_4o_mini,minimax_speech_2_6_turbo');
  assert.equal(join.properties.enable_string_uid, true);
  assert.equal(
    join.properties.channel,
    decodeURIComponent(endpoint.pathname.slice('/pub/'.length)),
  );
  assert.deepEqual(join.properties.remote_rtc_uids, [endpoint.searchParams.get('stringuid')]);
  assert.equal(join.properties.asr.language, 'en-US');
  assert.equal(join.properties.asr.params.language, 'en-US');
  const { system_messages, max_history, greeting_message } = join.properties.llm;
  assert.ok(seoulGuideInstructions.trim());
  assert.deepEqual(system_messages, [{ role: 'system', content: seoulGuideInstructions }]);
  assert.deepEqual(join.properties.llm.input_modalities, ['text', 'image']);
  assert.equal(max_history, 15);
  assert.ok(seoulGuideGreeting.trim());
  assert.equal(greeting_message, seoulGuideGreeting);
  assert.equal(join.properties.tts.params.voice_setting.voice_id, 'English_captivating_female1');
  assert.equal(join.properties.interruption.enable, true);
  await voice.stop();
  assert.equal(stopped, true);
});

test('Gemini Live sends the guide and both transcripts through the multimodal agent', async (t) => {
  const apiKey = 'gemini-private-test-key';
  const logs = [];
  let join;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (new URL(url).pathname.endsWith('/join')) {
      join = JSON.parse(options.body);
      return Response.json({ agent_id: 'test-gemini-agent', message: apiKey });
    }
    return Response.json({});
  });
  const options = {
    ...credentials,
    profile: 'gemini-live',
    pipelineId: 'unused-studio-pipeline',
    enableRtm: true,
    log: (event, fields) => logs.push({ event, ...fields }),
  };
  assert.throws(() => createAgoraAgentFactory(options), /GEMINI_API_KEY/);
  const createAgent = createAgoraAgentFactory({
    ...options,
    geminiApiKey: apiKey,
    geminiModel: 'models/gemini-3.8-live',
  });
  const agent = createAgent({
    sessionId: 'gemini-guide',
    channel: 'guide-channel',
    uid: 'glasses',
    botUid: 'guide',
    maxDurationSeconds: 60,
  });
  await agent.start();
  await agent.stop();
  assert.equal(join.preset, undefined);
  assert.equal(join.pipeline_id, undefined);
  const { mllm, asr, llm, tts, advanced_features, parameters } = join.properties;
  assert.deepEqual([asr, llm, tts], [undefined, undefined, undefined]);
  assert.equal(mllm.enable, true);
  assert.equal(mllm.vendor, 'gemini');
  assert.equal(mllm.api_key, apiKey);
  assert.equal(mllm.params.model, 'models/gemini-3.8-live');
  assert.equal(mllm.greeting_message, seoulGuideGreeting);
  assert.equal(mllm.params.instructions, guideInstructions('voice-only'));
  assert.equal(mllm.params.transcribe_user, true);
  assert.equal(mllm.params.transcribe_agent, true);
  assert.deepEqual(mllm.input_modalities, ['audio', 'text']);
  assert.deepEqual(mllm.output_modalities, ['audio']);
  assert.equal(advanced_features.enable_rtm, true);
  assert.equal(parameters.data_channel, 'rtm');
  assert.ok(!JSON.stringify(logs).includes(apiKey));
});
