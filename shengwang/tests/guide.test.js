import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgoraAgentFactory } from '../server/agora.js';
import { guideModels } from '../server/guide-models.js';
import { seoulGuideGreeting } from '../server/seoul-guide-prompt.js';
import { copy } from '../agent/pages/call/copy.js';
import { distanceText } from '../agent/pages/call/navigation.js';
import { createSessionService } from '../../examples/server/sessions.js';

const keys = { MINIMAX_LLM_API_KEY: 'fake-llm', MINIMAX_TTS_API_KEY: 'fake-tts' };

test('the guide requires both server-side keys', () => {
  assert.throws(() => guideModels({}), /MINIMAX_LLM_API_KEY/);
  assert.throws(() => guideModels({ ...keys, MINIMAX_TTS_API_KEY: ' ' }), /MINIMAX_TTS_API_KEY/);
  assert.equal(guideModels({ ...keys, MINIMAX_GROUP_ID: '123' }).tts.params.group_id, '123');
});

test('the lens and walking distance use Simplified Chinese', () => {
  assert.equal(copy.name, '首尔导游');
  assert.equal(copy.start, '开始聊天');
  assert.equal(distanceText(500), '500 米');
  assert.equal(distanceText(2700), '2.7 公里');
});

test('CN session uses string accounts, Chinese speech and image input without exposing keys', async (t) => {
  const previous = process.env.AGORA_AGENTS_API_BASE_URL;
  process.env.AGORA_AGENTS_API_BASE_URL = 'https://api.sd-rtn.com';
  t.after(() => {
    if (previous === undefined) delete process.env.AGORA_AGENTS_API_BASE_URL;
    else process.env.AGORA_AGENTS_API_BASE_URL = previous;
  });
  let join,
    stopped = false;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/join')) {
      assert.match(path, /^\/cn\/api\//);
      join = JSON.parse(options.body);
      return Response.json({ agent_id: 'test-agent' });
    }
    if (path.endsWith('/leave')) stopped = true;
    return Response.json({});
  });
  const project = { appId: '1'.repeat(32), certificate: '2'.repeat(32) };
  const createAgent = createAgoraAgentFactory({
    ...project,
    models: guideModels(keys),
    enableInterruption: true,
  });
  const service = createSessionService({
    ...project,
    baseURL: 'https://ap-webrtc-whip.ap.sd-rtn.com',
    createAgent,
  });
  t.after(() => service.close());
  const session = service.createSession('test');
  assert.doesNotMatch(JSON.stringify(session), /fake-llm|fake-tts/);
  await service.startAgent(session.id, 'test');
  const p = join.properties;
  assert.equal(join.preset, undefined);
  assert.equal(p.enable_string_uid, true);
  assert.deepEqual(p.remote_rtc_uids, [session.whip.uid]);
  assert.equal(p.advanced_features.enable_rtm, true);
  assert.equal(p.interruption.enable, true);
  assert.deepEqual(p.asr, { vendor: 'fengming', language: 'zh-CN' });
  assert.equal(p.llm.api_key, keys.MINIMAX_LLM_API_KEY);
  assert.equal(p.llm.params.model, 'MiniMax-M3');
  assert.equal(p.llm.greeting_message, seoulGuideGreeting);
  assert.match(p.llm.system_messages[0].content, /首尔/);
  assert.deepEqual(p.llm.input_modalities, ['text', 'image']);
  assert.equal(p.tts.params.key, keys.MINIMAX_TTS_API_KEY);
  assert.equal(p.tts.params.voice_setting.voice_id, 'female-shaonv');
  await service.stopSession(session.id, 'test');
  assert.ok(stopped);
});
