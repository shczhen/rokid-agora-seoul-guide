<script setup>
  import { createAgoraVoiceSession, createHttpVoiceBackend, createWorkerTranscripts } from '../../lib/agora-aiui/voice.js';
  import wx from 'wx';
  import configuration from '../../configuration.js';
  import { copy } from './copy.js';
  import { changedFields, presentCall, presentControls } from './presentation.js';
  import { createCaptionReader } from './captions.js';
  import { captureInkPhoto, encodeForSignaling } from './photo.js';
  import { streamLiveView } from './live-view.js';
  import { createNavigator, presentProgress, presentRoute, routeMapStyle } from './navigation.js';
  import { createRouteTool, createStopRouteTool } from './tools.js';

  // Give the mounted camera a short warm-up before asking the native context for one still.
  function waitForCamera(signal) {
    return new Promise((resolve) => {
      const cancel = () => {
        clearTimeout(timer);
        resolve(false);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', cancel);
        resolve(true);
      }, 700);
      signal.addEventListener('abort', cancel, { once: true });
    });
  }

  // Ink's timer functions reject a missing id.
  const stopTimeout = (id) => id != null && clearTimeout(id);
  const stopInterval = (id) => id != null && clearInterval(id);

  export default {
    data: {
      ...presentCall(),
      copy,
      // Which buttons exist and where the cursor is. See presentControls().
      show: { start: true },
      controlFocus: 'start',
      swipeHint: false,
      closing: false,
      // Captions
      captionSpeaker: '',
      captionLines: [],
      captionPage: 0,
      captionTotal: 0,
      captionsFailed: false,
      readingCaptions: false,
      reviewAfterCall: false,
      // Camera: 'photo' sends single photos. The Gemini Live profile reports 'live' or 'voice-only'.
      visionMode: 'photo',
      cameraOpen: false,
      photoBusy: false,
      notice: '',
      viewState: 'off',
      viewPreview: false,
      // Walking directions
      routeShown: false,
      routeName: '',
      routeGpx: '',
      routeTiles: '',
      routeLatitude: 0,
      routeLongitude: 0,
      routeMapStyle,
      navTurn: 'arrive',
      navDistance: '',
      navText: '',
      navRemaining: '',
      navPercent: 0,
    },

    onLoad() {
      this.unloaded = false;
      this.controls = ['start'];
      this.nextStartAt = 0;
      this.nextControlAt = 0;
      this.readWindowInfo();
      this.backend = createHttpVoiceBackend({
        baseURL: configuration.backendURL,
        allowPrivateHttp: true,
        authorization: configuration.authorization,
      });
      // RTM runs in an Agent Worker. It carries live captions to the page and photos to the agent.
      this.transcripts = createWorkerTranscripts((options) => this.connectWorker('transcripts', options), {
        onActivity: (activity) => {
          if (!this.unloaded) this.cloudActivity = { ...this.cloudActivity, ...activity };
        },
      });
      // Reveal captions at reading speed and clear notices when they expire.
      this.clock = setInterval(() => {
        if (this.unloaded || this.pageHidden) return;
        const now = Date.now();
        if (this.noticeUntil && now >= this.noticeUntil) {
          this.noticeUntil = 0;
          if (!this.data.photoBusy) this.apply({ notice: '' });
        }
        if ((this.data.canControl || this.data.reviewAfterCall) && !this.data.cameraOpen && this.reader) this.renderCaptions(now);
      }, 100);
    },
    onShow() {
      this.readWindowInfo();
      this.pageHidden = false;
    },
    onHide() {
      // The native viewfinder or a permission dialog can temporarily cover this page.
      this.pageHidden = true;
      this.stopLiveView();
      if (this.data.cameraOpen || this.photoController) this.cancelPhoto();
    },
    onUnload() {
      this.unloaded = true;
      void this.releaseForExit();
    },
    readWindowInfo() {
      if (typeof window !== 'undefined' && window.innerWidth > 0 && window.innerHeight > 0) return;
      try {
        if (typeof wx !== 'undefined') this.windowInfo = wx.getWindowInfo?.();
      } catch {
        // Some hosts expose neither window size API.
      }
    },

    // Every page update goes through here, so the buttons and the cursor always match the state.
    apply(patch) {
      const controls = presentControls({ ...this.data, ...patch });
      if (controls.join() !== this.controls.join()) {
        this.controls = controls;
        patch.show = Object.fromEntries(controls.map((control) => [control, true]));
      }
      // A call that just became usable starts with the cursor on its first control.
      const usable = patch.canControl && !this.data.canControl;
      const focus = usable ? controls[0] : (patch.controlFocus ?? this.data.controlFocus);
      patch.controlFocus = controls.includes(focus) ? focus : (controls[0] ?? '');
      patch.swipeHint = controls.length > 1;
      const changed = changedFields(this.data, patch);
      if (Object.keys(changed).length) this.setData(changed);
    },

    // Temple gestures arrive as keys: swipe is ArrowUp/ArrowDown, tap is Enter, double-tap is Back.
    onKeyUp(event) {
      if (this.unloaded || this.pageHidden) return;
      if (this.data.closing) {
        if (event.code !== 'Backspace' || this.closeThroughWindow) event.preventDefault();
        return;
      }
      if (event.code === 'Backspace') {
        // At the root Ink closes on an unhandled Back. Keep the JS context alive
        // while an active call releases its microphone, WHIP and cloud session.
        if (this.data.active || this.photoController || this.data.photoBusy) {
          this.closeThroughWindow = typeof window !== 'undefined' && typeof window.close === 'function';
          if (this.closeThroughWindow) event.preventDefault();
          this.apply({ closing: true });
          this.releaseForExit().then(() => {
            if (this.closeThroughWindow && !this.unloaded) window.close();
          });
        }
        return;
      }
      const swipe = event.code === 'ArrowUp' ? -1 : event.code === 'ArrowDown' ? 1 : 0;
      if (swipe && this.data.readingCaptions) {
        event.preventDefault();
        const now = Date.now();
        this.reader.move(swipe, now);
        this.renderCaptions(now);
      } else if (swipe && this.controls.length > 1) {
        event.preventDefault();
        if (this.data.photoBusy) return;
        const index = this.controls.indexOf(this.data.controlFocus);
        this.apply({ controlFocus: this.controls[(index + swipe + this.controls.length) % this.controls.length] });
      } else if (event.code === 'Enter') {
        event.preventDefault();
        this.activate();
      }
    },
    // A tap anywhere activates the control under the cursor. A tap on a button names it.
    activate(requested) {
      const control = typeof requested === 'string' ? requested : this.data.controlFocus;
      const now = Date.now();
      if (this.unloaded || this.pageHidden || this.data.closing || !this.controls.includes(control)) return;
      // Some hosts deliver both a temple key and a tap for one press.
      if (now < this.nextControlAt || now < this.nextStartAt) return;
      if (control === 'start') return void this.connect();
      if (control === 'end') {
        if (this.data.phase === 'stopping') return;
        this.nextControlAt = now + 350;
        return this.stop();
      }
      if (this.data.busy || this.data.photoBusy) return;
      this.nextControlAt = now + 450;
      this.apply({ controlFocus: control });
      if (control === 'resume') void this.resumeAudio();
      else if (control === 'captions') this.readCaptions();
      else if (control === 'back') this.leaveReading();
      else if (control === 'route') this.hideRoute();
      else if (this.view) this.stopLiveView();
      else if (this.data.visionMode === 'live') this.startLiveView();
      else void this.takePhoto();
    },
    selectStart() { this.activate('start'); },
    selectResume() { this.activate('resume'); },
    selectPhoto() { this.activate('photo'); },
    selectCaptions() { this.activate('captions'); },
    selectBack() { this.activate('back'); },
    selectRoute() { this.activate('route'); },
    selectEnd() { this.activate('end'); },

    // ---- The call
    async connect() {
      const now = Date.now();
      if (this.unloaded || this.pageHidden || this.data.closing || this.data.active || this.data.busy ||
          now < this.nextStartAt || now < this.nextControlAt) return;
      this.nextStartAt = now + 350;
      this.releaseCall();
      this.detachVoice();
      this.reader = createCaptionReader();
      this.captionLayout = '';
      this.liveText = false;
      this.viewEpoch = 0;
      this.speakingUntil = 0;
      this.apply({
        captionSpeaker: '', captionLines: [], captionPage: 0, captionTotal: 0, captionsFailed: false,
        readingCaptions: false, reviewAfterCall: false, notice: '', visionMode: 'photo',
      });
      const backend = this.backend;
      let sessionId;
      let visionMode;
      const voice = createAgoraVoiceSession({
        backend: {
          ...backend,
          async createSession(options) {
            const reservation = await backend.createSession(options);
            sessionId = reservation.id;
            visionMode = reservation.visionMode;
            return reservation;
          },
        },
        timeout: 45000,
        transcripts: this.transcripts,
        audioProfile: configuration.audioProfile,
        tools: configuration.directions
          ? [
              createRouteTool((destination, signal) => this.findRoute(voice, sessionId, destination, signal)),
              createStopRouteTool(() => this.hideRoute()),
            ]
          : [],
      });
      this.voice = voice;
      this.onState = () => {
        if (this.unloaded || this.voice !== voice) return;
        const state = voice.getState();
        if (state.media === 'disconnected') this.stopLiveView();
        if (state.lifecycle !== 'running') {
          this.releaseCall();
          this.speakingUntil = 0;
        }
        this.renderCall(state);
      };
      this.onCaptions = () => {
        if (this.unloaded || this.voice !== voice) return;
        const snapshot = voice.getTranscriptSnapshot();
        const connected = voice.getTranscriptState().status === 'connected';
        if (!connected) this.cloudActivity = {};
        // Keep the history fallback until live text has actually arrived.
        this.liveText = connected && snapshot.length > 0;
        this.showCaptions(snapshot, 'live');
      };
      voice.addEventListener('statechange', this.onState);
      voice.addEventListener('transcriptchange', this.onCaptions);
      voice.addEventListener('transcriptstatechange', this.onCaptions);
      try {
        await voice.start();
        if (this.unloaded || this.voice !== voice || voice.getState().lifecycle !== 'running') return;
        this.sessionId = sessionId;
        this.apply({ visionMode: visionMode || 'photo' });
        this.historyStop = new AbortController();
        const { signal } = this.historyStop;
        // The AI is speaking when its audio is loud enough. Check a few times a second.
        this.levelTimer = setInterval(() => this.renderCall(voice.getState()), 160);
        this.historyTimer = setInterval(() => void this.readHistory(voice, signal), 3000);
      } catch {
        if (this.voice === voice) this.onState();
      }
    },
    renderCall(state) {
      const audible = state.audio === 'running' && state.media === 'connected';
      if (!audible) this.speakingUntil = 0;
      else if (this.voice.getAudioLevels().remote > -46) this.speakingUntil = Date.now() + 450;
      this.apply(presentCall(state, Date.now() < this.speakingUntil, this.cloudActivity?.thinking === true));
    },
    async resumeAudio() {
      try {
        await this.voice?.resumeAudio();
      } catch {
        // The Paused state stays on the lens. The wearer can try again.
      }
    },
    stop() {
      // After a call with captions, the wearer can still read them.
      if (this.data.captionPage) this.apply({ reviewAfterCall: true, readingCaptions: false, controlFocus: 'start' });
      this.releaseCall();
      void this.stopVoice();
    },
    stopVoice() {
      if (!this.voice) return Promise.resolve();
      if (this.stoppingVoice !== this.voice) {
        this.stoppingVoice = this.voice;
        this.voiceCleanup = (async () => {
          try { await this.voice.stop(); } catch { /* The host must still be able to close. */ }
        })();
      }
      return this.voiceCleanup;
    },
    detachVoice() {
      if (!this.voice || !this.onState) return;
      this.voice.removeEventListener('statechange', this.onState);
      this.voice.removeEventListener('transcriptchange', this.onCaptions);
      this.voice.removeEventListener('transcriptstatechange', this.onCaptions);
    },
    // Everything that belongs to one call: camera, route, notices and timers.
    releaseCall() {
      this.stopLiveView();
      this.cancelPhoto();
      this.hideRoute();
      this.cloudActivity = {};
      this.sessionId = null;
      if (this.noticeUntil && !this.unloaded) {
        this.noticeUntil = 0;
        this.apply({ notice: '' });
      }
      stopInterval(this.levelTimer);
      stopInterval(this.historyTimer);
      this.levelTimer = this.historyTimer = null;
      this.historyStop?.abort();
      this.historyStop = null;
    },
    releaseForExit() {
      stopInterval(this.clock);
      this.clock = null;
      this.reader = null;
      this.releaseCall();
      this.detachVoice();
      return this.stopVoice();
    },

    // ---- Captions
    showCaptions(messages, source) {
      if (!this.reader || !messages.length) return;
      this.reader.ingest(messages, source);
      if (this.data.captionsFailed) this.apply({ captionsFailed: false });
      if (!this.pageHidden && !this.data.cameraOpen) this.renderCaptions(Date.now());
    },
    renderCaptions(now) {
      const width = typeof window !== 'undefined' && window.innerWidth || this.windowInfo?.windowWidth || 448;
      const height = typeof window !== 'undefined' && window.innerHeight || this.windowInfo?.windowHeight || 170;
      // Beside the route map there is room for two short lines. Otherwise the header, controls,
      // padding and gaps take 62px and each caption row takes 25px.
      const beside = this.data.routeShown && !this.data.readingCaptions;
      const layout = [width, height, beside].join();
      if (this.captionLayout !== layout) {
        this.captionLayout = layout;
        this.reader.setLayout(beside
          ? { columns: Math.max(8, Math.floor((width - 174) / 8.6)), lines: 2 }
          : { columns: Math.max(8, Math.floor((width - 32) / 13)), lines: Math.max(1, Math.floor((height - 62) / 25)) });
      }
      const { speaker, lines, page, total } = this.reader.tick(now);
      const shown = this.data.captionLines;
      const same = lines.length === shown.length && lines.every((line, index) => line === shown[index]);
      this.apply({ captionSpeaker: speaker, captionPage: page, captionTotal: total, ...(same ? {} : { captionLines: lines }) });
    },
    // Until live text arrives, completed turns come from the session history.
    async readHistory(voice, signal) {
      if (signal.aborted || this.liveText || this.historyRequest === voice) return;
      this.historyRequest = voice;
      try {
        const messages = await voice.getTranscripts({ signal });
        if (!signal.aborted) this.showCaptions(messages, 'history');
      } catch {
        if (!signal.aborted && !this.liveText && !this.data.captionPage) this.apply({ captionsFailed: true });
      } finally {
        if (this.historyRequest === voice) this.historyRequest = null;
      }
    },
    readCaptions() {
      const now = Date.now();
      this.reader.hold(now);
      this.apply({ readingCaptions: true });
      this.renderCaptions(now);
    },
    leaveReading() {
      const now = Date.now();
      if (this.data.canControl) this.reader.jumpToLatest(now);
      this.apply({ readingCaptions: false, controlFocus: 'captions' });
      this.renderCaptions(now);
    },

    // ---- Take photo
    showNotice(message) {
      this.noticeUntil = Date.now() + 4500;
      this.apply({ notice: message });
    },
    cancelPhoto() {
      this.photoController?.abort();
      this.photoController = null;
      stopTimeout(this.photoTimer);
      this.photoTimer = null;
      if (!this.unloaded && (this.data.cameraOpen || this.data.photoBusy))
        this.apply({ cameraOpen: false, photoBusy: false, notice: '' });
    },
    async takePhoto() {
      if (this.photoController || !this.data.canControl || !this.sessionId) return;
      // Photos travel over the live text connection.
      if (this.voice.getTranscriptState().status !== 'connected')
        return this.showNotice('Photos unavailable right now. Try again.');
      const sessionId = this.sessionId;
      const controller = new AbortController();
      const { signal } = controller;
      this.photoController = controller;
      this.noticeUntil = 0;
      this.apply({ photoBusy: true, cameraOpen: true, notice: 'Taking photo…' });
      this.photoTimer = setTimeout(() => {
        if (this.photoController !== controller) return;
        this.cancelPhoto();
        this.showNotice('Photo timed out. Try again.');
      }, 45000);
      const interrupted = () => this.pageHidden || !this.data.canControl || this.sessionId !== sessionId;
      let sending = false;
      try {
        if (!await waitForCamera(signal) || signal.aborted) return;
        if (this.unloaded || interrupted()) return this.showNotice('Photo cancelled.');
        const photo = await captureInkPhoto(wx, signal);
        if (signal.aborted) return;
        // Shrink on the glasses: one Signaling message holds 32 KiB.
        const image = await encodeForSignaling(photo);
        if (signal.aborted) return;
        if (interrupted()) return this.showNotice('Photo cancelled.');
        sending = true;
        this.apply({ cameraOpen: false, notice: 'Sending photo…' });
        await this.voice.sendImage(image);
        if (!signal.aborted) this.showNotice('Photo received. Ask your question.');
      } catch (error) {
        if (signal.aborted) return;
        const denied = error?.name === 'NotAllowedError' || error?.name === 'SecurityError';
        this.showNotice(
          error?.code === 'PHOTO_DARK' ? 'Photo is too dark. Try again.'
            : denied ? 'Allow camera access and try again.'
            : sending ? 'Could not send photo. Try again.'
            // photo.js words its own failures for the lens.
            : /^(Photo|Unsupported|Rokid|Photos) /.test(error?.message) ? error.message
            : 'Could not take photo. Try again.',
        );
      } finally {
        if (this.photoController === controller) {
          stopTimeout(this.photoTimer);
          this.photoTimer = null;
          this.photoController = null;
          // Ignore the gesture that dismissed the system viewfinder.
          this.nextControlAt = Date.now() + 450;
          this.apply({ cameraOpen: false, photoBusy: false });
        }
      }
    },

    // ---- Live view (Gemini Live profile): upload the current frame every two seconds
    startLiveView() {
      const sessionId = this.sessionId;
      if (this.view || !sessionId) return;
      this.hideRoute();
      const epoch = (this.viewEpoch += 1);
      const controller = new AbortController();
      const { signal } = controller;
      this.view = { sessionId, epoch, controller };
      this.noticeUntil = 0;
      this.apply({ viewState: 'starting', viewPreview: true, notice: '' });
      const watchdog = () => {
        stopTimeout(this.viewTimer);
        this.viewTimer = setTimeout(() => {
          if (!signal.aborted) this.stopLiveView('Live view timed out. Try again.');
        }, 18000);
      };
      watchdog();
      void streamLiveView({
        wx, signal,
        onWebCamera: () => { if (!signal.aborted) this.apply({ viewPreview: false }); },
        send: (sequence, image) => this.backend.updateView({ sessionId, epoch, sequence, image, signal }),
        onReceived: () => {
          if (signal.aborted) return;
          this.apply({ viewState: 'on' });
          watchdog();
        },
      }).catch((error) => {
        if (signal.aborted) return;
        const denied = error?.name === 'NotAllowedError' || error?.name === 'SecurityError';
        this.stopLiveView(denied ? 'Allow camera access and try again.' : 'Live view failed. Try again.');
      });
    },
    stopLiveView(message) {
      const view = this.view;
      if (!view) return;
      this.view = null;
      stopTimeout(this.viewTimer);
      this.viewTimer = null;
      view.controller.abort();
      if (!this.unloaded) {
        this.apply({ viewState: 'off', viewPreview: false });
        if (message) this.showNotice(message);
      }
      // Invalidate this generation even if an older upload reaches the server later.
      const current = () => this.sessionId === view.sessionId && this.viewEpoch === view.epoch;
      const clearView = () => this.backend.updateView({ sessionId: view.sessionId, epoch: view.epoch, sequence: 0 });
      void clearView().catch(() => current() && clearView()).catch(() => {
        if (!this.unloaded && !this.pageHidden && current()) this.showNotice('Camera off. Service unreachable.');
      });
    },

    // ---- Walking directions. A demonstration: every route starts at configuration.directionsStart
    // and the app walks it by itself. It does not follow the wearer's real position.
    async findRoute(voice, sessionId, destination, signal) {
      const request = (this.routeRequest = (this.routeRequest || 0) + 1);
      const origin = configuration.directionsStart;
      const route = await this.backend.findRoute({ sessionId, origin, destination, signal });
      const { card, summary } = presentRoute(route);
      // A newer request, Stop route or the end of the call wins over a late reply.
      if (!this.unloaded && this.voice === voice && this.routeRequest === request)
        this.startRoute(createNavigator(route), card);
      return summary;
    },
    startRoute(walk, card) {
      this.hideRoute();
      this.stopLiveView();
      let progress = 0;
      let arrivedAt = 0;
      this.apply({ ...card, ...presentProgress(walk.at(progress)) });
      this.routeTimer = setInterval(() => {
        if (this.pageHidden) return;
        progress += configuration.directionsWalkSpeed ?? 6;
        const state = walk.at(progress);
        this.apply(presentProgress(state));
        if (state.arrived && !arrivedAt) arrivedAt = Date.now();
        if (arrivedAt && Date.now() - arrivedAt >= 8000) this.hideRoute();
      }, 1000);
    },
    hideRoute() {
      // Also cancels a route that is still being fetched.
      this.routeRequest = (this.routeRequest || 0) + 1;
      stopInterval(this.routeTimer);
      this.routeTimer = null;
      if (!this.unloaded && this.data.routeShown) this.apply({ routeShown: false, routeGpx: '' });
    },
  };
</script>
<page>
  <view ink:if="{{closing}}" class="screen closing-screen"><text class="prompt">Closing…</text></view>
  <view ink:else class="screen" bindtap="activate">
    <!-- Walking directions take the whole lens above the controls. -->
    <view ink:if="{{routeShown && canControl && !readingCaptions && !cameraOpen}}" class="nav">
      <view class="nav-map">
        <map ink:if="{{routeTiles}}" class="nav-tiles" tile-url="{{routeTiles}}" longitude="{{routeLongitude}}" latitude="{{routeLatitude}}" zoom="14" map-style="{{routeMapStyle}}">
          <map-gpx slot="overlays" data="{{routeGpx}}" stroke-color="#ffffff" stroke-width="4" start-color="#000000" end-color="#ffffff" point-radius="5" label-visible="{{false}}" />
        </map>
        <view class="nav-halo"></view>
        <view class="nav-me"></view>
      </view>
      <view class="nav-side">
        <view class="nav-turn">
          <image class="nav-arrow" src="/assets/turn-{{navTurn}}.svg" mode="aspectFit" />
          <text class="nav-distance">{{navDistance}}</text>
          <view class="nav-state">
            <image class="status-tower" src="/assets/namsan-tower.svg" mode="aspectFit" />
            <text class="state">{{title}}</text>
          </view>
        </view>
        <text class="nav-text">{{navText}}</text>
        <view class="nav-trip">
          <view class="nav-bar"><view class="nav-done" style="width: {{navPercent}}%;"></view></view>
          <text class="nav-remaining">{{navRemaining}}</text>
        </view>
        <view class="nav-captions">
          <text ink:if="{{notice}}" class="nav-caption">{{notice}}</text>
          <text ink:elif="{{captionPage}}" ink:for="{{captionLines}}" class="nav-caption {{captionSpeaker === 'user' ? 'nav-said' : ''}}">{{item}}</text>
          <text ink:else class="nav-caption nav-said">{{routeName}}</text>
        </view>
      </view>
    </view>
    <view ink:elif="{{!active && !reviewAfterCall}}" class="home-heading">
      <image class="home-tower" src="/assets/namsan-tower.svg" mode="aspectFit" />
      <view class="home-title">
        <text class="name">{{copy.name}}</text>
        <text class="state">{{title}}</text>
      </view>
      <text class="version">1.2.0</text>
    </view>
    <view ink:else class="header">
      <text ink:if="{{!cameraOpen && active && notice}}" class="state">{{notice}}</text>
      <text ink:else class="speaker">{{!cameraOpen && captionPage && captionSpeaker === 'user' && (canControl || reviewAfterCall) ? 'You' : copy.name}}</text>
      <view ink:if="{{viewState !== 'off'}}" class="view-status">
        <camera ink:if="{{viewPreview}}" class="view-preview"></camera>
        <text class="state">{{viewState === 'on' ? 'Live view on' : 'Opening camera…'}}</text>
      </view>
      <text ink:elif="{{swipeHint && !notice}}" class="hint">Swipe to select</text>
      <view class="agent-state">
        <image class="status-tower" src="/assets/namsan-tower.svg" mode="aspectFit" />
        <text class="state">{{title}}</text>
      </view>
    </view>

    <view ink:if="{{!(routeShown && canControl && !readingCaptions && !cameraOpen)}}" class="body {{(!cameraOpen && captionPage && (canControl || reviewAfterCall)) ? 'caption-body' : ''}}">
      <camera ink:if="{{cameraOpen}}" class="camera-preview"></camera>
      <view ink:elif="{{(canControl || reviewAfterCall) && captionPage}}" class="reader">
        <text ink:for="{{captionLines}}" class="caption-line">{{item}}</text>
      </view>
      <text ink:elif="{{readingCaptions}}" class="prompt">Waiting for captions…</text>
      <text ink:elif="{{canControl && captionsFailed}}" class="prompt">{{copy.captionsFailed}}</text>
      <text ink:else class="prompt">{{hint}}</text>
    </view>

    <!-- One row of controls. presentControls() decides which ones exist. -->
    <view class="controls">
      <text ink:if="{{cameraOpen}}">Taking photo…</text>
      <view ink:else class="action-strip">
        <view ink:if="{{show.start}}" class="action" catchtap="selectStart">
          <text class="cursor">{{controlFocus === 'start' ? '>' : ''}}</text>
          <text class="action-label">{{phase === 'failed' ? copy.retry : phase === 'idle' ? copy.start : copy.restart}}</text>
        </view>
        <view ink:if="{{show.resume}}" class="action" catchtap="selectResume">
          <text class="cursor">{{controlFocus === 'resume' ? '>' : ''}}</text>
          <text class="action-label">{{copy.resume}}</text>
        </view>
        <view ink:if="{{show.photo}}" class="action" catchtap="selectPhoto">
          <text class="cursor">{{controlFocus === 'photo' ? '>' : ''}}</text>
          <text class="action-label">{{viewState !== 'off' ? 'Camera off' : visionMode === 'live' ? 'Live view' : 'Take photo'}}</text>
        </view>
        <view ink:if="{{show.captions}}" class="action" catchtap="selectCaptions">
          <text class="cursor">{{controlFocus === 'captions' ? '>' : ''}}</text>
          <text class="action-label">Captions</text>
        </view>
        <view ink:if="{{show.back}}" class="action" catchtap="selectBack">
          <text class="cursor">&gt;</text>
          <text class="action-label">{{active ? 'Back to live' : 'Back'}}</text>
        </view>
        <view ink:if="{{show.route}}" class="action" catchtap="selectRoute">
          <text class="cursor">{{controlFocus === 'route' ? '>' : ''}}</text>
          <text class="action-label">Stop route</text>
        </view>
        <view ink:if="{{show.end}}" class="action" catchtap="selectEnd">
          <text class="cursor">{{controlFocus === 'end' ? '>' : ''}}</text>
          <text class="action-label">{{phase === 'connecting' ? copy.cancel : copy.end}}</text>
        </view>
      </view>
      <view ink:if="{{readingCaptions}}" class="page-info">
        <text class="hint">Swipe to read</text>
        <text ink:if="{{captionPage}}" class="page-number">{{captionPage}} / {{captionTotal}}</text>
      </view>
      <text ink:if="{{!show.route}}" class="hint">Double-tap to exit</text>
    </view>
  </view>
</page>
<style>
  .screen {
    width: 100%;
    height: 100vh;
    box-sizing: border-box;
    padding: 4px 16px;
    gap: 3px;
    flex-direction: column;
    background-color: var(--color-background);
    color: var(--color-text-primary);
  }
  .closing-screen { justify-content: center; }
  .home-heading, .header, .agent-state, .controls, .page-info, .action-strip {
    flex-direction: row;
    align-items: center;
  }
  .home-heading, .header, .controls { width: 100%; flex-shrink: 0; }
  .home-heading { gap: 10px; }
  .home-title { flex: 1; }
  .home-tower, .status-tower { flex-shrink: 0; --image-svg-tint: var(--color-text-primary); }
  .home-tower { width: 38px; height: 52px; }
  .status-tower { width: 16px; height: 22px; }
  .name { font-size: 24px; line-height: 28px; font-weight: 600; }
  .version, .hint, .state { font-size: 14px; color: var(--color-text-secondary); }
  .version { align-self: flex-start; }
  .header { height: 22px; justify-content: space-between; }
  .speaker { font-size: 16px; font-weight: 600; }
  .agent-state { gap: 5px; }
  .view-status { flex-direction: row; align-items: center; gap: 4px; }
  .view-preview { width: 24px; height: 18px; }

  .body { width: 100%; flex: 1; min-height: 0; justify-content: center; }
  .caption-body { justify-content: flex-start; }
  .reader { width: 100%; }
  .caption-line { width: 100%; font-size: 19px; line-height: 25px; }
  .prompt { width: 100%; font-size: 17px; line-height: 22px; }
  .camera-preview { width: 100%; height: 100%; }

  .nav { width: 100%; flex: 1; min-height: 0; flex-direction: row; align-items: center; gap: 12px; }
  .nav-map {
    position: relative; width: 130px; height: 130px; flex-shrink: 0; overflow: hidden; border-radius: 16px;
    border-width: 1px; border-style: solid; border-color: var(--color-text-secondary);
  }
  .nav-tiles { width: 100%; height: 100%; }
  /* The wearer is always at the centre of the map. */
  .nav-halo {
    position: absolute; left: 51px; top: 50px; width: 28px; height: 28px; border-radius: 14px;
    background-color: #000000;
    border-width: 1px; border-style: solid; border-color: var(--color-text-primary);
  }
  .nav-me {
    position: absolute; left: 59px; top: 58px; width: 12px; height: 12px; border-radius: 6px;
    background-color: var(--color-text-primary);
  }
  .nav-side { flex: 1; min-width: 0; height: 130px; flex-direction: column; }
  .nav-turn { flex-direction: row; align-items: center; gap: 8px; height: 38px; }
  .nav-arrow { width: 36px; height: 36px; flex-shrink: 0; --image-svg-tint: var(--color-text-primary); }
  .nav-distance { flex: 1; font-size: 30px; line-height: 36px; font-weight: 700; }
  .nav-state { flex-direction: row; align-items: center; gap: 5px; align-self: flex-start; }
  .nav-text { height: 21px; font-size: 16px; line-height: 21px; font-weight: 600; }
  .nav-trip { flex-direction: row; align-items: center; gap: 8px; height: 18px; }
  .nav-bar { flex: 1; height: 3px; border-radius: 2px; background-color: var(--color-text-secondary); flex-direction: row; }
  .nav-done { height: 3px; border-radius: 2px; background-color: var(--color-text-primary); }
  .nav-remaining { font-size: 13px; color: var(--color-text-secondary); }
  .nav-captions { flex: 1; min-height: 0; justify-content: flex-end; }
  .nav-caption { width: 100%; font-size: 15px; line-height: 19px; }
  .nav-said { color: var(--color-text-secondary); }

  .controls { min-height: 26px; gap: 8px; justify-content: space-between; }
  .action-strip { gap: 8px; }
  .page-info { gap: 10px; }
  .page-number { font-size: 15px; }
  .action {
    position: relative; min-height: 26px; padding: 0 15px; border-radius: 13px;
    flex-direction: row; align-items: center; justify-content: center;
    border-width: 1px; border-style: solid; border-color: var(--color-text-secondary);
    background-color: transparent;
  }
  .action-label, .cursor { color: var(--color-text-primary); font-size: 14px; line-height: 18px; text-align: center; }
  .cursor { position: absolute; left: 3px; top: 3px; width: 10px; font-weight: 700; }
</style>
