import assert from 'node:assert/strict';
import test from 'node:test';
import { streamLiveView } from '../examples/agent/pages/call/live-view.js';

const turn = () => new Promise(setImmediate);
const jpeg = { data: Uint8Array.of(255, 216, 255, 16).buffer, mimeType: 'image/jpeg' };

function replace(t, object, key, value) {
  const saved = Object.getOwnPropertyDescriptor(object, key);
  Object.defineProperty(object, key, { configurable: true, value });
  t.after(() => (saved ? Object.defineProperty(object, key, saved) : delete object[key]));
}

test('the mounted Rokid camera warms up once, sends one fresh frame at a time and drops late captures', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  replace(t, globalThis, 'window', { btoa });
  const captures = [];
  const takePhoto = (settings) => {
    assert.deepEqual(settings, { quality: 'low', enableSystemPreview: false });
    const capture = Promise.withResolvers();
    captures.push(capture);
    return capture.promise;
  };
  const ack = Promise.withResolvers();
  const uploads = [];
  const controller = new AbortController();
  const received = t.mock.fn();
  const streaming = streamLiveView({
    wx: { media: { createCameraContext: () => ({ takePhoto }) } },
    signal: controller.signal,
    onWebCamera: () => assert.fail('Native camera should own capture'),
    onReceived: received,
    send: async (sequence, image) => {
      uploads.push([sequence, Buffer.from(image, 'base64')]);
      await ack.promise;
    },
  });
  t.mock.timers.tick(699);
  await turn();
  assert.equal(captures.length, 0);
  t.mock.timers.tick(1);
  await turn();
  captures[0].resolve(jpeg);
  await turn();
  assert.deepEqual(uploads, [[1, Buffer.from(jpeg.data)]]);
  t.mock.timers.tick(10000);
  await turn();
  assert.equal(captures.length, 1);
  assert.equal(received.mock.callCount(), 0);
  ack.resolve();
  await turn();
  assert.equal(received.mock.callCount(), 1);
  t.mock.timers.tick(2000);
  await turn();
  captures[1].resolve(jpeg);
  await turn();
  assert.deepEqual(
    uploads.map(([sequence]) => sequence),
    [1, 2],
  );
  t.mock.timers.tick(2000);
  await turn();
  controller.abort();
  captures[2].resolve(jpeg);
  await streaming;
  assert.equal(uploads.length, 2);
  assert.equal(received.mock.callCount(), 2);
});

test('an oversized native image cannot be uploaded above the frame limit', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const streaming = streamLiveView({
    wx: {
      media: {
        createCameraContext: () => ({
          takePhoto: () => ({ data: new ArrayBuffer(1024 * 1024 + 1), mimeType: 'image/jpeg' }),
        }),
      },
    },
    signal: new AbortController().signal,
    send: () => assert.fail(),
  });
  const check = assert.rejects(streaming, /frame is too large/);
  t.mock.timers.tick(700);
  await check;
});

test('stopping during fallback camera acquisition releases even a late track', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const acquired = Promise.withResolvers();
  replace(t, navigator, 'mediaDevices', {
    getUserMedia: (constraints) => {
      assert.equal(constraints.audio, false);
      return acquired.promise;
    },
  });
  replace(t, globalThis, 'ImageCapture', class {});
  const controller = new AbortController();
  const onWebCamera = t.mock.fn();
  const streaming = streamLiveView({
    wx: {},
    signal: controller.signal,
    onWebCamera,
    send: () => assert.fail(),
  });
  t.mock.timers.tick(700);
  await turn();
  assert.equal(onWebCamera.mock.callCount(), 1);
  controller.abort();
  const stop = t.mock.fn();
  acquired.resolve({ getTracks: () => [{ stop }] });
  await streaming;
  assert.equal(stop.mock.callCount(), 1);
});
