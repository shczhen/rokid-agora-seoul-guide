/** Mainland China service configuration. These keys must stay on the server. */
export function guideModels(env = process.env) {
  function key(name) {
    const value = env[name]?.trim();
    if (!value) throw new Error(`Missing ${name} in shengwang/server/.env`);
    return value;
  }
  const group = env.MINIMAX_GROUP_ID?.trim();
  return {
    asr: { language: 'zh-CN', vendor: 'fengming' },
    llm: {
      api_key: key('MINIMAX_LLM_API_KEY'),
      url: 'https://api.minimax.cn/v1/chat/completions',
      params: { model: 'MiniMax-M3', thinking: { type: 'disabled' } },
    },
    tts: {
      vendor: 'minimax',
      params: {
        model: 'speech-2.8-turbo',
        key: key('MINIMAX_TTS_API_KEY'),
        voice_setting: { voice_id: 'female-shaonv' },
        audio_setting: { sample_rate: 16000 },
        ...(group ? { group_id: group } : {}),
      },
    },
  };
}
