import { copy } from './copy.js';

function photoError(code) {
  return Object.assign(new Error(copy.photo.errors[code]), { code });
}

const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

// Chunk on Base64 triplet boundaries. Avoid spreading a full camera photo onto Ink's stack.
function encodePhoto(bytes) {
  const parts = [];
  for (let i = 0; i < bytes.length; i += 3072) {
    parts.push(window.btoa(String.fromCharCode(...bytes.subarray(i, i + 3072))));
  }
  return parts.join('');
}

/** Check the container, then return the bytes as base64. */
export function validatePhoto(bytes) {
  checkPhoto(bytes);
  return encodePhoto(bytes);
}

function checkPhoto(bytes) {
  if (!bytes.length) throw new Error('Camera returned an empty photo.');
  if (bytes.length > MAX_PHOTO_BYTES) throw photoError('PHOTO_TOO_LARGE');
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
  if (!jpeg && !png && !webp) throw photoError('PHOTO_UNSUPPORTED');
}

// One Signaling user message holds 32 KiB, so the base64 JPEG must stay under 31 KiB of text.
const SIGNALING_JPEG_BYTES = Math.floor((31 * 1024 * 3) / 4);
// Prefer resolution over JPEG quality: small text on a sign needs the pixels.
const SIGNALING_SIZES = [
  [800, 0.4],
  [640, 0.5],
  [640, 0.35],
  [480, 0.5],
  [480, 0.35],
  [320, 0.5],
];

function draw(bitmap, edge) {
  const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
  const canvas = new Canvas(
    Math.max(1, Math.round(bitmap.width * scale)),
    Math.max(1, Math.round(bitmap.height * scale)),
  );
  const context = canvas.getContext('2d');
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return { canvas, context };
}

// The glasses camera sometimes returns an almost black frame (mean 1 of 255).
// A dark sign with a few bright characters is a real photo and must pass.
function isDark(bitmap) {
  const { canvas, context } = draw(bitmap, 320);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  let sum = 0;
  let bright = 0;
  for (let offset = 0; offset < data.length; offset += 4) {
    const luma = 0.2126 * data[offset] + 0.7152 * data[offset + 1] + 0.0722 * data[offset + 2];
    sum += luma;
    if (luma >= 32 && ++bright >= 8) return false;
  }
  return sum / (data.length / 4) <= 2;
}

/** Shrink a camera photo on the glasses to one base64 JPEG that fits a Signaling message. */
export async function encodeForSignaling({ bytes, mimeType }) {
  if (
    typeof createImageBitmap !== 'function' ||
    typeof Canvas !== 'function' ||
    typeof Canvas.prototype.convertToBlob !== 'function'
  )
    throw photoError('SYSTEM_TOO_OLD');
  const bitmap = await createImageBitmap(new Blob([bytes], { type: mimeType }));
  try {
    let dark = false;
    try {
      dark = isDark(bitmap);
    } catch {
      // A frame that cannot be measured is not known to be dark.
    }
    if (dark) throw photoError('PHOTO_DARK');
    for (const [edge, quality] of SIGNALING_SIZES) {
      const blob = await draw(bitmap, edge).canvas.convertToBlob({ type: 'image/jpeg', quality });
      if (blob.type === 'image/jpeg' && blob.size <= SIGNALING_JPEG_BYTES)
        return encodePhoto(new Uint8Array(await blob.arrayBuffer()));
    }
    throw photoError('PHOTO_TOO_LARGE');
  } finally {
    bitmap.close();
  }
}

// The page mounts the native camera preview before the wearer confirms the shutter.
export async function captureInkPhoto(wx, signal) {
  if (signal.aborted) throw new Error(copy.photo.cancelled);
  const camera = wx.media?.createCameraContext?.();
  if (!camera?.takePhoto) throw photoError('CAMERA_UNAVAILABLE');
  const photo = await camera.takePhoto({ quality: 'high', enableSystemPreview: false });
  if (signal.aborted) throw new Error(copy.photo.cancelled);
  const data = photo?.data;
  const bytes = ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data);
  checkPhoto(bytes);
  return { bytes, mimeType: photo.mimeType || 'image/jpeg' };
}
