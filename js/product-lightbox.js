/* Habibifix product image fullscreen lightbox: image click only, buttons untouched. */
(function () {
  'use strict';
  var overlay, imgEl, capEl, countEl, prevBtn, nextBtn;
  var items = [], index = 0, scale = 1, tx = 0, ty = 0;
  var pointers = new Map(), pinchDist = 0, startX = 0, startY = 0, moved = false, lastTap = 0;

  function build() {
    if (overlay) return;
    var style = document.createElement('style');
    style.textContent =
      '#hbx-lb{position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.96);display:none;align-items:center;justify-content:center;touch-action:none}' +
      '#hbx-lb.open{display:flex}' +
      '#hbx-lb img{max-width:100vw;max-height:100dvh;width:auto;height:auto;object-fit:contain;user-select:none;-webkit-user-drag:none;transition:transform .15s ease}' +
      '.hbx-btn{position:absolute;z-index:2;width:48px;height:48px;border-radius:999px;border:1px solid rgba(255,255,255,.35);background:rgba(0,0,0,.55);color:#fff;font-size:26px;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center}' +
      '#hbx-close{top:calc(12px + env(safe-area-inset-top));right:14px}' +
      '#hbx-prev{left:10px;top:50%;transform:translateY(-50%)}#hbx-next{right:10px;top:50%;transform:translateY(-50%)}' +
      '#hbx-cap{position:absolute;left:0;right:0;bottom:calc(14px + env(safe-area-inset-bottom));text-align:center;color:#fff;font-size:14px;padding:0 64px;text-shadow:0 1px 4px #000;pointer-events:none}' +
      '#hbx-count{position:absolute;top:calc(20px + env(safe-area-inset-top));left:18px;color:#fff;font-size:14px;text-shadow:0 1px 4px #000}' +
      'img[data-fullscreen-img],#detailMainImg{cursor:zoom-in}';
    document.head.appendChild(style);
    overlay = document.createElement('div');
    overlay.id = 'hbx-lb';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-label', 'Product image fullscreen');
    overlay.innerHTML =
      '<span id="hbx-count"></span>' +
      '<button type="button" class="hbx-btn" id="hbx-close" aria-label="Close">&times;</button>' +
      '<button type="button" class="hbx-btn" id="hbx-prev" aria-label="Previous">&#8249;</button>' +
      '<img alt="">' +
      '<button type="button" class="hbx-btn" id="hbx-next" aria-label="Next">&#8250;</button>' +
      '<div id="hbx-cap"></div>';
    document.body.appendChild(overlay);
    imgEl = overlay.querySelector('img');
    capEl = overlay.querySelector('#hbx-cap');
    countEl = overlay.querySelector('#hbx-count');
    prevBtn = overlay.querySelector('#hbx-prev');
    nextBtn = overlay.querySelector('#hbx-next');
    overlay.querySelector('#hbx-close').addEventListener('click', function (e) { e.stopPropagation(); close(true); });
    prevBtn.addEventListener('click', function (e) { e.stopPropagation(); step(-1); });
    nextBtn.addEventListener('click', function (e) { e.stopPropagation(); step(1); });
    overlay.addEventListener('click', function (e) { if (e.target === overlay && scale === 1) close(true); });
    overlay.addEventListener('wheel', function (e) {
      e.preventDefault();
      setScale(scale + (e.deltaY < 0 ? 0.25 : -0.25));
    }, { passive: false });
    overlay.addEventListener('pointerdown', onDown);
    overlay.addEventListener('pointermove', onMove);
    overlay.addEventListener('pointerup', onUp);
    overlay.addEventListener('pointercancel', onUp);
    document.addEventListener('keydown', function (e) {
      if (!overlay.classList.contains('open')) return;
      if (e.key === 'Escape') close(true);
      else if (e.key === 'ArrowLeft') step(-1);
      else if (e.key === 'ArrowRight') step(1);
    });
    window.addEventListener('popstate', function () {
      if (overlay.classList.contains('open')) close(false);
    });
  }

  function apply() {
    imgEl.style.transform = 'translate(' + tx + 'px,' + ty + 'px) scale(' + scale + ')';
  }
  function setScale(s) {
    scale = Math.min(4, Math.max(1, s));
    if (scale === 1) { tx = 0; ty = 0; }
    apply();
  }
  function show() {
    var it = items[index];
    if (!it) return;
    scale = 1; tx = 0; ty = 0; apply();
    imgEl.src = it.src;
    imgEl.alt = it.alt || '';
    capEl.textContent = it.alt || '';
    countEl.textContent = items.length > 1 ? (index + 1) + ' / ' + items.length : '';
    prevBtn.style.display = items.length > 1 ? 'flex' : 'none';
    nextBtn.style.display = items.length > 1 ? 'flex' : 'none';
  }
  function step(d) {
    if (items.length < 2) return;
    index = (index + d + items.length) % items.length;
    show();
  }
  function open(list, start) {
    build();
    items = list.filter(function (x) { return x && x.src; });
    if (!items.length) return;
    index = Math.min(Math.max(start || 0, 0), items.length - 1);
    show();
    overlay.classList.add('open');
    document.documentElement.style.overflow = 'hidden';
    try { history.pushState({ hbxLb: 1 }, ''); } catch (e) {}
    if (overlay.requestFullscreen) overlay.requestFullscreen().catch(function () {});
  }
  function close(fromUser) {
    if (!overlay || !overlay.classList.contains('open')) return;
    overlay.classList.remove('open');
    document.documentElement.style.overflow = '';
    if (document.fullscreenElement) document.exitFullscreen().catch(function () {});
    if (fromUser && history.state && history.state.hbxLb) history.back();
  }

  function onDown(e) {
    if (e.target.closest('.hbx-btn')) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    startX = e.clientX; startY = e.clientY; moved = false;
    if (pointers.size === 2) {
      var p = Array.from(pointers.values());
      pinchDist = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
    }
  }
  function onMove(e) {
    if (!pointers.has(e.pointerId)) return;
    var prev = pointers.get(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (Math.abs(e.clientX - startX) + Math.abs(e.clientY - startY) > 8) moved = true;
    if (pointers.size === 2) {
      var p = Array.from(pointers.values());
      var d = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
      if (pinchDist > 0) setScale(scale * (d / pinchDist));
      pinchDist = d;
    } else if (scale > 1) {
      tx += e.clientX - prev.x; ty += e.clientY - prev.y; apply();
    }
  }
  function onUp(e) {
    var wasPinch = pointers.size > 1;
    pointers.delete(e.pointerId);
    if (wasPinch || e.target.closest('.hbx-btn')) return;
    var dx = e.clientX - startX, dy = e.clientY - startY;
    if (scale === 1 && Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) { step(dx < 0 ? 1 : -1); return; }
    if (!moved && e.target === imgEl) {
      var now = Date.now();
      if (now - lastTap < 350) { setScale(scale > 1 ? 1 : 2.5); lastTap = 0; }
      else lastTap = now;
    }
  }

  document.addEventListener('click', function (e) {
    var img = e.target.closest && e.target.closest('img[data-fullscreen-img], #detailMainImg');
    if (!img) return;
    e.preventDefault();
    e.stopPropagation();
    var list = [], start = 0;
    if (img.id === 'detailMainImg') {
      var thumbs = document.querySelectorAll('#detailThumbsContainer img');
      thumbs.forEach(function (t, i) {
        list.push({ src: t.currentSrc || t.src, alt: img.alt });
        if ((t.currentSrc || t.src) === (img.currentSrc || img.src)) start = i;
      });
      if (!list.length) list = [{ src: img.currentSrc || img.src, alt: img.alt }];
    } else {
      var gallery = (img.getAttribute('data-gallery') || '').split('|').filter(Boolean);
      list = (gallery.length ? gallery : [img.currentSrc || img.src]).map(function (src) {
        return { src: src, alt: img.alt };
      });
      var cur = img.currentSrc || img.src;
      var at = list.findIndex(function (x) { return x.src === cur || cur.endsWith(x.src); });
      if (at > -1) start = at;
    }
    open(list, start);
  }, true);
})();
