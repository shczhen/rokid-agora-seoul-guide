import { randomUUID } from 'node:crypto';
import agoraToken from 'agora-token';
import { agoraEndpoint, isAgoraUid } from '../../src/agora.js';
import { createWhipToken } from './token.js';
import { toolDefinitions } from '../../src/tool-schema.js';
import { createToolRelay, publicToolsURL } from './tools.js';
import { createLiveCaptions } from './live-captions.js';
import { validatePhoto } from './photo-format.js';
import { createLiveView, liveViewTool } from './live-view.js';
import { ServiceError } from './errors.js';
import { errorInfo } from './logging.js';
export { ServiceError } from './errors.js';

/** Allocate distinct string accounts for the client and the cloud agent. */
export function participantUids(id = randomUUID()) {
  const uid = `aiui-${id}`;
  const botUid = `agent-${id}`;
  if (typeof id !== 'string' || !id || !isAgoraUid(uid) || !isAgoraUid(botUid)) {
    throw new RangeError('Participant IDs must produce valid string accounts.');
  }
  return { uid, botUid };
}

/** Single-process reference store. Replace with durable storage and a scheduled reconciler when deploying. */
export function createSessionService({
  appId,
  certificate,
  baseURL,
  createAgent,
  captionBrowser,
  toolsPublicURL,
  profile,
  inspectFrame,
  leaseMs = 90_000,
  maxDurationMs = 30 * 60_000,
  maxSessions = 20,
  tokenLifetime = 600,
  now = Date.now,
  log = () => {},
}) {
  if (typeof createAgent !== 'function') throw new TypeError('createAgent is required.');
  if (
    !Number.isFinite(leaseMs) ||
    leaseMs < 100 ||
    !Number.isFinite(maxDurationMs) ||
    maxDurationMs < leaseMs ||
    !Number.isInteger(maxSessions) ||
    maxSessions < 1
  )
    throw new TypeError('Invalid session limits.');
  // Validate at startup before accepting requests, using placeholder session identities.
  agoraEndpoint({ baseURL, channel: 'validation', uid: 'aiui-validation' });
  createWhipToken({
    appId,
    certificate,
    channel: 'validation',
    uid: 'aiui-validation',
    lifetime: tokenLifetime,
  });
  const records = new Map();
  const toolsRoot = publicToolsURL(toolsPublicURL);
  let closing = false;

  function lookup(id, owner, open = true) {
    const record = records.get(id);
    if (!record || record.owner !== owner) throw new ServiceError(404, 'SESSION_NOT_FOUND');
    if (open && (record.closing || record.expiresAt <= now() || record.deadline <= now())) {
      void stopRecord(record).catch(() => {});
      throw new ServiceError(410, 'SESSION_ENDED');
    }
    return record;
  }

  function lease(record) {
    return {
      expiresAt: record.expiresAt,
      renewAfterMs: Math.max(1, Math.floor((record.expiresAt - now()) / 3)),
    };
  }

  function token(record) {
    return createWhipToken({
      appId,
      certificate,
      channel: record.channel,
      uid: record.uid,
      lifetime: tokenLifetime,
      now: now(),
    });
  }

  function rtmToken(record) {
    const token = agoraToken.RtcTokenBuilder.buildTokenWithRtm(
      appId,
      certificate,
      record.channel,
      record.uid,
      agoraToken.RtcRole.PUBLISHER,
      tokenLifetime,
      tokenLifetime,
    );
    if (!token) throw new ServiceError(500, 'TOKEN_FAILED');
    return { token, tokenExpiresAt: now() + tokenLifetime * 1000 };
  }

  function stopRecord(record) {
    record.closing = true;
    record.view?.close();
    record.tools?.close();
    if (record.stopped) return Promise.resolve();
    if (record.stopPromise) return record.stopPromise;
    const captionsClosed = record.captions?.close().catch(() => {
      log('captions.close_failed', { sessionId: record.id });
    });
    record.stopPromise = Promise.resolve()
      .then(async () => {
        // A delayed start must finish before stopping its returned cloud resource.
        if (record.startPromise) {
          try {
            await record.startPromise;
          } catch {
            /* No confirmed start. */
          }
        }
        if (record.agent) await record.agent.stop();
        record.stopped = true;
        record.closedAt = now();
        log('session.stopped', { sessionId: record.id, channel: record.channel });
      })
      .catch((error) => {
        log('session.stop_failed', { sessionId: record.id, ...errorInfo(error) });
        throw error;
      })
      .finally(async () => {
        await captionsClosed;
        record.stopPromise = null;
      });
    return record.stopPromise;
  }

  return {
    createSession(owner, { tools = [], captionMode } = {}) {
      if (closing) throw new ServiceError(503, 'SERVER_STOPPING');
      if (captionMode !== undefined && captionMode !== 'relay')
        throw new ServiceError(400, 'INVALID_SESSION_OPTIONS');
      let definitions;
      try {
        definitions = toolDefinitions(
          profile === 'gemini-live' && toolsRoot && inspectFrame ? [...tools, liveViewTool] : tools,
        );
      } catch {
        throw new ServiceError(400, 'INVALID_TOOLS');
      }
      if (definitions.length && !toolsRoot) throw new ServiceError(503, 'LOCAL_TOOLS_UNAVAILABLE');
      if (
        records.size >= maxSessions * 4 ||
        [...records.values()].filter((r) => !r.stopped).length >= maxSessions
      ) {
        throw new ServiceError(429, 'SESSION_LIMIT');
      }
      const id = randomUUID();
      const { uid, botUid } = participantUids(id);
      const record = {
        id,
        owner,
        channel: `aiui-${id}`,
        uid,
        botUid,
        expiresAt: now() + leaseMs,
        deadline: now() + maxDurationMs,
        closing: false,
        stopped: false,
      };
      if (profile === 'gemini-live' && toolsRoot && inspectFrame) {
        record.view = createLiveView({ inspectFrame, now });
      }
      if (definitions.length)
        record.tools = createToolRelay({
          definitions,
          serverTool: record.view && { name: liveViewTool.name, invoke: record.view.inspect },
          url: `${toolsRoot}/voice/sessions/${id}/tools/invoke`,
        });
      const rtm = {
        appId,
        channel: record.channel,
        userId: record.uid,
        agentUserId: record.botUid,
        ...rtmToken(record),
      };
      const whip = { baseURL, channel: record.channel, uid, ...token(record) };
      records.set(id, record);
      if (captionMode === 'relay' && captionBrowser) {
        record.captions = createLiveCaptions(
          captionBrowser,
          { ...rtm, token: () => rtmToken(lookup(id, owner)).token },
          (status) => log('captions.state', { sessionId: id, status }),
          (trial, source, sent) =>
            log('photo.luminance', { sessionId: id, ...trial, source, sent }),
        );
      }
      log('session.created', {
        sessionId: id,
        channel: record.channel,
        uid,
        botUid,
        expiresAt: record.expiresAt,
      });
      return {
        id,
        ...(tools.length ? { tools: true } : {}),
        ...(profile === 'gemini-live' ? { visionMode: record.view ? 'live' : 'voice-only' } : {}),
        ...(captionMode ? { captionMode: record.captions ? 'relay' : 'unavailable' } : {}),
        whip,
        rtm,
        lease: lease(record),
      };
    },

    async startAgent(id, owner) {
      const record = lookup(id, owner);
      if (!record.startPromise) {
        // Assign before invoking external code to make concurrent starts idempotent.
        record.startPromise = Promise.resolve().then(async () => {
          // Give the subscriber a chance to receive the opening words without blocking voice.
          if (record.captions) await record.captions.waitForGreeting();
          if (record.closing || record.expiresAt <= now())
            throw new ServiceError(410, 'SESSION_ENDED');
          log('session.starting', { sessionId: id, channel: record.channel });
          record.agent = createAgent({
            sessionId: id,
            channel: record.channel,
            uid: record.uid,
            botUid: record.botUid,
            maxDurationSeconds: Math.ceil(maxDurationMs / 1000),
            tools: record.tools?.cloudTools,
          });
          await record.agent.start();
          record.started = true;
          log('session.started', { sessionId: id, channel: record.channel });
        });
      }
      try {
        await record.startPromise;
      } catch (error) {
        log('session.start_failed', { sessionId: id, ...errorInfo(error) });
        void stopRecord(record).catch(() => {});
        throw new ServiceError(502, 'AGENT_START_FAILED');
      }
      if (record.closing) throw new ServiceError(410, 'SESSION_ENDED');
      return { agent: 'running' };
    },

    async stopSession(id, owner) {
      const record = lookup(id, owner, false);
      try {
        await stopRecord(record);
      } catch {
        throw new ServiceError(502, 'AGENT_STOP_UNCONFIRMED');
      }
      return { stopped: true };
    },

    authorizeToolCall(id, authorization) {
      const record = records.get(id);
      if (!record?.tools) throw new ServiceError(404, 'SESSION_NOT_FOUND');
      record.tools.authorize(authorization);
      lookup(id, record.owner);
      if (!record.startPromise) throw new ServiceError(409, 'AGENT_NOT_STARTED');
      return record.tools;
    },

    nextToolCall(id, owner, signal) {
      const relay = lookup(id, owner).tools;
      if (!relay) throw new ServiceError(404, 'TOOLS_UNAVAILABLE');
      return relay.next(signal);
    },

    submitToolResult(id, owner, result) {
      const relay = lookup(id, owner).tools;
      if (!relay) throw new ServiceError(404, 'TOOLS_UNAVAILABLE');
      return relay.submit(result);
    },

    async getTranscripts(id, owner) {
      const record = lookup(id, owner);
      if (typeof record.agent?.getTranscripts !== 'function') {
        throw new ServiceError(501, 'TRANSCRIPTS_UNAVAILABLE');
      }
      try {
        if (!record.transcriptPromise) {
          record.transcriptPromise = Promise.resolve()
            .then(() => record.agent.getTranscripts())
            .finally(() => {
              record.transcriptPromise = null;
            });
        }
        const transcripts = await record.transcriptPromise;
        lookup(id, owner);
        return { transcripts };
      } catch (error) {
        if (error instanceof ServiceError) throw error;
        throw new ServiceError(502, 'TRANSCRIPTS_UNAVAILABLE');
      }
    },

    async sendPhoto(id, owner, image, photoTrial) {
      const record = lookup(id, owner);
      if (
        photoTrial !== undefined &&
        !['1.0.9/before-call', '1.0.9/during-call', '1.0.10/ink-camera'].includes(photoTrial)
      )
        throw new ServiceError(400, 'INVALID_PHOTO_TRIAL');
      if (profile === 'gemini-live' || !record.captions)
        throw new ServiceError(404, 'PHOTOS_UNAVAILABLE');
      if (!record.started) throw new ServiceError(409, 'AGENT_NOT_STARTED');
      if (record.photoPending) throw new ServiceError(409, 'PHOTO_BUSY');
      const { mimeType: type, bytes } = validatePhoto(image);
      const trial = photoTrial === undefined ? null : { photoTrial, photoId: randomUUID() };
      record.photoPending = true;
      try {
        await record.captions.sendPhoto(image, type, trial);
        lookup(id, owner);
        log('photo.received', { sessionId: id, bytes, ...trial });
        return { received: true };
      } finally {
        record.photoPending = false;
      }
    },

    updateView(id, owner, body) {
      const record = lookup(id, owner);
      if (!record.view) throw new ServiceError(404, 'LIVE_VIEW_UNAVAILABLE');
      if (!record.started) throw new ServiceError(409, 'AGENT_NOT_STARTED');
      return record.view.update(body);
    },

    async getLiveCaptions(id, owner, after, signal) {
      const record = lookup(id, owner);
      if (!record.captions) throw new ServiceError(404, 'CAPTIONS_UNAVAILABLE');
      if (!Number.isSafeInteger(after) || after < 0)
        throw new ServiceError(400, 'INVALID_CAPTION_REVISION');
      // Return silent polls before the glasses' roughly five-second request timeout.
      const timeout = Math.min(3000, record.expiresAt - now(), record.deadline - now());
      const result = await record.captions.read(after, signal, timeout);
      lookup(id, owner);
      return result;
    },

    renewSession(id, owner) {
      const record = lookup(id, owner);
      record.expiresAt = Math.min(now() + leaseMs, record.deadline);
      return { lease: lease(record) };
    },

    refreshToken(id, owner) {
      return token(lookup(id, owner));
    },

    refreshRtmToken(id, owner) {
      return rtmToken(lookup(id, owner));
    },

    async sweep() {
      const jobs = [];
      for (const [id, record] of records) {
        if (record.stopped && now() - record.closedAt >= leaseMs) records.delete(id);
        else if (
          !record.stopped &&
          (record.closing || record.expiresAt <= now() || record.deadline <= now())
        ) {
          jobs.push(stopRecord(record));
        }
      }
      return Promise.allSettled(jobs);
    },

    async close() {
      closing = true;
      const results = await Promise.allSettled([...records.values()].map(stopRecord));
      if (results.some((result) => result.status === 'rejected'))
        throw new ServiceError(502, 'AGENT_STOP_UNCONFIRMED');
    },
  };
}
