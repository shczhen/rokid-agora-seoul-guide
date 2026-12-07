import assert from 'node:assert/strict';
import test from 'node:test';
import { createHttpVoiceBackend } from '../src/http-backend.js';

function adapter(fetcher) {
  return createHttpVoiceBackend({
    baseURL: 'https://guide.example',
    authorization: 'Bearer test',
    fetch: fetcher,
  });
}

test('camera capabilities are per reservation and unknown modes fall back to voice', async () => {
  for (const [provided, expected] of [
    [undefined, undefined],
    ['live', 'live'],
    ['voice-only', 'voice-only'],
    ['unknown', 'voice-only'],
  ]) {
    const backend = adapter(() =>
      Response.json({
        id: 'this-call',
        whip: { token: 'local', tokenExpiresAt: Date.now() + 60000 },
        visionMode: provided,
      }),
    );
    assert.equal((await backend.createSession()).visionMode, expected);
  }
});

test('frame uploads and camera-off require a matching acknowledgement', async () => {
  const calls = [];
  const backend = adapter((url, { body }) => {
    const { epoch, sequence } = JSON.parse(body);
    calls.push([url, JSON.parse(body)]);
    return Response.json({ accepted: true, epoch, sequence });
  });
  await backend.updateView({ sessionId: 'test', epoch: 1, sequence: 1, image: 'encoded' });
  await backend.updateView({ sessionId: 'test', epoch: 1, sequence: 0 });
  assert.deepEqual(calls, [
    ['https://guide.example/voice/sessions/test/view', { epoch: 1, sequence: 1, image: 'encoded' }],
    ['https://guide.example/voice/sessions/test/view', { epoch: 1, sequence: 0 }],
  ]);
  const wrong = adapter(() => Response.json({ accepted: true, epoch: 3, sequence: 2 }));
  await assert.rejects(
    wrong.updateView({ sessionId: 'test', epoch: 2, sequence: 2, image: 'encoded' }),
    { code: 'BACKEND' },
  );
  const unused = adapter(() => assert.fail('invalid frame reached the server'));
  for (const update of [
    { epoch: 1, sequence: 1 },
    { epoch: 1, sequence: 0, image: 'encoded' },
    { epoch: 0, sequence: 0 },
  ]) {
    await assert.rejects(unused.updateView({ sessionId: 'test', ...update }), TypeError);
  }
});
