import test from 'node:test';
import assert from 'node:assert/strict';
import { createCaptionReader } from '../examples/agent/pages/call/captions.js';

const caption = (id, text, status = 'final') => ({ id, role: id.split(':')[0], text, status });
const words = (n) => Array.from({ length: n }, (_, i) => 'word' + (i + 1)).join(' ');

test('a complete caption starts with its first word, holds the finished page and plays all pages in order', () => {
  const reader = createCaptionReader();
  assert.deepEqual(reader.view(), { speaker: '', lines: [], page: 0, total: 0, following: true });
  const full = words(60);
  reader.ingest([caption('assistant:1:0', full)], 'live');
  assert.deepEqual(reader.tick(0).lines, ['word1']);
  assert.deepEqual(reader.tick(120).lines, ['word1']);
  assert.deepEqual(reader.tick(210).lines, ['word1 word2']);
  const recorded = new Map();
  let previous = reader.view(),
    lastChange = 210;
  for (let now = 310; now < 36000; now += 100) {
    const current = reader.tick(now);
    assert(current.lines.length <= 3);
    assert(current.lines.every((l) => l.length <= 32));
    if (current.page !== previous.page) {
      assert.equal(current.page, previous.page + 1);
      assert(now - lastChange >= 1700, 'completed page must remain readable');
    }
    const rendered = current.lines.join(' ');
    if (recorded.get(current.page) !== rendered) lastChange = now;
    recorded.set(current.page, rendered);
    previous = current;
  }
  assert.equal(recorded.size, previous.total);
  assert.equal([...recorded.values()].join(' '), full);
});

test('live edits and history merge into one turn, while separate streams and turns remain readable', () => {
  const r = createCaptionReader();
  r.ingest([caption('user:1', 'Meet me in Seoul')], 'history');
  r.ingest([caption('user:1:2', 'Meet me', 'in-progress')], 'live');
  assert.equal(r.view().total, 1);
  assert.deepEqual(r.move(-1, 0).lines, ['Meet me in Seoul']);
  r.ingest([caption('user:1:2', 'Meet me in Busan')], 'live');
  assert.deepEqual(r.view().lines, ['Meet me in Busan']);
  const snapshot = [
    caption('assistant:1:8', 'Take line two'),
    caption('assistant:1:9', 'Then change at City Hall'),
    caption('user:2:1', 'Thank you'),
  ];
  r.ingest(snapshot, 'live');
  r.ingest([caption('assistant:1', 'Take line two Then change at City Hall')], 'history');
  r.ingest(snapshot, 'live');
  assert.equal(r.view().total, 4);
  assert.deepEqual(r.move(1, 2).lines, ['Take line two']);
  assert.deepEqual(r.move(1, 3).lines, ['Then change at City Hall']);
  assert.deepEqual(r.move(1, 4).lines, ['Thank you']);
  assert.equal(r.view().following, true);
});

test('new turns wait and manual review stays pinned even if earlier history appears', () => {
  const r = createCaptionReader();
  r.ingest([caption('assistant:2:1', 'Where are you going?')], 'live');
  r.tick(0);
  r.ingest([caption('user:3:0', words(45))], 'live');
  assert.equal(r.tick(250).speaker, 'assistant');
  const first = r.move(-1, 260);
  assert.deepEqual(first.lines, ['Where are you going?']);
  r.ingest([caption('user:1', 'Earlier context'), caption('assistant:4', 'Next reply')], 'history');
  assert.deepEqual(r.tick(100000).lines, first.lines);
  assert.equal(r.view().page, 2);
  assert.equal(r.view().following, false);
  assert.equal(r.move(1, 100001).following, false);
  const latest = r.move(100, 100003);
  assert.deepEqual(latest.lines, ['Next reply']);
  assert.equal(latest.following, true);
  r.ingest([caption('user:5:0', 'Another question')], 'live');
  assert.equal(r.tick(100010).speaker, 'assistant');
  assert.deepEqual(r.tick(102000).lines, ['Another']);
});

test('CJK characters reveal separately; mixed languages and long words wrap without data loss', () => {
  const r = createCaptionReader();
  const chinese = '走左边楼梯去江南站',
    korean = '강남역';
  const text = chinese.repeat(7) + korean.repeat(4) + ' ' + 'x'.repeat(81);
  r.ingest([caption('assistant:7:3', text)], 'live');
  assert.deepEqual(r.tick(0).lines, ['走']);
  assert.deepEqual(r.tick(130).lines, ['走左']);
  const pages = [];
  for (let i = 0; i < r.view().total; i++) {
    const p = r.move(i === 0 ? -1 : 1, 1000 + i);
    assert(p.lines.length <= 3);
    for (const line of p.lines)
      assert([...line].reduce((sum, c) => sum + (c.codePointAt(0) > 127 ? 2 : 1), 0) <= 32);
    pages.push(...p.lines);
  }
  assert.equal(pages.join('').replace(/ /g, ''), text.replace(/ /g, ''));
});

test('interruption stops automatic display but preserves received text for manual review', () => {
  const r = createCaptionReader();
  const prior = words(35);
  r.ingest([caption('assistant:1:1', prior, 'in-progress')], 'live');
  r.tick(0);
  r.ingest([caption('assistant:1:1', '', 'interrupted')], 'live');
  r.ingest([caption('assistant:1:1', 'stale response')], 'history');
  assert.deepEqual(r.tick(1000).lines, ['word1']);
  assert(r.view().interrupted);
  r.ingest([caption('user:2:1', 'One instead')], 'live');
  assert.deepEqual(r.tick(1100).lines, ['One']);
  const back = r.move(-1, 1200);
  assert.equal(back.interrupted, true);
  assert.match(back.lines.join(' '), /word35$/);
  assert.equal(back.following, false);
});

test('rapid partial packets keep the reading cadence and a stale history snapshot cannot erase known words', () => {
  const r = createCaptionReader();
  r.ingest([caption('assistant:1:0', 'The', 'in-progress')], 'live');
  assert.deepEqual(r.tick(0).lines, ['The']);
  r.ingest([caption('assistant:1:0', 'The next', 'in-progress')], 'live');
  assert.deepEqual(r.tick(2).lines, ['The']);
  assert.deepEqual(r.tick(210).lines, ['The next']);
  r.ingest([caption('assistant:1', 'The next train leaves now')], 'history');
  r.ingest([caption('assistant:1', 'The next train')], 'history');
  assert.deepEqual(r.move(-1, 220).lines, ['The next train leaves now']);
});

test('wide Latin runs wrap within the display and preserve every original code point', () => {
  const read = (text) => {
    const reader = createCaptionReader();
    reader.ingest([caption('assistant:1:0', text)], 'live');
    const lines = [];
    for (let i = 0; i < reader.view().total; i++)
      lines.push(...reader.move(i === 0 ? -1 : 1, i).lines);
    return lines;
  };
  for (const [glyph, maxPerLine] of [
    ['W', 18],
    ['M', 21],
    ['@', 18],
    ['m', 21],
    ['%', 21],
  ]) {
    const text = glyph.repeat(96);
    const lines = read(text);
    assert(lines.every((line) => [...line].length <= maxPerLine));
    assert.equal(lines.join(''), text);
  }
  const mixed = 'West문🚇Way@'.repeat(11);
  assert.equal(read(mixed).join(''), mixed);
  const english = 'Walk with me to station M and exit at gate W';
  assert.equal(read(english).join(' '), english);
  for (const glyph of ['문', '去', '🚇']) {
    assert.deepEqual(read(glyph), [glyph]);
    assert([...read(glyph.repeat(19))[0]].length <= 16);
  }
});

test('viewport dimensions set the row count and wrap all text without loss', () => {
  for (const [columns, lines] of [
    [32, 4],
    [34, 11],
    [46, 16],
  ]) {
    const r = createCaptionReader();
    r.setLayout({ columns, lines });
    const text = words(220) + ' 문🚇去 ' + '@'.repeat(60);
    r.ingest([caption('assistant:2:1', text)], 'live');
    const all = [];
    const first = r.hold(0);
    assert.equal(first.lines.length, lines);
    for (let i = 0; i < first.total; i++) {
      const page = i ? r.move(1, i) : first;
      assert(page.lines.length <= lines);
      for (const line of page.lines) assert([...line].length <= columns);
      all.push(...page.lines);
    }
    assert.equal(all.join('').replaceAll(' ', ''), text.replaceAll(' ', ''));
  }
});

test('repeated resizes preserve the exact last revealed character inside a long word', () => {
  const r = createCaptionReader();
  r.setLayout({ columns: 6, lines: 1 });
  r.ingest([caption('assistant:1:0', 'ABCDEFGHIJKL🚇XYZ')], 'live');
  assert.deepEqual(r.tick(0).lines, ['ABCD']);
  assert.deepEqual(r.tick(1900).lines, ['EFGH']);
  const expanded = r.setLayout({ columns: 28, lines: 4 });
  assert.deepEqual(expanded.lines, ['ABCDEFGH']);
  assert.deepEqual(r.setLayout({ columns: 6, lines: 1 }).lines, ['EFGH']);
  r.setLayout({ columns: 28, lines: 4 });
  assert.deepEqual(r.tick(1950).lines, ['ABCDEFGH']);
  assert.deepEqual(r.tick(2150).lines, ['ABCDEFGHIJKL']);
  assert.deepEqual(r.tick(2400).lines, ['ABCDEFGHIJKL🚇']);
  assert.deepEqual(r.tick(2600).lines, ['ABCDEFGHIJKL🚇XYZ']);
});

test('manual review keeps its original place across page sizes, history insertion and interruption', () => {
  const r = createCaptionReader();
  const compact = { columns: 10, lines: 2 };
  r.setLayout(compact);
  r.ingest([caption('assistant:2:1', words(50), 'in-progress')], 'live');
  r.hold(0);
  const original = r.move(9, 1);
  const firstWord = original.lines[0].split(' ')[0];
  const expanded = r.setLayout({ columns: 32, lines: 8 });
  assert(expanded.lines.join(' ').split(' ').includes(firstWord));
  assert.equal(expanded.following, false);
  r.ingest(
    [caption('assistant:2:1', '', 'interrupted'), caption('user:3:0', 'New question')],
    'live',
  );
  r.ingest([caption('user:1', 'Earlier question')], 'history');
  assert.equal(r.tick(100000).speaker, 'assistant');
  assert.deepEqual(r.setLayout(compact).lines, original.lines);
  assert.equal(r.view().interrupted, true);
  assert.equal(r.view().page, original.page + 1);
});

test('hold pins the last page and one action resumes the latest eligible turn and live increments', () => {
  const r = createCaptionReader();
  r.setLayout({ columns: 11, lines: 2 });
  r.hold(0);
  r.ingest([caption('user:1:0', 'Where now'), caption('assistant:1:0', words(32))], 'live');
  assert.deepEqual(r.view().lines, ['Where now']);
  assert.equal(r.move(100, 10).following, false);
  const older = r.view();
  r.ingest(
    [
      caption('user:2:0', 'This exit', 'in-progress'),
      caption('assistant:2:0', 'Interrupted', 'interrupted'),
    ],
    'live',
  );
  assert.deepEqual(r.tick(100000).lines, older.lines);
  const newest = r.jumpToLatest(100001);
  assert.equal(newest.speaker, 'user');
  assert.deepEqual(newest.lines, ['This exit']);
  assert.equal(newest.following, true);
  r.ingest([caption('user:2:0', 'This exit now', 'in-progress')], 'live');
  assert.deepEqual(r.tick(100300).lines, ['This exit', 'now']);
  r.ingest([caption('assistant:3:0', 'Follow me')], 'live');
  assert.deepEqual(r.tick(103000).lines, ['Follow']);
  const empty = createCaptionReader();
  empty.hold(0);
  assert.deepEqual(empty.jumpToLatest(1), {
    speaker: '',
    lines: [],
    page: 0,
    total: 0,
    following: true,
  });
});
