import { createServer } from 'node:http';
import { createAgoraAgentFactory } from './agora.js';
import { bearerAuthorizer, createVoiceHandler } from '../../examples/server/http.js';
import { createSessionService } from '../../examples/server/sessions.js';
import { createDirections } from '../../examples/server/directions.js';
import { createDiagnosticLogger } from '../../examples/server/logging.js';

const log = createDiagnosticLogger();
const appId = process.env.AGORA_APP_ID;
const certificate = process.env.AGORA_APP_CERTIFICATE;
const area = process.env.AGORA_AREA || 'CN';
const whipBaseURL = process.env.AGORA_WHIP_BASE_URL || 'https://ap-webrtc-whip.ap.sd-rtn.com';
const createAgent = createAgoraAgentFactory({
  appId,
  certificate,
  area,
  enableInterruption: true,
  log,
});
const service = createSessionService({
  appId,
  certificate,
  createAgent,
  directions: createDirections({
    // Preserve the route provider and request localized walking instructions.
    fetch(url, options) {
      if (options.method !== 'POST') return fetch(url, options);
      const route = JSON.parse(options.body);
      if (route.directions_options) route.directions_options.language = 'zh-CN';
      return fetch(url, { ...options, body: JSON.stringify(route) });
    },
  }),
  baseURL: whipBaseURL,
  toolsPublicURL: process.env.VOICE_TOOLS_PUBLIC_URL,
  log,
});
const server = createServer(
  createVoiceHandler({
    service,
    log,
    authorize: bearerAuthorizer(process.env.BACKEND_API_TOKEN),
    allowedOrigins: (process.env.ALLOWED_ORIGINS || '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
  }),
);
server.requestTimeout = 20_000;
server.headersTimeout = 10_000;
const sweeper = setInterval(() => {
  void service.sweep();
}, 10_000);
sweeper.unref();
server.listen(Number(process.env.PORT || 8787), process.env.HOST || '127.0.0.1', () => {
  log('server.listening', {
    host: process.env.HOST || '127.0.0.1',
    port: Number(process.env.PORT || 8787),
    area,
  });
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    log('server.stopping', { signal });
    clearInterval(sweeper);
    server.close();
    const deadline = setTimeout(() => process.exit(1), 20_000);
    try {
      await service.close();
      log('server.stopped');
      clearTimeout(deadline);
      process.exitCode = 0;
    } catch {
      console.error('Cloud cleanup is unconfirmed; reconcile active sessions before restarting.');
      process.exitCode = 1;
    }
  });
}
