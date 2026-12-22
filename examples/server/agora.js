import { AgentPresets, AgoraClient, Area, GeminiLive } from 'agora-agents';
import agoraToken from 'agora-token';
import { isAgoraUid } from '../../src/agora.js';
import { historySnapshot } from '../../src/transcripts.js';
import { errorInfo } from './logging.js';
import {
  guideInstructions,
  seoulGuideGreeting,
  shengwangGreeting,
  shengwangInstructions,
} from './seoul-guide-prompt.js';

const { ConvoAITokenBuilder } = agoraToken;

function shengwangModels(llmKey, ttsKey, groupId) {
  if (!llmKey?.trim()) throw new TypeError('Set MINIMAX_LLM_API_KEY for the shengwang profile.');
  if (!ttsKey?.trim()) throw new TypeError('Set MINIMAX_TTS_API_KEY for the shengwang profile.');
  const group = groupId?.trim();
  return {
    asr: { language: 'zh-CN', vendor: 'fengming' },
    greeting: shengwangGreeting,
    instructions: shengwangInstructions,
    llm: {
      api_key: llmKey.trim(),
      url: 'https://api.minimax.cn/v1/chat/completions',
      params: { model: 'MiniMax-M3', thinking: { type: 'disabled' } },
    },
    tts: {
      vendor: 'minimax',
      params: {
        model: 'speech-2.8-turbo',
        key: ttsKey.trim(),
        voice_setting: { voice_id: 'female-shaonv' },
        audio_setting: { sample_rate: 16000 },
        ...(group ? { group_id: group } : {}),
      },
    },
  };
}

const seoulGuideModels = {
  asr: {
    vendor: 'deepgram',
    language: 'en-US',
    params: { language: 'en-US' },
  },
  greeting: seoulGuideGreeting,
  instructions: (options) => guideInstructions('photo', options),
  tts: {
    vendor: 'minimax',
    params: { voice_setting: { voice_id: 'English_captivating_female1' } },
  },
};

/** Configure the cloud agent used by each voice session. */
export function createAgoraAgentFactory({
  appId,
  certificate,
  profile = 'seoul-guide',
  geminiApiKey,
  geminiModel,
  minimaxLlmApiKey,
  minimaxTtsApiKey,
  minimaxGroupId,
  area = profile === 'shengwang' ? 'CN' : 'AP',
  enableInterruption,
  log = () => {},
}) {
  if (!['seoul-guide', 'gemini-live', 'shengwang'].includes(profile))
    throw new TypeError('Set AGORA_AGENT_PROFILE to seoul-guide, gemini-live or shengwang.');
  if (profile === 'gemini-live' && !geminiApiKey?.trim())
    throw new TypeError('Set GEMINI_API_KEY for the gemini-live profile.');
  if (profile === 'shengwang' && area !== 'CN')
    throw new TypeError('Set AGORA_AREA to CN for the shengwang profile.');
  if (!['AP', 'CN', 'US', 'EU'].includes(area))
    throw new TypeError('Set AGORA_AREA to AP, CN, US or EU.');
  if (enableInterruption !== undefined && typeof enableInterruption !== 'boolean')
    throw new TypeError('enableInterruption must be a boolean.');
  if (profile === 'gemini-live' && geminiModel?.trim() === 'gemini-4-live')
    throw new TypeError(
      'gemini-4-live needs the Gemini 4 preview gateway. This recipe uses the Agora production adapter.',
    );
  const models =
    profile === 'shengwang'
      ? shengwangModels(minimaxLlmApiKey, minimaxTtsApiKey, minimaxGroupId)
      : seoulGuideModels;
  const gemini =
    profile === 'gemini-live'
      ? new GeminiLive({
          apiKey: geminiApiKey,
          model: geminiModel,
          greetingMessage: seoulGuideGreeting,
          transcribeUser: true,
          transcribeAgent: true,
          inputModalities: ['audio', 'text'],
          outputModalities: ['audio'],
        }).toConfig()
      : undefined;
  function modelProperties(tools) {
    const uses = (name) => tools.some((tool) => tool.function?.name === name);
    const directions = uses('showRoute');
    if (gemini) {
      const live = uses('inspectLiveView');
      return {
        mllm: {
          ...gemini,
          enable: true,
          params: {
            ...gemini.params,
            instructions: guideInstructions(live ? 'live' : 'voice-only', { directions }),
          },
          ...(tools.length ? { tools } : {}),
        },
      };
    }
    return {
      asr: models.asr,
      llm: {
        ...models.llm,
        system_messages: [{ role: 'system', content: models.instructions({ directions }) }],
        max_history: 15,
        greeting_message: models.greeting,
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
          profile,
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
                ...(profile === 'seoul-guide' && {
                  preset: [
                    AgentPresets.asr.deepgramNova3,
                    AgentPresets.llm.openaiGpt4oMini,
                    AgentPresets.tts.minimaxSpeech26Turbo,
                  ].join(','),
                }),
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
