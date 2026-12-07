const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

// Chunk on Base64 triplet boundaries. Avoid spreading a full camera photo onto Ink's stack.
function encodePhoto(bytes) {
  const parts = [];
  for (let i = 0; i < bytes.length; i += 3072) {
    parts.push(window.btoa(String.fromCharCode(...bytes.subarray(i, i + 3072))));
  }
  return parts.join('');
}

export function validatePhoto(bytes) {
  if (!bytes.length) throw new Error('Camera returned an empty photo.');
  if (bytes.length > MAX_PHOTO_BYTES) throw new Error('Photo too large. Try again.');
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every(
    (value, i) => bytes[i] === value,
  );
  const tag = (start) => String.fromCharCode(...bytes.subarray(start, start + 4));
  const webp =
    bytes.length >= 20 &&
    tag(0) === 'RIFF' &&
    tag(8) === 'WEBP' &&
    ['VP8 ', 'VP8L', 'VP8X'].includes(tag(12)) &&
    new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true) ===
      bytes.length - 8;
  if (!jpeg && !png && !webp) throw new Error('Unsupported photo format.');
  return encodePhoto(bytes);
}

// The page mounts the native camera preview before the wearer confirms the shutter.
export async function captureInkPhoto(wx, signal) {
  if (signal.aborted) throw new Error('Photo cancelled.');
  const camera = wx.media?.createCameraContext?.();
  if (!camera?.takePhoto) throw new Error('Rokid camera unavailable.');
  const photo = await camera.takePhoto({ quality: 'high', enableSystemPreview: false });
  if (signal.aborted) throw new Error('Photo cancelled.');
  const data = photo?.data;
  const bytes = ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data);
  return validatePhoto(bytes);
}

export async function capturePhoto(signal) {
  if (!navigator.mediaDevices?.getUserMedia || typeof ImageCapture !== 'function') {
    throw new Error('Camera unavailable on this device.');
  }
  let camera;
  function release() {
    for (const track of camera?.getTracks() || []) track.stop();
    camera = null;
  }
  signal.addEventListener('abort', release, { once: true });
  try {
    camera = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    if (signal.aborted) throw new Error('Photo cancelled.');
    const [track] = camera.getVideoTracks();
    if (!track) throw new Error('Camera unavailable on this device.');
    const blob = await new ImageCapture(track).takePhoto({
      mode: 'default',
      quality: 'normal',
      enableSystemPreview: true,
    });
    release();
    if (signal.aborted) throw new Error('Photo cancelled.');
    if (!blob?.size) throw new Error('Camera returned an empty photo.');
    if (blob.size > MAX_PHOTO_BYTES) throw new Error('Photo too large. Try again.');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (signal.aborted) throw new Error('Photo cancelled.');
    return validatePhoto(bytes);
  } finally {
    signal.removeEventListener('abort', release);
    release();
  }
}
