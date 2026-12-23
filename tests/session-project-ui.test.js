'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { functions } = require('./helpers/transcript-harness.cjs');
const root = path.resolve(__dirname, '..');

function setup(t) {
  const dom = new JSDOM('<body><div id="sessionsList"></div></body>', { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost' });
  t.after(() => dom.window.close());
  const w = dom.window;
  require('./helpers/install-i18n')(w);
  Object.assign(w, {
    API_BASE: '', sessionsList: w.document.getElementById('sessionsList'), currentSessionId: 'a-new', projectRoot: 'C:\\work\\alpha',
    sessionsCache: [], sessionRuntimes: new Map(), escapeHtml: value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;'),
    uiIcon: name => `<svg data-icon="${name}"></svg>`, formatTime: value => String(value),
    // The category panel lives in app.js; this harness renders the list only, and
    // no test here files conversations into a category.
    sidebarCategories: () => [],
    naturalSpeakingSessions: new Set(), sessionMenuPress: null,
    IexaDialogs: { alert: async () => {} },
  });
  w.eval(functions(['renderSessionList', 'sessionChevronMarkup', 'restoreSidebarScroll', 'readCollapsedProjects', 'writeCollapsedProjects', 'toggleSessionPin', 'openSessionMenu', 'closeSessionMenu', 'sessionMenuOutside', 'sessionMenuKeyboard', 'sessionMenuViewportChanged', 'sessionMenuActionsKey', 'positionSessionMenu', 'installSessionListControls']));
  return w;
}

test('session list groups projects and sorts pinned conversations first', t => {
  const w = setup(t);
  w.sessionsCache = [
    { id: 'a-new', title: 'Alpha latest', updated: 30, projectRoot: 'C:\\work\\alpha', projectName: 'alpha' },
    { id: 'b-old', title: 'Beta', updated: 5, projectRoot: 'D:\\work\\beta', projectName: 'beta' },
    { id: 'a-pin', title: 'Alpha pinned', updated: 10, pinned: true, pinnedAt: 40, projectRoot: 'C:\\work\\alpha', projectName: 'alpha' },
  ];
  w.renderSessionList();
  const groups = [...w.document.querySelectorAll('.session-project-group')];
  assert.equal(groups.length, 2);
  assert.match(groups[0].querySelector('.session-project-heading').textContent, /alpha2/);
  assert.deepEqual([...groups[0].querySelectorAll('.session-item')].map(item => item.dataset.id), ['a-pin', 'a-new']);
  const dots = groups[0].querySelector('.session-item-more');
  assert.equal(dots.getAttribute('aria-label'), '更多操作');
  assert.equal(dots.getAttribute('aria-expanded'), 'false');
  assert.equal(groups[0].querySelectorAll('.session-item-pin, .session-item-archive, .session-item-delete').length, 0, 'old inline actions are gone');
  w.openSessionMenu('a-pin', dots);
  assert.equal(dots.getAttribute('aria-expanded'), 'true');
  assert.deepEqual([...w.document.querySelectorAll('.session-menu-item span')].map(el => el.textContent), ['锁定会话', '重命名', '取消置顶', '存档会话', '移出项目', '无分类', '删除会话']);
  w.closeSessionMenu();
  assert.equal(w.document.querySelector('.session-menu'), null);
  assert.equal(dots.getAttribute('aria-expanded'), 'false');
  assert.match(groups[1].querySelector('.session-project-heading').textContent, /beta1/);
});

test('more actions survive a stream update during a click, transcript scroll and the final list refresh', async t => {
  const w = setup(t), d = w.document;
  const scroll = d.createElement('div');
  scroll.id = 'sidebarScroll';
  d.body.append(scroll);
  scroll.append(w.sessionsList);
  const transcript = d.body.appendChild(d.createElement('div'));
  w.newSessionBtn = d.createElement('button');
  w.installSessionListControls();
  const session = { id: 'a-new', title: 'Streaming', running: true, lastMessageAt: 30 };
  w.sessionsCache = [session, { id: 'b', title: 'Other', lastMessageAt: 20 }];
  w.renderSessionList();
  const dots = () => d.querySelector('[data-session-menu="a-new"]');
  const button = dots();
  const down = new w.MouseEvent('pointerdown', { bubbles: true });
  Object.defineProperty(down, 'isPrimary', { value: true });
  button.dispatchEvent(down);
  w.renderSessionList();
  assert.equal(dots(), button, 'a refresh must not detach the button before click');
  button.dispatchEvent(new w.Event('pointerup', { bubbles: true }));
  w.openSessionMenu(session.id, button);
  const menu = d.querySelector('.session-menu');
  assert.ok(menu);
  await new Promise(resolve => w.setTimeout(resolve, 5));
  transcript.dispatchEvent(new w.Event('scroll'));
  session.running = false;
  session.lastMessageAt = 10;
  w.renderSessionList();
  assert.equal(d.querySelector('.session-menu'), menu);
  assert.equal(d.querySelector('.session-item-more[aria-expanded="true"]'), dots());
  assert.equal(menu.querySelector('[data-ui-action="deleteSession"]').dataset.uiArg, session.id);
  assert.ok(menu.contains(d.activeElement));
  d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape' }));
  assert.equal(d.activeElement, dots());
  w.openSessionMenu(session.id, dots());
  scroll.scrollTop = 12;
  scroll.dispatchEvent(new w.Event('scroll'));
  assert.equal(d.querySelector('.session-menu'), null);
  w.openSessionMenu(session.id, dots());
  session.archived = true;
  w.renderSessionList();
  assert.equal(d.querySelector('.session-menu'), null);
});

test('standalone conversations stay in Recent below project folders', t => {
  const w = setup(t);
  w.sessionsCache = [
    { id: 'p1', title: 'In project', updated: 30, projectRoot: 'C:\\work\\alpha', projectName: 'alpha' },
    // 旧数据可能带着上一个项目的 projectName：分组名只认 i18n，不认这个名字。
    { id: 'n1', title: 'No project', updated: 10, projectRoot: '', projectName: 'alpha' },
  ];
  w.renderSessionList();
  const groups = [...w.document.querySelectorAll('.session-project-group')];
  assert.equal(groups.length, 2);
  assert.equal(groups[0].dataset.projectRoot, 'C:\\work\\alpha');
  assert.equal(groups[1].dataset.projectRoot, '');
  assert.match(groups[1].querySelector('.session-project-heading').textContent, /最近/);
  assert.doesNotMatch(groups[1].querySelector('.session-project-heading').textContent, /alpha/);
  assert.deepEqual([...groups[1].querySelectorAll('.session-item')].map(item => item.dataset.id), ['n1']);
});

test('pin mutation updates local metadata only after server success', async t => {
  const w = setup(t); const requests = [];
  w.sessionsCache = [{ id: 's', title: 'Session', updated: 1, projectRoot: '', projectName: '无项目', pinned: false }];
  w.fetch = async (url, init) => { requests.push({ url, init }); return { ok: true, json: async () => ({ session: { ...w.sessionsCache[0], pinned: true, pinnedAt: 9 } }) }; };
  assert.equal(await w.toggleSessionPin('s'), true);
  assert.equal(w.sessionsCache[0].pinned, true);
  assert.deepEqual(JSON.parse(requests[0].init.body), { pinned: true });
  w.fetch = async () => ({ ok: false, json: async () => ({ error: 'failure' }) });
  assert.equal(await w.toggleSessionPin('s'), false);
  assert.equal(w.sessionsCache[0].pinned, true);
});

test('a conversation without a project can be filed into the open project from its menu', t => {
  const w = setup(t);
  w.sessionsCache = [{ id: 'n1', title: 'No project', updated: 10, projectRoot: '' }];
  w.renderSessionList();
  const dots = w.document.querySelector('.session-item-more');
  w.openSessionMenu('n1', dots);
  const labels = [...w.document.querySelectorAll('.session-menu-item span')].map(el => el.textContent);
  assert.ok(labels.includes('归入当前项目'));
  assert.ok(!labels.includes('移出项目'));
  assert.equal(w.document.querySelector('[data-ui-action="attachSessionProject"]').disabled, false);
  // 没有打开项目就没有目标：按钮置灰，而不是悄悄归到某个路径上。
  w.closeSessionMenu();
  w.projectRoot = null;
  w.openSessionMenu('n1', dots);
  assert.equal(w.document.querySelector('[data-ui-action="attachSessionProject"]').disabled, true);
});

test('startup batch launches direct server entry without password arguments', () => {
  // 真正的启动脚本是 http-build-start.bat（start.bat 从来没进过仓库）。
  const bat = fs.readFileSync(path.join(root, 'http-build-start.bat'), 'utf8');
  // 直接起 server 入口，不带任何密码/令牌参数：本地回环走 trustLoopback。
  assert.match(bat, /"%NODE_EXE%" dist\\main\\server\.js/i);
  assert.doesNotMatch(bat, /password|passwd|login[_-]?code|--token/i);
  const server = fs.readFileSync(path.join(root, 'src/main/server.ts'), 'utf8');
  assert.match(server, /startServer\(PORT, true, '127\.0\.0\.1', \{ trustLoopback: true \}\)/);
});
