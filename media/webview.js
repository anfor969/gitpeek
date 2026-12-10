/* gitpeek webview: dumb renderer. State comes from the extension host. */
(function () {
  const vscode = acquireVsCodeApi();
  const saved = vscode.getState() || {};

  /** @type {any} */ let S = null;
  let selected = new Set();
  let anchorId = null;
  let focusId = null;
  let lastCurrent = null;
  const collapsed = new Set(saved.collapsed || []);

  const app = document.getElementById('app');
  const headerEl = el('div', 'header');
  const listEl = el('div', 'list');
  listEl.tabIndex = 0;
  listEl.setAttribute('role', 'tree');
  const listWrap = el('div', 'list-wrap');
  const sb = el('div', 'sb');
  const thumb = el('div', 'sb-thumb');
  sb.append(thumb);
  listWrap.append(listEl, sb);
  app.append(headerEl, listWrap);

  // Overlay scrollbar (does not take layout space, like the native ones).
  let sbTimer = 0;
  let sbMax = 0;
  let sbThumbH = 0;
  function updateSb() {
    const { scrollHeight, clientHeight, scrollTop } = listEl;
    if (scrollHeight <= clientHeight + 1) { sb.style.display = 'none'; return; }
    sb.style.display = 'block';
    sbThumbH = Math.max(24, (clientHeight * clientHeight) / scrollHeight);
    sbMax = clientHeight - sbThumbH;
    const top = (scrollTop / (scrollHeight - clientHeight)) * sbMax;
    thumb.style.height = sbThumbH + 'px';
    thumb.style.transform = 'translateY(' + top + 'px)';
  }
  listEl.addEventListener('scroll', () => {
    updateSb();
    sb.classList.add('active');
    clearTimeout(sbTimer);
    sbTimer = setTimeout(() => sb.classList.remove('active'), 900);
  });
  new ResizeObserver(updateSb).observe(listEl);
  // Pointer capture keeps delivering move/up events while the cursor is outside the panel.
  thumb.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    thumb.setPointerCapture(e.pointerId);
    const startY = e.clientY;
    const startScroll = listEl.scrollTop;
    const ratio = (listEl.scrollHeight - listEl.clientHeight) / (sbMax || 1);
    sb.classList.add('dragging');
    const move = (ev) => {
      if (ev.buttons === 0) { end(); return; } // button released somewhere we did not see
      listEl.scrollTop = startScroll + (ev.clientY - startY) * ratio;
    };
    const end = () => {
      sb.classList.remove('dragging');
      thumb.removeEventListener('pointermove', move);
      thumb.removeEventListener('pointerup', end);
      thumb.removeEventListener('pointercancel', end);
      thumb.removeEventListener('lostpointercapture', end);
    };
    thumb.addEventListener('pointermove', move);
    thumb.addEventListener('pointerup', end);
    thumb.addEventListener('pointercancel', end);
    thumb.addEventListener('lostpointercapture', end);
  });
  sb.addEventListener('mousedown', (e) => {
    if (e.target !== sb) return;
    const dir = e.offsetY < thumb.getBoundingClientRect().top - sb.getBoundingClientRect().top ? -1 : 1;
    listEl.scrollTop += dir * listEl.clientHeight * 0.9;
  });

  // "Keyboard mode": show hover-only controls on the focused row only after keyboard navigation.
  document.addEventListener('keydown', (e) => {
    if (['ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) listEl.classList.add('kbd');
  }, true);
  document.addEventListener('mousedown', () => listEl.classList.remove('kbd'), true);
  document.addEventListener('mousemove', (e) => {
    if (e.movementX || e.movementY) listEl.classList.remove('kbd');
  });

  // ---------- helpers ----------
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function icon(name, cls) {
    return el('span', 'codicon codicon-' + name + (cls ? ' ' + cls : ''));
  }
  function btn(iconName, title, act, active) {
    const b = el('button', 'btn' + (active ? ' active' : ''));
    b.dataset.tip = title;
    b.setAttribute('aria-label', title);
    b.dataset.act = act;
    b.append(icon(iconName));
    return b;
  }
  const post = (m) => vscode.postMessage(m);
  const persist = () => vscode.setState({ collapsed: [...collapsed] });

  const STATUS_LABEL = { A: 'Added', M: 'Modified', D: 'Deleted', R: 'Renamed', C: 'Copied', T: 'Type changed', U: 'Unmerged' };

  // ---------- custom tooltips (native `title` looks out of place) ----------
  const tipEl = el('div', 'tip');
  document.body.append(tipEl);
  let tipTarget = null;
  let tipTimer = 0;
  function hideTip() {
    clearTimeout(tipTimer);
    tipEl.style.display = 'none';
  }
  function showTip(t) {
    tipEl.textContent = t.dataset.tip;
    tipEl.style.display = 'block';
    const r = t.getBoundingClientRect();
    const w = tipEl.offsetWidth;
    const h = tipEl.offsetHeight;
    // Horizontally follow the cursor (clamped to the panel), vertically sit below/above the element.
    const x = Math.max(4, Math.min(mouseX - 12, window.innerWidth - w - 4));
    let y = r.bottom + 4;
    if (y + h > window.innerHeight - 4) y = Math.max(4, r.top - h - 4);
    tipEl.style.left = x + 'px';
    tipEl.style.top = y + 'px';
  }
  let mouseX = 0;
  document.addEventListener('mousemove', (e) => { mouseX = e.clientX; });
  document.addEventListener('mouseover', (e) => {
    mouseX = e.clientX;
    const t = e.target.closest ? e.target.closest('[data-tip]') : null;
    if (t === tipTarget) return;
    hideTip();
    tipTarget = t;
    if (t) tipTimer = setTimeout(() => showTip(t), 500);
  });
  document.addEventListener('mouseleave', () => { tipTarget = null; hideTip(); });
  for (const ev of ['mousedown', 'keydown', 'wheel', 'contextmenu']) {
    document.addEventListener(ev, () => { tipTarget = null; hideTip(); }, true);
  }

  // ---------- file icons (codicon + color per file kind) ----------
  const CODE = ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'java', 'kt', 'cs', 'go', 'rs', 'c', 'cc', 'cpp', 'h', 'hpp', 'rb', 'php', 'swift', 'vue', 'svelte', 'dart', 'lua', 'scala'];
  const BY_EXT = {
    json: ['json', 'yellow'], jsonc: ['json', 'yellow'],
    md: ['markdown', 'blue'], mdx: ['markdown', 'blue'], txt: ['file-text', 'gray'], log: ['file-text', 'gray'],
    css: ['symbol-color', 'purple'], scss: ['symbol-color', 'purple'], less: ['symbol-color', 'purple'],
    html: ['file-code', 'orange'], htm: ['file-code', 'orange'], xml: ['file-code', 'orange'],
    yml: ['gear', 'gray'], yaml: ['gear', 'gray'], toml: ['gear', 'gray'], ini: ['gear', 'gray'], env: ['gear', 'gray'],
    sql: ['database', 'orange'],
    sh: ['terminal', 'green'], bash: ['terminal', 'green'], ps1: ['terminal', 'green'], bat: ['terminal', 'green'], cmd: ['terminal', 'green'],
    png: ['file-media', 'green'], jpg: ['file-media', 'green'], jpeg: ['file-media', 'green'], gif: ['file-media', 'green'],
    svg: ['file-media', 'green'], webp: ['file-media', 'green'], ico: ['file-media', 'green'], bmp: ['file-media', 'green'],
    pdf: ['file-pdf', 'red'], zip: ['file-zip', 'gray'], gz: ['file-zip', 'gray'], tar: ['file-zip', 'gray'], '7z': ['file-zip', 'gray'],
    lock: ['lock', 'gray'], exe: ['file-binary', 'gray'], dll: ['file-binary', 'gray'], wasm: ['file-binary', 'gray'],
  };
  const BY_NAME = {
    'package.json': ['package', 'green'], 'package-lock.json': ['lock', 'gray'], 'yarn.lock': ['lock', 'gray'], 'pnpm-lock.yaml': ['lock', 'gray'],
    '.gitignore': ['eye-closed', 'gray'], '.gitattributes': ['eye-closed', 'gray'], dockerfile: ['server-environment', 'blue'],
  };
  function fileIcon(name) {
    const lower = name.toLowerCase();
    if (BY_NAME[lower]) return BY_NAME[lower];
    if (/\.(test|spec)\.[a-z0-9]+$/.test(lower)) return ['beaker', 'green'];
    const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.') + 1) : '';
    if (BY_EXT[ext]) return BY_EXT[ext];
    if (CODE.includes(ext)) return ['file-code', 'blue'];
    return ['file', 'gray'];
  }

  // ---------- model access ----------
  function byId(id) { return S.rows.find((r) => r.id === id); }

  function visibleRows() {
    const out = [];
    let hideBelow = Infinity;
    for (const r of S.rows) {
      if (r.depth > hideBelow) continue;
      hideBelow = Infinity;
      out.push(r);
      if (r.type === 'folder' && collapsed.has(r.id)) hideBelow = r.depth;
    }
    return out;
  }

  function filesUnder(row) {
    if (row.type === 'file') return [row];
    const i = S.rows.indexOf(row);
    const out = [];
    for (let j = i + 1; j < S.rows.length && S.rows[j].depth > row.depth; j++) {
      if (S.rows[j].type === 'file') out.push(S.rows[j]);
    }
    return out;
  }

  function pathsOf(rows) {
    const set = new Map();
    for (const r of rows) for (const f of filesUnder(r)) set.set(f.path, f);
    return [...set.values()];
  }

  // ---------- rendering ----------
  function render() {
    tipTarget = null;
    hideTip();
    renderHeader();
    renderList();
    updateSb();
  }

  function renderHeader() {
    headerEl.replaceChildren();
    if (!S.hasSource) {
      headerEl.style.display = 'none';
      return;
    }
    headerEl.style.display = '';
    const h = S.header;
    headerEl.setAttribute('data-vscode-context', JSON.stringify({
      webviewSection: 'gitpeek-source',
      gpHasHash: !!h.hash,
      gpHasBranch: !!h.branch,
      gpCustomBase: !!h.customBase,
      hash: h.hash,
      message: (h.tooltip || h.title || '').trim(),
      branch: h.branch,
      preventDefaultContextMenuItems: true,
    }));
    const top = el('div', 'h-top');
    const title = el('div', 'h-title');
    title.dataset.act = 'pick';
    title.dataset.tip = (h.tooltip ? h.tooltip.trim() + '\n\n' : '') + 'Click to change source';
    const text = el('span', 'text');
    if (h.kind === 'branch' && h.branch && h.base) {
      // "branch -> base": the base part opens its own picker.
      const base = el('span', 'base-link' + (h.customBase ? ' custom' : ''), h.base);
      base.dataset.act = 'pickBase';
      base.dataset.tip = (h.customBase ? 'Custom base branch' : 'Base branch') + '\nClick to change';
      text.append(h.branch + ' \u2192 ', base);
    } else {
      text.textContent = h.title;
    }
    title.append(icon(h.kind === 'branch' ? 'git-compare' : 'git-commit', 'kind'), text, icon('chevron-down', 'caret'));
    top.append(title);
    headerEl.append(top);
    if (h.error) headerEl.append(el('div', 'h-error', h.error));
    else if (h.sub) headerEl.append(el('div', 'h-sub', h.sub));

    const t = S.totals;
    const stats = el('div', 'h-stats');
    stats.append(el('span', '', `${t.files} file${t.files === 1 ? '' : 's'}`));
    stats.append(el('span', 'add', `+${t.added}`), el('span', 'del', `\u2212${t.deleted}`));
    stats.append(el('span', 'spacer'));
    if (S.viewedEnabled) stats.append(el('span', '', `${t.viewed}/${t.files} viewed`));
    headerEl.append(stats);
    if (S.viewedEnabled && t.files > 0) {
      const wrap = el('div', 'progress-wrap');
      const bar = el('div', 'progress-bar');
      bar.style.width = Math.round((t.viewed / t.files) * 100) + '%';
      wrap.append(bar);
      headerEl.append(wrap);
    }
  }

  function renderList() {
    const top = listEl.scrollTop;
    listEl.replaceChildren();
    if (!S.hasSource) {
      const box = el('div', 'empty');
      box.append(el('div', '', 'Right-click a commit in the Graph and choose "gitpeek: Show changed files", or pick a source.'));
      const b = el('button', 'primary', 'Pick source');
      b.dataset.act = 'pick';
      box.append(b);
      listEl.append(box);
      return;
    }
    const vis = visibleRows();
    if (vis.length === 0) {
      listEl.append(el('div', 'empty', S.header.error ? '' : 'No changes.'));
      return;
    }
    if (!focusId || !vis.some((r) => r.id === focusId)) focusId = vis[0].id;
    for (const r of vis) listEl.append(rowEl(r));
    updateClasses();
    listEl.scrollTop = top;
  }

  function rowEl(r) {
    const row = el('div', 'row ' + r.type + (r.viewed ? ' viewed' : '') + (r.status === 'D' ? ' deleted' : ''));
    row.dataset.id = r.id;
    row.setAttribute('role', 'treeitem');
    // One 12px cell per ancestor level; each draws a vertical guide under the parent's twistie.
    const indent = el('span', 'indent');
    for (let k = 0; k < r.depth; k++) indent.append(el('span', 'guide'));
    row.append(indent);

    if (r.type === 'folder') {
      const open = !collapsed.has(r.id);
      row.append(icon(open ? 'chevron-down' : 'chevron-right', 'twistie'));
    } else if (S.mode === 'tree') {
      row.append(icon('blank', 'twistie none'));
    }

    if (S.viewedEnabled) {
      const done = r.type === 'file' ? r.viewed : r.vTotal > 0 && r.vCount === r.vTotal;
      const part = r.type === 'folder' && r.vCount > 0 && r.vCount < r.vTotal;
      const c = el('span', 'check' + (done ? ' on' : '') + (part ? ' partial' : ''));
      c.dataset.act = 'check';
      c.dataset.tip = done ? 'Mark as not viewed' : 'Mark as viewed';
      if (done) c.append(icon('check'));
      else if (part) c.append(icon('dash'));
      row.append(c);
    }

    if (r.type === 'folder') {
      row.append(icon(collapsed.has(r.id) ? 'folder' : 'folder-opened', 'fileicon'));
    } else {
      const [name, color] = fileIcon(r.name);
      row.append(icon(name, 'fileicon ic-' + color));
    }
    row.append(el('span', 'name', r.name));
    if (r.type === 'file' && r.dir) row.append(el('span', 'dir', r.dir));
    row.append(el('span', 'spacer'));

    if (r.type === 'file') {
      // One right-hand slot: stats normally, the "open file" button on hover.
      const slot = el('span', 'slot');
      const meta = el('span', 'meta');
      if (r.binary) meta.append(el('span', 'num muted', 'bin'));
      else if (r.added !== undefined) {
        if (r.added) meta.append(el('span', 'num add', '+' + r.added));
        if (r.deleted) meta.append(el('span', 'num del', '\u2212' + r.deleted));
      }
      const ha = el('span', 'hover-actions');
      ha.append(btn('go-to-file', 'Open file', 'openfile'));
      slot.append(meta, ha);
      row.append(slot);
      const label = STATUS_LABEL[r.status] || r.status;
      const st = el('span', 'st st-' + r.status, r.status);
      st.dataset.tip = label;
      row.append(st);
      const stats = r.binary ? 'binary' : r.added !== undefined ? `+${r.added} \u2212${r.deleted}` : '';
      row.dataset.tip = [r.path, label + (stats ? '  \u00b7  ' + stats : ''), r.oldPath ? 'Renamed from ' + r.oldPath : '']
        .filter(Boolean).join('\n');
    } else {
      if (S.viewedEnabled) row.append(el('span', 'num muted', `${r.vCount}/${r.vTotal}`));
      row.dataset.tip = r.path + (S.viewedEnabled ? `\n${r.vCount}/${r.vTotal} viewed` : '');
    }
    return row;
  }

  function updateClasses() {
    const current = S && S.currentPath ? 'f:' + S.currentPath : null;
    for (const e of listEl.querySelectorAll('.row')) {
      const id = e.dataset.id;
      e.classList.toggle('selected', selected.has(id));
      e.classList.toggle('focused', id === focusId);
      e.classList.toggle('current', id === current);
      e.setAttribute('aria-selected', selected.has(id) ? 'true' : 'false');
    }
  }

  function scrollToFocus() {
    const e = listEl.querySelector('.row.focused');
    if (e) e.scrollIntoView({ block: 'nearest' });
  }

  // ---------- actions ----------
  function toggleViewed(rows) {
    const files = pathsOf(rows);
    if (files.length === 0) return;
    const value = !files.every((f) => f.viewed);
    post({ type: 'viewed', paths: files.map((f) => f.path), value });
  }

  function toggleFolder(r) {
    if (collapsed.has(r.id)) collapsed.delete(r.id);
    else collapsed.add(r.id);
    persist();
    render();
  }

  function selectRange(toId) {
    const vis = visibleRows();
    const a = vis.findIndex((r) => r.id === (anchorId || focusId));
    const b = vis.findIndex((r) => r.id === toId);
    if (a < 0 || b < 0) return;
    selected = new Set(vis.slice(Math.min(a, b), Math.max(a, b) + 1).map((r) => r.id));
  }

  function headerAction(act) {
    switch (act) {
      case 'pick': post({ type: 'pick' }); break;
      case 'pickBase': post({ type: 'pickBase' }); break;
      case 'refresh': post({ type: 'refresh' }); break;
      case 'mode': post({ type: 'mode', mode: S.mode === 'tree' ? 'list' : 'tree' }); break;
      case 'markAll': post({ type: 'markAll', value: !(S.totals.files > 0 && S.totals.viewed === S.totals.files) }); break;
      case 'toggleFolders': {
        const folders = S.rows.filter((r) => r.type === 'folder');
        if (folders.some((r) => !collapsed.has(r.id))) folders.forEach((r) => collapsed.add(r.id));
        else collapsed.clear();
        persist();
        render();
        break;
      }
    }
  }

  headerEl.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act]');
    if (t) headerAction(t.dataset.act);
  });

  listEl.addEventListener('click', (e) => {
    const actEl = e.target.closest('[data-act]');
    const rowNode = e.target.closest('.row');
    if (!rowNode) {
      if (actEl) headerAction(actEl.dataset.act);
      return;
    }
    const r = byId(rowNode.dataset.id);
    if (!r) return;
    focusId = r.id;
    const act = actEl && actEl.dataset.act;
    if (act === 'check') { toggleViewed([r]); return; }
    if (act === 'openfile') { post({ type: 'openFile', path: r.path }); return; }

    if (e.shiftKey) {
      selectRange(r.id);
      updateClasses();
    } else if (e.ctrlKey || e.metaKey) {
      if (selected.has(r.id)) selected.delete(r.id); else selected.add(r.id);
      anchorId = r.id;
      updateClasses();
    } else {
      selected = new Set([r.id]);
      anchorId = r.id;
      if (r.type === 'folder') toggleFolder(r);
      else { post({ type: 'open', path: r.path }); updateClasses(); }
    }
    listEl.focus();
  });

  // Double click pins the diff (single click opens it in the replaceable preview tab).
  listEl.addEventListener('dblclick', (e) => {
    const rowNode = e.target.closest('.row');
    if (!rowNode || e.target.closest('[data-act]')) return;
    const r = byId(rowNode.dataset.id);
    if (r && r.type === 'file') post({ type: 'open', path: r.path, pin: true });
  });

  listEl.addEventListener('keydown', (e) => {
    if (!S) return;
    const vis = visibleRows();
    if (vis.length === 0) return;
    let i = vis.findIndex((r) => r.id === focusId);
    if (i < 0) i = 0;
    const cur = vis[i];
    const move = (ni) => {
      ni = Math.max(0, Math.min(vis.length - 1, ni));
      focusId = vis[ni].id;
      // Like native lists: arrows move only the focus; Shift extends the selection.
      if (e.shiftKey) selectRange(focusId);
      updateClasses();
      scrollToFocus();
    };
    switch (e.key) {
      case 'ArrowDown': move(i + 1); break;
      case 'ArrowUp': move(i - 1); break;
      case 'Home': move(0); break;
      case 'End': move(vis.length - 1); break;
      case 'PageDown': move(i + 10); break;
      case 'PageUp': move(i - 10); break;
      case 'Enter':
        selected = new Set([cur.id]);
        anchorId = cur.id;
        if (cur.type === 'folder') toggleFolder(cur);
        else { post({ type: 'open', path: cur.path }); updateClasses(); }
        break;
      case ' ': {
        // Acts on the selection if the focused row belongs to it, otherwise on the focused row.
        const rows = selected.has(cur.id) ? [...selected].map(byId).filter(Boolean) : [cur];
        toggleViewed(rows);
        break;
      }
      case 'ArrowRight':
        if (cur.type === 'folder' && collapsed.has(cur.id)) toggleFolder(cur);
        else if (cur.type === 'folder') move(i + 1);
        break;
      case 'ArrowLeft':
        if (cur.type === 'folder' && !collapsed.has(cur.id)) toggleFolder(cur);
        else {
          for (let j = i - 1; j >= 0; j--) {
            if (vis[j].depth < cur.depth) { move(j); break; }
          }
        }
        break;
      case 'a':
        if (e.ctrlKey || e.metaKey) { selected = new Set(vis.map((r) => r.id)); updateClasses(); break; }
        return;
      default:
        return;
    }
    e.preventDefault();
  });

  // Native context menu: contribute context for the clicked row / selection.
  document.addEventListener('contextmenu', (e) => {
    const rowNode = e.target.closest && e.target.closest('.row');
    if (!rowNode || !S) return;
    const r = byId(rowNode.dataset.id);
    if (!r) return;
    if (!selected.has(r.id)) { selected = new Set([r.id]); anchorId = r.id; }
    focusId = r.id;
    const rows = [...selected].map(byId).filter(Boolean);
    const files = pathsOf(rows);
    const allFiles = rows.every((x) => x.type === 'file');
    rowNode.setAttribute('data-vscode-context', JSON.stringify({
      webviewSection: allFiles ? 'gitpeek-file' : 'gitpeek-folder',
      paths: files.map((f) => f.path),
      gpAllViewed: files.every((f) => f.viewed),
      gpNoneViewed: files.every((f) => !f.viewed),
      gpOne: files.length === 1,
      preventDefaultContextMenuItems: true,
    }));
    updateClasses();
  }, true);

  // ---------- host messages ----------
  window.addEventListener('message', (ev) => {
    const m = ev.data;
    if (m.type === 'toggleFolders') {
      const folders = S ? S.rows.filter((r) => r.type === 'folder') : [];
      if (folders.some((r) => !collapsed.has(r.id))) folders.forEach((r) => collapsed.add(r.id));
      else collapsed.clear();
      persist();
      if (S) render();
      return;
    }
    if (m.type !== 'state') return;
    applyState(m.state);
  });

  function applyState(state) {
    S = state;
    listEl.classList.remove('guides-always', 'guides-onHover', 'guides-none');
    listEl.classList.add('guides-' + (S.indentGuides || 'always'));
    const ids = new Set(S.rows.map((r) => r.id));
    selected = new Set([...selected].filter((id) => ids.has(id)));
    if (anchorId && !ids.has(anchorId)) anchorId = null;
    if (focusId && !ids.has(focusId)) focusId = null;

    const cp = S.currentPath || null;
    const changed = cp !== lastCurrent;
    lastCurrent = cp;
    if (changed && cp) {
      const id = 'f:' + cp;
      selected = new Set([id]);
      anchorId = id;
      focusId = id;
      for (const r of S.rows) {
        if (r.type === 'folder' && cp.startsWith(r.path + '/')) collapsed.delete(r.id);
      }
    }
    render();
    if (changed && cp) scrollToFocus();
  }

  // Suppress the default Cut/Copy/Paste menu everywhere (rows add their own context).
  document.body.setAttribute('data-vscode-context', JSON.stringify({ preventDefaultContextMenuItems: true }));

  try {
    applyState(JSON.parse(document.getElementById('init').textContent));
  } catch (e) { /* the host will push the state shortly */ }
  post({ type: 'ready' });
})();
