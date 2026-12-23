// Streaming turn pipeline — split out of app.js.
// SSE dispatch, text/thinking deltas, permission and question prompts.
// All state lives in app.js or in this file at call time; nothing runs on load.
//
// Classic script: top-level declarations join the same global scope as
// app.js, so callers keep working unchanged. Keep this file free of load-time
// side effects — it evaluates before app.js and before the DOM is ready.

// =============================================================================
// SSE Event Handling
// =============================================================================

const pendingStreamUpdates = new Map();

function flushStreamUpdates(sessionId) {
  const pending = pendingStreamUpdates.get(sessionId);
  if (!pending) return;
  clearTimeout(pending.timer);
  clearTimeout(pending.fallback);
  if (pending.frame) cancelAnimationFrame(pending.frame);
  pendingStreamUpdates.delete(sessionId);
  withSessionRuntime(sessionId, () => {
    if (pending.turnToken !== activeChatTurnToken) return;
    for (const { event, data } of pending.events) {
      if (event === 'text') handleTextDelta(data.content);
      else if (event === 'thinking') handleThinkingDelta(data.content);
      else handleToolInput(data.name, data.args, data.id);
    }
    snapshotActiveSessionRuntime();
  });
}

function queueStreamUpdate(event, data, turnToken) {
  const sessionId = currentSessionId;
  let pending = pendingStreamUpdates.get(sessionId);
  if (pending && pending.turnToken !== turnToken) {
    clearTimeout(pending.timer);
    clearTimeout(pending.fallback);
    if (pending.frame) cancelAnimationFrame(pending.frame);
    pendingStreamUpdates.delete(sessionId);
    pending = null;
  }
  if (!pending) {
    pending = { turnToken, events: [] };
    // Give single-character reasoning packets a little longer to form a
    // phrase. The first packet starts the clock; later ones never reset it.
    const delay = event === 'thinking' && data.content?.length < 6 && !window.IexaMotion?.reduced() ? 80 : 32;
    pending.timer = setTimeout(() => {
      pending.frame = requestAnimationFrame(() => flushStreamUpdates(sessionId));
    }, delay);
    // Hard fallback. Animation frames are suspended while the window is occluded,
    // minimised or behind a fullscreen app, and a suspended frame means the queue
    // never drains - the reply then lands in one block when the turn ends. This
    // timer does not depend on the compositor, so it always fires; whichever path
    // runs first cancels the other inside flushStreamUpdates.
    pending.fallback = setTimeout(() => flushStreamUpdates(sessionId), 400);
    pendingStreamUpdates.set(sessionId, pending);
  }
  if (event === 'text') pending.text = data.content; // cumulative baseline for text_delta transport
  const last = pending.events[pending.events.length - 1];
  const same = last?.event === event && (event !== 'tool_input' || (last.data.id || last.data.name) === (data.id || data.name));
  if (same) last.data = event === 'thinking' ? { ...data, content: String(last.data.content || '') + String(data.content || '') } : { ...data };
  else pending.events.push({ event, data: { ...data } });
  if (pending.events.length >= 128) flushStreamUpdates(sessionId);
}

// Successful turns are announced once by the server (iexa_notice). Keep
// approval, pause and cancellation as separate stream-local reminders.
function notifyIfHidden(title, body) {
  window.IexaNoticeCard?.remindIfHidden(title, body);
}

function handleSSEEvent(raw, turnToken) {
  const lines = raw.split('\n');
  let eventType = '';
  let dataStr = '';

  for (const line of lines) {
    if (line.startsWith('event: ')) {
      eventType = line.substring(7);
    } else if (line.startsWith('data: ')) {
      dataStr = line.substring(6);
    }
  }

  if (!eventType || !dataStr) return;

  try {
    const data = JSON.parse(dataStr);
    if (turnToken != null && turnToken !== activeChatTurnToken) return;
    const runtime = runtimeForSession(currentSessionId);
    if (turnToken != null && runtime.finishedChatTurnToken === turnToken) return;
    // Once Stop is clicked, discard queued progress from the old execution.
    // Its terminal event still owns the completion barrier for the next turn.
    const terminalToolState = eventType === 'tool_state' && ['completed', 'failed', 'cancelled', 'denied', 'timed_out'].includes(data.status);
    const terminalToolResult = eventType === 'tool_result' && ['cancelled', 'timed_out'].includes(data.executionStatus);
    if (runtime.turnStopPending && !terminalToolState && !terminalToolResult && !['cancelled', 'done', 'error', 'paused'].includes(eventType)) return;
    if (eventType === 'text_delta') {
      const previous = pendingStreamUpdates.get(currentSessionId)?.text ?? currentAssistantMsg?._assistantText ?? '';
      data.content = (data.reset ? '' : previous) + (data.content || '');
      eventType = 'text';
    }
    if (['text', 'thinking', 'tool_input'].includes(eventType)) {
      queueStreamUpdate(eventType, data, activeChatTurnToken);
      return;
    }
    flushStreamUpdates(currentSessionId);

    switch (eventType) {
      case 'text':
        handleTextDelta(data.content);
        break;
      case 'turn_started': {
        const level = normalizeThinkingLevel(data.thinkingLevel || currentThinkingLevel);
        if (currentAssistantMsg) {
          currentAssistantMsg.dataset.thinkingLevel = level;
          if (typeof data.transcriptTurnId === 'string') currentAssistantMsg.dataset.transcriptTurnId = data.transcriptTurnId;
        }
        break;
      }
      case 'thinking':
        handleThinkingDelta(data.content);
        break;
      case 'tool_start':
        handleToolStart(data.id, data.name);
        break;
      case 'tool_input':
        handleToolInput(data.name, data.args, data.id);
        break;
      case 'tool_complete':
        handleToolComplete(data.id, data.name, data.args);
        break;
      case 'tool_state': {
        if (data.status !== 'awaiting_approval') window.IexaPermissionDialog.closeForTool?.(data.sessionId, data.id, data.runId);
        if (data.name === 'ask_user' && ['completed', 'failed', 'denied', 'cancelled', 'timed_out'].includes(data.status)) {
          window.IexaQuestionCard?.applyToolState?.(data.id, data.status);
        }
        const info = currentToolBlocks[data.id];
        if (info) window.IexaToolLifecycleView.apply(info.block, data, setToolStepStatus);
        break;
      }
      case 'tool_result':
        handleToolResult(data.id, data.output, data.success, data.todos, data.fileChange, data.imageData, data.imageMimeType, data.artifacts, data.executionStatus, data.durationMs, data.pluginUI, data.metadata);
        break;
      case 'context':
        handleContextStatus(data, currentSessionId);
        break;
      case 'compaction':
        handleCompactionEvent(data);
        break;
      case 'usage':
        handleUsage(data);
        break;
      case 'job':
        applyJobUpdate(data);
        break;
      case 'steer_applied':
        markSteerApplied(data.id, data.timestamp);
        break;
      case 'steer_dropped':
        demoteSteerToQueue(data.id, '', [], data.reason);
        break;
      case 'retry':
        handleRetry(data);
        break;
      case 'permission_required':
        showPermissionDialog(data);
        notifyIfHidden(IexaI18n.t('notify.approvalTitle'), IexaI18n.t('notify.approvalBody'));
        break;
      case 'question_required':
        showQuestionCard(data);
        break;
      case 'error':
        handleError(data.message, turnToken);
        break;
      case 'session_title':
        handleSessionTitle(data.sessionId, data.title, data.category);
        break;
      case 'done':
        handleDone(data.stopReason, turnToken, data.generationMs, data.generationRateVersion, data.firstTokenMs);
        if (data.stopReason === 'cancelled') notifyIfHidden('iExA', IexaI18n.t('notify.cancelledBody'));
        break;
      case 'paused':
        handlePaused(turnToken);
        notifyIfHidden(IexaI18n.t('notify.pausedTitle'), IexaI18n.t('notify.pausedBody'));
        break;
      case 'cancelled':
        handleCancelled(turnToken);
        break;
    }
  } catch (e) {
    // Skip parse errors for partial chunks
  }
}

function showPermissionDialog(data) {
  subAgentView?.dismiss();
  window.IexaPermissionDialog.show(data, { apiBase: API_BASE, onError: addError });
}

/** Mount an ask_user card inside the live transcript, right after its tool step. */
function mountQuestionCard(el, data) {
  const info = data && data.toolCallId ? currentToolBlocks[data.toolCallId] : null;
  const host = info?.block?.closest('.tool-steps');
  if (host) {
    host.appendChild(el);
    return;
  }
  try {
    ensureToolStepsHost().appendChild(el);
  } catch {
    const msg = ensureAssistantMessage();
    window.IexaTranscriptView.append(msg, el);
  }
}

function questionCardOptions() {
  return {
    apiBase: API_BASE,
    onError: addError,
    scrollToBottom: () => scrollToBottom(),
    mount: mountQuestionCard,
  };
}

function showQuestionCard(data) {
  if (!window.IexaQuestionCard) return;
  hideWaitingIndicator();
  window.IexaQuestionCard.show(data, questionCardOptions());
  const info = data && data.toolCallId ? currentToolBlocks[data.toolCallId] : null;
  if (info) setToolStepStatus(info.block, 'streaming', IexaI18n.t('notify.waitingAnswer'));
}

function handleRetry(data) {
  if (!currentAssistantMsg) return;
  const attempt = Number(data && data.attempt) || 1;
  const delayMs = Number(data && data.delayMs) || 0;
  const seconds = Math.max(1, Math.ceil(delayMs / 1000));
  beginTaskSummary(IexaI18n.t('notify.gatewayRetry', { seconds, attempt }));
  currentAssistantMsg.querySelectorAll('.tool-block').forEach((block) => {
    if (!block.classList.contains('is-done') && !block.classList.contains('is-error')) {
      setToolStepStatus(block, 'streaming', IexaI18n.t('notify.retrying'));
    }
  });
  scrollToBottom();
}

/** Content block that should receive the latest model text (under tools when present). */
function ensureAnswerContentEl() {
  const msg = ensureAssistantMessage();
  const last = window.IexaTranscriptView.lastNode(msg);
  if (last?.classList.contains('message-content')) {
    if (!Number.isInteger(last._textStart)) last._textStart = 0;
    return last;
  }
  const content = document.createElement('div');
  content.className = 'message-content message-answer';
  content._textStart = String(msg._assistantText || '').length;
  window.IexaTranscriptView.append(msg, content);
  return content;
}

function stableMarkdownSplit(source) {
  // The split sits after the last blank line that is outside a fenced block.
  // Everything before it never changes again during this stream.
  let inFence = false;
  let split = 0;
  let position = 0;
  for (const line of source.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    position += line.length + 1;
    if (!inFence && /^\s*$/.test(line)) split = position;
  }
  return split;
}

// A settled chunk stays small enough to re-render inside a frame. Re-parsing
// the whole prefix whenever a paragraph closes was the one remaining spike in
// a long reply: at 16k characters that single frame cost ~30ms.
const STREAM_CHUNK = 1200;

function streamingChunks(stable) {
  const chunks = [];
  let current = '';
  let inFence = false;
  const lines = stable.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    current += (index ? '\n' : '') + line;
    if (!inFence && /^\s*$/.test(line) && current.length >= STREAM_CHUNK) {
      chunks.push(current);
      current = '';
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

function streamingMarkdownHtml(contentEl, source) {
  // Short replies are cheaper to render whole than to bookkeep.
  if (source.length < 1500) return null;
  const split = stableMarkdownSplit(source);
  if (split <= 0) return null;
  const texts = streamingChunks(source.slice(0, split));
  let cache = contentEl._streamChunks;
  if (!cache || !Array.isArray(cache.texts)) {
    cache = { texts: [], html: [] };
    contentEl._streamChunks = cache;
  }
  // A chunk that already closed never changes again, so its HTML is reused
  // verbatim; only the chunk that just closed is rendered.
  let shared = 0;
  while (shared < texts.length && shared < cache.texts.length && texts[shared] === cache.texts[shared]) shared += 1;
  const html = new Array(texts.length);
  for (let index = 0; index < texts.length; index += 1) {
    html[index] = index < shared ? cache.html[index] : renderSafeMarkdown(texts[index], { highlight: false });
  }
  cache.texts = texts;
  cache.html = html;
  const live = source.slice(split);
  return html.join('') + (live ? renderSafeMarkdown(live, { highlight: false }) : '');
}

function renderMarkdownContent(contentEl, markdown, finalRender = false) {
  if (!contentEl) return;
  const source = String(markdown || '');
  contentEl._markdownSource = source;

  // SSE events are already batched. Only rebuild when the source changed so
  // terminal events can enhance the existing DOM without a visible reflow.
  if (contentEl._renderedMarkdownSource !== source || (finalRender && !contentEl._renderedMarkdownFinal)) {
    // Avoid rerunning syntax highlighting over all growing code blocks per SSE delta.
    // Finalization adds highlighting exactly once, even when the text is unchanged.
    if (!finalRender && window.IexaChatPresentation) {
      // Parse only the last open block; the settled prefix is cached. This is
      // what keeps a long reply inside one frame instead of re-parsing the
      // whole document on every delta.
      const partial = streamingMarkdownHtml(contentEl, source);
      window.IexaChatPresentation.renderStream(contentEl, partial || renderSafeMarkdown(source, { highlight: false }));
    } else {
      contentEl._streamChunks = null;
      contentEl.innerHTML = renderSafeMarkdown(source, { highlight: finalRender });
    }
    contentEl._renderedMarkdownFinal = finalRender;
    contentEl._renderedMarkdownSource = source;
    normalizeRenderedAssets(contentEl);
  }

  if (finalRender) {
    enhanceCodeBlocks(contentEl);
    enhanceTables(contentEl);
    // The final pass catches blocks whose fence closed inside the last delta, and
    // cards whose JSON only became valid at the very end.
    window.IexaChart?.enhance(contentEl);
    window.IexaDataCard?.enhance(contentEl);
    return;
  }

  // Images can increase the rendered height after the current SSE frame.
  // Keep following only when the user has not deliberately scrolled away.
  contentEl.querySelectorAll('img').forEach((img) => {
    if (img.complete || img._iexaFollowBound) return;
    img._iexaFollowBound = true;
    img.addEventListener('load', () => scrollToBottom(false, isNearChatBottom), { once: true });
  });

  // Charts appear as soon as their fence closes, instead of waiting for the turn
  // to end. A half-written spec is skipped silently by the enhancer, and patch()
  // preserves an already-built card across deltas.
  window.IexaChart?.enhance(contentEl);
  window.IexaDataCard?.enhance(contentEl);
  // Tables get their rounded card the moment the Markdown produces one, not when
  // the turn ends. patch() hands a wrapped table through untouched, so this stays
  // a cheap querySelectorAll instead of a rebuild per frame.
  enhanceTables(contentEl);
}

/** True when the conversation on screen is the natural one. */
/**
 * True when the conversation being streamed is the natural one.
 *
 * Keyed on the session, never on the UI mode. The mode says which list the
 * sidebar shows; a standard conversation keeps running in the background after
 * the user switches away, and its deltas must still paint. Reading the mode here
 * made every background reply invisible the moment natural chat was opened.
 */
function isNaturalChatTurn() {
  if (typeof sessionsCache === 'undefined' || !Array.isArray(sessionsCache)) return false;
  if (!currentSessionId) return false;
  const session = sessionsCache.find((entry) => entry.id === currentSessionId);
  return Boolean(session && session.natural === true);
}

function handleTextDelta(fullText) {
  // Natural chat paints the reply as several short bursts. Streaming the whole
  // paragraph first would show the complete answer and then the same text again
  // in pieces, so this turn keeps the rotating waiting label until the bursts
  // arrive. The text is still tracked for the turn's own bookkeeping.
  if (isNaturalChatTurn()) {
    if (currentAssistantMsg) currentAssistantMsg._assistantText = String(fullText || '');
    return;
  }
  const followLatest = shouldFollowLatestMessage();
  // Text arrived for a turn whose bubble is gone: a runtime swap or a list
  // rebuild can drop `currentAssistantMsg` mid-turn. Bailing here threw the
  // delta away while the waiting label was already hidden, so the transcript
  // stayed blank until the turn ended and the whole reply appeared at once.
  if (!currentAssistantMsg) ensureAssistantMessage();
  if (!currentAssistantMsg) return;
  // Arriving text proves the bubble has content. The empty-state check runs at
  // finalize instead of here: the answer element is created further down, so
  // checking now would always read an empty bubble and hide the whole reply.
  currentAssistantMsg.classList.remove('is-filtered-out');
  hideWaitingIndicator();
  finishActiveThinkingBlock();
  // The model is answering the inserted message: its "waiting" note is done.
  if (String(fullText || '').trim()) window.clearSteerNotes?.();
  // The answer is now the current activity; finished tool steps fold back.
  window.IexaToolRail?.collapseActive?.();
  const previous = String(currentAssistantMsg._assistantText || '');
  const value = String(fullText || '');
  if (value !== previous && previous.startsWith(value)) {
    // A retry rolls back to a known prefix. Preserve finished paragraphs and
    // their positions relative to tools; discard only the withdrawn suffix.
    for (const node of [...currentAssistantMsg.children]) {
      if (!node.matches('.message-content')) continue;
      const start = node._textStart || 0;
      if (start >= value.length) node.remove();
      else if (node._markdownSource !== undefined && start + node._markdownSource.length > value.length) {
        renderMarkdownContent(node, value.slice(start), true);
      }
    }
    currentAssistantMsg._assistantText = value;
    scrollToBottom(false, followLatest);
    return;
  }
  const contentEl = ensureAnswerContentEl();
  if (!value.startsWith(previous)) {
    // A gateway replaced its cumulative text. Keep the new text intact and
    // explicitly fall back rather than duplicating outdated fragments.
    currentAssistantMsg.querySelectorAll('.message-content').forEach(node => { if (node !== contentEl) node.remove(); });
    contentEl._textStart = 0; currentAssistantMsg.dataset.transcriptState = 'text-reset';
  }
  currentAssistantMsg._assistantText = value;
  // The bubble may have been hidden when it was still empty, or the new text may
  // be nothing but filtered phrases. Re-evaluate on every delta.
  if (window.IexaNonDisplay) {
    currentAssistantMsg.classList.toggle('is-filtered-out', window.IexaNonDisplay.isEmpty(value));
  }
  const arriving = !contentEl.classList.contains('streaming-markdown');
  contentEl.classList.add('streaming-markdown');
  renderMarkdownContent(contentEl, value.slice(contentEl._textStart || 0));
  // Hide empty preamble bubbles
  currentAssistantMsg.querySelectorAll('.message-content').forEach((node) => {
    if (node === contentEl) {
      node.style.display = '';
      return;
    }
    if (!(node.textContent || '').trim()) node.style.display = 'none';
  });
  if (arriving) window.IexaChatPresentation?.enter?.(contentEl);
  scrollToBottom(false, followLatest);
}

function thinkingEffortLabelFor(level) {
  const normalized = normalizeThinkingLevel(level || 'medium');
  return THINKING_LEVELS[normalized]?.labelKey ? IexaI18n.t(THINKING_LEVELS[normalized].labelKey) : IexaI18n.t('think.medium');
}

function estimateThinkingTokens(text) {
  const chars = String(text || '').length;
  if (!chars) return 0;
  // Keep this consistent with the backend's ContextCompactor estimate.
  return Math.max(1, Math.ceil(chars / 3.5));
}

function updateThinkingTokenCount(thinkBlock, text) {
  if (!thinkBlock) return;
  const tokens = estimateThinkingTokens(text);
  const countEl = thinkBlock.querySelector('.thinking-token-count');
  if (countEl) {
    countEl.textContent = formatTokenCount(tokens);
    countEl.title = IexaI18n.t('think.tokenTitle', { count: tokens.toLocaleString() });
  }
}

function handleCompactionEvent(data) {
  if (!currentAssistantMsg) return;
  // The checkpoint lands where it happened: fold the running activity first so
  // the divider is not swallowed by the rail it interrupts.
  finishActiveThinkingBlock();
  window.IexaToolRail?.collapseActive?.();
  const marker = buildCompactionMarker(data?.before, data?.after, Date.now());
  window.IexaTranscriptView.append(currentAssistantMsg, marker);
  // A settled checkpoint means the rail that was open before it is history.
  currentAssistantMsg.querySelectorAll('.tool-steps.is-active').forEach((rail) => rail.classList.remove('is-active'));
  scrollToBottom(false, false);
}

function restoreTranscriptOrder(element, message) {
  return window.IexaTranscriptView.restore(element, message, {
    text(text, item) {
      const content = document.createElement('div'); content.className = 'message-content'; content._textStart = item.start;
      // Keep the boundary for a resumed stream without giving a whitespace-only
      // delta its own visible row in the restored transcript.
      if (!text.trim()) content.style.display = 'none';
      renderMarkdownContent(content, text, true); return content;
    },
    thinking(text, item) {
      const block = document.createElement('details'); block.className = 'thinking-block is-complete';
      const level = thinkingLevelForDisplay(message.thinkingLevel || currentThinkingLevel); block.dataset.thinkingLevel = level; block._reasoning = text;
      block.innerHTML = `<summary>${uiIcon('brain')}<span class="thinking-title">${IexaI18n.t('msg.thinking')}</span><span class="thinking-effort">${escapeHtml(thinkingEffortLabelFor(level))}</span><span class="thinking-token-count"></span><span class="thinking-chevron" aria-hidden="true"></span></summary><pre class="thinking-content"></pre>`;
      window.IexaChatActivity.prepareThinking(block); updateThinkingTokenCount(block, text); setPagedText(block.querySelector('.thinking-content'), text);
      if (Number.isSafeInteger(item.durationMs)) {
        block.dataset.startedAt = String(Math.max(1, item.timestamp));
        window.IexaChatActivity.finishThinking(block, Math.max(1, item.timestamp) + item.durationMs);
      }
      return block;
    },
    compaction(item) {
      return buildCompactionMarker(item.before, item.after, item.timestamp);
    },
  });
}

/**
 * One line in the transcript where older history was folded into a checkpoint.
 * Codex shows the same boundary; without it a compaction silently rewrites what
 * the model can still see.
 */
function buildCompactionMarker(before, after, timestamp) {
  const marker = document.createElement('div');
  marker.className = 'transcript-compaction';
  marker.setAttribute('role', 'note');
  const from = Math.max(0, Math.floor(Number(before) || 0));
  const to = Math.max(0, Math.floor(Number(after) || 0));
  const detail = from > 0 && to > 0
    ? `<span class="compaction-delta">${escapeHtml(formatTokenCount(from))} → ${escapeHtml(formatTokenCount(to))}</span>`
    : '';
  marker.innerHTML = `${uiIcon('compact')}<span class="compaction-label">${IexaI18n.t('compact.label')}</span>${detail}`;
  const at = Number(timestamp);
  marker.title = at > 0
    ? IexaI18n.t('compact.titleDetail', { from: from > 0 ? from.toLocaleString() : '—', to: to > 0 ? to.toLocaleString() : '—', time: new Date(at).toLocaleString() })
    : IexaI18n.t('compact.body');
  return marker;
}

function stabilizeThinkingBlockWidth(thinkBlock) {
  if (!thinkBlock || thinkBlock.dataset.widthBound === 'true') return;
  const summary = thinkBlock.querySelector(':scope > summary');
  if (!summary) return;
  requestAnimationFrame(() => {
    if (!summary.isConnected) return;
    // Let the stylesheet's fit-content sizing resolve the complete label.
    // Never lock a pre-flex measurement into pixels: it can clip the arrow.
    thinkBlock.dataset.widthBound = 'true';
  });
}

function finishThinkingBlock(thinkBlock) {
  if (!thinkBlock || thinkBlock.classList.contains('is-complete')) return;
  // Compatibility cleanup for blocks created before the simplified design.
  const timerId = Number(thinkBlock.dataset.timerId);
  if (timerId) window.clearInterval(timerId);
  delete thinkBlock.dataset.timerId;
  window.IexaChatActivity.finishThinking(thinkBlock);
  // Live reasoning reads open; once it is history it folds back unless the
  // user opened or closed it by hand.
  if (thinkBlock.dataset.userToggled !== 'true') thinkBlock.open = false;
  // A tool or answer can arrive in the same frame as the last delta. Such
  // spans have no animationcancel event yet and would replay on reopening.
  const content = thinkBlock.querySelector('.thinking-content');
  if (!thinkBlock.open && content?.childElementCount) content.textContent = content.textContent;
  thinkBlock.classList.add('is-complete');
  const title = thinkBlock.querySelector('.thinking-title');
  const effort = thinkBlock.querySelector('.thinking-effort');
  const spinner = thinkBlock.querySelector('.thinking-spinner');
  if (title) title.textContent = IexaI18n.t('msg.thinking');
  if (effort) effort.textContent = thinkingEffortLabelFor(thinkBlock.dataset.thinkingLevel);
  if (spinner) spinner.remove();
}

function finishActiveThinkingBlock() {
  if (!currentAssistantMsg) return;
  currentAssistantMsg.querySelectorAll('.thinking-block:not(.is-complete)').forEach(finishThinkingBlock);
}

function initializeThinkingAutoScroll(content) {
  if (!content || content.dataset.autoScrollBound === 'true') return;
  content.dataset.autoScrollBound = 'true';
  content.dataset.followLatest = 'true';
  // Closing <details> can hide a reveal before its animation starts. There
  // is then no animationcancel event to flatten those spans on our behalf.
  const block = content.closest('details.thinking-block');
  block?.addEventListener('toggle', () => {
    if (!block.open && content.childElementCount && !window.IexaChatPresentation?.hasSelection?.(content)) {
      content.textContent = content.textContent;
    }
  });
  content.addEventListener('scroll', () => {
    // During a glide we can be many lines from the bottom. Only a change
    // outside the animation tells us that the reader moved the viewport.
    if (content.scrollTop === content._thinkingScrollTop || !content.clientHeight || !content.parentElement?.open) return;
    delete content._thinkingScrollTop;
    const distance = content.scrollHeight - content.scrollTop - content.clientHeight;
    content.dataset.followLatest = distance <= 2 ? 'true' : 'false';
  }, { passive: true });
}

function scrollThinkingToLatest(content, beforeHeight) {
  // One moving target per block. Additional deltas update scrollHeight
  // directly, without starting another animation or resetting its clock.
  if (!content || content._thinkingFlow) return;
  const visible = () => content.isConnected && content.parentElement?.open && !document.hidden
    && !content.closest('.is-collapsed, .view:not(.active)') && (!content._pager || content._pager.next.disabled);
  if (!visible()) return;
  const motion = window.IexaMotion;
  const height = content.clientHeight;
  let growing = beforeHeight > 0 && beforeHeight < height;
  if (!height || (!growing && content.scrollHeight - height - content.scrollTop <= 1)) return;
  const move = top => {
    content.scrollTop = top;
    content._thinkingScrollTop = content.scrollTop; // actual value after zoom and pixel rounding
  };
  if (!motion || motion.reduced()) {
    move(content.scrollHeight);
    return;
  }
  const limit = growing ? parseFloat(getComputedStyle(content).maxHeight) || Infinity : height;
  let size = beforeHeight, top = content.scrollTop, lastTime = null;
  if (growing) {
    content.classList.toggle('is-growing', content.scrollHeight <= limit);
    content.style.height = size + 'px';
  }
  const releaseHeight = () => {
    content.classList.remove('is-growing');
    content.style.height = '';
    growing = false;
  };
  const advance = now => {
    if (!visible()) {
      if (growing) releaseHeight();
      delete content._thinkingFlow;
      return;
    }
    const dt = lastTime === null ? 16 : Math.max(0, now - lastTime);
    lastTime = now;
    const fraction = motion.reduced() ? 1 : 1 - Math.exp(-dt / 78);
    const extent = content.scrollHeight;
    const target = growing ? Math.min(limit, extent) : content.clientHeight;
    const bottom = Math.max(0, extent - target);
    const follow = content.dataset.followLatest !== 'false' && !window.IexaChatPresentation?.hasSelection?.(content);
    if (growing) {
      size = motion.lerp(size, target, fraction);
      // Restore native scrolling as soon as the text overflows the final
      // viewport. A continuous stream may never pause between individual lines.
      if (bottom > 0) content.classList.remove('is-growing');
      if (Math.abs(target - size) < .7) releaseHeight();
      else content.style.height = size + 'px';
      // Give back the transcript's temporary bottom padding as the pre grows.
      scrollToBottom();
    }
    if (follow && bottom > 0) {
      top = motion.lerp(top, bottom, fraction);
      if (Math.abs(bottom - top) < .7) top = bottom;
      move(!growing && top === bottom ? extent : top);
    }
    if (growing || (follow && bottom > 0 && top !== bottom)) content._thinkingFlow = requestAnimationFrame(advance);
    else delete content._thinkingFlow;
  };
  content._thinkingFlow = requestAnimationFrame(advance);
}

function handleThinkingDelta(text) {
  hideWaitingIndicator();
  if (!currentAssistantMsg || !text) return;
  // Reasoning is the new current activity: the rail it interrupts folds away
  // before the new block is placed, otherwise the rail would swallow it.
  window.IexaToolRail?.collapseActive?.();
  const lastActivity = window.IexaTranscriptView.lastNode(currentAssistantMsg);
  // Reasoning joins the turn's existing rail instead of starting a new block
  // beside it. A think/tool alternation used to break the chain every time,
  // so one turn ended up with a summary bar per alternation and a growing
  // stack of cards to lay out on every append. A folded rail keeps reasoning
  // outside on purpose: the chain is hidden, and the user still watches the
  // model think while the turn runs.
  const rail = lastActivity?.classList.contains('tool-steps') && !lastActivity.classList.contains('is-collapsed')
    ? lastActivity : null;
  let thinkBlock = lastActivity?.classList.contains('thinking-block') && !lastActivity.classList.contains('is-complete')
    ? lastActivity
    : rail?.lastElementChild?.classList.contains('thinking-block') && !rail.lastElementChild.classList.contains('is-complete')
      ? rail.lastElementChild : null;
  if (!thinkBlock) {
    const level = currentAssistantMsg.dataset.thinkingLevel || currentThinkingLevel;
    thinkBlock = document.createElement('details');
    thinkBlock.className = 'thinking-block';
    // Live reasoning is visible while it streams; finishing folds it.
    thinkBlock.open = true;
    thinkBlock.dataset.startedAt = String(Date.now());
    thinkBlock._reasoning = '';
    thinkBlock.dataset.thinkingLevel = level;
    thinkBlock.innerHTML = `<summary><span class="thinking-spinner" aria-hidden="true"></span>${uiIcon('brain')}<span class="thinking-title">${IexaI18n.t('msg.thinking')}</span><span class="thinking-effort">${escapeHtml(thinkingEffortLabelFor(level))}</span><span class="thinking-token-count">0</span><span class="thinking-chevron" aria-hidden="true"></span></summary><pre class="thinking-content"></pre>`;
    // Clicks on the summary are the only reliable user intent: programmatic
    // open changes also emit `toggle`, so that event cannot tell them apart.
    thinkBlock.querySelector(':scope > summary')?.addEventListener('click', () => {
      thinkBlock.dataset.userToggled = 'true';
    });
    if (rail) rail.append(thinkBlock);
    else window.IexaTranscriptView.append(currentAssistantMsg, thinkBlock);
    window.IexaLabelGlow?.attach(thinkBlock.querySelector('.thinking-title'));
    window.IexaChatActivity.prepareThinking(thinkBlock);
    stabilizeThinkingBlockWidth(thinkBlock);
  } else if (thinkBlock.dataset.userToggled !== 'true') {
    thinkBlock.open = true;
  }
  const total = (thinkBlock._reasoning || '') + String(text);
  thinkBlock._reasoning = total;
  updateThinkingTokenCount(thinkBlock, total);
  const content = thinkBlock.querySelector('.thinking-content');
  if (content) {
    initializeThinkingAutoScroll(content);
    // Do not replace the selected page, even when a delta crosses a page boundary.
    const followLatest = content.dataset.followLatest !== 'false' &&
      (!content._pager || content._pager.next.disabled) &&
      !window.IexaChatPresentation?.hasSelection?.(content);
    const beforeHeight = followLatest && thinkBlock.open && content.isConnected && !document.hidden && !content._thinkingFlow
      ? content.clientHeight : 0;
    setPagedText(content, total, {
      followLatest,
      append: window.IexaChatPresentation?.appendThinking,
    });
    if (followLatest) scrollThinkingToLatest(content, beforeHeight);
  }
  scrollToBottom();
}
