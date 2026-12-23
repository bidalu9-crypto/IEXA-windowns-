'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

function fixture(t) {
  const dom = new JSDOM('<main></main><button></button>', { runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  t.after(() => w.close());
  const host = w.document.querySelector('main');
  Object.defineProperties(host, { clientHeight: { value: 200 }, scrollHeight: { value: 1000, writable: true } });
  let id = 0, now = 0;
  const frames = new Map();
  w.performance.now = () => now;
  Object.assign(w, {
    requestAnimationFrame(fn) { frames.set(++id, fn); return id; },
    cancelAnimationFrame(handle) { frames.delete(handle); },
    currentSessionId: 'a', visibleSessionId: 'a', isNearChatBottom: true,
    visibleChatMessages: host, scrollToBottomBtn: w.document.querySelector('button'),
    chatViewIsActive: () => true, IexaI18n: { t: key => key },
  });
  for (const file of ['Motion', 'ChatPresentation', 'UiHelpers']) {
    w.eval(fs.readFileSync(path.join(__dirname, '../src/renderer/services/', file + '.js'), 'utf8'));
  }
  w.initTranscriptScroll();
  return { w, host, step(ms) {
    now += ms;
    const due = [...frames.values()];
    frames.clear();
    for (const fn of due) fn(now);
  } };
}

test('a moving stream follows smoothly and gives the reader control on wheel or session switch', t => {
  const { w, host, step } = fixture(t);
  w.scrollToBottom(); step(16);
  const first = host.scrollTop;
  assert.ok(first > 0 && first < 800);
  host.scrollHeight += 100;
  w.scrollToBottom(); step(16);
  const parked = host.scrollTop;
  assert.ok(parked > first && parked < 900);
  host.dispatchEvent(new w.WheelEvent('wheel', { deltaY: -100 }));
  w.scrollToBottom(); step(600);
  assert.equal(host.scrollTop, parked);
  w.scrollToBottomBtn.click(); step(16);
  assert.ok(host.scrollTop > parked && host.scrollTop < 900);
  w.visibleSessionId = w.currentSessionId = 'b';
  host.scrollTop = 100;
  step(600);
  assert.equal(host.scrollTop, 100);
  w.document.documentElement.dataset.motion = 'reduced';
  w.scrollToBottomBtn.click(); step(16);
  assert.equal(host.scrollTop, 900);
});

test('a long message can reverse its height animation safely', t => {
  const { w, host, step } = fixture(t);
  const text = '中'.repeat(1000);
  w.IexaChatPresentation.foldUser(host, text);
  const [body, button] = host.children;
  Object.defineProperty(body, 'offsetHeight', { get: () => parseFloat(body.style.height) || (body.textContent === text ? 400 : 200) });
  button.click(); step(205);
  assert.equal(body.offsetHeight, 300);
  button.click();
  assert.equal(body.offsetHeight, 300);
  step(360);
  assert.equal(body.style.height, '');
  assert.equal(body.textContent, text.slice(0, 500) + '…');
  assert.equal(button.getAttribute('aria-expanded'), 'false');
});

test('a burst reveals bounded grapheme runs and leaves the final text intact on cancellation', t => {
  const { w, host } = fixture(t);
  const family = '👩‍👩‍👦';
  const text = family.repeat(20);
  w.IexaChatPresentation.renderStream(host, '<p>' + text + '</p>');
  const runs = host.querySelectorAll('.stream-reveal');
  assert.ok(runs.length > 1 && runs.length <= 5);
  for (const run of runs) {
    assert.equal(run.textContent.replaceAll(family, ''), '');
    run.dispatchEvent(new w.Event('animationcancel'));
  }
  assert.equal(host.textContent, text);
  assert.equal(host.querySelector('.stream-reveal'), null);
});

function thinkingFixture(t) {
  const { w, host } = fixture(t);
  const { functions } = require('./helpers/transcript-harness.cjs');
  w.eval(functions(['setPagedText']));
  host.innerHTML = '<details open><pre class="thinking-content"></pre></details>';
  const pre = host.querySelector('pre');
  const append = delta => w.setPagedText(pre, (pre._fullText || '') + delta, {
    followLatest: true, append: w.IexaChatPresentation.appendThinking,
  });
  return { w, pre, append };
}

test('thinking appends only fresh text, preserving the prefix, graphemes and copy selection', t => {
  const { w, pre, append } = thinkingFixture(t);
  const prefix = '已经显示的文字\n';
  w.setPagedText(pre, prefix);
  const first = pre.firstChild;
  const family = '👩‍👩‍👦';
  append(family.repeat(14));
  const runs = [...pre.querySelectorAll('.stream-reveal')];
  assert.ok(runs.length > 1 && runs.length <= 4);
  for (const run of runs) assert.equal(run.textContent.replaceAll(family, ''), '');
  const range = w.document.createRange();
  range.selectNodeContents(runs[0].firstChild);
  w.getSelection().addRange(range);
  const selected = w.getSelection().toString();
  append('\n<原样保留> & 正文');
  for (const run of runs) run.dispatchEvent(new w.Event('animationend'));
  assert.equal(w.getSelection().toString(), selected);
  assert.equal(pre.firstChild, first);
  assert.equal(pre.textContent, prefix + family.repeat(14) + '\n<原样保留> & 正文');
  assert.equal(pre._fullText, pre.textContent);
});

test('long live thinking follows a new page and leaves a manually selected page alone', t => {
  const { pre, append } = thinkingFixture(t);
  const first = '证'.repeat(16000);
  append(first);
  append('新页');
  assert.equal(pre.textContent, '新页');
  assert.equal(pre.querySelector('.stream-reveal').textContent, '新页');
  assert.equal(pre._pager.label.textContent, '2 / 2');
  pre._pager.previous.click();
  const original = pre.firstChild;
  append('追加');
  assert.equal(pre.textContent, first);
  assert.equal(pre.firstChild, original);
  assert.equal(pre._fullText, first + '新页追加');
  pre._pager.next.click();
  assert.equal(pre.textContent, '新页追加');
  assert.equal(pre.childElementCount, 0, 'browsing pages does not replay live effects');
  append('文字');
  assert.equal(pre.textContent, '新页追加文字');
  assert.equal(pre.querySelector('.stream-reveal').textContent, '文字');
});

test('folded, detached and reduced-motion thinking stays plain and catches up without replay', t => {
  const { w, pre, append } = thinkingFixture(t);
  const block = pre.parentElement;
  block.open = false;
  append('折叠');
  block.open = true;
  block.remove();
  append('后台');
  w.document.body.append(block);
  w.document.documentElement.dataset.motion = 'reduced';
  append('静态');
  assert.equal(pre.childElementCount, 0);
  w.document.documentElement.dataset.motion = 'full';
  append('新内容');
  assert.equal(pre.querySelector('.stream-reveal').textContent, '新内容');
  assert.equal(pre.textContent, '折叠后台静态新内容');
  for (let i = 0; i < 200; i++) append('密集更新');
  assert.ok(pre.childElementCount <= 24);
  assert.equal(pre.textContent, pre._fullText);
});
