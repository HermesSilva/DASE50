/* DASE settings webview. Vanilla JS, no build step. Receives the field catalog from the
 * host (built from package.json contributes.configuration), renders a section nav + a form,
 * and writes each field back on change. Scope (User/Workspace) is chosen at the top. */
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();

  const ICONS = {
    bridge: '<path d="M2 11h12M2 11V7M14 11V7M5 7v4M11 7v4M8 7v4" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M2 7c1.5-2 10.5-2 12 0" fill="none" stroke="currentColor" stroke-width="1.2"/>',
    editor: '<path d="M3.5 2h6l3 3v9h-9z" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M9.5 2v3h3M5.5 8h5M5.5 10.5h3.5" stroke="currentColor" stroke-width="1.2"/>',
    gear: '<circle cx="8" cy="8" r="2.2" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.5 3.5l1.4 1.4M11.1 11.1l1.4 1.4M12.5 3.5l-1.4 1.4M4.9 11.1l-1.4 1.4" stroke="currentColor" stroke-width="1.2"/>',
  };

  const state = { sections: [], fields: [], values: {}, active: null, scope: 'user' };
  const byKey = {};
  const inputs = {};

  function svg(id) { return '<span class="icon"><svg viewBox="0 0 16 16" width="16" height="16">' + (ICONS[id] || ICONS.gear) + '</svg></span>'; }
  function el(tag, cls, html) { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
  function send(type, extra) { vscode.postMessage(Object.assign({ type: type }, extra)); }

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  // Render a VS Code markdownDescription subset: **bold**, `code`, and #setting.id# → label.
  function md(text) {
    let s = esc(text);
    s = s.replace(/#([\w.]+)#/g, function (_, id) { const f = byKey[id]; return '<code>' + esc(f ? f.label : id) + '</code>'; });
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    return s;
  }

  function setField(key, value) {
    state.values[key] = value;
    send('set', { key: key, value: value, scope: state.scope });
    flashSaved();
  }

  let savedTimer = null;
  function flashSaved() {
    const s = document.getElementById('state');
    if (!s) return;
    s.textContent = 'Saved';
    s.className = 'state saved';
    clearTimeout(savedTimer);
    savedTimer = setTimeout(function () { s.textContent = ''; s.className = 'state'; }, 1600);
  }

  function render() {
    const app = document.getElementById('app');
    app.innerHTML = '';

    const top = el('div', 'top');
    const brand = el('div', 'brand');
    brand.appendChild(el('h1', null, 'DASE Settings'));
    brand.appendChild(el('p', null, 'All DASE settings in one place.'));
    top.appendChild(brand);
    const scope = el('div', 'scope');
    [['user', 'User'], ['workspace', 'Workspace']].forEach(function (pair) {
      const b = el('button', state.scope === pair[0] ? 'active' : null, pair[1]);
      b.onclick = function () { state.scope = pair[0]; render(); };
      scope.appendChild(b);
    });
    top.appendChild(scope);
    app.appendChild(top);

    const split = el('div', 'split');
    const nav = el('div', 'nav');
    state.sections.forEach(function (sec) {
      const b = el('button', sec.id === state.active ? 'active' : null, svg(sec.icon) + '<span>' + esc(sec.title) + '</span>');
      b.onclick = function () { state.active = sec.id; render(); };
      nav.appendChild(b);
    });
    split.appendChild(nav);

    const pane = el('div', 'pane');
    const scroll = el('div', 'pane-scroll');
    const sec = state.sections.find(function (s) { return s.id === state.active; }) || state.sections[0];
    scroll.appendChild(el('h2', 'section-head', esc(sec.title)));
    scroll.appendChild(el('p', 'section-sub', esc(sec.subtitle)));
    sec.keys.forEach(function (key) { const f = byKey[key]; if (f) scroll.appendChild(renderField(f)); });
    pane.appendChild(scroll);
    split.appendChild(pane);
    app.appendChild(split);

    const bar = el('div', 'bar');
    const left = el('div', 'bar-left');
    const st = el('span', 'state', '');
    st.id = 'state';
    left.appendChild(st);
    bar.appendChild(left);
    app.appendChild(bar);
  }

  function renderField(f) {
    const wrap = el('div', 'field');
    const curr = state.values[f.key];

    if (f.type === 'boolean') {
      wrap.className = 'field check';
      const label = el('label', 'check-label');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!curr;
      cb.onchange = function () { setField(f.key, cb.checked); };
      inputs[f.key] = cb;
      label.appendChild(cb);
      label.appendChild(el('span', null, '<strong>' + esc(f.label) + '</strong>'));
      wrap.appendChild(label);
      if (f.description) wrap.appendChild(el('p', 'hint', md(f.description)));
      return wrap;
    }

    wrap.appendChild(el('label', null, esc(f.label)));

    if (f.type === 'enum') {
      const sel = document.createElement('select');
      f.enum.forEach(function (v, i) {
        const o = document.createElement('option');
        o.value = v;
        o.textContent = (f.enumLabels && f.enumLabels[i]) || v;
        if (v === curr) o.selected = true;
        sel.appendChild(o);
      });
      sel.onchange = function () { setField(f.key, sel.value); };
      inputs[f.key] = sel;
      wrap.appendChild(sel);
    } else if (f.type === 'number') {
      const row = el('div', 'slider');
      const hasRange = f.min != null && f.max != null;
      let range;
      if (hasRange) {
        range = document.createElement('input');
        range.type = 'range';
        range.min = f.min; range.max = f.max;
        range.value = curr;
      }
      const num = document.createElement('input');
      num.type = 'number';
      num.className = 'val';
      if (f.min != null) num.min = f.min;
      if (f.max != null) num.max = f.max;
      num.value = curr;
      if (range) {
        range.oninput = function () { num.value = range.value; };
        range.onchange = function () { setField(f.key, Number(range.value)); };
        row.appendChild(range);
      }
      num.onchange = function () { if (range) range.value = num.value; setField(f.key, Number(num.value)); };
      inputs[f.key] = num;
      row.appendChild(num);
      wrap.appendChild(row);
    } else {
      const input = document.createElement('input');
      input.type = 'text';
      input.value = curr == null ? '' : String(curr);
      input.placeholder = f.default == null ? '' : String(f.default);
      input.onchange = function () { setField(f.key, input.value); };
      inputs[f.key] = input;
      wrap.appendChild(input);
    }

    if (f.description) wrap.appendChild(el('p', 'hint', md(f.description)));
    return wrap;
  }

  function refreshValues() {
    Object.keys(inputs).forEach(function (key) {
      const e = inputs[key];
      const v = state.values[key];
      if (!e) return;
      if (e.type === 'checkbox') e.checked = !!v;
      else e.value = v == null ? '' : String(v);
    });
  }

  window.addEventListener('message', function (ev) {
    const m = ev.data;
    if (!m || !m.type) return;
    if (m.type === 'init') {
      state.sections = m.sections;
      state.fields = m.fields;
      state.values = m.values;
      state.active = m.sections[0] && m.sections[0].id;
      m.fields.forEach(function (f) { byKey[f.key] = f; });
      render();
    } else if (m.type === 'values') {
      state.values = m.values;
      refreshValues();
    }
  });

  send('ready');
})();
