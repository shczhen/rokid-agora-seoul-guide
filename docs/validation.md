# Checking Seoul Guide

## Local checks

From the repository root, use Node.js 22.12 or later. On a fresh checkout, install the dependencies first.

```sh
npm ci
npm run check
```

`check` runs the Node tests, checks the TypeScript declarations and runs Prettier in check mode.
The backend tests use local servers and mock responses. They do not validate your Agora credentials.

## Ink Web simulator

Use Chrome or Chromium and an Ink Web build with WHIP support. Set `INK_WEB_DIST` to the directory
containing its `index.js`. Set `CHROME_BIN` if the script cannot find the browser.

```sh
npm run example:prepare
INK_WEB_DIST=/absolute/path/to/ink-web/dist npm run test:ink
```

The [simulator check](../scripts/test-ink.js) renders the call page, checks the controls and tests
microphone cleanup. It uses a virtual microphone and cancels authorization before contacting Agora.
Use the glasses to check audible replies and camera input.

## Rokid Glasses on 2026-12-15

The wearer used Seoul Guide with Ink runtime 0.21.1 and Agora Global on one device and one network.

- **Voice and captions.** The wearer heard the guide, saw live captions for both speakers and saw
  the **Thinking** state. RTM ran in the Agent Worker on the glasses.
- **One photo question.** The glasses compressed a 1080 × 1440 photo to a JPEG of about 19 KB.
  The cloud agent acknowledged `sendImage()` in 428 ms. The model received the photo with the
  next spoken question and described the scene. One photo cannot establish recognition accuracy.
- **Walking directions.** The wearer asked for a route and accepted the result. The agent called
  `showRoute`. The lens showed the turn arrow, countdown, moving map and captions together.
  The app simulated the walk from a fixed start.

Gemini Live was not tested on the glasses.
