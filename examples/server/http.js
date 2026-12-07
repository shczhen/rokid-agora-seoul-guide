import { randomUUID, timingSafeEqual } from 'node:crypto';
import { ServiceError } from './sessions.js';
import { maxFrameBytes, maxPhotoBytes } from './photo-format.js';
import { errorInfo } from './logging.js';

/** Bound request bodies before buffering, including requests using chunked transfer. */
function readBody(request, maxBytes = 64 * 1024, timeout = 5000) {
  if (Number(request.headers['content-length'] ?? 0) > maxBytes)
    return Promise.reject(new ServiceError(413, 'BODY_TOO_LARGE'));
  if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] ?? ''))
    return Promise.reject(new ServiceError(415, 'JSON_REQUIRED'));
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    const timer = setTimeout(() => finish(new ServiceError(408, 'BODY_TIMEOUT')), timeout);
    const aborted = () => finish(new ServiceError(400, 'BODY_ABORTED'));
    const data = (chunk) => {
      size += chunk.length;
      if (size > maxBytes) finish(new ServiceError(413, 'BODY_TOO_LARGE'));
      else chunks.push(chunk);
    };
    const end = () => {
      try {
        finish(null, JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        finish(new ServiceError(400, 'INVALID_JSON'));
      }
    };
    function finish(error, value) {
      clearTimeout(timer);
      request.removeListener('data', data);
      request.removeListener('end', end);
      request.removeListener('error', aborted);
      request.removeListener('aborted', aborted);
      if (error) {
        request.pause();
        reject(error);
      } else resolve(value);
    }
    request.on('data', data).once('end', end).once('error', aborted).once('aborted', aborted);
  });
}

async function waitForClient(response, action) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  response.once('close', abort);
  if (response.destroyed) abort();
  try {
    return await action(controller.signal);
  } finally {
    response.removeListener('close', abort);
  }
}

/** Demo authentication. Use an application authorizer returning a stable user ID in production. */
export function bearerAuthorizer(token) {
  if (typeof token !== 'string' || token.length < 24 || /\s/.test(token)) {
    throw new TypeError('BACKEND_API_TOKEN must have at least 24 non-whitespace characters.');
  }
  const expected = Buffer.from(`Bearer ${token}`);
  return (request) => {
    const actual = Buffer.from(request.headers.authorization ?? '');
    return actual.length === expected.length && timingSafeEqual(actual, expected)
      ? 'demo-user'
      : null;
  };
}

/** Client authentication and session-scoped cloud callback authentication are separate. */
export function createVoiceHandler({ service, authorize, allowedOrigins = [], log = () => {} }) {
  if (typeof authorize !== 'function')
    throw new TypeError('An application authorizer is required.');
  const origins = new Set(allowedOrigins);
  return async (request, response) => {
    const requestId = randomUUID();
    const startedAt = Date.now();
    let route = '(unmatched)';
    let responseError;
    response.once('finish', () => {
      log('http.response', {
        requestId,
        method: request.method,
        route,
        status: response.statusCode,
        durationMs: Date.now() - startedAt,
        ...(responseError ? { error: responseError } : {}),
      });
    });
    const reply = (status, body) => {
      if (!response.destroyed && !response.writableEnded) {
        response.writeHead(status, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        response.end(JSON.stringify(body));
      }
    };
    try {
      const origin = request.headers.origin;
      const url = new URL(request.url, 'http://server.invalid');
      const path = url.pathname;
      if (/^\/voice\/sessions(?:\/[\da-f-]{36}(?:\/[a-z-]+(?:\/[a-z-]+)?)?)?$/.test(path))
        route = path;
      log('http.request', {
        requestId,
        method: request.method,
        route,
        origin: !origin
          ? '(none)'
          : /^(?:https?:\/\/[^/?#@\s]{1,150}|null)$/.test(origin)
            ? origin
            : '(other)',
      });
      response.setHeader('Vary', 'Origin');
      if (origin && !origins.has(origin)) throw new ServiceError(403, 'ORIGIN_DENIED');
      if (origin) response.setHeader('Access-Control-Allow-Origin', origin);
      if (request.method === 'OPTIONS') {
        response.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
        response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
        response.writeHead(204);
        response.end();
        return;
      }
      if (request.method !== 'POST') throw new ServiceError(405, 'METHOD_NOT_ALLOWED');
      const toolRoute = /^\/voice\/sessions\/([\da-f-]{36})\/tools\/(invoke|next|result)$/.exec(
        path,
      );
      if (toolRoute?.[2] === 'invoke') {
        const relay = service.authorizeToolCall(toolRoute[1], request.headers.authorization);
        return reply(200, await relay.invoke(await readBody(request)));
      }
      const imageRoute = /^\/voice\/sessions\/([\da-f-]{36})\/(photo|view)$/.exec(path);
      const hasBody =
        request.headers['transfer-encoding'] || Number(request.headers['content-length'] ?? 0) > 0;
      if (hasBody && path !== '/voice/sessions' && toolRoute?.[2] !== 'result' && !imageRoute) {
        response.setHeader('Connection', 'close');
        throw new ServiceError(413, 'BODY_NOT_ALLOWED');
      }
      const owner = await authorize(request);
      if (typeof owner !== 'string' || !owner) throw new ServiceError(401, 'UNAUTHORIZED');
      if (imageRoute) {
        const limit = imageRoute[2] === 'view' ? maxFrameBytes : maxPhotoBytes;
        const body = await readBody(request, Math.ceil(limit / 3) * 4 + 128, 15000);
        if (imageRoute[2] === 'view')
          return reply(200, service.updateView(imageRoute[1], owner, body));
        if (
          typeof body?.image !== 'string' ||
          Object.keys(body).some((key) => key !== 'image' && key !== 'photoTrial')
        )
          throw new ServiceError(400, 'INVALID_PHOTO');
        return reply(
          200,
          await service.sendPhoto(imageRoute[1], owner, body.image, body.photoTrial),
        );
      }
      if (path === '/voice/sessions') {
        const body = hasBody ? await readBody(request) : {};
        if (
          !body ||
          typeof body !== 'object' ||
          Array.isArray(body) ||
          Object.keys(body).some((key) => key !== 'tools' && key !== 'captionMode') ||
          (Object.hasOwn(body, 'captionMode') && body.captionMode !== 'relay') ||
          (Object.hasOwn(body, 'tools') && !Array.isArray(body.tools)) ||
          (hasBody && !Object.keys(body).length)
        )
          throw new ServiceError(400, 'INVALID_SESSION_OPTIONS');
        return reply(201, await service.createSession(owner, body));
      }
      if (toolRoute) {
        if (toolRoute[2] === 'result')
          return reply(
            200,
            await service.submitToolResult(toolRoute[1], owner, await readBody(request)),
          );
        return reply(
          200,
          await waitForClient(response, (signal) =>
            service.nextToolCall(toolRoute[1], owner, signal),
          ),
        );
      }
      const match =
        /^\/voice\/sessions\/([\da-f-]{36})\/(start|stop|renew|token|rtm-token|transcripts|captions)$/.exec(
          path,
        );
      if (!match) throw new ServiceError(404, 'NOT_FOUND');
      if (match[2] === 'captions') {
        const values = url.searchParams.getAll('after');
        if (values.length !== 1 || !/^\d{1,16}$/.test(values[0]))
          throw new ServiceError(400, 'INVALID_CAPTION_REVISION');
        return reply(
          200,
          await waitForClient(response, (signal) =>
            service.getLiveCaptions(match[1], owner, Number(values[0]), signal),
          ),
        );
      }
      const operations = {
        start: 'startAgent',
        stop: 'stopSession',
        renew: 'renewSession',
        token: 'refreshToken',
        'rtm-token': 'refreshRtmToken',
        transcripts: 'getTranscripts',
      };
      reply(200, await service[operations[match[2]]](match[1], owner));
    } catch (error) {
      responseError = error instanceof ServiceError ? error.code : 'INTERNAL_ERROR';
      log('http.error', { requestId, route, ...errorInfo(error) });
      // Close unread/oversized request bodies without accumulating or draining them indefinitely.
      if (!request.complete) response.setHeader('Connection', 'close');
      reply(error instanceof ServiceError ? error.status : 500, {
        error: error instanceof ServiceError ? error.code : 'INTERNAL_ERROR',
      });
    }
  };
}
