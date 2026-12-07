(() => {
  if (window.__liveVoiceOverlayLoaded) return;
  window.__liveVoiceOverlayLoaded = true;

  let hostEl = null;
  let translatedEl = null;
  let hideTimer = null;

  function ensureOverlay() {
    if (hostEl && document.documentElement.contains(hostEl)) return;

    hostEl = document.createElement('div');
    hostEl.id = 'livevoice-overlay-host';
    hostEl.style.cssText =
      'position:fixed;left:50%;bottom:54px;transform:translateX(-50%);z-index:2147483647;pointer-events:none;max-width:min(820px,90vw);';

    const shadow = hostEl.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        .box {
          background: rgba(15, 23, 42, 0.86);
          backdrop-filter: blur(10px);
          -webkit-backdrop-filter: blur(10px);
          border: 1px solid rgba(148, 163, 184, 0.25);
          border-radius: 12px;
          padding: 10px 18px;
          color: #f8fafc;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          font-size: 18px;
          line-height: 1.45;
          font-weight: 500;
          text-align: center;
          box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
          opacity: 0;
          transform: translateY(6px);
          transition: opacity 0.18s ease, transform 0.18s ease;
        }
        .box.visible {
          opacity: 1;
          transform: translateY(0);
        }
      </style>
      <div class="box" id="lv-text"></div>
    `;

    translatedEl = shadow.getElementById('lv-text');
    document.documentElement.appendChild(hostEl);
  }

  function showText(text) {
    ensureOverlay();
    translatedEl.textContent = text;
    translatedEl.classList.add('visible');

    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      translatedEl?.classList.remove('visible');
    }, 9000);
  }

  function removeOverlay() {
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
    if (hostEl) {
      hostEl.remove();
      hostEl = null;
      translatedEl = null;
    }
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (!message || !message.type) return;
    if (message.type === 'OVERLAY_TEXT' && message.translated) {
      showText(message.translated);
    } else if (message.type === 'OVERLAY_HIDE') {
      removeOverlay();
    }
  });
})();
