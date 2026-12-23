import { TMDB_KEY, FIREBASE } from './config.js';

// ?ukazka = předváděcí režim: vlastní videa přes celou obrazovku, nic se neukládá do databáze
const DEMO = new URLSearchParams(location.search).has('ukazka');
const IMG = 'https://image.tmdb.org/t/p/';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rid = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('');
const ls = {
  get(k, d) { try { const v = localStorage.getItem((DEMO ? 'dvu_' : 'dv_') + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem((DEMO ? 'dvu_' : 'dv_') + k, JSON.stringify(v)); } catch {} }
};

const ICON = {
  heart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M12 20C4 14 3 9 6 6.5 8.5 4.5 11 6 12 8c1-2 3.5-3.5 6-1.5 3 2.5 2 7.5-6 13.5z"/></svg>',
  eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M2 12c3-6 17-6 20 0-3 6-17 6-20 0z"/><circle cx="12" cy="12" r="3"/></svg>',
  x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>'
};

// Služby nabízené v Česku (čísla jsou z TMDB)
const SERVICES = [
  [8, 'Netflix'], [1899, 'HBO Max'], [337, 'Disney+'], [1773, 'SkyShowtime'], [2536, 'Oneplay'], [1928, 'Prima+'],
  [119, 'Prime Video'], [350, 'Apple TV'], [381, 'Canal+'], [283, 'Crunchyroll'], [11, 'MUBI']
];

// Žánry: [klíč, název, žánr filmů, žánr seriálů]
const GENRES = [
  ['all', 'Vše', '', ''], ['komedie', 'Komedie', '35', '35'], ['thriller', 'Thriller', '53', '9648'],
  ['krimi', 'Krimi', '80', '80'], ['drama', 'Drama', '18', '18'], ['romantika', 'Romantické', '10749', null],
  ['akce', 'Akční', '28', '10759'], ['horor', 'Horor', '27', null], ['scifi', 'Sci-fi a fantasy', '878|14', '10765'],
  ['rodina', 'Rodinné', '10751', '10751'], ['anime', 'Animované', '16', '16'], ['dokument', 'Dokumenty', '99', '99'],
  ['historie', 'Historické', '36', null]
];

// ---------- stav ----------
let me = ls.get('me', null) || { id: rid(10), name: '' };
let pair = ls.get('pair', '');
let kind = ls.get('kind', 'all');
let genre = ls.get('genre', 'all');
let fame = ls.get('fame', 'less');         // less = méně známé, mix, hits
let fmt = ls.get('fmt', 'v');               // v = svislé ukázky, w = české trailery na šířku
let provs = ls.get('provs', []);           // [{id, name}]
let shown = ls.get('shown', []);           // klíče už zobrazených ukázek
let taste = ls.get('taste', {});           // "movie:28" -> skóre
let notified = new Set(ls.get('notified', []));
let members = {};
let votes = {};
let firstVotes = true;
let muted = true;
let store;

const shownSet = new Set(shown);
let markShown = key => {
  if (shownSet.has(key)) return;
  shownSet.add(key); shown.push(key);
  if (shown.length > 3000) shown = shown.slice(-3000);
  ls.set('shown', shown);
};

// ---------- úložiště (Firebase nebo ukázkový režim) ----------
async function makeStore() {
  if (DEMO) {
    const pairDoc = { members: { bara: 'Bára' } }, vs = {}, subsP = [], subsV = [];
    CLIPS.filter(c => c.bara).forEach(c => { vs['bara_' + c.key] = { uid: 'bara', key: c.key, vote: 'like', item: c }; });
    const emitP = () => subsP.forEach(f => f(structuredClone(pairDoc)));
    const emitV = () => subsV.forEach(f => f(structuredClone(vs)));
    return {
      async join(code, uid, name) { pairDoc.members[uid] = name; emitP(); },
      async vote(code, id, data) { vs[id] = { ...(vs[id] || {}), ...data }; emitV(); },
      onPair(code, cb) { subsP.push(cb); emitP(); },
      onVotes(code, cb) { subsV.push(cb); emitV(); }
    };
  }
  const { initializeApp } = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js');
  const fs = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
  const db = fs.getFirestore(initializeApp(FIREBASE));
  return {
    join: (code, uid, name) => fs.setDoc(fs.doc(db, 'pairs', code), { members: { [uid]: name } }, { merge: true }),
    vote: (code, id, data) => fs.setDoc(fs.doc(db, 'pairs', code, 'votes', id), { ...data, ts: fs.serverTimestamp() }, { merge: true }),
    onPair: (code, cb) => fs.onSnapshot(fs.doc(db, 'pairs', code), s => cb(s.data() || {}), err),
    onVotes: (code, cb) => fs.onSnapshot(fs.collection(db, 'pairs', code, 'votes'), s => { const o = {}; s.forEach(d => o[d.id] = d.data()); cb(o); }, err)
  };
}

// ---------- filmová databáze ----------
async function T(path, p = {}) {
  const u = new URL('https://api.themoviedb.org/3' + path);
  u.searchParams.set('api_key', TMDB_KEY);
  u.searchParams.set('language', 'cs-CZ');
  for (const k in p) if (p[k] !== '' && p[k] != null) u.searchParams.set(k, p[k]);
  const r = await fetch(u);
  if (!r.ok) throw new Error('TMDB ' + r.status);
  return r.json();
}

const pages = {};
function pickGenre(type) {
  const top = Object.entries(taste).filter(([k, s]) => k.startsWith(type + ':') && s >= 3).sort((a, b) => b[1] - a[1]).slice(0, 3);
  if (!top.length || Math.random() > .45) return '';
  return top[Math.floor(Math.random() * top.length)][0].split(':')[1];
}

function provNames(pr) {
  const ids = new Set(pr.map(p => p.provider_id));
  const known = SERVICES.filter(([id]) => ids.has(id)).map(([, n]) => n);
  return (known.length ? known : pr.map(p => p.provider_name)).slice(0, 4);
}

// Svislé video poznáme podle toho, že k němu YouTube má náhled na výšku
const portrait = id => new Promise(res => {
  const i = new Image(), t = setTimeout(() => res(false), 5000);
  const done = v => { clearTimeout(t); res(v); };
  i.onload = () => done(i.naturalHeight > i.naturalWidth);
  i.onerror = () => done(false);
  i.src = `https://i.ytimg.com/vi/${id}/oardefault.jpg`;
});
const PROMO = /ticket|digital|theater|theatre|cinema|now playing|now showing|streaming|\bbuy\b|blu-?ray|pre-?order|on sale|own it|tomorrow|this friday|days? (left|until)|anniversary|tips|giveaway|happy |interview|premiere|review|critic/i;
const vscore = v => (v.iso_639_1 === 'cs' ? 5 : 0) + (v.type === 'Clip' ? 2 : 0) + (/trailer|teaser/i.test(v.name) ? 2 : 0) + (v.official ? 1 : 0) - (PROMO.test(v.name) ? 5 : 0);

async function pickVideo(list, type) {
  const yt = list.filter(v => v.site === 'YouTube');
  if (fmt === 'v') {
    const c = yt.filter(v => /Trailer|Teaser|Clip/.test(v.type) && (v.published_at || '9') > '2020-09').sort((a, b) => vscore(b) - vscore(a)).slice(0, 24);
    const hits = [];
    for (let i = 0; i < c.length; i += 6) {
      const part = c.slice(i, i + 6), ok = await Promise.all(part.map(v => portrait(v.key)));
      hits.push(...part.filter((v, j) => ok[j]));
      if (hits.length >= 3) break;
    }
    return hits.length ? { ...hits[0], up: true, alts: hits.slice(1, 4).map(v => v.key) } : null;
  }
  const score = v => (v.iso_639_1 === 'cs' ? 4 : 0) + (v.type === 'Trailer' ? 2 : 0) + (v.official ? 1 : 0);
  const best = yt.filter(v => /Trailer|Teaser/.test(v.type)).sort((a, b) => score(b) - score(a))[0];
  return best && (best.iso_639_1 === 'cs' || type === 'tv') ? best : null;
}

async function detail(type, id) {
  const d = await T(`/${type}/${id}`, { append_to_response: 'videos,watch/providers', include_video_language: 'cs,en,null' });
  const v = await pickVideo(d.videos?.results || [], type);
  if (!v) return null;
  const pr = d['watch/providers']?.results?.CZ?.flatrate || [];
  return {
    key: `${type}_${id}`, type, id,
    title: d.title || d.name || '',
    year: (d.release_date || d.first_air_date || '').slice(0, 4),
    runtime: d.runtime || d.episode_run_time?.[0] || 0,
    seasons: d.number_of_seasons || 0,
    genres: (d.genres || []).slice(0, 3).map(g => g.name),
    gids: (d.genres || []).map(g => g.id),
    overview: d.overview || '',
    backdrop: d.backdrop_path || '',
    poster: d.poster_path || '',
    yt: v.key, alts: v.alts || [], up: !!v.up, vl: v.iso_639_1 || '',
    va: d.vote_count >= 10 ? Math.round(d.vote_average * 10) : 0,
    provs: provNames(pr)
  };
}

let CLIPS = [];

async function fetchBatch(emit) {
  if (DEMO) { CLIPS.filter(c => genre === 'all' || c.g.includes(genre)).forEach(emit); return; }
  const G = GENRES.find(x => x[0] === genre) || GENRES[0];
  const canTv = G[3] !== null;
  const type = !canTv || kind === 'movie' ? 'movie' : kind === 'tv' ? 'tv' : (Math.random() < (fmt === 'v' ? .9 : .75) ? 'movie' : 'tv');
  const g = genre === 'all' ? pickGenre(type) : (type === 'movie' ? G[2] : G[3]);
  const mv = type === 'movie';
  const newest = mv ? 'primary_release_date.desc' : 'first_air_date.desc';
  const sort = fame === 'hits' ? 'popularity.desc' : ['popularity.desc', 'popularity.desc', 'vote_average.desc', newest][Math.floor(Math.random() * 4)];
  const f = {
    less: { 'vote_count.gte': mv ? 20 : 15, 'vote_count.lte': mv ? 1000 : 400, 'vote_average.gte': mv ? 5.9 : 6.5 },
    mix: { 'vote_count.gte': mv ? 80 : 30, 'vote_average.gte': 6 },
    hits: { 'vote_count.gte': mv ? 4000 : 1500 }
  }[fame] || {};
  if (sort === 'vote_average.desc') f['vote_count.gte'] = Math.max(f['vote_count.gte'], mv ? 200 : 80);
  if (fmt === 'v') f[mv ? 'primary_release_date.gte' : 'first_air_date.gte'] = '2021-01-01';
  const pg = pages[[type, g, sort].join('/')] ||= { total: 3, used: new Set() };
  const free = [];
  for (let i = 1; i <= Math.min(pg.total, 60); i++) if (!pg.used.has(i)) free.push(i);
  if (!free.length) return;
  const page = free[Math.floor(Math.random() * Math.min(free.length, 8))];
  pg.used.add(page);
  const d = await T('/discover/' + type, {
    ...f, watch_region: 'CZ', sort_by: sort, page,
    with_genres: g,
    with_watch_monetization_types: 'flatrate',
    with_watch_providers: provs.map(p => p.id).join('|')
  });
  pg.total = d.total_pages || 0;
  const fresh = (d.results || []).filter(x => {
    const k = `${type}_${x.id}`;
    const title = x.title || x.name || '';
    return x.overview && !/[^\u0000-\u024F\u2000-\u206F]/.test(title) && !shownSet.has(k) && !inFeed.has(k) && !myVote(k);
  });
  await Promise.all(fresh.map(x => detail(type, x.id).then(it => it && emit(it)).catch(() => {})));
}

// ---------- hlasy a shody ----------
const vid = key => `${me.id}_${key}`;
const myVote = key => votes[vid(key)]?.vote;
const memberIds = () => Object.keys(members);
const nameOf = uid => members[uid] || 'Někdo';

function likeMap() {
  const m = {};
  for (const v of Object.values(votes)) {
    if (!v || !v.key) continue;
    const e = m[v.key] ||= { item: null, likes: new Set(), watched: false };
    if (v.item) e.item = e.item || v.item;
    if (v.vote === 'like') e.likes.add(v.uid);
    if (v.vote === 'watched') e.watched = true;
  }
  return m;
}
function matchLists() {
  const ids = memberIds(), n = ids.length, m = likeMap();
  const full = [], almost = [];
  if (n < 2) return { full, almost };
  for (const [key, e] of Object.entries(m)) {
    if (!e.item || e.watched) continue;
    if (ids.every(u => e.likes.has(u))) full.push(e);
    else if (n >= 3 && e.likes.size === n - 1 && e.likes.has(me.id)) almost.push(e);
  }
  return { full, almost };
}

function vote(it, v, extra = {}) {
  const item = { ...it };
  votes[vid(it.key)] = { ...(votes[vid(it.key)] || {}), uid: me.id, key: it.key, vote: v, item, ...extra };
  store.vote(pair, vid(it.key), { uid: me.id, key: it.key, vote: v, item, ...extra }).catch(err);
  if (v === 'like') bumpTaste(it, 3);
  if (v === 'nope') bumpTaste(it, -1);
  afterVotes();
}
function bumpTaste(it, n) {
  for (const g of it.gids || []) taste[`${it.type}:${g}`] = (taste[`${it.type}:${g}`] || 0) + n;
  ls.set('taste', taste);
}

function onVotes(o) {
  votes = o;
  const { full } = matchLists();
  for (const e of full) {
    if (notified.has(e.item.key)) continue;
    notified.add(e.item.key);
    if (!firstVotes) toast('Shoda: ' + e.item.title);
  }
  ls.set('notified', [...notified].slice(-2000));
  firstVotes = false;
  afterVotes();
}
function afterVotes() {
  const { full } = matchLists();
  const b = $('#badge'); b.hidden = !full.length; b.textContent = full.length;
  for (const s of slides) paintSlide(s);
  if (current === 'tonight') renderTonight();
  if (current === 'list') renderList();
  if (current === 'feed') queuePartnerPicks();
}

// ---------- feed ----------
const feed = $('#feed');
const slides = [];
const inFeed = new Set();
let loading = false, emptyTries = 0;

function metaLine(it) {
  const p = [];
  if (it.year) p.push(it.year);
  if (it.type === 'tv') p.push(it.seasons ? `seriál, ${it.seasons} ${it.seasons === 1 ? 'řada' : it.seasons < 5 ? 'řady' : 'řad'}` : 'seriál');
  if (it.genres?.length) p.push(it.genres.join(', ').toLowerCase());
  if (it.runtime) p.push(it.runtime >= 60 ? `${Math.floor(it.runtime / 60)} h ${it.runtime % 60} min` : `${it.runtime} min`);
  return p.join(' · ');
}

const rating = it => it.va ? `<b class="rate ${it.va >= 70 ? 'hi' : it.va >= 50 ? 'mid' : 'lo'}">${it.va}<small>%</small></b>` : '';

function addSlide(it, atIndex) {
  if (!it || (inFeed.has(it.key) && !it.src)) return;
  inFeed.add(it.key);
  const el = document.createElement('article');
  el.className = 'slide ' + (it.src ? 'full' : 'strip');
  const bd = it.backdrop ? `${IMG}w780${esc(it.backdrop)}` : '';
  const rail = `<div class="rail">
      <button class="like" aria-pressed="false">${ICON.heart}<span>Chci vidět</span></button>
      <button class="seen">${ICON.eye}<span>Znám</span></button>
      <button class="nope">${ICON.x}<span>Nebaví</span></button>
    </div>`;
  const vidBox = `<div class="vid${it.up || it.src ? '' : ' wide'}"><button class="tap" aria-label="Pozastavit nebo pustit ukázku"></button><div class="bar"><i></i></div></div>`;
  el.innerHTML = it.src
    ? `${vidBox}<div class="shade"></div>
    <div class="info" role="button" tabindex="0" aria-label="Zobrazit popis">
      <div class="hint" hidden></div>
      <h2>${esc(it.title)}</h2>
      <p class="hook">${esc(it.hook)}</p>
      <div class="meta">${esc(metaLine(it))}</div>
    </div>
    <button class="add"><span>Přidat do listu</span></button>${rail}`
    : `${vidBox}
    <div class="foot">
      <div class="row1"><div class="info" role="button" tabindex="0" aria-label="Zobrazit popis">
        <h2>${rating(it)}<span>${esc(it.title)}</span></h2>
        <div class="hint" hidden></div><div class="meta">${esc(metaLine(it))}</div></div>${rail}</div>
      <div class="tags">${(it.provs || []).map(p => `<span>${esc(p)}</span>`).join('')}</div>
    </div>`;
  const s = { el, it };
  const ref = atIndex != null ? slides[atIndex] : null;
  if (ref) { slides.splice(atIndex, 0, s); feed.insertBefore(el, ref.el); }
  else { slides.push(s); feed.appendChild(el); }
  feed.querySelector('.empty')?.remove();
  placeAll();
  io.observe(el);
  paintSlide(s);
}

function paintSlide(s) {
  const liked = myVote(s.it.key) === 'like';
  const lb = s.el.querySelector('.like');
  lb.classList.toggle('on', liked);
  lb.setAttribute('aria-pressed', liked);
  if (liked) s.el.classList.remove('done');
  const e = likeMap()[s.it.key];
  const others = e ? [...e.likes].filter(u => u !== me.id) : [];
  const h = s.el.querySelector('.hint');
  if (others.length && !liked) {
    const names = others.map(nameOf);
    const rest = memberIds().length - 1 - others.length;
    h.innerHTML = `<b>${esc(names[0][0] || '?')}</b><span>${esc(names.join(', '))} ${others.length > 1 ? 'chtějí' : 'chce'} vidět.${rest === 0 ? ' Chybíš ty.' : ''}</span>`;
    h.hidden = false;
  } else if (others.length && liked && e.likes.size === memberIds().length) {
    h.innerHTML = '<b>✓</b><span>Shoda. Najdeš v Dnes večer.</span>';
    h.hidden = false;
  } else h.hidden = true;
  s.el.querySelector('.meta').hidden = !h.hidden;
}

// filmy, které chce vidět partner a já jsem je ještě neviděl, jdou dopředu
function queuePartnerPicks() {
  if (DEMO) return;
  const m = likeMap();
  const picks = Object.values(m).filter(e => e.item && !e.watched && !e.likes.has(me.id) && !myVote(e.item.key) && !inFeed.has(e.item.key) && e.likes.size);
  if (!picks.length) return;
  const idx = activeIndex() + 2;
  picks.slice(0, 3).forEach((e, i) => addSlide(e.item, Math.min(idx + i * 2, slides.length)));
}

let epoch = 0;
const say = t => { feed.querySelector('.empty')?.remove(); feed.insertAdjacentHTML('beforeend', `<div class="empty">${t}</div>`); };
const sig = () => JSON.stringify([kind, genre, fame, fmt, provs.map(p => p.id)]);
// nezhlédnuté ukázky si appka pamatuje, příště tak začne hrát hned
function saveReady() {
  if (DEMO) return;
  ls.set('ready', { sig: sig(), items: slides.filter(s => !shownSet.has(s.it.key)).slice(0, 15).map(s => s.it) });
}
async function more() {
  if (loading) return;
  loading = true;
  const ep = epoch;
  let n = 0;
  try {
    if (!slides.length) {
      const r = ls.get('ready', null);
      if (r?.sig === sig()) r.items.forEach(it => { if (!shownSet.has(it.key)) { addSlide(it); n++; } });
      if (!slides.length) say('Hledám ukázky');
    }
    for (let i = 0; i < 12 && n < 6; i++) {
      await fetchBatch(it => { if (ep === epoch) { addSlide(it); n++; } });
      if (ep !== epoch) return;
    }
    if (!slides.length) say('Tady už nic nového nemám. Zkus jiný žánr, nebo v Lidi přidej služby.');
    saveReady();
  } catch (e) {
    if (ep === epoch) err(e);
  } finally {
    if (ep === epoch) loading = false;
  }
}

function resetFeed() {
  epoch++; loading = false;
  deactivate();
  pool.forEach(free);
  slides.forEach(s => { io.unobserve(s.el); s.el.remove(); });
  slides.length = 0; inFeed.clear();
  feed.querySelector('.empty')?.remove();
  feed.scrollTop = 0;
  for (const k in pages) delete pages[k];
  more();
}

// ---------- přehrávače ----------
// Tři přehrávače: jeden hraje, další dva mají příští ukázky načtené a čekají.
const ytReady = new Promise(r => { const t = setInterval(() => { if (window.YT && YT.Player) { clearInterval(t); r(); } }, 50); });
const nudge = $('#nudge');
let active = null;
const activeIndex = () => Math.max(0, slides.findIndex(s => s === active?.s));
const pool = [0, 1, 2].map(n => {
  const box = document.createElement('div');
  box.className = 'stage'; box.hidden = true;
  box.innerHTML = DEMO ? '<video playsinline muted preload="auto"></video><div class="cover"></div>' : `<div id="yt${n}"></div>`;
  feed.appendChild(box);
  const p = { n, box, cover: box.querySelector('.cover'), player: null, ready: false, s: null, t0: 0, cc: 0, primed: false };
  if (DEMO) own(p);
  return p;
});
// vlastní přehrávač se stejným ovládáním, jako má ten z YouTube
function own(p) {
  const v = p.box.querySelector('video');
  p.video = v; p.ready = true;
  const play = () => v.play().catch(() => {});
  p.player = {
    loadVideoById({ src }) { v.src = src; v.load(); play(); },
    playVideo: play, pauseVideo: () => v.pause(), mute: () => { v.muted = true; }, unMute: () => { v.muted = false; }, setVolume() {},
    seekTo: t => { v.currentTime = t; }, getDuration: () => v.duration || 0, getCurrentTime: () => v.currentTime,
    getPlayerState: () => v.ended ? 0 : v.paused ? 2 : v.readyState < 3 ? 3 : 1
  };
  v.addEventListener('playing', () => changed(p, 1));
  v.addEventListener('ended', () => changed(p, 0));
  v.addEventListener('error', () => { if (v.src) broken(p); });
}
const of = s => pool.find(p => p.s === s);
const cur = () => (active ? of(active.s) : null);
const pstate = p => { try { return p?.ready ? p.player.getPlayerState() : -1; } catch { return -1; } };
const safe = f => { try { f(); } catch {} };

function place(p) {
  if (!p.s) return;
  const v = p.s.el.querySelector('.vid'), b = p.box.style;
  b.left = v.offsetLeft + 'px'; b.top = p.s.el.offsetTop + v.offsetTop + 'px';
  b.width = v.offsetWidth + 'px'; b.height = v.offsetHeight + 'px';
}
const placeAll = () => pool.forEach(place);
addEventListener('resize', placeAll);

function free(p) {
  if (p.ready) safe(() => p.player.pauseVideo());
  p.s = null; p.box.hidden = true; p.primed = false; p.t0 = 0; p.cc = 0;
}

async function load(p, s) {
  const it = s.it;
  Object.assign(p, { s, primed: false, t0: 0, cc: 0 });
  if (p.cover) { p.cover.style.backgroundImage = `url(${it.pic})`; p.cover.classList.remove('off'); }
  p.box.hidden = false;
  place(p);
  if (it.src) { p.player.mute(); p.player.loadVideoById({ src: it.src }); return; }
  const from = it.up ? 0 : 2;
  if (p.ready) { p.player.mute(); p.player.loadVideoById({ videoId: it.yt, startSeconds: from }); return; }
  if (p.player || p.making) return;
  p.making = true;
  await ytReady;
  p.player = new YT.Player('yt' + p.n, {
    videoId: p.s?.it.yt || it.yt, width: '100%', height: '100%',
    playerVars: { autoplay: 1, mute: 1, playsinline: 1, controls: 0, rel: 0, iv_load_policy: 3, fs: 0, disablekb: 1, start: from, hl: 'cs', cc_lang_pref: 'cs', cc_load_policy: 1 },
    events: {
      onReady: () => {
        p.ready = true;
        if (!p.s) return;
        p.player.mute();
        if (p.s !== s) p.player.loadVideoById({ videoId: p.s.it.yt }); else p.player.playVideo();
      },
      onStateChange: e => changed(p, e.data),
      onError: () => broken(p)
    }
  });
}

function changed(p, st) {
  if (!p.s) return;
  if (st === 1) {
    p.t0 ||= Date.now();
    if (p.s !== active?.s) { p.player.pauseVideo(); p.primed = true; return; }
    if (current !== 'feed' || !$('#sheet').hidden) { p.player.pauseVideo(); return; }
    active.played ||= Date.now();
    p.cover?.classList.add('off');
    setNudge(false);
  }
  // po dohrání začne znovu a připomene srdíčko
  if (st === 0 && p.s === active?.s && active.played) {
    if (myVote(p.s.it.key) !== 'like') p.s.el.classList.add('done');
    p.player.seekTo(0); p.player.playVideo();
  }
}

function broken(p) {
  const s = p.s;
  if (!s) return;
  if (s === active?.s) return next(s);
  free(p);
  const i = slides.indexOf(s);
  if (i > activeIndex()) { io.unobserve(s.el); s.el.remove(); slides.splice(i, 1); markShown(s.it.key); placeAll(); }
}

const io = new IntersectionObserver(es => {
  for (const e of es) if (e.isIntersecting && e.intersectionRatio > .5) {
    const s = slides.find(x => x.el === e.target);
    if (s) activate(s);
  }
}, { root: feed, threshold: [.51] });

function activate(s) {
  if (active?.s === s) return;
  deactivate();
  active = { s, full: false, played: 0, since: Date.now(), tries: 0 };
  markShown(s.it.key);
  if (slides.length - slides.indexOf(s) < 7) more();
  if (!s.it.yt && !s.it.src) return;
  let p = of(s);
  if (!p) {
    const i = slides.indexOf(s), near = [slides[i + 1], slides[i + 2]];
    p = pool.find(x => !x.s) || pool.find(x => !near.includes(x.s)) || pool[0];
    load(p, s);
  } else if (p.ready) {
    if (!muted) safe(() => { p.player.unMute(); p.player.setVolume(100); });
    p.player.playVideo();
  }
}

function deactivate() {
  if (!active) return;
  const el = active.s.el;
  el.classList.remove('done');
  el.querySelector('.bar i').style.width = '0';
  const p = cur();
  if (p?.ready) safe(() => { p.player.pauseVideo(); p.player.mute(); });
  setNudge(false);
  active = null;
}

function preload() {
  const i = activeIndex(), want = [slides[i + 1], slides[i + 2]].filter(s => s?.it.yt || s?.it.src);
  for (const s of want) {
    if (of(s)) continue;
    const p = pool.find(x => !x.s) || pool.find(x => x.s !== active.s && !want.includes(x.s));
    if (p) { load(p, s); return; }     // po jednom, ať si neberou rychlost navzájem
  }
}

// když telefon automatické spuštění nepustí, nechá projít ťuknutí přímo do videa
function setNudge(on) { nudge.hidden = !on; cur()?.box.classList.toggle('direct', on); if (!on) pool.forEach(p => p.box.classList.remove('direct')); }

function setMuted(m) {
  muted = m;
  $('#sound').classList.toggle('on', !m);
  $('#sound span').textContent = m ? 'Zvuk' : 'Ztlumit';
  $('#snd-x').setAttribute('d', m ? 'M22 9l-6 6M16 9l6 6' : 'M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13');
  const p = cur();
  if (p?.ready) safe(() => { if (m) p.player.mute(); else { p.player.unMute(); p.player.setVolume(100); } });
  // iPhone povoluje zvuk každému videu zvlášť, tak při ťuknutí odemkneme i ta připravená
  if (DEMO && !m) pool.forEach(x => { if (x !== p && x.video.src) safe(() => { x.video.muted = false; x.video.play().catch(() => {}); x.video.pause(); }); });
}

setInterval(() => {
  pool.forEach(captions);
  const a = active, p = cur();
  if (!a || current !== 'feed' || document.hidden || !$('#sheet').hidden) return;
  if (!p?.ready) return;
  const st = pstate(p);
  if (!a.paused && st !== 1 && st !== 0) {
    const wait = Date.now() - Math.max(a.since, a.stuck || 0);
    if (st !== 3 && wait > 900 && a.tries === 0) { a.tries = 1; if (!muted) setMuted(true); p.player.mute(); p.player.playVideo(); }
    else if (wait > 5000 && a.tries === 1) { a.tries = 2; setNudge(true); }
    return;
  }
  if (!a.played) return;
  const d = p.player.getDuration?.() || 0, t = p.player.getCurrentTime?.() || 0;
  if (!d) return;
  a.s.el.querySelector('.bar i').style.width = Math.min(100, t / d * 100) + '%';
  if (Date.now() - a.played > 600) preload();
  if (!a.full && t / d > .85) {
    a.full = true;
    bumpTaste(a.s.it, 2);
    const v = votes[vid(a.s.it.key)];
    store.vote(pair, vid(a.s.it.key), { uid: me.id, key: a.s.it.key, item: a.s.it, full: true, ...(v?.vote ? { vote: v.vote } : {}) }).catch(err);
  }
}, 250);

// České titulky: u českých ukázek vypnout, u cizích zapnout českou stopu nebo překlad
function captions(p) {
  if (DEMO || !p.s || !p.ready || !p.t0) return;
  const it = p.s.it;
  if (p.cc >= 5 || Date.now() - p.t0 < [400, 1000, 1800, 3000, 5000][p.cc]) return;
  p.cc++;
  let tr = null;
  safe(() => {
    const y = p.player;
    if (it.vl === 'cs') { y.setOption('captions', 'track', {}); return; }
    const list = y.getOption('captions', 'tracklist') || [];
    const isL = (x, l) => (x.languageCode || '').startsWith(l);
    const now = y.getOption('captions', 'track');
    tr = list.find(x => isL(x, 'cs')) || list.find(x => isL(x, 'en')) || (now?.languageCode ? now : list[0]) || null;
    if (tr) y.setOption('captions', 'track', isL(tr, 'cs') ? tr : { ...tr, translationLanguage: { languageCode: 'cs', languageName: 'Čeština' } });
  });
  if (tr) p.s.cap = true;
  // klip bez titulků: dokud se jen načítá dopředu, zkusit jiný klip ke stejnému filmu
  if (it.vl !== 'cs' && !p.s.cap && p.cc === 4 && p.s !== active?.s && it.up) {
    p.s.first ||= it.yt;
    const nextId = it.alts?.shift();
    if (nextId) { it.yt = nextId; load(p, p.s); }
    else if (it.yt !== p.s.first) { it.yt = p.s.first; p.s.cap = true; load(p, p.s); }
  }
}

// první dotyk kdekoli pomůže telefonu video rozjet, návrat do appky taky
const resume = () => { const p = cur(); if (p?.ready && current === 'feed' && !active.paused && $('#sheet').hidden && pstate(p) !== 1) p.player.playVideo(); };
document.addEventListener('touchend', resume, { passive: true });
document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(resume, 200); });

function next(s) {
  const n = slides[slides.indexOf(s) + 1];
  if (n) n.el.scrollIntoView({ behavior: 'smooth' });
}

feed.addEventListener('click', e => {
  const el = e.target.closest('.slide');
  if (!el) return;
  const s = slides.find(x => x.el === el);
  if (!s) return;
  const b = e.target.closest('button, .info');
  if (!b) return;
  if (b.classList.contains('like') || b.classList.contains('add')) {
    vote(s.it, myVote(s.it.key) === 'like' ? 'nope' : 'like');
  } else if (b.classList.contains('seen')) { vote(s.it, 'seen'); next(s); }
  else if (b.classList.contains('nope')) { vote(s.it, 'nope'); next(s); }
  else if (b.classList.contains('tap')) {
    const p = of(s);
    if (active?.s !== s || !p?.ready) return;
    if (muted && pstate(p) === 1) { setMuted(false); return; }
    if (pstate(p) === 1) { active.paused = true; p.player.pauseVideo(); }
    else { active.paused = false; p.player.playVideo(); }
  } else if (b.classList.contains('info')) showInfo(s.it);
});

$('#sound').addEventListener('click', () => { setMuted(!muted); if (active) { active.paused = false; resume(); } });

// ---------- vysouvací panel ----------
function openSheet(id) {
  $('#sheet').hidden = false; $('#v-feed').classList.add('covered');
  $('#sh-genre').hidden = id !== 'genre'; $('#sh-info').hidden = id !== 'info';
  const p = cur(); if (p?.ready) p.player.pauseVideo();
}
function closeSheet() { $('#sheet').hidden = true; $('#v-feed').classList.remove('covered'); resume(); }
$('#sheet').addEventListener('click', e => { if (e.target.id === 'sheet' || e.target.closest('.sh-x')) closeSheet(); });
$('#genre-btn').addEventListener('click', () => openSheet('genre'));
function showInfo(it) {
  $('#sh-info').innerHTML = `<h2>${esc(it.title)}</h2><p class="sub">${rating(it)} ${esc(metaLine(it))}</p><p>${esc(it.overview || 'Popis chybí.')}</p>
    <p class="sub">${esc((it.provs || []).join(', '))}</p>${it.credit ? `<p class="sub small">${esc(it.credit)}</p>` : ''}`;
  openSheet('info');
}

// ---------- žánry ----------
function renderGenres() {
  const list = GENRES.filter(x => DEMO ? x[0] === 'all' || CLIPS.some(c => c.g.includes(x[0])) : kind !== 'tv' || x[3] !== null);
  if (!list.some(x => x[0] === genre)) { genre = 'all'; ls.set('genre', genre); }
  $('#genres').innerHTML = list.map(x => `<button class="chip${x[0] === genre ? ' on' : ''}" data-g="${x[0]}">${x[1]}</button>`).join('');
  paintGenre();
}
$('#genres').addEventListener('click', e => {
  const b = e.target.closest('.chip'); if (!b || b.dataset.g === genre) return;
  genre = b.dataset.g; ls.set('genre', genre);
  $('#genres').querySelectorAll('.chip').forEach(c => c.classList.toggle('on', c === b));
  paintGenre(); closeSheet(); resetFeed();
});
function paintGenre() { $('#genre-btn span').textContent = genre === 'all' ? 'Vše' : GENRES.find(x => x[0] === genre)[1].split(' ')[0]; $('#genre-btn').classList.toggle('on', genre !== 'all'); }

// ---------- stránky ----------
let current = 'feed';
let timeLimit = 0;

$('#nav').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (b) show(b.dataset.v);
});
function show(v) {
  current = v;
  document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  document.querySelectorAll('.view').forEach(x => x.classList.toggle('on', x.id === 'v-' + v));
  if (v !== 'feed') { const p = cur(); if (p?.ready) p.player.pauseVideo(); } else resume();
  if (v === 'tonight') renderTonight();
  if (v === 'list') renderList();
  if (v === 'people') renderPeople();
}

function itemRow(it, extra, acts) {
  const img = it.pic || it.poster ? `<img alt="" src="${it.pic ? esc(it.pic) : IMG + 'w185' + esc(it.poster)}">` : '<div class="noimg"></div>';
  return `<div class="item" data-key="${esc(it.key)}">${img}<div>
    <div class="t">${rating(it)}${esc(it.title)}</div><div class="m">${esc(metaLine(it))}</div>
    <div class="m">${esc((it.provs || []).join(', '))}</div>${extra || ''}</div>
    <div class="acts">${it.yt ? `<a href="https://www.youtube.com/watch?v=${esc(it.yt)}" target="_blank" rel="noopener">Trailer</a>` : ''}${acts || ''}</div></div>`;
}

function renderTonight() {
  const { full, almost } = matchLists();
  const fit = e => !timeLimit || (e.item.runtime && e.item.runtime <= timeLimit);
  const f = full.filter(fit), a = almost.filter(fit);
  const n = memberIds().length;
  $('#tonight-sub').textContent = n < 2 ? 'Zatím jsi tu sám. Pošli pozvánku v Lidi a nastavení.' : `Shody: ${f.length}. Filmy, které chcete vidět všichni.`;
  $('#matches').innerHTML = f.length ? f.map(e => itemRow(e.item, '', '<button class="w">Viděli jsme</button>')).join('')
    : '<p class="sub">Zatím žádná shoda. Swipujte dál.</p>';
  $('#almost-h').hidden = !a.length;
  $('#almost').innerHTML = a.map(e => itemRow(e.item, `<div class="who">Chybí: ${esc(memberIds().filter(u => !e.likes.has(u)).map(nameOf).join(', '))}</div>`)).join('');
  $('#pick').hidden = f.length < 2;
}
$('#time-chips').addEventListener('click', e => {
  const b = e.target.closest('.chip'); if (!b) return;
  timeLimit = +b.dataset.t;
  $('#time-chips').querySelectorAll('.chip').forEach(c => c.classList.toggle('on', c === b));
  renderTonight();
});
$('#pick').addEventListener('click', () => {
  const rows = [...$('#matches').querySelectorAll('.item')];
  if (!rows.length) return;
  rows.forEach(r => r.classList.remove('hl'));
  const r = rows[Math.floor(Math.random() * rows.length)];
  r.classList.add('hl');
  r.scrollIntoView({ behavior: 'smooth', block: 'center' });
  toast('Dnes večer: ' + r.querySelector('.t').textContent);
});
$('#matches').addEventListener('click', e => {
  const b = e.target.closest('button.w'); if (!b) return;
  const key = b.closest('.item').dataset.key;
  const it = likeMap()[key]?.item;
  if (it) vote(it, 'watched');
});

function renderList() {
  const m = likeMap();
  const mine = Object.values(m).filter(e => e.item && e.likes.has(me.id)).reverse();
  $('#mylist').innerHTML = mine.length ? mine.map(e => {
    const others = [...e.likes].filter(u => u !== me.id).map(nameOf);
    const who = others.length ? `<div class="who">Chce i: ${esc(others.join(', '))}</div>` : '';
    return itemRow(e.item, who, '<button class="rm">Odebrat</button>');
  }).join('') : '<p class="sub">Zatím nic. Dej srdíčko ukázce, která tě zaujme.</p>';
}
$('#mylist').addEventListener('click', e => {
  const b = e.target.closest('button.rm'); if (!b) return;
  const it = likeMap()[b.closest('.item').dataset.key]?.item;
  if (it) vote(it, 'nope');
});

function renderPeople() {
  $('#members').innerHTML = memberIds().map(u => `<span>${esc(nameOf(u))}${u === me.id ? ' (ty)' : ''}</span>`).join('');
  $('#code').textContent = pair;
  $('#fame').querySelectorAll('.chip').forEach(c => c.classList.toggle('on', c.dataset.f === fame));
  $('#fmt').querySelectorAll('.chip').forEach(c => c.classList.toggle('on', c.dataset.m === fmt));
  $('#rename-in').value = me.name;
  $('#kinds').querySelectorAll('.chip').forEach(c => c.classList.toggle('on', c.dataset.k === kind));
  const sel = new Set(provs.map(p => p.id));
  $('#provs').innerHTML = SERVICES.map(([id, n]) => `<button class="chip${sel.has(id) ? ' on' : ''}" data-id="${id}" data-n="${esc(n)}">${esc(n)}</button>`).join('');
}
$('#kinds').addEventListener('click', e => {
  const b = e.target.closest('.chip'); if (!b) return;
  kind = b.dataset.k;
  $('#kinds').querySelectorAll('.chip').forEach(c => c.classList.toggle('on', c === b));
});
$('#fame').addEventListener('click', e => {
  const b = e.target.closest('.chip'); if (!b) return;
  fame = b.dataset.f;
  $('#fame').querySelectorAll('.chip').forEach(c => c.classList.toggle('on', c === b));
});
$('#fmt').addEventListener('click', e => {
  const b = e.target.closest('.chip'); if (!b) return;
  fmt = b.dataset.m;
  $('#fmt').querySelectorAll('.chip').forEach(c => c.classList.toggle('on', c === b));
});
$('#provs').addEventListener('click', e => { const b = e.target.closest('.chip'); if (b) b.classList.toggle('on'); });
$('#apply').addEventListener('click', () => {
  provs = [...$('#provs').querySelectorAll('.chip.on')].map(c => ({ id: +c.dataset.id, name: c.dataset.n }));
  ls.set('provs', provs); ls.set('kind', kind); ls.set('fame', fame); ls.set('fmt', fmt);
  renderGenres(); show('feed'); resetFeed();
});
$('#rename').addEventListener('submit', e => {
  e.preventDefault();
  const n = $('#rename-in').value.trim(); if (!n) return;
  me.name = n; ls.set('me', me); store.join(pair, me.id, me.name).catch(err);
  toast('Uloženo');
});
$('#join2').addEventListener('submit', e => {
  e.preventDefault();
  const c = $('#join2-code').value.trim().toUpperCase();
  if (c.length !== 6) return toast('Kód má 6 znaků');
  ls.set('pair', c);
  location.reload();
});
$('#copy').addEventListener('click', async () => {
  const link = location.origin + location.pathname + '?pair=' + pair;
  const text = `Pojď se mnou vybírat filmy na večer: ${link}`;
  try {
    if (navigator.share) await navigator.share({ title: 'Dnes večer', text, url: link });
    else { await navigator.clipboard.writeText(text); $('#copy-ok').hidden = false; }
  } catch (e) {
    if (e?.name !== 'AbortError') { $('#copy-ok').hidden = false; $('#copy-ok').textContent = link; }
  }
});

// ---------- drobnosti ----------
let toastT;
function toast(t) {
  const el = $('#toast'); el.textContent = t; el.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => el.hidden = true, 3200);
}
function err(e) {
  console.error(e);
  const msg = String(e?.message || e);
  if (/TMDB 401/.test(msg)) fatal('Klíč k filmové databázi nefunguje. Zkontroluj TMDB_KEY v souboru config.js.');
  else if (/permission|PERMISSION/.test(msg)) fatal('Databáze nepustila zápis. Zkontroluj pravidla ve Firebase (krok s pravidly v návodu).');
  else toast('Něco se nepovedlo, zkus to za chvíli znovu.');
}
function fatal(t) { $('#err-msg').textContent = t; $('#err').hidden = false; }

// ---------- start ----------
async function start() {
  const url = new URLSearchParams(location.search);
  const urlPair = (url.get('pair') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);

  if (!DEMO && (TMDB_KEY.includes('SEM') || String(FIREBASE.projectId).includes('SEM'))) {
    return fatal('Appka ještě nemá klíče. Doplň je do souboru config.js podle návodu.');
  }

  document.body.classList.toggle('ukazka', DEMO);
  $('#demo-on').hidden = DEMO; $('#demo-off').hidden = !DEMO;
  if (DEMO) {
    CLIPS = await (await fetch('ukazka/klipy.json')).json();
    me.name ||= 'Honza'; pair = 'UKAZKA'; markShown = () => {};
  }

  if (!me.name) {
    const ob = $('#onboard'); ob.hidden = false;
    let joinCode = urlPair;
    const showJoin = () => { $('#ob-join-box').hidden = !joinCode; $('#ob-code').textContent = joinCode; $('#ob-or').hidden = !!joinCode; };
    showJoin();
    $('#ob-have').addEventListener('click', e => { e.preventDefault(); $('#ob-code-form').hidden = false; $('#ob-code-in').focus(); });
    $('#ob-code-in').addEventListener('input', e => {
      const c = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
      joinCode = c.length === 6 ? c : '';
      $('#ob-join-box').hidden = !joinCode; $('#ob-code').textContent = joinCode;
    });
    $('#ob-code-form').addEventListener('submit', e => e.preventDefault());
    await new Promise(r => $('#ob-form').addEventListener('submit', e => {
      e.preventDefault();
      const n = $('#ob-name').value.trim(); if (!n) return;
      me.name = n; ls.set('me', me);
      pair = joinCode || pair || rid(6);
      r();
    }));
    ob.hidden = true;
  } else if (urlPair) pair = urlPair;
  if (!pair) pair = rid(6);
  ls.set('pair', pair);
  if (urlPair) history.replaceState(null, '', location.pathname + (DEMO ? '?ukazka' : ''));

  try { store = await makeStore(); } catch (e) { return fatal('Nepodařilo se připojit k databázi. Zkontroluj nastavení Firebase v config.js.'); }
  await store.join(pair, me.id, me.name).catch(err);
  store.onPair(pair, d => { members = d.members || {}; if (current === 'people') renderPeople(); afterVotes(); });
  store.onVotes(pair, onVotes);
  renderGenres();
  more();
}
start();
