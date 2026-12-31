(() => {
  'use strict';

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const navToggle = document.querySelector('.nav-toggle');
  const navLinks = document.querySelector('.nav-links');

  const closeNavigation = ({ restoreFocus = false } = {}) => {
    if (!navToggle || !navLinks) return;
    navLinks.classList.remove('open');
    navToggle.setAttribute('aria-expanded', 'false');
    navToggle.setAttribute('aria-label', 'Open navigation');
    if (restoreFocus) navToggle.focus();
  };

  if (navToggle && navLinks) {
    navToggle.addEventListener('click', () => {
      const isOpen = navLinks.classList.toggle('open');
      navToggle.setAttribute('aria-expanded', String(isOpen));
      navToggle.setAttribute('aria-label', isOpen ? 'Close navigation' : 'Open navigation');
    });
    navLinks.querySelectorAll('a').forEach((link) => link.addEventListener('click', () => closeNavigation()));
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && navLinks.classList.contains('open')) closeNavigation({ restoreFocus: true });
    });
    document.addEventListener('pointerdown', (event) => {
      if (!navLinks.classList.contains('open')) return;
      if (navLinks.contains(event.target) || navToggle.contains(event.target)) return;
      closeNavigation();
    });
  }

  const demoTime = document.querySelector('[data-demo-time]');
  const demoToggle = document.querySelector('[data-demo-toggle]');
  const demoReset = document.querySelector('[data-demo-reset]');
  const demoProgress = document.querySelector('[data-demo-progress]');
  const demoStatus = document.querySelector('.demo-status');
  const initialSeconds = 25 * 60;

  if (demoTime && demoToggle && demoReset) {
    let remaining = initialSeconds;
    let running = false;
    let startedAt = 0;
    let tickHandle = null;
    const formatTime = (seconds) => `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`;
    const setStatus = (text) => {
      if (!demoStatus) return;
      const textNode = demoStatus.lastChild;
      if (textNode && textNode.nodeType === Node.TEXT_NODE) textNode.textContent = ` ${text}`;
      else demoStatus.append(document.createTextNode(` ${text}`));
    };
    const renderTimer = () => {
      demoTime.textContent = formatTime(remaining);
      if (demoProgress) demoProgress.style.width = `${(remaining / initialSeconds) * 100}%`;
    };
    const stopTick = () => { if (tickHandle !== null) window.clearInterval(tickHandle); tickHandle = null; };
    const pauseTimer = (completed = false) => {
      if (running) remaining = Math.max(0, remaining - Math.floor((performance.now() - startedAt) / 1000));
      running = false;
      stopTick();
      demoToggle.textContent = remaining === initialSeconds ? 'Start focus' : 'Resume';
      demoToggle.setAttribute('aria-pressed', 'false');
      setStatus(completed ? 'COMPLETE' : (remaining === initialSeconds ? 'READY' : 'PAUSED'));
      renderTimer();
    };
    const tick = () => {
      if (!running) return;
      remaining = Math.max(0, initialSeconds - Math.floor((performance.now() - startedAt) / 1000));
      renderTimer();
      if (remaining === 0) pauseTimer(true);
    };
    const startTimer = () => {
      if (running) { pauseTimer(false); return; }
      if (remaining <= 0) remaining = initialSeconds;
      startedAt = performance.now() - (initialSeconds - remaining) * 1000;
      running = true;
      demoToggle.textContent = 'Pause';
      demoToggle.setAttribute('aria-pressed', 'true');
      setStatus('RUNNING');
      stopTick();
      tickHandle = window.setInterval(tick, 200);
      tick();
    };
    demoToggle.addEventListener('click', startTimer);
    demoReset.addEventListener('click', () => {
      running = false; stopTick(); remaining = initialSeconds;
      demoToggle.textContent = 'Start focus';
      demoToggle.setAttribute('aria-pressed', 'false');
      setStatus('READY'); renderTimer();
    });
    renderTimer();
  }

  const speedSliders = document.querySelectorAll('[data-speed-slider], [data-demo-slider]');
  const speedLabels = document.querySelectorAll('[data-speed], [data-demo-speed]');
  speedSliders.forEach((slider) => slider.addEventListener('input', () => {
    speedSliders.forEach((otherSlider) => { if (otherSlider !== slider) otherSlider.value = slider.value; });
    speedLabels.forEach((label) => { label.textContent = slider.value; });
  }));

  const scrollToggle = document.querySelector('[data-scroll-toggle]');
  const scrollState = document.querySelector('[data-scroll-state]');
  const scrollViewport = document.querySelector('[data-demo-viewport]');
  const demoSlider = document.querySelector('[data-demo-slider]');

  if (scrollToggle && scrollState && scrollViewport && demoSlider) {
    let scrolling = false;
    let frameHandle = null;
    let previousFrame = 0;
    let accumulatedScroll = scrollViewport.scrollTop;
    const setScrollStatus = (message) => {
      const textNode = scrollState.lastChild;
      if (textNode && textNode.nodeType === Node.TEXT_NODE) textNode.textContent = ` ${message}`;
      else scrollState.append(document.createTextNode(` ${message}`));
    };
    const stopScroll = (message = 'Paused — ready when you are') => {
      scrolling = false;
      accumulatedScroll = scrollViewport.scrollTop;
      if (frameHandle !== null) window.cancelAnimationFrame(frameHandle);
      frameHandle = null; previousFrame = 0;
      scrollViewport.classList.remove('is-scrolling');
      scrollState.classList.remove('running');
      scrollToggle.textContent = '▶';
      scrollToggle.setAttribute('aria-label', 'Start scroll preview');
      scrollToggle.setAttribute('aria-pressed', 'false');
      setScrollStatus(message);
    };
    const animateScroll = (timestamp) => {
      if (!scrolling) return;
      if (previousFrame === 0) previousFrame = timestamp;
      const deltaSeconds = Math.min((timestamp - previousFrame) / 1000, 0.1);
      previousFrame = timestamp;
      const speed = Number.parseInt(demoSlider.value, 10) || 16;
      accumulatedScroll += speed * deltaSeconds;
      scrollViewport.scrollTop = Math.floor(accumulatedScroll);
      if (scrollViewport.scrollTop + scrollViewport.clientHeight >= scrollViewport.scrollHeight - 1) {
        stopScroll('Reached the end of the sample preview'); return;
      }
      frameHandle = window.requestAnimationFrame(animateScroll);
    };
    const startScroll = () => {
      if (scrolling) { stopScroll(); return; }
      if (reducedMotion) { setScrollStatus('Disabled by your reduced-motion setting'); return; }
      if (scrollViewport.scrollTop + scrollViewport.clientHeight >= scrollViewport.scrollHeight - 1) scrollViewport.scrollTop = 0;
      accumulatedScroll = scrollViewport.scrollTop;
      scrolling = true; previousFrame = 0;
      scrollViewport.classList.add('is-scrolling'); scrollState.classList.add('running');
      scrollToggle.textContent = 'Ⅱ';
      scrollToggle.setAttribute('aria-label', 'Pause scroll preview');
      scrollToggle.setAttribute('aria-pressed', 'true');
      setScrollStatus(`Scrolling sample text at ${demoSlider.value} px/s`);
      frameHandle = window.requestAnimationFrame(animateScroll);
    };
    scrollToggle.addEventListener('click', startScroll);
    demoSlider.addEventListener('input', () => { if (scrolling) setScrollStatus(`Scrolling sample text at ${demoSlider.value} px/s`); });
    ['wheel', 'touchstart', 'pointerdown'].forEach((eventName) => scrollViewport.addEventListener(eventName, () => {
      if (scrolling) stopScroll('Paused while you interact with the sample text');
    }, { passive: true }));
    scrollViewport.addEventListener('keydown', (event) => {
      if (scrolling && ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(event.key)) stopScroll('Paused while you interact with the sample text');
    });
    window.addEventListener('pagehide', () => stopScroll('Preview stopped'));
  }
})();
