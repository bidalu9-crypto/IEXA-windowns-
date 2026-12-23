const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.resolve(__dirname, '..');
function setup(t, html = '') {
  const dom = new JSDOM(`<html data-motion="full"><body>${html}</body></html>`, { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost' });
  t.after(() => dom.window.close());
  const w = dom.window;require('./helpers/install-i18n')(w);
  for (const name of ['ChatPresentation', 'PanelVisibility']) w.eval(fs.readFileSync(path.join(root, `src/renderer/services/${name}.js`), 'utf8'));
  return w;
}

test('user folding counts Unicode characters at 500/501 and preserves full text across repeated toggles', t => {
  const w = setup(t), p = w.IexaChatPresentation, content = w.document.createElement('div');
  for (const text of ['a'.repeat(500), '😀'.repeat(500), '中'.repeat(500)]) { p.foldUser(content, text); assert.equal(content.textContent, text); assert.equal(content.querySelector('button'), null); }
  for (const text of ['😀'.repeat(501), '<script>not html</script>' + '中文\n'.repeat(400)]) {
    p.foldUser(content, text); const button = content.querySelector('button'); assert.ok(button); assert.equal(button.getAttribute('aria-expanded'), 'false');
    assert.equal(content.querySelector('script'), null);
    for (let i = 0; i < 3; i++) {
      button.click(); assert.equal(button.getAttribute('aria-expanded'), 'true'); assert.equal(content.firstChild.textContent, text);
      button.click(); assert.equal(content.getAttribute('data-original'), null); assert.equal(content.firstChild.textContent, Array.from(text).slice(0, 500).join('') + '…');
    }
  }
});

test('stream reconciliation keeps settled block nodes, reveals only additions, and handles rewritten text', t => {
  const w = setup(t, '<div id="content"></div>'), content = w.document.getElementById('content'), p = w.IexaChatPresentation;
  p.renderStream(content, '<p>First.</p><p>Hello</p>');
  const first = content.firstChild, tail = content.lastChild, group = tail.firstChild;
  p.renderStream(content, '<p>First.</p><p>Hello world</p>');
  assert.equal(content.firstChild, first); assert.equal(content.lastChild, tail); assert.equal(tail.firstChild, group);
  assert.equal(group.lastChild.textContent, ' world'); assert.equal(group.lastChild.className, 'stream-reveal');
  assert.equal(content.textContent, 'First.Hello world');
  p.renderStream(content, '<h2>Changed</h2><pre><code class="language-js">const x = 1;</code></pre>');
  assert.equal(content.textContent, 'Changedconst x = 1;'); assert.equal(content.querySelectorAll('p').length, 0);
  const code = content.querySelector('code'); p.renderStream(content, '<h2>Changed</h2><pre><code class="language-js">const x = 1;\nnext();</code></pre>');
  assert.equal(content.querySelector('code'), code);
});

test('reduced motion does not create reveal or send animations; full motion uses composer-to-bubble transform', async t => {
  const w = setup(t, '<div id="message"></div>'), message = w.document.getElementById('message'), calls = [];
  message.getBoundingClientRect = () => ({ right: 600, top: 200, width: 200, height: 80 }); message.animate = (...args) => calls.push(args);
  w.document.documentElement.dataset.motion = 'reduced';
  w.IexaChatPresentation.renderStream(message, '<p>静态</p>'); assert.equal(message.querySelector('.stream-reveal'), null);
  w.IexaChatPresentation.animateSend(message, { right: 650, top: 700, width: 400 });
  await new Promise(r => setTimeout(r, 30)); assert.equal(calls.length, 0);
  w.document.documentElement.dataset.motion = 'full'; w.IexaChatPresentation.animateSend(message, { right: 650, top: 700, width: 400 });
  await new Promise(r => setTimeout(r, 30)); assert.equal(calls.length, 1); assert.match(calls[0][0][0].transform, /translate\(50px, 500px\)/); assert.equal(calls[0][0][1].transform, 'translate(0, 0) scale(1)');
});

test('the sidebar toggle keeps its label, visibility and single persisted preference in sync', t => {
  const w = setup(t, '<button id="leftPanelToggle" data-i18n-aria="tip.hideSidebar"></button>');
  const toggle = w.document.getElementById('leftPanelToggle');
  const check = (shown, label) => {
    assert.equal(w.document.body.classList.contains('left-panel-hidden'), !shown);
    assert.equal(toggle.getAttribute('aria-expanded'), String(shown));
    assert.equal(toggle.getAttribute('aria-label'), label);
    assert.equal(toggle.title, label);
  };
  w.IexaPanelVisibility.init();
  check(true, '隐藏左侧栏');
  assert.equal(w.localStorage.getItem('iexa-panel-visibility'), null);
  toggle.click();
  check(false, '展开左侧栏');
  assert.deepEqual(JSON.parse(w.localStorage.getItem('iexa-panel-visibility')), { left: false });
  w.IexaI18n.setLocale('en-US');
  check(false, 'Show Left sidebar');
  toggle.click();
  check(true, 'Hide Left sidebar');
  assert.deepEqual(JSON.parse(w.localStorage.getItem('iexa-panel-visibility')), { left: true });
});

test('legacy visibility restores only the left choice, and blocked storage leaves the toggle usable', t => {
  const html = '<button id="leftPanelToggle"></button>';
  const w = setup(t, html);
  w.localStorage.setItem('iexa-panel-visibility', '{"left":false,"right":false}');
  w.IexaPanelVisibility.init();
  assert.equal(w.document.body.className, 'left-panel-hidden');
  const toggle = w.document.getElementById('leftPanelToggle');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  toggle.click();
  assert.deepEqual(JSON.parse(w.localStorage.getItem('iexa-panel-visibility')), { left: true });
  const blocked = setup(t, html);
  Object.defineProperty(blocked, 'localStorage', { get() { throw new Error('blocked'); } });
  blocked.IexaPanelVisibility.init();
  const button = blocked.document.getElementById('leftPanelToggle');
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  button.click();
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.equal(blocked.document.body.classList.contains('left-panel-hidden'), true);
});

test('mobile menu opens just the navigation drawer and preserves desktop visibility', t => {
  const w = setup(t, `<button id="leftPanelToggle"></button><button id="mobileMenuBtn"></button>
    <button id="shellOpenProject"></button><div id="mobileDrawerBackdrop" hidden></div>`);
  w.eval(fs.readFileSync(path.join(root, 'src/renderer/services/ShellLayout.js'), 'utf8'));
  w.innerWidth = 390;
  w.IexaPanelVisibility.init();
  w.document.getElementById('leftPanelToggle').click();
  w.initMobileDrawers();
  const menu = w.document.getElementById('mobileMenuBtn');
  const backdrop = w.document.getElementById('mobileDrawerBackdrop');
  const check = open => {
    assert.equal(w.document.body.classList.contains('mobile-sidebar-open'), open);
    assert.equal(menu.getAttribute('aria-expanded'), String(open));
    assert.equal(backdrop.hidden, !open);
    assert.equal(w.document.body.classList.contains('left-panel-hidden'), true);
    assert.deepEqual(JSON.parse(w.localStorage.getItem('iexa-panel-visibility')), { left: false });
  };
  w.document.getElementById('shellOpenProject').click();
  check(false);
  menu.click();
  check(true);
  backdrop.click();
  check(false);
  menu.click();
  w.closeMobileDrawers();
  check(false);
  menu.click();
  w.innerWidth = 760;
  w.dispatchEvent(new w.Event('resize'));
  check(true);
  w.innerWidth = 761;
  w.dispatchEvent(new w.Event('resize'));
  check(false);
});

test('archive mutation sends the boolean flag, updates local list only on success', async t => {
  const { functions } = require('./helpers/transcript-harness.cjs');
  const w = setup(t); let fail = false; const requests = [];
  Object.assign(w, { API_BASE: '', sessionsCache: [{ id: 's', title: 'old' }], renderSessionList: () => {}, IexaDialogs: { alert: async () => {} },
    fetch: async (url, init) => { requests.push({ url, init }); return { ok: !fail, json: async () => fail ? { error: 'failure' } : { session: { id: 's', title: 'old', archived: true } } }; } });
  w.eval(functions(['setSessionArchived']));
  assert.equal(await w.setSessionArchived('s', true), true); assert.equal(w.sessionsCache[0].archived, true); assert.equal(requests[0].init.method, 'PATCH'); assert.deepEqual(JSON.parse(requests[0].init.body), { archived: true });
  fail = true; assert.equal(await w.setSessionArchived('s', false), false); assert.equal(w.sessionsCache[0].archived, true);
});
