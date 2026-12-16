// A stand-in for lib/agora-aiui/voice.js. The real call page and gestures run without a network
// session. Captions arrive as they do on the glasses: pushed by the session, never polled.
//   visionMode: reservation value ('live' for the Gemini profile; omit for single photos)
//   messages:   caption snapshot to push
//   show:       when to push it: 'start' (once the call runs), 'frame' (first Live view frame)
//   speaking:   report a loud remote level after the push, so the page shows Speaking
//   route:      { destination, data }: the AI calls showRoute and the backend returns `data`
export function fixtureVoice({ visionMode, messages = [], show, speaking = false, route } = {}) {
  return `
const config = ${JSON.stringify({ visionMode, messages, show, speaking, route })};
let shown = false;
let announce = () => {};
function push() {
  if (shown || !config.messages.length) return;
  shown = true;
  announce();
}
export function createWorkerTranscripts() { return {}; }
export function createHttpVoiceBackend() {
  return {
    async createSession() {
      return { id: 'fixture', ...(config.visionMode ? { visionMode: config.visionMode } : {}) };
    },
    async findRoute() { return config.route.data; },
    async updateView({ epoch, sequence, image }) {
      if (config.show === 'frame' && sequence > 0 && image?.length) push();
      return { accepted: true, epoch, sequence };
    },
  };
}
export function createAgoraVoiceSession({ backend, tools = [] }) {
  let lifecycle = 'idle';
  const listeners = new Map();
  const notify = (type) => { for (const listener of listeners.get(type) || []) listener(); };
  announce = () => notify('transcriptchange');
  return {
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) { listeners.get(type)?.delete(listener); },
    getState() { return { lifecycle, audio: 'running', media: 'connected' }; },
    getAudioLevels() { return { local: -60, remote: shown && config.speaking ? -20 : -60 }; },
    async getTranscripts() { return []; },
    getTranscriptSnapshot() { return shown ? config.messages : []; },
    getTranscriptState() { return { status: 'connected', error: null }; },
    async sendImage() { return { received: true }; },
    async start() {
      await backend.createSession({});
      lifecycle = 'running';
      notify('statechange');
      if (config.show === 'start') setTimeout(push, 300);
      const showRoute = tools.find((tool) => tool.name === 'showRoute');
      if (config.route && showRoute)
        setTimeout(() => {
          const { signal } = new AbortController();
          void showRoute.execute({ destination: config.route.destination }, { signal });
        }, 700);
    },
    async stop() {
      await new Promise((resolve) => setTimeout(resolve, 180));
      lifecycle = 'stopped';
      notify('statechange');
    },
  };
}`;
}

export const localCallTransport = fixtureVoice();

// Runs inside the browser. Read actual pixels after Ink has painted the page.
export async function checkActionLabels(view, canvas) {
  const context = document.createElement('canvas');
  context.width = canvas.width;
  context.height = canvas.height;
  const ctx = context.getContext('2d', { willReadFrequently: true });
  const { width, height } = context;
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const key = (code) => {
    view.dispatchInput('keydown', code);
    view.dispatchInput('keyup', code);
  };

  // Locate the three controls using their long, aligned border strokes.
  // Count horizontal light/dark transitions inside each outline. Text in
  // either polarity produces strokes; empty fills and cursors alone do not.
  function measure(selected) {
    ctx.drawImage(canvas, 0, 0);
    const pixels = ctx.getImageData(0, 0, width, height).data;
    const green = (x, y) => pixels[(y * width + x) * 4 + 1];
    let first, bottom;
    for (let y = Math.floor((height * 2) / 3); y < height; y++) {
      const runs = [];
      let start = -1;
      for (let x = 0; x <= width; x++) {
        if (x < width && green(x, y) > 45) {
          if (start < 0) start = x;
        } else if (start >= 0) {
          if (x - start >= 18) runs.push([start, x]);
          start = -1;
        }
      }
      if (runs.length >= 3) {
        first ??= { y, runs: runs.slice(0, 3) };
        bottom = y;
      }
    }
    if (!first || bottom - first.y < 10) return null;
    let fingerprint = 2166136261;
    const strokes = first.runs.map(([left, right], index) => {
      let firstGlyph = width;
      let lastGlyph = -1;
      let count = 0;
      for (let y = first.y + 3; y < bottom - 2; y++) {
        for (let x = left; x < right; x++) {
          if (green(x, y) > 163) {
            firstGlyph = Math.min(firstGlyph, x);
            lastGlyph = Math.max(lastGlyph, x);
          }
          const light = green(x, y) > 85;
          if (light !== green(x + 1, y) > 85) count++;
        }
      }
      // The rounded outline has symmetric top corners, so the midpoint of
      // its flat top edge is also the center of the button.
      if (index !== selected && lastGlyph >= 0) {
        const offset = (firstGlyph + lastGlyph - left - right + 1) / 2;
        if (Math.abs(offset) > 2)
          throw new Error('Unselected button ' + index + ' label off center by ' + offset + ' px.');
      }
      return count;
    });
    // Include the cursor to distinguish a successful swipe from a no-op.
    for (let y = first.y; y <= bottom; y++)
      for (let x = 0; x < first.runs[2][1]; x++)
        fingerprint = Math.imul(fingerprint ^ green(x, y), 16777619);
    return { strokes, fingerprint };
  }

  view.focus();
  key('Enter');
  let initial;
  for (let i = 0; i < 50 && !initial; i++) {
    await delay(60);
    initial = measure(0);
  }
  if (!initial || initial.strokes.some((count) => count < 50))
    throw new Error('All running-call control labels must be visible before swiping.');
  const counts = { initial: initial.strokes };
  for (const [code, selected] of [
    ['ArrowDown', 1],
    ['ArrowDown', 2],
    ['ArrowUp', 1],
    ['ArrowUp', 0],
  ]) {
    key(code);
    await delay(200);
    const frame = measure(selected);
    if (!frame || frame.strokes.some((count, i) => count < initial.strokes[i] * 0.7))
      throw new Error(
        code +
          ' erased a call label. Stroke counts ' +
          JSON.stringify({ before: initial.strokes, after: frame?.strokes }),
      );
    if ((initial.fingerprint === frame.fingerprint) !== (selected === 0))
      throw new Error(code + ' failed to move the visible selection.');
    counts[selected] = frame.strokes;
  }
  return counts;
}

// A physical Back gesture reaches Ink as Backspace. Closing the root by
// default destroys its JS context before an asynchronous stop can finish.
export async function checkCallExit(view) {
  const started = performance.now();
  let closed;
  view.setOnClosed((event) => {
    closed = { source: event.source, elapsed: performance.now() - started };
  });
  view.dispatchInput('keydown', 'Backspace');
  view.dispatchInput('keyup', 'Backspace');
  if (!view.isRunning()) throw new Error('Root Back closed before the voice session stopped.');
  for (let i = 0; !closed && i < 60; i++) await new Promise((resolve) => setTimeout(resolve, 50));
  if (closed?.source !== 'window-close' || view.isRunning() || closed.elapsed < 160)
    throw new Error('The running call must finish stopping and then close the Ink app.');
  return closed.source;
}
