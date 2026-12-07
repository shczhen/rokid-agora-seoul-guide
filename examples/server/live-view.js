import { ServiceError } from './errors.js';
import { maxFrameBytes, validatePhoto } from './photo-format.js';

export const liveViewTool = {
  name: 'inspectLiveView',
  description:
    'Inspect the newest view shared from the wearer’s glasses. Call for each question about what is visible now, including follow-ups when the scene changes. Pass the visual question only. If no fresh view is available, ask the wearer to enable Live view or show the subject again.',
  parameters: {
    type: 'object',
    properties: { question: { type: 'string', maxLength: 500 } },
    required: ['question'],
    additionalProperties: false,
  },
};

const noView = {
  ok: false,
  error:
    'No fresh camera view is available. Ask the wearer to turn on Live view and face the subject.',
};
const couldNotInspect = {
  ok: false,
  error: 'I could not inspect the current view. Please face the subject and ask again.',
};

export function createLiveView({
  inspectFrame,
  now = Date.now,
  maxAgeMs = 12000,
  timeoutMs = 7500,
}) {
  let epoch = 0;
  let sequence = 0;
  let frame;
  let expiry;
  let lastInspection;
  let observationExpiry;
  let pending;
  let lastInspectionAt = -Infinity;
  const seen = new Map();

  function discard() {
    clearTimeout(expiry);
    clearTimeout(observationExpiry);
    frame = undefined;
    lastInspection = undefined;
    pending?.abort();
    pending = undefined;
  }

  return {
    update(body) {
      if (!body || typeof body !== 'object' || Array.isArray(body))
        throw new ServiceError(400, 'INVALID_VIEW');
      const nextEpoch = body.epoch;
      const nextSequence = body.sequence;
      const hasFrame = nextSequence > 0;
      if (
        !Number.isSafeInteger(nextEpoch) ||
        nextEpoch < 1 ||
        !Number.isSafeInteger(nextSequence) ||
        nextSequence < 0 ||
        Object.keys(body).some((key) => !['epoch', 'sequence', 'image'].includes(key)) ||
        Object.hasOwn(body, 'image') !== hasFrame
      )
        throw new ServiceError(400, 'INVALID_VIEW');
      if (
        nextEpoch < epoch ||
        (nextEpoch === epoch && nextSequence > 0 && (sequence === 0 || nextSequence <= sequence))
      )
        throw new ServiceError(409, 'STALE_VIEW');
      if (nextSequence === 0) {
        discard();
      } else {
        if (frame && now() - frame.receivedAt < 350) throw new ServiceError(429, 'VIEW_RATE_LIMIT');
        const { mimeType } = validatePhoto(body.image, maxFrameBytes);
        if (nextEpoch !== epoch) discard();
        clearTimeout(expiry);
        frame = { image: body.image, mimeType, receivedAt: now() };
        expiry = setTimeout(discard, maxAgeMs);
        expiry.unref();
      }
      epoch = nextEpoch;
      sequence = nextSequence;
      return { accepted: true, epoch, sequence };
    },

    async inspect(id, question) {
      if (seen.has(id)) {
        if (question !== seen.get(id)) throw new ServiceError(409, 'TOOL_CALL_ID_CONFLICT');
        return lastInspection?.id === id && now() - lastInspection.receivedAt < maxAgeMs
          ? lastInspection.promise
          : noView;
      }
      if (!frame || now() - frame.receivedAt >= maxAgeMs) return noView;
      if (!question.trim())
        return { ok: false, error: 'Ask a specific question about the current view.' };
      if (pending || now() - lastInspectionAt < 1000 || seen.size >= 256)
        return { ok: false, error: 'The camera reader is busy. Please ask again shortly.' };
      seen.set(id, question);
      const controller = new AbortController();
      const capturedAt = frame.receivedAt;
      pending = controller;
      lastInspectionAt = now();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      // Release the callback promptly when sharing stops, even if the provider is slow.
      const cancelled = new Promise((resolve) => {
        controller.signal.addEventListener('abort', () => resolve(couldNotInspect), { once: true });
      });
      const input = { ...frame, question, signal: controller.signal };
      const inspection = Promise.resolve()
        .then(() => {
          if (!controller.signal.aborted) return inspectFrame(input);
        })
        .then((evidence) => {
          if (controller.signal.aborted || now() - capturedAt >= maxAgeMs) return noView;
          if (typeof evidence !== 'string' || !evidence.trim()) return couldNotInspect;
          return { ok: true, result: evidence.trim().slice(0, 3000) };
        })
        .catch(() => couldNotInspect);
      const promise = Promise.race([cancelled, inspection]).finally(() => {
        clearTimeout(timeout);
        if (pending === controller) pending = undefined;
      });
      lastInspection = { id, receivedAt: capturedAt, promise };
      clearTimeout(observationExpiry);
      observationExpiry = setTimeout(
        () => {
          lastInspection = undefined;
        },
        Math.max(0, capturedAt + maxAgeMs - now()),
      );
      observationExpiry.unref();
      return promise;
    },

    close: discard,
  };
}
