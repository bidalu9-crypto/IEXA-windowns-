'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const root = path.join(__dirname, '../src/renderer');

test('shared stack retains five newest notices, evicts before overflow and hides only when empty', async t => {
  const dom = new JSDOM('<body></body>', { runScripts: 'outside-only', url: 'https://example.test' });
  t.after(() => dom.window.close());
  const w = dom.window, document = w.document;
  w.matchMedia = () => ({ matches: false });
  let now = 0, token = 0;
  const timers = new Map();
  w.setTimeout = (fn, delay = 0) => { timers.set(++token, { fn, time: now + delay }); return token; };
  w.clearTimeout = id => timers.delete(id);
  function advance(ms) {
    const end = now + ms;
    while (timers.size) {
      const [id, timer] = [...timers].sort((a,b) => a[1].time - b[1].time)[0];
      if (timer.time > end) break;
      now = timer.time; timers.delete(id); timer.fn();
    }
    now = end;
  }
  let post; const hides = [];
  w.iexaNoticeHost = { onNotice(cb) { post = cb; }, hide(id) { hides.push(id); } };
  for (const file of ['components/NoticeCard.js','notice.js']) w.eval(fs.readFileSync(path.join(root,file),'utf8'));
  post({ seq: 1, kind: 'agent', body: '本轮任务已处理完成' });
  assert.match(document.body.textContent, /iExA 通知信息本轮任务已处理完成/);
  const bodies = () => Array.from(document.querySelectorAll('.iexa-notice-card span'), e => e.textContent);
  for (let seq = 2; seq <= 5; seq++) {
    advance(100); post({ seq, kind: 'natural', body: String(seq) });
  }
  assert.deepEqual(bodies(), ['5','4','3','2','本轮任务已处理完成']);
  post({seq: 6, kind: 'natural', body: '<6>'});
  assert.equal(document.querySelector('.is-leaving span').textContent, '本轮任务已处理完成');
  assert.equal(bodies().length, 5);
  advance(210);
  assert.deepEqual(bodies(), ['<6>','5','4','3','2']);
  post({seq: 2, kind: 'natural', body: '旧消息'});
  advance(4100);
  assert.deepEqual(bodies(), ['<6>','5','4','3']);
  assert.deepEqual(hides, []);
  advance(10000);
  assert.deepEqual(hides, [6]);
  assert.equal(document.querySelectorAll('.iexa-notice-card').length, 0);
});

test('auto responds to the OS; fixed themes and the off switch are independent of app theme', t => {
  const dom = new JSDOM('<html data-theme="light"><body></body></html>', { runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const w = dom.window, media = new w.EventTarget();
  media.matches = true;
  w.matchMedia = query => query.includes('color-scheme') ? media : { matches: false };
  w.Element.prototype.getAnimations = () => [];
  w.eval(fs.readFileSync(path.join(root, 'components/NoticeCard.js'), 'utf8'));
  const api = w.IexaNoticeCard;
  const note = {kind: 'agent', body: '测试'};
  const card = () => w.document.querySelector('.iexa-notice-card');
  api.show(note);
  assert.equal(card().dataset.noticeTheme, 'dark');
  media.matches = false; media.dispatchEvent(new w.Event('change'));
  assert.equal(card().dataset.noticeTheme, 'light');
  api.setPreferences({ noticeTheme: 'dark' });
  media.dispatchEvent(new w.Event('change'));
  assert.equal(card().dataset.noticeTheme, 'dark');
  api.setPreferences({ noticeEnabled: false });
  api.remindIfHidden('暂停', '下一步');
  assert.equal(api.show(note), false);
  w.document.dispatchEvent(new w.Event('visibilitychange'));
  assert.equal(card(), null);
  api.setPreferences({ noticeEnabled: true, noticeTheme: 'auto' });
  api.show({ ...note, noticeTheme: 'light' });
  media.matches = true; media.dispatchEvent(new w.Event('change'));
  assert.equal(card().dataset.noticeTheme, 'light');
});
