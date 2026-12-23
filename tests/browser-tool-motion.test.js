'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launchPage, client } = require('./helpers/browser-page');
const browser = process.env.IEXA_TEST_BROWSER || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(file => fs.existsSync(file));
const read = file => fs.readFileSync(path.join(__dirname, '../src/renderer', file), 'utf8');

// Drive renderer events in an empty page. No agent, network or shell execution.
test('only the first live success reveals each tool heading, without altering its text', { skip: !browser }, async t => {
  const page = await launchPage();
  t.after(() => page.close());
  const cdp = client(page.socket);
  const css = ['styles/composer.css', 'workbench.css', 'styles/interaction.css', 'styles/tool-motion.css'].map(read).join('\n');
  const scripts = ['I18nUi', 'I18nUiPanels', 'I18n', 'Motion', 'LabelGlow', 'ToolCard', 'ToolLifecycleView',
    'ChatActivityView', 'TranscriptView', 'ToolStreamView'].map(name => read('services/' + name + '.js')).join('\n');
  const result = await cdp.send('Runtime.evaluate', {
    awaitPromise: true, returnByValue: true, expression: `(async () => {
      document.body.className = 'workbench-shell';
      document.documentElement.dataset.motion = 'full';
      const style = document.createElement('style');
      style.textContent = ${JSON.stringify(css)};
      document.head.append(style);
      const currentAssistantMsg = document.createElement('div');
      currentAssistantMsg.style.width = '350px';
      document.body.append(currentAssistantMsg);
      const currentSessionId = 'local', currentToolBlocks = {};
      let currentTaskToolCount = 0, currentTaskSummary, currentTaskStartedAt, currentTaskTimer;
      const noop = () => {};
      const scrollToBottom = noop, finishActiveThinkingBlock = noop, withSessionRuntime = noop;
      const uiIcon = () => '', escapeHtml = text => text, runtimeForSession = noop, assistantFooterAnchor = noop;
      ${scripts}
      IexaI18n.setLocale('zh-CN');
      const start = id => {
        handleToolStart(id, 'shell_execute');
        handleToolComplete(id, 'shell_execute', {command: 'Get-Location; echo 测试👩‍💻'});
        const row = currentToolBlocks[id].block;
        IexaToolLifecycleView.apply(row, { version: 1, status: 'running', sequence: 1, runId: id }, setToolStepStatus);
        return row;
      };
      const row = start('live');
      const heading = row.querySelector('.tool-heading');
      const title = row.querySelector('.tool-name');
      const running = title.firstChild.nodeValue;
      const waiting = row.querySelector('.tool-status').textContent;
      const left = () => parseFloat(heading.style.getPropertyValue('--tool-edge'));
      IexaToolLifecycleView.apply(row, { version: 1, status: 'completed', sequence: 2, runId: 'live' }, setToolStepStatus);
      const first = left(), mask = getComputedStyle(heading).maskImage;
      await new Promise(resolve => setTimeout(resolve, 560));
      const mid = left();
      handleToolResult('live', 'ok', true, null, null, null, null, null, 'completed', 92);
      const afterResult = left();
      const duration = row.querySelector('.tool-status').textContent;
      await new Promise(resolve => setTimeout(resolve, 1200));
      const finalMask = getComputedStyle(heading).maskImage;
      const history = row.cloneNode(true);
      delete history.dataset.status;
      currentAssistantMsg.append(history);
      setToolStepStatus(history, 'done');
      const failed = start('bad');
      handleToolResult('bad', 'failed', false);
      document.documentElement.dataset.motion = 'reduced';
      const reduced = start('quiet');
      handleToolResult('quiet', '', true);
      finishTaskSummary();
      return { running, waiting, first, mid, afterResult, duration, mask, finalMask,
        label: title.textContent, command: heading.querySelector('.tool-meta').textContent,
        replay: !!history.querySelector('.is-revealing'), reduced: !!reduced.querySelector('.is-revealing'),
        failed: failed.classList.contains('is-error') && !failed.querySelector('.is-revealing'),
        output: reduced.querySelector('.tool-result').dataset.empty };
    })()`,
  });
  assert.equal(result.result?.exceptionDetails, undefined, JSON.stringify(result.result?.exceptionDetails));
  const run = result.result.result.value;
  assert.equal(run.running, '正在运行');
  assert.equal(run.waiting, '等待结果');
  assert.equal(run.label, '已运行');
  assert.equal(run.command, 'Get-Location; echo 测试👩‍💻');
  assert.equal(run.duration, '92ms');
  assert.ok(run.first > 0 && run.first < run.mid && run.mid < 100);
  assert.equal(run.mid, run.afterResult, 'the result must not restart the animation');
  assert.match(run.mask, /linear-gradient/);
  assert.equal(run.finalMask, 'none');
  assert.equal(run.failed, true);
  assert.equal(run.replay, false);
  assert.equal(run.reduced, false);
  assert.equal(run.output, '无文本输出');
});
