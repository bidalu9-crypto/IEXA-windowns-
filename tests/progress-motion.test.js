'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { create, functions, root } = require('./helpers/transcript-harness.cjs');

function install(w, ...modules) {
  for (const name of modules) {
    w.eval(fs.readFileSync(path.join(root, 'src', 'renderer', 'services', name + '.js'), 'utf8'));
  }
}

test('live event phases follow tool results and thinking without timers or duplicate labels', t => {
  const { w, message } = create(t);
  install(w, 'LabelGlow', 'ToolLifecycleView');
  w.eval(functions(['showWaitingIndicator', 'handleToolResult', 'formatTaskElapsed']));
  w.runtimeForSession = () => ({ turnStopPending: false });
  w.showWaitingIndicator();
  const label = () => message.querySelector('.waiting-indicator__label')?.firstChild.nodeValue;
  assert.equal(label(), '等待响应');
  assert.equal(message.querySelector('.waiting-indicator').dataset.rotateTimer, undefined);
  for (const id of ['a', 'b']) {
    w.handleToolStart(id, 'file_read');
    w.handleToolComplete(id, 'file_read', { path: id });
  }
  w.handleToolResult('a', 'first', true);
  assert.equal(label(), undefined, 'still waiting on the other tool');
  w.handleToolResult('b', 'second', true);
  assert.equal(label(), '正在分析工具结果');
  assert.equal(message.querySelectorAll('.waiting-indicator .label-glow').length, 1);
  w.handleThinkingDelta('Check result');
  assert.equal(label(), undefined);
  assert.equal(message.querySelector('.thinking-title').firstChild.nodeValue, '思考中');
  w.finishActiveThinkingBlock();
  assert.equal(message.querySelector('.thinking-title').textContent, '思考');
  assert.equal(message.querySelector('.thinking-title .label-glow'), null);
});

test('only a successful live turn receives the completion cue, once', t => {
  const { w, message } = create(t);
  install(w, 'Motion');
  w.document.documentElement.dataset.motion = 'reduced';
  w.handleThinkingDelta('checking');
  w.finishActiveThinkingBlock();
  const view = w.IexaTurnSummary;
  view.settle(message);
  for (const reason of ['cancelled', 'maxTokens', 'refusal', 'error', 'paused']) view.outcome(message, reason);
  assert.equal(message.querySelector('.turn-answered'), null);
  const summary = message.querySelector('.turn-summary');
  summary.classList.add('has-errors');
  view.outcome(message, 'endTurn');
  assert.equal(summary.querySelector('.turn-answered'), null);
  summary.classList.remove('has-errors');
  view.outcome(message, 'endTurn');
  view.outcome(message, 'endTurn');
  assert.equal(summary.querySelectorAll('.turn-answered').length, 1);
  assert.equal(summary.querySelector('.turn-answered path').style.strokeDashoffset, '0');
  assert.equal(message.querySelector('.turn-activity-animated'), null, 'auto-settle remains instant');
  summary.click();
  assert.ok(message.querySelector('.turn-activity-animated'));
});

test('a live plan updates actual counts in place, isolates sessions and ignores historical snapshots', t => {
  const { w } = create(t);
  w.document.body.insertAdjacentHTML('beforeend', '<div id="composerDock" hidden></div>');
  install(w, 'Motion', 'ComposerDock', 'PlanDock');
  let update;
  w.requestAnimationFrame = fn => { update = fn; return 1; };
  w.cancelAnimationFrame = () => { update = undefined; };
  const plan = w.IexaPlanDock;
  const steps = [
    { content: 'Read code', status: 'in_progress' },
    { content: 'Run tests', status: 'pending' },
  ];
  plan.setTodos('s', steps, { live: false });
  assert.equal(w.document.getElementById('composerDock').hidden, true);
  plan.setTodos('s', steps);
  const section = w.document.getElementById('planDock');
  const meter = section.querySelector('[role=progressbar]');
  assert.equal(meter.getAttribute('aria-valuenow'), '0');
  assert.equal(meter.getAttribute('aria-valuemax'), '2');
  section.querySelector('.dock-toggle').click();
  const first = section.querySelector('.dock-list-item');
  plan.setTodos('s', [
    { content: 'Read code', status: 'completed' },
    { content: 'Run tests', status: 'in_progress' },
  ]);
  assert.equal(first, section.querySelector('.dock-list-item'));
  assert.ok(first.classList.contains('is-done'));
  assert.equal(section.querySelector('.dock-current').textContent, 'Run tests');
  assert.equal(meter.getAttribute('aria-valuenow'), '1');
  update(w.performance.now() + 220);
  const scale = parseFloat(meter.firstElementChild.style.transform.slice(7));
  assert.ok(scale > 0 && scale < .5);
  plan.setTodos('other', steps);
  assert.equal(meter.getAttribute('aria-valuenow'), '1');
  w.visibleSessionId = 'other';
  plan.selectSession('other');
  assert.equal(update, undefined, 'session switch stops the previous interpolation');
  assert.equal(meter.firstElementChild.style.transform, 'scaleX(0)');
  w.document.documentElement.dataset.motion = 'reduced';
  plan.setTodos('other', steps.map(item => ({ ...item, status: 'completed' })));
  assert.equal(meter.firstElementChild.style.transform, 'scaleX(1)');
  assert.equal(section.dataset.complete, 'true');
  plan.finish('other');
  assert.equal(section.hidden, true);
});

test('a failed update cannot advance progress or erase repeated steps in a saved plan', t => {
  const { w } = create(t);
  w.document.body.insertAdjacentHTML('beforeend', '<div id="composerDock" hidden></div>');
  install(w, 'ComposerDock', 'PlanDock');
  const plan = w.IexaPlanDock;
  const items = ['completed', 'in_progress'].map(status => ({ content: 'Check tests', status }));
  const history = [{ toolCalls: [
    { name: 'todo_write', result: { success: true, todos: items } },
    { name: 'todo_write', args: { todos: [items[0]] }, result: { success: false } },
  ] }];
  plan.setTodos('s', plan.extractTodos(history), { live: true });
  assert.equal(w.document.querySelector('.dock-fraction').textContent, '1/2');
  assert.equal(w.document.getElementById('planDock').dataset.complete, 'false');
});
