import { AgoraVoiceError, acquire, checkSignal, positiveMilliseconds } from './errors.js';
import { transcriptSnapshot } from './transcripts.js';

const LIMIT = 64 * 1024;
const unsupportedCaptionOption = Symbol('unsupportedCaptionOption');
const darkPhoto = Symbol('darkPhoto');
const captionStatuses = new Set(['connecting', 'connected', 'disconnected', 'failed']);

/** Read a small control response with a cap before accumulating body chunks. */
async function readJSON(response, signal) {
  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length > LIMIT) {
    await response.body?.cancel();
    throw new Error('Response too large.');
  }
  if (!response.body) throw new Error('Missing response.');
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await acquire(reader.read(), signal);
      if (done) break;
      total += value.byteLength;
      if (total > LIMIT) throw new Error('Response too large.');
      chunks.push(value);
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

/** Connect to the reference business backend, or implement the same adapter methods yourself. */
export function createHttpVoiceBackend({
  baseURL,
  authorization,
  timeout,
  allowPrivateHttp = false,
  fetch: fetcher = globalThis.fetch,
} = {}) {
  const url = new URL(baseURL);
  const octets = url.hostname.split('.').map(Number);
  const privateIPv4 =
    octets.length === 4 &&
    octets.every((part) => Number.isInteger(part) && part >= 0 && part <= 255) &&
    (octets[0] === 10 ||
      (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
      (octets[0] === 192 && octets[1] === 168));
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== 'https:' &&
      !(
        url.protocol === 'http:' &&
        (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
          (allowPrivateHttp === true && privateIPv4))
      ))
  ) {
    throw new TypeError(
      'Backend URL must use HTTPS (private HTTP requires allowPrivateHttp for LAN development).',
    );
  }
  if (typeof fetcher !== 'function') throw new TypeError('fetch is required.');
  if (typeof authorization !== 'string' && typeof authorization !== 'function') {
    throw new TypeError('Provide the business backend authorization value or callback.');
  }
  const deadline = positiveMilliseconds(timeout, 15_000, 'timeout');
  const root = url.href.replace(/\/$/, '');

  async function request(
    path,
    {
      signal,
      body,
      negotiatingCaptions = false,
      checkPhotoDark = false,
      timeoutMs = deadline,
    } = {},
  ) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const timer = setTimeout(abort, timeoutMs);
    try {
      checkSignal(controller.signal);
      const auth = await acquire(
        typeof authorization === 'function' ? authorization() : authorization,
        controller.signal,
      );
      checkSignal(controller.signal);
      if (typeof auth !== 'string' || !auth.trim() || /[\r\n]/.test(auth))
        throw new Error('Invalid authorization.');
      const response = await acquire(
        fetcher(`${root}/voice/sessions${path}`, {
          method: 'POST',
          headers: {
            Authorization: auth,
            Accept: 'application/json',
            ...(body ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
          redirect: 'error',
          credentials: 'omit',
          cache: 'no-store',
          signal: controller.signal,
        }),
        controller.signal,
        undefined,
        (late) => late.body?.cancel(),
      );
      if (!response.ok) {
        if (checkPhotoDark && response.status === 422) {
          const reason = await readJSON(response, controller.signal);
          if (reason?.error === 'PHOTO_DARK') return darkPhoto;
          throw new Error('Backend rejected the photo.');
        }
        // Legacy servers reject unknown options before allocating a reservation.
        if (negotiatingCaptions && response.status === 400) {
          const reason = await readJSON(response, controller.signal);
          if (reason?.error === 'INVALID_SESSION_OPTIONS') return unsupportedCaptionOption;
          throw new Error('Backend rejected the reservation.');
        }
        void response.body?.cancel().catch(() => {});
        throw new Error('Backend rejected the request.');
      }
      return await readJSON(response, controller.signal);
    } catch {
      throw new AgoraVoiceError(
        signal?.aborted ? 'ABORTED' : 'BACKEND',
        signal?.aborted ? 'The voice session was cancelled.' : 'The voice backend request failed.',
      );
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      controller.abort();
    }
  }

  function path(id, operation) {
    if (typeof id !== 'string' || !id || id.length > 256)
      throw new TypeError('Invalid session ID.');
    return `/${encodeURIComponent(id)}/${operation}`;
  }

  return Object.freeze({
    async createSession({ signal, tools, captionMode } = {}) {
      const body = tools?.length ? { tools } : undefined;
      let reservation;
      if (captionMode === 'relay') {
        reservation = await request('', {
          signal,
          body: { ...body, captionMode },
          negotiatingCaptions: true,
        });
      }
      if (captionMode !== 'relay' || reservation === unsupportedCaptionOption) {
        reservation = await request('', { signal, body });
      }
      if (
        typeof reservation?.id !== 'string' ||
        !reservation.id ||
        !reservation.whip ||
        typeof reservation.whip.token !== 'string' ||
        !Number.isFinite(reservation.whip.tokenExpiresAt)
      ) {
        throw new AgoraVoiceError('BACKEND', 'The backend returned an invalid voice session.');
      }
      const { id, whip } = reservation;
      let initialRtmToken = reservation.rtm?.token;
      const initialRtmExpiry = reservation.rtm?.tokenExpiresAt;
      let token = whip.token;
      let expiresAt = whip.tokenExpiresAt;
      let refreshing;
      return {
        id,
        ...(captionMode === 'relay'
          ? { captionMode: reservation.captionMode === 'relay' ? 'relay' : 'unavailable' }
          : {}),
        ...(reservation.visionMode === undefined
          ? {}
          : { visionMode: reservation.visionMode === 'live' ? 'live' : 'voice-only' }),
        lease: reservation.lease,
        tools: reservation.tools === true,
        ...(reservation.rtm
          ? {
              rtm: {
                ...reservation.rtm,
                token: async ({ signal }) => {
                  if (initialRtmToken && Date.now() < initialRtmExpiry - 10_000) {
                    const token = initialRtmToken;
                    initialRtmToken = null;
                    return token;
                  }
                  initialRtmToken = null;
                  const result = await request(path(id, 'rtm-token'), { signal });
                  if (typeof result.token !== 'string' || !Number.isFinite(result.tokenExpiresAt))
                    throw new AgoraVoiceError(
                      'BACKEND',
                      'The backend returned an invalid RTM token.',
                    );
                  return result.token;
                },
              },
            }
          : {}),
        whip: {
          ...whip,
          token: async () => {
            if (Date.now() < expiresAt - 10_000) return token;
            if (!refreshing) {
              refreshing = request(path(id, 'token'))
                .then((next) => {
                  if (typeof next.token !== 'string' || !Number.isFinite(next.tokenExpiresAt)) {
                    throw new AgoraVoiceError(
                      'BACKEND',
                      'The backend returned an invalid voice token.',
                    );
                  }
                  token = next.token;
                  expiresAt = next.tokenExpiresAt;
                  return token;
                })
                .finally(() => {
                  refreshing = null;
                });
            }
            return refreshing;
          },
        },
      };
    },
    async startAgent({ sessionId, signal }) {
      const result = await request(path(sessionId, 'start'), { signal });
      if (result?.agent !== 'running')
        throw new AgoraVoiceError('BACKEND', 'The backend did not acknowledge agent startup.');
      return result;
    },
    async stopSession({ sessionId, signal }) {
      const result = await request(path(sessionId, 'stop'), { signal });
      if (result?.stopped !== true)
        throw new AgoraVoiceError('BACKEND', 'The backend did not acknowledge agent cleanup.');
      return result;
    },
    renewSession({ sessionId, signal }) {
      return request(path(sessionId, 'renew'), { signal });
    },
    nextToolCall({ sessionId, signal }) {
      return request(path(sessionId, 'tools/next'), { signal });
    },
    async submitToolResult({ sessionId, signal, ...result }) {
      const reply = await request(path(sessionId, 'tools/result'), { signal, body: result });
      if (reply?.accepted !== true)
        throw new AgoraVoiceError('TOOLS', 'The backend did not acknowledge the tool result.');
      return reply;
    },
    async getTranscripts({ sessionId, signal }) {
      const result = await request(path(sessionId, 'transcripts'), { signal });
      return transcriptSnapshot(result.transcripts);
    },
    async updateView({ sessionId, epoch, sequence, image, signal }) {
      if (
        !Number.isSafeInteger(epoch) ||
        epoch < 1 ||
        !Number.isSafeInteger(sequence) ||
        sequence < 0
      )
        throw new TypeError('Invalid camera frame sequence.');
      if (sequence === 0 ? image !== undefined : typeof image !== 'string' || !image.length)
        throw new TypeError('Provide an image for each camera frame and omit it when closing.');
      const result = await request(path(sessionId, 'view'), {
        body: { epoch, sequence, image },
        signal,
      });
      if (result?.accepted !== true || result.epoch !== epoch || result.sequence !== sequence)
        throw new AgoraVoiceError('BACKEND', 'The backend did not acknowledge this camera update.');
      return result;
    },
    async sendPhoto({ sessionId, image, signal, capturePhase }) {
      if (
        capturePhase !== undefined &&
        !['before-call', 'during-call', 'ink-camera'].includes(capturePhase)
      )
        throw new TypeError('Invalid photo capture phase.');
      const checkPhotoDark = capturePhase === 'ink-camera';
      const photoTrial = checkPhotoDark ? '1.0.10/ink-camera' : `1.0.9/${capturePhase}`;
      const result = await request(path(sessionId, 'photo'), {
        body: capturePhase === undefined ? { image } : { image, photoTrial },
        checkPhotoDark,
        signal,
        timeoutMs: Math.max(deadline, 30_000),
      });
      if (result === darkPhoto) throw new AgoraVoiceError('PHOTO_DARK', 'The photo is too dark.');
      if (result?.received !== true)
        throw new AgoraVoiceError('BACKEND', 'The agent did not acknowledge the photo.');
      return { received: true };
    },
    async getCaptions({ sessionId, after, signal }) {
      if (!Number.isSafeInteger(after) || after < 0)
        throw new TypeError('Invalid caption revision.');
      const result = await request(path(sessionId, `captions?after=${after}`), { signal });
      if (
        !Number.isSafeInteger(result?.revision) ||
        result.revision < after ||
        !captionStatuses.has(result.status)
      ) {
        throw new AgoraVoiceError('TRANSCRIPTS', 'Invalid live caption response.');
      }
      return {
        revision: result.revision,
        status: result.status,
        messages: transcriptSnapshot(result.messages),
      };
    },
  });
}
