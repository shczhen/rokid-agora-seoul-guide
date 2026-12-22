import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createAgoraVoiceSession } from '../src/voice.js';
import { backend, connection, deferred, fakeRuntime, tick } from './helpers.js';
import { copy } from '../examples/agent/pages/call/copy.js';
import * as presentation from '../examples/agent/pages/call/presentation.js';
import * as navigation from '../examples/agent/pages/call/navigation.js';
import * as tools from '../examples/agent/pages/call/tools.js';
import { createCaptionReader } from '../examples/agent/pages/call/captions.js';

// Run the real page script. Only its imports are replaced.
const source = (
  await readFile(new URL('../examples/agent/pages/call/index.ink', import.meta.url), 'utf8')
)
  .match(/<script setup>([\s\S]*?)<\/script>/)[1]
  .replace(/^\s*import[\s\S]*?;\n/gm, '')
  .replace('export default', 'return');

function mount(overrides = {}) {
  const dependencies = {
    ...presentation,
    ...navigation,
    ...tools,
    copy,
    createCaptionReader,
    configuration: {},
    wx: {},
    createWorkerTranscripts: () => ({}),
    ...overrides,
  };
  const page = new Function(...Object.keys(dependencies), source)(...Object.values(dependencies));
  page.setData = (patch) => Object.assign(page.data, patch);
  return page;
}

const running = { lifecycle: 'running', media: 'connected', audio: 'running' };
const flush = () => new Promise(setImmediate);

/** A page with a scripted voice session. Time only moves when the test says so. */
function open(t, { visionMode, configuration, ...overrides } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1000 });
  const call = {
    starts: 0,
    stops: 0,
    images: [],
    views: [],
    state: { lifecycle: 'idle' },
    text: { status: 'connected' },
    snapshot: [],
  };
  const service = {
    createSession: async () => ({ id: 'call-1', ...(visionMode ? { visionMode } : {}) }),
    updateView: async (packet) => {
      call.views.push(packet);
      return packet;
    },
    findRoute: (request) => call.findRoute(request),
  };
  const page = mount({
    ...(configuration ? { configuration } : {}),
    createHttpVoiceBackend: () => service,
    createAgoraVoiceSession(options) {
      const voice = new EventTarget();
      call.voice = voice;
      call.tools = options.tools;
      call.set = (state) => {
        call.state = state;
        voice.dispatchEvent(new Event('statechange'));
      };
      call.say = (...messages) => {
        call.snapshot = messages;
        voice.dispatchEvent(new Event('transcriptchange'));
      };
      voice.getState = () => call.state;
      voice.getAudioLevels = () => ({ local: -60, remote: -60 });
      voice.getTranscripts = async () => [];
      voice.getTranscriptSnapshot = () => call.snapshot;
      voice.getTranscriptState = () => call.text;
      voice.sendImage = async (image) => call.images.push(image);
      voice.start = async () => {
        call.starts++;
        call.set({ lifecycle: 'starting' });
        await call.connecting;
        await options.backend.createSession({});
        call.set(running);
      };
      voice.stop = async () => {
        call.stops++;
        call.set({ lifecycle: 'stopped' });
      };
      return voice;
    },
    ...overrides,
  });
  page.onLoad();
  page.onShow();
  t.after(() => page.onUnload());
  const key = (code) => page.onKeyUp({ code, preventDefault() {} });
  return {
    call,
    page,
    key,
    // Let the debounce after the previous press pass, then press.
    tap: () => {
      t.mock.timers.tick(600);
      key('Enter');
    },
    swipe: () => key('ArrowDown'),
    // Captions reveal at reading speed, one clock tick at a time.
    read: (ms) => {
      for (let elapsed = 0; elapsed < ms; elapsed += 100) t.mock.timers.tick(100);
    },
    buttons: () => Object.keys(page.data.show),
  };
}

test('one press on the Ready screen starts exactly one call', async (t) => {
  const { call, page, key, buttons } = open(t);
  assert.deepEqual(buttons(), ['start']);
  assert.equal(page.data.title, 'Ready');
  // Some hosts deliver a temple key and a tap for the same press.
  key('Enter');
  page.activate({ type: 'tap' });
  page.selectStart();
  await flush();
  assert.equal(call.starts, 1);
  assert.deepEqual(buttons(), ['photo', 'captions', 'end']);
  assert.equal(page.data.controlFocus, 'photo');
  assert.equal(page.data.title, 'Listening');
});

test('while connecting the only control is Cancel, and it ends the call', async (t) => {
  const { call, page, tap, buttons } = open(t);
  const connecting = (call.connecting = deferred()).promise;
  call.connecting = connecting;
  tap();
  await flush();
  assert.equal(page.data.phase, 'connecting');
  assert.deepEqual(buttons(), ['end']);
  assert.equal(page.data.controlFocus, 'end');
  tap();
  assert.equal(call.stops, 1);
  await flush();
  assert.deepEqual(buttons(), ['start']);
  assert.equal(page.data.reviewAfterCall, false);
});

test('swipes move the cursor through the running controls and wrap', async (t) => {
  const { page, tap, swipe, key } = open(t);
  tap();
  await flush();
  const seen = [page.data.controlFocus];
  for (let i = 0; i < 3; i++) {
    swipe();
    seen.push(page.data.controlFocus);
  }
  assert.deepEqual(seen, ['photo', 'captions', 'end', 'photo']);
  key('ArrowUp');
  assert.equal(page.data.controlFocus, 'end');
  assert.equal(page.data.swipeHint, true);
});

test('Take photo warms the camera, shrinks the photo and sends it once', async (t) => {
  const shots = [];
  const { call, page, tap, key } = open(t, {
    captureInkPhoto: () => {
      shots.push(deferred());
      return shots.at(-1).promise;
    },
    // The glasses shrink the photo before it travels over Signaling.
    encodeForSignaling: async (photo) => `small ${photo}`,
  });
  tap();
  await flush();
  tap();
  assert.equal(page.data.cameraOpen, true);
  assert.equal(page.data.notice, 'Taking photo…');
  assert.deepEqual(Object.keys(page.data.show), []);
  // A second press during the warm-up does not take a second photo.
  t.mock.timers.tick(600);
  key('Enter');
  assert.equal(shots.length, 0);
  t.mock.timers.tick(100);
  await flush();
  assert.equal(shots.length, 1);
  shots[0].resolve('sign');
  await flush();
  assert.deepEqual(call.images, ['small sign']);
  assert.equal(page.data.cameraOpen, false);
  assert.equal(page.data.photoBusy, false);
  assert.equal(page.data.notice, 'Photo received. Ask your question.');
  // The notice clears by itself.
  t.mock.timers.tick(4600);
  assert.equal(page.data.notice, '');

  for (const leave of ['hide', 'timeout', 'end']) {
    tap();
    t.mock.timers.tick(700);
    await flush();
    assert.equal(shots.length > 1 && page.data.cameraOpen, true, `${leave}: camera opened`);
    if (leave === 'hide') page.onHide();
    if (leave === 'timeout') t.mock.timers.tick(45000);
    if (leave === 'end') page.stop();
    shots.at(-1).resolve('late');
    await flush();
    assert.equal(call.images.length, 1, `${leave} discards the photo`);
    assert.equal(page.data.cameraOpen, false);
    assert.equal(page.data.photoBusy, false);
    if (leave === 'timeout') assert.equal(page.data.notice, 'Photo timed out. Try again.');
    if (leave === 'hide') page.onShow();
  }
});

test('a photo that cannot be used tells the wearer why', async (t) => {
  let failure = Object.assign(new Error('Photo is too dark.'), { code: 'PHOTO_DARK' });
  const { call, page, tap } = open(t, {
    captureInkPhoto: async () => 'frame',
    encodeForSignaling: async () => {
      throw failure;
    },
  });
  tap();
  await flush();
  const shoot = async () => {
    tap();
    t.mock.timers.tick(700);
    await flush();
    await flush();
    return page.data.notice;
  };
  assert.equal(await shoot(), 'Photo is too dark. Try again.');
  failure = Object.assign(new Error('internal detail'), { code: 'SYSTEM_TOO_OLD' });
  assert.equal(await shoot(), 'Photos need a newer glasses system.');
  failure = new Error('Photo provider returned an internal detail.');
  assert.equal(await shoot(), 'Could not take photo. Try again.');
  // Photos travel over the live text connection. Without it the camera does not open.
  call.text = { status: 'disconnected' };
  tap();
  assert.equal(page.data.notice, 'Photos unavailable right now. Try again.');
  assert.equal(page.data.cameraOpen, false);
  assert.deepEqual(call.images, []);
});

test('captions can be read during the call and after it ends', async (t) => {
  const { call, page, tap, swipe, read, buttons } = open(t);
  tap();
  await flush();
  call.say(
    { id: 'user:1:0', role: 'user', text: 'What does this sign say?', status: 'final' },
    { id: 'assistant:1:0', role: 'assistant', text: 'Exit 5 is closed.', status: 'final' },
  );
  read(20000);
  assert.equal(page.data.captionSpeaker, 'assistant');
  assert.deepEqual(page.data.captionLines, ['Exit 5 is closed.']);

  swipe();
  tap();
  assert.equal(page.data.readingCaptions, true);
  assert.deepEqual(buttons(), ['back']);
  page.onKeyUp({ code: 'ArrowUp', preventDefault() {} });
  assert.deepEqual(page.data.captionLines, ['What does this sign say?']);
  assert.equal(page.data.captionPage, 1);
  tap();
  assert.equal(page.data.readingCaptions, false);
  assert.equal(page.data.controlFocus, 'captions');
  assert.deepEqual(page.data.captionLines, ['Exit 5 is closed.']);

  swipe();
  tap();
  await flush();
  assert.equal(call.stops, 1);
  assert.equal(page.data.reviewAfterCall, true);
  assert.deepEqual(buttons(), ['start', 'captions']);
  assert.equal(page.data.controlFocus, 'start');
  tap();
  await flush();
  assert.equal(call.starts, 2);
  assert.equal(page.data.captionPage, 0);
  assert.equal(page.data.reviewAfterCall, false);
});

test('when the host pauses audio, the first control brings the sound back', async (t) => {
  const { call, page, tap, buttons } = open(t, { visionMode: 'voice-only' });
  tap();
  await flush();
  assert.deepEqual(buttons(), ['captions', 'end']);
  let resumed = 0;
  call.voice.resumeAudio = async () => resumed++;
  call.set({ ...running, audio: 'suspended' });
  assert.equal(page.data.title, 'Paused');
  assert.deepEqual(buttons(), ['resume', 'captions', 'end']);
  t.mock.timers.tick(600);
  page.selectResume();
  assert.equal(resumed, 1);
});

test('root Back releases a starting or running voice session before requesting host close', async (t) => {
  for (const phase of ['connecting', 'photo upload']) {
    await t.test(phase, async (t) => {
      const connected = deferred();
      const runtime = fakeRuntime(t, {
        waitForConnection: () => (phase === 'connecting' ? connected.promise : Promise.resolve()),
      });
      const stopResponse = deferred(),
        photoResponse = deferred();
      let photoStarted = false,
        textClosed = false,
        closes = 0,
        stops = 0;
      const service = backend(runtime, {
        async createSession() {
          return { id: 'reservation-1', whip: connection, rtm: {} };
        },
        async stopSession() {
          stops++;
          return stopResponse.promise;
        },
      });
      const page = mount({
        createAgoraVoiceSession,
        createHttpVoiceBackend: () => service,
        captureInkPhoto: async () => 'test photo',
        encodeForSignaling: async () => 'small photo',
        // Captions and photos share the Worker's live text connection.
        createWorkerTranscripts: () => ({
          connect({ onState }) {
            onState({ status: 'connected' });
            return {
              ready: Promise.resolve(),
              close: async () => {
                textClosed = true;
              },
              sendImage() {
                photoStarted = true;
                return photoResponse.promise;
              },
            };
          },
        }),
        // Skip the camera warm-up.
        setTimeout: (callback, ms, ...rest) => setTimeout(callback, ms === 700 ? 0 : ms, ...rest),
        window: {
          close() {
            closes++;
          },
        },
      });
      page.onLoad();
      t.after(() => {
        stopResponse.resolve({ stopped: true });
        connected.resolve();
        photoResponse.resolve('unavailable');
        page.onUnload();
      });
      const opening = page.connect();
      await tick();
      let upload;
      if (phase === 'connecting') assert.equal(page.voice.getState().lifecycle, 'starting');
      else {
        await opening;
        upload = page.takePhoto();
        await new Promise((resolve) => setTimeout(resolve, 5));
        assert.ok(photoStarted);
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
        // A receipt that arrives after the wearer left must not announce success.
        photoResponse.resolve('received');
        await upload;
        assert.doesNotMatch(page.data.notice, /Photo received/);
        assert.ok(textClosed);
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

test('an idle page leaves Back to the system', async (t) => {
  const { page } = open(t);
  let prevented = 0;
  page.onKeyUp({ code: 'Backspace', preventDefault: () => prevented++ });
  assert.equal(prevented, 0);
  assert.equal(page.data.closing, false);
});

// The Gemini Live profile is kept but has not been run on the glasses.
test('a Live view reservation offers Live view and closes the camera on every exit', async (t) => {
  const streams = [];
  const { call, page, tap, buttons } = open(t, {
    visionMode: 'live',
    streamLiveView: async (view) => {
      streams.push(view);
    },
  });
  tap();
  await flush();
  assert.deepEqual(buttons(), ['photo', 'captions', 'end']);
  for (const leave of ['camera off', 'hide', 'disconnect', 'timeout', 'end']) {
    tap();
    const view = streams.at(-1);
    assert.equal(page.data.viewState, 'starting', leave);
    await view.send(1, 'frame');
    view.onReceived();
    assert.equal(page.data.viewState, 'on');
    if (leave === 'camera off') tap();
    if (leave === 'hide') page.onHide();
    if (leave === 'disconnect') call.set({ ...running, media: 'disconnected' });
    if (leave === 'timeout') t.mock.timers.tick(18000);
    if (leave === 'end') page.stop();
    assert.equal(view.signal.aborted, true, leave);
    assert.equal(page.data.viewState, 'off');
    await flush();
    // Sequence zero tells the backend to drop the last frame.
    assert.equal(call.views.at(-1).sequence, 0);
    if (leave === 'hide') page.onShow();
    if (leave === 'disconnect') call.set(running);
    if (leave === 'timeout') assert.equal(page.data.notice, 'Live view timed out. Try again.');
  }
});

test('walking directions share the lens with captions until the wearer stops them', async (t) => {
  const route = {
    destination: { name: 'Deoksugung Palace' },
    distanceMeters: 400,
    durationSeconds: 300,
    points: [
      [37.5759, 126.9769],
      [37.5777, 126.9769],
      [37.5795, 126.9769],
    ],
    steps: [
      { instruction: 'Walk north.', distanceMeters: 200, turn: 'straight', at: 0 },
      { instruction: 'Turn left onto Sajik-ro.', distanceMeters: 200, turn: 'left', at: 1 },
    ],
    map: { tileURL: 'https://tiles.test/{z}/{x}/{y}.pbf' },
  };
  const { call, page, tap, read, buttons } = open(t, {
    configuration: {
      directions: true,
      directionsStart: { latitude: 37.5759, longitude: 126.9769 },
    },
  });
  const requests = [];
  call.findRoute = async (request) => {
    requests.push(request);
    return route;
  };
  tap();
  await flush();
  const [showRoute, stopRoute] = call.tools;
  const { signal } = new AbortController();
  const summary = await showRoute.execute({ destination: 'Deoksugung Palace' }, { signal });
  assert.equal(requests[0].sessionId, 'call-1');
  assert.deepEqual(requests[0].origin, { latitude: 37.5759, longitude: 126.9769 });
  assert.deepEqual(summary.firstSteps, ['Turn left onto Sajik-ro.']);
  assert.equal(page.data.routeShown, true);
  assert.deepEqual(buttons(), ['photo', 'captions', 'route', 'end']);
  assert.deepEqual([page.data.navTurn, page.data.navDistance], ['left', '200 m']);

  // The demonstration walks the route: six metres a second by default.
  t.mock.timers.tick(10000);
  assert.equal(page.data.navDistance, '140 m');
  assert.ok(page.data.navPercent > 10 && page.data.routeLatitude > 37.5759);
  // A question during the walk appears beside the map and does not remove it.
  call.say({ id: 'user:1:0', role: 'user', text: 'Is the palace open today?', status: 'final' });
  read(8000);
  assert.equal(page.data.routeShown, true);
  assert.deepEqual(page.data.captionLines, ['Is the palace open today?']);

  t.mock.timers.tick(600);
  page.selectRoute();
  assert.equal(page.data.routeShown, false);
  assert.deepEqual(buttons(), ['photo', 'captions', 'end']);

  // A route that arrives after Stop route does not reopen the map.
  const slow = deferred();
  call.findRoute = () => slow.promise;
  const late = showRoute.execute({ destination: 'Seoul Station' }, { signal });
  await flush();
  assert.deepEqual(stopRoute.execute(), { stopped: true });
  slow.resolve(route);
  await late;
  assert.equal(page.data.routeShown, false);

  // Arrival closes the view after a few seconds, and so does the end of the call.
  call.findRoute = async () => route;
  await showRoute.execute({ destination: 'Deoksugung Palace' }, { signal });
  t.mock.timers.tick(66000);
  assert.equal(page.data.navText, 'You have arrived');
  t.mock.timers.tick(9000);
  assert.equal(page.data.routeShown, false);
  await showRoute.execute({ destination: 'Deoksugung Palace' }, { signal });
  page.stop();
  assert.equal(page.data.routeShown, false);
});
