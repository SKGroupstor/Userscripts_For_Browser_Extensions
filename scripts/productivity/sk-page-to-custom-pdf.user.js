// ==UserScript==
// @name         SK Page to Custom PDF
// @namespace    skgroups
// @version      1.2
// @description  Make a custom PDF of any web page: click parts of the page to remove them, keep only one section, edit text, add page breaks and a title/notes block, choose paper size, then save as PDF. Everything is previewed on the live page before you finish.
// @match        *://*/*
// @noframes
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_setClipboard
// @grant        unsafeWindow
// @updateURL    https://raw.githubusercontent.com/SKGroupstor/Userscripts_For_Browser_Extensions/main/scripts/productivity/sk-page-to-custom-pdf.user.js
// @downloadURL  https://raw.githubusercontent.com/SKGroupstor/Userscripts_For_Browser_Extensions/main/scripts/productivity/sk-page-to-custom-pdf.user.js
// ==/UserScript==

// GOOGLE SHEET: "Google Sheet (S)" turns the page (or only the parts you selected) into a spreadsheet. Tables become rows and columns.
//   It copies the data and opens a new blank Google Sheet; click cell A1 and press Ctrl+V. "CSV (C)" downloads a .csv file instead.
//   If nothing in the selection is a table, each line of the selected text becomes a row (columns split on tabs or 2+ spaces).
// SHORTCUTS: S = Google Sheet, C = CSV, R or Delete = remove, K = keep only, + = bigger, - = smaller, E = edit text, B = page break, U or Ctrl+Z = undo, Esc = deselect/close.
//            Hold Ctrl (Cmd on Mac) while clicking to select several parts at once.
// HOW IT WORKS
//  1. On any page, tap the bright green "PDF IT" button (bottom-left), or press Alt+Shift+E, or use the userscript menu item "Custom PDF".
//  2. A toolbar appears. Click anything on the page to select it (blue outline). Then use the toolbar:
//       Remove        hides the selected part (Delete key does the same)
//       Keep only     hides everything on the page except the selected part
//       Bigger/Smaller  select the parent / go back to the smaller part (Arrow Up / Arrow Down)
//       Edit text     lets you type in the selected part
//       Page break    starts a new page before the selected part (click again to undo)
//       Undo / Reset  step back, or put the whole page back as it was
//  3. "Options" sets paper size, orientation, margins, zoom, black & white, hide images, remove backgrounds,
//     hide floating chat boxes/banners, an optional title + notes block, and a footer with the address and page numbers.
//  4. "Create PDF" opens the print dialog. Choose "Save as PDF" as the destination.
//     In the dialog, untick "Headers and footers" if you use the footer option here, and tick "Background graphics" to keep colours.
// Nothing leaves your browser. The page itself is not changed on the website, only what you see and print.

(function () {
  'use strict';
  if (window.top !== window.self) return;

  const W = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const KEY = 'sk_custom_pdf_opts';
  const FAB_BG = 'linear-gradient(135deg,#d4ff00,#30e04a)'; // bright yellow-green
  const DEFAULTS = {
    paper: 'letter', orient: 'portrait', margin: 12, zoom: 100,
    hideImages: false, gray: false, noBg: false, hideFixed: true, avoidSplit: true,
    header: false, footer: false, bar: 'top'
  };

  const store = {
    get(k, d) {
      try {
        const raw = typeof GM_getValue === 'function' ? GM_getValue(k) : localStorage.getItem(k);
        return raw == null ? d : JSON.parse(raw);
      } catch (e) { return d; }
    },
    set(k, v) {
      try {
        const s = JSON.stringify(v);
        if (typeof GM_setValue === 'function') GM_setValue(k, s); else localStorage.setItem(k, s);
      } catch (e) { /* ignore */ }
    }
  };

  const opts = Object.assign({}, DEFAULTS, store.get(KEY, {}));
  const saveOpts = () => store.set(KEY, opts);
  // page-specific, not saved
  const page = { title: '', notes: '' };

  let active = false;
  let selected = null;
  let sel = [];            // all selected elements (Ctrl/Cmd+click adds more)
  let selStack = [];       // previous selections, for "Smaller"
  let hoverEl = null;
  const undoStack = [];
  let bar = null, optPanel = null, selBoxes = [], hoverBox = null, styleEl = null, fab = null, titleBlock = null, selLabel = null, info = null;
  let origTitle = '';

  const NLC = String.fromCharCode(10), TABC = String.fromCharCode(9);
  const TABRE = new RegExp('[' + TABC + ']| {2,}');
  const WSRE = new RegExp('[' + String.fromCharCode(32, 9, 10, 13) + ']+', 'g');
  const clean = s => String(s == null ? '' : s).replace(WSRE, ' ').trim();
  function mk(tag, css, text) {
    const e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (text != null) e.textContent = text;
    return e;
  }
  const isUI = el => !!(el && el.closest && el.closest('[data-skpdf-ui]'));
  const isSkWidget = el => !!(el && el.closest && el.closest('[data-sk]'));
  const NEVER = /^(HTML|BODY|HEAD|SCRIPT|STYLE|LINK|META|NOSCRIPT|TEMPLATE|TITLE)$/;
  const pickable = el => el && el.nodeType === 1 && !NEVER.test(el.tagName) && !isUI(el) && !(el.hasAttribute && el.hasAttribute('data-skpdf-title'));

  function label(el) {
    let t = el.tagName.toLowerCase();
    if (el.id) t += '#' + el.id;
    else if (typeof el.className === 'string' && clean(el.className)) t += '.' + clean(el.className).split(' ')[0];
    return t.slice(0, 40);
  }

  // ---------- CSS (live look + print rules) ----------
  const PAPER = { letter: 'letter', legal: 'legal', tabloid: 'ledger', a3: 'A3', a4: 'A4', a5: 'A5' };
  const BADRE = new RegExp('["' + String.fromCharCode(92, 92, 10, 13) + ']', 'g');
  const cssStr = s => String(s).replace(BADRE, ' ');

  function buildCss() {
    const mm = Math.max(0, Math.min(60, Number(opts.margin) || 0));
    const bottom = opts.footer ? Math.max(mm, 14) : mm;
    const zoom = Math.max(20, Math.min(300, Number(opts.zoom) || 100)) / 100;
    const live = [
      '[data-skpdf-hide]{display:none !important}',
      '[data-skpdf-fixed]{display:none !important}',
      '[data-skpdf-sticky]{position:static !important}',
      '[data-skpdf-edit]{outline:1px dashed #af52de !important;outline-offset:2px}',
      '@media screen{[data-skpdf-break]{box-shadow:0 -3px 0 0 #e5383b !important}}'
    ];
    if (opts.hideImages) live.push('html.skpdf-on img,html.skpdf-on picture,html.skpdf-on svg:not([data-skpdf-ui] svg),html.skpdf-on video,html.skpdf-on canvas,html.skpdf-on iframe{display:none !important}');
    if (opts.gray) live.push('html.skpdf-on body{filter:grayscale(1) !important}');
    if (opts.noBg) live.push('html.skpdf-on body,html.skpdf-on body *{background:none !important;background-color:transparent !important;box-shadow:none !important;text-shadow:none !important}');
    const url = cssStr(location.href.split('#')[0]);
    const date = cssStr(new Date().toLocaleDateString('en-CA'));
    const footer = opts.footer
      ? '@bottom-left{content:"' + url + '   ' + date + '";font:8px sans-serif;color:#555}@bottom-right{content:"Page " counter(page) " of " counter(pages);font:8px sans-serif;color:#555}'
      : '';
    const print = [
      '@page{size:' + (PAPER[opts.paper] || 'letter') + ' ' + (opts.orient === 'landscape' ? 'landscape' : 'portrait') + ';margin:' + mm + 'mm ' + mm + 'mm ' + bottom + 'mm ' + mm + 'mm;' + footer + '}',
      '@media print{',
      '[data-skpdf-ui],[data-sk]{display:none !important}',
      'html,body{height:auto !important;overflow:visible !important}',
      'body{zoom:' + zoom + ' !important}',
      opts.noBg ? '' : '*{-webkit-print-color-adjust:exact;print-color-adjust:exact}',
      '[data-skpdf-break]{break-before:page !important;page-break-before:always !important}',
      opts.avoidSplit ? 'img,picture,figure,tr,li,pre,blockquote,svg{break-inside:avoid;page-break-inside:avoid}' : '',
      '}'
    ];
    const NL = String.fromCharCode(10);
    return live.join(NL) + NL + print.join(NL);
  }
  function applyCss() { if (styleEl) styleEl.textContent = buildCss(); }

  // ---------- fixed / sticky handling ----------
  function markFloating() {
    clearFloating();
    if (!opts.hideFixed) return;
    const vw = window.innerWidth, vh = window.innerHeight;
    document.querySelectorAll('body *').forEach(el => {
      if (isUI(el) || isSkWidget(el) || el.hasAttribute('data-skpdf-title')) return;
      const cs = getComputedStyle(el);
      if (cs.position === 'sticky') { el.setAttribute('data-skpdf-sticky', '1'); return; }
      if (cs.position !== 'fixed') return;
      const r = el.getBoundingClientRect();
      const big = r.width >= vw * 0.9 && r.height >= vh * 0.7; // app shell / full-page container: leave alone
      if (!big) el.setAttribute('data-skpdf-fixed', '1');
    });
  }
  function clearFloating() {
    document.querySelectorAll('[data-skpdf-fixed],[data-skpdf-sticky]').forEach(el => { el.removeAttribute('data-skpdf-fixed'); el.removeAttribute('data-skpdf-sticky'); });
  }

  // ---------- title / notes block ----------
  function updateTitleBlock() {
    const want = opts.header && (clean(page.title) || clean(page.notes));
    if (!want) { if (titleBlock) { titleBlock.remove(); titleBlock = null; } return; }
    if (!titleBlock) {
      titleBlock = mk('div', 'margin:0 0 14px 0;padding:0 0 8px 0;border-bottom:2px solid #333;color:#111;font:14px/1.45 -apple-system,Segoe UI,Arial,sans-serif;background:#fff;position:relative;z-index:auto');
      titleBlock.setAttribute('data-skpdf-title', '1');
      document.body.insertBefore(titleBlock, document.body.firstChild);
    }
    titleBlock.textContent = '';
    if (clean(page.title)) titleBlock.appendChild(mk('div', 'font-size:22px;font-weight:700;margin:0 0 4px 0', page.title));
    if (clean(page.notes)) titleBlock.appendChild(mk('div', 'white-space:pre-wrap;font-size:13px', page.notes));
  }

  // ---------- selection + overlays ----------
  function place(box, el) {
    if (!box) return;
    if (!el || !el.isConnected) { box.style.display = 'none'; return; }
    const r = el.getBoundingClientRect();
    box.style.display = 'block';
    box.style.left = r.left + 'px'; box.style.top = r.top + 'px';
    box.style.width = Math.max(r.width, 2) + 'px'; box.style.height = Math.max(r.height, 2) + 'px';
  }
  function makeSelBox() {
    const b = mk('div', 'position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #0a84ff;background:rgba(10,132,255,.12);box-sizing:border-box;display:none');
    b.setAttribute('data-skpdf-ui', '1');
    document.documentElement.appendChild(b);
    return b;
  }
  function refreshBoxes() {
    if (active) {
      while (selBoxes.length < sel.length) selBoxes.push(makeSelBox());
      while (selBoxes.length > sel.length) selBoxes.pop().remove();
      sel.forEach((el, i) => place(selBoxes[i], el));
    }
    place(hoverBox, hoverEl && sel.indexOf(hoverEl) < 0 ? hoverEl : null);
    if (selLabel) selLabel.textContent = sel.length > 1 ? sel.length + ' parts selected (Ctrl+click adds or removes)' : selected ? 'Selected: ' + label(selected) : 'Click a part of the page. Hold Ctrl and click to select several.';
    updateButtons();
  }
  let raf = 0;
  const schedule = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; refreshBoxes(); }); };

  function setSel(list) {
    sel = list;
    selected = sel.length ? sel[sel.length - 1] : null;
  }
  function select(el, add) {
    if (!el || !pickable(el)) {
      if (!add) setSel([]);
    } else if (add) {
      const i = sel.indexOf(el);
      setSel(i >= 0 ? sel.filter(x => x !== el) : sel.concat([el]));
    } else {
      setSel([el]);
    }
    selStack = [];
    refreshBoxes();
  }
  function bigger() {
    if (!sel.length) return;
    const next = [];
    sel.forEach(e => {
      let p = e.parentElement;
      while (p && !pickable(p)) { if (p === document.body || p === document.documentElement) { p = null; break; } p = p.parentElement; }
      const t = p || e;
      if (next.indexOf(t) < 0) next.push(t);
    });
    if (next.length === sel.length && next.every((x, i) => x === sel[i])) return;
    selStack.push(sel);
    setSel(next);
    refreshBoxes();
  }
  function smaller() {
    if (!selStack.length) return;
    setSel(selStack.pop());
    refreshBoxes();
  }

  // ---------- actions (each pushes an undo step) ----------
  function hideEl(el) {
    if (!el || el.hasAttribute('data-skpdf-hide')) return null;
    el.setAttribute('data-skpdf-hide', '1');
    return () => el.removeAttribute('data-skpdf-hide');
  }
  function doRemove() {
    if (!sel.length) return;
    const undos = sel.map(hideEl).filter(Boolean);
    if (undos.length) undoStack.push(() => undos.forEach(u => u()));
    select(null);
  }
  function doKeepOnly() {
    if (!sel.length) return;
    const keeps = new Set();
    sel.forEach(e => { let n = e; while (n && n !== document.documentElement) { keeps.add(n); n = n.parentElement; } });
    const undos = [];
    keeps.forEach(n => {
      if (n === document.body || !n.parentElement) return;
      Array.prototype.forEach.call(n.parentElement.children, sib => {
        if (keeps.has(sib) || !pickable(sib) || sib.hasAttribute('data-skpdf-hide')) return;
        const u = hideEl(sib);
        if (u) undos.push(u);
      });
    });
    if (undos.length) undoStack.push(() => undos.forEach(u => u()));
    refreshBoxes();
  }
  function doEdit() {
    if (!selected || selected.hasAttribute('data-skpdf-edit')) return;
    const el = selected, prev = el.innerHTML, prevCE = el.getAttribute('contenteditable');
    el.setAttribute('contenteditable', 'true');
    el.setAttribute('data-skpdf-edit', '1');
    el.focus();
    undoStack.push(() => {
      el.innerHTML = prev;
      el.removeAttribute('data-skpdf-edit');
      if (prevCE == null) el.removeAttribute('contenteditable'); else el.setAttribute('contenteditable', prevCE);
    });
    refreshBoxes();
  }
  function doBreak() {
    if (!sel.length) return;
    const list = sel.slice();
    const allHave = list.every(e => e.hasAttribute('data-skpdf-break'));
    const before = list.map(e => e.hasAttribute('data-skpdf-break'));
    list.forEach(e => { if (allHave) e.removeAttribute('data-skpdf-break'); else e.setAttribute('data-skpdf-break', '1'); });
    undoStack.push(() => list.forEach((e, i) => { if (before[i]) e.setAttribute('data-skpdf-break', '1'); else e.removeAttribute('data-skpdf-break'); }));
    refreshBoxes();
  }
  function doUndo() {
    const u = undoStack.pop();
    if (u) u();
    refreshBoxes();
  }
  function doReset() {
    while (undoStack.length) undoStack.pop()();
    document.querySelectorAll('[data-skpdf-hide],[data-skpdf-break]').forEach(el => { el.removeAttribute('data-skpdf-hide'); el.removeAttribute('data-skpdf-break'); });
    select(null);
  }

  // ---------- spreadsheet export ----------
  const rawText = c => (typeof c.innerText === 'string' && c.innerText ? c.innerText : (c.textContent || ''));
  const cellText = c => clean(rawText(c));
  const ourHidden = el => !!(el.closest && el.closest('[data-skpdf-hide],[data-skpdf-fixed],[data-skpdf-ui]'));
  function tableRows(t) {
    const rows = [];
    Array.prototype.forEach.call(t.querySelectorAll('tr'), tr => {
      if (tr.closest('table') !== t || ourHidden(tr)) return;
      const row = [];
      Array.prototype.forEach.call(tr.children, c => {
        if (!/^(TD|TH)$/.test(c.tagName) || ourHidden(c)) return;
        row.push(cellText(c));
        const span = Math.min(parseInt(c.getAttribute('colspan'), 10) || 1, 50);
        for (let i = 1; i < span; i++) row.push('');
      });
      if (row.some(x => x !== '')) rows.push(row);
    });
    return rows;
  }
  function collectData() {
    const roots = sel.length ? sel : [document.body];
    let tables = [];
    roots.forEach(r => {
      if (r.tagName === 'TABLE') tables.push(r);
      Array.prototype.forEach.call(r.querySelectorAll('table'), t => tables.push(t));
    });
    tables = tables.filter((t, i) => tables.indexOf(t) === i && !ourHidden(t) && !tables.some(o => o !== t && o.contains(t)));
    let out = [];
    let used = 0;
    tables.forEach(t => {
      const rows = tableRows(t);
      if (!rows.length) return;
      if (out.length) out.push([]);
      out = out.concat(rows);
      used++;
    });
    if (out.length) return { rows: out, kind: 'table', n: used };
    if (sel.length) {
      sel.forEach(r => {
        rawText(r).split(NLC).forEach(line => {
          const l = line.trim();
          if (l) out.push(l.split(TABRE).map(x => x.trim()));
        });
      });
      if (out.length) return { rows: out, kind: 'text', n: 0 };
    }
    return null;
  }
  const qTsv = v => (v.indexOf('"') >= 0 || v.indexOf(TABC) >= 0 || v.indexOf(NLC) >= 0) ? '"' + v.split('"').join('""') + '"' : v;
  const qCsv = v => (v.indexOf('"') >= 0 || v.indexOf(',') >= 0 || v.indexOf(NLC) >= 0) ? '"' + v.split('"').join('""') + '"' : v;
  const toTSV = rows => rows.map(r => r.map(qTsv).join(TABC)).join(NLC);
  const toCSV = rows => rows.map(r => r.map(qCsv).join(',')).join(NLC);
  function say(msg, bad) {
    if (!info) return;
    info.style.color = bad ? '#ff9f0a' : '#34c759';
    info.textContent = msg;
  }
  function copyText(text) {
    let ok = false;
    try { if (typeof GM_setClipboard === 'function') { GM_setClipboard(text); ok = true; } } catch (e) { /* try next */ }
    if (!ok) {
      try {
        const ta = mk('textarea', 'position:fixed;left:-9999px;top:0');
        ta.setAttribute('data-skpdf-ui', '1');
        ta.value = text;
        document.documentElement.appendChild(ta);
        ta.select();
        ok = !!document.execCommand('copy');
        ta.remove();
      } catch (e) { /* try next */ }
    }
    if (!ok && navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).catch(() => {}); ok = true; }
    return ok;
  }
  function toSheet() {
    const d = collectData();
    if (!d) { say('Nothing to export. Select a table or some text first (or open a page that has a table).', true); return; }
    select(null);
    const copied = copyText(toTSV(d.rows));
    if (!copied) { say('Could not copy to the clipboard. Use CSV (C) instead.', true); return; }
    say('Copied ' + d.rows.length + ' rows' + (d.kind === 'table' ? ' from ' + d.n + ' table' + (d.n === 1 ? '' : 's') : '') + '. A new Google Sheet is opening: click cell A1 and press Ctrl+V.');
    try { W.open('https://sheets.new', '_blank'); } catch (e) { say('Copied. Open sheets.new yourself, click A1 and press Ctrl+V.', true); }
  }
  function toCsvFile() {
    const d = collectData();
    if (!d) { say('Nothing to export. Select a table or some text first (or open a page that has a table).', true); return; }
    const name = (clean(page.title || document.title).slice(0, 60).replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '') || 'page') + '.csv';
    const blob = new Blob([String.fromCharCode(0xFEFF) + toCSV(d.rows)], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.setAttribute('data-skpdf-ui', '1');
    document.documentElement.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    say('Downloaded ' + name + ' (' + d.rows.length + ' rows). Open it in Excel or import it into Google Sheets.');
  }

  // ---------- finish ----------
  function finish() {
    select(null); hoverEl = null; refreshBoxes();
    markFloating();
    updateTitleBlock();
    // editing outlines/caret off before printing
    document.querySelectorAll('[data-skpdf-edit]').forEach(el => { el.removeAttribute('contenteditable'); el.removeAttribute('data-skpdf-edit'); });
    applyCss();
    const t = clean(page.title) || origTitle;
    const prev = document.title;
    document.title = t;
    const restore = () => { document.title = prev; window.removeEventListener('afterprint', restore); };
    window.addEventListener('afterprint', restore);
    say('Print dialog opened. Choose "Save as PDF". You can keep editing and create it again.');
    setTimeout(() => { try { W.print(); } catch (e) { say('Couldn’t open the print dialog: ' + e.message, true); } }, 200);
  }

  // ---------- events while editing ----------
  const inEditable = el => !!(el && el.closest && el.closest('[contenteditable="true"]'));
  const SWALLOW = ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'dblclick', 'contextmenu', 'auxclick'];
  function swallow(e) {
    const t = e.target;
    if (isUI(t) || inEditable(t) || isSkWidget(t)) return;
    e.stopPropagation();
  }
  function onClick(e) {
    const t = e.target;
    if (isUI(t) || isSkWidget(t)) return;
    if (inEditable(t)) return; // typing / placing the caret
    e.preventDefault();
    e.stopPropagation();
    if (pickable(t)) select(t, e.ctrlKey || e.metaKey);
  }
  function onMove(e) {
    const t = e.target;
    if (isUI(t) || isSkWidget(t) || !pickable(t)) { if (hoverEl) { hoverEl = null; schedule(); } return; }
    if (t !== hoverEl) { hoverEl = t; schedule(); }
  }
  function onKey(e) {
    if (!active) return;
    const typing = inEditable(document.activeElement) || /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || '');
    if (e.key === 'Escape') { e.preventDefault(); if (sel.length) select(null); else exit(); return; }
    if (typing) return;
    const mod = e.ctrlKey || e.metaKey || e.altKey;
    if (mod) {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'z' || e.key === 'Z')) { e.preventDefault(); doUndo(); }
      return;
    }
    const k = e.key;
    if (k === 'r' || k === 'R' || k === 'Delete' || k === 'Backspace') { if (sel.length) { e.preventDefault(); doRemove(); } }
    else if (k === 'k' || k === 'K') { if (sel.length) { e.preventDefault(); doKeepOnly(); } }
    else if (k === '+' || k === '=' || k === 'ArrowUp') { if (sel.length) { e.preventDefault(); bigger(); } }
    else if (k === '-' || k === '_' || k === 'ArrowDown') { if (selStack.length) { e.preventDefault(); smaller(); } }
    else if (k === 'e' || k === 'E') { if (selected) { e.preventDefault(); doEdit(); } }
    else if (k === 'b' || k === 'B') { if (sel.length) { e.preventDefault(); doBreak(); } }
    else if (k === 'u' || k === 'U') { e.preventDefault(); doUndo(); }
    else if (k === 's' || k === 'S') { e.preventDefault(); toSheet(); }
    else if (k === 'c' || k === 'C') { e.preventDefault(); toCsvFile(); }
  }

  // ---------- UI ----------
  let btns = {};
  function tbtn(name, text, fn, bg) {
    const b = mk('button', 'padding:6px 10px;margin:2px;border:none;border-radius:6px;background:' + (bg || '#2c2c2e') + ';color:#fff;font:600 12px -apple-system,Segoe UI,Arial,sans-serif;cursor:pointer;white-space:nowrap', text);
    b.type = 'button';
    b.onclick = fn;
    btns[name] = b;
    return b;
  }
  function updateButtons() {
    ['remove', 'keep', 'bigger', 'smaller', 'edit', 'brk'].forEach(k => {
      const b = btns[k]; if (!b) return;
      const on = k === 'smaller' ? selStack.length > 0 : k === 'edit' ? !!selected : sel.length > 0;
      b.disabled = !on; b.style.opacity = on ? '1' : '.4';
    });
    if (btns.undo) { btns.undo.disabled = !undoStack.length; btns.undo.style.opacity = undoStack.length ? '1' : '.4'; }
    if (btns.brk) btns.brk.textContent = sel.length && sel.every(e => e.hasAttribute('data-skpdf-break')) ? 'Remove break (B)' : 'Page break (B)';
  }

  function buildBar() {
    bar = mk('div', 'position:fixed;left:50%;transform:translateX(-50%);max-width:calc(100vw - 16px);z-index:2147483647;background:#111;color:#fff;border-radius:12px;padding:6px 8px;font:12px/1.4 -apple-system,Segoe UI,Arial,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.5);display:none;text-align:center');
    bar.setAttribute('data-skpdf-ui', '1');
    selLabel = mk('div', 'color:#aaa;margin:2px 4px 4px;font-size:11px;word-break:break-all');
    info = mk('div', 'color:#34c759;font-size:11px;margin:2px 4px;min-height:0');
    const row = mk('div');
    row.append(
      tbtn('remove', 'Remove (R)', doRemove, '#ff3b30'),
      tbtn('keep', 'Keep only (K)', doKeepOnly, '#ff9500'),
      tbtn('bigger', 'Bigger (+)', bigger),
      tbtn('smaller', 'Smaller (-)', smaller),
      tbtn('edit', 'Edit text (E)', doEdit),
      tbtn('brk', 'Page break (B)', doBreak),
      tbtn('undo', 'Undo (U)', doUndo),
      tbtn('reset', 'Reset', () => { if (confirm('Put the whole page back as it was?')) doReset(); }),
      tbtn('opts', 'Options', toggleOpts, '#5856d6'),
      tbtn('move', '⇅', () => { opts.bar = opts.bar === 'top' ? 'bottom' : 'top'; saveOpts(); placeBar(); }),
      tbtn('sheet', 'Google Sheet (S)', toSheet, '#0f9d58'),
      tbtn('csv', 'CSV (C)', toCsvFile, '#188038'),
      tbtn('make', 'Create PDF', finish, '#34c759'),
      tbtn('close', 'Close', exit, '#636366')
    );
    bar.append(selLabel, row, info);
    document.documentElement.appendChild(bar);
    placeBar();
  }
  function placeBar() {
    if (!bar) return;
    bar.style.top = opts.bar === 'top' ? '8px' : 'auto';
    bar.style.bottom = opts.bar === 'top' ? 'auto' : '8px';
    if (optPanel) placeOpts();
  }

  function field(labelText, input) {
    const w = mk('label', 'display:block;margin:6px 0 2px;font-size:11px;color:#aaa', labelText);
    w.appendChild(input);
    return w;
  }
  const inCss = 'display:block;width:100%;box-sizing:border-box;margin-top:2px;padding:6px;border-radius:6px;border:none;font-size:13px;background:#fff;color:#111';
  function select_(vals, cur, on) {
    const s = document.createElement('select'); s.style.cssText = inCss;
    vals.forEach(v => { const o = document.createElement('option'); o.value = v[0]; o.textContent = v[1]; s.appendChild(o); });
    s.value = cur; s.onchange = () => on(s.value);
    return s;
  }
  function check(text, key, after) {
    const l = mk('label', 'display:block;font-size:12px;color:#ddd;margin-top:5px');
    const c = mk('input'); c.type = 'checkbox'; c.checked = !!opts[key];
    c.onchange = () => { opts[key] = c.checked; saveOpts(); applyCss(); if (after) after(); };
    l.append(c, document.createTextNode(' ' + text));
    return l;
  }

  function buildOpts() {
    optPanel = mk('div', 'position:fixed;left:50%;transform:translateX(-50%);width:min(380px,calc(100vw - 16px));max-height:70vh;overflow-y:auto;box-sizing:border-box;z-index:2147483647;background:#111;color:#fff;border-radius:12px;padding:10px 12px;font:13px/1.4 -apple-system,Segoe UI,Arial,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.5);display:none');
    optPanel.setAttribute('data-skpdf-ui', '1');
    optPanel.appendChild(mk('div', 'font-weight:700;margin-bottom:4px', 'PDF options'));

    const two = mk('div', 'display:flex;gap:8px');
    const a = mk('div', 'flex:1'), b = mk('div', 'flex:1');
    a.appendChild(field('Paper', select_([['letter', 'Letter'], ['legal', 'Legal'], ['tabloid', 'Tabloid 11x17'], ['a4', 'A4'], ['a3', 'A3'], ['a5', 'A5']], opts.paper, v => { opts.paper = v; saveOpts(); applyCss(); })));
    b.appendChild(field('Orientation', select_([['portrait', 'Portrait'], ['landscape', 'Landscape']], opts.orient, v => { opts.orient = v; saveOpts(); applyCss(); })));
    two.append(a, b);
    optPanel.appendChild(two);

    const two2 = mk('div', 'display:flex;gap:8px');
    const c1 = mk('div', 'flex:1'), c2 = mk('div', 'flex:1');
    const mIn = mk('input', inCss); mIn.type = 'number'; mIn.min = 0; mIn.max = 60; mIn.value = opts.margin;
    mIn.oninput = () => { opts.margin = Number(mIn.value) || 0; saveOpts(); applyCss(); };
    const zIn = mk('input', inCss); zIn.type = 'number'; zIn.min = 20; zIn.max = 300; zIn.value = opts.zoom;
    zIn.oninput = () => { opts.zoom = Number(zIn.value) || 100; saveOpts(); applyCss(); };
    c1.appendChild(field('Margin (mm)', mIn)); c2.appendChild(field('Content zoom (%)', zIn));
    two2.append(c1, c2);
    optPanel.appendChild(two2);

    optPanel.append(
      check('Black and white', 'gray'),
      check('Hide images', 'hideImages'),
      check('Remove backgrounds and shadows (saves ink)', 'noBg'),
      check('Hide floating items (chat boxes, banners, sticky headers)', 'hideFixed', markFloating),
      check('Avoid splitting images and table rows across pages', 'avoidSplit'),
      check('Footer: address, date and page numbers', 'footer'),
      check('Title and notes block at the top', 'header', () => { syncHeaderInputs(); updateTitleBlock(); })
    );

    const tIn = mk('input', inCss); tIn.value = page.title; tIn.placeholder = 'Title (also the PDF file name)';
    tIn.oninput = () => { page.title = tIn.value; updateTitleBlock(); };
    const nIn = mk('textarea', inCss + ';height:60px'); nIn.value = page.notes; nIn.placeholder = 'Notes (optional)';
    nIn.oninput = () => { page.notes = nIn.value; updateTitleBlock(); };
    const hdr = mk('div');
    hdr.setAttribute('data-hdr', '1');
    hdr.append(field('Title', tIn), field('Notes', nIn));
    optPanel.appendChild(hdr);
    optPanel.appendChild(mk('div', 'font-size:11px;color:#8e8e93;margin-top:8px', 'Tip: if a site switches to a mobile layout when printing, set Content zoom to 70-80 so more fits across the page. In the print dialog, tick "Background graphics" to keep colours.'));
    const done = mk('button', 'margin-top:8px;padding:7px 12px;border:none;border-radius:6px;background:#0a84ff;color:#fff;font:600 12px sans-serif;cursor:pointer', 'Done');
    done.type = 'button'; done.onclick = toggleOpts;
    optPanel.appendChild(done);
    document.documentElement.appendChild(optPanel);
    syncHeaderInputs();
  }
  function syncHeaderInputs() {
    if (!optPanel) return;
    const h = optPanel.querySelector('[data-hdr]');
    if (h) h.style.display = opts.header ? 'block' : 'none';
  }
  function placeOpts() {
    const barRect = bar.getBoundingClientRect();
    if (opts.bar === 'top') { optPanel.style.top = (barRect.bottom + 6) + 'px'; optPanel.style.bottom = 'auto'; }
    else { optPanel.style.bottom = (window.innerHeight - barRect.top + 6) + 'px'; optPanel.style.top = 'auto'; }
  }
  function toggleOpts() {
    if (!optPanel) buildOpts();
    const show = optPanel.style.display === 'none';
    optPanel.style.display = show ? 'block' : 'none';
    if (show) placeOpts();
  }

  function enter() {
    if (active) return;
    active = true;
    origTitle = document.title;
    // close other SK panels so nothing overlaps the page we are editing
    document.querySelectorAll('[data-sk]').forEach(el => { if (el.tagName !== 'BUTTON' && el.querySelector('button')) el.style.display = 'none'; });
    document.documentElement.classList.add('skpdf-on');
    styleEl = document.createElement('style');
    styleEl.setAttribute('data-skpdf-ui', '1');
    document.head.appendChild(styleEl);
    applyCss();
    hoverBox = mk('div', 'position:fixed;pointer-events:none;z-index:2147483645;border:1px dashed #0a84ff;box-sizing:border-box;display:none');
    hoverBox.setAttribute('data-skpdf-ui', '1');
    document.documentElement.append(hoverBox);
    if (!bar) buildBar();
    bar.style.display = 'block';
    info.textContent = '';
    markFloating();
    updateTitleBlock();
    document.addEventListener('click', onClick, true);
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('keydown', onKey, true);
    SWALLOW.forEach(n => document.addEventListener(n, swallow, true));
    window.addEventListener('scroll', schedule, true);
    window.addEventListener('resize', schedule);
    if (fab) { fab.textContent = 'EXIT'; fab.style.background = '#ffd60a'; }
    refreshBoxes();
  }

  function exit() {
    if (!active) return;
    active = false;
    select(null); hoverEl = null;
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('keydown', onKey, true);
    SWALLOW.forEach(n => document.removeEventListener(n, swallow, true));
    window.removeEventListener('scroll', schedule, true);
    window.removeEventListener('resize', schedule);
    // put the page back as it was
    while (undoStack.length) undoStack.pop()();
    document.querySelectorAll('[data-skpdf-hide],[data-skpdf-break],[data-skpdf-edit]').forEach(el => {
      el.removeAttribute('data-skpdf-hide'); el.removeAttribute('data-skpdf-break');
      if (el.hasAttribute('data-skpdf-edit')) { el.removeAttribute('data-skpdf-edit'); el.removeAttribute('contenteditable'); }
    });
    clearFloating();
    if (titleBlock) { titleBlock.remove(); titleBlock = null; }
    selBoxes.forEach(b => b.remove());
    selBoxes = [];
    [hoverBox, styleEl].forEach(e => e && e.remove());
    hoverBox = styleEl = null;
    if (bar) bar.style.display = 'none';
    if (optPanel) optPanel.style.display = 'none';
    document.documentElement.classList.remove('skpdf-on');
    if (fab) { fab.textContent = 'PDF IT'; fab.style.background = FAB_BG; }
  }

  function toggle() { if (active) exit(); else enter(); }

  // ---------- launcher ----------
  const slot = (W.__skFab = (W.__skFab || 0) + 1);
  fab = mk('button', 'position:fixed;left:12px;bottom:' + (12 + 50 * (slot - 1)) + 'px;z-index:2147483647;height:42px;padding:0 14px;border-radius:21px;border:none;background:' + FAB_BG + ';color:#111;font:800 13px/1 -apple-system,Segoe UI,Arial,sans-serif;letter-spacing:.5px;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.45)', 'PDF IT');
  fab.setAttribute('data-sk', '1');
  fab.title = 'Build a custom PDF of this page: remove parts, edit, then save (Alt+Shift+E)';
  fab.onclick = toggle;
  document.documentElement.appendChild(fab);

  if (typeof GM_registerMenuCommand === 'function') GM_registerMenuCommand('Custom PDF', toggle);
  document.addEventListener('keydown', e => { if (e.altKey && e.shiftKey && (e.key === 'E' || e.key === 'e')) { e.preventDefault(); toggle(); } });

  // exposed for tests
  W.__skCustomPdf = { enter, exit, select, doRemove, doKeepOnly, doBreak, doEdit, doUndo, doReset, bigger, smaller, finish, opts, page, buildCss, collectData, toTSV, toCSV, get selected() { return selected; }, get count() { return sel.length; } };
})();
