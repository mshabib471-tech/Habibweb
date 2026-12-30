// Habib iFix.Tech & iFix Online Shop — Floating Help Assistant Widget
(function () {
  'use strict';

  if (window.__habibHelpAssistantMounted) return;
  window.__habibHelpAssistantMounted = true;

  var path = (window.location && window.location.pathname) ? window.location.pathname.toLowerCase() : '';
  var isShop = path.indexOf('ifix') !== -1;
  var isHome = !isShop;

  function esc(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function injectStyles() {
    if (document.getElementById('habibHelpAssistantStyle')) return;
    var style = document.createElement('style');
    style.id = 'habibHelpAssistantStyle';
    style.textContent =
      '#habibHelpLauncher{' +
        'position:fixed;right:16px;bottom:' + (isShop ? '70px' : '18px') + ';z-index:45;' +
        'display:inline-flex;align-items:center;gap:8px;' +
        'padding:10px 15px;border-radius:9999px;border:2px solid rgba(255,255,255,0.92);' +
        'background:linear-gradient(135deg,#1d4ed8 0%,#1e40af 100%);' +
        'color:#ffffff!important;font-family:inherit;font-size:13px;font-weight:800;' +
        'box-shadow:0 12px 28px rgba(29,78,216,0.34);cursor:pointer;' +
        'transition:transform .2s ease,box-shadow .2s ease,bottom .2s ease;' +
      '}' +
      '#habibHelpLauncher:hover{transform:translateY(-2px);box-shadow:0 16px 32px rgba(29,78,216,0.42);}' +
      '#habibHelpLauncher .help-dot{width:8px;height:8px;border-radius:9999px;background:#4ade80;box-shadow:0 0 0 3px rgba(74,222,128,0.28);flex-shrink:0;}' +
      '#habibHelpPanel{' +
        'position:fixed;right:12px;bottom:' + (isShop ? '126px' : '74px') + ';z-index:60;' +
        'width:min(368px,calc(100vw - 24px));max-height:min(540px,calc(100vh - 140px));' +
        'background:#ffffff;color:#0f172a;border:1px solid #cbd5e1;border-radius:20px;' +
        'box-shadow:0 24px 60px rgba(15,23,42,0.22);overflow:hidden;' +
        'display:none;flex-direction:column;font-family:inherit;' +
      '}' +
      '#habibHelpPanel.is-open{display:flex;animation:habibHelpSlideUp .2s ease-out;}' +
      '@keyframes habibHelpSlideUp{from{opacity:0;transform:translateY(12px) scale(.97)}to{opacity:1;transform:translateY(0) scale(1)}}' +
      '.habib-help-head{background:linear-gradient(135deg,#1d4ed8 0%,#0f172a 100%);color:#ffffff;padding:13px 15px;display:flex;align-items:center;justify-content:space-between;gap:10px;}' +
      '.habib-help-body{flex:1;overflow-y:auto;padding:13px;background:#f8fafc;display:flex;flex-direction:column;gap:10px;}' +
      '.habib-help-msg{max-width:88%;padding:10px 12px;border-radius:14px;font-size:12.5px;line-height:1.5;word-break:break-word;}' +
      '.habib-help-msg.bot{align-self:flex-start;background:#ffffff;color:#0f172a;border:1px solid #e2e8f0;border-bottom-left-radius:4px;}' +
      '.habib-help-msg.user{align-self:flex-end;background:#1d4ed8;color:#ffffff;border-bottom-right-radius:4px;}' +
      '.habib-help-chips{display:flex;flex-wrap:wrap;gap:6px;padding:8px 13px;background:#ffffff;border-top:1px solid #e2e8f0;}' +
      '.habib-help-chip{padding:5px 10px;border-radius:9px;border:1px solid #cbd5e1;background:#f8fafc;color:#1e293b;font-size:11px;font-weight:700;cursor:pointer;transition:all .15s;}' +
      '.habib-help-chip:hover{border-color:#1d4ed8;background:#eff6ff;color:#1d4ed8;}' +
      '.habib-help-form{display:flex;align-items:center;gap:8px;padding:10px 12px;background:#ffffff;border-top:1px solid #e2e8f0;}' +
      '.habib-help-input{flex:1;min-width:0;border:1px solid #cbd5e1;border-radius:11px;padding:9px 11px;font-size:12.5px;color:#0f172a;background:#f8fafc;outline:none;}' +
      '.habib-help-input:focus{border-color:#1d4ed8;background:#ffffff;}' +
      '.habib-help-send{padding:9px 13px;border-radius:11px;border:0;background:#1d4ed8;color:#ffffff;font-size:12px;font-weight:800;cursor:pointer;flex-shrink:0;}' +
      '.habib-help-send:disabled{opacity:.55;cursor:not-allowed;}' +
      '@media(min-width:1024px){' +
        '#habibHelpLauncher{right:20px;bottom:20px;}' +
        '#habibHelpPanel{right:20px;bottom:76px;}' +
      '}';
    document.head.appendChild(style);
  }

  function formatDiagnosisHtml(diag) {
    if (!diag) return '';
    var parts = [];
    if (diag.title) {
      parts.push('<div style="font-weight:800;color:#1e3a8a;margin-bottom:4px;">' + esc(diag.title) + '</div>');
    }
    if (diag.summary) {
      parts.push('<div style="margin-bottom:6px;color:#1e293b;">' + esc(diag.summary) + '</div>');
    }
    if (Array.isArray(diag.steps) && diag.steps.length) {
      parts.push('<ul style="margin:4px 0 6px 16px;padding:0;list-style:disc;color:#334155;">' +
        diag.steps.slice(0, 4).map(function (s) { return '<li style="margin-bottom:2px;">' + esc(s) + '</li>'; }).join('') +
      '</ul>');
    }
    if (diag.estimatedCost && diag.estimatedCost !== 'Free Consultation') {
      parts.push('<div style="font-size:11.5px;font-weight:800;color:#b91c1c;margin-bottom:4px;">Estimated Cost: ' + esc(diag.estimatedCost) + '</div>');
    }
    if (diag.recommendation) {
      parts.push('<div style="font-size:11.5px;background:#eff6ff;border:1px solid #bfdbfe;color:#1e3a8a;padding:6px 8px;border-radius:8px;margin-top:4px;">' + esc(diag.recommendation) + '</div>');
    }
    return parts.join('');
  }

  function buildWidget() {
    if (document.getElementById('habibHelpLauncher')) return;
    injectStyles();

    var launcher = document.createElement('button');
    launcher.type = 'button';
    launcher.id = 'habibHelpLauncher';
    launcher.setAttribute('aria-label', 'Open Help Assistant');
    launcher.innerHTML =
      '<span class="help-dot"></span>' +
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>' +
      '</svg>' +
      '<span>Help Assistant</span>';

    var quickChips = isShop
      ? [
          'Delivery charge koto?',
          'How to track my order?',
          'Payment method ki?',
          'Best fast charger kon ta?'
        ]
      : [
          'Display change cost?',
          'Dead boot repair koto?',
          'FRP Bypass 2027 guide?',
          'Shop & Lab address?'
        ];

    var welcomeText = isShop
      ? 'Assalamu Alaikum! Welcome to <b>iFix Online Shop</b> Help Assistant. Ask about Cash on Delivery charges (৳80 inside Chattogram / ৳150 outside), order tracking, warranty, or accessories.'
      : 'Assalamu Alaikum! Welcome to <b>Habib iFix.Tech</b> Help Assistant. Ask about phone repairs, display replacement cost, FRP bypass tools, or iFix Online Shop accessories.';

    var panel = document.createElement('section');
    panel.id = 'habibHelpPanel';
    panel.setAttribute('aria-label', 'Help Assistant');
    panel.innerHTML =
      '<div class="habib-help-head">' +
        '<div style="display:flex;align-items:center;gap:9px;min-width:0;">' +
          '<div style="width:32px;height:32px;border-radius:10px;background:rgba(255,255,255,0.16);display:flex;align-items:center;justify-content:center;flex-shrink:0;">' +
            '<i class="fa-solid fa-headset" style="font-size:15px;color:#fff;"></i>' +
          '</div>' +
          '<div style="min-width:0;">' +
            '<div style="font-size:13px;font-weight:800;line-height:1.2;">' + (isShop ? 'iFix Shop Help Assistant' : 'Habib iFix Help Assistant') + '</div>' +
            '<div style="font-size:10.5px;color:#bfdbfe;font-weight:600;">Instant Support • 01868-461577</div>' +
          '</div>' +
        '</div>' +
        '<div style="display:flex;align-items:center;gap:6px;">' +
          '<a href="https://wa.me/8801868461577" target="_blank" rel="noopener noreferrer" title="Chat on WhatsApp" style="width:28px;height:28px;border-radius:8px;background:#16a34a;color:#fff!important;display:flex;align-items:center;justify-content:center;text-decoration:none;">' +
            '<i class="fa-brands fa-whatsapp" style="font-size:14px;color:#fff;"></i>' +
          '</a>' +
          '<button type="button" id="habibHelpCloseBtn" aria-label="Close Help Assistant" style="width:28px;height:28px;border-radius:8px;background:rgba(255,255,255,0.14);border:0;color:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center;">' +
            '<i class="fa-solid fa-xmark" style="font-size:14px;"></i>' +
          '</button>' +
        '</div>' +
      '</div>' +
      '<div style="display:flex;gap:8px;padding:10px 13px 0;background:#f8fafc;">' +
        '<a href="tel:+8801868461587" style="flex:1;text-align:center;padding:11px 6px;border-radius:12px;background:#4f46e5;color:#fff!important;font-weight:800;font-size:14px;text-decoration:none;">📞 কল করুন</a>' +
        '<a href="https://wa.me/8801868461577" target="_blank" rel="noopener noreferrer" style="flex:1;text-align:center;padding:11px 6px;border-radius:12px;background:#059669;color:#fff!important;font-weight:800;font-size:14px;text-decoration:none;">WhatsApp</a>' +
      '</div>' +
      '<div id="habibHelpMessages" class="habib-help-body">' +
        '<div class="habib-help-msg bot">' + welcomeText + '</div>' +
      '</div>' +
      '<div class="habib-help-chips">' +
        quickChips.map(function (q) {
          return '<button type="button" class="habib-help-chip" data-q="' + esc(q) + '">' + esc(q) + '</button>';
        }).join('') +
        (isShop
          ? '<button type="button" id="habibHelpOrdersBtn" class="habib-help-chip" style="background:#eff6ff;border-color:#93c5fd;color:#1d4ed8;">Check Order History</button>'
          : '<a href="iFix.html" class="habib-help-chip" style="background:#eff6ff;border-color:#93c5fd;color:#1d4ed8;text-decoration:none;">Open iFix Shop</a>') +
      '</div>' +
      '<form id="habibHelpForm" class="habib-help-form">' +
        '<input id="habibHelpInput" type="text" class="habib-help-input" placeholder="Ask a question..." autocomplete="off">' +
        '<button type="submit" id="habibHelpSendBtn" class="habib-help-send">Send</button>' +
      '</form>';

    document.body.appendChild(launcher);
    document.body.appendChild(panel);

    var messagesEl = document.getElementById('habibHelpMessages');
    var inputEl = document.getElementById('habibHelpInput');
    var sendBtn = document.getElementById('habibHelpSendBtn');
    var formEl = document.getElementById('habibHelpForm');

    function syncFloatingOffsets() {
      var adminBar = document.getElementById('adminUniversalQuickBar');
      var scrollTopBtn = document.getElementById('ifixScrollTopBtn') || document.getElementById('globalScrollTopBtn');
      var desktop = window.innerWidth >= 1024;
      var baseBottom = isShop && !desktop ? 70 : 18;
      if (adminBar) {
        baseBottom = isShop && !desktop ? 124 : 76;
      }
      launcher.style.bottom = baseBottom + 'px';
      panel.style.bottom = (baseBottom + 56) + 'px';
      if (scrollTopBtn) {
        scrollTopBtn.style.bottom = (baseBottom + 58) + 'px';
      }
    }

    function appendMsg(role, html) {
      var div = document.createElement('div');
      div.className = 'habib-help-msg ' + role;
      div.innerHTML = html;
      messagesEl.appendChild(div);
      messagesEl.scrollTop = messagesEl.scrollHeight;
      return div;
    }

    async function askAssistant(promptText) {
      var text = String(promptText || '').trim();
      if (!text) return;
      appendMsg('user', esc(text));
      inputEl.value = '';
      sendBtn.disabled = true;

      var typingEl = appendMsg('bot', '<span style="color:#64748b;">Typing reply...</span>');

      try {
        var res = await fetch('/api/ai-chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: text,
            device: isShop ? 'iFix Online Shop Customer' : 'Smartphone Hardware Inquiry',
            symptom: isShop ? 'Shop Order, COD Delivery, or Accessories Query' : text
          })
        });
        var data = await res.json();
        if (data && data.diagnosis) {
          typingEl.innerHTML = formatDiagnosisHtml(data.diagnosis);
        } else if (data && data.reply) {
          typingEl.innerHTML = esc(data.reply).replace(/\n/g, '<br>');
        } else {
          typingEl.innerHTML = 'Need help right away? Call or WhatsApp <b>01868-461577</b> anytime.';
        }
      } catch (err) {
        typingEl.innerHTML = 'Unable to connect right now. Please message WhatsApp <b>+880 1868-461577</b> for instant help.';
      } finally {
        sendBtn.disabled = false;
        messagesEl.scrollTop = messagesEl.scrollHeight;
      }
    }

    function togglePanel(forceOpen) {
      var open = typeof forceOpen === 'boolean' ? forceOpen : !panel.classList.contains('is-open');
      panel.classList.toggle('is-open', open);
      if (open) {
        syncFloatingOffsets();
        setTimeout(function () { inputEl && inputEl.focus(); }, 100);
      }
    }

    launcher.addEventListener('click', function () { togglePanel(); });
    document.getElementById('habibHelpCloseBtn').addEventListener('click', function () { togglePanel(false); });

    panel.querySelectorAll('.habib-help-chip[data-q]').forEach(function (chip) {
      chip.addEventListener('click', function () {
        askAssistant(chip.getAttribute('data-q'));
      });
    });

    var ordersBtn = document.getElementById('habibHelpOrdersBtn');
    if (ordersBtn) {
      ordersBtn.addEventListener('click', function () {
        togglePanel(false);
        if (typeof window.openOrderHistoryModal === 'function') {
          window.openOrderHistoryModal();
        }
      });
    }

    formEl.addEventListener('submit', function (e) {
      e.preventDefault();
      askAssistant(inputEl.value);
    });

    window.openHabibAI = function (prefillPrompt) {
      togglePanel(true);
      if (prefillPrompt) {
        askAssistant(prefillPrompt);
      }
    };

    window.addEventListener('resize', syncFloatingOffsets, { passive: true });
    window.addEventListener('habib-auth-state', function () { setTimeout(syncFloatingOffsets, 120); });
    setTimeout(syncFloatingOffsets, 180);
  }

  if (isHome || isShop) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', buildWidget);
    } else {
      buildWidget();
    }
  }
})();
