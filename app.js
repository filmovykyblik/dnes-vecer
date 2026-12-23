import { TMDB_KEY, FIREBASE } from './config.js';

const DEMO = new URLSearchParams(location.search).has('demo');
const IMG = 'https://image.tmdb.org/t/p/';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rid = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('');
const ls = {
  get(k, d) { try { const v = localStorage.getItem('dv_' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('dv_' + k, JSON.stringify(v)); } catch {} }
};

const ICON = {
  heart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M12 20C4 14 3 9 6 6.5 8.5 4.5 11 6 12 8c1-2 3.5-3.5 6-1.5 3 2.5 2 7.5-6 13.5z"/></svg>',
  eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M2 12c3-6 17-6 20 0-3 6-17 6-20 0z"/><circle cx="12" cy="12" r="3"/></svg>',
  x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>'
};

// ---------- stav ----------
let me = ls.get('me', null) || { id: rid(10), name: '' };
let pair = ls.get('pair', '');
let kind = ls.get('kind', 'all');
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
function markShown(key) {
  if (shownSet.has(key)) return;
  shownSet.add(key); shown.push(key);
  if (shown.length > 3000) shown = shown.slice(-3000);
  ls.set('shown', shown);
}

// ---------- úložiště (Firebase nebo ukázkový režim) ----------
async function makeStore() {
  if (DEMO) {
    let pairDoc = { members: {} }; const vs = {}; const subsP = [], subsV = [];
    const emitP = () => subsP.forEach(f => f(structuredClone(pairDoc)));
    const emitV = () => subsV.forEach(f => f(structuredClone(vs)));
    return {
      async join(code, uid, name) { pairDoc.members[uid] = name; pairDoc.members['demo-jan'] = 'Jan'; emitP(); },
      async vote(code, id, data) {
        vs[id] = { ...(vs[id] || {}), ...data }; emitV();
        if (data.vote === 'like' && !id.startsWith('demo-jan') && Math.random() < .6)
          setTimeout(() => { vs['demo-jan_' + data.key] = { uid: 'demo-jan', key: data.key, vote: 'like', item: data.item }; emitV(); }, 1200);
      },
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

async function detail(type, id) {
  const d = await T(`/${type}/${id}`, { append_to_response: 'videos,watch/providers', include_video_language: 'cs,en,null' });
  const score = v => (v.iso_639_1 === 'cs' ? 4 : 0) + (v.type === 'Trailer' ? 2 : 0) + (v.official ? 1 : 0);
  const vids = (d.videos?.results || []).filter(v => v.site === 'YouTube' && /Trailer|Teaser/.test(v.type)).sort((a, b) => score(b) - score(a));
  if (!vids.length) return null;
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
    yt: vids[0].key,
    provs: pr.slice(0, 3).map(p => p.provider_name)
  };
}

const DEMO_ITEMS = [
  ['Poslední léto', 'drama', 112, 'Tři kamarádi se po letech vrací na chatu u jezera, kde se jednou něco pokazilo.'],
  ['Noční linka', 'thriller', 98, 'Řidička nočního autobusu zjistí, že jeden z cestujících ví víc, než by měl.'],
  ['Svatba naruby', 'komedie', 104, 'Dvě rodiny, jedna svatba a úplně všechno, co se může pokazit.'],
  ['Hory mlčí', 'krimi', 124, 'Vyšetřovatelka se vrací do rodné vesnice kvůli zmizení, které nikdo nechce řešit.'],
  ['Kuchařka', 'seriál, komedie', 30, 'Mladá kuchařka zdědí bistro, které nikdo nechce, a personál, který nikoho neposlouchá.'],
  ['Na hraně', 'akční', 117, 'Bývalý horolezec musí zachránit výpravu, která ho kdysi nechala na hoře samotného.']
];
let demoN = 0;

async function fetchBatch() {
  if (DEMO) {
    return DEMO_ITEMS.map(([title, g, runtime, overview]) => ({
      key: 'movie_' + (++demoN), type: 'movie', id: demoN, title, year: '2025', runtime, seasons: 0,
      genres: g.split(', '), gids: [], overview, backdrop: '', poster: '', yt: '', provs: ['Netflix']
    }));
  }
  const type = kind === 'all' ? (Math.random() < .65 ? 'movie' : 'tv') : kind;
  const g = pickGenre(type);
  const pk = type + '|' + g;
  const page = pages[pk] || 1;
  pages[pk] = page >= 40 ? 1 : page + 1;
  const d = await T('/discover/' + type, {
    watch_region: 'CZ', sort_by: 'popularity.desc', page,
    'vote_count.gte': type === 'movie' ? 80 : 40,
    with_genres: g,
    with_watch_monetization_types: 'flatrate',
    with_watch_providers: provs.map(p => p.id).join('|')
  });
  const fresh = (d.results || []).filter(r => {
    const k = `${type}_${r.id}`;
    return !shownSet.has(k) && !inFeed.has(k) && !myVote(k);
  });
  const items = await Promise.all(fresh.map(r => detail(type, r.id).catch(() => null)));
  return items.filter(Boolean);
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

function addSlide(it, atIndex) {
  if (!it || inFeed.has(it.key)) return;
  inFeed.add(it.key);
  const el = document.createElement('article');
  el.className = 'slide';
  const bd = it.backdrop ? `${IMG}w780${esc(it.backdrop)}` : '';
  el.innerHTML = `${bd ? `<img class="bg" alt="" src="${bd}">` : ''}
    <div class="vid">${bd ? `<img alt="" src="${bd}">` : ''}<div class="yt"></div>
      <button class="tap" aria-label="Pozastavit nebo pustit ukázku"></button><div class="bar"><i></i></div></div>
    <div class="hint" hidden></div>
    <div class="info">
      <h2>${esc(it.title)}</h2>
      <div class="meta">${esc(metaLine(it))}</div>
      <div class="tags">${(it.provs || []).map(p => `<span class="p">${esc(p)}</span>`).join('')}</div>
      <p class="ov">${esc(it.overview)}</p>
    </div>
    <div class="rail">
      <button class="like" aria-pressed="false">${ICON.heart}<span>Chci vidět</span></button>
      <button class="seen">${ICON.eye}<span>Už znám</span></button>
      <button class="nope">${ICON.x}<span>Nebaví</span></button>
    </div>`;
  const s = { el, it };
  const ref = atIndex != null ? slides[atIndex] : null;
  if (ref) { slides.splice(atIndex, 0, s); feed.insertBefore(el, ref.el); }
  else { slides.push(s); feed.appendChild(el); }
  feed.querySelector('.empty')?.remove();
  io.observe(el);
  paintSlide(s);
}

function paintSlide(s) {
  const liked = myVote(s.it.key) === 'like';
  const lb = s.el.querySelector('.like');
  lb.classList.toggle('on', liked);
  lb.setAttribute('aria-pressed', liked);
  const e = likeMap()[s.it.key];
  const others = e ? [...e.likes].filter(u => u !== me.id) : [];
  const h = s.el.querySelector('.hint');
  if (others.length && !liked) {
    const names = others.map(nameOf);
    const rest = memberIds().length - 1 - others.length;
    h.innerHTML = `<b>${esc(names[0][0] || '?')}</b><span>${esc(names.join(', '))} ${others.length > 1 ? 'chtějí' : 'chce'} vidět.${rest === 0 ? ' Stačí ty a je to shoda.' : ''}</span>`;
    h.hidden = false;
  } else if (others.length && liked && e.likes.size === memberIds().length) {
    h.innerHTML = '<b>✓</b><span>Shoda. Najdeš v Dnes večer.</span>';
    h.hidden = false;
  } else h.hidden = true;
}

// filmy, které chce vidět partner a já jsem je ještě neviděl, jdou dopředu
function queuePartnerPicks() {
  const m = likeMap();
  const picks = Object.values(m).filter(e => e.item && !e.watched && !e.likes.has(me.id) && !myVote(e.item.key) && !inFeed.has(e.item.key) && e.likes.size);
  if (!picks.length) return;
  const idx = activeIndex() + 2;
  picks.slice(0, 3).forEach((e, i) => addSlide(e.item, Math.min(idx + i * 2, slides.length)));
}

async function more() {
  if (loading) return;
  loading = true;
  try {
    let items = [];
    for (let i = 0; i < 4 && items.length < 3; i++) items = items.concat(await fetchBatch());
    items.forEach(it => addSlide(it));
    if (!items.length && !slides.length) {
      feed.innerHTML = '<div class="empty">Nic dalšího jsem nenašel. Zkus v Lidi a nastavení vybrat víc služeb.</div>';
    }
  } catch (e) {
    err(e);
  } finally {
    loading = false;
  }
  if (slides.length - activeIndex() < 4 && emptyTries++ < 3) more();
  else emptyTries = 0;
}

function resetFeed() {
  deactivate();
  slides.forEach(s => io.unobserve(s.el));
  slides.length = 0; inFeed.clear(); feed.innerHTML = '';
  for (const k in pages) delete pages[k];
  more();
}

// ---------- přehrávač ----------
const ytReady = new Promise(r => { const t = setInterval(() => { if (window.YT && YT.Player) { clearInterval(t); r(); } }, 100); });
let active = null;
const activeIndex = () => Math.max(0, slides.findIndex(s => s === active?.s));

const io = new IntersectionObserver(es => {
  for (const e of es) if (e.isIntersecting && e.intersectionRatio > .6) {
    const s = slides.find(x => x.el === e.target);
    if (s) activate(s);
  }
}, { root: feed, threshold: [.6] });

async function activate(s) {
  if (active?.s === s) return;
  deactivate();
  const a = active = { s, player: null, timer: 0, full: false };
  markShown(s.it.key);
  if (slides.length - slides.indexOf(s) < 5) more();
  if (!s.it.yt || current !== 'feed') return;
  await ytReady;
  if (active !== a) return;
  const div = document.createElement('div');
  s.el.querySelector('.yt').replaceChildren(div);
  a.player = new YT.Player(div, {
    videoId: s.it.yt, host: 'https://www.youtube-nocookie.com',
    playerVars: { autoplay: 1, mute: 1, playsinline: 1, controls: 0, rel: 0, modestbranding: 1, iv_load_policy: 3, fs: 0, disablekb: 1, start: 2 },
    events: {
      onReady: e => { if (active !== a) return; if (!muted) e.target.unMute(); e.target.playVideo(); a.timer = setInterval(() => tick(a), 400); },
      onStateChange: e => { if (e.data === YT.PlayerState.ENDED && active === a) ended(a); },
      onError: () => { if (active === a) next(s); }
    }
  });
}

function deactivate() {
  if (!active) return;
  clearInterval(active.timer);
  try { active.player?.destroy(); } catch {}
  const el = active.s.el;
  el.querySelector('.yt').replaceChildren();
  el.querySelector('.end')?.remove();
  el.querySelector('.bar i').style.width = '0';
  active = null;
}

function tick(a) {
  const p = a.player;
  if (!p?.getDuration) return;
  const d = p.getDuration(), t = p.getCurrentTime();
  if (!d) return;
  a.s.el.querySelector('.bar i').style.width = Math.min(100, t / d * 100) + '%';
  if (!a.full && t / d > .85) {
    a.full = true;
    bumpTaste(a.s.it, 2);
    const v = votes[vid(a.s.it.key)];
    store.vote(pair, vid(a.s.it.key), { uid: me.id, key: a.s.it.key, item: a.s.it, full: true, ...(v?.vote ? { vote: v.vote } : {}) }).catch(err);
  }
}

function ended(a) {
  const s = a.s, liked = myVote(s.it.key) === 'like';
  const box = document.createElement('div');
  box.className = 'end';
  box.innerHTML = `<div class="k">Ukázka dohrála</div><h3>${esc(s.it.title)}</h3>
    <div class="meta">${esc(metaLine(s.it))}</div>
    <button class="btn e-like">${liked ? 'Už máš v listu' : 'Chci vidět'}</button>
    <button class="btn ghost e-again">Pustit znovu</button>
    <button class="btn ghost e-next">Další ukázka</button>`;
  s.el.appendChild(box);
}

function next(s) {
  const n = slides[slides.indexOf(s) + 1];
  if (n) n.el.scrollIntoView({ behavior: 'smooth' });
}

feed.addEventListener('click', e => {
  const el = e.target.closest('.slide');
  if (!el) return;
  const s = slides.find(x => x.el === el);
  if (!s) return;
  const b = e.target.closest('button, .ov');
  if (!b) return;
  if (b.classList.contains('like') || b.classList.contains('e-like')) {
    const liked = myVote(s.it.key) === 'like';
    if (b.classList.contains('e-like') && liked) return next(s);
    vote(s.it, liked ? 'nope' : 'like');
    if (b.classList.contains('e-like')) next(s);
  } else if (b.classList.contains('seen')) { vote(s.it, 'seen'); next(s); }
  else if (b.classList.contains('nope')) { vote(s.it, 'nope'); next(s); }
  else if (b.classList.contains('e-next')) next(s);
  else if (b.classList.contains('e-again')) { el.querySelector('.end')?.remove(); active?.player?.seekTo(0); active?.player?.playVideo(); }
  else if (b.classList.contains('tap')) {
    const p = active?.s === s ? active.player : null;
    if (!p) return;
    if (muted) { unmute(); return; }
    p.getPlayerState() === YT.PlayerState.PLAYING ? p.pauseVideo() : p.playVideo();
  } else if (b.classList.contains('ov')) b.classList.toggle('open');
});

function unmute() {
  muted = false;
  try { active?.player?.unMute(); active?.player?.setVolume(100); active?.player?.playVideo(); } catch {}
  $('#sound').classList.add('off');
}
$('#sound').addEventListener('click', unmute);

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
  if (v === 'feed') { const s = active?.s; active = null; if (s) activate(s); else more(); }
  else { const s = active?.s; deactivate(); if (s) active = { s, player: null, timer: 0 }; }
  if (v === 'tonight') renderTonight();
  if (v === 'list') renderList();
  if (v === 'people') renderPeople();
}

function itemRow(it, extra, acts) {
  const img = it.poster ? `<img alt="" src="${IMG}w185${esc(it.poster)}">` : '<img alt="">';
  return `<div class="item" data-key="${esc(it.key)}">${img}<div>
    <div class="t">${esc(it.title)}</div><div class="m">${esc(metaLine(it))}</div>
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

let provList = null;
async function renderPeople() {
  $('#members').innerHTML = memberIds().map(u => `<span>${esc(nameOf(u))}${u === me.id ? ' (ty)' : ''}</span>`).join('');
  $('#code').textContent = pair;
  $('#rename-in').value = me.name;
  $('#kinds').querySelectorAll('.chip').forEach(c => c.classList.toggle('on', c.dataset.k === kind));
  if (!provList) {
    try {
      if (DEMO) provList = [{ provider_id: 8, provider_name: 'Netflix' }, { provider_id: 1899, provider_name: 'HBO Max' }];
      else {
        const d = await T('/watch/providers/movie', { watch_region: 'CZ' });
        provList = (d.results || []).sort((a, b) => (a.display_priorities?.CZ ?? a.display_priority) - (b.display_priorities?.CZ ?? b.display_priority)).slice(0, 18);
      }
    } catch (e) { provList = []; err(e); }
  }
  const sel = new Set(provs.map(p => p.id));
  $('#provs').innerHTML = provList.map(p => `<button class="chip${sel.has(p.provider_id) ? ' on' : ''}" data-id="${p.provider_id}" data-n="${esc(p.provider_name)}">${esc(p.provider_name)}</button>`).join('');
}
$('#kinds').addEventListener('click', e => {
  const b = e.target.closest('.chip'); if (!b) return;
  kind = b.dataset.k;
  $('#kinds').querySelectorAll('.chip').forEach(c => c.classList.toggle('on', c === b));
});
$('#provs').addEventListener('click', e => { const b = e.target.closest('.chip'); if (b) b.classList.toggle('on'); });
$('#apply').addEventListener('click', () => {
  provs = [...$('#provs').querySelectorAll('.chip.on')].map(c => ({ id: +c.dataset.id, name: c.dataset.n }));
  ls.set('provs', provs); ls.set('kind', kind);
  show('feed'); resetFeed();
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
  if (urlPair) history.replaceState(null, '', location.pathname + (DEMO ? '?demo' : ''));

  try { store = await makeStore(); } catch (e) { return fatal('Nepodařilo se připojit k databázi. Zkontroluj nastavení Firebase v config.js.'); }
  await store.join(pair, me.id, me.name).catch(err);
  store.onPair(pair, d => { members = d.members || {}; if (current === 'people') renderPeople(); afterVotes(); });
  store.onVotes(pair, onVotes);
  more();
}
start();
