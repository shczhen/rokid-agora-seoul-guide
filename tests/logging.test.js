import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createDiagnosticLogger, errorInfo } from '../examples/server/logging.js';
import { createSessionService } from '../examples/server/sessions.js';
import { bearerAuthorizer, createVoiceHandler } from '../examples/server/http.js';
import { createAgoraAgentFactory } from '../examples/server/agora.js';

test('diagnostic logs redact credentials and tolerate a failed sink', () => {
  const lines = [];
  createDiagnosticLogger((line) => lines.push(line))('test', {
    channel: 'test-channel',
    token: 'private-token',
    image: 'private-image',
    nested: { Authorization: 'Bearer private-auth', appCertificate: 'private-certificate' },
  });
  const logged = JSON.parse(lines[0]);
  assert.equal(logged.channel, 'test-channel');
  assert.equal(logged.token, '[REDACTED]');
  assert.equal(logged.image, '[REDACTED]');
  assert(!lines[0].includes('private-'));
  assert.doesNotThrow(() =>
    createDiagnosticLogger(() => {
      throw new Error('sink unavailable');
    })('test'),
  );
});

test('upstream errors expose status and stable codes without message or response bodies', () => {
  const error = Object.assign(new Error('private-message'), {
    code: 'UPSTREAM_FAILED',
    statusCode: 502,
    body: { token: 'private-token' },
  });
  assert.deepEqual(errorInfo(error), {
    errorType: 'Error',
    upstreamStatus: 502,
    errorCode: 'UPSTREAM_FAILED',
  });
  assert(!JSON.stringify(errorInfo(error)).includes('private-'));
  assert.equal(errorInfo({ code: 'Bearer private-token' }).errorCode, undefined);
});

test('session lifecycle logs correlate channel and participants without reservation credentials', async () => {
  const lines = [];
  const store = createSessionService({
    appId: '1'.repeat(32),
    certificate: '2'.repeat(32),
    baseURL: 'https://whip.example.test',
    createAgent: () => ({ async start() {}, async stop() {} }),
    log: createDiagnosticLogger((line) => lines.push(JSON.parse(line))),
  });
  const reservation = store.createSession('test-owner');
  await store.startAgent(reservation.id, 'test-owner');
  await store.stopSession(reservation.id, 'test-owner');
  assert.deepEqual(
    lines.map((line) => line.event),
    ['session.created', 'session.starting', 'session.started', 'session.stopped'],
  );
  assert.equal(lines[0].sessionId, reservation.id);
  assert.equal(lines[0].channel, reservation.whip.channel);
  assert.equal(lines[0].uid, reservation.rtm.userId);
  assert.equal(lines[0].botUid, reservation.rtm.agentUserId);
  assert(!JSON.stringify(lines).includes(reservation.whip.token));
  assert(!JSON.stringify(lines).includes(reservation.rtm.token));
});

test('HTTP diagnostics log correlated response errors without headers or query strings', async () => {
  const lines = [];
  const handler = createVoiceHandler({
    service: {},
    authorize: bearerAuthorizer('expected-test-token-with-enough-characters'),
    log: createDiagnosticLogger((line) => lines.push(JSON.parse(line))),
  });
  const request = Object.assign(new EventEmitter(), {
    method: 'POST',
    url: '/voice/sessions?token=private-query',
    headers: { authorization: 'Bearer private-header' },
    complete: true,
  });
  const response = Object.assign(new EventEmitter(), {
    setHeader() {},
    writeHead(status) {
      this.statusCode = status;
    },
    end() {
      this.writableEnded = true;
      this.emit('finish');
    },
  });
  await handler(request, response);
  const incoming = lines.find((line) => line.event === 'http.request');
  const outgoing = lines.find((line) => line.event === 'http.response');
  assert.equal(incoming.route, '/voice/sessions');
  assert.equal(outgoing.status, 401);
  assert.equal(outgoing.error, 'UNAUTHORIZED');
  assert.equal(incoming.requestId, outgoing.requestId);
  assert(!JSON.stringify(lines).includes('private-'));
});

function testAgent(lines) {
  const factory = createAgoraAgentFactory({
    appId: '1'.repeat(32),
    certificate: '2'.repeat(32),
    log: createDiagnosticLogger((line) => lines.push(JSON.parse(line))),
  });
  return factory({
    sessionId: 'test-session',
    channel: 'test-channel',
    uid: 'test-user',
    botUid: 'test-bot',
    maxDurationSeconds: 60,
  });
}

test('cloud logs keep IDs, status and duration without join credentials or bodies', async (t) => {
  const lines = [];
  let sentToken;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (!new URL(url).pathname.endsWith('/join')) return Response.json({});
    sentToken = JSON.parse(options.body).properties.token;
    return Response.json({ agent_id: 'test-cloud-agent', detail: 'private-response' });
  });
  const agent = testAgent(lines);
  await agent.start();
  await agent.stop();
  assert.deepEqual(
    lines.map((line) => line.event),
    ['agent.starting', 'agent.started', 'agent.stopping', 'agent.stopped'],
  );
  const started = lines[1];
  assert.equal(started.sessionId, 'test-session');
  assert.equal(started.agentId, 'test-cloud-agent');
  assert.equal(started.channel, 'test-channel');
  assert.equal(started.uid, 'test-user');
  assert.equal(started.botUid, 'test-bot');
  assert.equal(started.status, 200);
  assert.ok(started.durationMs >= 0);
  assert.ok(sentToken);
  const logged = JSON.stringify(lines);
  for (const value of [
    sentToken,
    'agora token=',
    '2'.repeat(32),
    'private-response',
    'system_messages',
  ])
    assert.ok(!logged.includes(value));
});

test('cloud errors keep the HTTP status without echoing the response', async (t) => {
  const lines = [];
  let sentToken;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    sentToken = JSON.parse(options.body).properties.token;
    return Response.json(
      { detail: `Rejected ${sentToken} private-response`, token: 'private-response-token' },
      { status: 401 },
    );
  });
  await assert.rejects(testAgent(lines).start(), { statusCode: 401 });
  const failed = lines.find((line) => line.event === 'agent.start_failed');
  assert.equal(failed.upstreamStatus, 401);
  assert.ok(failed.durationMs >= 0);
  assert.ok(sentToken);
  assert(!JSON.stringify(lines).includes('private-'));
  assert(!JSON.stringify(lines).includes(sentToken));
});

test('a successful response without an agent ID reports the status and failure reason', async (t) => {
  const lines = [];
  t.mock.method(globalThis, 'fetch', async () => Response.json({ detail: 'private-response' }));
  await assert.rejects(testAgent(lines).start(), /agent ID/);
  const failed = lines.find((line) => line.event === 'agent.start_failed');
  assert.equal(failed.upstreamStatus, 200);
  assert.equal(failed.errorSummary, 'Cloud response has no agent ID.');
  assert(!JSON.stringify(lines).includes('private-response'));
});

test('transport errors keep the native cause when available without logging the message', () => {
  const error = new TypeError('fetch failed: private-message', {
    cause: { code: 'UND_ERR_CONNECT_TIMEOUT' },
  });
  const info = errorInfo(error);
  assert.equal(info.causeCode, 'UND_ERR_CONNECT_TIMEOUT');
  assert.equal(info.upstreamStatus, undefined);
  assert.match(info.errorSummary, /before an HTTP response/);
  assert(!JSON.stringify(info).includes('private-message'));
});
