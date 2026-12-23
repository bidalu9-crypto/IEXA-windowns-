'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launchPage, client } = require('./helpers/browser-page');
const browser = process.env.IEXA_TEST_CDP_HTTP || process.env.IEXA_TEST_BROWSER || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].some(file => fs.existsSync(file));
const read = file => fs.readFileSync(path.join(__dirname, '../src/renderer', file), 'utf8');

async function composerFixture(t) {
  const page = await launchPage();
  t.after(() => page.close());
  const cdp = client(page.socket);
  const evaluate = async expression => {
    const { result, error } = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    assert.ifError(error);
    assert.equal(result.exceptionDetails, undefined, result.exceptionDetails?.exception?.description);
    return result.result.value;
  };
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1080, height: 720, deviceScaleFactor: 1, mobile: false });

  // Use the real toolbar and menu controllers without booting the app or contacting a provider.
  const html = read('index.html');
  const bar = html.slice(html.indexOf('<div class="chat-input-area">'), html.indexOf('<div class="input-hint"'));
  const css = ['styles/base.css', 'styles/composer.css', 'styles/settings.css', 'styles/refinements.css',
    'styles/studio.css', 'workbench.css', 'components/ContextCompaction.css', 'styles/interaction.css'].map(read).join('\n');
  const services = ['I18nUi', 'I18nUiPanels', 'I18n', 'Motion', 'ComposerMenus', 'ModelProfiles',
    'PermissionModeUI', 'Checkpoints', 'BalanceView'].map(name => read('services/' + name + '.js')).join('\n');
  await evaluate(`
    document.body.className = 'workbench-shell';
    document.body.dataset.chatMode = 'standard';
    document.documentElement.dataset.motion = 'full';
    document.body.innerHTML = ${JSON.stringify(bar + '</div>')};
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(css)};
    document.head.append(style);
    const composer = document.querySelector('.chat-input-area');
    composer.style.cssText = 'position:fixed;bottom:10px;left:5%;width:90%';
    const API_BASE = '', fetch = async () => ({ ok: false }), escapeHtml = value => value;
    const currentSessionId = '', visibleSessionId = 'local';
    const sessionsCache = [{ id: visibleSessionId, modelBinding: { profileId: 'sample' } }];
    const THINKING_LEVELS = { medium: { labelKey: 'think.medium', descKey: 'think.mediumDesc' } };
    let currentThinkingLevel = 'medium';
    ${services}
    IexaI18n.setLocale('zh-CN');
    paintModelSelector({ profiles: [{ id: 'sample', name: 'Sample', model: 'gpt-5' }] });
    initModelSelectorControl();
    initThinkingLevelControl();
    initPermissionModeUI();
    initContextCompactionControl();
    checkpointBtn.addEventListener('click', () => setCheckpointOpen(!checkpointOpen));
    balanceView.profileId = 'sample';
    balanceView.data = { status: 'ok', remaining: 10, currency: 'USD' };
    initBalanceView();
    renderBalanceChip();
    contextProgressTooltip.textContent = '上下文用量：26.9K / 2M tokens（1% · 估算） · 自动压缩阈值 90%';

    // Sample the actual transitions and seek to their endpoints without wall-clock sleeps.
    const finish = element => {
      const animations = element.getAnimations({ subtree: true }).filter(a => Number.isFinite(a.effect.getComputedTiming().endTime));
      const changed = animations.map(a => a.transitionProperty);
      animations.forEach(a => a.finish());
      return changed;
    };
    const ringAngle = () => {
      const style = getComputedStyle(document.querySelector('.context-progress-ring'));
      const matrix = new DOMMatrix(style.transform === 'none' ? undefined : style.transform);
      return Math.round((parseFloat(style.rotate) || 0) + Math.atan2(matrix.b, matrix.a) * 180 / Math.PI);
    };
    let button, panel;
    true;
  `);
  return { cdp, evaluate };
}

test('composer controls animate on hover, press and menu toggle, including a bound model', { skip: !browser }, async t => {
  const { cdp, evaluate } = await composerFixture(t);
  assert.equal(await evaluate('modelReasoning.dataset.bound'), 'true');

  for (const [id, popup, hideBalance = false] of [
    ['contextCompactionBtn', 'contextCompactionMenu'], ['permissionModeBtn', 'permissionModeMenu'],
    ['checkpointBtn', 'checkpointPopover'], ['modelSelector', 'modelSelectorMenu'],
    ['thinkingLevelBtn', 'thinkingLevelMenu'], ['contextProgress', 'contextProgressTooltip'],
    ['contextProgress', 'contextProgressTooltip', true], ['balanceChip', 'balancePopover'],
  ]) {
    const point = await evaluate(`(() => {
      if (${Boolean(hideBalance)}) balanceChip.style.setProperty('display', 'none', 'important');
      if ('${id}' === 'balanceChip') balanceChip.style.removeProperty('display');
      button = document.getElementById('${id}');
      panel = document.getElementById('${popup}');
      const r = button.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    const mouse = type => cdp.send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
    await mouse('mouseMoved');
    const hover = await evaluate('finish(button)');
    assert.ok(hover.includes('background-color'), id + ' hover background');
    assert.ok(hover.some(p => ['transform', 'translate', 'scale'].includes(p)), id + ' icon or label movement');
    if (id === 'contextProgress') {
      assert.equal(await evaluate('getComputedStyle(panel).opacity'), '1');
      assert.equal(await evaluate('ringAngle()'), -90, 'the usage arc still starts at twelve o’clock');
    }
    await mouse('mousePressed');
    assert.ok(await evaluate('finish(button).includes("scale") && parseFloat(getComputedStyle(button).scale) < 1'), id + ' press');
    if (id === 'contextProgress') {
      // Check with and without the optional balance chip while :active scales the ring.
      const covered = await evaluate(`(() => {
        const tooltip = panel.getBoundingClientRect();
        panel.style.pointerEvents = 'auto';
        const overlap = [screenshotBtn, voiceBtn, sendBtn].filter(action => {
          const r = action.getBoundingClientRect();
          return !(tooltip.right <= r.left || tooltip.left >= r.right
            || tooltip.bottom <= r.top || tooltip.top >= r.bottom);
        });
        panel.style.pointerEvents = '';
        return { overlap: overlap.map(action => ({ id: action.id, rect: action.getBoundingClientRect().toJSON() })),
          tooltip: { left: tooltip.left, right: tooltip.right, top: tooltip.top, bottom: tooltip.bottom } };
      })()`);
      assert.deepEqual(covered.overlap, [], 'no action paints over the held tooltip ' + JSON.stringify(covered));
    }
    await mouse('mouseReleased');
    if (id === 'contextProgress') {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
      assert.equal(await evaluate('finish(button); getComputedStyle(panel).opacity'), '0');
      continue;
    }
    assert.ok(await evaluate('finish(panel).includes("opacity") && panel.checkVisibility() && button.ariaExpanded === "true"'), popup + ' enters');
    const geometry = await evaluate(`(() => {
      finish(button);
      const b = button.getBoundingClientRect(), p = panel.getBoundingClientRect();
      return { gap: b.top - p.bottom, left: p.left - b.left, right: p.right - b.right };
    })()`);
    const edge = ['modelSelector', 'thinkingLevelBtn', 'balanceChip'].includes(id) ? 'right' : 'left';
    assert.ok(Math.abs(geometry[edge]) < 1.5 && Math.abs(geometry.gap - (id === 'balanceChip' ? 8 : 6)) < 1.5,
      popup + ' follows its trigger after the press scale resets ' + JSON.stringify(geometry));
    assert.ok(await evaluate('button.click(); finish(panel).includes("opacity") && !panel.checkVisibility() && button.ariaExpanded === "false"'), popup + ' exits');
    await evaluate(`
      document.documentElement.dataset.motion = 'reduced';
      button.click();
    `);
    assert.ok(await evaluate('panel.checkVisibility() && !panel.getAnimations().length && !button.getAnimations({subtree:true}).length'), popup + ' reduced motion');
    await evaluate('button.click(); document.documentElement.dataset.motion = "full"');
  }
  // Reopen the permission picker before its outgoing transition has ended.
  assert.ok(await evaluate(`
    permissionModeBtn.click();
    finish(permissionModeMenu);
    balanceChip.click();
    const switched = permissionModeBtn.ariaExpanded === 'false' && balanceChip.ariaExpanded === 'true'
      && getComputedStyle(permissionModeMenu).pointerEvents === 'none' && balancePopover.checkVisibility();
    permissionModeBtn.click();
    finish(permissionModeMenu);
    finish(balancePopover);
    switched && permissionModeBtn.ariaExpanded === 'true' && balanceChip.ariaExpanded === 'false'
      && !balancePopover.checkVisibility() && getComputedStyle(permissionModeMenu).opacity === '1'
      && getComputedStyle(permissionModeMenu).pointerEvents !== 'none';
  `), 'switching between permission and balance leaves only the last panel interactive');
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  assert.ok(await evaluate(`
    document.documentElement.dataset.motion = 'system';
    thinkingLevelBtn.click();
    thinkingLevelMenu.checkVisibility() && !thinkingLevelMenu.getAnimations().length;
  `), 'system motion preference');
});

test('composer menus follow content and zoom on desktop and retain centred placement on mobile', { skip: !browser }, async t => {
  const { cdp, evaluate } = await composerFixture(t);
  await evaluate(`
    document.documentElement.dataset.motion = 'reduced';
    document.body.style.zoom = '1.2';
    const afterLayout = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))));
    const placement = (button, panel) => {
      const b = button.getBoundingClientRect(), p = panel.getBoundingClientRect(), c = composer.getBoundingClientRect();
      return { gap: (b.top - p.bottom) / panel.currentCSSZoom, left: p.left - b.left, height: p.height,
        centre: (p.left + p.right - c.left - c.right) / 2, above: c.top - p.bottom, inside: p.left >= 11 && p.right <= innerWidth - 11 };
    };
    contextCompactionBtn.click();
    afterLayout();
  `);
  const initial = await evaluate('placement(contextCompactionBtn, contextCompactionMenu)');
  await evaluate('contextCompactionCustomToggle.click(); afterLayout()');
  const expanded = await evaluate('placement(contextCompactionBtn, contextCompactionMenu)');
  assert.ok(expanded.height > initial.height, 'custom capacity input expands the panel');
  for (const box of [initial, expanded]) {
    assert.ok(Math.abs(box.gap - 6) < 1 && Math.abs(box.left) < 1 && box.inside, JSON.stringify(box));
  }
  await evaluate('modelSelector.click(); afterLayout()');
  for (const [width, clientType] of [[390, 'desktop'], [844, 'paired']]) {
    await evaluate(`document.body.dataset.mobileClient = '${clientType}'; document.body.style.zoom = '1'`);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 700, deviceScaleFactor: 1, mobile: false });
    await evaluate('afterLayout()');
    const box = await evaluate('placement(modelSelector, modelSelectorMenu)');
    assert.ok(box.inside && Math.abs(box.centre) < 1 && Math.abs(box.above - 6) < 1, width + ' ' + JSON.stringify(box));
  }
});
