import assert from 'node:assert/strict';
import test from 'node:test';
import { captureInkPhoto } from '../examples/agent/pages/call/photo.js';

function useWindow(t) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { value: { btoa }, configurable: true });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else delete globalThis.window;
  });
}

test('the native scanner path uses high quality and validates the WebP container', async (t) => {
  useWindow(t);
  const valid = Buffer.from(
    'UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoCAAIAAUAmJaQAA3AA/vz0AAA=',
    'base64',
  );
  let data = new Uint8Array(valid);
  const wx = {
    media: {
      createCameraContext: () => ({
        takePhoto(options) {
          assert.deepEqual(options, { quality: 'high', enableSystemPreview: false });
          return { data, mimeType: 'image/webp' };
        },
      }),
    },
  };
  const signal = new AbortController().signal;
  const photo = await captureInkPhoto(wx, signal);
  assert.deepEqual(Buffer.from(photo.bytes), valid);
  assert.equal(photo.mimeType, 'image/webp');
  for (const corrupt of [0, 4, 8, 12]) {
    data = new Uint8Array(valid);
    data[corrupt] ^= 42;
    await assert.rejects(captureInkPhoto(wx, signal), {
      code: 'PHOTO_UNSUPPORTED',
      message: 'Unsupported photo format.',
    });
  }
  data = new Uint8Array(8 * 1024 * 1024 + 1);
  await assert.rejects(captureInkPhoto(wx, signal), {
    code: 'PHOTO_TOO_LARGE',
    message: 'Photo too large. Try again.',
  });
  await assert.rejects(captureInkPhoto({ media: {} }, signal), {
    code: 'CAMERA_UNAVAILABLE',
    message: 'Rokid camera unavailable.',
  });
});
