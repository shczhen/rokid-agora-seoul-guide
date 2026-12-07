import { ServiceError } from './errors.js';

function photoMimeType(bytes) {
  if (bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return 'image/jpeg';
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return 'image/png';
  if (
    bytes.length >= 20 &&
    bytes.toString('latin1', 0, 4) === 'RIFF' &&
    bytes.readUInt32LE(4) === bytes.length - 8 &&
    bytes.toString('latin1', 8, 12) === 'WEBP' &&
    ['VP8 ', 'VP8L', 'VP8X'].includes(bytes.toString('latin1', 12, 16))
  ) {
    const chunkSize = bytes.readUInt32LE(16);
    if (chunkSize > 0 && chunkSize + (chunkSize % 2) <= bytes.length - 20) return 'image/webp';
  }
  return null;
}

export const maxPhotoBytes = 8 * 1024 * 1024;

export const maxFrameBytes = 1024 * 1024;

export function validatePhoto(image, limit = maxPhotoBytes) {
  if (typeof image !== 'string' || !image || image.length % 4 !== 0)
    throw new ServiceError(400, 'INVALID_PHOTO');
  if (image.length > Math.ceil(limit / 3) * 4) throw new ServiceError(413, 'BODY_TOO_LARGE');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(image)) throw new ServiceError(400, 'INVALID_PHOTO');
  const buf = Buffer.from(image, 'base64');
  if (buf.length > limit) throw new ServiceError(413, 'BODY_TOO_LARGE');
  const mimeType = photoMimeType(buf);
  if (!mimeType) throw new ServiceError(400, 'INVALID_PHOTO');
  return { mimeType, bytes: buf.length };
}
