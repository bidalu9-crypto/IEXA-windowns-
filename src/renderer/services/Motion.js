// Shared, interruptible interpolation. Calculate from elapsed time so a 60 Hz
// monitor and a high-refresh display get the same speed and final position.
(() => {
  'use strict';
  const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const reduced = () => {
    const mode = document.documentElement.dataset.motion;
    return mode === 'reduced' || (mode !== 'full' && !!media?.matches);
  };
  const lerp = (a, b, t) => a + (b - a) * t;
  const active = new WeakMap();
  function cancel(element, key) {
    const jobs = active.get(element);
    if (!jobs?.has(key)) return;
    cancelAnimationFrame(jobs.get(key));
    jobs.delete(key);
  }
  function tween(element, key, duration, update, complete) {
    cancel(element, key);
    if (!(duration > 0) || reduced() || document.hidden || !window.requestAnimationFrame) {
      update(1);
      complete?.();
      return;
    }
    const jobs = active.get(element) || new Map();
    active.set(element, jobs);
    const start = performance.now();
    function frame(now) {
      const t = reduced() || !element.isConnected ? 1 : Math.min(1, Math.max(0, (now - start) / duration));
      if (t === 1) {
        jobs.delete(key);
        update(1);
        complete?.();
        return;
      }
      jobs.set(key, requestAnimationFrame(frame));
      // Smoothstep gives both ends a soft landing. No per-frame rounding drift.
      update(lerp(0, 1, t * t * (3 - 2 * t)));
    }
    jobs.set(key, requestAnimationFrame(frame));
    update(0);
  }
  window.IexaMotion = Object.freeze({ reduced, lerp, tween, cancel });
})();
