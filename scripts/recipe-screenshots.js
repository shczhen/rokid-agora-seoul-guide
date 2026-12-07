import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { localCallTransport } from './ink-action-labels.js';

// The simulator replays a wearer question. Model answers and credentials never enter the fixture.
const recipeBackend = `
export { createAgoraVoiceSession } from './fixture-voice.js';
export function createHttpVoiceBackend() {
  let release;
  const firstFrame = new Promise(resolve => { release = resolve; });
  return {
    async createSession() { return { id: 'recipe', captionMode: 'relay', visionMode: 'live' }; },
    async updateView({epoch, sequence, image}) {
      if (sequence > 0 && image?.length) release();
      return { accepted: true, epoch, sequence };
    },
    async getCaptions({after}) {
      if (after) return new Promise(() => {});
      await firstFrame;
      return { revision: 1, status: 'connected', messages: [
        { id:'user:1:0', role:'user', text:'What does this sign say?', status:'final' }
      ] };
    }
  };
}`;

// This function runs in Chrome with a separate Ink instance. Tap and swipe go through Ink's input path.
async function openRecipeView(voice, backend) {
  const { createInkView } = await import('/ink/index.js');
  const files = await (await fetch('/bundle')).json();
  files['lib/agora-aiui/fixture-voice.js'] = voice;
  files['lib/agora-aiui/voice.js'] = backend;
  const canvas = document.createElement('canvas');
  canvas.width = 448;
  canvas.height = 170;
  document.body.replaceChildren(canvas);
  document.body.style.cssText = 'margin:0;background:black';
  canvas.style.cssText = 'display:block;margin:0';
  const card = document.createElement('canvas');
  card.width = 320;
  card.height = 180;
  const ctx = card.getContext('2d');
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, card.width, card.height);
  ctx.fillStyle = 'black';
  ctx.font = 'bold 60px sans-serif';
  ctx.fillText('EXIT 3', 48, 115);
  const data = new Uint8Array(
    await (await new Promise((r) => card.toBlob(r, 'image/jpeg'))).arrayBuffer(),
  );
  const view = await createInkView({
    canvas,
    width: 448,
    height: 170,
    themeName: 'yodaos-sprite-greenonly',
    permissionChecks: true,
    permissionRequests: true,
    hostCapabilities: {
      permissions: {
        request: ({ permissions }) => permissions.map((name) => ({ name, granted: true })),
      },
      media: {
        takePhoto: () => ({ data, mimeType: 'image/jpeg' }),
      },
    },
    scriptExecution: { timeoutMs: 10000 },
    onMessage: ({ data }) => {
      if (data.recipeState) window.recipeState = data.recipeState;
    },
  });
  // Relay state to the capture script so every screenshot waits for the actual page transition.
  files['pages/call/index.ink'] = files['pages/call/index.ink'].replace(
    'onLoad() {',
    `onLoad() {
    setInterval(() => this.postMessage({ recipeState: {
      running:this.data.canControl, speaker:this.data.captionSpeaker, lines:this.data.captionLines,
      phase:this.data.phase, reading:this.data.readingCaptions, focus:this.data.controlFocus
    }}), 100);
  `,
  );
  view.startRendering();
  view.openBundle({ appId: 'seoul-guide-recipe', files });
  view.focus();
  window.recipeKey = (code) => {
    view.dispatchInput('keydown', code);
    view.dispatchInput('keyup', code);
  };
}

export async function captureRecipeScreenshots(call, directory) {
  await mkdir(directory, { recursive: true });
  async function evaluate(expression) {
    const value = await call('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (value.exceptionDetails)
      throw new Error(value.exceptionDetails.exception?.description || value.exceptionDetails.text);
    return value.result.value;
  }
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  async function wait(condition) {
    for (let i = 0; i < 100; i++) {
      if (await evaluate(condition)) return;
      await delay(120);
    }
    throw new Error(
      'Recipe screen did not reach ' +
        condition +
        '; page state ' +
        JSON.stringify(await evaluate('window.recipeState')),
    );
  }
  async function snapshot(name) {
    await delay(260);
    const result = await call('Page.captureScreenshot', {
      format: 'png',
      clip: { x: 0, y: 0, width: 448, height: 170, scale: 2 },
    });
    await writeFile(path.join(directory, name + '.png'), Buffer.from(result.data, 'base64'));
  }
  await evaluate(
    `(${openRecipeView.toString()})(${JSON.stringify(localCallTransport)},${JSON.stringify(recipeBackend)})`,
  );
  await wait("window.recipeState?.phase === 'idle'");
  await snapshot('01-ready');
  await evaluate("window.recipeKey('Enter')");
  await wait('window.recipeState?.running === true');
  await snapshot('02-live-view');
  await delay(420);
  await evaluate("window.recipeKey('Enter')");
  await wait(
    "window.recipeState?.speaker === 'user' && window.recipeState.lines?.some(line => line.includes('sign'))",
  );
  await snapshot('03-camera-on');
  await evaluate("window.recipeKey('ArrowDown')");
  await wait("window.recipeState?.focus === 'captions'");
  await evaluate("window.recipeKey('Enter')");
  await wait('window.recipeState?.reading === true');
  await snapshot('04-captions');
}
