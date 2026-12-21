// Our List: a shared to-do list for two phones.
// Data lives in Firestore under lists/{secret code}/items. The code comes from
// the app link (#code), so only people with the link can reach the list.
import { initializeApp } from 'firebase/app';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  connectFirestoreEmulator, collection, doc, onSnapshot, setDoc, updateDoc, deleteDoc,
} from 'firebase/firestore';

const PEOPLE = ['Jas', 'Komal'];
const LISTS = { today: 'Today', upcoming: 'Upcoming', week: 'This week', long: 'Long term' };
const KEEP_DONE_DAYS = 14; // ticked items are removed from the database after this
const LS = { code: 'ourlist.code', name: 'ourlist.name', tab: 'ourlist.tab' };

const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const randomId = (n = 20) => {
  const abc = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  return Array.from(bytes, b => abc[b % abc.length]).join('');
};

// ---------- secret code ----------
function codeFromText(text) {
  const m = String(text || '').trim().match(/#?([A-Za-z0-9]{24,64})\s*$/);
  return m ? m[1] : null;
}
function readCode() {
  const fromHash = codeFromText(location.hash);
  if (fromHash) { localStorage.setItem(LS.code, fromHash); return fromHash; }
  const saved = localStorage.getItem(LS.code);
  if (saved) history.replaceState(null, '', '#' + saved); // so "Add to Home Screen" keeps it
  return saved;
}
const shareLink = code => `${location.origin}${location.pathname}#${code}`;

// ---------- state ----------
let code = readCode();
let me = localStorage.getItem(LS.name);
let tab = LISTS[localStorage.getItem(LS.tab)] ? localStorage.getItem(LS.tab) : 'today';
let items = new Map();
let loaded = false;
let fromCache = false;
let col = null;
let editing = null; // item id in the edit sheet
let toastTimer = null;

// ---------- Firestore ----------
function startSync() {
  const cfg = window.FIREBASE_CONFIG;
  if (!cfg) { render(); return; }
  const app = initializeApp(cfg);
  const db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
  const emu = new URLSearchParams(location.search).get('emulator'); // local testing only
  if (emu) { const [h, p] = emu.split(':'); connectFirestoreEmulator(db, h, Number(p)); }
  col = collection(db, 'lists', code, 'items');
  onSnapshot(col, { includeMetadataChanges: true }, snap => {
    items = new Map(snap.docs.map(d => [d.id, { id: d.id, ...d.data() }]));
    fromCache = snap.metadata.fromCache;
    loaded = true;
    render();
    cleanup();
  }, err => { console.error(err); showToast('Could not reach the list. Check the link.'); });
}
const save = (id, data) => setDoc(doc(col, id), data).catch(fail);
const patch = (id, data) => updateDoc(doc(col, id), data).catch(fail);
const remove = id => deleteDoc(doc(col, id)).catch(fail);
function fail(err) { console.error(err); showToast('That didn’t save. Try again.'); }

let cleaned = false;
function cleanup() {
  if (cleaned || fromCache) return;
  cleaned = true;
  const cutoff = dayKey(new Date(Date.now() - KEEP_DONE_DAYS * 864e5));
  for (const it of items.values()) if (it.done && it.doneDay && it.doneDay < cutoff) remove(it.id);
}

// ---------- actions ----------
// A time with no day means today.
function cleanWhen(due, time) {
  due = due || null; time = time || null;
  if (time && !due) due = dayKey();
  return { due, time: due ? time : null };
}
function addItem(text, list, due, time) {
  text = text.trim().slice(0, 500);
  if (!text) return false;
  const when = cleanWhen(due, time);
  save(randomId(), { text, list: list === 'upcoming' ? 'today' : list, ...when, by: me, createdAt: Date.now(), createdDay: dayKey(), done: false, doneDay: null, doneBy: null });
  if (when.due && when.due > dayKey() && tab !== 'upcoming') showToast(`Added to Upcoming for ${fmtWhen(when.due, when.time)}`);
  return true;
}
function toggle(id) {
  const it = items.get(id);
  if (!it) return;
  if (navigator.vibrate) navigator.vibrate(8);
  patch(id, it.done ? { done: false, doneDay: null, doneBy: null } : { done: true, doneDay: dayKey(), doneBy: me });
}
function deleteItem(id) {
  const it = items.get(id);
  if (!it) return;
  const { id: _, ...data } = it;
  remove(id);
  showToast(`Deleted “${it.text.length > 28 ? it.text.slice(0, 27) + '…' : it.text}”`, 'Undo', () => save(id, data));
}

// ---------- which items show where ----------
const today = () => dayKey();
const visible = it => !it.done || it.doneDay === today(); // ticked items stay (crossed out) until the day ends
// Anything with a day goes on Upcoming until that day comes. From its day on, it shows in
// Today's own section, whichever list it is on. Upcoming also keeps today's dated items.
const dueNow = it => it.due && it.due <= today();
const future = it => it.due && it.due > today();
function inSection(it, sec, onTodayTab) {
  if (sec === 'upcoming') return !!it.due && it.due >= today();
  if (future(it)) return false;
  if (!onTodayTab) return it.list === sec;
  if (sec === 'today') return it.list === 'today' || dueNow(it);
  return it.list === sec && !it.due;
}
const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
const whenKey = it => (it.due ? it.due + ' ' + (it.time || '99:99') : '~');
function sorted(sec, onTodayTab) {
  return [...items.values()].filter(it => inSection(it, sec, onTodayTab) && visible(it))
    .sort((a, b) => (a.done - b.done) || (a.done ? (a.doneDay || '').localeCompare(b.doneDay || '') : 0)
      || cmp(whenKey(a), whenKey(b)) || (a.createdAt - b.createdAt));
}
const openCount = tabName => [...items.values()].filter(it => !it.done && inSection(it, tabName, tabName === 'today')).length;
function upcomingView() {
  const rows = sorted('upcoming', false);
  if (!rows.length) return '<p class="empty">Nothing coming up. Add something with a day.</p>';
  const groups = new Map();
  for (const it of rows) { if (!groups.has(it.due)) groups.set(it.due, []); groups.get(it.due).push(it); }
  let html = '';
  for (const [due, list] of [...groups].sort((a, b) => cmp(a[0], b[0]))) {
    const [y, m, d] = due.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    const diff = Math.round((dt - new Date(today() + 'T00:00')) / 864e5);
    const long = dt.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' });
    const title = diff === 0 ? `Today · ${long}` : diff === 1 ? `Tomorrow · ${long}` : long;
    html += `<div class="label sec">${title}</div><ul class="list">${list.map(it => row(it, false, true)).join('')}</ul>`;
  }
  return html;
}

// ---------- rendering ----------
const ICON_CHECK = '<svg viewBox="0 0 24 24" class="i"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
function shortDay(key) {
  const [y, m, d] = key.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const diff = Math.round((new Date(today() + 'T00:00') - dt) / 864e5);
  if (diff === 1) return 'yesterday';
  if (diff < 7) return dt.toLocaleDateString('en-GB', { weekday: 'short' });
  return dt.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}
function fmtWhen(due, time) {
  if (!due) return '';
  const [y, m, d] = due.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const diff = Math.round((dt - new Date(today() + 'T00:00')) / 864e5);
  const day = diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : diff === -1 ? 'Yesterday'
    : diff > 1 && diff < 7 ? dt.toLocaleDateString('en-GB', { weekday: 'short' })
    : dt.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  return time ? `${day} ${time}` : day;
}
function isLate(it) {
  if (!it.due || it.done) return false;
  if (it.due < today()) return true;
  const n = new Date();
  return it.due === today() && it.time && it.time < `${String(n.getHours()).padStart(2, '0')}:${String(n.getMinutes()).padStart(2, '0')}`;
}
function row(it, showSince, timeOnly) {
  const when = timeOnly ? (it.time ? `<span class="when${isLate(it) ? ' late' : ''}">${it.time}</span>` : '') : it.due ? `<span class="when${isLate(it) ? ' late' : ''}">${fmtWhen(it.due, it.time)}</span>` : '';
  const since = showSince && !it.done && it.createdDay && it.createdDay < today() ? `<span class="since">since ${shortDay(it.createdDay)}</span>` : '';
  const who = it.done && it.doneBy ? `${esc(it.by)} · done by ${esc(it.doneBy)}` : esc(it.by || '');
  return `<li class="item${it.done ? ' done' : ''}" data-id="${it.id}">
    <button class="check tap" data-act="toggle" aria-label="${it.done ? 'Untick' : 'Tick'}">${ICON_CHECK}</button>
    <button class="body" data-act="edit"><span class="text">${esc(it.text)}</span>
      <span class="meta">${when}<span class="who who-${PEOPLE.indexOf(it.by)}">${who}</span>${since}</span></button>
  </li>`;
}
function section(title, list, showSince, emptyText) {
  const rows = sorted(list, tab === 'today');
  if (!rows.length && !emptyText) return '';
  return `${title ? `<div class="label sec">${title}</div>` : ''}
    ${rows.length ? `<ul class="list">${rows.map(it => row(it, showSince)).join('')}</ul>` : `<p class="empty">${emptyText}</p>`}`;
}

function render() {
  const app = $('#app');
  document.body.dataset.screen = !code ? 'setup' : !me ? 'who' : 'list';
  if (!code) { app.innerHTML = setupScreen(); return; }
  if (!me) { app.innerHTML = whoScreen(); return; }
  if (!window.FIREBASE_CONFIG) { app.innerHTML = `<div class="setup"><h1>Almost there</h1><p>The app hasn’t been connected to its database yet.</p></div>`; return; }

  const d = new Date();
  $('#date').textContent = d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  $('[data-act=whoami]').textContent = me;
  $('#title').textContent = LISTS[tab];
  $('#offline').hidden = !(loaded && fromCache && !navigator.onLine);
  for (const b of document.querySelectorAll('.tabs button')) {
    b.classList.toggle('on', b.dataset.tab === tab);
    $('.count', b).textContent = loaded ? openCount(b.dataset.tab) || '' : '';
  }
  $('#new').placeholder = { today: 'Add for today…', upcoming: 'Add an event…', week: 'Add for this week…', long: 'Add a long-term item…' }[tab];

  if (!loaded) { app.innerHTML = '<p class="empty">Loading…</p>'; return; }
  app.innerHTML = tab === 'upcoming' ? upcomingView()
    : tab === 'today'
    ? section('', 'today', true, 'Nothing for today yet.') + section('This week', 'week', true) + section('Long term', 'long', false)
    : tab === 'week' ? section('', 'week', true, 'Nothing for this week yet.')
    : section('', 'long', false, 'No long-term items.');
  if (editing && !items.has(editing)) closeSheet();
}

function setupScreen() {
  return `<div class="setup">
    <h1>Our List</h1>
    <p>Open this app from the link you were sent, or paste it here.</p>
    <form id="paste"><input id="pasteIn" placeholder="Paste the link" autocomplete="off" autocapitalize="off" spellcheck="false"><button class="btn tap">Open</button></form>
    <div class="or">or</div>
    <button class="btn ghost tap" data-act="newlist">Start a new list</button>
  </div>`;
}
function whoScreen() {
  return `<div class="setup">
    <h1>Who’s this?</h1>
    <p>Your name shows on the things you add. You only pick once on this phone.</p>
    <div class="people">${PEOPLE.map((p, i) => `<button class="btn person who-${i} tap" data-act="iam" data-name="${p}">${p}</button>`).join('')}</div>
  </div>`;
}

// ---------- edit sheet ----------
function openSheet(id) {
  const it = items.get(id);
  if (!it) return;
  editing = id;
  $('#editText').value = it.text;
  for (const b of document.querySelectorAll('[data-move]')) b.hidden = b.dataset.move === it.list;
  $('#editDate').value = it.due || '';
  $('#editTime').value = it.time || '';
  $('#editMeta').textContent = `Added by ${it.by || 'someone'}${it.createdDay ? ' · ' + (it.createdDay === today() ? 'today' : shortDay(it.createdDay)) : ''}`;
  document.body.classList.add('sheet-open');
}
function closeSheet() { editing = null; document.body.classList.remove('sheet-open'); $('#editText').blur(); }

// ---------- toast ----------
function showToast(msg, action, fn) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span>${action ? `<button class="tap">${esc(action)}</button>` : ''}`;
  if (action) $('button', t).onclick = () => { fn(); hideToast(); };
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, 6000);
}
function hideToast() { $('#toast').classList.remove('show'); }

// ---------- events ----------
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act], .tabs button');
  if (!el) return;
  const id = el.closest('.item')?.dataset.id;
  switch (el.dataset.act) {
    case 'toggle': toggle(id); break;
    case 'edit': openSheet(id); break;
    case 'iam': me = el.dataset.name; localStorage.setItem(LS.name, me); render(); break;
    case 'newlist': {
      code = randomId(32);
      localStorage.setItem(LS.code, code);
      history.replaceState(null, '', '#' + code);
      startSync(); render(); break;
    }
    case 'share': shareList(); break;
    case 'whoami': if (!confirm(`This phone is set to ${me}. Switch?`)) break; me = null; localStorage.removeItem(LS.name); render(); break;
    default:
      if (el.dataset.tab) { tab = el.dataset.tab; localStorage.setItem(LS.tab, tab); setWhen(tab === 'upcoming'); render(); window.scrollTo(0, 0); }
  }
});
document.addEventListener('submit', e => {
  e.preventDefault();
  if (e.target.id === 'add') {
    const inp = $('#new');
    if (tab === 'upcoming' && inp.value.trim() && !$('#addDate').value) { setWhen(true); showToast('Pick a day for the event first.'); return; }
    if (addItem(inp.value, tab, $('#addDate').value, $('#addTime').value)) { inp.value = ''; setWhen(false); if (tab === 'upcoming') setWhen(true); }
  }
  if (e.target.id === 'paste') {
    const c = codeFromText($('#pasteIn').value);
    if (!c) { showToast('That doesn’t look like the list link.'); return; }
    code = c; localStorage.setItem(LS.code, c); history.replaceState(null, '', '#' + c);
    startSync(); render();
  }
  if (e.target.id === 'editForm') {
    const t = $('#editText').value.trim();
    const it = items.get(editing);
    if (it) {
      const when = cleanWhen($('#editDate').value, $('#editTime').value);
      const change = {};
      if (t && t !== it.text) change.text = t.slice(0, 500);
      if (when.due !== (it.due || null) || when.time !== (it.time || null)) Object.assign(change, when);
      if (Object.keys(change).length) patch(editing, change);
    }
    closeSheet();
  }
});
for (const b of document.querySelectorAll('[data-move]')) b.onclick = () => {
  if (items.has(editing)) { patch(editing, { list: b.dataset.move }); showToast(`Moved to ${LISTS[b.dataset.move]}`); }
  closeSheet();
};
$('#editDelete').onclick = () => { const id = editing; closeSheet(); deleteItem(id); };
$('#scrim').onclick = closeSheet;
$('#editClear').onclick = () => { $('#editDate').value = ''; $('#editTime').value = ''; };

// "When" row on the add bar: optional day and time for the new item.
function setWhen(open) {
  document.body.classList.toggle('when-open', open);
  if (!open) { $('#addDate').value = ''; $('#addTime').value = ''; }
  markWhen();
}
function markWhen() { $('#whenBtn').classList.toggle('set', !!($('#addDate').value || $('#addTime').value)); }
$('#whenBtn').onclick = () => setWhen(!document.body.classList.contains('when-open'));
$('#whenClear').onclick = () => setWhen(false);
$('#addDate').oninput = $('#addTime').oninput = markWhen;
$('#editCancel').onclick = closeSheet;

async function shareList() {
  const url = shareLink(code);
  try {
    if (navigator.share) { await navigator.share({ title: 'Our List', url }); return; }
  } catch (err) { if (err.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(url); showToast('Link copied. Send it to the other phone.'); }
  catch { prompt('Copy this link', url); }
}

// Redraw when the day changes or the app comes back to the front.
let lastDay = today();
setInterval(() => { if (today() !== lastDay) { lastDay = today(); render(); } }, 30000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') render(); });
addEventListener('online', render);
addEventListener('offline', render);
addEventListener('hashchange', () => {
  const c = codeFromText(location.hash);
  if (c && c !== code) { localStorage.setItem(LS.code, c); location.reload(); }
});

if (code) startSync();
if (tab === 'upcoming') setWhen(true);
render();

if ('serviceWorker' in navigator && location.protocol.startsWith('http') && !location.search.includes('emulator')) {
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => {
    r.update();
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') r.update(); });
  });
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (reloaded) return; reloaded = true; location.reload(); });
}
