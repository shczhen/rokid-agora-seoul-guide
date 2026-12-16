import { AgoraVoiceError, acquire, checkSignal, positiveMilliseconds } from './errors.js';
import { transcriptSnapshot } from './transcripts.js';

const LIMIT = 64 * 1024;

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

  async function request(path, { signal, body } = {}) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const timer = setTimeout(abort, deadline);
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
    async createSession({ signal, tools } = {}) {
      const reservation = await request('', {
        signal,
        ...(tools?.length ? { body: { tools } } : {}),
      });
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
    /** Walking route from a coordinate to a named place, with data for the map component. */
    async findRoute({ sessionId, origin, destination, signal }) {
      const route = await request(path(sessionId, 'route'), {
        body: { origin, destination },
        signal,
      });
      if (!Array.isArray(route?.points) || !Number.isFinite(route.distanceMeters))
        throw new AgoraVoiceError('BACKEND', 'The backend returned an invalid route.');
      return route;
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
  });
}
