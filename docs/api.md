# Seoul Guide SDK reference

Follow one call through the [glasses page](../examples/agent/pages/call/index.ink).
The examples are excerpts from its page methods. The app bundles the [voice SDK](../src/voice.js)
when you [build the AIX package](../README.md#2-build-and-sync-the-glasses-app).

## Start a call

Create the backend client once when the page loads. Create a new voice session for each call.

### Create the backend client

In `onLoad()`, the page reads the [glasses app settings](backend.md#glasses-app-settings).
It also prepares the `transcripts` Agent Worker for live captions and photos.

```js
import {
  createAgoraVoiceSession,
  createHttpVoiceBackend,
  createWorkerTranscripts,
} from '../../lib/agora-aiui/voice.js';
import configuration from '../../configuration.js';
import { createRouteTool, createStopRouteTool } from './tools.js';

// Inside onLoad()
this.backend = createHttpVoiceBackend({
  baseURL: configuration.backendURL,
  allowPrivateHttp: true,
  authorization: configuration.authorization,
});
this.transcripts = createWorkerTranscripts(
  (options) => this.connectWorker('transcripts', options),
  {
    onActivity: (activity) => {
      if (!this.unloaded) this.cloudActivity = { ...this.cloudActivity, ...activity };
    },
  },
);
```

The client implements the [backend HTTP contract](backend.md#http-contract).
`allowPrivateHttp: true` lets the glasses reach a private IPv4 address over HTTP on the LAN.
Use HTTPS outside local testing.

### Create the session

Selecting **Let’s talk** runs `connect()`. The page wraps `backend.createSession()` to save
the reservation ID and camera mode.
Walking routes and Live view need that ID later in the call.

```js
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
        createRouteTool((destination, signal) =>
          this.findRoute(voice, sessionId, destination, signal),
        ),
        createStopRouteTool(() => this.hideRoute()),
      ]
    : [],
});
this.voice = voice;
```

### Start audio and the cloud agent

Register the page's state and caption handlers before calling `start()` so they can receive
updates during startup.

```js
voice.addEventListener('statechange', this.onState);
voice.addEventListener('transcriptchange', this.onCaptions);
voice.addEventListener('transcriptstatechange', this.onCaptions);
await voice.start();
```

The page gives `voice.start()` 45 seconds to complete these steps.

1. Reserve a session with the backend.
2. Open the microphone.
3. Connect audio over duplex WHIP.
4. Try to subscribe to captions through Agora Signaling (RTM).
5. Ask the backend to start the cloud agent.

When the session is running, the page saves `sessionId`.
It uses `photo` if the backend omitted `visionMode`.

## Session lifecycle

On each `statechange`, the page calls `voice.getState()` to decide which controls to show.
The [presentation code](../examples/agent/pages/call/presentation.js) maps the state to the lens.

| What the wearer sees | What the page checks                                                                                       |
| -------------------- | ---------------------------------------------------------------------------------------------------------- |
| **Connecting**       | `lifecycle` is `starting`.                                                                                 |
| **Reconnecting**     | The session is running but `media` is no longer `connected`.                                               |
| **Paused**           | Media is connected but `audio` is not `running`. **Resume sound** calls `voice.resumeAudio()`.             |
| **Speaking**         | The page reads `voice.getAudioLevels().remote`. A level above −46 dBFS keeps the label visible for 450 ms. |
| **Thinking**         | `onActivity` has reported `thinking: true` and the page detects no speech from the guide.                  |
| **Listening**        | Audio is running and the guide is neither speaking nor thinking.                                           |
| **Unavailable**      | The page uses `state.error.code` to choose a [hint](../examples/agent/pages/call/copy.js).                 |

## Captions and photos

The [Agent Worker](../examples/agent/workers/transcripts.js) runs the
[Signaling client](../src/worker.js). It passes caption updates to the page and sends photos
to the cloud agent over the same connection.

### Follow captions

The page handles two events in `onCaptions`.

| Event                   | What the page reads                                                                |
| ----------------------- | ---------------------------------------------------------------------------------- |
| `transcriptchange`      | `voice.getTranscriptSnapshot()` gives the latest text for both speakers.           |
| `transcriptstatechange` | `voice.getTranscriptState().status` tells the page whether Signaling is connected. |

A partial update can revise an earlier message. The [caption reader](../examples/agent/pages/call/captions.js)
matches updates to turns and reveals the text at reading speed. The updates carry no playback timestamps.

Until Signaling is connected and the snapshot contains text, the page checks the session history
every three seconds with `await voice.getTranscripts({ signal })`. It resumes those checks if
Signaling disconnects. The wearer can keep talking.

### Send a photo

With `seoul-guide`, **Take photo** sends one JPEG to the cloud agent.
Captions from history can appear even when photos are unavailable.

1. Check that `voice.getTranscriptState().status` is `connected`.
2. Capture the photo with `const photo = await captureInkPhoto(wx, signal)`.
3. Run `const image = await encodeForSignaling(photo)`. The [encoder](../examples/agent/pages/call/photo.js)
   produces at most 31 KiB of base64 JPEG text without a data URL prefix.
4. Call `await voice.sendImage(image)`. It resolves to `{ received: true }` when the agent
   acknowledges the photo. A failed send raises `IMAGE`.
5. Ask the question when **Photo received. Ask your question.** appears.

## Walking routes

Enable [walking directions](backend.md#walking-directions) to register two
[local tools](../examples/agent/pages/call/tools.js). The SDK sends their definitions to the
backend when it reserves the session. Their `execute` functions run on the glasses.

- `showRoute` takes a destination name. The page calls
  `backend.findRoute({ sessionId, origin, destination, signal })` during the call.
  The origin is the `{ latitude, longitude }` pair from `configuration.directionsStart`.
- `stopRoute` calls `hideRoute()` to stop the simulated walk and remove the map.

`findRoute()` returns a `VoiceRoute` with these fields.

| Field                               | What the app gets                                                                                                       |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `destination.name`                  | The place name returned by the search.                                                                                  |
| `distanceMeters`, `durationSeconds` | Total distance and estimated walking time.                                                                              |
| `points`                            | Ordered `[latitude, longitude]` pairs along the route.                                                                  |
| `steps`                             | Each step has `instruction`, `distanceMeters`, `turn` and `at`. The `at` index marks where the step starts in `points`. |
| `map`                               | `{ tileURL }` or `null` when the tile URL is unavailable. The turn instructions still work.                             |

The page uses the [navigation code](../examples/agent/pages/call/navigation.js) to draw the route
and advance the simulated walk. It returns a summary to the guide with the destination, distance,
walking time and up to two turns.

## Live view

The page shows **Live view** for a [Gemini Live](gemini-live.md) reservation with
`visionMode: 'live'`. Live view was **not tested on the glasses**.

The page calls `backend.updateView({ sessionId, epoch, sequence, image, signal })` for each frame.
It increments `epoch` each time sharing starts. The first frame of each epoch has `sequence: 1`.

The [camera loop](../examples/agent/pages/call/live-view.js) waits two seconds after each
successful upload before capturing the next frame. It increments `sequence` for each upload.

**Camera off** stops capture. The page calls `backend.updateView()` with the same session ID and
epoch, `sequence: 0` and no image. This tells the backend to discard the frame.

## Stop the call

Select **End** to finish the call and keep the captions available for review.
The page stops the camera and the simulated walk. It cancels history requests and call timers.

`voice.stop()` stops microphone capture immediately. The SDK asks the backend to stop the
session while it closes audio, the Signaling connection and any local tools.
Repeated calls share the same cleanup promise.

## Other SDK features

The glasses page does not directly use `microphoneMode`, `setMicrophoneMuted()`,
`setSpeakerMuted()`, `setVolume()`, `getStats()`, direct WHIP `connection`, `agoraEndpoint()`
or `createAgoraRtmTranscripts()`. See [src/index.d.ts](../src/index.d.ts) for the full SDK API.
