import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createDirections } from '../examples/server/directions.js';
import { fixtureVoice } from './ink-action-labels.js';

// This function runs in Chrome with a separate Ink instance. Tap and swipe go through Ink's input path.
async function openRecipeView(voice, cardBase64) {
  window.recipeView?.destroy();
  window.recipeState = null;
  const { createInkView } = await import('/ink/index.js');
  const files = await (await fetch('/bundle')).json();
  files['lib/agora-aiui/voice.js'] = voice;
  // Ink Web cannot encode images. The glasses shrink the photo here before it is sent.
  files['pages/call/photo.js'] = files['pages/call/photo.js'].replace(
    'export async function encodeForSignaling(',
    "export async function encodeForSignaling() {\n  return 'fixture';\n}\nasync function encodeOnGlasses(",
  );
  // Directions need a public tool URL. The fixture stands in for it.
  files['configuration.js'] = files['configuration.js'].replace(
    'directions: false',
    'directions: true',
  );
  const canvas = document.createElement('canvas');
  canvas.width = 448;
  canvas.height = 170;
  document.body.replaceChildren(canvas);
  document.body.style.cssText = 'margin:0;background:black';
  canvas.style.cssText = 'display:block;margin:0';
  const data = Uint8Array.from(atob(cardBase64), (char) => char.charCodeAt(0));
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
        takePhoto: () => ({ data, mimeType: 'image/png' }),
      },
    },
    scriptExecution: { timeoutMs: 10000 },
    onMessage: ({ data }) => {
      if (data.recipeState) window.recipeState = data.recipeState;
    },
  });
  // Report state to the capture script so every screenshot waits for the actual page transition.
  files['pages/call/index.ink'] = files['pages/call/index.ink'].replace(
    'onLoad() {',
    `onLoad() {
    setInterval(() => this.postMessage({ recipeState: {
      running:this.data.canControl, speaker:this.data.captionSpeaker, lines:this.data.captionLines,
      phase:this.data.phase, title:this.data.title, reading:this.data.readingCaptions,
      focus:this.data.controlFocus, notice:this.data.notice, busy:this.data.photoBusy,
      page:this.data.captionPage, total:this.data.captionTotal, route:this.data.routeShown
    }}), 100);
  `,
  );
  window.recipeView = view;
  view.startRendering();
  view.openBundle({ appId: 'seoul-guide-recipe', files });
  view.focus();
  window.recipeKey = (code) => {
    view.dispatchInput('keydown', code);
    view.dispatchInput('keyup', code);
  };
}

// Gwanghwamun Square, the default directionsStart of the glasses app.
const demoOrigin = { latitude: 37.5759, longitude: 126.9769 };

const message = (role, turn, text, status = 'final') => ({
  id: `${role}:${turn}:0`,
  role,
  text,
  status,
});

// The default profile: voice, one photo, live captions. The caption script is content, not code:
// edit docs/images/seoul-guide/script.json (or set INK_RECIPE_SCRIPT) and render again. Each entry
// is one turn, in order: { file, role: 'user' | 'assistant', text, status?: 'in-progress' }.
// An entry with "route": "<place name>" starts real walking directions to that place; the demo
// walk then runs for "after" seconds (default 4) before the shot. Its text is the caption beside the map.
async function readGuideTurns() {
  const script = process.env.INK_RECIPE_SCRIPT
    ? pathToFileURL(path.resolve(process.env.INK_RECIPE_SCRIPT))
    : new URL('../docs/images/seoul-guide/script.json', import.meta.url);
  const turns = { user: 0, assistant: 0 };
  return JSON.parse(await readFile(script, 'utf8')).map((shot) => [
    shot.file,
    message(shot.role, ++turns[shot.role], shot.text, shot.status || 'final'),
    shot.route && { place: shot.route, after: shot.after ?? 4 },
  ]);
}

export async function captureRecipeScreenshots(call, directory, set = 'gemini-live', only) {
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
  async function wait(condition, attempts = 100) {
    for (let i = 0; i < attempts; i++) {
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
  const shots = [];
  const wanted = (name) => !only || only.includes(name.slice(0, 2));
  async function snapshot(name, entry) {
    if (!wanted(name)) return;
    await delay(260);
    const result = await call('Page.captureScreenshot', {
      format: 'png',
      clip: { x: 0, y: 0, width: 448, height: 170, scale: 2 },
    });
    await writeFile(path.join(directory, name + '.png'), Buffer.from(result.data, 'base64'));
    const state = await evaluate('window.recipeState');
    shots.push({
      file: name + '.png',
      speaker: state.page ? (state.speaker === 'user' ? 'You' : 'Seoul Guide') : null,
      caption: entry?.text ?? null,
      lines: state.page ? state.lines : [],
      state: state.title,
      notice: state.notice || null,
    });
  }
  const key = (code) => evaluate(`window.recipeKey(${JSON.stringify(code)})`);
  const fixture = new URL('../docs/images/gemini-live/', import.meta.url);
  async function openCall(cardFile, voice, ready) {
    const data = (await readFile(new URL(cardFile, fixture))).toString('base64');
    const args = [fixtureVoice(voice), data].map((arg) => JSON.stringify(arg));
    await evaluate(`(${openRecipeView.toString()})(${args.join(',')})`);
    await wait("window.recipeState?.phase === 'idle'");
    if (ready) await snapshot('01-ready');
    await key('Enter');
    await wait('window.recipeState?.running === true');
  }
  // The reader wraps Hangul between syllables. Compare the text without whitespace.
  const compact = (text) => text.replace(/\s/g, '');
  const shows = (entry) =>
    `window.recipeState?.speaker === ${JSON.stringify(entry.role)} && window.recipeState.lines.join('').replace(/\\s/g, '') === ${JSON.stringify(compact(entry.text))}`;

  if (set === 'seoul-guide') {
    const guideTurns = await readGuideTurns();
    await openCall('card-a.png', {}, true);
    await snapshot('02-take-photo');
    if (wanted('03')) {
      await delay(420);
      await key('Enter');
      await wait("window.recipeState?.notice === 'Photo received. Ask your question.'");
      await snapshot('03-photo-received');
    }
    for (const [name, entry, route] of guideTurns) {
      if (!wanted(name)) continue;
      if (route) {
        // A real route from the free map services, drawn by the real map component.
        const data = await createDirections().route({
          origin: demoOrigin,
          destination: route.place,
        });
        const speaking = entry.role === 'assistant';
        await openCall('card-a.png', {
          messages: entry.text ? [entry] : [],
          show: 'start',
          speaking,
          route: { destination: route.place, data },
        });
        await wait('window.recipeState?.route === true');
        await delay(route.after * 1000);
        await snapshot(name, { text: entry.text || `Route to ${data.destination.name}` });
        continue;
      }
      const speaking = entry.role === 'assistant';
      await openCall('card-a.png', { messages: [entry], show: 'start', speaking });
      await wait(shows(entry));
      await wait(
        `window.recipeState?.phase === ${JSON.stringify(speaking ? 'speaking' : 'listening')}`,
      );
      await snapshot(name, entry);
    }
    // The review shot is numbered after the last scripted turn.
    const last = Math.max(3, ...guideTurns.map(([name]) => Number.parseInt(name, 10) || 0));
    const review = String(last + 1).padStart(2, '0') + '-review';
    if (wanted(review)) {
      const turns = guideTurns.map(([, entry]) =>
        entry.status === 'final' ? entry : { ...entry, status: 'interrupted' },
      );
      await openCall('card-a.png', { messages: turns, show: 'start' });
      // The reader shows each turn for a moment before it moves to the next one.
      await wait(shows(turns.at(-1)), 400);
      await key('ArrowDown');
      await wait("window.recipeState?.focus === 'captions'");
      await delay(420);
      await key('Enter');
      await wait('window.recipeState?.reading === true');
      await wait(shows(turns.at(-1)));
      await snapshot(review, turns.at(-1));
    }
    let commit = 'unknown';
    try {
      const run = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
      const source = 'examples/agent/pages/call';
      commit =
        run('rev-parse', '--short', 'HEAD') +
        (run('status', '--porcelain', '--', source, 'src') ? ' with uncommitted changes' : '');
    } catch {
      // The images still say what they show.
    }
    await writeFile(
      path.join(directory, 'shots.json'),
      JSON.stringify(
        { size: '448x170 at scale 2', theme: 'yodaos-sprite-greenonly', pageSource: commit, shots },
        null,
        2,
      ) + '\n',
    );
    return;
  }

  // The Gemini Live profile: the camera stays on and the guide answers from the current frame.
  const question = message('user', 1, 'What does this sign say?');
  await openCall('card-a.png', { visionMode: 'live', messages: [question], show: 'frame' }, true);
  await snapshot('02-live-view');
  await delay(420);
  await key('Enter');
  await wait(shows(question));
  await snapshot('03-camera-on');
  await key('ArrowDown');
  await wait("window.recipeState?.focus === 'captions'");
  await key('Enter');
  await wait('window.recipeState?.reading === true');
  await snapshot('04-captions');

  const turns = JSON.parse(await readFile(new URL('rtc-turns.json', fixture), 'utf8'));
  for (const [i, turn] of turns.entries()) {
    const answer = message('assistant', 1, turn.answer);
    await openCall(turn.card, { visionMode: 'live', messages: [answer], show: 'frame' });
    await delay(450);
    await key('Enter');
    await wait(shows(answer));
    await snapshot(i === 0 ? '05-first-answer' : '06-second-answer');
  }
}
