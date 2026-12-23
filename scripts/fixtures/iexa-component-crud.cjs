'use strict';

// Product CRUD is driven only through the production DesktopAgent controls.
// Direct filesystem writes below prepare unique initial inputs before checks;
// DOM/GET/filesystem reads are independent result oracles, never mutation paths.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { workspaceDialogs } = require('../helpers/workspace-dialogs.cjs');

async function runCrud(h) {
  const dialogs = workspaceDialogs(h);
  const q = JSON.stringify;
  const fixture = fs.realpathSync.native(h.report.fixture.root || h.fixture);
  const project = fs.realpathSync.native(h.report.fixture.project);
  const token = String(h.report.runId).replace(/[^a-zA-Z0-9-]/g, '').slice(0, 36);
  assert.ok(token.length >= 8, 'Unique owned CRUD run token');
  const projectRelative = path.relative(fixture, project);
  assert.ok(projectRelative && !projectRelative.startsWith('..') && !path.isAbsolute(projectRelative), 'CRUD project is inside this harness fixture');
  const prefix = 'component-crud-' + token;
  const names = {
    filesFile: prefix + '-files.txt', filesDirectory: prefix + '-files-dir',
  };
  const receipt = 'COMPONENT_CRUD_DISK_RECEIPT ' + h.report.runId + '\n';
  function owned(relative) {
    assert.ok(typeof relative === 'string' && relative.split('/')[0].startsWith(prefix), 'Only this CRUD fixture entry may change: ' + relative);
    const absolute = path.resolve(project, relative);
    const inside = path.relative(project, absolute);
    assert.ok(inside && inside !== '..' && !inside.startsWith('..' + path.sep) && !path.isAbsolute(inside), 'CRUD target stays inside owned project');
    return absolute;
  }
  const baseline = [];
  function inputFile(relative) {
    const absolute = owned(relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, receipt, { flag: 'wx' });
    baseline.push({ relative, sha256: createHash('sha256').update(fs.readFileSync(absolute)).digest('hex'), bytes: Buffer.byteLength(receipt) });
  }
  // Initial data is deliberately separate for each independent scenario.
  inputFile(names.filesFile);
  inputFile(names.filesDirectory + '/nested/receipt.txt');
  h.report.crudCoverage = {
    fixtureProject: project, baseline,
    mutationRoute: 'Only h click/type/key/selectorAction product UI; fs writes prepared initial inputs before checks.',
    unavailableFeatures: [
      { surface: 'Files context menu', feature: 'Create file/folder', covered: false, reason: 'Only delete/copy/copy-path are available.', evidence: ['#filesContextMenu'] },
      { surface: 'Files context menu', feature: 'Rename file/folder', covered: false, reason: 'The project file menu has no rename action.', evidence: ['#filesContextMenu'] },
    ],
    boundaries: ['No GUI or Node execution is implied by this source module existing.', 'Incomplete or failed checks remain failed in report.checks; no direct API mutation substitutes for product actions.'],
  };
  h.save();

  const read = expression => h.read(expression);
  const visible = selector => read(`(()=>{const e=document.querySelector(${q(selector)});if(!e||e.closest('[hidden]'))return false;const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>1&&r.height>1&&s.display!=='none'&&s.visibility!=='hidden'})()`);
  const exists = selector => read(`!!document.querySelector(${q(selector)})`);
  const text = selector => read(`document.querySelector(${q(selector)})?.textContent || ''`);
  const shown = selector => h.until(() => visible(selector), 'Actual CRUD control visible: ' + selector, 14000);
  const gone = selector => h.until(async () => !(await visible(selector)), 'Actual CRUD control closed: ' + selector, 12000);
  const click = selector => h.clickSelector(selector);
  const get = route => read(`fetch(${q(route)},{cache:'no-store'}).then(async r=>{const d=await r.json();if(!r.ok)throw Error('GET '+r.status+' '+JSON.stringify(d));return d})`);
  const sessions = () => get('/api/sessions');
  const activeId = () => read("document.querySelector('.session-item.active')?.dataset.id || ''");
  const filesRow = relative => '#filesList .files-item[data-path=' + q(relative) + ']';
  const list = relative => get('/api/fs/list?path=' + encodeURIComponent(relative || '.'));
  const normalized = value => path.resolve(value).replace(/\\/g, '/').toLowerCase();
  async function assertProject() {
    const actual = await get('/api/project');
    assert.equal(normalized(actual.root || actual.project?.root || ''), normalized(project), 'Actual product route is the owned CRUD project');
  }
  async function confirm(accept) {
    const dialog = 'dialog.iexa-app-dialog[open]';
    await shown(dialog);
    await click(dialog + (accept ? ' .btn-primary' : ' .iexa-app-dialog-actions button:not(.btn-primary)'));
    await gone(dialog);
  }
  async function conversation() {
    await h.nav('chat');
    if (await visible('[data-chat-view="conversation"]')) await click('[data-chat-view="conversation"]');
    await shown('#chatInput');
    await h.until(async () => !(await visible('#stopBtn')) && await visible('#sendBtn'), 'CRUD starts with idle conversation', 20000);
  }
  async function projectSession() {
    await conversation();
    const target = h.report.fixture.sid;
    assert.ok((await sessions()).sessions.some(session => session.id === target), 'Owned seeded project session still exists');
    if (await activeId() !== target) {
      const row = '.session-item[data-id=' + q(target) + '] [data-ui-action="switchSession"]';
      await shown(row); await click(row);
      await h.until(async () => await activeId() === target, 'Owned project session selected');
    }
    await h.until(async () => {
      const state = await get('/api/project');
      return normalized(state.root || state.project?.root || '') === normalized(project);
    }, 'Owned project activation settled');
    await assertProject();
  }
  async function files() {
    await projectSession(); await dialogs.openProject(); await shown('#filesList');
    if (await visible('#filesCrumb button[data-path="."]')) {
      await click('#filesCrumb button[data-path="."]');
      await gone('#filesCrumb');
    }
    await click('#filesRefreshBtn');
    await h.until(async () => normalized((await list('.')).root) === normalized(project)
      && (await text('#filesPanelTitle')).trim() && await visible('#filesList .files-item'), 'Actual Files root refreshed');
  }
  async function recovery(name) {
    try {
      if (await visible('dialog.iexa-app-dialog[open] .iexa-app-dialog-actions button:not(.btn-primary)')) await confirm(false);
      else if (await visible('dialog.iexa-app-dialog[open] .btn-primary')) await confirm(true);
      await dialogs.closeProject();
    } catch (error) { (h.report.crudRecoveryErrors ||= []).push({ after: name, error: error.message }); h.save(); }
  }
  async function check(name, fn) { await h.check('CRUD / ' + name, fn); await recovery(name); }

  await check('session deletion cancellation preserves and confirmation removes the owned session', async () => {
    await projectSession();
    const before = new Set((await sessions()).sessions.map(session => session.id));
    await click('#newSessionBtn');
    const id = await h.until(async () => { const current = await activeId(); return current && !before.has(current) && current; }, 'New isolated session created for deletion');
    assert.notEqual(id, h.report.fixture.sid);
    const row = '.session-item[data-id=' + q(id) + ']';
    const openDelete = async () => { await click(row + ' .session-item-more'); await shown('.session-menu [data-ui-action="deleteSession"]'); await click('.session-menu [data-ui-action="deleteSession"]'); };
    const original = (await get('/api/sessions/' + encodeURIComponent(id))).messages;
    await openDelete(); await confirm(false);
    assert.ok((await sessions()).sessions.some(session => session.id === id));
    assert.deepEqual((await get('/api/sessions/' + encodeURIComponent(id))).messages, original);
    await shown(row); assert.equal(await activeId(), id);
    await openDelete(); await confirm(true);
    await h.until(async () => !(await sessions()).sessions.some(session => session.id === id), 'Deleted session absent from persisted index');
    await h.until(async () => !(await exists(row)), 'Deleted session row removed');
    const detailStatus = await read(`fetch(${q('/api/sessions/' + encodeURIComponent(id))},{cache:'no-store'}).then(r=>r.status)`);
    assert.equal(detailStatus, 404);
    const replacement = await h.until(async () => {
      const selected = await activeId();
      return selected && selected !== id && (await sessions()).sessions.some(session => session.id === selected) && selected;
    }, 'Actual UI selects an existing replacement session');
    await projectSession(); await h.screenshot('crud-session-deleted');
    return { createdSession: id, cancelledDeletePreserved: true, confirmedDelete: true, detailStatus, replacement, restoredProjectSession: h.report.fixture.sid };
  });

  await check('Files actual context actions and file delete cancel/confirm match disk', async () => {
    await files(); const relative = names.filesFile, absolute = owned(relative), row = filesRow(relative);
    await shown(row); await h.selectorAction('click', row, { button: 'right' }); await shown('#filesContextMenu');
    const actions = await read("Array.from(document.querySelectorAll('#filesContextMenu [data-action]')).map(e=>e.dataset.action)");
    for (const action of ['delete', 'copy', 'copy-path']) assert.ok(actions.includes(action));
    await click('#filesContextMenu [data-action="delete"]'); await confirm(false);
    assert.equal(fs.readFileSync(absolute, 'utf8'), receipt);
    assert.ok((await list('.')).entries.some(entry => entry.path === relative)); await shown(row);
    await h.selectorAction('click', row, { button: 'right' }); await click('#filesContextMenu [data-action="delete"]'); await confirm(true);
    await h.until(() => !fs.existsSync(absolute), 'Files confirmation deletes actual fixture file');
    await h.until(async () => !(await list('.')).entries.some(entry => entry.path === relative) && !(await exists(row)), 'Deleted file absent from GET and visible list');
    return { file: relative, actualActions: actions, cancellationPreservedExactBytes: true, deleted: true, createAndRenameInFiles: 'No product controls; recorded uncovered in crudCoverage.unavailableFeatures.' };
  });

  await check('Files directory navigation breadcrumbs and recursive delete preserve cancellation', async () => {
    await files(); const directory = names.filesDirectory, nestedFile = directory + '/nested/receipt.txt';
    await shown(filesRow(directory)); await click(filesRow(directory));
    await shown(filesRow(directory + '/nested')); await click(filesRow(directory + '/nested'));
    await shown(filesRow(nestedFile));
    assert.ok((await list(directory + '/nested')).entries.some(entry => entry.path === nestedFile));
    await shown('#filesCrumb button[data-path="."]'); await click('#filesCrumb button[data-path="."]');
    await shown(filesRow(directory));
    await h.selectorAction('click', filesRow(directory), { button: 'right' }); await click('#filesContextMenu [data-action="delete"]'); await confirm(false);
    assert.equal(fs.readFileSync(owned(nestedFile), 'utf8'), receipt);
    await h.selectorAction('click', filesRow(directory), { button: 'right' }); await click('#filesContextMenu [data-action="delete"]'); await confirm(true);
    await h.until(() => !fs.existsSync(owned(directory)), 'Files recursive directory deletion removes nested disk receipt');
    await h.until(async () => !(await list('.')).entries.some(entry => entry.path === directory) && !(await exists(filesRow(directory))), 'Removed directory absent from GET and Files list');
    return { directory, navigatedNestedFile: nestedFile, rootBreadcrumb: true, cancellationPreservedNestedBytes: true, recursivelyDeleted: true };
  });

  const checks = h.report.checks.filter(item => item.name.startsWith('CRUD / '));
  h.report.crudCoverage.results = { recordedChecks: checks.length, passed: checks.filter(item => item.passed).length, failed: checks.filter(item => !item.passed).length };
  h.save();
  return h.report.crudCoverage;
}

module.exports = { runCrud };
