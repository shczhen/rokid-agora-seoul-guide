// The caption reader: wraps live text into lens-sized pages and reveals it at reading speed.

const CAPTION_COLUMNS = 32;
const CAPTION_LINES = 3;
const PAGE_HOLD_MS = 1800;

function doubleWidth(char) {
  const code = char.codePointAt(0);
  return (
    (code >= 0x1100 && code <= 0x11ff) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe6f) ||
    (code >= 0xff01 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    code > 0xffff
  );
}

// One nominal column reserves 13 px at a 20 px font size. Keep some margin
// for differences between the system sans-serif and the glasses font.
function latinColumns(char) {
  if ('@W'.includes(char)) return 1.75;
  if ('Mm%w'.includes(char)) return 1.5;
  if (/[A-Z&~+#]/.test(char)) return 1.25;
  return 1;
}

// Offsets count non-space UTF-16 units. Wrapping may discard a separator,
// but an offset still denotes the same text at every viewport size.
function captionPages(text, columns, maxLines) {
  const pages = [];
  let page;
  let lineWidth = 0;
  let offset = 0;
  let space = false;
  let word = '';
  function place(token, width, delay) {
    if (!page || (lineWidth && lineWidth + Number(space) + width > columns)) {
      if (!page || page.lines.length === maxLines) {
        page = { start: offset, end: offset, lines: [], steps: [] };
        pages.push(page);
      }
      page.lines.push('');
      lineWidth = 0;
    }
    const row = page.lines.length - 1;
    const separator = space && lineWidth ? ' ' : '';
    page.lines[row] += separator + token;
    lineWidth += separator.length + width;
    offset += token.length;
    page.end = offset;
    page.steps.push({ row, end: page.lines[row].length, offset, delay });
    space = false;
  }
  function flushWord() {
    if (!word) return;
    let part = '';
    let width = 0;
    for (const char of word) {
      const advance = latinColumns(char);
      if (width + advance > columns) {
        place(part, width, 205);
        part = '';
        width = 0;
      }
      part += char;
      width += advance;
    }
    place(part, width, 205);
    word = '';
  }
  for (const char of text) {
    if (/\s/.test(char)) {
      flushWord();
      space = true;
    } else if (doubleWidth(char)) {
      flushWord();
      place(char, 2, 125);
    } else word += char;
  }
  flushWord();
  return pages;
}

function visibleCaptionLines(page, offset) {
  if (offset <= page.start) return [];
  if (offset >= page.end) return [...page.lines];
  const step = page.steps.find((step) => step.offset >= offset);
  const end = step.end - (step.offset - offset);
  return [...page.lines.slice(0, step.row), page.lines[step.row].slice(0, end)];
}

/** Incremental text reader; its local reading cadence does not use playback timestamps. */
export function createCaptionReader() {
  const entries = [];
  let columns = CAPTION_COLUMNS;
  let maxLines = CAPTION_LINES;
  let pages = [];
  let cursor = 0;
  let visibleEnd = 0;
  let reviewOffset = 0;
  let manualMode = false;
  let nextAt = 0;
  let lastStepAt = 0;
  let following = true;

  function accept(message, source) {
    if (!message || !['user', 'assistant'].includes(message.role)) return false;
    const parts = String(message.id ?? '').split(':');
    if (parts[0] !== message.role || !/^\d+$/.test(parts[1] ?? '')) return false;
    const turn = Number(parts[1]);
    const stream = source === 'history' ? null : (parts[2] ?? '0');
    const siblings = entries.filter((e) => e.turn === turn && e.role === message.role);
    let entry = siblings.find((e) => e.stream === stream);
    // History has no stream ID. It may seed the first live stream but cannot
    // describe two independent streams or replace the other's text.
    if (!entry && stream === null && siblings.length > 1) return false;
    if (!entry) entry = stream === null ? siblings[0] : siblings.find((e) => e.stream === null);
    const interrupted = message.interrupted === true || message.status === 'interrupted';
    const text = typeof message.text === 'string' ? message.text.trim().replace(/\s+/g, ' ') : '';
    if (!entry) {
      if (!text) return false;
      entry = {
        turn,
        role: message.role,
        stream,
        text: '',
        source,
        interrupted: false,
        final: false,
        layout: [],
      };
      entries.push(entry);
    }
    if (stream !== null) entry.stream = stream;
    if (entry.interrupted) return false;
    if (interrupted) entry.interrupted = true;
    if (!text) return interrupted;
    if (source === 'history' && entry.text && (entry.final || !text.startsWith(entry.text)))
      return interrupted;
    if (
      source === 'live' &&
      message.status === 'in-progress' &&
      (entry.final ||
        (entry.source === 'history' &&
          entry.text.startsWith(text) &&
          entry.text.length > text.length))
    )
      return interrupted;
    if (source === 'live' && message.status === 'final') entry.final = true;
    if (source === 'live' || entry.source !== 'live' || text.length > entry.text.length)
      entry.source = source;
    if (entry.text === text) return interrupted;
    entry.text = text;
    entry.layout = captionPages(text, columns, maxLines);
    return true;
  }

  function rebuildPages(old) {
    pages = [];
    for (const entry of entries) for (const layout of entry.layout) pages.push({ entry, layout });
    if (!old) {
      if (!following && pages.length) visibleEnd = pages[0].layout.end;
      return;
    }

    // Following anchors the last visible character. Review anchors the first
    // character of the page the reader chose, even through repeated resizes.
    const offset = following ? visibleEnd : reviewOffset;
    const preferNext = !following || offset === old.layout.start;
    const last = old.entry.layout[old.entry.layout.length - 1];
    cursor = pages.findIndex(
      ({ entry, layout }) =>
        entry === old.entry &&
        (layout.end > offset || (!preferNext && layout.end === offset) || layout === last),
    );
    const page = pages[cursor].layout;
    if (following && visibleEnd >= old.layout.end && page.end > visibleEnd)
      nextAt = Math.min(nextAt, lastStepAt + old.layout.steps[old.layout.steps.length - 1].delay);
    visibleEnd = following ? Math.max(page.start, Math.min(page.end, visibleEnd)) : page.end;
  }

  function ingest(messages, source) {
    const old = pages[cursor];
    let changed = false;
    for (const message of messages || []) if (accept(message, source)) changed = true;
    if (!changed) return;
    entries.sort(
      (a, b) =>
        a.turn - b.turn ||
        (a.role !== b.role ? (a.role === 'user' ? -1 : 1) : Number(a.stream) - Number(b.stream)),
    );
    rebuildPages(old);
  }

  function setLayout(size = {}) {
    const width = Number.isFinite(size.columns) ? Math.max(2, Math.floor(size.columns)) : columns;
    const height = Number.isFinite(size.lines) ? Math.max(1, Math.floor(size.lines)) : maxLines;
    if (width !== columns || height !== maxLines) {
      const old = pages[cursor];
      columns = width;
      maxLines = height;
      for (const entry of entries) entry.layout = captionPages(entry.text, columns, maxLines);
      rebuildPages(old);
    }
    return view();
  }

  function view() {
    const page = pages[cursor];
    return {
      speaker: page?.entry.role ?? '',
      lines: page ? visibleCaptionLines(page.layout, visibleEnd) : [],
      page: page ? cursor + 1 : 0,
      total: pages.length,
      following,
      ...(page?.entry.interrupted ? { interrupted: true } : {}),
    };
  }

  function tick(now) {
    if (!following || !pages.length) return view();
    let page = pages[cursor];
    if (now < nextAt && !page.entry.interrupted) return view();
    if (page.entry.interrupted || visibleEnd >= page.layout.end) {
      let next = cursor + 1;
      while (pages[next]?.entry.interrupted) next++;
      if (next >= pages.length) return view();
      cursor = next;
      page = pages[cursor];
      visibleEnd = page.layout.start;
    }
    const step = page.layout.steps.find((step) => step.offset > visibleEnd);
    visibleEnd = step.offset;
    lastStepAt = now;
    nextAt = now + (visibleEnd === page.layout.end ? PAGE_HOLD_MS : step.delay);
    return view();
  }

  function displayFullPage(now) {
    if (pages[cursor]) {
      reviewOffset = pages[cursor].layout.start;
      visibleEnd = pages[cursor].layout.end;
    }
    lastStepAt = now;
    nextAt = now + PAGE_HOLD_MS;
    return view();
  }

  function hold(now) {
    if (manualMode) return view();
    manualMode = true;
    following = false;
    return displayFullPage(now);
  }

  function move(delta, now) {
    if (!pages.length || !delta) return view();
    cursor = Math.max(0, Math.min(pages.length - 1, cursor + Math.trunc(delta)));
    following = !manualMode && delta > 0 && cursor === pages.length - 1;
    return displayFullPage(now);
  }

  function jumpToLatest(now) {
    manualMode = false;
    following = true;
    cursor = pages.length - 1;
    while (cursor > 0 && pages[cursor].entry.interrupted) cursor--;
    // If every message was interrupted, keep its most recent received words.
    if (pages[cursor]?.entry.interrupted) cursor = pages.length - 1;
    cursor = Math.max(0, cursor);
    return displayFullPage(now);
  }

  return { ingest, tick, move, view, setLayout, hold, jumpToLatest };
}
