// Fetches recent diary activity from Letterboxd, Goodreads and Serializd and adds it to sync/feed.json.
// Runs in a GitHub Action (see .github/workflows/sync.yml). The site's Update button reads feed.json and
// offers the entries that are not in the diary yet. Nothing here changes the library or your saved edits.
//
// The feeds only show recent activity (Letterboxd: about the last 10 films), so feed.json keeps everything it has
// ever seen. It runs only when asked, so press Update before more entries than that have piled up.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FEED = path.join(HERE, 'feed.json');
const UA = 'media-library-sync/1.0 (personal feed reader for one account)';
const KEEP = 3000;

// ---------- small helpers ----------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…', mdash: '—', ndash: '–' };
export const decode = (s) => String(s || '')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
  .replace(/&([a-z]+);/gi, (m, n) => (n.toLowerCase() in ENT ? ENT[n.toLowerCase()] : m));
// Review HTML to plain text: paragraphs and line breaks become new lines, every other tag goes.
export const plain = (html) => decode(String(html || '')
  .replace(/<\s*br\s*\/?>/gi, '\n').replace(/<\/p\s*>/gi, '\n\n').replace(/<[^>]+>/g, ''))
  .replace(/[ \t]*\n[ \t]*/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
// The text of one tag inside a block of XML, with or without CDATA.
export function tag(block, name) {
  const m = new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + name + '>').exec(block);
  if (!m) return '';
  const c = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(m[1]);
  return (c ? c[1] : decode(m[1])).trim();
}
// A short text field (title, author): entities are decoded even inside CDATA.
export function text(block, name) {
  return decode(tag(block, name)).replace(/\s+/g, ' ').trim();
}
export const itemsOf = (xml) => [...String(xml).matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/g)].map((m) => m[1]);
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
// A calendar date as written, without shifting it across time zones: "Sat, 15 Feb 2026 00:00:00 -0800" -> 2026-02-15.
export function day(s) {
  s = String(s || '').trim();
  let m = /(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(s);
  if (m) return m[1] + '-' + m[2].padStart(2, '0') + '-' + m[3].padStart(2, '0');
  m = /(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?,?\s+(\d{4})/.exec(s) || null;
  if (m && MON[m[2].toLowerCase()]) return m[3] + '-' + String(MON[m[2].toLowerCase()]).padStart(2, '0') + '-' + m[1].padStart(2, '0');
  m = /([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/.exec(s);
  if (m && MON[m[1].toLowerCase()]) return m[3] + '-' + String(MON[m[1].toLowerCase()]).padStart(2, '0') + '-' + m[2].padStart(2, '0');
  return '';
}
const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) && n > 0 ? n : null; };
async function get(url, headers = {}) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, ...headers }, redirect: 'follow', signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error('answered ' + r.status);
  return r.text();
}

// ---------- Letterboxd: member RSS feed ----------
export function parseLetterboxd(xml) {
  const out = [];
  for (const it of itemsOf(xml)) {
    const guid = tag(it, 'guid');
    const title = text(it, 'letterboxd:filmTitle');
    if (!title || /^letterboxd-list-/.test(guid)) continue;          // lists are not diary entries
    let rev = plain(tag(it, 'description').replace(/<p>\s*<img[^>]*>\s*<\/p>/i, ''));
    if (/^Watched on \w+,? \w+ \d{1,2}, \d{4}\.?$/.test(rev)) rev = '';   // what Letterboxd writes when there is no review
    const e = { src: 'letterboxd', key: guid || 'lb-' + title + '-' + tag(it, 'letterboxd:watchedDate'), m: 'film', t: title,
      y: parseInt(tag(it, 'letterboxd:filmYear'), 10) || null, d: day(tag(it, 'letterboxd:watchedDate')), r: num(tag(it, 'letterboxd:memberRating')),
      rw: tag(it, 'letterboxd:rewatch') === 'Yes', liked: tag(it, 'letterboxd:memberLike') === 'Yes' };
    if (rev) e.rev = rev;
    const tm = tag(it, 'tmdb:movieId'); if (tm) e.tmdb = tm;
    out.push(e);
  }
  return out;
}

// ---------- Goodreads: shelf RSS feed ----------
export function parseGoodreads(xml, shelf) {
  const out = [];
  for (const it of itemsOf(xml)) {
    const id = tag(it, 'book_id');
    const title = text(it, 'title');
    if (!id || !title) continue;
    const e = { src: 'goodreads', key: 'gr-' + id + '-' + shelf, m: 'book', gid: id, t: title, c: text(it, 'author_name'),
      y: parseInt(tag(it, 'book_published'), 10) || null, d: shelf === 'read' ? day(tag(it, 'user_read_at')) : '', r: num(tag(it, 'user_rating')),
      added: day(tag(it, 'user_date_added')), shelf };
    const pages = parseInt(tag(it, 'num_pages'), 10); if (pages) e.pages = pages;
    const rev = plain(tag(it, 'user_review')); if (rev) e.rev = rev;
    out.push(e);
  }
  return out;
}

// ---------- Serializd: the site's own diary endpoint (unofficial, off unless enabled in config.json) ----------
export function parseSerializd(json) {
  const list = Array.isArray(json) ? json : json.reviews || json.diary || [];
  const out = [];
  for (const x of list) {
    if (!x || !x.showName || x.episodeNumber) continue;               // episode logs are not diary entries here
    const sn = /(\d+)/.exec(x.seasonName || '');
    const e = { src: 'serializd', key: 'sz-' + (x.id != null ? x.id : x.showId + '-' + x.seasonId + '-' + x.dateAdded), m: 'tv', t: x.showName,
      y: parseInt(String(x.showPremiereDate || '').slice(0, 4), 10) || null, d: day(x.backdate || x.dateAdded), r: x.rating ? x.rating / 2 : null, rw: !!x.isRewatched };
    if (sn && !/special/i.test(x.seasonName)) e.sn = +sn[1];
    if (x.reviewText && x.reviewText.trim()) e.rev = plain(x.reviewText);
    out.push(e);
  }
  return out;
}

// ---------- run ----------
async function main() {
  const cfg = JSON.parse(await readFile(path.join(HERE, 'config.json'), 'utf8'));
  let feed = { entries: [], sources: {} };
  try { feed = JSON.parse(await readFile(FEED, 'utf8')); } catch { /* first run */ }
  const byKey = new Map((feed.entries || []).map((e) => [e.key, e]));
  const now = new Date().toISOString();
  const sources = { ...(feed.sources || {}) };
  const run = async (name, fn) => {
    const c = cfg[name];
    if (!c || !c.enabled) { sources[name] = { ok: null, note: 'turned off in sync/config.json' }; return; }
    try {
      const got = await fn(c);
      let fresh = 0;
      for (const e of got) { if (!byKey.has(e.key)) fresh++; byKey.set(e.key, { ...e, seen: (byKey.get(e.key) || {}).seen || now }); }
      sources[name] = { ok: true, at: now, read: got.length, fresh };
      console.log(name + ': read ' + got.length + ', ' + fresh + ' not seen before');
    } catch (err) {
      sources[name] = { ...(sources[name] || {}), ok: false, tried: now, error: String(err && err.message ? err.message : err).slice(0, 300) };
      console.log(name + ': FAILED, ' + sources[name].error);
    }
  };
  await run('letterboxd', async (c) => parseLetterboxd(await get('https://letterboxd.com/' + encodeURIComponent(c.user) + '/rss/')));
  await run('goodreads', async (c) => {
    const all = [];
    for (const shelf of c.shelves || ['read']) {
      const url = 'https://www.goodreads.com/review/list_rss/' + encodeURIComponent(c.userId) + '?shelf=' + encodeURIComponent(shelf) + (c.key ? '&key=' + encodeURIComponent(c.key) : '');
      const xml = await get(url, { Accept: 'application/rss+xml, application/xml, text/xml' });
      if (!/<rss|<channel/.test(xml)) throw new Error('did not return a feed for the ' + shelf + ' shelf (is the profile public?)');
      all.push(...parseGoodreads(xml, shelf));
    }
    return all;
  });
  await run('serializd', async (c) => {
    const url = c.base.replace(/\/+$/, '') + '/user/' + encodeURIComponent(c.user) + '/diary';
    const text = await get(url, { Accept: 'application/json', 'X-Requested-With': 'serializd_vercel', Referer: 'https://www.serializd.com/user/' + encodeURIComponent(c.user) + '/diary' });
    let json; try { json = JSON.parse(text); } catch { throw new Error('did not return JSON'); }
    return parseSerializd(json);
  });
  const entries = [...byKey.values()].sort((a, b) => ((b.d || b.seen || '') < (a.d || a.seen || '') ? -1 : 1)).slice(0, KEEP);
  const next = JSON.stringify({ updated: now, sources, entries }, null, 1) + '\n';
  // Only the entries and each source's state matter for "did anything change"; the timestamps always differ.
  const strip = (f) => JSON.stringify({ e: f.entries || [], s: Object.fromEntries(Object.entries(f.sources || {}).map(([k, v]) => [k, [v.ok, v.error || '']])) });
  if (strip(feed) === strip({ entries, sources })) { console.log('nothing new; feed.json left as it is'); return; }
  await writeFile(FEED, next);
  console.log('feed.json now holds ' + entries.length + ' entries');
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e); process.exit(1); });
