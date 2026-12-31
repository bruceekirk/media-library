// Media library. Baseline data comes from library.json; every edit made in the page
// is saved as one document per item in the "items" collection and layered on top.
(() => {
  const I = window.Importers;
  const $ = (s, r = document) => r.querySelector(s);
  const MED = { film: 'Film', tv: 'TV', book: 'Book' };
  const STATUS = { done: 'Finished', doing: 'In progress', want: 'Queued', dropped: 'Dropped' };
  const SRC = { letterboxd: 'Letterboxd', goodreads: 'Goodreads', serializd: 'Serializd', list: 'Watch list', shelf: 'Bookshelf photo', manual: 'Added here' };
  const VIEWS = ['library', 'queue', 'lists', 'diary', 'stats'];
  const KIND = { film: 'films', tv: 'TV', book: 'books' };
  const MODE = { library: 'inventory', queue: 'inventory', lists: 'inventory', diary: 'diary', stats: 'diary' };
  const money = (v) => '$' + Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const allLists = () => [...new Set(items.flatMap((x) => x.lists || []))].sort((a, b) => a.localeCompare(b));
  const LOCAL_KEY = 'stacks.overlay.v1';

  const state = {
    view: 'library', med: 'all', imed: 'film', fopen: false, f: {}, q: '', status: 'all', list: '', owned: false, limit: 500,
    sorts: { library: { k: 'd', dir: -1 }, queue: { k: 't', dir: 1 }, lists: { k: 'y', dir: 1 }, diary: { k: 'd', dir: -1 } },
  };
  const base = new Map();     // from library.json
  let groups = {};            // from groups.json: {group name: [list names]}
  let renames = {};           // from renames.json: {old list name: current name}, applied to saved edits
  let extras = {};            // from extras.json: looked-up details (director or creator, owned, value) that fill blanks
  const over = new Map();     // saved edits
  const pending = new Map();  // edits not yet confirmed
  let items = [];
  let db = null;
  let editing = null;         // item being edited, or null for a new one

  const stars = (r) => ((r * 4) % 2 ? r.toFixed(2) : r.toFixed(1));
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const k in attrs || {}) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
    return el;
  }

  const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

  function rebuild() {
    const m = new Map(base);
    // An edited item keeps its own lists, plus any list added to the baseline since it was last saved.
    const rn = (a) => (a ? [...new Set(a.map((l) => renames[l] || l))] : a);
    const lay = (id, v) => {
      const b = base.get(id);
      // A saved edit may still carry a list's old name.
      if (v && !v.deleted && (v.lists || v.kl || v.lr)) v = { ...v, lists: rn(v.lists), kl: rn(v.kl), lr: v.lr ? Object.fromEntries(Object.entries(v.lr).map(([k, x]) => [renames[k] || k, x])) : v.lr };
      if (b && b.lists && v && !v.deleted) {
        const known = new Set([...(v.kl || []), ...(v.lists || [])]);
        const add = b.lists.filter((l) => !known.has(l));
        if (add.length) v = { ...v, lists: [...(v.lists || []), ...add] };
      }
      m.set(id, v);
    };
    for (const [id, v] of over) lay(id, v);
    for (const [id, v] of pending) lay(id, v);
    items = [...m.values()].filter((x) => x && !x.deleted && x.t).map((x) => {
      const e = extras[x.id];
      const y = { ...x };
      if (e) for (const k in e) if (y[k] == null || y[k] === '') y[k] = e[k];
      // An edit saved before reviews were kept per watch gets them from the baseline, matched by date.
      const b = base.get(x.id);
      if (b && b !== x && b.rv && !y.rv && y.logs) {
        const key = (l) => (l.d || '') + '|' + (l.sn || 0);
        const by = new Map((b.logs || []).filter((l) => l.rev).map((l) => [key(l), l.rev]));
        const mine = new Set(y.logs.map(key));
        y.logs = y.logs.map((l) => (!l.rev && by.has(key(l)) ? { ...l, rev: by.get(key(l)) } : l));
        // Undated reviews are diary entries of their own now.
        if (y.m === 'film') y.logs = [...(b.logs || []).filter((l) => !l.d && !mine.has(key(l))), ...y.logs];
        const last = y.logs[y.logs.length - 1];
        if (y.m === 'film' && last && y.rev && y.rev !== b.rev) y.logs[y.logs.length - 1] = { ...last, rev: y.rev };
        if (y.m === 'tv' && y.rev && b.rev !== y.rev && y.logs.some((l) => l.rev && y.rev.includes(l.rev))) { if (b.rev) y.rev = b.rev; else delete y.rev; }
        y.rv = 1;
      }
      // Every logged book counts as owned unless its row says otherwise.
      if (y.m === 'book' && y.s !== 'want' && y.own == null) y.own = true;
      return y;
    });
  }

  // Inventory shows one type at a time; the diary can mix them.
  const curMed = () => (MODE[state.view] === 'inventory' ? state.imed : state.med);
  function matches(it) {
    const med = curMed();
    if (med !== 'all' && it.m !== med) return false;
    if ((state.view === 'library' || state.view === 'lists') && state.status !== 'all' && it.s !== state.status) return false;
    if (state.view === 'library' && state.owned && !it.own) return false;
    const f = state.f;
    if ((f.y1 || f.y2) && !(it.y && (!f.y1 || it.y >= +f.y1) && (!f.y2 || it.y <= +f.y2))) return false;
    if (f.by && !f.by.toLowerCase().split(/\s+/).every((w) => (it.c || '').toLowerCase().includes(w))) return false;
    if (f.list && state.view !== 'lists' && !(it.lists || []).includes(f.list)) return false;
    if (f.rev && !allRevs(it).length) return false;
    if (f.liked && !it.liked) return false;
    if (f.own && !it.own) return false;
    if (state.q) {
      const hay = (it.t + ' ' + (it.c || '') + ' ' + allRevs(it).join(' ') + ' ' + (it.n || '') + ' ' + (it.cp || []).join(' ') + ' ' + (it.y || '') + ' ' + (it.lists || []).join(' ')).toLowerCase();
      if (!state.q.toLowerCase().split(/\s+/).every((w) => hay.includes(w))) return false;
    }
    return true;
  }

  // ---------- table ----------
  // A row is {it, r, d, rw}. Each column gives the text to show and, if different, the value to sort on.
  const progress = (it) => (it.m === 'tv' && it.ep && (it.ep[0] || it.ep[1]) ? (it.ep[1] ? it.ep[0] + ' / ' + it.ep[1] : it.ep[0]) + ' eps' : it.pages ? it.pages + ' pp' : '');
  const COL = {
    t: { label: 'Title', cls: 'ttl', get: (r) => r.it.t + (r.sn ? ' · season ' + r.sn : '') },
    m: { label: 'Type', cls: 'nowrap', get: (r) => MED[r.it.m] },
    c: { label: 'By', get: (r) => r.it.c || '' },
    y: { label: 'Year', num: true, get: (r) => r.it.y || '' },
    r: { label: 'Rating', num: true, get: (r) => (r.r ? stars(r.r) : '') + (r.it.liked ? ' ♥' : ''), sort: (r) => r.r || '' },
    s: { label: 'Status', cls: 'nowrap', get: (r) => STATUS[r.it.s] || '' },
    d: { label: 'Date', cls: 'nowrap', desc: true, first: true, get: (r) => r.d || '' },
    rw: { label: 'Rewatch', cls: 'nowrap', get: (r) => (r.rw ? 'Yes' : '') },
    p: { label: 'Progress', cls: 'nowrap', num: true, get: (r) => progress(r.it), sort: (r) => (r.it.m === 'tv' && r.it.ep && r.it.ep[1] ? Math.min(1, r.it.ep[0] / r.it.ep[1]) : r.it.pages || '') },
    own: { label: 'Owned', cls: 'nowrap', get: (r) => (r.it.own ? 'Yes' : '') },
    val: { label: 'Value', num: true, get: (r) => (r.it.val ? money(r.it.val) : ''), sort: (r) => r.it.val || '' },
    rk: { label: '#', num: true, get: (r) => (r.it.lr && r.it.lr[state.list]) || '' },
    li: { label: 'Lists', cls: 'lists', get: (r) => (r.it.lists || []).join('; ') },
    src: { label: 'Source', cls: 'nowrap', get: (r) => SRC[r.it.src] || '' },
    n: { label: 'Notes', cls: 'notes', get: (r) => [r.it.cp && !r.log ? 'Also own: ' + r.it.cp.join('; ') : '', r.it.n, r.log ? revOf(r.it, r.log) : mainRev(r.it)].filter(Boolean).join(' · ').replace(/\s+/g, ' ') },
  };
  const LAYOUT = {
    library: ['t', 'c', 'y', 'r', 's', 'd', 'p', 'li', 'n'],
    queue: ['t', 'c', 'y', 'li', 'n'],
    lists: ['t', 'c', 'y', 's', 'r', 'd', 'n'],
    diary: ['d', 't', 'm', 'c', 'y', 'r', 'rw', 'li', 'n'],
  };

  function sortRows(rows, view) {
    const { k, dir } = state.sorts[view];
    const col = COL[k];
    const val = col.sort || col.get;
    return rows.map((r) => [val(r), r]).sort((a, b) => {
      const x = a[0], y = b[0];
      const ex = x === '' || x == null, ey = y === '' || y == null;
      if (ex !== ey) return col.first ? (ex ? -dir : dir) : ex ? 1 : -1;   // blanks last, except a blank date, which sorts before every dated row
      let c = 0;
      if (!ex) c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' });
      return c * dir || a[1].it.t.localeCompare(b[1].it.t);
    }).map((p) => p[1]);
  }

  // Filters that depend on the row (a diary row has its own date and rating); the queue has neither.
  function rowOk(r) {
    const f = state.f;
    if (state.view === 'queue') return true;
    if ((f.r1 || f.r2) && !(r.r && (!f.r1 || r.r >= +f.r1) && (!f.r2 || r.r <= +f.r2))) return false;
    if (f.rated === 'rated' && !r.r) return false;
    if (f.rated === 'unrated' && r.r) return false;
    if ((f.d1 || f.d2) && !(r.d && (!f.d1 || fullDate(r.d) >= f.d1) && (!f.d2 || r.d <= f.d2 + '\uffff'))) return false;
    if (f.rw && state.view === 'diary' && !r.rw) return false;
    return true;
  }
  const FKEYS = ['y1', 'y2', 'r1', 'r2', 'rated', 'd1', 'd2', 'by', 'list', 'rev', 'rw', 'liked', 'own'];
  function syncFilters() {
    const stats = state.view === 'stats', med = curMed(), f = state.f;
    // Drop filters the current view does not offer, so nothing hidden keeps narrowing the table.
    if (state.view !== 'diary') delete f.rw;
    if (med !== 'book' && med !== 'all') delete f.own;
    const idle = state.view === 'queue' ? ['r1', 'r2', 'rated', 'd1', 'd2'] : state.view === 'lists' ? ['list'] : [];
    const active = FKEYS.filter((k) => f[k] && !idle.includes(k)).length;
    const btn = $('#btn-filters');
    btn.hidden = stats; btn.textContent = 'Filters' + (active ? ' (' + active + ')' : ''); btn.setAttribute('aria-expanded', String(state.fopen));
    $('#filters').hidden = stats || !state.fopen;
    const show = (id, on) => { $('#' + id).closest('label').hidden = !on; };
    const q = state.view === 'queue';
    for (const id of ['ff-r1', 'ff-r2', 'ff-rated', 'ff-d1', 'ff-d2']) show(id, !q);
    show('ff-rw', state.view === 'diary'); show('ff-own', med === 'book' || med === 'all');
    show('ff-list', state.view !== 'lists');
    const names = allLists().filter((n) => med === 'all' || items.some((x) => x.m === med && (x.lists || []).includes(n)));
    const sel = $('#ff-list');
    if (sel.dataset.sig !== names.join('|')) {
      sel.dataset.sig = names.join('|');
      const placed = new Set(Object.values(groups).flat());
      const mine = names.filter((n) => !placed.has(n));
      const grouped = [...(mine.length ? [['Your lists', mine]] : []), ...Object.entries(groups).map(([g, a]) => [g, a.filter((n) => names.includes(n))]).filter(([, a]) => a.length)];
      sel.replaceChildren(h('option', { value: '', text: 'Any list' }), ...grouped.map(([g, a]) => h('optgroup', { label: g }, a.map((n) => h('option', { value: n, text: n })))));
    }
    if (f.list && !names.includes(f.list)) delete f.list;
    for (const k of FKEYS) { const el = $('#ff-' + k); if (el === document.activeElement) continue; if (el.type === 'checkbox') el.checked = !!f[k]; else el.value = f[k] || ''; }
  }
  function renderTable(main, view, rows, noun) {
    rows = rows.filter(rowOk);
    const owned = rows.filter((r) => r.it.own);
    const worth = owned.reduce((a, r) => a + (r.it.val || 0), 0);
    $('#count').textContent = rows.length + ' ' + noun;
    if (!rows.length) { main.append(h('p', { class: 'empty', text: 'Nothing matches these filters.' })); return; }
    const keys = view === 'lists' && rows.some((r) => r.it.lr && r.it.lr[state.list]) ? ['rk', ...LAYOUT.lists] : LAYOUT[view];
    const cur = state.sorts[view];
    const head = h('tr', {}, keys.map((k) => {
      const col = COL[k], on = cur.k === k;
      return h('th', { class: col.num ? 'num' : '', scope: 'col', 'aria-sort': on ? (cur.dir > 0 ? 'ascending' : 'descending') : null },
        h('button', { type: 'button', title: 'Sort by ' + col.label.toLowerCase(), onclick: () => {
          state.sorts[view] = on ? { k, dir: -cur.dir } : { k, dir: k !== 'rk' && (col.num || col.desc) ? -1 : 1 };
          render();
        } }, col.label, h('span', { class: 'arrow', text: on ? (cur.dir > 0 ? '↑' : '↓') : '' })));
    }));
    const body = h('tbody');
    const sorted = sortRows(rows, view);
    for (const r of sorted.slice(0, state.limit)) {
      body.append(h('tr', { tabindex: '0', onclick: () => openItem(r.it), onkeydown: (ev) => { if (ev.key === 'Enter') openItem(r.it); } },
        keys.map((k) => { const col = COL[k]; const txt = String(col.get(r)); return h('td', { 'data-k': k, class: [col.cls, col.num ? 'num' : ''].filter(Boolean).join(' ') || null, title: k === 'n' && txt ? txt : null, text: txt }); })));
    }
    const pick = h('select', { 'aria-label': 'Sort by', onchange: (ev) => { const k = ev.target.value; state.sorts[view] = { k, dir: k !== 'rk' && (COL[k].num || COL[k].desc) ? -1 : 1 }; render(); } },
      keys.map((k) => h('option', { value: k, selected: cur.k === k, text: 'Sort: ' + (k === 'rk' ? 'Rank' : COL[k].label) })));
    main.append(h('div', { class: 'msort' }, pick, h('button', { class: 'btn', type: 'button', 'aria-label': 'Reverse the order', text: cur.dir > 0 ? '↑ Ascending' : '↓ Descending', onclick: () => { state.sorts[view] = { k: cur.k, dir: -cur.dir }; render(); } })));
    main.append(h('div', { class: 'scroll' }, h('table', { class: 'data' }, h('thead', {}, head), body)));
    if (sorted.length > state.limit) {
      main.append(h('div', { class: 'more' }, h('button', { class: 'btn', type: 'button', text: 'Show all ' + sorted.length + ' rows', onclick: () => { state.limit = 1e9; render(); } })));
    }
  }

  // Reviews are kept on the watch they were written for. An entry saved the old way has one review, shown on its latest watch.
  // A show's overall review rides on its latest entry when that entry has none of its own.
  const revOf = (it, l) => l.rev || (it.rev && it.logs && l === it.logs[it.logs.length - 1] && !it.logs.some((x) => x.rev === it.rev) && (it.m === 'tv' || (!it.rv && !it.logs.some((x) => x.rev))) ? it.rev : '');
  const mainRev = (it) => it.rev || ((it.logs || []).filter((l) => l.rev).pop() || {}).rev || '';
  // A date may be a year, a year and month, or a full date. A partial date counts as the start of its year or month.
  const fullDate = (d) => (!d ? '' : d.length === 4 ? d + '-01-01' : d.length === 7 ? d + '-01' : d);
  const normDate = (v0) => { const us = /^(\d{1,2})\/(?:(\d{1,2})\/)?(\d{4})$/.exec(v0.trim()); const v = us ? us[3] + '-' + us[1] + (us[2] ? '-' + us[2] : '') : v0; const m = /^(\d{4})(?:[-/.](\d{1,2})(?:[-/.](\d{1,2}))?)?$/.exec(v.trim()); if (!m) return v.trim() ? null : ''; if ((m[2] && (+m[2] < 1 || +m[2] > 12)) || (m[3] && (+m[3] < 1 || +m[3] > 31))) return null; return m[1] + (m[2] ? '-' + m[2].padStart(2, '0') + (m[3] ? '-' + m[3].padStart(2, '0') : '') : ''); };
  const looseRevs = (it) => [...(it.xrev || []), ...(it.rev && !(it.logs || []).some((l) => revOf(it, l) === it.rev) ? [it.rev] : [])];
  const allRevs = (it) => [...new Set([...(it.logs || []).map((l) => revOf(it, l)), ...looseRevs(it)].filter(Boolean))];
  function diaryRows(filtered) {
    const out = [];
    for (const it of items) {
      if (it.s === 'want' || (filtered && !matches(it))) continue;
      // Every entry shows, dated or not: an undated one sorts before everything else.
      if (it.logs && it.logs.length) for (const l of it.logs) out.push({ it, d: l.d || '', r: l.r, rw: l.rw, sn: l.sn, log: l });
      else if (it.d || it.s === 'done') out.push({ it, d: it.d || '', r: it.r });
    }
    return out;
  }

  // A ranked list opens in rank order; any other list opens by year.
  function listSort() {
    const ranked = items.some((x) => x.lr && x.lr[state.list]);
    state.sorts.lists = ranked ? { k: 'rk', dir: 1 } : { k: 'y', dir: 1 };
  }

  const openGroups = {};
  function renderLists(main) {
    const inMed = items.filter((x) => x.m === state.imed);
    const names = allLists().filter((n) => inMed.some((x) => (x.lists || []).includes(n)));
    const sel = $('#list');
    // Lists in their groups; anything not in a group (a list you made here) goes under Your lists.
    const placed = new Set(Object.values(groups).flat());
    const mine = names.filter((n) => !placed.has(n));
    const grouped = [...(mine.length ? [['Your lists', mine]] : []), ...Object.entries(groups).map(([g, a]) => [g, a.filter((n) => names.includes(n))]).filter(([, a]) => a.length)];
    sel.replaceChildren(h('option', { value: '', text: 'All lists' }), ...grouped.map(([g, a]) => h('optgroup', { label: g }, a.map((n) => h('option', { value: n, text: n })))));
    if (state.list && !names.includes(state.list)) { state.list = ''; try { history.replaceState(history.state, '', '#lists'); } catch (e) { /* ignore */ } }
    sel.value = state.list;
    if (state.list) {
      renderTable(main, 'lists', items.filter((x) => (x.lists || []).includes(state.list) && matches(x)).map((it) => ({ it, r: it.r, d: it.d || '' })), 'in ' + state.list);
      return;
    }
    $('#count').textContent = names.length + ' lists with ' + KIND[state.imed];
    if (!names.length) { main.append(h('p', { class: 'empty', text: 'No lists yet. Open any entry and type a list name in its Lists field.' })); return; }
    const body = h('tbody');
    for (const [g, arr0] of grouped) {
      // Groups start collapsed; a click (or Enter) opens one.
      const isOpen = !!openGroups[g];
      const toggle = () => { openGroups[g] = !isOpen; render(); };
      body.append(h('tr', { class: 'grp', tabindex: '0', role: 'button', 'aria-expanded': String(isOpen), onclick: toggle, onkeydown: (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggle(); } } },
        h('td', { colspan: '5', text: (isOpen ? '▾ ' : '▸ ') + g + ' (' + arr0.length + ')' })));
      if (!isOpen) continue;
      for (const n of arr0) {
      const arr = inMed.filter((x) => (x.lists || []).includes(n));
      const c = (s) => arr.filter((x) => x.s === s).length;
      const open = () => goList(n);
      body.append(h('tr', { tabindex: '0', onclick: open, onkeydown: (ev) => { if (ev.key === 'Enter') open(); } },
        h('td', { class: 'ttl', text: n }), h('td', { class: 'num', 'data-l': 'titles', text: String(arr.length) }), h('td', { class: 'num', 'data-l': 'finished', text: String(c('done')) }),
        h('td', { class: 'num', 'data-l': 'in progress', text: String(c('doing')) }), h('td', { class: 'num', 'data-l': 'queued', text: String(c('want')) })));
      }
    }
    main.append(h('div', { class: 'scroll' }, h('table', { class: 'data' }, h('thead', {}, h('tr', {}, ['List', 'Titles', 'Finished', 'In progress', 'Queued'].map((x, i) => h('th', { class: i ? 'num' : '', scope: 'col', style: 'padding:7px 10px', text: x })))), body)));
  }

  function renderStats(main) {
    $('#count').textContent = '';
    const med = state.imed;
    const num = (v) => Number(v).toLocaleString('en-US');
    const avgOf = (arr) => (arr.length ? (arr.reduce((a, x) => a + x.r, 0) / arr.length).toFixed(2) : '');
    const mkTable = (head, rows) => h('table', {}, h('thead', {}, h('tr', {}, head.map((x, i) => h('th', { class: i ? 'num' : '', text: x })))),
      h('tbody', {}, rows.map((r) => h('tr', {}, r.map((x, i) => h('td', { class: i ? 'num' : '', text: String(x) }))))));
    const tbl = (title, head, rows, note) => (rows.length ? h('section', {}, h('h2', { text: title }), mkTable(head, rows), note ? h('p', { class: 'note', text: note }) : null) : null);
    const facts = (title, pairs) => h('section', {}, h('h2', { text: title }),
      h('dl', { class: 'facts' }, pairs.filter(Boolean).map(([k, v]) => h('div', {}, h('dt', { text: k }), h('dd', { text: String(v) })))));
    // Column chart: one bar per row of [label, value]. The tallest bar carries its number; the rest show theirs on hover or focus, and the table below has them all.
    const chart = (title, head, data, unit, note) => {
      if (!data.some((d) => d[1])) return null;
      const max = Math.max(...data.map((d) => d[1]));
      const peak = data.findIndex((d) => d[1] === max);
      const short = data.length > 9 && data.every((d) => /^\d{4}$/.test(d[0]));
      const cols = data.map(([label, v], i) => h('div', { class: 'col' + (i < 2 ? ' first' : i > data.length - 3 ? ' last' : ''), tabindex: '0', 'aria-label': label + ': ' + num(v) + ' ' + unit },
        h('div', { class: 'plot' }, h('span', { class: 'tip', text: label + ' · ' + num(v) + ' ' + unit }), h('span', { class: 'val', text: i === peak ? num(v) : '' }), h('span', { class: 'bar', style: 'height:' + (v / max * 100).toFixed(1) + '%' })),
        h('div', { class: 'lab', text: short ? '’' + label.slice(2) : label })));
      return h('section', {}, h('h2', { text: title }), h('div', { class: 'chart' }, cols),
        h('details', {}, h('summary', { text: 'Show as table' }), mkTable(head, data.map(([l, v]) => [l, num(v)]))),
        note ? h('p', { class: 'note', text: note }) : null);
    };
    // Ranked horizontal bars, each with its value at the end.
    const hbars = (title, rows, unit, note) => {
      if (!rows.length) return null;
      const max = Math.max(...rows.map((r) => r[1]));
      return h('section', {}, h('h2', { text: title }), h('div', { class: 'hbars' }, rows.map(([label, v, extra]) => h('div', { class: 'hrow', title: label + ': ' + num(v) + ' ' + unit + (extra ? ' · ' + extra : '') },
        h('span', { class: 'hlab', text: label }), h('span', { class: 'htrack' }, h('span', { class: 'bar', style: 'width:' + (v / max * 100).toFixed(1) + '%' })), h('span', { class: 'hval', text: num(v) })))),
        note ? h('p', { class: 'note', text: note }) : null);
    };
    const people = (list, min) => {
      const m = new Map();
      for (const x of list) for (const name of (x.c || '').split(/\s*(?:,|&)\s*/).filter(Boolean)) { if (!m.has(name)) m.set(name, []); m.get(name).push(x); }
      return [...m.entries()].filter(([, a]) => a.length >= min).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])).slice(0, 12)
        .map(([name, a]) => [name, a.length, avgOf(a.filter((x) => x.r))]);
    };
    const all = items.filter((x) => x.m === med);
    const seen = all.filter((x) => (med === 'tv' ? x.s !== 'want' : x.s === 'done'));
    const rated = all.filter((x) => x.r);
    const entries = diaryRows(false).filter((e) => e.it.m === med && e.d);
    const ratingData = ['0.5', '1', '1.5', '2', '2.5', '3', '3.5', '4', '4.5', '5'].map((l) => [l, rated.filter((x) => String(x.r) === l).length]);
    // Every year from the first dated one to the last, so a year with nothing shows as a gap.
    const perYear = (dates) => {
      const ys = dates.map((d) => +d.slice(0, 4)).filter(Boolean);
      if (!ys.length) return [];
      const out = [];
      for (let y = Math.min(...ys); y <= Math.max(...ys); y++) out.push([String(y), ys.filter((v) => v === y).length]);
      return out;
    };
    const months = {};
    for (const e of entries) if (e.d.length >= 7) months[e.d.slice(0, 7)] = (months[e.d.slice(0, 7)] || 0) + 1;
    const busiest = Object.entries(months).sort((a, b) => b[1] - a[1])[0];
    const count = (s) => all.filter((x) => x.s === s).length;
    const five = rated.filter((x) => x.r === 5).length + ' of ' + num(rated.length) + ' rated';
    let parts;
    if (med === 'film') {
      const rewatched = seen.filter((x) => (x.logs || []).length > 1).sort((a, b) => b.logs.length - a.logs.length);
      const decades = {};
      for (const x of seen) if (x.y) { const d = Math.floor(x.y / 10) * 10; decades[d] = (decades[d] || 0) + 1; }
      parts = [
        facts('Films at a glance', [
          ['Films seen', num(seen.length)],
          ['Watches logged', num(entries.length) + ' (' + entries.filter((e) => e.rw).length + ' rewatches)'],
          ['Average rating', avgOf(rated)],
          ['Five-star films', five],
          busiest ? ['Busiest month', busiest[0] + ' (' + busiest[1] + ' watches)'] : null,
          ['Queued', num(count('want'))],
        ]),
        chart('Watches per year', ['Year', 'Watches'], perYear(entries.map((e) => e.d)), 'watches', 'Counts dated diary entries, rewatches included.'),
        chart('Ratings', ['Rating', 'Films'], ratingData, 'films'),
        chart('Films seen by release decade', ['Decade', 'Films'], Object.keys(decades).sort().map((d) => [d + 's', decades[d]]), 'films'),
        tbl('Most-watched directors', ['Director', 'Films', 'Avg rating'], people(seen, 3)),
        tbl('Most rewatched', ['Film', 'Watches', 'Rating'], rewatched.slice(0, 10).map((x) => [x.t, x.logs.length, x.r ? stars(x.r) : ''])),
      ];
    } else if (med === 'tv') {
      const eps = seen.reduce((a, x) => a + (x.ep ? x.ep[0] : 0), 0);
      const mins = seen.reduce((a, x) => a + (x.mins || 0), 0);
      parts = [
        facts('TV at a glance', [
          ['Shows watched', num(seen.length)],
          ['Episodes watched', num(eps)],
          mins ? ['Hours of TV', num(Math.round(mins / 60)) + ' (about ' + Math.round(mins / 60 / 24) + ' days)'] : null,
          ['Average rating', avgOf(rated)],
          ['Five-star shows', five],
          ['In progress', num(count('doing'))],
          ['Queued', num(count('want'))],
        ]),
        hbars('Shows by time spent', seen.filter((x) => x.mins).sort((a, b) => b.mins - a.mins).slice(0, 12).map((x) => [x.t, Math.round(x.mins / 60), x.ep ? x.ep[0] + ' episodes' : '']), 'hours', 'Hours watched, from Serializd, rewatches included.'),
        chart('Ratings', ['Rating', 'Shows'], ratingData, 'shows'),
        chart('Seasons logged per year', ['Year', 'Seasons'], perYear(entries.map((e) => e.d)), 'seasons', 'Counts dated season entries from Serializd.'),
        tbl('Most-watched creators', ['Creator', 'Shows', 'Avg rating'], people(seen, 2)),
      ];
    } else {
      const paged = seen.filter((x) => x.pages);
      const pages = paged.reduce((a, x) => a + x.pages, 0);
      const longest = paged.slice().sort((a, b) => b.pages - a.pages);
      const dated = seen.filter((x) => x.d);
      const byYear = {};
      for (const x of dated) { const y = x.d.slice(0, 4); (byYear[y] = byYear[y] || []).push(x); }
      const pagesYear = perYear(dated.map((x) => x.d)).map(([y]) => [y, (byYear[y] || []).reduce((t, x) => t + (x.pages || 0), 0)]);
      const owned = all.filter((x) => x.own);
      parts = [
        facts('Books at a glance', [
          ['Books read', num(seen.length)],
          ['Pages read', num(pages) + ' across ' + paged.length + ' books'],
          ['Average length', paged.length ? Math.round(pages / paged.length) + ' pages' : ''],
          longest[0] ? ['Longest', longest[0].t + ' (' + num(longest[0].pages) + ')'] : null,
          ['Average rating', avgOf(rated)],
          ['Five-star books', five],
          ['In progress', num(count('doing'))],
          ['Owned', num(owned.length) + ' (' + num(owned.filter((x) => x.s === 'want').length) + ' unread)'],
        ]),
        chart('Books read per year', ['Year', 'Books'], perYear(dated.map((x) => x.d)), 'books', 'Books with no read date are left out.'),
        chart('Pages read per year', ['Year', 'Pages'], pagesYear, 'pages'),
        chart('Ratings', ['Rating', 'Books'], ratingData, 'books'),
        tbl('By year read', ['Year', 'Books', 'Pages', 'Avg pages', 'Avg rating'], Object.keys(byYear).sort().reverse().map((y) => {
          const a = byYear[y], pg = a.reduce((t, x) => t + (x.pages || 0), 0);
          return [y, a.length, num(pg), a.length ? Math.round(pg / a.length) : '', avgOf(a.filter((x) => x.r))];
        })),
        tbl('Most-read authors', ['Author', 'Books', 'Avg rating'], people(seen, 2)),
      ];
    }
    main.append(h('div', { class: 'stats' }, parts));
  }

  function render() {
    const main = $('#main');
    main.replaceChildren();
    const mode = MODE[state.view];
    for (const a of document.querySelectorAll('#modes a')) a.setAttribute('aria-current', a.dataset.mode === mode ? 'page' : 'false');
    for (const a of document.querySelectorAll('#nav a')) { a.hidden = a.dataset.mode !== mode; a.setAttribute('aria-current', a.dataset.v === state.view ? 'page' : 'false'); }
    const stats = state.view === 'stats';
    $('#tools').hidden = false; $('#q').hidden = stats; $('#count').hidden = stats;
    $('#list').hidden = state.view !== 'lists';
    $('#status').hidden = !(state.view === 'library' || (state.view === 'lists' && state.list));
    $('#wrap-owned').hidden = true; state.owned = false;
    $('#owned').checked = state.owned;
    for (const o of $('#status').options) if (o.value === 'want') o.hidden = state.view === 'library';
    if (state.view === 'library' && state.status === 'want') state.status = 'all';
    $('#med').value = state.med; $('#status').value = state.status;
    $('#totop-label').textContent = ({ library: 'Library', queue: 'Queue', lists: state.list || 'Lists', diary: 'Log', stats: 'Stats' })[state.view] + (mode === 'inventory' || stats ? ' · ' + ({ film: 'Films', tv: 'TV', book: 'Books' })[state.imed] : '');
    syncFilters();
    $('#med').hidden = mode !== 'diary' || stats; $('#kinds').hidden = mode !== 'inventory' && !stats;
    for (const b of document.querySelectorAll('#kinds button')) b.setAttribute('aria-pressed', b.dataset.m === state.imed ? 'true' : 'false');
    const c = (m) => items.filter((x) => x.m === m && x.s !== 'want').length;
    $('#tally').textContent = c('film') + ' films · ' + c('tv') + ' shows · ' + c('book') + ' books · ' + items.filter((x) => x.s === 'want').length + ' queued';
    if (state.view === 'stats') renderStats(main);
    else if (state.view === 'diary') renderTable(main, 'diary', diaryRows(true), 'entries');
    else if (state.view === 'lists') renderLists(main);
    else if (state.view === 'queue') renderTable(main, 'queue', items.filter((x) => x.s === 'want' && matches(x)).map((it) => ({ it, r: it.r, d: '' })), 'queued');
    else renderTable(main, 'library', items.filter((x) => x.s !== 'want' && matches(x)).map((it) => ({ it, r: it.r, d: it.d || it.added || '' })), 'entries');
  }

  // ---------- saving ----------
  const clean = (it) => JSON.parse(JSON.stringify(it));
  function setSync(s, text) { const el = $('#sync'); el.dataset.s = s; el.textContent = text; }
  function saveLocal() {
    try { localStorage.setItem(LOCAL_KEY, JSON.stringify([...over.values()])); } catch (e) { /* storage unavailable */ }
  }
  async function persist(it) {
    it = clean(it);
    if (db) {
      pending.set(it.id, it);
      rebuild(); render();
      try {
        await db.doc('items/' + it.id).set(it);
        over.set(it.id, it);
        setSync('on', 'Saved to GitHub');
      } catch (e) {
        over.set(it.id, it);
        setSync('error', 'Could not save: ' + (e && e.message ? e.message : 'unknown error') + ' The change is kept on this page and will be retried with your next save.');
      }
      pending.delete(it.id);
    } else {
      over.set(it.id, it);
      saveLocal();
    }
    rebuild(); render();
  }

  // ---------- item dialog ----------
  const F = { title: 'f-title', med: 'f-med', status: 'f-status', creator: 'f-creator', year: 'f-year', rating: 'f-rating', liked: 'f-liked', date: 'f-date', epw: 'f-epw', ept: 'f-ept', rev: 'f-rev', sn: 'f-sn', rw: 'f-rw', cp: 'f-cp', notes: 'f-notes', own: 'f-own', val: 'f-val', lists: 'f-lists' };
  const fv = (k) => $('#' + F[k]).value.trim();
  // The list picker offers only lists that already hold this type (a film entry sees film lists), in their groups.
  function syncAddList() {
    const med = $('#f-med').value;
    const names = allLists().filter((n) => items.some((x) => x.m === med && (x.lists || []).includes(n)));
    const placed = new Set(Object.values(groups).flat());
    const mine = names.filter((n) => !placed.has(n));
    const grouped = [...(mine.length ? [['Your lists', mine]] : []), ...Object.entries(groups).map(([g, arr]) => [g, arr.filter((n) => names.includes(n))]).filter(([, arr]) => arr.length)];
    $('#f-addlist').replaceChildren(h('option', { value: '', text: 'Choose a ' + ({ film: 'film', tv: 'TV', book: 'book' })[med] + ' list…' }), ...grouped.map(([g, arr]) => h('optgroup', { label: g }, arr.map((n) => h('option', { value: n, text: n })))));
  }
  function syncEpFields() { const tv = $('#f-med').value === 'tv'; $('#wrap-epw').hidden = !tv; $('#wrap-ept').hidden = !tv; $('#wrap-sn').hidden = !tv; $('#rw-label').textContent = $('#f-med').value === 'book' ? 'Reread' : 'Rewatch'; syncAddList(); }
  let picked = null;
  function openItem(it, vals) {
    editing = it || null;
    $('#dlg-title').textContent = it ? it.t : 'Add entry';
    $('#dlg-meta').textContent = it ? [it.pages ? it.pages + ' pages' : '', it.liked ? 'liked' : ''].filter(Boolean).join(' · ') : 'New entry';
    const set = (k, v) => { $('#' + F[k]).value = v == null ? '' : v; };
    const want = state.view === 'queue';
    set('title', it ? it.t : ''); set('med', it ? it.m : curMed() === 'all' ? 'film' : curMed());
    set('status', it ? it.s : want ? 'want' : 'done');
    set('creator', it ? it.c : ''); set('year', it ? it.y : ''); set('rating', it && it.r ? String(it.r) : '');
    set('date', it ? it.d || '' : want ? '' : today()); set('sn', ''); set('rw', ''); $('#f-datepick').value = ''; picked = null; $('#f-date').setCustomValidity('');
    set('epw', it && it.ep ? it.ep[0] : ''); set('ept', it && it.ep ? it.ep[1] : '');
    set('rev', it ? it.rev : ''); set('notes', it ? it.n : ''); set('cp', it && it.cp ? it.cp.join('; ') : '');
    $('#dellog-wrap').hidden = true; { const dl = $('#f-dellog'); dl.textContent = 'Remove this diary entry'; dl.dataset.armed = ''; }
    const setRating = (r) => { const sel = $('#f-rating'), v = r ? String(r) : ''; for (const o of [...sel.options]) if (o.dataset.extra) o.remove(); if (v && ![...sel.options].some((o) => o.value === v)) { const o = h('option', { value: v, text: stars(r) }); o.dataset.extra = '1'; sel.append(o); } sel.value = v; };
    setRating(it && it.r);
    set('liked', it && it.liked ? '1' : '');
    set('own', it && it.own ? '1' : ''); set('val', it && it.val ? it.val : '');
    set('lists', it ? (it.lists || []).join('; ') : state.view === 'lists' ? state.list : '');
    if (vals) for (const k in F) if (k in vals) set(k, vals[k]);
    syncEpFields();
    const logs = $('#dlg-logs');
    logs.replaceChildren();
    if (it && it.logs) for (const l of it.logs.slice().reverse()) {
      const head = (l.d || 'No date') + '   ' + (l.sn ? 'season ' + l.sn + '   ' : '') + (l.r ? stars(l.r) : 'no rating') + (l.rw ? (it.m === 'book' ? '   reread' : '   rewatch') : '');
      const rv = l.rev || (it.m !== 'tv' ? revOf(it, l) : '');
      const li = h('li', {}, [h('span', { class: 'lh', text: head }), ...(rv ? [h('span', { class: 'lr', text: rv })] : [])]);
      // Tap a watch to put its date, rating and review in the form.
      { li.tabIndex = 0; li.className = 'pick'; const pick = () => { picked = l; set('date', l.d || ''); set('sn', l.sn || ''); set('rw', l.rw ? '1' : '0'); $('#dellog-wrap').hidden = $('#f-save').hidden; { const dl = $('#f-dellog'); dl.textContent = 'Remove this diary entry'; dl.dataset.armed = ''; } setRating(l.r || (l.sn ? null : it.r)); set('rev', rv); for (const x of logs.children) x.classList.toggle('on', x === li); }; li.addEventListener('click', pick); li.addEventListener('keydown', (e) => { if (e.key === 'Enter') pick(); }); }
      logs.append(li);
    }
    if (it) for (const x of looseRevs(it).filter((x) => x !== it.rev || (it.logs || []).some((l) => l.rev))) logs.append(h('li', {}, [h('span', { class: 'lh', text: it.m === 'tv' ? 'Whole show' : 'No date' }), h('span', { class: 'lr', text: x })]));
    $('#rev-label').textContent = (it ? it.m : $('#f-med').value) === 'tv' ? 'Review (of the season above, or of the whole show if Season is blank)' : it && (it.logs || []).length > 1 ? 'Review for the date above' : 'Review';
    $('#logs-note').hidden = !it || it.s === 'want';
    const del = $('#f-delete'); del.hidden = !it; del.textContent = 'Delete'; del.dataset.armed = '';
    const dlg = $('#dlg-item');
    showDialog(dlg);
    for (const el of $('#item-form').querySelectorAll('input, select, textarea')) el.disabled = readonly;
    $('#f-save').hidden = readonly; if (readonly) del.hidden = true;
  }
  function saveForm(ev) {
    ev.preventDefault();
    if (readonly) return;
    const t = fv('title');
    if (!t) return;
    const date = normDate(fv('date')), dateEl = $('#f-date');
    dateEl.setCustomValidity(date == null ? 'Use a year, a year and month, or a full date: 2026, 2026-12 or 2026-12-28.' : '');
    if (date == null) { dateEl.reportValidity(); return; }
    dateEl.value = date;
    const m = fv('med');
    const y = parseInt(fv('year'), 10) || null;
    const it = editing ? clean(editing) : { src: 'manual', added: today() };
    if (!editing) {
      let id = I.makeId(m, t, y), k = 2;
      const taken = new Set(items.map((x) => x.id));
      while (taken.has(id)) id = I.makeId(m, t, y) + '_' + k++;
      it.id = id;
    }
    const prevDate = it.d || '', prevRev = it.rev || '', prevR = it.r;
    Object.assign(it, { t, m, y, s: fv('status'), r: parseFloat(fv('rating')) || null });
    const opt = (key, v) => { if (v) it[key] = v; else delete it[key]; };
    opt('c', fv('creator')); opt('d', fv('date')); opt('rev', fv('rev')); opt('n', fv('notes'));
    if (fv('liked')) it.liked = true; else delete it.liked;
    if (fv('own')) it.own = true; else if (m === 'book') it.own = false; else delete it.own; opt('val', Math.round((parseFloat(fv('val').replace(/[$,]/g, '')) || 0) * 100) / 100 || null);
    const ls = [...new Set(fv('lists').split(';').map((x) => x.trim()).filter(Boolean))];
    opt('lists', ls.length ? ls : null);
    { const cp = fv('cp').split(';').map((x) => x.trim()).filter(Boolean); opt('cp', cp.length ? cp : null); }
    const bl = base.get(it.id) && base.get(it.id).lists; opt('kl', bl && bl.length ? bl : null);
    if (m === 'tv' && (fv('epw') || fv('ept'))) it.ep = [parseInt(fv('epw'), 10) || 0, parseInt(fv('ept'), 10) || 0]; else if (m !== 'tv') delete it.ep;
    // A new date on a finished film is a new watch.
    // Every watch or read is its own diary entry with its own date, rating and review. The form edits the entry that
    // matches its date (and season, for TV); a date with no entry yet adds one, which is how a rewatch or reread is logged.
    if (it.s !== 'want') {
      const d = it.d || '', sn = m === 'tv' ? parseInt(fv('sn'), 10) || 0 : 0, rev = fv('rev'), rw = fv('rw');
      const key = (l) => (l.d || '') + '|' + (l.sn || 0), was = picked ? key(picked) : null;
      const logs = (it.logs || []).map((l) => ({ ...l }));
      // An entry that had only one date so far keeps it as its first diary entry.
      if (!logs.length && editing && (prevDate || (prevRev && m !== 'tv'))) { const l = { d: prevDate, r: prevR }; if (prevRev && m !== 'tv') l.rev = prevRev; logs.push(l); }
      // A film saved before reviews were kept per watch: its one review belongs to its latest watch.
      if (m === 'film' && !it.rv && prevRev && logs.length && !logs.some((l) => l.rev)) logs[logs.length - 1].rev = prevRev;
      // A picked entry can be given a new date or season; otherwise the date and season say which entry this is.
      let hit = (was != null && logs.find((l) => key(l) === was)) || logs.find((l) => key(l) === d + '|' + sn);
      let made = false;
      if (was != null && hit) { hit.d = d; if (sn) hit.sn = sn; else delete hit.sn; }
      if (hit) { if (it.r || !hit.sn) hit.r = it.r; if (rev !== prevRev || hit.rev || was != null) { if (rev) hit.rev = rev; else delete hit.rev; } }
      else if ((sn || d !== prevDate || !logs.length) && (d || rev || sn || rw === '1')) { hit = { d, r: it.r, rw: !!d && logs.some((l) => (l.sn || 0) === sn && (l.d || '') < d) }; if (sn) hit.sn = sn; if (rev && (rev !== prevRev || !logs.length || sn)) hit.rev = rev; logs.push(hit); made = true; }
      // Rewatch or reread is worked out for a later entry, and can be set by hand, which is how a first entry is marked as one.
      if (hit && rw) hit.rw = rw === '1';
      if (logs.length) {
        logs.sort((a, b) => ((a.d || '') < (b.d || '') ? -1 : (a.d || '') > (b.d || '') ? 1 : (a.sn || 0) - (b.sn || 0)));
        const last = logs[logs.length - 1], reviewed = logs.filter((l) => l.rev);
        it.logs = logs;
        if (last.d) it.d = last.d; else delete it.d;
        if (m === 'tv') {
          // A season's rating and review stay on the season; the show keeps its own.
          if (hit && (hit.sn || was != null)) { it.r = prevR; if (prevRev) it.rev = prevRev; else delete it.rev; }
          else if (made && hit.rev) { if (prevRev) it.rev = prevRev; else delete it.rev; }
        } else {
          if (hit && hit !== last) it.r = last.r || prevR || it.r;
          if (reviewed.length) it.rev = reviewed[reviewed.length - 1].rev; else if (hit) delete it.rev;
        }
        it.rv = 1;
      }
    }
    picked = null;
    $('#dlg-item').close();
    editing = null;
    persist(it);
  }

  // ---------- import ----------
  async function runImport() {
    const out = $('#imp-result');
    const btn = $('#imp-run');
    btn.disabled = true;
    try {
      const files = [];
      for (const f of $('#imp-files').files) files.push({ name: f.name, text: await f.text() });
      const pasted = $('#imp-paste').value;
      if (!files.length && !pasted.trim()) { out.textContent = 'Choose a file or paste text first.'; return; }
      const res = I.detect(files, pasted);
      const cur = new Map(items.map((x) => [x.id, x]));
      const lines = [];
      for (const r of res) {
        let added = 0, updated = 0, same = 0;
        const writes = [], sends = [];
        for (const imp of r.items) {
          const ex = cur.get(imp.id);
          if (!ex) { writes.push(imp); cur.set(imp.id, imp); added++; continue; }
          if (imp.src === 'list') { same++; continue; }
          const merged = I.merge(ex, imp);
          if (JSON.stringify(merged) === JSON.stringify(ex)) same++;
          else { writes.push(merged); cur.set(imp.id, merged); updated++; }
        }
        for (let i = 0; i < writes.length; i++) {
          out.textContent = lines.concat(r.kind + ': saving ' + (i + 1) + ' of ' + writes.length + '…').join('\n');
          const it = clean(writes[i]);
          over.set(it.id, it);
          if (db) sends.push(db.doc('items/' + it.id).set(it).catch(() => { if (!lines.includes('GitHub did not take this import.')) lines.push('GitHub did not take this import.'); }));
        }
        await Promise.all(sends);
        lines.push(r.kind + ': ' + r.items.length + ' read, ' + added + ' added, ' + updated + ' updated, ' + same + ' unchanged');
        out.textContent = lines.join('\n');
      }
      rebuild(); render();
    } catch (e) {
      out.textContent = 'The import stopped: ' + (e && e.message ? e.message : 'unknown error') + '. Nothing else was changed.';
    } finally { btn.disabled = false; }
  }

  // ---------- wiring ----------
  function goList(n) {
    const target = '#lists' + (n ? '/' + encodeURIComponent(n) : '');
    if (location.hash === target) { state.list = n; if (n) listSort(); render(); } else location.hash = target;
  }
  // An open dialog gets its own history step, so Back closes it instead of leaving the page.
  function showDialog(dlg) {
    if (dlg.open) return;
    dlg.showModal();
    try { history.pushState({ dlg: true }, ''); } catch (e) { /* history unavailable: the dialog still works */ }
  }
  function dialogClosed() { try { if (history.state && history.state.dlg) history.back(); } catch (e) { /* ignore */ } }
  // ---------- export ----------
  // Files other services can read back in: Letterboxd's import columns, Goodreads' own export columns, Serializd's own export rows.
  const csvCell = (v) => { const t = v == null ? '' : String(v); return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
  const csvText = (head, rows) => [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
  function exportRows(kind, pool, queued) {
    if (kind === 'letterboxd') {
      const head = ['Title', 'Year', 'Directors', 'Rating', 'WatchedDate', 'Rewatch', 'Review'], rows = [];
      for (const it of pool.filter((x) => x.m === 'film' && x.s === 'done')) {
        const logs = it.logs || [];
        if (logs.length) {
          logs.forEach((l) => rows.push([it.t, it.y || '', it.c || '', l.r || it.r || '', fullDate(l.d), l.d ? (l.rw ? 'true' : 'false') : '', revOf(it, l)]));
          for (const x of looseRevs(it)) rows.push([it.t, it.y || '', it.c || '', '', '', '', x]);
        } else rows.push([it.t, it.y || '', it.c || '', it.r || '', fullDate(it.d), it.d ? 'false' : '', it.rev || '']);
      }
      return { head, rows, name: 'letterboxd-import', limit: 900000 };
    }
    if (kind === 'goodreads') {
      const head = ['Book Id', 'Title', 'Author', 'My Rating', 'Number of Pages', 'Year Published', 'Date Read', 'Date Added', 'Bookshelves', 'Exclusive Shelf', 'My Review', 'Read Count', 'Owned Copies'];
      const shelf = { done: 'read', doing: 'currently-reading', want: 'to-read' }, slash = (d) => (d || '').replace(/-/g, '/');
      const rows = pool.filter((x) => x.m === 'book' && shelf[x.s] && (queued || x.s !== 'want')).map((it) => {
        const gid = /^b_\d+$/.test(it.id) ? it.id.slice(2) : '';
        return [gid, it.t, it.c || '', it.r || 0, it.pages || '', it.y || '', it.s === 'done' ? slash(fullDate(it.d)) : '', slash(fullDate(it.added || it.d)), shelf[it.s], shelf[it.s], mainRev(it), it.s === 'done' ? Math.max(1, (it.logs || []).length) : 0, it.own ? 1 + (it.cp || []).length : 0];
      });
      return { head, rows, name: 'goodreads-import' };
    }
    const head = ['type', 'media_type', 'tmdb_id', 'imdb_id', 'tvdb_id', 'title', 'year', 'season', 'episode', 'watched_at', 'rating', 'review', 'status'], rows = [];
    const at = (d) => (d ? fullDate(d) + 'T12:00:00Z' : ''), row = (type, mt, it, sn, d, r, rev, st) => rows.push([type, mt, '', '', '', it.t, it.y || '', sn || '', '', at(d), r ? Math.round(r * 2) : '', rev || '', st || '']);
    for (const it of pool.filter((x) => x.m === 'tv')) {
      if (it.s === 'want') { if (queued) row('watchlist', 'show', it); continue; }
      if (it.r) row('rating', 'show', it, '', it.d, it.r);
      if (it.rev) row('review', 'show', it, '', it.d, '', it.rev);
      for (const l of it.logs || []) { if (l.sn && l.r) row('rating', 'season', it, l.sn, l.d, l.r); if (l.sn && l.rev) row('review', 'season', it, l.sn, l.d, '', l.rev); }
      if (it.s === 'dropped') row('status', 'show', it, '', '', '', '', 'dropped');
    }
    return { head, rows, name: 'serializd-layout' };
  }
  async function runExport(kind) {
    const out = $('#imp-result');
    const pool = $('#exp-scope').value === 'changed' ? items.filter((x) => over.has(x.id) || pending.has(x.id)) : items;
    const { head, rows, name, limit } = exportRows(kind, pool, $('#exp-queued').checked);
    if (!rows.length) { out.textContent = 'Nothing to export with these choices.'; return; }
    // Letterboxd takes files up to 1 MB, so a long diary goes out in parts.
    const parts = [];
    let cur = [], size = 0;
    for (const r of rows) { const len = r.join(',').length + 8; if (limit && size + len > limit && cur.length) { parts.push(cur); cur = []; size = 0; } cur.push(r); size += len; }
    parts.push(cur);
    if ($('#exp-how').value === 'copy') {
      try { await navigator.clipboard.writeText(csvText(head, rows)); out.textContent = 'Copied ' + rows.length + ' rows. Paste them into a file that ends in .csv.' + (parts.length > 1 ? ' Letterboxd needs this split into ' + parts.length + ' files of under 1 MB; saving as files does that for you.' : ''); }
      catch (e) { out.textContent = 'The browser blocked copying. Try saving as a file.'; }
      return;
    }
    parts.forEach((p, i) => {
      const a = h('a', { href: URL.createObjectURL(new Blob([csvText(head, p)], { type: 'text/csv' })), download: name + (parts.length > 1 ? '-' + (i + 1) : '') + '.csv' });
      document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    });
    out.textContent = 'Saved ' + rows.length + ' rows' + (parts.length > 1 ? ' in ' + parts.length + ' files' : '') + '. If no download appeared, switch "Deliver as" to Copy.';
  }
  function route() {
    // The hash is the view, plus the open list if there is one (#lists/Name), so Back and the back swipe step out of a list.
    const raw = location.hash.slice(1), cut = raw.indexOf('/');
    let v = cut < 0 ? raw : raw.slice(0, cut);
    if (v === 'shelf') v = 'library';
    state.view = VIEWS.includes(v) ? v : 'library';
    if (state.view === 'lists') {
      let name = ''; try { name = cut < 0 ? '' : decodeURIComponent(raw.slice(cut + 1)); } catch (e) { name = ''; }
      if (name !== state.list) { state.list = name; if (name) listSort(); }
    }
    state.limit = 500;
    render();
  }
  function wire() {
    const sel = $('#f-rating');
    for (let r = 5; r >= 0.5; r -= 0.5) sel.append(h('option', { value: String(r), text: r.toFixed(1) }));
    window.addEventListener('hashchange', route);
    // A slim bar pins to the top once you have scrolled; tapping it (or the title) goes back up.
    const up = () => window.scrollTo({ top: 0, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    $('#totop').addEventListener('click', up);
    document.querySelector('header.top h1').addEventListener('click', up);
    const onScroll = () => { $('#totop').hidden = window.scrollY < 400; };
    window.addEventListener('scroll', onScroll, { passive: true }); onScroll();
    window.addEventListener('popstate', () => { for (const d of document.querySelectorAll('dialog[open]')) d.close(); });
    for (const d of document.querySelectorAll('dialog')) d.addEventListener('close', dialogClosed);
    $('#med').addEventListener('change', (e) => { state.med = e.target.value; render(); });
    for (const b of document.querySelectorAll('#kinds button')) b.addEventListener('click', () => { state.imed = b.dataset.m; state.limit = 500; render(); });
    $('#status').addEventListener('change', (e) => { state.status = e.target.value; render(); });
    $('#list').addEventListener('change', (e) => goList(e.target.value));
    $('#owned').addEventListener('change', (e) => { state.owned = e.target.checked; render(); });
    for (const r of ['0.5', '1', '1.5', '2', '2.5', '3', '3.5', '4', '4.5', '5']) for (const id of ['#ff-r1', '#ff-r2']) $(id).append(h('option', { value: r, text: r }));
    $('#btn-filters').addEventListener('click', () => { state.fopen = !state.fopen; render(); });
    $('#ff-clear').addEventListener('click', () => { state.f = {}; render(); });
    let ft;
    for (const k of FKEYS) {
      const el = $('#ff-' + k);
      el.addEventListener(el.type === 'checkbox' || el.tagName === 'SELECT' || el.type === 'date' ? 'change' : 'input', () => {
        const v = el.type === 'checkbox' ? el.checked : el.value.trim();
        if (v) state.f[k] = v; else delete state.f[k];
        clearTimeout(ft); ft = setTimeout(() => { state.limit = 500; render(); }, el.type === 'text' || el.type === 'number' ? 200 : 0);
      });
    }
    $('#f-addlist').addEventListener('change', (e) => { const v = e.target.value; if (!v) return; const inp = $('#f-lists'); const cur = inp.value.split(';').map((x) => x.trim()).filter(Boolean); if (!cur.includes(v)) cur.push(v); inp.value = cur.join('; '); e.target.value = ''; });
    let t;
    $('#q').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { state.q = e.target.value.trim(); render(); }, 120); });
    $('#btn-add').addEventListener('click', () => openItem(null));
    $('#btn-import').addEventListener('click', () => { $('#imp-result').textContent = ''; showDialog($('#dlg-import')); });
    $('#imp-close').addEventListener('click', () => $('#dlg-import').close());
    $('#imp-run').addEventListener('click', runImport);
    for (const b of document.querySelectorAll('[data-export]')) b.addEventListener('click', () => runExport(b.dataset.export));
    $('#imp-export').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(JSON.stringify(items)); $('#imp-result').textContent = 'Copied ' + items.length + ' entries to the clipboard.'; }
      catch (e) { $('#imp-result').textContent = 'The browser blocked copying. Try again from the full page.'; }
    });
    $('#f-med').addEventListener('change', syncEpFields);
    $('#f-cancel').addEventListener('click', () => { $('#dlg-item').close(); editing = null; });
    $('#f-datepick').addEventListener('change', (ev) => { if (ev.target.value) { $('#f-date').value = ev.target.value; $('#f-date').setCustomValidity(''); } });
    $('#f-date').addEventListener('input', (ev) => ev.target.setCustomValidity(''));
    $('#dlg-item').addEventListener('close', () => { editing = null; });
    $('#item-form').addEventListener('submit', saveForm);
    // Remove one diary entry (a single watch or read) and leave the rest of the item alone. Asks twice.
    $('#f-dellog').addEventListener('click', (e) => {
      const btn = e.currentTarget;
      if (!editing || !picked) return;
      if (!btn.dataset.armed) { btn.dataset.armed = '1'; btn.textContent = 'Tap again to remove this entry'; return; }
      const key = (l) => (l.d || '') + '|' + (l.sn || 0), was = key(picked);
      const it = clean(editing);
      // A film saved before reviews were kept per watch: put its one review on its latest watch first, so it leaves with that watch only.
      if (it.m === 'film' && !it.rv && it.rev && (it.logs || []).length && !it.logs.some((l) => l.rev)) it.logs[it.logs.length - 1].rev = it.rev;
      let gone = false;
      const logs = (it.logs || []).filter((l) => (gone || key(l) !== was ? true : ((gone = true), false)));
      const last = logs[logs.length - 1], reviewed = logs.filter((l) => l.rev);
      if (logs.length) it.logs = logs; else delete it.logs;
      if (last && last.d) it.d = last.d; else delete it.d;
      if (it.m !== 'tv') { if (last && last.r) it.r = last.r; if (reviewed.length) it.rev = reviewed[reviewed.length - 1].rev; else delete it.rev; }
      it.rv = 1;
      const bl = base.get(it.id) && base.get(it.id).lists; if (bl && bl.length) it.kl = bl;
      $('#dlg-item').close(); editing = null; picked = null;
      persist(it);
    });
    $('#f-delete').addEventListener('click', (e) => {
      const b = e.currentTarget;
      if (!editing) return;
      if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = 'Click again to delete'; return; }
      const it = editing;
      $('#dlg-item').close();
      persist({ id: it.id, deleted: true });
    });
  }

  // ---------- GitHub storage ----------
  // Everyone reads edits.json from the site. A signed-in owner writes it back through GitHub's API with a personal access token;
  // GitHub refuses the write for anyone whose token cannot push to the repository.
  const GH_KEY = 'medialibrary.github';
  function ghConfig() {
    let c = {};
    try { c = JSON.parse(localStorage.getItem(GH_KEY) || '{}'); } catch (e) { c = {}; }
    const host = location.hostname, seg = location.pathname.split('/').filter(Boolean)[0] || '', pages = /\.github\.io$/.test(host);
    return { owner: c.owner || (pages ? host.split('.')[0] : ''), repo: c.repo || (pages ? (seg && !/\.html$/.test(seg) ? seg : host) : ''), branch: c.branch || 'main', dir: c.dir || '', token: c.token || '' };
  }
  let gh = ghConfig(), ghSha = null, ghTimer = null, ghWait = null, ghDone = null, ghChain = Promise.resolve(), readonly = true;
  const ghDirty = new Map();
  const ghPath = () => (gh.dir ? gh.dir.replace(/^\/+|\/+$/g, '') + '/' : '') + 'edits.json';
  const ghApi = (p, opt = {}) => fetch('https://api.github.com/repos/' + encodeURIComponent(gh.owner) + '/' + encodeURIComponent(gh.repo) + p,
    { ...opt, headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + gh.token, 'X-GitHub-Api-Version': '2022-11-28', ...(opt.headers || {}) } });
  const b64e = (t) => { const b = new TextEncoder().encode(t); let o = ''; for (let k = 0; k < b.length; k += 0x8000) o += String.fromCharCode.apply(null, b.subarray(k, k + 0x8000)); return btoa(o); };
  const b64d = (t) => new TextDecoder().decode(Uint8Array.from(atob(t.replace(/\s/g, '')), (c) => c.charCodeAt(0)));
  async function ghRead() {
    const url = '/contents/' + ghPath() + '?ref=' + encodeURIComponent(gh.branch);
    const r = await ghApi(url, { cache: 'no-store' });
    if (r.status === 404) { ghSha = null; return []; }
    if (!r.ok) throw new Error('GitHub answered ' + r.status + ' when reading the saved edits.');
    const j = await r.json();
    ghSha = j.sha;
    let text = j.content ? b64d(j.content) : '';
    if (!text && j.size) text = await (await ghApi(url, { cache: 'no-store', headers: { Accept: 'application/vnd.github.raw+json' } })).text();
    const a = JSON.parse(text || '[]');
    return Array.isArray(a) ? a : [];
  }
  const takeRemote = (arr) => { over.clear(); for (const v of arr) if (v && v.id) over.set(v.id, v); };
  async function ghFlush() {
    const mine = new Map(ghDirty);
    ghDirty.clear();
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const merged = new Map(over);
        for (const [id, v] of mine) merged.set(id, v);
        const body = { message: 'Update ' + mine.size + (mine.size === 1 ? ' entry' : ' entries') + ' from the site', content: b64e(JSON.stringify([...merged.values()], null, 1) + '\n'), branch: gh.branch };
        if (ghSha) body.sha = ghSha;
        const r = await ghApi('/contents/' + ghPath(), { method: 'PUT', body: JSON.stringify(body) });
        if (r.ok) { ghSha = (await r.json()).content.sha; return; }
        // Another device saved first: take its copy, then put these changes on top and try again.
        if (r.status === 409 || r.status === 422) { takeRemote(await ghRead()); continue; }
        throw new Error('GitHub answered ' + r.status + ' when saving.');
      }
      throw new Error('GitHub kept refusing the save.');
    } catch (e) {
      for (const [id, v] of mine) if (!ghDirty.has(id)) ghDirty.set(id, v);
      throw e;
    }
  }
  // Same shape as the store the page was written for: db.doc('items/<id>').set(item). Saves are gathered for two seconds and sent as one commit.
  const ghStore = { doc: () => ({ set: (it) => {
    ghDirty.set(it.id, it);
    setSync('busy', 'Saving…');
    if (!ghWait) ghWait = new Promise((res, rej) => { ghDone = [res, rej]; });
    clearTimeout(ghTimer);
    ghTimer = setTimeout(() => {
      const [res, rej] = ghDone;
      ghWait = null;
      ghChain = ghChain.catch(() => {}).then(ghFlush);
      ghChain.then(res, rej);
    }, 2000);
    return ghWait;
  } }) };
  function setMode(edit) {
    readonly = !edit;
    db = edit ? ghStore : null;
    $('#btn-add').hidden = !edit; $('#btn-import').hidden = !edit; $('#btn-update').hidden = !edit;
    $('#btn-signin').textContent = edit ? 'Sign out' : 'Sign in';
    setSync(edit ? 'on' : 'local', edit ? 'Signed in · changes save to GitHub' : 'View only');
  }
  async function ghSignIn() {
    try {
      if (!gh.owner || !gh.repo) throw new Error('Fill in the owner and repository.');
      const r = await ghApi('');
      if (!r.ok) throw new Error(r.status === 401 ? 'GitHub did not accept that token.' : r.status === 404 ? 'That repository was not found with this token.' : 'GitHub answered ' + r.status + '.');
      const j = await r.json();
      if (!(j.permissions && j.permissions.push)) throw new Error('This token can read the repository but cannot write to it.');
      takeRemote(await ghRead());
      setMode(true); rebuild(); render();
      return '';
    } catch (e) {
      setMode(false);
      return e && e.message ? e.message : 'Could not sign in.';
    }
  }
  function wireSignIn() {
    $('#btn-signin').addEventListener('click', () => {
      if (!readonly) {
        if (ghDirty.size || ghWait) { setSync('busy', 'Still saving. Try again in a moment.'); return; }
        gh.token = '';
        try { localStorage.setItem(GH_KEY, JSON.stringify({ owner: gh.owner, repo: gh.repo, branch: gh.branch, dir: gh.dir })); } catch (e) { /* ignore */ }
        setMode(false); render();
        return;
      }
      $('#si-owner').value = gh.owner; $('#si-repo').value = gh.repo; $('#si-branch').value = gh.branch; $('#si-dir').value = gh.dir; $('#si-token').value = '';
      $('#si-result').textContent = '';
      showDialog($('#dlg-signin'));
    });
    $('#si-cancel').addEventListener('click', () => $('#dlg-signin').close());
    $('#btn-update').addEventListener('click', runUpdate);
    $('#up-close').addEventListener('click', () => $('#dlg-update').close());
    $('#up-apply').addEventListener('click', applyUpdate);
    $('#signin-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      gh = { owner: $('#si-owner').value.trim(), repo: $('#si-repo').value.trim(), branch: $('#si-branch').value.trim() || 'main', dir: $('#si-dir').value.trim(), token: $('#si-token').value.trim() };
      $('#si-result').textContent = 'Checking with GitHub…';
      const err = await ghSignIn();
      if (err) { $('#si-result').textContent = err; return; }
      try { localStorage.setItem(GH_KEY, JSON.stringify(gh)); } catch (e) { /* the token then lasts only until the tab closes */ }
      $('#dlg-signin').close();
    });
    window.addEventListener('beforeunload', (ev) => { if (ghDirty.size || ghWait) { ev.preventDefault(); ev.returnValue = ''; } });
  }
  // ---------- updates from Letterboxd, Goodreads and Serializd ----------
  // A GitHub Action in this repository (.github/workflows/sync.yml) fetches the three services and keeps what it finds in
  // sync/feed.json. Update starts that Action, waits for it, then offers the entries the diary does not have yet.
  const SRCNAME = { letterboxd: 'Letterboxd', goodreads: 'Goodreads', serializd: 'Serializd' };
  const feedPath = () => (gh.dir ? gh.dir.replace(/^\/+|\/+$/g, '') + '/' : '') + 'sync/feed.json';
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const lkey = (l) => (l.d || '') + '|' + (l.sn || 0);
  const surname = (c) => I.norm(String(c || '').split(/[,&]| and /)[0].trim().split(/\s+/).pop() || '');
  function feedTarget(e, pool) {
    if (e.m === 'film') return pool.get(I.makeId('film', e.t, e.y)) || null;
    if (e.m === 'tv') return pool.get(I.makeId('tv', e.t)) || null;
    const byId = pool.get('b_' + e.gid);
    if (byId) return byId;
    // A shelf book entered by hand has no Goodreads number: match it by title, and by author when both sides have one.
    const n = I.norm(e.t), n0 = I.norm(e.t.split(/[:(]/)[0]), sn = surname(e.c);
    for (const x of pool.values()) {
      if (x.m !== 'book' || /^b_\d+$/.test(x.id)) continue;
      const xn = I.norm(x.t), x0 = I.norm(x.t.split(/[:(]/)[0]);
      if (!(xn === n || (n0.length >= 4 && (x0 === n0 || xn === n0 || x0 === n)))) continue;
      if (sn && x.c && !I.norm(x.c).includes(sn)) continue;
      return x;
    }
    return null;
  }
  // What one fetched entry would change. Returns { it, what } with the item as it would be saved, or null when the diary already has it.
  function feedApply(e, cur) {
    let what = '';
    const it = cur ? clean(cur) : { id: e.m === 'book' ? 'b_' + e.gid : I.makeId(e.m, e.t, e.y), m: e.m, t: e.t, src: 'manual', added: e.added || today() };
    if (!cur) { if (e.y) it.y = e.y; if (e.c) it.c = e.c; if (e.pages) it.pages = e.pages; what = 'new title'; }
    if (e.shelf && e.shelf !== 'read') {
      if (cur && cur.s !== 'want') return null;
      it.s = 'doing';
      return { it, what: cur ? 'now reading' : 'new title, now reading' };
    }
    const logs = (it.logs || []).map((l) => ({ ...l }));
    // An entry that had only one date so far keeps it as its first diary entry.
    if (!logs.length && cur && cur.s !== 'want' && (cur.d || (cur.rev && cur.m !== 'tv'))) { const l = { d: cur.d || '', r: cur.r }; if (cur.rev && cur.m !== 'tv') l.rev = cur.rev; logs.push(l); }
    if (it.m === 'film' && !it.rv && it.rev && logs.length && !logs.some((l) => l.rev)) logs[logs.length - 1].rev = it.rev;
    let hit = logs.find((l) => lkey(l) === lkey(e));
    // Goodreads holds one read per book. A finished book with no date here is that same read, not a second one.
    if (!hit && e.m === 'book' && cur && cur.s === 'done' && (!e.d || logs.every((l) => !l.d))) {
      hit = logs[logs.length - 1];
      if (!hit) { hit = { d: '', r: cur.r }; logs.push(hit); }
    }
    if (hit) {
      const got = [];
      if (e.d && !hit.d) { hit.d = e.d; got.push('date'); }
      if (e.r && !hit.r) { hit.r = e.r; got.push('rating'); }
      if (e.rev && !hit.rev && !(it.m === 'tv' && it.rev === e.rev)) { hit.rev = e.rev; got.push('review'); }
      if (e.liked && !it.liked) got.push('like');
      if (!got.length) return null;
      what = 'adds ' + got.join(', ');
    } else {
      const l = { d: e.d || '', r: e.r || null, rw: e.rw != null ? !!e.rw : !!e.d && logs.some((x) => (x.sn || 0) === (e.sn || 0) && (x.d || '') < e.d) };
      if (e.sn) l.sn = e.sn;
      if (e.rev) l.rev = e.rev;
      logs.push(l);
      what = what || (l.rw ? (e.m === 'book' ? 'reread' : 'rewatch') : cur && cur.s === 'want' ? 'from your queue' : 'new entry');
    }
    logs.sort((a, b) => ((a.d || '') < (b.d || '') ? -1 : (a.d || '') > (b.d || '') ? 1 : (a.sn || 0) - (b.sn || 0)));
    const last = logs[logs.length - 1], reviewed = logs.filter((l) => l.rev);
    it.logs = logs;
    if (last.d) it.d = last.d;
    if (it.m === 'tv') {
      if (!it.s || it.s === 'want') it.s = 'doing';
      if (!it.r && !e.sn && e.r) it.r = e.r;
    } else {
      it.s = 'done';
      it.r = last.r || it.r || null;
      if (reviewed.length) it.rev = reviewed[reviewed.length - 1].rev;
    }
    if (e.liked) it.liked = true;
    it.rv = 1;
    const bl = base.get(it.id) && base.get(it.id).lists; if (bl && bl.length) it.kl = bl;
    return { it, what };
  }
  // Runs a set of fetched entries, oldest first, against the diary. Several entries for one title build on each other.
  function feedPlan(entries) {
    const pool = new Map(items.map((x) => [x.id, x])), changed = new Map(), rows = [];
    const sorted = entries.slice().sort((a, b) => ((a.d || '') < (b.d || '') ? -1 : (a.d || '') > (b.d || '') ? 1 : 0));
    for (const e of sorted) {
      if (!e || !e.t || !e.m) continue;
      const cur = feedTarget(e, pool);
      const res = feedApply(e, cur);
      if (!res) continue;
      pool.set(res.it.id, res.it); changed.set(res.it.id, res.it);
      rows.push({ e, what: res.what });
    }
    return { rows, changed: [...changed.values()] };
  }
  let feedRows = [];
  async function runUpdate() {
    const status = (t) => { $('#up-status').textContent = t; };
    const list = $('#up-list'), apply = $('#up-apply');
    list.replaceChildren(); apply.hidden = true; feedRows = [];
    showDialog($('#dlg-update'));
    if (readonly) { status('Sign in first.'); return; }
    let fresh = false, why = '';
    status('Asking GitHub to fetch the latest from Letterboxd, Goodreads and Serializd…');
    try {
      const t0 = Date.now();
      const r = await ghApi('/actions/workflows/sync.yml/dispatches', { method: 'POST', body: JSON.stringify({ ref: gh.branch }) });
      if (!r.ok) throw new Error(r.status === 403 ? 'your token is not allowed to start Actions; give it the "Actions: read and write" permission' : r.status === 404 ? 'GitHub could not find sync.yml, or your token lacks the "Actions: read and write" permission' : 'GitHub answered ' + r.status);
      let runId = null;
      try { const j = await r.json(); runId = (j && j.workflow_run_id) || null; } catch (e) { /* older answers have no body */ }
      for (let i = 0; i < 50 && !fresh; i++) {
        await wait(i < 4 ? 2500 : 4000);
        if (!runId) {
          const lr = await ghApi('/actions/workflows/sync.yml/runs?event=workflow_dispatch&per_page=5&t=' + Date.now(), { cache: 'no-store' });
          if (lr.ok) { const run = ((await lr.json()).workflow_runs || []).find((x) => Date.parse(x.created_at) >= t0 - 60000); if (run) runId = run.id; }
          status('Waiting for GitHub to start the fetch…');
          continue;
        }
        const rr = await ghApi('/actions/runs/' + runId + '?t=' + Date.now(), { cache: 'no-store' });
        if (!rr.ok) continue;
        const run = await rr.json();
        status('GitHub is fetching… (' + String(run.status).replace(/_/g, ' ') + ')');
        if (run.status === 'completed') { if (run.conclusion !== 'success') throw new Error('the fetch run ended as "' + run.conclusion + '"; see the Actions tab of the repository'); fresh = true; }
      }
      if (!fresh) throw new Error('GitHub took too long; the run may still finish, so try again in a minute');
    } catch (e) { why = e && e.message ? e.message : 'unknown error'; }
    let feed = null;
    try {
      const fr = await ghApi('/contents/' + feedPath() + '?ref=' + encodeURIComponent(gh.branch) + '&t=' + Date.now(), { cache: 'no-store', headers: { Accept: 'application/vnd.github.raw+json' } });
      if (fr.ok) feed = JSON.parse(await fr.text());
    } catch (e) { feed = null; }
    if (!feed) { status('No fetched updates to show.' + (why ? '\nA fresh fetch could not run: ' + why + '.' : '\nThe fetch has not produced sync/feed.json yet.')); return; }
    const lines = [fresh ? 'Fetched just now.' : 'A fresh fetch could not run: ' + why + '.\nShowing what the last run found' + (feed.updated ? ' on ' + String(feed.updated).slice(0, 10) : '') + '.'];
    for (const k of Object.keys(SRCNAME)) {
      const s = (feed.sources || {})[k];
      lines.push(SRCNAME[k] + ': ' + (!s ? 'not fetched yet' : s.ok === null ? 'turned off' : s.ok ? 'read ' + s.read + (s.read === 1 ? ' entry' : ' entries') : 'failed (' + (s.error || 'unknown error') + ')' + (s.at ? ', last worked ' + String(s.at).slice(0, 10) : '')));
    }
    const plan = feedPlan(feed.entries || []);
    feedRows = plan.rows;
    if (!plan.rows.length) { lines.push('', 'Nothing new. The diary already has everything that was fetched.'); status(lines.join('\n')); return; }
    lines.push('', plan.rows.length + (plan.rows.length === 1 ? ' update' : ' updates') + ' not in the diary yet. Untick any you do not want.');
    status(lines.join('\n'));
    const count = () => { const n = [...list.querySelectorAll('input')].filter((x) => x.checked).length; apply.textContent = 'Add ' + n + ' to the diary'; apply.disabled = !n; };
    plan.rows.slice().reverse().forEach((row, i) => {
      const e = row.e, idx = plan.rows.length - 1 - i;
      const box = h('input', { type: 'checkbox', checked: true, 'data-i': idx, onchange: count });
      const head = [e.d || 'No date', e.t + (e.sn ? ' · season ' + e.sn : '') + (e.m === 'film' && e.y ? ' (' + e.y + ')' : ''), e.r ? stars(e.r) : '', row.what, SRCNAME[e.src] || ''].filter(Boolean).join('   ');
      list.append(h('label', { class: 'up-row' }, box, h('span', {}, h('span', { class: 'lh', text: head }), e.rev ? h('span', { class: 'lr', text: e.rev }) : null)));
    });
    apply.hidden = false; count();
  }
  async function applyUpdate() {
    const apply = $('#up-apply'), picked = [...$('#up-list').querySelectorAll('input')].filter((x) => x.checked).map((x) => feedRows[+x.dataset.i].e);
    if (!picked.length || readonly) return;
    apply.disabled = true;
    const plan = feedPlan(picked);
    $('#up-status').textContent = 'Saving ' + plan.changed.length + (plan.changed.length === 1 ? ' title…' : ' titles…');
    await Promise.all(plan.changed.map((it) => persist(it)));
    $('#up-list').replaceChildren(); apply.hidden = true; feedRows = [];
    $('#up-status').textContent = 'Added ' + plan.rows.length + (plan.rows.length === 1 ? ' update' : ' updates') + ' to the diary. ' + $('#sync').textContent + '.';
  }
  async function connect() {
    wireSignIn();
    let edits = [];
    try { const r = await fetch('edits.json?t=' + Date.now(), { cache: 'no-store' }); if (r.ok) edits = await r.json(); } catch (e) { edits = []; }
    takeRemote(Array.isArray(edits) ? edits : []);
    setMode(false); rebuild(); render();
    if (gh.token) { const err = await ghSignIn(); if (err) setSync('error', 'Sign-in failed: ' + err); }
  }
  async function start(hot) {
    wire();
    const hs = hot && hot.state;
    if (hs) {
      for (const k of ['med', 'imed', 'q', 'status', 'list']) if (typeof hs[k] === 'string') state[k] = hs[k];
      if (hs.f && typeof hs.f === 'object') state.f = { ...hs.f }; state.fopen = !!hs.fopen;
      state.owned = !!hs.owned;
      if (VIEWS.includes(hs.view)) state.view = hs.view;
      if (hs.sorts) for (const v of ['library', 'queue', 'lists', 'diary']) if (hs.sorts[v] && COL[hs.sorts[v].k]) state.sorts[v] = hs.sorts[v];
      $('#q').value = state.q;
    }
    try {
      const lib = await (await fetch('library.json', { cache: 'no-cache' })).json();
      for (const it of lib) base.set(it.id, it);
      try { extras = await (await fetch('extras.json', { cache: 'no-cache' })).json(); } catch (e) { extras = {}; }
      try { groups = await (await fetch('groups.json', { cache: 'no-cache' })).json(); } catch (e) { groups = {}; }
      try { renames = await (await fetch('renames.json', { cache: 'no-cache' })).json(); } catch (e) { renames = {}; }
    } catch (e) {
      $('#main').replaceChildren(h('p', { class: 'empty', text: 'The library file did not load. Reload the page to try again.' }));
    }
    rebuild();
    if (hs) render(); else route();
    if (hot && hot.draft) openItem(hot.draft.id ? items.find((x) => x.id === hot.draft.id) || null : null, hot.draft.vals);
    connect();
  }

  const hot = window.claude && window.claude.hot;
  if (hot && hot.snapshot) {
    hot.snapshot(() => {
      const snap = { state: { view: state.view, med: state.med, imed: state.imed, q: state.q, status: state.status, list: state.list, f: state.f, fopen: state.fopen, owned: state.owned, sorts: state.sorts } };
      if ($('#dlg-item').open) { const vals = {}; for (const k in F) vals[k] = $('#' + F[k]).value; snap.draft = { id: editing ? editing.id : null, vals }; }
      return snap;
    });
  }
  if (hot && hot.ready) hot.ready(start); else start((hot && hot.data) || {});
})();
