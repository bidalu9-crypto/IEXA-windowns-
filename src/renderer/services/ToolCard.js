/* Tool card interactions: the input/output/diff tabs and the Inspect jump.
 *
 * DeepSeek Harness renders a tool call in place and offers Inspect as the
 * bridge into the trajectory ledger. Keeping that split here means a card
 * never grows a second full-height presentation of the same call.
 */
(function () {
  'use strict';

  function tabs(block) {
    return block ? [...block.querySelectorAll('[data-tool-tab]')] : [];
  }

  function toggleBody(body, open) {
    // The display transition may leave a fading panel painted for a moment.
    // Retire it from the tab order immediately, even if the user clicks twice.
    body.inert = !open;
    body.style.display = open ? 'block' : 'none';
  }

  // Measure only the visible part of a *finished* label, once. A single mask
  // follows the actual glyph boundaries, even with proportional fonts or zoom.
  // Text nodes stay intact for selection, ellipsis and screen readers.
  const graphemes = typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
  function revealHeading(heading) {
    const motion = window.IexaMotion;
    if (!motion || motion.reduced() || document.hidden || !heading?.isConnected) return;
    const box = heading.getBoundingClientRect();
    if (!box.width) return;
    const range = document.createRange();
    const stops = [];
    for (const label of heading.children) {
      const node = label.firstChild;
      if (node?.nodeType !== Node.TEXT_NODE) continue;
      // Long scripts can run to many pages. Only the first line fits this row.
      const preview = node.data.slice(0, 256);
      let end = 0;
      for (const glyph of graphemes ? graphemes.segment(preview) : preview) {
        range.setStart(node, end);
        end += (glyph.segment || glyph).length;
        range.setEnd(node, end);
        const right = range.getBoundingClientRect().right;
        if (right > box.left) stops.push(Math.min(100, (right - box.left) / box.width * 100));
        if (right >= box.right || stops.length >= 128) break;
      }
      if (stops.length >= 128 || stops.at(-1) === 100) break;
    }
    if (!stops.length) return;
    heading.classList.add('is-revealing');
    // Carry the edge a little past the final glyph to finish its fade.
    stops.push(stops.at(-1) + 15 / box.width * 100);
    motion.tween(heading, 'tool-reveal', Math.min(1900, 860 + stops.length * 23), progress => {
      const position = progress * (stops.length - 1);
      const index = Math.floor(position);
      const edge = motion.lerp(stops[index], stops[Math.ceil(position)], position - index);
      heading.style.setProperty('--tool-edge', edge + '%');
    }, () => {
      heading.classList.remove('is-revealing');
      heading.style.removeProperty('--tool-edge');
    });
  }

  function syncPhase(block, status, previous) {
    const heading = block.querySelector('.tool-heading');
    const title = heading?.querySelector('.tool-name');
    const command = heading?.querySelector('.tool-meta')?.textContent;
    if (status !== 'streaming' && title && block.dataset.kind === 'terminal' && command) {
      const key = status === 'done' ? 'activity.shell.didRun'
        : status === 'running' ? 'activity.shell.inProgress' : 'activity.op.shell_execute';
      const label = IexaI18n.t(key);
      if (title.firstChild?.nodeValue !== label) title.textContent = label;
      title.title = block._activityArgs?.tool_title || label;
    }
    // History has no previous live state. A tool_state and its tool_result can
    // both report completion; animate only the first transition.
    if (!previous || previous === status || !block.isConnected) return;
    if (status === 'done') revealHeading(heading);
    const badge = block.querySelector('.tool-status');
    if (badge) window.IexaMotion?.tween(badge, 'phase', 330, progress => {
      badge.style.opacity = progress === 1 ? '' : String(0.45 + progress * 0.55);
      badge.style.transform = progress === 1 ? '' : 'translateY(' + (2 - progress * 2) + 'px)';
    });
  }

  function showTab(block, name) {
    if (!block) return;
    const body = block.querySelector('.tool-body');
    if (!body) return;
    for (const button of tabs(block)) {
      const active = button.dataset.toolTab === name;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
    }
    for (const pane of body.querySelectorAll('[data-pane]')) {
      pane.hidden = pane.dataset.pane !== name;
    }
    block.dataset.activeToolTab = name;
  }

  /* The tab strip and its panes. Live tool cards and restored history must
   * share one markup: the first cut only gave the live path tabs, so reopening
   * a conversation showed an input block with no output at all. */
  function bodyMarkup(id) {
    const label = (key, fallback) => {
      try {
        const value = window.IexaI18n ? window.IexaI18n.t(key) : key;
        return value === key ? fallback : value;
      } catch { return fallback; }
    };
    return '' +
      '<div class="tool-tabs" role="tablist">' +
        '<button type="button" role="tab" class="tool-tab is-active" data-tool-tab="input" aria-selected="true">' + label('tool.tab.input', 'Input') + '</button>' +
        '<button type="button" role="tab" class="tool-tab" data-tool-tab="output" aria-selected="false">' + label('tool.tab.output', 'Output') + '</button>' +
        '<span class="tool-tabs-spacer"></span>' +
        '<button type="button" class="tool-inspect" data-tool-inspect title="' + label('tool.tab.inspect', 'Inspect') + '">' + label('tool.tab.inspect', 'Inspect') + '</button>' +
      '</div>' +
      '<div class="tool-pane" data-pane="input"><pre class="tool-args"></pre></div>' +
      '<div class="tool-pane" data-pane="output" hidden><pre class="tool-result" data-empty="' + label('activity.waitingOutput', 'Waiting for output…') + '"></pre></div>' +
      '<div class="tool-pane" data-pane="diff" hidden></div>';
  }

  function renderResult(block, info) {
    if (!block) return;
    block.dataset.hasResult = '1';
    if (info && info.success === false) block.dataset.resultError = '1';
    const output = block.querySelector('[data-pane="output"] .tool-result');
    if (output) output.dataset.empty = IexaI18n.t('activity.emptyOutput');
    // Both history and the live renderer populate the diff pane. Its tab only
    // belongs on calls which actually returned a change.
    const spacer = block.querySelector('.tool-tabs-spacer');
    if (spacer && info?.success && info.fileChange?.path && !block.querySelector('[data-tool-tab="diff"]')) {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'tool-tab';
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', 'false');
      tab.dataset.toolTab = 'diff';
      tab.textContent = IexaI18n.t('tool.tab.diff');
      spacer.before(tab);
    }
  }

  function inspect(block) {
    if (!block) return;
    const callId = block.dataset.toolId || '';
    window.IexaTrajectory?.focusCall?.(callId);
  }

  document.addEventListener('click', (event) => {
    // Only the tab buttons own data-tool-tab. Matching the bare attribute also
    // hit the block itself once a tab had been chosen, which swallowed the
    // header click and made the card impossible to collapse.
    const tab = event.target.closest && event.target.closest('.tool-tab[data-tool-tab]');
    if (tab) {
      event.preventDefault();
      event.stopPropagation();
      showTab(tab.closest('.tool-block'), tab.dataset.toolTab);
      return;
    }
    const inspectButton = event.target.closest && event.target.closest('[data-tool-inspect]');
    if (inspectButton) {
      event.preventDefault();
      event.stopPropagation();
      inspect(inspectButton.closest('.tool-block'));
    }
  }, true);

  window.IexaToolCard = { showTab, renderResult, bodyMarkup, toggleBody, syncPhase };
})();
