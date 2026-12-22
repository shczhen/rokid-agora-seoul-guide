import assert from 'node:assert/strict';
import test from 'node:test';
import { copy } from '../examples/agent/pages/call/copy.js';
import { copy as chinese } from '../shengwang/agent/pages/call/copy.js';
import {
  changedFields,
  presentCall,
  presentControls,
} from '../examples/agent/pages/call/presentation.js';

const running = { lifecycle: 'running', media: 'connected', audio: 'running', error: null };

test('the call state on the lens follows the session, playback and cloud thinking', () => {
  assert.equal(presentCall().phase, 'idle');
  assert.equal(presentCall({ lifecycle: 'starting' }).phase, 'connecting');
  assert.equal(presentCall(running).phase, 'listening');
  assert.equal(presentCall(running, true).phase, 'speaking');
  assert.equal(presentCall(running, false, true).phase, 'thinking');
  // Playback wins: the AI is audibly speaking even if the cloud still reports thinking.
  assert.equal(presentCall(running, true, true).phase, 'speaking');
  assert.equal(presentCall({ ...running, lifecycle: 'stopping' }).phase, 'stopping');
  assert.equal(presentCall({ lifecycle: 'stopped' }).phase, 'stopped');
});

test('a lost connection and paused audio are different states with different controls', () => {
  const lost = presentCall({ ...running, media: 'disconnected' }, true);
  assert.deepEqual([lost.phase, lost.canControl, lost.canResume], ['recovering', false, false]);
  const paused = presentCall({ ...running, audio: 'suspended' }, true);
  assert.deepEqual([paused.phase, paused.canControl, paused.canResume], ['paused', true, true]);
});

test('a failure shows a message for the wearer, never the raw error', () => {
  const failed = presentCall({
    lifecycle: 'failed',
    error: { code: 'MICROPHONE', message: 'Do not display an unrelated provider payload.' },
  });
  assert.equal(failed.phase, 'failed');
  assert.equal(failed.hint, copy.errors.MICROPHONE);
  assert.equal(
    presentCall({ lifecycle: 'failed', error: { code: 'OTHER' } }).hint,
    copy.phases.failed.hint,
  );
  assert.deepEqual([failed.active, failed.busy, failed.canControl], [false, false, false]);
});

test('every phase has a title and a hint', () => {
  for (const phase of [
    'idle',
    'connecting',
    'listening',
    'thinking',
    'speaking',
    'paused',
    'recovering',
    'stopping',
    'stopped',
    'failed',
  ])
    assert.ok(copy.phases[phase].title && copy.phases[phase].hint, phase);
});

test('one list decides the controls on the lens', () => {
  const call = { ...presentCall(running), visionMode: 'photo' };
  assert.deepEqual(presentControls(presentCall()), ['start']);
  assert.deepEqual(presentControls({ ...presentCall(), reviewAfterCall: true }), [
    'start',
    'captions',
  ]);
  assert.deepEqual(presentControls(presentCall({ lifecycle: 'starting' })), ['end']);
  assert.deepEqual(presentControls(presentCall({ ...running, media: 'disconnected' })), ['end']);
  assert.deepEqual(presentControls(call), ['photo', 'captions', 'end']);
  assert.deepEqual(presentControls({ ...call, visionMode: 'live' }), ['photo', 'captions', 'end']);
  assert.deepEqual(presentControls({ ...call, visionMode: 'voice-only' }), ['captions', 'end']);
  assert.deepEqual(presentControls({ ...call, routeShown: true }), [
    'photo',
    'captions',
    'route',
    'end',
  ]);
  assert.deepEqual(presentControls({ ...call, canResume: true }), ['resume', 'captions', 'end']);
  assert.deepEqual(presentControls({ ...call, readingCaptions: true }), ['back']);
  assert.deepEqual(presentControls({ ...call, cameraOpen: true }), []);
});

test('an unchanged state does not trigger another page update', () => {
  const view = presentCall(running);
  assert.deepEqual(changedFields(view, presentCall(running)), {});
  assert.deepEqual(changedFields(view, presentCall(running, true)), {
    title: 'Speaking',
    hint: copy.phases.speaking.hint,
    phase: 'speaking',
  });
});

test('the Mandarin lens copy has exactly the English keys and value types', () => {
  function shape(value) {
    if (typeof value !== 'object') return typeof value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shape(item)]));
  }
  assert.deepEqual(shape(chinese), shape(copy));
});
