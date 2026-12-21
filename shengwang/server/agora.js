import { AgoraClient, Area } from 'agora-agents';
import { guideModels } from './guide-models.js';
import agoraToken from 'agora-token';
import { isAgoraUid } from '../../src/agora.js';
import { historySnapshot } from '../../src/transcripts.js';
import { errorInfo } from '../../examples/server/logging.js';
import { guideInstructions, seoulGuideGreeting } from './seoul-guide-prompt.js';

const { ConvoAITokenBuilder } = agoraToken;

/** Configure the cloud agent used by each voice session. */
export function createAgoraAgentFactory({
  appId,
  certificate,
  models,
  area = 'CN',
  enableInterruption,
  log = () => {},
}) {
  if (area !== 'CN') throw new TypeError('Set AGORA_AREA to CN.');
  if (enableInterruption !== undefined && typeof enableInterruption !== 'boolean')
    throw new TypeError('enableInterruption must be a boolean.');
  models ??= guideModels();
  function modelProperties(tools) {
    const uses = (name) => tools.some((tool) => tool.function?.name === name);
    const directions = uses('showRoute');
    return {
      asr: models.asr,
      llm: {
        ...models.llm,
        system_messages: [
          {
            role: 'system',
            content: guideInstructions({ directions }),
          },
        ],
        max_history: 15,
        greeting_message: seoulGuideGreeting,
        input_modalities: ['text', 'image'],
        style: 'openai',
        ...(tools.length ? { tools } : {}),
      },
      tts: models.tts,
    };
  }

  const client = new AgoraClient({
    area: Area[area],
    appId,
    appCertificate: certificate,
    timeoutInSeconds: 15,
    maxRetries: 0,
  });
  return ({ sessionId, channel, uid, botUid, maxDurationSeconds, tools = [] }) => {
    if (
      typeof uid !== 'string' ||
      typeof botUid !== 'string' ||
      !isAgoraUid(uid) ||
      !isAgoraUid(botUid) ||
      uid === botUid
    ) {
      throw new TypeError('The client and agent must use distinct string accounts.');
    }
    if (!Number.isInteger(maxDurationSeconds) || maxDurationSeconds < 1) {
      throw new TypeError('The cloud agent duration must be a positive number of seconds.');
    }
    const lifetime = Math.min(maxDurationSeconds, 86400);
    // AgentSession 2.16 auto-token generation parses agentUid as an integer.
    // The generated REST client accepts an explicit account token without that conversion.
    const token = () => {
      const value = ConvoAITokenBuilder.buildToken(
        appId,
        certificate,
        channel,
        botUid,
        lifetime,
        lifetime,
      );
      if (!value) throw new Error('The cloud agent token could not be generated.');
      return value;
    };
    const authorization = () => ({ headers: { Authorization: `agora token=${token()}` } });
    const stopAgent = async (id) => {
      try {
        await client.agents.stop({ appid: appId, agentId: id }, authorization());
      } catch (error) {
        if (error.statusCode !== 404) throw error;
      }
    };
    let agentId;
    let uncertainUntil = 0;
    return {
      async getTranscripts() {
        if (!agentId) return [];
        const history = await client.agents.getHistory({ appid: appId, agentId }, authorization());
        return historySnapshot(history.contents);
      },
      async start() {
        const startedAt = Date.now();
        let status;
        log('agent.starting', {
          sessionId,
          channel,
          uid,
          botUid,
          area,
          cloudEndpoint: client.getCurrentURL(),
        });
        try {
          const rtcToken = token();
          const { data: result, rawResponse } = await client.agents
            .start(
              {
                appid: appId,
                name: `aiui-${sessionId}`,
                properties: {
                  channel,
                  token: rtcToken,
                  agent_rtc_uid: botUid,
                  remote_rtc_uids: [uid],
                  enable_string_uid: true,
                  ...(enableInterruption === undefined
                    ? {}
                    : { interruption: { enable: enableInterruption } }),
                  advanced_features: {
                    enable_rtm: true,
                    ...(tools.length ? { enable_tools: true } : {}),
                  },
                  parameters: { data_channel: 'rtm' },
                  ...modelProperties(tools),
                  idle_timeout: 60,
                },
              },
              { headers: { Authorization: `agora token=${rtcToken}` } },
            )
            .withRawResponse();
          status = rawResponse.status;
          agentId = result?.agent_id;
          if (!agentId) throw new Error('The cloud did not return an agent ID.');
          log('agent.started', {
            sessionId,
            channel,
            uid,
            botUid,
            agentId,
            status,
            durationMs: Date.now() - startedAt,
          });
        } catch (error) {
          log('agent.start_failed', {
            sessionId,
            channel,
            durationMs: Date.now() - startedAt,
            cloudEndpoint: client.getCurrentURL(),
            ...errorInfo(error),
            ...(status && { upstreamStatus: status }),
          });
          // A lost HTTP response does not prove that the cloud failed to create the agent.
          uncertainUntil = Date.now() + 60_000;
          throw error;
        }
      },
      async stop() {
        if (!agentId && uncertainUntil) {
          log('agent.reconciling', {
            sessionId,
            channel,
            cloudEndpoint: client.getCurrentURL(),
          });
          try {
            const page = await client.agents.list(
              { appid: appId, channel, state: '0,1,2,3', limit: 100 },
              authorization(),
            );
            for await (const found of page) {
              if (found.agent_id) {
                log('agent.reconcile_found', { sessionId, channel, agentId: found.agent_id });
                await stopAgent(found.agent_id);
              }
            }
          } catch (error) {
            log('agent.reconcile_failed', { sessionId, channel, ...errorInfo(error) });
            throw error;
          }
          // Retain the record for repeated queries while creation may still become visible.
          if (Date.now() < uncertainUntil) {
            const pending = new Error('Cloud start reconciliation is pending.');
            pending.code = 'CLOUD_START_RECONCILIATION_PENDING';
            throw pending;
          }
          uncertainUntil = 0;
        }
        if (!agentId) return;
        log('agent.stopping', { sessionId, channel, agentId });
        // Retain the ID after a failed stop so the reconciler can retry with fresh auth.
        try {
          await stopAgent(agentId);
        } catch (error) {
          log('agent.stop_failed', { sessionId, channel, agentId, ...errorInfo(error) });
          throw error;
        }
        log('agent.stopped', { sessionId, channel, agentId });
        agentId = null;
      },
    };
  };
}
