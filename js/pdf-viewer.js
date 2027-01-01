// A plain PDF viewer (one page at a time, no frame) with page, zoom and full
// screen buttons, used for Scores and forScore songs. Pages are drawn by
// pdf.js; if that can't load, the browser's own viewer is used instead.
(function () {
  const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/';
  let libReady = null;
  function lib() {
    if (!libReady) {
      libReady = import(PDFJS + 'build/pdf.min.mjs').then(m => { m.GlobalWorkerOptions.workerSrc = PDFJS + 'build/pdf.worker.min.mjs'; return m; });
      libReady.catch(() => { libReady = null; }); // try again next time
    }
    return libReady;
  }

  const ICONS = {
    prev: '<path d="m15 5-7 7 7 7"/>', next: '<path d="m9 5 7 7-7 7"/>',
    out: '<path d="M5 12h14"/>', in: '<path d="M5 12h14M12 5v14"/>',
    full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>', unfull: '<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>'
  };
  const icon = n => '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICONS[n] + '</svg>';
  const btn = (act, ic, label) => '<button class="pv-btn" data-pv="' + act + '" aria-label="' + label + '" title="' + label + '">' + icon(ic) + '</button>';
  const MIN = 0.5, MAX = 4, STEP = 1.2;

  let current = null; // the viewer most recently opened
  const views = new Map();

  function clear(container) {
    const v = views.get(container);
    if (v) { v.destroy(); views.delete(container); }
    container.innerHTML = '';
  }

  async function show(container, url) {
    clear(container);
    let gone = false, doc = null, loading = null, pageNo = 1, zoom = 1, task = null, drawId = 0, full = false, size = null, goTop = false, timer = null;
    const view = { destroy, key };
    views.set(container, view); current = view;

    const root = document.createElement('div'); root.className = 'pv';
    root.innerHTML = '<div class="pv-bar">' + btn('prev', 'prev', 'Previous page') + '<span class="pv-count" aria-live="polite"></span>' + btn('next', 'next', 'Next page')
      + '<span class="pv-gap"></span>' + btn('out', 'out', 'Zoom out') + '<button class="pv-btn pv-zoom" data-pv="fit" title="Fit the page" aria-label="Fit the page">Fit</button>' + btn('in', 'in', 'Zoom in')
      + btn('full', 'full', 'Full screen') + '</div><div class="pv-page"><div class="score-loading">Loading…</div></div>';
    container.appendChild(root);
    const q = s => root.querySelector(s), pageEl = q('.pv-page');

    function act(a) {
      if (a === 'full') { setFull(!full); return; }
      if (!doc) return;
      if (a === 'prev' || a === 'next') {
        const n = Math.min(doc.numPages, Math.max(1, pageNo + (a === 'next' ? 1 : -1)));
        if (n !== pageNo) { pageNo = n; draw(true); }
      } else {
        zoom = a === 'fit' ? 1 : Math.min(MAX, Math.max(MIN, a === 'in' ? zoom * STEP : zoom / STEP));
        if (Math.abs(zoom - 1) < 0.01) zoom = 1;
        draw();
      }
    }
    root.addEventListener('click', e => { const b = e.target.closest('[data-pv]'); if (b) act(b.dataset.pv); });

    function showZoom() {
      q('[data-pv="out"]').disabled = zoom <= MIN; q('[data-pv="in"]').disabled = zoom >= MAX;
      q('.pv-zoom').textContent = zoom === 1 ? 'Fit' : Math.round(zoom * 100) + '%';
    }

    // Spreading or pinching two fingers on a trackpad arrives as a wheel event
    // with ctrlKey set. The drawn page is stretched at once, keeping the spot
    // under the pointer still, and redrawn sharply when the fingers stop.
    pageEl.addEventListener('wheel', e => {
      if (!e.ctrlKey) return; // ordinary scrolling
      e.preventDefault();
      const canvas = pageEl.querySelector('canvas');
      if (!canvas || !size) return;
      const next = Math.min(MAX, Math.max(MIN, zoom * Math.exp(-Math.max(-50, Math.min(50, e.deltaY)) / 100)));
      if (next === zoom) return;
      zoom = next; drawId++; // drop any drawing under way at the old size
      const r = canvas.getBoundingClientRect(), fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
      canvas.style.width = Math.floor(size.w * zoom) + 'px'; canvas.style.height = Math.floor(size.h * zoom) + 'px';
      const n = canvas.getBoundingClientRect();
      pageEl.scrollLeft += n.left + fx * n.width - e.clientX;
      pageEl.scrollTop += n.top + fy * n.height - e.clientY;
      showZoom();
      clearTimeout(timer); timer = setTimeout(() => { if (Math.abs(zoom - 1) < 0.02) zoom = 1; draw(); }, 150);
    }, { passive: false });

    async function draw(toTop) {
      const id = ++drawId;
      if (toTop) goTop = true; // remembered if this drawing is overtaken by another
      if (!doc || !pageEl.clientWidth) return; // hidden: redrawn when shown again
      q('.pv-count').textContent = pageNo + ' / ' + doc.numPages;
      q('[data-pv="prev"]').disabled = pageNo === 1;
      q('[data-pv="next"]').disabled = pageNo === doc.numPages;
      showZoom();
      const page = await doc.getPage(pageNo);
      if (id !== drawId || gone) return;
      const base = page.getViewport({ scale: 1 });
      // Fits the width; in full screen, the whole page.
      let fit = pageEl.clientWidth / base.width;
      if (full) fit = Math.min(fit, pageEl.clientHeight / base.height);
      const css = fit * zoom, vp = page.getViewport({ scale: css * (window.devicePixelRatio || 1) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(vp.width); canvas.height = Math.floor(vp.height);
      canvas.style.width = Math.floor(base.width * css) + 'px'; canvas.style.height = Math.floor(base.height * css) + 'px';
      canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', 'Page ' + pageNo + ' of ' + doc.numPages);
      if (task) task.cancel();
      task = page.render({ canvasContext: canvas.getContext('2d'), viewport: vp });
      try { await task.promise; } catch (err) { if (err && err.name === 'RenderingCancelledException') return; console.error('PDF page failed to draw:', err); }
      if (id !== drawId || gone) return;
      // Keep the middle of the view in place when zooming.
      const fx = (pageEl.scrollLeft + pageEl.clientWidth / 2) / pageEl.scrollWidth, top = pageEl.scrollTop / pageEl.scrollHeight;
      pageEl.replaceChildren(canvas);
      size = { w: base.width * fit, h: base.height * fit };
      pageEl.scrollLeft = fx * pageEl.scrollWidth - pageEl.clientWidth / 2;
      pageEl.scrollTop = goTop ? 0 : top * pageEl.scrollHeight;
      goTop = false;
    }

    // The whole document goes full screen with this viewer laid over it, so
    // the app's own windows (free play, "still playing?") still show on top.
    function setFull(on) {
      if (on === full) return;
      full = on; zoom = 1;
      root.classList.toggle('pv-full', on);
      const b = q('[data-pv="full"]'), label = on ? 'Leave full screen' : 'Full screen';
      b.innerHTML = icon(on ? 'unfull' : 'full'); b.title = label; b.setAttribute('aria-label', label);
      if (on) document.documentElement.requestFullscreen().catch(() => {}); // refused: it still fills the window
      else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      draw(true);
    }
    const onFs = () => { if (!document.fullscreenElement) setFull(false); };
    document.addEventListener('fullscreenchange', onFs);

    const ro = new ResizeObserver(() => { clearTimeout(timer); timer = setTimeout(() => draw(), 80); });
    ro.observe(root);

    function key(e) {
      if (!root.getClientRects().length) return;
      if (e.key === 'Escape' && full) setFull(false);
      else if (['ArrowRight', 'PageDown'].includes(e.key)) act('next');
      else if (['ArrowLeft', 'PageUp'].includes(e.key)) act('prev');
      else return;
      e.preventDefault();
    }
    function destroy() {
      if (full) setFull(false);
      gone = true; clearTimeout(timer); ro.disconnect();
      document.removeEventListener('fullscreenchange', onFs);
      if (task) task.cancel();
      if (loading) loading.destroy();
      if (current === view) current = null;
    }

    try {
      const pdfjs = await lib();
      if (gone) return;
      loading = pdfjs.getDocument({ url, cMapUrl: PDFJS + 'cmaps/', cMapPacked: true, standardFontDataUrl: PDFJS + 'standard_fonts/' });
      doc = await loading.promise;
      if (!gone) await draw(true);
    } catch (err) {
      if (gone) return;
      console.error('PDF viewer failed, using the built-in one:', err);
      clear(container);
      const embed = document.createElement('embed');
      embed.type = 'application/pdf'; embed.src = url;
      container.appendChild(embed);
    }
  }

  // Arrow and Page Up/Down keys turn pages (Bluetooth page turners send these too).
  document.addEventListener('keydown', e => {
    const t = e.target;
    if (!current || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)))) return;
    current.key(e);
  });

  window.PdfViewer = { show, clear };
})();
