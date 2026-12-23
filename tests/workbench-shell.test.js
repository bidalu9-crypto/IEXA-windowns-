const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.join(__dirname, '../src/renderer');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const shell = fs.readFileSync(path.join(root, 'services/WorkbenchShell.js'), 'utf8');
const skin = fs.readFileSync(path.join(root, 'workbench.css'), 'utf8');
function fixture(t) { const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost/' }); t.after(() => dom.window.close()); require('./helpers/install-i18n')(dom.window); dom.window.eval(shell); return dom.window; }
const tick = () => new Promise(r => setImmediate(r));
test('unique IDs, sprite references and original navigation destinations', t => {
  const w = fixture(t); const d = w.document; const ids = [...d.querySelectorAll('[id]')].map(el => el.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const use of d.querySelectorAll('use')) { const id = use.getAttribute('href'); if (id?.startsWith('#')) assert.ok(d.getElementById(id.slice(1)), id); }
  for (const b of d.querySelectorAll('.nav-btn')) assert.ok(d.getElementById(`view-${b.dataset.view}`));
  assert.deepEqual([...d.querySelectorAll('#view-settings-home .nav-btn')].map(b => b.dataset.view).sort(), ['appearance','bots','doc','mcp','pet','plugins','scheduled','skills','soul','sync','token-calculator','about'].sort());
  assert.equal(d.querySelectorAll('.sidebar-nav .nav-btn').length, 3);
  assert.equal(d.querySelector('.sidebar-nav details'), null);
});
test('the header separates the project and terminal dialogs and keeps the new chat shortcut', t => {
  const d = fixture(t).document;
  let count = 0;
  d.getElementById('newSessionBtn').addEventListener('click', () => count++);
  d.getElementById('shellNewThread').click();
  assert.equal(count, 1);
  const category = d.getElementById('shellNewCategory');
  assert.equal(category.textContent.trim(), '新建分类');
  assert.equal(category.childElementCount, 0);
  assert.equal(d.getElementById('shellAddProject'), null);
  assert.equal(d.querySelector('.sessions-header [data-i18n="sidebar.projects"]'), null);
  const actions = d.querySelector('.workbench-header-actions');
  assert.deepEqual([...actions.querySelectorAll('button')].map(button => [button.id, button.textContent.trim(), button.querySelector('use').getAttribute('href')]), [
    ['shellTerminalBtn', '终端', '#ui-terminal'], ['shellOpenProject', '项目', '#ui-folder'], ['naturalChatBtn', '小楠', '#ui-heart'],
  ]);
  assert.equal(actions.nextElementSibling.id, 'leftPanelToggle');
  assert.equal(d.querySelector('.workbench-breadcrumb,#shellViewTitle,#shellProjectCrumb'), null);
  assert.ok(d.querySelector('#shellTerminalBtn[aria-controls="terminalDialog"]'));
  assert.ok(d.querySelector('#shellOpenProject[aria-controls="projectDialog"]'));
  assert.ok(d.querySelector('dialog#projectDialog #filesPanel #workspaceSearchInput'));
  assert.ok(d.querySelector('dialog#terminalDialog #terminalPanel #terminalOutput'));
  assert.equal(d.getElementById('terminalDialogTitle').textContent, 'PowerShell');
  assert.deepEqual([...d.querySelectorAll('#terminalDialog :is(button,select,textarea,input)')].map(el => el.id), ['terminalDialogClose']);
  assert.equal(d.querySelector('#shellFocusBtn,#chatFocusToggle,#rightPanelToggle,#filesResizer,#idePanel,#gitPanel,.chat-layout .files-panel'), null);
});
test('Ctrl+N no longer opens a new chat', t => {
  const w = fixture(t); let calls = 0; w.document.getElementById('newSessionBtn').onclick = () => calls++;
  for (const props of [{ctrlKey:true},{ctrlKey:true,repeat:true},{ctrlKey:true,isComposing:true},{metaKey:true}]) w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'n', cancelable: true, ...props }));
  assert.equal(calls, 0);
});
test('navigation stays current without copying page or project names into the toolbar', async t => {
  const w = fixture(t); const d = w.document;
  const header = d.querySelector('.workbench-header');
  const initial = header.textContent;
  d.querySelector('.nav-btn.active').classList.remove('active');
  const settings = d.querySelector('[data-view="settings"]'); settings.classList.add('active');
  d.getElementById('filesPanelTitle').textContent = '<img src=x onerror=alert(1)>';
  await tick();
  assert.equal(settings.getAttribute('aria-current'), 'page');
  settings.classList.remove('active'); d.querySelector('[data-view="appearance"]').classList.add('active'); await tick();
  assert.ok(d.getElementById('settingsHomeBtn').classList.contains('is-parent'));
  assert.equal(header.querySelector('img'), null);
  assert.equal(header.textContent, initial);
});
test('skin is last, honors reduced motion and locks send icon transform', () => {
  assert.ok(html.indexOf('workbench.css') > html.indexOf('styles/studio.css'));
  assert.match(skin, /prefers-reduced-motion: reduce/);
  assert.match(skin, /#sendBtn:active \.send-icon[^}]+translate\(-58%, -50%\)/);
});
test('the conversation row follows the visible session and shows typing only in natural mode', async t => {
  const w = fixture(t), d = w.document;
  const row = d.getElementById('chatViewTabs');
  const title = d.getElementById('chatViewTitle');
  const mark = d.getElementById('shellTyping');
  w.IexaNaturalChat = { currentChatMode: () => d.body.dataset.chatMode };
  w.IexaSessionView = { isNaturalSpeakingNow: () => true };
  w.sessionsCache = [{ id: 'a', title: '第一条对话' }, { id: 'b', title: '第二条对话' }];
  w.visibleSessionId = 'a';
  const list = d.getElementById('sessionsList');
  list.textContent = 'sessions loaded'; await tick();
  assert.equal(title.textContent, '第一条对话');
  w.visibleSessionId = 'b';
  list.textContent = 'session switched'; await tick();
  assert.equal(title.textContent, '第二条对话');
  w.sessionsCache[1].title = '<新名称>';
  list.textContent = 'session renamed'; await tick();
  assert.equal(title.textContent, '<新名称>');
  assert.equal(title.title, '<新名称>');
  assert.equal(title.childElementCount, 0);
  assert.equal(row.firstElementChild.firstElementChild, title);
  assert.equal(mark.previousElementSibling, title);
  assert.equal(row.lastElementChild.getAttribute('role'), 'tablist');
  assert.equal(row.nextElementSibling.id, 'goalBar');
  assert.ok(mark.hidden);
  d.body.dataset.chatMode = 'natural'; await tick();
  assert.equal(title.textContent, '小楠');
  assert.equal(mark.hidden, false);
  assert.equal(d.querySelector('.workbench-header').contains(mark), false);
  assert.equal(d.getElementById('naturalChatBtn').textContent, '小楠');
  d.body.dataset.chatMode = 'standard'; await tick();
  assert.equal(title.textContent, '<新名称>');
  assert.ok(mark.hidden);
});
