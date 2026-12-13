(function() {
  if (typeof window === 'undefined') return;
  if (window.location.protocol === 'file:') return;

  function randomId(prefix) {
    try {
      if (window.crypto && window.crypto.randomUUID) {
        return prefix + '_' + window.crypto.randomUUID().replace(/-/g, '').slice(0, 16);
      }
    } catch (e) {}
    return prefix + '_' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
  }

  function getSessionId() {
    try {
      let sid = sessionStorage.getItem('bday_anon_sid');
      if (!sid) {
        sid = randomId('s');
        sessionStorage.setItem('bday_anon_sid', sid);
      }
      return sid;
    } catch (e) {
      if (!window.__bdayFallbackSid) window.__bdayFallbackSid = randomId('s');
      return window.__bdayFallbackSid;
    }
  }

  function getVisitorId() {
    try {
      let vid = localStorage.getItem('bday_anon_vid');
      if (!vid) {
        vid = randomId('v');
        localStorage.setItem('bday_anon_vid', vid);
      }
      return vid;
    } catch (e) {
      return null;
    }
  }

  function getQuerySource() {
    try {
      const sp = new URLSearchParams(window.location.search);
      return sp.get('utm_source') || sp.get('ref') || '';
    } catch (e) {
      return '';
    }
  }

  function isPreviewMode() {
    try {
      const sp = new URLSearchParams(window.location.search);
      return sp.get('preview') === 'draft' || sp.get('adminPreview') === '1';
    } catch (e) {
      return false;
    }
  }

  window.__bdayTrack = function(eventName, options) {
    try {
      if (!eventName) return;
      const preview = isPreviewMode();
      if (preview && eventName !== 'card_generated') return;
      const opts = options && typeof options === 'object' ? options : {};
      const payload = {
        event: eventName,
        sessionId: getSessionId(),
        visitorId: getVisitorId(),
        cardId: opts.cardId || null,
        pagePath: window.location.pathname || '/',
        referrer: document.referrer || '',
        source: getQuerySource(),
        success: opts.success === true,
        isAdminPreview: preview,
        meta: opts.meta || undefined
      };

      const body = JSON.stringify(payload);
      if (navigator.sendBeacon && !opts.useFetch) {
        const blob = new Blob([body], { type: 'application/json' });
        const queued = navigator.sendBeacon('/api/track', blob);
        if (queued) return;
      }

      fetch('/api/track', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body,
        keepalive: true,
        credentials: 'same-origin'
      }).catch(function() {});
    } catch (e) {
      // Analytics failures must never affect user experience
    }
  };
})();
