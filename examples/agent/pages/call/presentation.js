import { copy } from './copy.js';

/** What the lens shows for a session state. Playback and cloud thinking are separate signals. */
export function presentCall(state = {}, speaking = false, thinking = false) {
  const active = ['starting', 'running', 'stopping'].includes(state.lifecycle);
  const connected =
    state.media === 'connected' && active && state.lifecycle !== 'stopping' && !state.error;
  let phase = 'idle';
  if (state.error || state.lifecycle === 'failed') phase = 'failed';
  else if (state.lifecycle === 'stopping') phase = 'stopping';
  else if (state.lifecycle === 'stopped') phase = 'stopped';
  else if (state.lifecycle === 'starting') phase = 'connecting';
  else if (state.lifecycle === 'running') {
    if (!connected) phase = 'recovering';
    else if (state.audio !== 'running') phase = 'paused';
    else if (speaking) phase = 'speaking';
    else if (thinking) phase = 'thinking';
    else phase = 'listening';
  }
  return {
    title: copy.phases[phase].title,
    hint:
      phase === 'failed'
        ? (copy.errors[state.error?.code] ?? copy.phases.failed.hint)
        : copy.phases[phase].hint,
    phase,
    active,
    busy: state.lifecycle === 'starting' || state.lifecycle === 'stopping',
    canControl: state.lifecycle === 'running' && connected,
    canResume: phase === 'paused',
  };
}

/**
 * The controls on the lens, in swipe order. This one list decides which buttons exist and
 * where the cursor can go.
 */
export function presentControls(page) {
  if (page.cameraOpen) return [];
  if (page.readingCaptions) return ['back'];
  if (!page.active) return page.reviewAfterCall ? ['start', 'captions'] : ['start'];
  // Connecting, reconnecting or ending: the wearer can only leave the call.
  if (!page.canControl) return ['end'];
  return [
    // The host paused audio: the first control brings the sound back.
    page.canResume ? 'resume' : page.visionMode === 'voice-only' ? null : 'photo',
    'captions',
    page.routeShown ? 'route' : null,
    'end',
  ].filter(Boolean);
}

/** Keep page updates small: unchanged fields need no new binding work. */
export function changedFields(current, next) {
  const changed = {};
  for (const key of Object.keys(next)) {
    if (current[key] !== next[key]) changed[key] = next[key];
  }
  return changed;
}
