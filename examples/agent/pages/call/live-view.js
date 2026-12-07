import { validatePhoto } from './photo.js';

const MAX_FRAME_BYTES = 1024 * 1024;
const MAX_EDGE = 768;

function delay(ms, signal) {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

async function encodeBitmap(bitmap) {
  try {
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = new Canvas(
      Math.max(1, Math.round(bitmap.width * scale)),
      Math.max(1, Math.round(bitmap.height * scale)),
    );
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.7 });
  } finally {
    bitmap.close();
  }
}

async function frameImage(blob) {
  if (
    blob.size > MAX_FRAME_BYTES &&
    blob.size <= 8 * MAX_FRAME_BYTES &&
    typeof createImageBitmap === 'function' &&
    typeof Canvas === 'function' &&
    typeof Canvas.prototype.convertToBlob === 'function'
  ) {
    blob = await encodeBitmap(await createImageBitmap(blob));
  }
  if (blob.size > MAX_FRAME_BYTES) throw new Error('Camera frame is too large.');
  return validatePhoto(new Uint8Array(await blob.arrayBuffer()));
}

// Keep the native camera mounted while sharing. Read a fresh frame only after the
// previous upload finishes. No microphone is opened by the camera path.
export async function streamLiveView({ wx, signal, onWebCamera, send, onReceived }) {
  let stream;
  const release = () => {
    for (const track of stream?.getTracks() || []) track.stop();
    stream = null;
  };
  signal.addEventListener('abort', release, { once: true });
  try {
    await delay(700, signal);
    if (signal.aborted) return;
    const camera = wx?.media?.createCameraContext?.();
    const settings = { quality: 'low', enableSystemPreview: false };
    let readFrame;
    if (camera?.takePhoto) {
      readFrame = async () => {
        const photo = await camera.takePhoto(settings);
        return new Blob([photo.data], { type: photo.mimeType });
      };
    } else {
      onWebCamera();
      if (!globalThis.navigator?.mediaDevices?.getUserMedia || typeof ImageCapture !== 'function')
        throw new Error('Live camera unavailable.');
      stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      if (signal.aborted) return;
      const track = stream.getVideoTracks()[0];
      if (!track) throw new Error('Live camera unavailable.');
      const capture = new ImageCapture(track);
      readFrame =
        typeof capture.grabFrame === 'function' &&
        typeof Canvas === 'function' &&
        typeof Canvas.prototype.convertToBlob === 'function'
          ? async () => encodeBitmap(await capture.grabFrame())
          : () => capture.takePhoto(settings);
    }

    let sequence = 0;
    while (!signal.aborted) {
      const blob = await readFrame();
      if (signal.aborted) return;
      const image = await frameImage(blob);
      if (signal.aborted) return;
      await send(++sequence, image);
      if (signal.aborted) return;
      onReceived();
      await delay(2000, signal);
    }
  } finally {
    signal.removeEventListener('abort', release);
    release();
  }
}
