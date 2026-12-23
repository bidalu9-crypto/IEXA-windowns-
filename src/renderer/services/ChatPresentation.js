/* Small rendering primitives. Text source lives on the message, never in a clipped preview. */
(() => {
  'use strict';
  function reducedMotion() {
    if (window.IexaMotion) return window.IexaMotion.reduced();
    const mode = document.documentElement.getAttribute('data-motion');
    return mode === 'reduced' || (mode !== 'full' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  }
  // A one-shot on live content survives Markdown finalization without
  // replaying when the session fragment is mounted again.
  function enter(content) {
    if (!content?.isConnected || document.hidden || reducedMotion() || !content.animate) return;
    content.animate([
      { opacity: .68, transform: 'translateY(5px)' },
      { opacity: 1, transform: 'none' },
    ], { duration: 360, easing: 'cubic-bezier(.22,.68,.24,1)' });
  }
  function foldUser(content, source) {
    const text = String(source || '');
    // Count Unicode code points, not UTF-16 halves. Never truncate the saved source.
    const chars = Array.from(text);
    if (chars.length <= 500) { content.textContent = text; return; }
    const preview = chars.slice(0, 500).join('') + '…';
    const body = document.createElement('span'); body.className = 'user-message-text';
    const toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'message-fold-toggle';
    let expanded = false;
    const update = () => {
      body.textContent = expanded ? text : preview;
      toggle.textContent = expanded ? IexaI18n.t('chat.collapse') : IexaI18n.t('chat.expandFull', { count: chars.length });
      toggle.setAttribute('aria-expanded', String(expanded));
    };
    toggle.addEventListener('click', () => {
      const motion = window.IexaMotion;
      const from = body.offsetHeight;
      motion?.cancel(body, 'fold');
      body.style.height = '';
      expanded = !expanded;
      update();
      if (!motion || !from || reducedMotion() || !body.isConnected) return;
      const to = body.offsetHeight;
      if (from === to) return;
      // Keep the lower lines in view while closing. If a second click reverses
      // the direction, start from the currently painted height.
      if (!expanded) body.textContent = text;
      motion.tween(body, 'fold', expanded ? 410 : 340, t => {
        body.style.height = motion.lerp(from, to, t) + 'px';
      }, () => {
        if (!expanded) body.textContent = preview;
        body.style.height = '';
      });
    });
    content.replaceChildren(body, toggle); update();
  }
  function animateSend(message, origin) {
    if (!message?.isConnected || !origin || reducedMotion() || typeof message.animate !== 'function') return;
    // Measure after the composer has collapsed and scroll has settled. Transform
    // the actual bubble, not a duplicate carrying different/cropped message text.
    requestAnimationFrame(() => {
      if (!message.isConnected || reducedMotion()) return;
      const target = message.getBoundingClientRect();
      if (!target.width || !target.height) return;
      const scale = message.currentCSSZoom || 1;
      const dx = (origin.right - target.right) / scale, dy = (origin.top - target.top) / scale;
      const sx = Math.max(.65, Math.min(1.15, origin.width / target.width));
      message._sendAnimation = message.animate([
        { transformOrigin: 'top right', transform: `translate(${dx}px, ${dy}px) scale(${sx}, .94)`, opacity: .65 },
        { transformOrigin: 'top right', transform: 'translate(0, 0) scale(1)', opacity: 1 },
      ], { duration: 430, easing: 'cubic-bezier(.22,.68,.22,1)' });
      const clear = () => { delete message._sendAnimation; };
      message._sendAnimation?.finished?.then(clear, clear);
    });
  }
  function textGroup(text, animate) {
    const group = document.createElement('span'); group.dataset.streamText = '';
    appendText(group, text, animate); return group;
  }
  const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
  function hasSelection(node) {
    const selection = window.getSelection();
    return !!selection?.rangeCount && !selection.isCollapsed && selection.getRangeAt(0).intersectsNode(node);
  }
  function appendThinking(content, delta) {
    if (!delta) return;
    const live = content.isConnected && !document.hidden && !reducedMotion()
      && content.parentElement?.open && !content.closest('.is-collapsed, .view:not(.active)');
    // Tiny packets arrive together from the stream batcher. Larger bursts
    // overlap in a few short fades; a long answer never queues a typewriter.
    const remaining = live ? Math.min(4, 24 - content.childElementCount) : 0;
    if (live && remaining <= 0 && content.lastChild?.classList?.contains('stream-reveal')) {
      content.lastChild.firstChild.appendData(delta);
      return;
    }
    appendText(content, delta, remaining > 0 ? { remaining, stagger: 24, segmentLimit: 1024 } : null);
  }
  function appendText(group, text, animate) {
    if (!text) return;
    if (!animate?.remaining || !text.trim()) {
      if (group.lastChild?.nodeType === 3) group.lastChild.appendData(text);
      else group.append(document.createTextNode(text));
      return;
    }
    // Smooth bursty replies without queuing tokens or splitting emoji. Limit
    // both the work per patch and the delay before the last run is visible.
    const chars = graphemes && text.length > 8 && text.length < (animate.segmentLimit ?? 192)
      ? Array.from(graphemes.segment(text), part => part.segment) : [text];
    const runs = Math.min(animate.remaining, 5, Math.ceil(chars.length / 6));
    const size = Math.ceil(chars.length / runs);
    for (let i = 0; i < chars.length; i += size) {
      const span = document.createElement('span');
      span.className = 'stream-reveal';
      span.textContent = chars.slice(i, i + size).join('');
      span.style.animationDelay = (i / size * (animate.stagger ?? 12)) + 'ms';
      group.append(span);
      animate.remaining--;
      const settle = () => {
        if (span.parentNode !== group) return;
        // A reader may already be copying the newly arrived text. Removing
        // their range endpoint would collapse the selection.
        if (hasSelection(span)) {
          span.classList.remove('stream-reveal');
          return;
        }
        span.replaceWith(document.createTextNode(span.textContent));
        group.normalize();
      };
      span.addEventListener('animationend', settle, { once: true });
      span.addEventListener('animationcancel', settle, { once: true });
    }
  }
  function compatible(node, next) {
    return next.nodeType === 3 ? node?.nodeType === 1 && node.hasAttribute('data-stream-text')
      : node?.nodeType === next.nodeType && node?.nodeName === next.nodeName && !node?.hasAttribute?.('data-stream-text');
  }
  /** Languages whose fenced block is replaced by a rendered card. */
  function isCardSource(pre) {
    return Boolean(pre.querySelector('code.language-chart, code.language-data-card'));
  }
  function patch(parent, fresh, animate) {
    let current = parent.firstChild;
    for (const next of [...fresh.childNodes]) {
      // A card stands in for the <pre> it was built from. The template always
      // still carries that <pre>, so without this the next delta deletes the card
      // and rebuilds it — a visible flicker on every frame.
      if (current && current.nodeType === 1 && current.dataset.iexaCard === '1'
          && next.nodeType === 1 && next.tagName === 'PRE' && isCardSource(next)) {
        current = current.nextSibling;
        continue;
      }
      // A table wrapper stands in for the bare <table> Markdown produced. The
      // wrapper is applied during streaming so the table keeps its rounded card
      // while rows arrive. Its identity is preserved, but the rows inside still
      // have to be patched: skipping the whole subtree would freeze the table at
      // whatever rows existed when it was first wrapped.
      if (current && current.nodeType === 1 && current.classList && current.classList.contains('markdown-table-wrap')
          && next.nodeType === 1 && next.tagName === 'TABLE') {
        const inner = current.firstElementChild;
        if (inner && inner.tagName === 'TABLE') patch(inner, next, animate);
        current = current.nextSibling;
        continue;
      }
      let target = current;
      if (!compatible(target, next)) {
        target = next.nodeType === 3 ? textGroup(next.data, animate) : next.cloneNode(false);
        parent.insertBefore(target, current);
      }
      if (next.nodeType === 3) {
        const previous = target.textContent;
        if (next.data !== previous) {
          if (next.data.startsWith(previous)) appendText(target, next.data.slice(previous.length), animate);
          else target.textContent = next.data;
        }
      } else if (next.nodeType === 1) {
        for (const attr of [...target.attributes]) if (!next.hasAttribute(attr.name)) target.removeAttribute(attr.name);
        for (const attr of [...next.attributes]) if (target.getAttribute(attr.name) !== attr.value) target.setAttribute(attr.name, attr.value);
        patch(target, next, animate);
      }
      current = target.nextSibling;
    }
    while (current) { const following = current.nextSibling; current.remove(); current = following; }
  }
  function renderStream(content, safeHTML) {
    const template = document.createElement('template'); template.innerHTML = safeHTML;
    const active = content.isConnected && document.visibilityState !== 'hidden' && !reducedMotion();
    patch(content, template.content, active ? { remaining: 16 } : null);
  }
  window.IexaChatPresentation = Object.freeze({ foldUser, animateSend, renderStream, appendThinking, hasSelection, reducedMotion, enter });
})();
