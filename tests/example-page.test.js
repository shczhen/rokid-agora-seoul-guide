import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createAgoraVoiceSession } from '../src/voice.js';
import { backend, connection, deferred, fakeRuntime, tick } from './helpers.js';
import { getCallCopy } from '../examples/agent/pages/call/copy.js';
import * as presentation from '../examples/agent/pages/call/presentation.js';

// Exercise the actual page handler with Ink's stricter native timer arguments.
const source = (
  await readFile(new URL('../examples/agent/pages/call/index.ink', import.meta.url), 'utf8')
)
  .match(/<script setup>([\s\S]*?)<\/script>/)[1]
  .replace(/^\s*import[\s\S]*?;\n/gm, '')
  .replace('export default', 'return');

test('orb taps dispatch real controls and dispose press feedback on unload', () => {
  let id = 0;
  const timers = new Map();
  const dependencies = {
    ...presentation,
    getCallCopy,
    configuration: { provider: 'shengwang' },
    setTimeout(callback) {
      timers.set(++id, callback);
      return id;
    },
    clearTimeout(timer) {
      assert.equal(typeof timer, 'number');
      timers.delete(timer);
    },
  };
  const page = new Function(...Object.keys(dependencies), source)(...Object.values(dependencies));
  page.setData = (patch) => Object.assign(page.data, patch);
  let starts = 0;
  page.connect = () => {
    starts++;
  };
  page.activateOrb();
  assert.equal(starts, 1);
  assert.equal(page.data.pressed, 'orb');
  assert.equal(timers.size, 1);
  const choices = [];
  page.voice = {
    setMicrophoneMuted(value) {
      choices.push(value);
    },
    stop() {},
  };
  Object.assign(page.data, { orbAction: 'mute', canControl: true, micMuted: false });
  page.activateOrb();
  assert.deepEqual(choices, [true]);
  assert.equal(timers.size, 1);
  const pending = [...timers.values()][0];
  page.onUnload();
  assert.equal(timers.size, 0);
  page.setData = () => assert.fail('An unloaded page must not receive press feedback');
  pending();
  page.activateOrb();
  assert.equal(starts, 1);
});

test('photo confirmation still works after swipes and rejects duplicate or unrelated input', () => {
  let now = 1000;
  const dependencies = {
    ...presentation,
    getCallCopy,
    configuration: { provider: 'agora' },
    Date: { now: () => now },
  };
  const page = new Function(...Object.keys(dependencies), source)(...Object.values(dependencies));
  Object.assign(page.data, {
    active: true,
    canControl: true,
    photoReady: true,
    phase: 'listening',
  });
  const actions = [];
  page.takePhoto = () => actions.push('photo');
  page.resumeAudio = () => actions.push('resume');

  function release(code) {
    let prevented = false;
    page.onKeyUp({ code, preventDefault: () => (prevented = true) });
    return prevented;
  }
  assert.equal(release('GlobalHook'), false);
  release('ArrowDown');
  release('ArrowUp');
  assert.deepEqual(actions, []);
  assert.equal(release('Enter'), true);
  page.activatePhotoControl();
  page.activateOrb();
  assert.deepEqual(actions, ['photo']);
  now += 500;
  page.activatePhotoControl();
  release('Enter');
  assert.deepEqual(actions, ['photo', 'photo']);
  now += 500;
  page.data.canResume = true;
  release('Enter');
  page.data.canResume = false;
  page.activatePhotoControl();
  assert.deepEqual(actions, ['photo', 'photo', 'resume']);
  now += 500;
  page.data.photoBusy = true;
  release('Enter');
  page.data.photoBusy = false;
  page.pageHidden = true;
  release('Enter');
  page.activatePhotoControl();
  page.onShow();
  assert.deepEqual(actions, ['photo', 'photo', 'resume']);
});

test('the native viewfinder can cover the call and only a confirmed shot is sent', async () => {
  const outputs = [];
  let shot;
  let captureSignal;
  const dependencies = {
    ...presentation,
    getCallCopy,
    configuration: { provider: 'agora' },
    capturePhoto(signal) {
      captureSignal = signal;
      shot = Promise.withResolvers();
      return shot.promise;
    },
  };
  const page = new Function(...Object.keys(dependencies), source)(...Object.values(dependencies));
  page.setData = (patch) => Object.assign(page.data, patch);
  page.press = () => {};
  page.data.canControl = true;
  page.photoSessionId = 'call';
  page.backend = { sendPhoto: async ({ image }) => outputs.push(image) };
  const capture = page.takePhoto();
  page.onHide();
  assert.equal(captureSignal.aborted, false);
  await page.takePhoto();
  assert.deepEqual(outputs, []);
  page.onShow();
  shot.resolve('confirmed photo');
  await capture;
  assert.deepEqual(outputs, ['confirmed photo']);
  assert.equal(page.data.photoStatus, 'Photo received. Ask your question.');

  const cancel = page.takePhoto();
  page.onHide();
  shot.reject(new DOMException('The wearer dismissed the viewfinder.', 'AbortError'));
  page.onShow();
  await cancel;
  assert.equal(page.data.photoStatus, 'Photo cancelled.');
  assert.deepEqual(outputs, ['confirmed photo']);

  for (const action of ['stop', 'onUnload']) {
    page.photoSessionId = 'call';
    const interrupted = page.takePhoto();
    page.onHide();
    page[action]();
    assert.equal(captureSignal.aborted, true);
    shot.resolve('late photo');
    await interrupted;
    page.onShow();
    assert.deepEqual(outputs, ['confirmed photo']);
  }
});

test('a late viewfinder result after the capture timeout is discarded', async () => {
  const shot = Promise.withResolvers();
  let timeout;
  let captureSignal;
  const dependencies = {
    ...presentation,
    getCallCopy,
    configuration: { provider: 'agora' },
    setTimeout(callback, milliseconds) {
      assert.equal(milliseconds, 45000);
      timeout = callback;
      return 1;
    },
    clearTimeout: () => {},
    capturePhoto(signal) {
      captureSignal = signal;
      return shot.promise;
    },
  };
  const page = new Function(...Object.keys(dependencies), source)(...Object.values(dependencies));
  page.setData = (patch) => Object.assign(page.data, patch);
  page.press = () => {};
  page.data.canControl = true;
  page.photoSessionId = 'call';
  page.backend = { sendPhoto: () => assert.fail('A timed-out photo must not be sent') };
  const capture = page.takePhoto();
  page.onHide();
  timeout();
  assert.ok(captureSignal.aborted);
  page.onShow();
  shot.resolve('late photo');
  await capture;
  assert.equal(page.data.photoStatus, 'Photo timed out. Try again.');
  assert.equal(page.data.photoBusy, false);
});

test('the optional camera trial captures on confirmation before voice and labels each upload', async () => {
  const events = [];
  const captures = [];
  const uploads = [];
  const backend = {
    async createSession() {
      events.push('reserve');
      return { id: 'same-call', captionMode: 'relay' };
    },
    async sendPhoto({ sessionId, image, capturePhase }) {
      uploads.push([sessionId, image, capturePhase]);
    },
  };
  const dependencies = {
    ...presentation,
    getCallCopy,
    configuration: { provider: 'agora', photoFirstTrial: true },
    createHttpVoiceBackend: () => backend,
    setInterval: () => 23,
    clearInterval: () => {},
    capturePhoto: async () => {
      events.push('camera');
      const capture = Promise.withResolvers();
      captures.push(capture);
      const photo = await capture.promise;
      events.push('camera released');
      return photo;
    },
    createAgoraVoiceSession({ backend }) {
      events.push('voice created');
      const session = new EventTarget();
      let state = { lifecycle: 'idle' };
      session.getState = () => state;
      session.start = async () => {
        events.push('voice started');
        state = { lifecycle: 'starting' };
        session.dispatchEvent(new Event('statechange'));
        await backend.createSession({});
        state = { lifecycle: 'running', media: 'connected', audio: 'running' };
        session.dispatchEvent(new Event('statechange'));
      };
      session.stop = () => {};
      return session;
    },
  };
  const page = new Function(...Object.keys(dependencies), source)(...Object.values(dependencies));
  page.setData = (patch) => Object.assign(page.data, patch);
  page.press = () => {};
  page.refreshAudio = () => {};
  page.pollCaptions = () => {};
  page.onLoad();
  page.onShow();
  page.onKeyUp({ code: 'GlobalHook' });
  assert.deepEqual(events, []);

  const opening = page.connect();
  page.onKeyUp({ code: 'Enter', preventDefault: () => {} });
  assert.deepEqual(events, ['camera']);
  page.onHide();
  captures[0].resolve('before');
  await new Promise(setImmediate);
  assert.deepEqual(events, ['camera', 'camera released']);
  page.onShow();
  await opening;
  assert.deepEqual(events, [
    'camera',
    'camera released',
    'voice created',
    'voice started',
    'reserve',
  ]);
  assert.deepEqual(uploads, [['same-call', 'before', 'before-call']]);
  assert.equal(page.preCallImage, null);
  assert.equal(page.data.photoStatus, 'Photo received. Ask your question.');

  const during = page.takePhoto();
  captures[1].resolve('during');
  await during;
  assert.deepEqual(uploads[1], ['same-call', 'during', 'during-call']);
  page.onUnload();
});

test('leaving a pending pre-call trial clears any photo and never starts voice', async () => {
  const capture = Promise.withResolvers();
  const dependencies = {
    ...presentation,
    getCallCopy,
    configuration: { provider: 'agora', photoFirstTrial: true },
    capturePhoto: () => capture.promise,
    createAgoraVoiceSession: () => assert.fail('voice should not be started'),
  };
  const page = new Function(...Object.keys(dependencies), source)(...Object.values(dependencies));
  page.setData = (patch) => Object.assign(page.data, patch);
  page.press = () => {};
  const opening = page.connect();
  page.onHide();
  capture.resolve('discarded');
  await new Promise(setImmediate);
  assert.equal(page.preCallImage, 'discarded');
  page.onUnload();
  await opening;
  assert.equal(page.preCallImage, null);
});

test('one explicit tap warms the embedded camera and uploads one photo', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const shots = [];
  const uploads = [];
  const deps = {
    ...presentation,
    getCallCopy,
    configuration: { provider: 'agora', cameraCapture: 'ink-camera' },
    wx: {},
    captureInkPhoto: () => {
      const shot = Promise.withResolvers();
      shots.push(shot);
      return shot.promise;
    },
    capturePhoto: () => assert.fail('The selected camera cannot silently fall back.'),
  };
  function createPage() {
    const page = new Function(...Object.keys(deps), source)(...Object.values(deps));
    page.setData = (patch) => Object.assign(page.data, patch);
    page.press = () => {};
    Object.assign(page.data, {
      active: true,
      canControl: true,
      photoReady: true,
      phase: 'listening',
    });
    page.photoSessionId = 'call';
    page.backend = {
      sendPhoto: async ({ sessionId, image, capturePhase }) =>
        uploads.push([sessionId, image, capturePhase]),
    };
    return page;
  }
  const key = (page, code) => page.onKeyUp({ code, preventDefault() {} });
  const page = createPage();
  key(page, 'GlobalHook');
  key(page, 'ArrowDown');
  key(page, 'ArrowUp');
  t.mock.timers.tick(1000);
  assert.equal(page.data.cameraOpen, false);
  assert.equal(shots.length, 0);
  key(page, 'Enter');
  page.activatePhotoControl();
  assert.equal(page.data.cameraOpen, true);
  assert.equal(page.data.photoStatus, 'Taking photo…');
  t.mock.timers.tick(600);
  key(page, 'Enter');
  assert.equal(shots.length, 0);
  t.mock.timers.tick(100);
  await new Promise(setImmediate);
  assert.equal(shots.length, 1);
  shots[0].resolve('confirmed WebP');
  await new Promise(setImmediate);
  assert.deepEqual(uploads, [['call', 'confirmed WebP', 'ink-camera']]);
  assert.equal(page.data.cameraOpen, false);
  assert.equal(page.data.photoStatus, 'Photo received. Ask your question.');

  for (const duringWarmup of [true, false]) {
    for (const cancel of ['back', 'hide', 'stop', 'change session', 'timeout', 'unload']) {
      const next = createPage();
      const count = shots.length;
      key(next, 'Enter');
      if (!duringWarmup) {
        t.mock.timers.tick(700);
        await new Promise(setImmediate);
        assert.equal(shots.length, count + 1);
      }
      if (cancel === 'back') key(next, 'Backspace');
      if (cancel === 'hide') next.onHide();
      if (cancel === 'stop') next.stop();
      if (cancel === 'change session') next.photoSessionId = 'another';
      if (cancel === 'timeout') t.mock.timers.tick(45000);
      if (cancel === 'unload') next.onUnload();
      t.mock.timers.tick(1000);
      await new Promise(setImmediate);
      if (duringWarmup) assert.equal(shots.length, count);
      else shots.at(-1).resolve('discarded');
      await new Promise(setImmediate);
      assert.equal(uploads.length, 1);
    }
  }
});

test('one tap returns from old captions to live, and hangup keeps the transcript for review', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const voice = new EventTarget();
  let state = { lifecycle: 'idle' };
  voice.getState = () => state;
  voice.start = async () => {};
  voice.stop = () => {
    state = { lifecycle: 'stopped' };
    voice.dispatchEvent(new Event('statechange'));
  };
  const dependencies = {
    ...presentation,
    getCallCopy,
    configuration: { provider: 'agora', cameraCapture: 'ink-camera' },
    createAgoraVoiceSession: () => voice,
  };
  const page = new Function(...Object.keys(dependencies), source)(...Object.values(dependencies));
  page.setData = (patch) => Object.assign(page.data, patch);
  page.press = () => {};
  const key = (code) => {
    t.mock.timers.tick(650);
    let consumed = false;
    page.onKeyUp({ code, preventDefault: () => (consumed = true) });
    return consumed;
  };
  await page.startVoice();
  Object.assign(page.data, {
    active: true,
    canControl: true,
    photoReady: true,
    phase: 'listening',
  });
  page.showCaptions(
    [
      {
        id: 'assistant:1:0',
        role: 'assistant',
        text: 'First stop. ' + 'Next station. '.repeat(19),
      },
    ],
    'live',
  );
  page.takePhoto = () => assert.fail('Browsing or returning to live must not take a photo');
  assert.ok(page.data.captionTotal > 1);
  const firstPage = page.data.captionPage;
  assert.ok(key('ArrowDown'));
  assert.equal(page.data.captionPage, firstPage);
  assert.equal(page.data.controlFocus, 'captions');
  assert.ok(key('Enter'));
  assert.equal(page.data.readingCaptions, true);
  key('ArrowUp');
  const held = page.data.captionLines.join(' ');
  page.showCaptions(
    [{ id: 'assistant:2:0', role: 'assistant', text: 'Change at Sadang.' }],
    'live',
  );
  assert.equal(page.data.captionLines.join(' '), held);
  assert.ok(key('Enter'));
  page.activateSelection();
  assert.equal(page.data.readingCaptions, false);
  assert.equal(page.data.controlFocus, 'captions');
  assert.equal(page.data.captionPage, page.data.captionTotal);
  assert.equal(page.data.captionFollowing, true);
  assert.equal(page.data.captionLines.join(' '), 'Change at Sadang.');

  page.showCaptions([{ id: 'user:3:0', role: 'user', text: 'Thank you.' }], 'live');
  t.mock.timers.tick(2300);
  page.renderCaptions(Date.now());
  assert.equal(page.data.captionPage, page.data.captionTotal);
  assert.match(page.data.captionLines.join(' '), /^Thank/);
  assert.ok(key('ArrowDown'));
  assert.equal(page.data.controlFocus, 'end');
  assert.ok(key('Enter'));
  assert.equal(page.data.reviewAfterCall, true);
  assert.equal(page.data.controlFocus, 'start');
  assert.ok(key('ArrowDown'));
  assert.ok(key('Enter'));
  assert.equal(page.data.readingCaptions, true);
  assert.ok(key('ArrowUp'));
  assert.ok(key('Enter'));
  assert.equal(page.data.readingCaptions, false);
  key('ArrowUp');
  assert.ok(key('Enter'));
  assert.equal(page.data.captionTotal, 0);
  assert.equal(page.data.reviewAfterCall, false);
  page.onUnload();
});

test('a rejected dark photo closes the viewfinder and leaves the same call ready to retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dependencies = {
    ...presentation,
    getCallCopy,
    configuration: { provider: 'agora', cameraCapture: 'ink-camera' },
    wx: {},
    captureInkPhoto: async () => 'dark fixture',
  };
  const page = new Function(...Object.keys(dependencies), source)(...Object.values(dependencies));
  page.setData = (patch) => Object.assign(page.data, patch);
  page.press = () => {};
  Object.assign(page.data, {
    active: true,
    canControl: true,
    photoReady: true,
    phase: 'listening',
  });
  page.photoSessionId = 'call';
  page.backend = {
    async sendPhoto() {
      throw Object.assign(new Error('Photo rejected'), { code: 'PHOTO_DARK' });
    },
  };
  const photo = page.takePhoto();
  t.mock.timers.tick(700);
  await photo;
  assert.equal(page.data.photoStatus, 'Photo is too dark. Try again.');
  assert.equal(page.data.cameraOpen, false);
  assert.equal(page.data.photoBusy, false);
  assert.equal(page.photoSessionId, 'call');
  const retry = page.takePhoto();
  assert.equal(page.data.cameraOpen, true);
  page.cancelPhoto();
  await retry;
});

test('root Back releases a starting or running voice session before requesting host close', async (t) => {
  for (const phase of ['connecting', 'photo upload']) {
    await t.test(phase, async (t) => {
      const connected = deferred();
      const runtime = fakeRuntime(t, {
        waitForConnection: () => (phase === 'connecting' ? connected.promise : Promise.resolve()),
      });
      const stopResponse = deferred(),
        photoResponse = deferred(),
        pollResponse = deferred();
      let photoSignal,
        pollSignal,
        closes = 0,
        stops = 0;
      const service = backend(runtime, {
        async createSession() {
          return { id: 'reservation-1', whip: connection, captionMode: 'relay' };
        },
        async stopSession() {
          stops++;
          return stopResponse.promise;
        },
        async sendPhoto({ signal }) {
          photoSignal = signal;
          return photoResponse.promise;
        },
        async getCaptions({ signal }) {
          pollSignal = signal;
          return pollResponse.promise;
        },
      });
      const deps = {
        ...presentation,
        getCallCopy,
        createAgoraVoiceSession,
        createHttpVoiceBackend: () => service,
        capturePhoto: async () => 'test photo',
        configuration: { provider: 'agora' },
        window: {
          close() {
            closes++;
          },
        },
      };
      const page = new Function(...Object.keys(deps), source)(...Object.values(deps));
      page.setData = (patch) => Object.assign(page.data, patch);
      page.onLoad();
      t.after(() => {
        stopResponse.resolve({ stopped: true });
        connected.resolve();
        pollResponse.resolve({ messages: [], revision: 0 });
        photoResponse.resolve({});
        page.onUnload();
      });
      const opening = page.connect();
      await tick();
      let upload;
      if (phase === 'connecting') assert.equal(page.voice.getState().lifecycle, 'starting');
      else {
        await opening;
        upload = page.takePhoto();
        await tick();
        assert.ok(photoSignal && pollSignal);
      }
      const key = (code) => {
        let consumed = false;
        page.onKeyUp({
          code,
          preventDefault: () => {
            consumed = true;
          },
        });
        return consumed;
      };
      assert.equal(key('Backspace'), true);
      assert.equal(runtime.streams[0].getTracks()[0].readyState, 'ended');
      assert.equal(key('Backspace'), true);
      assert.equal(key('Enter'), true);
      if (upload) {
        assert.ok(photoSignal.aborted);
        assert.ok(pollSignal.aborted);
        photoResponse.resolve({});
        pollResponse.resolve({ revision: 1, messages: [] });
        await upload;
        assert.doesNotMatch(page.data.photoStatus, /Photo received/);
        assert.equal(page.captionRetry, null);
      }
      await tick();
      assert.equal(runtime.whips[0].peerConnection.connectionState, 'closed');
      assert.equal(runtime.audios[0].state, 'closed');
      assert.equal(stops, 1);
      assert.equal(closes, 0);
      connected.resolve();
      stopResponse.resolve({ stopped: true });
      await opening;
      await tick();
      assert.equal(closes, 1);
      assert.equal(page.data.reviewAfterCall, false);
      page.onUnload();
      await tick();
      assert.equal(stops, 1);
      assert.equal(closes, 1);
      if (phase === 'connecting') assert(!runtime.order.includes('agent.start'));
    });
  }
});

test('idle and ended review use system Back, and a host without window.close still releases the call', async () => {
  let closes = 0,
    stops = 0;
  const deps = {
    ...presentation,
    getCallCopy,
    configuration: { provider: 'agora' },
    window: { close: () => closes++ },
  };
  const page = new Function(...Object.keys(deps), source)(...Object.values(deps));
  page.setData = (patch) => Object.assign(page.data, patch);
  let prevented = 0;
  const key = () => page.onKeyUp({ code: 'Backspace', preventDefault: () => prevented++ });
  key();
  page.reader = presentation.createCaptionReader();
  Object.assign(page.data, { readingCaptions: true, reviewAfterCall: true });
  key();
  assert.equal(prevented, 0);
  assert.equal(closes, 0);
  delete deps.window.close;
  Object.assign(page.data, { active: true, readingCaptions: false, reviewAfterCall: false });
  page.voice = { stop: () => stops++ };
  key();
  page.onUnload();
  await tick();
  assert.equal(prevented, 0);
  assert.equal(stops, 1);
  assert.equal(closes, 0);
});

test('Gemini reservations expose the right controls and seal each live view on stop, background, disconnect or exit', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1000 });
  let mode = 'voice-only';
  let state, voice;
  const views = [];
  const updates = [];
  const backend = {
    createSession: async () => ({ id: 'glasses', visionMode: mode, captionMode: 'unavailable' }),
    updateView: async (packet) => updates.push(packet),
  };
  const dependencies = {
    ...presentation,
    getCallCopy,
    configuration: { provider: 'agora' },
    wx: {},
    streamLiveView: async (view) => {
      views.push(view);
    },
    createHttpVoiceBackend: () => backend,
    createAgoraVoiceSession({ backend }) {
      voice = new EventTarget();
      state = { lifecycle: 'idle' };
      voice.getState = () => state;
      voice.getTranscripts = async () => [];
      voice.start = async () => {
        await backend.createSession({});
        state = { lifecycle: 'running', media: 'connected', audio: 'running' };
        voice.dispatchEvent(new Event('statechange'));
      };
      voice.stop = async () => {};
      return voice;
    },
  };
  const page = new Function(...Object.keys(dependencies), source)(...Object.values(dependencies));
  page.setData = (patch) => Object.assign(page.data, patch);
  page.refreshAudio = () => {};
  page.onLoad();
  page.onShow();
  await page.connect();
  const tap = () => {
    t.mock.timers.tick(600);
    page.onKeyUp({ code: 'Enter', preventDefault() {} });
  };
  const swipe = () => page.onKeyUp({ code: 'ArrowDown', preventDefault() {} });
  assert.equal(page.data.controlFocus, 'captions');
  swipe();
  assert.equal(page.data.controlFocus, 'end');
  swipe();
  assert.equal(page.data.controlFocus, 'captions');
  tap();
  assert.equal(page.data.readingCaptions, true);
  assert.equal(views.length, 0);

  mode = 'live';
  await page.startVoice();
  assert.equal(page.data.controlFocus, 'photo');
  assert.equal(views.length, 0);
  tap();
  assert.equal(page.data.viewState, 'starting');
  assert.equal(page.data.viewPreview, true);
  await views[0].send(1, 'same-frame');
  views[0].onReceived();
  assert.equal(page.data.viewState, 'on');
  swipe();
  tap();
  assert.equal(page.data.readingCaptions, true);
  assert.equal(views[0].signal.aborted, false);
  tap();
  page.activateSelection('photo');
  t.mock.timers.tick(600);
  page.data.speakerMuted = true;
  page.toggleSpeaker = () => assert.fail('The camera must turn off before restoring sound');
  page.selectPhoto();
  page.data.speakerMuted = false;
  assert.equal(views[0].signal.aborted, true);
  assert.equal(page.data.viewState, 'off');
  assert.equal(page.data.viewPreview, false);

  for (const stop of ['hide', 'disconnect', 'timeout', 'unload']) {
    t.mock.timers.tick(600);
    page.selectPhoto();
    assert.equal(page.data.viewState, 'starting');
    const view = views.at(-1);
    switch (stop) {
      case 'hide':
        page.onHide();
        page.onShow();
        break;
      case 'disconnect':
        state.media = 'disconnected';
        voice.dispatchEvent(new Event('statechange'));
        state.media = 'connected';
        voice.dispatchEvent(new Event('statechange'));
        break;
      case 'timeout':
        t.mock.timers.tick(18000);
        assert.match(page.data.photoStatus, /timed out/);
        break;
      case 'unload':
        page.onUnload();
        break;
    }
    assert.equal(view.signal.aborted, true);
    view.onReceived();
    if (stop !== 'unload') assert.equal(page.data.viewState, 'off');
  }
  assert.deepEqual(
    updates.filter(({ sequence }) => sequence === 0).map(({ epoch }) => epoch),
    [1, 2, 3, 4, 5],
  );
  assert.equal(updates[0].signal.aborted, true);
});
