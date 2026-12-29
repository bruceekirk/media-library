// Importers shared by the page and the build script.
// Each returns an array of partial items: {id, m, t, ...}. m is film | tv | book.
(function (root) {
  function parseCSV(text) {
    const rows = [];
    let row = [], cur = '', q = false;
    text = text.replace(/^\uFEFF/, '');
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; }
        else cur += ch;
      } else if (ch === '"') q = true;
      else if (ch === ',') { row.push(cur); cur = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(cur); cur = '';
        if (row.length > 1 || row[0] !== '') rows.push(row);
        row = [];
      } else cur += ch;
    }
    if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
    if (!rows.length) return { header: [], rows: [] };
    const header = rows[0].map((h) => h.trim());
    return {
      header,
      rows: rows.slice(1).map((r) => {
        const o = {};
        header.forEach((h, i) => { o[h] = (r[i] || '').trim(); });
        return o;
      }),
    };
  }

  function norm(s) {
    return String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  }
  function makeId(m, title, year) {
    const base = m[0] + '_' + (norm(title).slice(0, 60) || 'untitled');
    return m === 'film' && year ? base + '_' + year : base;
  }
  const num = (v) => { const n = parseFloat(v); return isFinite(n) && n > 0 ? n : null; };

  // Letterboxd export: any of diary.csv, ratings.csv, watched.csv, reviews.csv,
  // likes/films.csv, watchlist.csv. files = [{name, text}].
  function letterboxd(files) {
    const items = new Map();
    const get = (r) => {
      const y = parseInt(r.Year, 10) || null;
      const id = makeId('film', r.Name, y);
      if (!items.has(id)) items.set(id, { id, m: 'film', t: r.Name, y, src: 'letterboxd' });
      return items.get(id);
    };
    for (const f of files) {
      const { header, rows } = parseCSV(f.text);
      const base = f.name.split(/[\\/]/).pop().toLowerCase();
      const has = (h) => header.includes(h);
      if (!has('Name') || !has('Letterboxd URI')) continue;
      if (has('Review')) {
        for (const r of rows) {
          if (!r.Name) continue;
          const it = get(r); it.s = 'done';
          const d = r['Watched Date'] || r.Date;
          if (r.Review) (it._revs = it._revs || []).push({ d: r['Watched Date'] || '', rev: r.Review, r: num(r.Rating) });
        }
      } else if (has('Watched Date')) {
        for (const r of rows) {
          if (!r.Name) continue;
          const it = get(r); it.s = 'done';
          (it.logs = it.logs || []).push({ d: r['Watched Date'] || r.Date, r: num(r.Rating), rw: r.Rewatch === 'Yes' });
        }
      } else if (has('Rating')) {
        for (const r of rows) { if (!r.Name) continue; const it = get(r); it.s = 'done'; it.r = num(r.Rating); it.added = it.added || r.Date; }
      } else if (base === 'watchlist.csv') {
        for (const r of rows) { if (!r.Name) continue; const it = get(r); if (!it.s) it.s = 'want'; }
      } else if (base === 'films.csv') {
        for (const r of rows) { if (!r.Name) continue; get(r).liked = true; }
      } else {
        for (const r of rows) { if (!r.Name) continue; const it = get(r); it.s = 'done'; it.added = it.added || r.Date; }
      }
    }
    const out = [];
    for (const it of items.values()) {
      // Each review belongs to the watch it was written for; one with no watch date becomes an undated diary entry.
      // it.rev stays the most recent review.
      if (it._revs) {
        for (const v of it._revs) {
          const l = v.d && (it.logs || []).find((x) => x.d === v.d && !x.rev);
          if (l) l.rev = v.rev; else (it.logs = it.logs || []).push({ d: v.d || '', r: v.r, rw: false, rev: v.rev });
        }
        delete it._revs;
      }
      if (it.logs) {
        it.logs.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
        const last = it.logs[it.logs.length - 1].d; if (last) it.d = last;
        const rv = it.logs.filter((x) => x.rev); if (rv.length) it.rev = rv[rv.length - 1].rev;
        it.rv = 1;
      }
      out.push(it);
    }
    return out;
  }

  const GR_STATUS = { read: 'done', 'currently-reading': 'doing', 'to-read': 'want', 'did-not-finish': 'dropped' };
  function goodreads(text) {
    const { header, rows } = parseCSV(text);
    if (!header.includes('Book Id') || !header.includes('Exclusive Shelf')) return [];
    return rows.filter((r) => r['Book Id'] && r.Title).map((r) => {
      const it = {
        id: 'b_' + r['Book Id'], m: 'book', t: r.Title, c: r.Author.replace(/\s+/g, ' '),
        y: parseInt(r['Original Publication Year'], 10) || parseInt(r['Year Published'], 10) || null,
        r: num(r['My Rating']), s: GR_STATUS[r['Exclusive Shelf']] || 'done', src: 'goodreads',
      };
      if (r['Date Read']) it.d = r['Date Read'].replace(/\//g, '-');
      if (r['Date Added']) it.added = r['Date Added'].replace(/\//g, '-');
      if (r['My Review']) it.rev = r['My Review'].replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '');
      const pages = parseInt(r['Number of Pages'], 10);
      if (pages) it.pages = pages;
      if (r.Binding) it.fmt = r.Binding;
      return it;
    });
  }

  // Text copied from Serializd's "Time Stats Breakdown" page.
  function serializd(text) {
    const out = new Map();
    const re = /\[Poster for (.+?)\]\(https:\/\/www\.serializd\.com\/show\/[^)\s]+\)\s*\n[^\n]*\n[^\n]*\n\s*(\d+)\s*\/\s*(\d+)\s*eps\s*(?:(\d+)h)?\s*(?:(\d+)m)?/g;
    let m;
    while ((m = re.exec(text))) {
      const t = m[1].trim(), w = +m[2], tot = +m[3];
      const id = makeId('tv', t);
      if (out.has(id)) continue;
      const it = { id, m: 'tv', t, s: w === 0 ? 'want' : w >= tot ? 'done' : 'doing', ep: [w, tot], src: 'serializd' };
      const mins = (+m[4] || 0) * 60 + (+m[5] || 0);
      if (mins) it.mins = mins;
      out.set(id, it);
    }
    return [...out.values()];
  }

  // Serializd's CSV export: one row per episode watch, rating, review, watchlist or status entry.
  // Episode rows in the export can be incomplete, so merge() keeps a known episode total and status.
  function serializdCsv(text) {
    const { header, rows } = parseCSV(text);
    if (!header.includes('tmdb_id') || !header.includes('watched_at')) return [];
    const shows = new Map();
    const half = (v) => { const n = parseFloat(v); return isFinite(n) && n > 0 ? n / 2 : null; };
    for (const r of rows) {
      if (!r.title) continue;
      const id = makeId('tv', r.title);
      if (!shows.has(id)) shows.set(id, { t: r.title, y: null, eps: new Set(), seasons: new Map(), last: '', r: null, rev: '', flag: '' });
      const s = shows.get(id);
      const y = parseInt(r.year, 10);
      if (y && (!s.y || y < s.y)) s.y = y;
      const d = (r.watched_at || '').slice(0, 10);
      const season = (n) => { if (!s.seasons.has(n)) s.seasons.set(n, { sn: +n || 0, d: '', r: null, rev: '' }); return s.seasons.get(n); };
      if (r.media_type === 'episode' && (r.type === 'watch' || r.type === 'rewatch')) { s.eps.add(r.season + 'x' + r.episode); if (d > s.last) s.last = d; }
      else if (r.media_type === 'season' && r.type === 'rating') { const x = season(r.season); x.r = half(r.rating); if (d > x.d) x.d = d; }
      else if (r.media_type === 'season' && r.type === 'review') { const x = season(r.season); x.rev = r.review; if (d > x.d) x.d = d; }
      else if (r.media_type === 'show' && r.type === 'rating') s.r = half(r.rating);
      else if (r.media_type === 'show' && r.type === 'review') s.rev = r.review;
      else if (r.type === 'watchlist') s.flag = s.flag || 'want';
      else if (r.type === 'status' && r.status === 'dropped') s.flag = 'dropped';
    }
    const out = [];
    for (const [id, s] of shows) {
      const seasons = [...s.seasons.values()].sort((a, b) => a.sn - b.sn);
      const rated = seasons.filter((x) => x.r);
      const it = { id, m: 'tv', t: s.t, src: 'serializd', ep: [s.eps.size, 0] };
      if (s.y) it.y = s.y;
      it.r = s.r || (rated.length ? Math.round(rated.reduce((a, x) => a + x.r, 0) / rated.length * 2) / 2 : null);
      it.s = s.flag === 'dropped' ? 'dropped' : s.flag === 'want' && !s.eps.size ? 'want' : 'doing';
      const logs = seasons.filter((x) => x.d).map((x) => (x.rev ? { d: x.d, r: x.r, sn: x.sn, rev: x.rev.trim() } : { d: x.d, r: x.r, sn: x.sn })).sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : a.sn - b.sn));
      if (logs.length) { it.logs = logs; it.d = logs[logs.length - 1].d; }
      else if (s.last) it.d = s.last;
      // Season reviews sit on their season's diary entry; it.rev is the review of the whole show.
      const rev = [s.rev.trim()].concat(seasons.filter((x) => x.rev && !x.d).map((x) => 'S' + x.sn + ': ' + x.rev.trim())).filter(Boolean).join('\n');
      if (rev) it.rev = rev;
      it.rv = 1;
      out.push(it);
    }
    return out;
  }

  // Lay an imported item over an existing one. Returns the merged item.
  function merge(ex, imp) {
    if (!ex) return imp;
    const m = { ...ex, ...imp, src: ex.src };
    if (imp.m === 'tv' && imp.ep && !imp.ep[1] && ex.ep && ex.ep[1]) {
      m.ep = ex.ep;
      if (imp.s === 'doing' || (imp.s === 'want' && ex.s !== 'want')) m.s = ex.s;
    }
    if (imp.r == null && ex.r != null) m.r = ex.r;
    return m;
  }

  // A plain list: Title, Year, Type (Film/TV/Book), Notes, optional "Added from", optional Done.
  function list(text) {
    const { header, rows } = parseCSV(text);
    if (!header.includes('Title')) return [];
    const out = new Map();
    for (const r of rows) {
      if (!r.Title) continue;
      const ty = (r.Type || 'Film').toLowerCase();
      const m = ty.startsWith('tv') || ty.startsWith('show') ? 'tv' : ty.startsWith('book') ? 'book' : 'film';
      const y = parseInt(r.Year, 10) || null;
      const id = makeId(m, r.Title, y);
      const note = [y && m === 'tv' ? String(y) : '', r.Notes || ''].filter(Boolean).join(': ');
      if (out.has(id)) { const p = out.get(id); if (note) p.n = p.n ? p.n + '\n' + note : note; continue; }
      const it = { id, m, t: r.Title, y, s: r.Done ? 'done' : 'want', src: 'list' };
      if (m === 'tv' ? note : r.Notes) it.n = m === 'tv' ? note : r.Notes;
      if (r['Added from']) it.from = r['Added from'];
      out.set(id, it);
    }
    return [...out.values()];
  }

  // Work out what a dropped file or pasted text is, and import it.
  function detect(files, pasted) {
    const res = [];
    const lb = [];
    for (const f of files) {
      const head = f.text.slice(0, 400);
      if (head.includes('Book Id') && head.includes('Exclusive Shelf')) res.push({ kind: 'Goodreads', items: goodreads(f.text) });
      else if (head.includes('tmdb_id') && head.includes('watched_at')) res.push({ kind: 'Serializd', items: serializdCsv(f.text) });
      else if (head.includes('Letterboxd URI')) lb.push(f);
      else if (/(^|,)Title(,|\r|\n)/.test(head.split('\n')[0])) res.push({ kind: 'List', items: list(f.text) });
      else res.push({ kind: 'Not recognised: ' + f.name, items: [] });
    }
    if (lb.length) res.push({ kind: 'Letterboxd', items: letterboxd(lb) });
    if (pasted && pasted.trim()) {
      const s = serializd(pasted);
      res.push({ kind: s.length ? 'Serializd' : 'Pasted text not recognised', items: s });
    }
    return res;
  }

  const api = { parseCSV, norm, makeId, letterboxd, goodreads, serializd, serializdCsv, merge, list, detect };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.Importers = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
