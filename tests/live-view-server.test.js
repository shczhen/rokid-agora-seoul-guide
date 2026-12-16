import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import test from 'node:test';
import { createLiveView, liveViewTool } from '../examples/server/live-view.js';
import { createGeminiVision } from '../examples/server/gemini-vision.js';
import { createSessionService } from '../examples/server/sessions.js';
import { createVoiceHandler } from '../examples/server/http.js';
import { createAgoraAgentFactory } from '../examples/server/agora.js';
import { deferred } from './helpers.js';

const imageA = Buffer.from([255, 216, 255, 100]).toString('base64');
const imageB = Buffer.from([255, 216, 255, 200]).toString('base64');
const credentials = { appId: '1'.repeat(32), certificate: '2'.repeat(32) };
const frame = (image, epoch = 1, sequence = 1) => ({ image, epoch, sequence });

test('a current frame can be inspected only in its sharing epoch, with bounded retries and prompt cancellation', async (t) => {
  let clock = 100;
  const asks = [];
  const view = createLiveView({
    now: () => clock,
    inspectFrame: (input) => {
      const done = deferred();
      asks.push({ ...input, done });
      return done.promise;
    },
  });
  t.after(() => view.close());
  assert.equal((await view.inspect('before', 'what text?')).ok, false);
  assert.deepEqual(view.update(frame(imageA)), { accepted: true, epoch: 1, sequence: 1 });
  const first = view.inspect('one', 'what text?');
  const retry = view.inspect('one', 'what text?');
  await Promise.resolve();
  assert.equal(asks.length, 1);
  assert.equal(asks[0].image, imageA);
  await assert.rejects(view.inspect('one', 'different'), { status: 409 });
  assert.equal((await view.inspect('parallel', 'what text?')).ok, false);
  assert.throws(() => view.update(frame(imageB, 1, 2)), { status: 429 });
  clock += 1000;
  view.update(frame(imageB, 1, 2));
  asks[0].done.resolve('A');
  assert.deepEqual(await first, { ok: true, result: 'A' });
  assert.deepEqual(await retry, await first);
  const second = view.inspect('two', 'what now?');
  await Promise.resolve();
  assert.equal(asks[1].image, imageB);
  view.update({ epoch: 1, sequence: 0 });
  assert.equal(asks[1].signal.aborted, true);
  assert.equal((await second).ok, false);
  asks[1].done.resolve('private old evidence');
  assert.equal((await view.inspect('two', 'what now?')).ok, false);
  assert.throws(() => view.update(frame(imageB, 1, 3)), { status: 409 });
  assert.deepEqual(view.update({ epoch: 1, sequence: 0 }), {
    accepted: true,
    epoch: 1,
    sequence: 0,
  });
  clock += 1100;
  view.update(frame(imageA, 2));
  assert.throws(() => view.update({ epoch: 1, sequence: 0 }), { status: 409 });
  assert.equal((await view.inspect('one', 'what text?')).ok, false);
  const last = view.inspect('new', 'read it');
  await Promise.resolve();
  assert.equal(asks[2].image, imageA);
  asks[2].done.resolve('B');
  assert.deepEqual(await last, { ok: true, result: 'B' });
  clock += 12000;
  assert.equal((await view.inspect('new', 'read it')).ok, false);
  assert.equal((await view.inspect('again', 'read it')).ok, false);
});

test('invalid frames, closed epochs and slow providers do not produce stale evidence', async (t) => {
  const view = createLiveView({ timeoutMs: 12, inspectFrame: () => new Promise(() => {}) });
  t.after(() => view.close());
  for (const body of [
    null,
    {},
    [],
    { epoch: 0, sequence: 0 },
    { epoch: 1, sequence: -1 },
    { epoch: 1, sequence: 0, image: imageA },
    { epoch: 2, sequence: 1 },
    { epoch: 1, sequence: 0, url: 'https://example.org' },
    frame('dGV4dA=='),
  ])
    assert.throws(() => view.update(body), { status: 400 });
  view.update({ epoch: 2, sequence: 0 });
  assert.throws(() => view.update(frame(imageB, 2)), { status: 409 });
  view.update(frame(imageA, 3));
  assert.equal((await view.inspect('slow', 'what is this?')).ok, false);
});

test('Gemini vision contacts a fixed provider with one inline image and exposes only a complete observation', async () => {
  const requests = [];
  const reader = createGeminiVision({
    apiKey: 'test-only',
    fetch: async (url, init) => {
      requests.push([url, init]);
      return Response.json({
        candidates: [
          {
            finishReason: 'STOP',
            content: { parts: [{ thought: true, text: 'hidden' }, { text: 'The sign says 19.' }] },
          },
        ],
      });
    },
  });
  assert.equal(
    await reader({
      image: imageA,
      mimeType: 'image/jpeg',
      question: 'Read the number.',
      signal: new AbortController().signal,
    }),
    'The sign says 19.',
  );
  const [url, init] = requests[0];
  assert.equal(
    url,
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
  );
  assert.equal(init.headers['x-goog-api-key'], 'test-only');
  assert.deepEqual(JSON.parse(init.body).contents[0].parts, [
    { inlineData: { mimeType: 'image/jpeg', data: imageA } },
    { text: 'Read the number.' },
  ]);
  assert.throws(() => createGeminiVision({ apiKey: 'test-only', model: 'https://arbitrary.test' }));
  for (const response of [
    Response.json({ error: 'private' }, { status: 429 }),
    Response.json({ candidates: [{ finishReason: 'SAFETY' }] }),
  ]) {
    const failed = createGeminiVision({ apiKey: 'test', fetch: async () => response });
    await assert.rejects(failed({ question: 'What?', image: imageA, mimeType: 'image/jpeg' }));
  }
});

test('HTTP view and model callback require a running Gemini Live session with a public URL', async (t) => {
  const calls = [];
  const createAgent = ({ tools }) => {
    calls.push(tools);
    return { start: async () => {}, stop: async () => {} };
  };
  const settings = {
    ...credentials,
    baseURL: 'https://media.example.test',
    createAgent,
    inspectFrame: async ({ image }) => (image === imageB ? 'SIGN B' : 'SIGN A'),
    profile: 'gemini-live',
  };
  const privateStore = createSessionService(settings);
  const voice = privateStore.createSession('a');
  assert.equal(voice.visionMode, 'voice-only');
  assert.throws(() => privateStore.updateView(voice.id, 'a', frame(imageA)), { status: 404 });
  await privateStore.close();
  const standard = createSessionService({
    ...settings,
    profile: 'seoul-guide',
    toolsPublicURL: 'https://callback.test',
  });
  assert.equal(standard.createSession('a').visionMode, undefined);
  await standard.close();
  const store = createSessionService({ ...settings, toolsPublicURL: 'https://callback.test' });
  t.after(() => store.close());
  const logs = [];
  const server = createServer(
    createVoiceHandler({
      service: store,
      log: (event, fields) => logs.push({ event, ...fields }),
      authorize: (req) => (req.headers.authorization === 'Bearer wearer' ? 'wearer' : null),
    }),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (path, body, auth = 'Bearer wearer') =>
    fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: auth },
      body: body && JSON.stringify(body),
    });
  const a = await (await post('/voice/sessions')).json();
  const b = await (await post('/voice/sessions')).json();
  assert.equal(a.visionMode, 'live');
  assert.equal(a.tools, undefined);
  const route = '/voice/sessions/' + a.id;
  assert.equal((await post(route + '/view', frame(imageA))).status, 409);
  await post(route + '/start');
  await post('/voice/sessions/' + b.id + '/start');
  assert.deepEqual(await (await post(route + '/view', frame(imageB))).json(), {
    accepted: true,
    epoch: 1,
    sequence: 1,
  });
  assert.equal((await post(route + '/view', frame(imageB))).status, 409);
  // Single photos travel over Signaling from the glasses. The backend has no photo route.
  assert.equal((await post(route + '/photo', { image: imageA })).status, 413);
  const tool = calls[0][0],
    callback = route + '/tools/invoke';
  assert.deepEqual(tool.function, liveViewTool);
  const payload = {
    id: 'example-001',
    name: liveViewTool.name,
    arguments: { question: 'Which sign?' },
  };
  assert.equal((await post(callback, payload)).status, 401);
  assert.equal(
    (await post(callback, payload, calls[1][0].server.headers.Authorization)).status,
    401,
  );
  assert.equal(
    (
      await post(
        callback,
        { ...payload, arguments: { question: 'which?', url: 'https://other.test' } },
        tool.server.headers.Authorization,
      )
    ).status,
    400,
  );
  assert.deepEqual(
    await (await post(callback, payload, tool.server.headers.Authorization)).json(),
    { ok: true, result: 'SIGN B' },
  );
  assert.equal((await post(route + '/view', { epoch: 1, sequence: 0 })).status, 200);
  assert.equal(
    (await (await post(callback, payload, tool.server.headers.Authorization)).json()).ok,
    false,
  );
  const oversized = Buffer.alloc(1024 * 1024 + 1);
  oversized[0] = 255;
  oversized[1] = 216;
  oversized[2] = 255;
  assert.equal((await post(route + '/view', frame(oversized.toString('base64'), 2))).status, 413);
  const tooLarge = request(base + route + '/view', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer wearer',
      'Content-Type': 'application/json',
      'Content-Length': 2 * 1024 * 1024,
    },
  });
  tooLarge.flushHeaders();
  const [denied] = await once(tooLarge, 'response');
  assert.equal(denied.statusCode, 413);
  denied.resume();
  tooLarge.destroy();
  await post(route + '/stop');
  assert.equal((await post(callback, payload, tool.server.headers.Authorization)).status, 410);
  assert.ok(logs.some((entry) => entry.route === route + '/view'));
  const logged = JSON.stringify(logs);
  for (const value of [imageA, imageB, 'Bearer wearer', tool.server.headers.Authorization])
    assert.ok(!logged.includes(value));
});

test('default Gemini Live uses the production gateway for every operation and sends the vision tool inside mllm', async (t) => {
  const remote = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url);
    remote.push({
      path,
      headers: new Headers(options.headers),
      body: options.body && JSON.parse(options.body),
    });
    if (path.pathname.endsWith('/join')) return Response.json({ agent_id: 'test-agent' });
    if (path.pathname.endsWith('/history')) return Response.json({ contents: [] });
    return Response.json({});
  });
  const makeAgent = createAgoraAgentFactory({
    ...credentials,
    profile: 'gemini-live',
    geminiApiKey: 'test-only',
  });
  const agent = makeAgent({
    sessionId: 'test',
    channel: 'test',
    uid: 'wearer',
    botUid: 'guide',
    maxDurationSeconds: 60,
    tools: [{ type: 'function', function: liveViewTool }],
  });
  await agent.start();
  await agent.getTranscripts();
  await agent.stop();
  assert.equal(remote.length, 3);
  for (const request of remote) {
    assert.match(
      request.path.origin,
      /^https:\/\/(api[-.][a-z0-9-]+\.)?agora\.io$|^https:\/\/api\.agora\.io$/,
    );
    assert.match(request.path.pathname, /^\/api\/conversational-ai-agent\/v2\/projects\//);
    assert.equal(request.headers.has('agora-feature'), false);
  }
  const { mllm, advanced_features } = remote[0].body.properties;
  assert.ok(mllm.params.instructions.includes('call inspectLiveView'));
  assert.equal(advanced_features.enable_tools, true);
  assert.equal(mllm.tools[0].function.name, 'inspectLiveView');
  assert.equal(mllm.params.model, 'models/gemini-3.8-live');
  assert.throws(
    () =>
      createAgoraAgentFactory({
        ...credentials,
        profile: 'gemini-live',
        geminiApiKey: 'test-only',
        geminiModel: 'gemini-4-live',
      }),
    /production adapter/,
  );
});
