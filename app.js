'use strict';

/* ---------- Storage (IndexedDB, on the device itself) ---------- */
let db;
function openDB() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('recipes-db', 2);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('recipes')) d.createObjectStore('recipes', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
const store = (mode, name = 'recipes') => db.transaction(name, mode).objectStore(name);
const asPromise = req => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
const dbAll = () => asPromise(store('readonly').getAll());
/* Every change is saved together with a "dirty" mark, in one transaction, so the cloud backup (cloud.js)
   always knows what still has to be uploaded — also after a restart or a day without internet.
   rec.mod = when the recipe was last changed; when two copies differ, the newer one wins. */
const modOf = r => r.mod || r.updated || r.created || 0;
function writeMarked(fn) {
  return new Promise((res, rej) => {
    const tx = db.transaction(['recipes', 'meta'], 'readwrite');
    fn(tx.objectStore('recipes'), tx.objectStore('meta'));
    tx.oncomplete = () => { res(); cloudChanged(); };
    tx.onerror = tx.onabort = () => rej(tx.error);
  });
}
const cloudChanged = () => { if (typeof Cloud !== 'undefined') Cloud.changed(); };
const writeRec = (rec, op) => writeMarked((R, M) => { R.put(rec); M.put({ op, mod: modOf(rec) }, 'dirty:' + rec.id); });
const dbPut = rec => { rec.mod = Math.max(Date.now(), modOf(rec) + 1); return writeRec(rec, 'put'); };
const dbKeepDate = rec => writeRec(rec, 'restore');   // from a backup file / old version: keeps its original date
const dbDelete = id => {
  const rec = recipes.find(r => r.id === id);
  return writeMarked((R, M) => { R.delete(id); M.put({ op: 'del', mod: Math.max(Date.now(), rec ? modOf(rec) + 1 : 0), rec: rec || null }, 'dirty:' + id); });
};
const metaGet = key => asPromise(store('readonly', 'meta').get(key));
const metaPut = (key, val) => asPromise(store('readwrite', 'meta').put(val, key));

/* ---------- Helpers ---------- */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const lines = s => String(s || '').split('\n').map(l => l.trim()).filter(Boolean);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const app = document.getElementById('app');
let recipes = [];

async function refresh() {
  recipes = (await dbAll()).sort((a, b) => a.title.localeCompare(b.title, 'he'));
}

/* ---------- Folders (nested categories she builds herself) ----------
   folder = { id, name, emoji, parent }   parent = id of the folder it sits in, or null for top level
   recipe.catId = id of the folder the recipe is in ('' = no folder) */
const DEFAULT_CATS = [
  { name: 'עוגות ומאפים', emoji: '🍰' }, { name: 'קינוחים', emoji: '🍮' }, { name: 'בשר ועוף', emoji: '🍗' },
  { name: 'דגים', emoji: '🐟' }, { name: 'תבשילים', emoji: '🍲' }, { name: 'תוספות', emoji: '🍚' },
  { name: 'סלטים', emoji: '🥗' }, { name: 'מרקים', emoji: '🥣' }, { name: 'חגים', emoji: '🕯️' }, { name: 'אחר', emoji: '🍽️' },
];
// Icons she can pick for a folder, grouped so they're easy to find
const EMOJI_GROUPS = [
  ['מאפים ומתוקים', ['🍩', '🍰', '🎂', '🧁', '🍪', '🥐', '🍞', '🥖', '🥨', '🥯', '🫓', '🥞', '🧇', '🍮', '🍨', '🍦', '🍫', '🍬', '🍯']],
  ['פשטידות ומנות', ['🥧', '🍳', '🥚', '🧀', '🫕', '🥘', '🍲', '🍛', '🍝', '🍜', '🥟', '🍕', '🥙', '🌯', '🥪', '🍚', '🥣']],
  ['ירקות ופירות', ['🥦', '🥕', '🌽', '🍆', '🫑', '🥒', '🥬', '🍅', '🧅', '🧄', '🥔', '🍠', '🍄', '🫒', '🥑', '🥗', '🌶️', '🍋', '🍎', '🍊', '🍓', '🍇', '🍌', '🍉', '🥜']],
  ['בשר ודגים', ['🍗', '🍖', '🥩', '🍔', '🌭', '🐟', '🍤', '🍣']],
  ['שונות', ['📁', '🕯️', '🍷', '☕', '🫖', '🧃', '❤️', '⭐', '🎉', '🍽️']],
];
const NO_CAT = 'ללא תיקייה';
let cats = [];

const catById = id => cats.find(c => c.id === id);
const childrenOf = pid => cats.filter(c => (c.parent || null) === (pid || null));
const emojiOf = id => (catById(id) || {}).emoji || '🍽️';
const inNoFolder = r => !r.catId || !catById(r.catId);
function catPath(id) {
  const parts = [];
  for (let c = catById(id), guard = 0; c && guard < 30; c = catById(c.parent), guard++) parts.unshift(c.name);
  return parts.join(' › ');
}
function descendantIds(id) {
  const ids = new Set([id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const c of cats) if (c.parent && ids.has(c.parent) && !ids.has(c.id)) { ids.add(c.id); grew = true; }
  }
  return ids;
}
function depthFirst(pid = null, depth = 0, out = []) {
  for (const c of childrenOf(pid)) { out.push({ c, depth }); depthFirst(c.id, depth + 1, out); }
  return out;
}

async function loadCats() {
  const saved = await metaGet('categories'), stored = saved || DEFAULT_CATS;
  const mod = await metaGet('catsMod');
  // older versions stored {name, emoji} without ids
  cats = stored.map(c => ({ id: c.id || uid(), name: c.name, emoji: c.emoji || '📁', parent: c.parent || null, pinned: !!c.pinned }));
  await storeCats(mod !== undefined ? mod : saved ? Date.now() : 0);   // 0 = the untouched default folders
}
const storeCats = mod => new Promise((res, rej) => {
  const tx = db.transaction('meta', 'readwrite'), M = tx.objectStore('meta');
  M.put(cats, 'categories'); M.put(mod, 'catsMod');
  tx.oncomplete = res; tx.onerror = tx.onabort = () => rej(tx.error);
});
const saveCats = (mod = Date.now()) => writeMarked((R, M) => {
  M.put(cats, 'categories'); M.put(mod, 'catsMod'); M.put({ op: 'put', mod }, 'dirty:~folders');
});

/* ---------- Meals: recipes she plans to cook together, as a list to tick off ----------
   meal = { id, name, items: [{ id: recipe id, title, done }], mod }   newest first
   A deleted meal stays in the list with deleted: true, so the cloud copy knows about it. */
let meals = [];
const liveMeals = () => meals.filter(m => !m.deleted);
const mealById = id => liveMeals().find(m => m.id === id);
// Meals from the tablet, the cloud or a backup file → one fixed, safe shape
const cleanMeals = list => (Array.isArray(list) ? list : []).filter(m => m && /^[\w-]+$/.test(m.id || '')).map(m => ({
  id: m.id, name: String(m.name || 'ארוחה'), mod: Number(m.mod) || 0, deleted: !!m.deleted,
  items: (Array.isArray(m.items) ? m.items : []).filter(i => i && /^[\w-]+$/.test(i.id || '')).map(i => ({ id: i.id, title: String(i.title || ''), done: !!i.done })),
}));
// Joins two lists; for a meal that is in both, the newer copy wins
function mergeMeals(a, b) {
  const out = new Map(a.map(m => [m.id, m]));
  for (const m of b) if (!out.has(m.id) || m.mod > out.get(m.id).mod) out.set(m.id, m);
  return [...out.values()].sort((x, y) => (x.id < y.id ? 1 : -1));   // ids start with the time they were made
}
const storeMeals = () => metaPut('meals', meals);
const saveMeals = () => writeMarked((R, M) => { M.put(meals, 'meals'); M.put({ op: 'put', mod: Date.now() }, 'dirty:~meals'); });
const touchMeal = m => { m.mod = Math.max(Date.now(), m.mod + 1); return saveMeals(); };

// Bring recipes saved by older versions of the app up to date.
async function migrateRecipes() {
  let catsChanged = false;
  for (const r of recipes) {
    let changed = false;
    // 1) category *name* → folder id
    if (r.catId === undefined) {
      let c = r.category ? cats.find(x => x.name === r.category && !x.parent) : null;
      if (!c && r.category) { c = { id: uid(), name: r.category, emoji: '📁', parent: null }; cats.push(c); catsChanged = true; }
      r.catId = c ? c.id : '';
      delete r.category;
      changed = true;
    }
    // 2) separate "ingredients" + "steps" boxes → one "ingredients and method" box
    if (r.body === undefined && r.html === undefined) {
      const parts = [];
      if ((r.ingredients || '').trim()) parts.push('מצרכים:\n' + r.ingredients.trim());
      if ((r.steps || '').trim()) parts.push('אופן ההכנה:\n' + r.steps.trim());
      r.body = parts.join('\n\n');
      delete r.ingredients; delete r.steps;
      changed = true;
    }
    // 3) plain text → formatted text (bold / underline…)
    if (r.html === undefined) {
      r.html = textToHtml(r.body);
      delete r.body;
      changed = true;
    }
    // 4) the "link" and "notes" boxes were removed: keep what was in them at the end of the recipe text
    if (r.notes !== undefined || r.link !== undefined) {
      const notes = (r.notes || '').trim(), link = (r.link || '').trim();
      if (notes) r.html += '<div><br></div><h3>הערות:</h3>' + textToHtml(notes);
      if (link) r.html += `<div>${esc(link)}</div>`;
      delete r.notes; delete r.link;
      changed = true;
    }
    if (changed) await dbKeepDate(r);
  }
  if (catsChanged) await saveCats();
}

/* Photo framing: which part of the photo shows when it doesn't fit the frame ("x% y%", set by dragging) */
const posOf = r => (/^\d{1,3}(\.\d)?% \d{1,3}(\.\d)?%$/.test(r.imagePos || '') ? r.imagePos : '50% 50%');
const posStyle = r => `style="object-position:${posOf(r)}"`;
const clamp = v => Math.min(100, Math.max(0, v));

/* Link to a video. Takes whatever she pasted (YouTube's "share" may add words around the address)
   and returns a clean http(s) address, or '' if there is none. Nothing but http(s) is ever opened. */
function videoUrl(text) {
  const t = String(text || '').trim();
  const m = /https?:\/\/[^\s<>"']+/i.exec(t) || /^(?:[\w-]+\.)+[a-z]{2,}(?:[\/?#][^\s<>"']*)?$/i.exec(t);
  if (!m) return '';
  try { return new URL(/^https?:/i.test(m[0]) ? m[0] : 'https://' + m[0]).href; } catch { return ''; }
}

/* ---------- Formatted recipe text ----------
   Stored as a small, safe subset of HTML: bold, italic, underline, headings, lists, line breaks.
   Anything else (colours, fonts, links, scripts…) is stripped — also from text pasted from Word / ChatGPT. */
const RICH_TAGS = { B: 'b', STRONG: 'b', I: 'i', EM: 'i', U: 'u', BR: 'br', DIV: 'div', P: 'div',
  H1: 'h3', H2: 'h3', H3: 'h3', H4: 'h3', H5: 'h3', H6: 'h3', UL: 'ul', OL: 'ol', LI: 'li' };
// Text colours and sizes she can choose (the only ones kept when saving)
const TEXT_COLORS = [['#2d2a26', 'שחור'], ['#c0392b', 'אדום'], ['#d35400', 'כתום'], ['#b7950b', 'חרדל'],
  ['#27ae60', 'ירוק'], ['#2a6fb0', 'כחול'], ['#8e44ad', 'סגול'], ['#8b5a2b', 'חום'], ['#7a6f64', 'אפור']];
// Sizes like in Word; 14 is the normal text. Stored as <font data-pt="16">, drawn by the font[data-pt] rules in style.css
const TEXT_SIZES = ['11', '12', '13', '14', '15', '16', '17', '18', '20', '24'];
const NORMAL_SIZE = 14;
const COLOR_SET = new Set(TEXT_COLORS.map(c => c[0]).filter(c => c !== '#2d2a26'));
const PT_SET = new Set(TEXT_SIZES);
const SIZE_SET = new Set(['2', '5', '6']);   // small / large / very large, from recipes written before the numbers
function rgbToHex(c) {
  const m = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(c || '');
  return m ? '#' + m.slice(1).map(v => (+v).toString(16).padStart(2, '0')).join('') : (c || '').toLowerCase();
}
const RICH_DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'IMG', 'SVG', 'META', 'LINK', 'TITLE', 'HEAD',
  'NOSCRIPT', 'TEMPLATE', 'VIDEO', 'AUDIO', 'CANVAS', 'INPUT', 'BUTTON', 'SELECT', 'TEXTAREA', 'FORM']);
function sanitizeHtml(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = String(html || '');
  const out = document.createElement('div');
  const walk = (node, parent) => {
    for (const n of [...node.childNodes]) {
      if (n.nodeType === 3) { parent.appendChild(document.createTextNode(n.nodeValue)); continue; }
      if (n.nodeType !== 1 || RICH_DROP.has(n.tagName)) continue;
      if (n.tagName === 'FONT') {   // colour / size from the toolbar
        const el = document.createElement('font');
        const color = rgbToHex(n.getAttribute('color')), size = n.getAttribute('size'), pt = n.getAttribute('data-pt');
        if (COLOR_SET.has(color)) el.setAttribute('color', color);
        if (PT_SET.has(pt)) el.setAttribute('data-pt', pt);
        else if (SIZE_SET.has(size)) el.setAttribute('size', size);
        if (el.attributes.length) { parent.appendChild(el); walk(n, el); } else walk(n, parent);
        continue;
      }
      let tag = RICH_TAGS[n.tagName];
      const st = n.style || {};
      if (tag === 'b' && st.fontWeight === 'normal') tag = null;           // Google Docs wraps everything in <b style="font-weight:normal">
      if (!tag && (st.fontWeight === 'bold' || +st.fontWeight >= 600)) tag = 'b';   // Word / Docs bold
      else if (!tag && /underline/.test(st.textDecoration || st.textDecorationLine || '')) tag = 'u';
      if (tag) { const el = document.createElement(tag); parent.appendChild(el); walk(n, el); }
      else walk(n, parent);
    }
  };
  walk(tpl.content, out);
  return out.innerHTML;
}
// Old plain text → formatted text. A short line ending with ":" becomes a heading (as before).
function textToHtml(text) {
  return String(text || '').split('\n').map(l => {
    const t = l.trim();
    if (!t) return '<div><br></div>';
    if (/[:：]$/.test(t) && t.length <= 40) return `<h3>${esc(t)}</h3>`;
    return `<div>${esc(t)}</div>`;
  }).join('');
}
// Formatted text → plain text (for search and sharing). With marks=true, bold becomes *bold* (WhatsApp style).
function htmlToText(html, marks = false) {
  const tpl = document.createElement('template');
  tpl.innerHTML = sanitizeHtml(html);
  let out = '';
  const walk = node => {
    for (const n of node.childNodes) {
      if (n.nodeType === 3) { out += n.nodeValue; continue; }
      const t = n.tagName;
      if (t === 'BR') { out += '\n'; continue; }
      const block = ['DIV', 'H3', 'LI', 'UL', 'OL'].includes(t);
      if (block && out && !out.endsWith('\n')) out += '\n';
      if (t === 'LI') out += n.parentElement && n.parentElement.tagName === 'OL'
        ? `${[...n.parentElement.children].indexOf(n) + 1}. ` : '• ';
      const star = marks && (t === 'B' || t === 'H3') && n.textContent.trim();
      if (star) out += (out && !/\s$/.test(out) ? ' ' : '') + '*';   // WhatsApp needs a space before *bold*
      walk(n);
      if (star) out += '*';
      if (block && !out.endsWith('\n')) out += '\n';
    }
  };
  walk(tpl.content);
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/* Folder order = their order in the list. Moving swaps with the neighbour in the same folder. */
const isFirst = c => childrenOf(c.parent)[0] === c;
const isLast = c => { const s = childrenOf(c.parent); return s[s.length - 1] === c; };
function moveAmongSiblings(c, dir) {
  const sibs = childrenOf(c.parent), other = sibs[sibs.indexOf(c) + dir];
  if (!other) return;
  const i = cats.indexOf(c), j = cats.indexOf(other);
  [cats[i], cats[j]] = [cats[j], cats[i]];
}

/* Choose where to move a folder: the top level, or any folder that isn't the folder itself or inside it */
function pickFolder(moving) {
  return new Promise(resolve => {
    const banned = descendantIds(moving.id);
    const d = document.createElement('dialog');
    d.className = 'emoji-dlg pin-dlg';
    d.innerHTML = `<div class="emoji-inner"><h3>להעביר את "${esc(moving.name)}" אל…</h3>
      <div class="pin-list">
        <button type="button" class="pin-item ${!moving.parent ? 'on' : ''}" data-dest=""><span>🏠 הרמה הראשית</span></button>
        ${depthFirst().filter(({ c }) => !banned.has(c.id)).map(({ c, depth }) => `
          <button type="button" class="pin-item ${c.id === moving.parent ? 'on' : ''}" data-dest="${c.id}" style="padding-inline-start:${12 + (depth + 1) * 24}px">
            <span>${c.emoji} ${esc(c.name)}</span></button>`).join('')}
      </div>
      <button type="button" class="btn secondary wide" data-cancel>ביטול</button></div>`;
    const done = v => { d.close(); d.remove(); resolve(v); };
    d.oncancel = e => { e.preventDefault(); done(undefined); };
    d.onclick = ev => {
      const b = ev.target.closest('button');
      if (!b) { if (ev.target === d) done(undefined); return; }
      if ('cancel' in b.dataset) return done(undefined);
      done(b.dataset.dest || null);
    };
    document.body.appendChild(d);
    d.showModal();
  });
}

function askFolderName(parent, current = '', exceptId = null) {
  const input = prompt(current ? 'שם חדש לתיקייה:' : 'שם התיקייה החדשה:', current);
  const name = (input || '').trim();
  if (!name || name === current) return null;
  if (childrenOf(parent).some(c => c.name === name && c.id !== exceptId)) {
    alert(`כבר יש כאן תיקייה בשם "${name}"`); return null;
  }
  return name;
}
async function addFolder(parent = null) {
  const name = askFolderName(parent);
  if (!name) return null;
  const c = { id: uid(), name, emoji: '📁', parent };
  cats.push(c);
  await saveCats();
  return c;
}

function pickEmoji(current) {
  return new Promise(resolve => {
    const d = document.createElement('dialog');
    d.className = 'emoji-dlg';
    d.innerHTML = `<div class="emoji-inner"><h3>בחרי סמל</h3><div class="emoji-scroll">${EMOJI_GROUPS.map(([title, list]) =>
      `<div class="emoji-group">${title}</div><div class="emoji-grid">${list.map(e =>
        `<button type="button" class="${e === current ? 'on' : ''}">${e}</button>`).join('')}</div>`).join('')}</div>
      <button type="button" class="btn secondary wide" data-cancel>ביטול</button></div>`;
    const done = v => { d.close(); d.remove(); resolve(v); };
    d.oncancel = e => { e.preventDefault(); done(null); }; // Back button / Escape
    d.onclick = ev => {
      const b = ev.target.closest('button');
      if (b && !('cancel' in b.dataset)) done(b.textContent);
      else if (b || ev.target === d) done(null);
    };
    document.body.appendChild(d);
    d.showModal();
  });
}

/* ---------- Router ---------- */
/* Navigation: we keep our own list of the screens she went through (like the browser's history),
   so "Back" always returns to the screen she came from — never to the same page twice, never out of the app. */
const navStack = [];          // e.g. ['#/', '#/r/abc', '#/edit/abc']
const scrollMemo = {};        // where each screen was scrolled to, to come back to the same spot
let navReplace = false;
const curHash = () => (location.hash && location.hash !== '#' ? location.hash : '#/');
function trackNav() {
  const h = curHash(), prev = navStack[navStack.length - 1];
  if (prev !== undefined) scrollMemo[prev] = window.scrollY;
  let wentBack = false;
  if (navStack.length > 1 && navStack[navStack.length - 2] === h) { navStack.pop(); wentBack = true; }   // Back (ours or Android's)
  else if (navReplace && navStack.length) navStack[navStack.length - 1] = h;
  else if (prev !== h) navStack.push(h);
  navReplace = false;
  return wentBack;
}
function go(hash, replace = false) {
  if (curHash() === hash) return route();
  if (replace) { navReplace = true; location.replace(hash); } else location.hash = hash;
}
// Go "up" to a screen: if it's the one she came from, step back to it; otherwise open it in place of this one
function goUpTo(hash) {
  if (navStack.length > 1 && navStack[navStack.length - 2] === hash) history.back();
  else go(hash, true);
}
const goBack = (fallback = '#/') => (navStack.length > 1 ? history.back() : go(fallback, true));

function route() {
  const wentBack = trackNav();
  const [, page, id] = (curHash().slice(1) || '/').split('/');
  window.scrollTo(0, 0);
  if (wentBack && scrollMemo[curHash()]) setTimeout(() => window.scrollTo(0, scrollMemo[curHash()]), 30);
  document.onpaste = null;
  document.onselectionchange = null;
  document.body.classList.remove('text-editing');
  keepAwake(page === 'r');
  if (page === 'r') return viewRecipe(id);
  if (page === 'edit') return viewEdit(id);
  if (page === 'new') return viewEdit(null, id);
  if (page === 'meals') return viewMeals();
  if (page === 'meal') return viewMeal(id);
  if (page === 'settings') return viewSettings();
  return viewHome();
}

/* ---------- Backup ---------- */
const DAY = 864e5;
const getNum = k => { try { return Number(localStorage.getItem(k)) || 0; } catch { return 0; } };
const setNum = (k, v) => { try { localStorage.setItem(k, String(v)); } catch {} };
// While the app is starting, cloud.js isn't loaded yet: go by the last successful cloud backup
const cloudHealthy = () => (typeof Cloud !== 'undefined' ? Cloud.healthy() : Date.now() - getNum('lastCloud') < 7 * DAY);
function needsBackup() {
  if (!recipes.length) return false;
  const last = getNum('lastBackup');
  if (Date.now() < getNum('remindAfter')) return false;
  const latestChange = Math.max(...recipes.map(r => r.updated || r.created || 0));
  if (latestChange <= last) return false;
  if (cloudHealthy()) return false;   // the cloud does it for her
  return last ? Date.now() - last > 7 * DAY : recipes.length >= 3;
}
function backupReminder() {
  if (!needsBackup()) return '';
  return `<div class="remind" id="remind"><span>💾 יש מתכונים שעוד לא נשמרו בגיבוי.</span>
    <button class="btn" id="remindNow">לגבות עכשיו</button><button class="later" id="remindLater">אחר כך</button></div>`;
}
async function doBackup() {
  const data = JSON.stringify({ app: 'mom-recipes', version: 3, exported: new Date().toISOString(), categories: cats, recipes, meals });
  const name = `recipes-backup-${new Date().toISOString().slice(0, 10)}.json`;
  const file = new File([data], name, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'גיבוי מתכונים' }); setNum('lastBackup', Date.now()); return true; }
    catch (err) { if (err.name === 'AbortError') return false; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  setNum('lastBackup', Date.now());
  return true;
}

/* ---------- Keep the screen on while a recipe is open ---------- */
let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && 'wakeLock' in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && location.hash.startsWith('#/r/')) keepAwake(true);
});

/* ---------- Home: the whole folder tree ---------- */
const ui = { q: '' };
const openFolders = new Set();
let treeEdit = false;

function viewHome() {
  app.innerHTML = `
    <header class="top"><h1>המתכונים של אמא</h1>
      <span class="top-tools">
        <button class="chip ${treeEdit ? 'on' : ''}" id="editToggle">${treeEdit ? '✔️ סיום' : '✏️ עריכת תיקיות'}</button>
        <a class="icon-btn" href="#/settings" aria-label="גיבוי">⚙️</a></span></header>
    <div id="cloudHome"></div>
    ${draftNote()}
    ${backupReminder()}
    <div class="search"><input id="q" type="search" placeholder="חיפוש לפי שם או מצרך…" value="${esc(ui.q)}"></div>
    <a class="meals-link" href="#/meals"><span class="f-emoji">🍽️</span><span class="f-name">תכנון ארוחות</span><span class="f-arrow"></span></a>
    <div id="results" class="grid"></div>
    <div id="treeWrap"></div>
    <a class="fab" href="#/new">＋ מתכון חדש</a>`;
  app.querySelector('#q').addEventListener('input', e => { ui.q = e.target.value; showSearchOrTree(); });
  app.querySelector('#editToggle').onclick = () => { treeEdit = !treeEdit; viewHome(); };
  const remind = app.querySelector('#remind');
  if (remind) {
    app.querySelector('#remindNow').onclick = async () => { if (await doBackup()) remind.remove(); };
    app.querySelector('#remindLater').onclick = () => { setNum('remindAfter', Date.now() + 3 * DAY); remind.remove(); };
  }
  const dn = app.querySelector('#draftNote');
  if (dn) {
    const d = loadDraft();
    app.querySelector('#draftGo').onclick = () => { location.hash = d.isNew ? '#/new' : '#/edit/' + d.id; };
    app.querySelector('#draftDrop').onclick = () => {
      if (confirm('למחוק את המתכון שלא נשמר?')) { clearDraft(); dn.remove(); }
    };
  }
  renderTree(app.querySelector('#treeWrap'));
  showSearchOrTree();
  if (typeof Cloud !== 'undefined') Cloud.paintHome();
}

/* A recipe she started and didn't save (e.g. the tablet closed the app while she was in Google) */
function draftNote() {
  const d = loadDraft();
  if (!d) return '';
  if (!d.isNew && !recipes.some(r => r.id === d.id)) { clearDraft(); return ''; }
  const title = (d.data && d.data.title || '').trim();
  return `<div class="remind" id="draftNote"><span>✏️ יש מתכון שהתחלת ולא נשמר${title ? `: <b>${esc(title)}</b>` : ''}</span>
    <button class="btn" id="draftGo">להמשיך</button><button class="later" id="draftDrop">למחוק</button></div>`;
}

/* ---------- Move a recipe: long-press it, then drag it onto a folder ---------- */
let dragBlockScroll = false;
// While dragging, stop the page from scrolling under her finger (must be a non-passive listener)
document.addEventListener('touchmove', e => { if (dragBlockScroll) e.preventDefault(); }, { passive: false });

function enableRecipeDrag(tree) {
  const HOLD_MS = 450, SLOP = 10;
  let pending = null, drag = null, suppressClick = false;

  // Long-press on a link normally opens Android's link menu / text selection — not here.
  tree.addEventListener('contextmenu', e => { if (e.target.closest('.f-recipe')) e.preventDefault(); });
  tree.addEventListener('dragstart', e => { if (e.target.closest('.f-recipe')) e.preventDefault(); }); // computer: no native link drag
  tree.addEventListener('click', e => {
    if (suppressClick && e.target.closest('.f-recipe')) { e.preventDefault(); e.stopPropagation(); }
    suppressClick = false;
  }, true);

  tree.addEventListener('pointerdown', e => {
    const link = e.target.closest('.f-recipe');
    if (!link || e.button > 0) return;
    pending = { link, x: e.clientX, y: e.clientY, id: e.pointerId,
      timer: setTimeout(() => startDrag(), HOLD_MS) };
  });

  function startDrag() {
    if (!pending) return;
    const { link, x, y, id } = pending;
    pending = null;
    const r = recipes.find(x => x.id === link.dataset.rid);
    if (!r) return;
    const ghost = link.cloneNode(true);
    ghost.className = 'f-recipe drag-ghost';
    ghost.style.width = link.offsetWidth + 'px';
    document.body.appendChild(ghost);
    link.classList.add('dragging');
    drag = { r, link, ghost, id, x, y, dx: link.getBoundingClientRect().left - x, dy: link.getBoundingClientRect().top - y,
      target: undefined, hoverEl: null, hoverSince: 0, raf: 0 };
    dragBlockScroll = true;
    suppressClick = true;
    try { tree.setPointerCapture(id); } catch {}
    if (navigator.vibrate) navigator.vibrate(30);
    moveGhost(x, y);
    drag.raf = requestAnimationFrame(autoScroll);
  }

  function moveGhost(x, y) {
    drag.x = x; drag.y = y;
    drag.ghost.style.transform = `translate(${x + drag.dx}px, ${y + drag.dy}px)`;
    // which folder is under the finger?
    const el = document.elementFromPoint(x, y);
    const summary = el && el.closest('.folder > summary');
    const folder = summary && summary.parentElement;
    if (drag.hoverEl !== summary) {
      if (drag.hoverEl) drag.hoverEl.classList.remove('drop-here');
      drag.hoverEl = summary; drag.hoverSince = Date.now();
      if (summary) summary.classList.add('drop-here');
    }
    drag.target = folder ? (folder.dataset.id === 'none' ? '' : folder.dataset.id) : undefined;
  }

  // Scroll when the finger is near the top/bottom edge; open a closed folder she hovers over for a moment
  function autoScroll() {
    if (!drag) return;
    const edge = 90, h = window.innerHeight;
    if (drag.y < edge) window.scrollBy(0, -Math.ceil((edge - drag.y) / 6));
    else if (drag.y > h - edge) window.scrollBy(0, Math.ceil((drag.y - (h - edge)) / 6));
    const f = drag.hoverEl && drag.hoverEl.parentElement;
    if (f && !f.open && Date.now() - drag.hoverSince > 700) { f.open = true; openFolders.add(f.dataset.id); }
    moveGhost(drag.x, drag.y);
    drag.raf = requestAnimationFrame(autoScroll);
  }

  tree.addEventListener('pointermove', e => {
    if (pending && Math.hypot(e.clientX - pending.x, e.clientY - pending.y) > SLOP) {
      clearTimeout(pending.timer); pending = null;          // she's scrolling, not long-pressing
    }
    if (drag && e.pointerId === drag.id) { e.preventDefault(); moveGhost(e.clientX, e.clientY); }
  });

  const finish = async (e, cancelled) => {
    if (pending) { clearTimeout(pending.timer); pending = null; }
    if (!drag || (e && e.pointerId !== drag.id)) return;
    const d = drag; drag = null; dragBlockScroll = false;
    setTimeout(() => { suppressClick = false; }, 400);   // only swallow the click that ends this drag, never her next tap
    cancelAnimationFrame(d.raf);
    d.ghost.remove(); d.link.classList.remove('dragging');
    if (d.hoverEl) d.hoverEl.classList.remove('drop-here');
    if (cancelled || d.target === undefined || d.target === (catById(d.r.catId) ? d.r.catId : '')) return;
    await moveRecipeTo(d.r, d.target);
  };
  tree.addEventListener('pointerup', e => finish(e, false));
  tree.addEventListener('pointercancel', e => finish(e, true));
}

async function moveRecipeTo(r, catId, undoable = true) {
  const from = r.catId || '';
  r.catId = catId; r.updated = Date.now();
  await dbPut(r); await refresh();
  if (catId) openFolders.add(catId);
  viewHome();
  if (undoable) {
    const where = catId ? catPath(catId) : NO_CAT;
    showToast(`✔️ "${r.title}" הועבר ל"${where}"`, 'ביטול', () => moveRecipeTo(recipes.find(x => x.id === r.id), from, false));
  }
}

/* A small message at the bottom of the screen, with an optional button (e.g. "undo") */
function showToast(text, actionLabel, action) {
  document.querySelector('.toast')?.remove();
  const t = document.createElement('div');
  t.className = 'toast';
  t.innerHTML = `<span>${esc(text)}</span>${actionLabel ? `<button type="button">${esc(actionLabel)}</button>` : ''}`;
  if (actionLabel) t.querySelector('button').onclick = () => { t.remove(); action(); };
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 6000);
}

/* While she types in the search box, show matching recipes instead of the tree */
function showSearchOrTree() {
  const q = ui.q.trim().toLowerCase();
  const results = app.querySelector('#results'), wrap = app.querySelector('#treeWrap');
  wrap.hidden = !!q;
  results.hidden = !q;
  if (!q) { results.innerHTML = ''; return; }
  const list = recipes.filter(r => `${r.title} ${htmlToText(r.html)}`.toLowerCase().includes(q));
  results.innerHTML = list.length ? list.map(r => `
    <a class="card" href="#/r/${r.id}">
      ${r.image ? `<img src="${r.image}" alt="" loading="lazy" ${posStyle(r)}>` : `<div class="ph">${emojiOf(r.catId)}</div>`}
      <div class="card-body">
        <div class="card-title">${r.favorite ? '❤️ ' : ''}${esc(r.title)}</div>
        <div class="card-cat">${esc(catPath(r.catId))}</div>
      </div>
    </a>`).join('') : `<div class="empty"><p>לא נמצאו מתכונים.</p></div>`;
}

function renderTree(wrap) {
  const deepCount = id => { const ids = descendantIds(id); return recipes.filter(r => ids.has(r.catId)).length; };
  const recipeLink = r => `<a class="f-recipe" href="#/r/${r.id}" data-rid="${r.id}">
      ${r.image ? `<img src="${r.image}" alt="" loading="lazy" ${posStyle(r)}>` : '<span class="f-doc">📄</span>'}
      <span>${r.favorite ? '❤️ ' : ''}${esc(r.title)}</span></a>`;
  const folderHTML = c => {
    const kids = childrenOf(c.id), recs = recipes.filter(r => r.catId === c.id);
    return `
      <details class="folder" data-id="${c.id}" ${openFolders.has(c.id) ? 'open' : ''}>
        <summary>
          <span class="f-arrow"></span>
          ${treeEdit ? `<button type="button" class="f-emoji edit" data-emoji="${c.id}" aria-label="שינוי סמל">${c.emoji}</button>` : `<span class="f-emoji">${c.emoji}</span>`}
          <span class="f-name">${esc(c.name)}</span>
          <span class="f-count">${deepCount(c.id)}</span>
          ${treeEdit ? `<span class="f-tools">
            <button type="button" data-up="${c.id}" aria-label="להזיז למעלה" ${isFirst(c) ? 'disabled' : ''}>⬆️</button>
            <button type="button" data-down="${c.id}" aria-label="להזיז למטה" ${isLast(c) ? 'disabled' : ''}>⬇️</button>
            <button type="button" data-move="${c.id}" aria-label="העברה לתיקייה אחרת">↪️</button>
            <button type="button" data-sub="${c.id}" aria-label="תיקייה בתוכה">＋📁</button>
            <button type="button" data-rename="${c.id}" aria-label="שינוי שם">✏️</button>
            <button type="button" data-del="${c.id}" aria-label="מחיקה">🗑</button></span>` : ''}
        </summary>
        <div class="f-body">
          ${kids.map(folderHTML).join('')}
          ${recs.map(recipeLink).join('')}
          ${!kids.length && !recs.length ? '<div class="f-empty">התיקייה ריקה</div>' : ''}
          ${treeEdit ? '' : `<a class="f-add" href="#/new/${c.id}">＋ מתכון חדש כאן</a>`}
        </div>
      </details>`;
  };
  const loose = recipes.filter(inNoFolder);

  wrap.innerHTML = `
    ${treeEdit ? '<p class="muted center">⬆️⬇️ שינוי הסדר · ↪️ העברה לתיקייה אחרת · ＋📁 תיקייה בתוכה · לחיצה על הסמל משנה אותו<br>כדי להעביר מתכון: לחיצה ארוכה עליו, וגרירה לתיקייה</p>' : ''}
    <div class="tree" id="tree">
      ${childrenOf(null).map(folderHTML).join('')}
      ${loose.length ? `<details class="folder" data-id="none" ${openFolders.has('none') ? 'open' : ''}>
        <summary><span class="f-arrow"></span><span class="f-emoji">📂</span><span class="f-name">${NO_CAT}</span><span class="f-count">${loose.length}</span></summary>
        <div class="f-body">${loose.map(recipeLink).join('')}</div></details>` : ''}
      ${!cats.length && !loose.length ? '<p class="empty">עוד אין תיקיות.</p>' : ''}
    </div>
    <button class="btn wide secondary" id="addRoot">＋ תיקייה חדשה</button>`;

  const tree = wrap.querySelector('#tree');
  tree.querySelectorAll('details').forEach(d => d.addEventListener('toggle', () => {
    d.open ? openFolders.add(d.dataset.id) : openFolders.delete(d.dataset.id);
  }));
  wrap.querySelector('#addRoot').onclick = async () => { if (await addFolder(null)) viewHome(); };
  enableRecipeDrag(tree);

  tree.onclick = async e => {
    const b = e.target.closest('button');
    if (!b) return;
    e.preventDefault(); // don't open/close the folder when a tool button is pressed
    const ds = b.dataset;
    if (ds.up || ds.down) {
      moveAmongSiblings(catById(ds.up || ds.down), ds.up ? -1 : 1);
      await saveCats(); viewHome();
    } else if (ds.move) {
      const c = catById(ds.move);
      const dest = await pickFolder(c);
      if (dest === undefined || dest === (c.parent || null)) return;
      c.parent = dest;
      cats.splice(cats.indexOf(c), 1); cats.push(c);   // goes to the end of its new folder
      if (dest) openFolders.add(dest);
      await saveCats(); viewHome();
    } else if (ds.sub) {
      const c = await addFolder(ds.sub);
      if (c) { openFolders.add(ds.sub); viewHome(); }
    } else if (ds.rename) {
      const c = catById(ds.rename);
      const name = askFolderName(c.parent, c.name, c.id);
      if (name) { c.name = name; await saveCats(); viewHome(); }
    } else if (ds.emoji) {
      const c = catById(ds.emoji);
      const em = await pickEmoji(c.emoji);
      if (em) { c.emoji = em; await saveCats(); viewHome(); }
    } else if (ds.del) {
      const c = catById(ds.del);
      const kids = childrenOf(c.id), recs = recipes.filter(r => r.catId === c.id);
      const where = c.parent ? `לתיקייה "${catById(c.parent).name}"` : 'לרמה הראשית';
      const text = kids.length || recs.length
        ? `למחוק את התיקייה "${c.name}"?\nשום מתכון לא יימחק — מה שבתוכה יעבור ${where}.`
        : `למחוק את התיקייה "${c.name}"?`;
      if (!confirm(text)) return;
      for (const k of kids) k.parent = c.parent;
      for (const r of recs) { r.catId = c.parent || ''; await dbPut(r); }
      cats.splice(cats.indexOf(c), 1);
      await saveCats(); await refresh(); viewHome();
    }
  };
}

/* ---------- Recipe ---------- */
function viewRecipe(id) {
  const r = recipes.find(x => x.id === id);
  if (!r) { go('#/', true); return; }
  app.innerHTML = `
    <header class="top"><button class="back" id="back">→ חזרה</button>
      <span class="top-tools">
        <button class="chip" id="share">📤 שיתוף</button>
        <a class="chip edit-top" href="#/edit/${r.id}">✏️ עריכה</a>
        <button class="icon-btn" id="fav" aria-label="מועדף">${r.favorite ? '❤️' : '🤍'}</button></span></header>
    ${r.image ? `<img class="hero" src="${r.image}" alt="" ${posStyle(r)}>` : ''}
    <article class="recipe">
      <h1>${esc(r.title)}</h1>
      ${catById(r.catId) ? `<span class="tag">${emojiOf(r.catId)} ${esc(catPath(r.catId))}</span>` : ''}
      ${videoUrl(r.video) ? `<a class="btn video-btn" href="${esc(videoUrl(r.video))}" target="_blank" rel="noopener noreferrer">▶️ צפייה בסרטון</a>` : ''}
      ${htmlToText(r.html).trim() ? `<div class="body-text rich">${sanitizeHtml(r.html)}</div>` : ''}
      <div class="actions">
        <button class="btn danger" id="del">🗑 מחיקת המתכון</button>
      </div>
    </article>`;
  app.querySelector('#back').onclick = () => goBack('#/');
  app.querySelector('#share').onclick = () => shareRecipe(r);
  app.querySelector('#fav').onclick = async e => {
    r.favorite = !r.favorite; r.updated = Date.now();
    await dbPut(r);
    e.currentTarget.textContent = r.favorite ? '❤️' : '🤍';
  };
  app.querySelector('#del').onclick = async () => {
    if (!confirm(`למחוק את "${r.title}"? אי אפשר לבטל את זה.`)) return;
    await dbDelete(r.id); await refresh();
    goUpTo('#/');
  };
}

/* ---------- Meal planning ---------- */
const mealProgress = m => {
  const n = m.items.length, done = m.items.filter(i => i.done).length;
  return { n, done, all: n > 0 && done === n, text: !n ? 'עוד לא נבחרו מתכונים' : done === n ? '🎉 הכול מוכן!' : `${done} מתוך ${n} מוכנים` };
};
const progressBar = p => `<span class="meal-bar"><i style="width:${p.n ? p.done / p.n * 100 : 0}%"></i></span>`;
function askMealName(current = '') {
  const name = (prompt('איך לקרוא לארוחה?\nלמשל: ארוחת שישי', current) || '').trim();
  return name || null;
}

function viewMeals() {
  const list = liveMeals();
  app.innerHTML = `
    <header class="top"><button class="back" id="back">→ חזרה</button><h1 class="small">🍽️ תכנון ארוחות</h1><span style="width:40px"></span></header>
    <div class="meal-list">
      ${list.map(m => { const p = mealProgress(m); return `
        <a class="meal-card" href="#/meal/${m.id}"><b>${esc(m.name)}</b><span class="muted">${p.text}</span>${progressBar(p)}</a>`; }).join('')}
      ${list.length ? '' : '<div class="empty"><div class="big">🍽️</div><p>כאן אפשר לתכנן ארוחה:<br>בוחרים מתכונים, ומסמנים ✔️ על כל מה שכבר מוכן.</p></div>'}
    </div>
    <button class="btn wide" id="newMeal">＋ ארוחה חדשה</button>`;
  app.querySelector('#back').onclick = () => goBack('#/');
  app.querySelector('#newMeal').onclick = async () => {
    const name = askMealName();
    if (!name) return;
    const m = { id: uid(), name, mod: 0, deleted: false, items: [] };
    meals.unshift(m);
    await touchMeal(m);
    go('#/meal/' + m.id);
    if (recipes.length) chooseRecipes(m.id);
  };
}

function viewMeal(id) {
  const m = mealById(id);
  if (!m) { go('#/meals', true); return; }
  const p = mealProgress(m);
  app.innerHTML = `
    <header class="top"><button class="back" id="back">→ חזרה</button>
      <h1 class="small">${esc(m.name)}</h1>
      <button class="chip" id="rename">✏️ שינוי שם</button></header>
    <div class="meal-top ${p.all ? 'all' : ''}"><span>${p.text}</span>${progressBar(p)}</div>
    <div class="meal-items">
      ${m.items.map(i => {
        const r = recipes.find(x => x.id === i.id), title = esc(r ? r.title : i.title);
        const pic = r && r.image ? `<img src="${r.image}" alt="" loading="lazy" ${posStyle(r)}>` : `<span class="f-doc">${r ? emojiOf(r.catId) : '📄'}</span>`;
        return `<div class="meal-item ${i.done ? 'done' : ''}">
          <button type="button" class="tick" data-tick="${i.id}" role="checkbox" aria-checked="${i.done}" aria-label="מוכן: ${title}">${i.done ? '✓' : ''}</button>
          ${r ? `<a class="meal-name" href="#/r/${r.id}">${pic}<span>${title}</span></a>`
            : `<span class="meal-name">${pic}<span>${title} <span class="muted">(המתכון נמחק)</span></span></span>`}
          <button type="button" class="meal-x" data-x="${i.id}" aria-label="להוציא מהארוחה: ${title}">✕</button></div>`;
      }).join('')}
    </div>
    <button class="btn wide" id="choose">＋ בחירת מתכונים</button>
    ${p.done ? '<button class="btn wide secondary" id="untick">↺ ניקוי כל הסימונים</button>' : ''}
    <button class="link meal-del" id="delMeal">🗑 מחיקת הארוחה</button>`;
  const redraw = () => { const y = window.scrollY; viewMeal(id); window.scrollTo(0, y); };
  app.querySelector('#back').onclick = () => goBack('#/meals');
  app.querySelector('#rename').onclick = async () => {
    const name = askMealName(m.name);
    if (name) { m.name = name; await touchMeal(m); redraw(); }
  };
  app.querySelector('.meal-items').onclick = async e => {
    const b = e.target.closest('button');
    if (!b) return;
    const now = mealById(id);   // the list may have been refreshed from the cloud
    if (!now) return;
    if (b.dataset.tick) { const i = now.items.find(x => x.id === b.dataset.tick); if (i) i.done = !i.done; }
    else now.items = now.items.filter(x => x.id !== b.dataset.x);
    redraw();
    await touchMeal(now);
  };
  app.querySelector('#choose').onclick = () => chooseRecipes(id);
  const untick = app.querySelector('#untick');
  if (untick) untick.onclick = async () => { m.items.forEach(i => { i.done = false; }); redraw(); await touchMeal(m); };
  app.querySelector('#delMeal').onclick = async () => {
    if (!confirm(`למחוק את הארוחה "${m.name}"?\nהמתכונים עצמם לא יימחקו.`)) return;
    m.deleted = true;
    await touchMeal(m);
    goUpTo('#/meals');
  };
}

/* The window for choosing which recipes are in the meal: by folder, or by search */
function chooseRecipes(mealId) {
  const start = mealById(mealId);
  if (!start) return;
  if (!recipes.length) { alert('עוד אין מתכונים לבחור מהם.'); return; }
  const chosen = new Set(start.items.map(i => i.id));
  const d = document.createElement('dialog');
  d.className = 'emoji-dlg choose-dlg';
  d.innerHTML = `<div class="emoji-inner"><h3>מה מכינים?</h3>
    <div class="search"><input type="search" placeholder="חיפוש מתכון…"></div>
    <div class="choose-list"></div>
    <div class="crop-btns"><button type="button" class="btn" data-ok></button><button type="button" class="btn secondary" data-cancel>ביטול</button></div></div>`;
  const box = d.querySelector('.choose-list'), search = d.querySelector('input'), ok = d.querySelector('[data-ok]');
  const row = r => `<label class="choose-row"><input type="checkbox" value="${r.id}" ${chosen.has(r.id) ? 'checked' : ''}>
    ${r.image ? `<img src="${r.image}" alt="" loading="lazy" ${posStyle(r)}>` : `<span class="f-doc">${emojiOf(r.catId)}</span>`}<span>${esc(r.title)}</span></label>`;
  const groups = [...depthFirst().map(({ c }) => ({ name: `${c.emoji} ${esc(catPath(c.id))}`, recs: recipes.filter(r => r.catId === c.id) })),
    { name: `📂 ${NO_CAT}`, recs: recipes.filter(inNoFolder) }].filter(g => g.recs.length);
  const open = new Set(groups.filter(g => groups.length === 1 || g.recs.some(r => chosen.has(r.id))));
  const count = () => {
    const n = recipes.filter(r => chosen.has(r.id)).length;
    ok.textContent = `✔️ אישור (${n})`;
    box.querySelectorAll('[data-g]').forEach(el => {
      const k = groups[el.dataset.g].recs.filter(r => chosen.has(r.id)).length;
      el.querySelector('.f-count').textContent = k ? `✓ ${k}` : groups[el.dataset.g].recs.length;
      el.querySelector('.f-count').classList.toggle('some', !!k);
    });
  };
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    if (q) {
      const list = recipes.filter(r => r.title.toLowerCase().includes(q));
      box.innerHTML = list.map(row).join('') || '<p class="muted center">לא נמצאו מתכונים.</p>';
    } else {
      box.innerHTML = groups.map((g, i) => `<details class="folder" data-g="${i}" ${open.has(g) ? 'open' : ''}>
        <summary><span class="f-arrow"></span><span class="f-name">${g.name}</span><span class="f-count"></span></summary>
        <div class="choose-body">${g.recs.map(row).join('')}</div></details>`).join('');
      box.querySelectorAll('details').forEach(el => el.addEventListener('toggle', () => { open[el.open ? 'add' : 'delete'](groups[el.dataset.g]); }));
    }
    count();
  };
  search.oninput = draw;
  box.onchange = e => { chosen[e.target.checked ? 'add' : 'delete'](e.target.value); count(); };
  const close = () => { window.removeEventListener('hashchange', left); d.close(); d.remove(); };
  const left = () => { if (curHash() !== '#/meal/' + mealId) close(); };   // she went to another screen
  window.addEventListener('hashchange', left);
  d.oncancel = e => { e.preventDefault(); close(); };
  d.querySelector('[data-cancel]').onclick = close;
  ok.onclick = async () => {
    const m = mealById(mealId);
    close();
    if (!m) return;
    const has = new Set(m.items.map(i => i.id));
    // what was already there keeps its place and its tick; new ones go to the end
    m.items = m.items.filter(i => chosen.has(i.id)).concat(
      groups.flatMap(g => g.recs).filter(r => chosen.has(r.id) && !has.has(r.id)).map(r => ({ id: r.id, title: r.title, done: false })));
    await touchMeal(m);
    if (curHash() === '#/meal/' + mealId) viewMeal(mealId);
  };
  draw();
  document.body.appendChild(d);
  d.showModal();
  search.blur();   // don't open the keyboard right away
}

/* ---------- Share a recipe (WhatsApp, email…) through the tablet's own share menu ---------- */
function recipeText(r) {
  const parts = [`🍽️ ${r.title}`];
  const body = htmlToText(r.html, true);
  if (body) parts.push(body);
  if (videoUrl(r.video)) parts.push('🎬 סרטון: ' + videoUrl(r.video));
  return parts.join('\n\n');
}
async function shareRecipe(r) {
  const text = recipeText(r);
  if (navigator.share) {
    // With the photo when the app on the other side can take one (WhatsApp, Gmail…), otherwise text only
    if (r.image) {
      try {
        const blob = await (await fetch(r.image)).blob();
        const file = new File([blob], 'recipe.jpg', { type: blob.type || 'image/jpeg' });
        if (navigator.canShare && navigator.canShare({ files: [file], text })) {
          await navigator.share({ files: [file], title: r.title, text });
          return;
        }
      } catch (err) { if (err.name === 'AbortError') return; }
    }
    try { await navigator.share({ title: r.title, text }); return; }
    catch (err) { if (err.name === 'AbortError') return; }
  }
  // No share menu (e.g. some computers): copy the recipe so it can be pasted anywhere
  try { await navigator.clipboard.writeText(text); alert('המתכון הועתק ✔️\nאפשר להדביק אותו בוואטסאפ או במייל.'); }
  catch { alert('לא הצלחתי לשתף מהמכשיר הזה.'); }
}

/* ---------- Add / edit ---------- */
async function resizeImage(file, max = 1200) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.82);
  } finally { URL.revokeObjectURL(url); }
}

/* ---------- Crop a picture ----------
   Shows the whole picture with a frame to move and resize. The frame keeps the 16:9 shape of the recipe page,
   so what's inside it is exactly what the recipe will show. Resolves to the new picture, or null if cancelled. */
const CROP_RATIO = 16 / 9;
function cropImage(src) {
  return new Promise((resolve, reject) => {
    const url = typeof src === 'string' ? src : URL.createObjectURL(src);
    const d = document.createElement('dialog');
    d.className = 'crop-dlg';
    d.innerHTML = `<h3>✂️ חיתוך התמונה</h3>
      <p class="muted">גררי את המסגרת למקום הרצוי. משיכה בפינות משנה את הגודל.</p>
      <div class="crop-stage"><img alt="" draggable="false">
        <div class="crop-frame">${['tl', 'tr', 'bl', 'br'].map(c => `<i class="crop-h ${c}" data-corner="${c}"></i>`).join('')}</div></div>
      <div class="crop-btns"><button type="button" class="btn" data-ok>✔️ חיתוך</button>
        <button type="button" class="btn secondary" data-cancel>ביטול</button></div>`;
    const img = d.querySelector('img'), frame = d.querySelector('.crop-frame');
    const finish = () => { if (d.open) d.close(); d.remove(); if (url !== src) URL.revokeObjectURL(url); };
    const cancel = () => { finish(); resolve(null); };
    d.oncancel = e => { e.preventDefault(); cancel(); };
    d.querySelector('[data-cancel]').onclick = cancel;
    img.onerror = () => { finish(); reject(new Error('image')); };
    img.onload = () => {
      const iw = img.naturalWidth, ih = img.naturalHeight;
      const maxW = Math.min(iw, ih * CROP_RATIO), minW = maxW * 0.2;
      let w = maxW, x = (iw - w) / 2, y = (ih - w / CROP_RATIO) / 2;   // in the picture's own pixels
      const between = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));
      const draw = () => Object.assign(frame.style, { left: x / iw * 100 + '%', top: y / ih * 100 + '%',
        width: w / iw * 100 + '%', height: w / CROP_RATIO / ih * 100 + '%' });
      draw();
      let drag = null;
      frame.onpointerdown = e => {
        if (drag) return;   // a second finger
        drag = { id: e.pointerId, cx: e.clientX, cy: e.clientY, x, y, w, corner: e.target.dataset.corner };
        frame.setPointerCapture(e.pointerId);
        e.preventDefault();
      };
      frame.onpointermove = e => {
        if (!drag || e.pointerId !== drag.id) return;
        const k = iw / img.clientWidth, dx = (e.clientX - drag.cx) * k, dy = (e.clientY - drag.cy) * k;
        if (!drag.corner) {
          x = between(drag.x + dx, 0, iw - w); y = between(drag.y + dy, 0, ih - w / CROP_RATIO);
        } else {   // the opposite corner stays in place
          const left = drag.corner[1] === 'l', top = drag.corner[0] === 't';
          const right = drag.x + drag.w, bottom = drag.y + drag.w / CROP_RATIO;
          const gx = left ? -dx : dx, gy = (top ? -dy : dy) * CROP_RATIO;
          const room = Math.min(left ? right : iw - drag.x, (top ? bottom : ih - drag.y) * CROP_RATIO);
          w = between(drag.w + (Math.abs(gx) > Math.abs(gy) ? gx : gy), minW, room);
          x = left ? right - w : drag.x; y = top ? bottom - w / CROP_RATIO : drag.y;
        }
        draw();
      };
      frame.onpointerup = frame.onpointercancel = e => { if (drag && e.pointerId === drag.id) drag = null; };
      d.querySelector('[data-ok]').onclick = () => {
        const c = document.createElement('canvas');
        c.width = Math.round(Math.min(1200, w)); c.height = Math.round(c.width / CROP_RATIO);
        c.getContext('2d').drawImage(img, x, y, w, w / CROP_RATIO, 0, 0, c.width, c.height);
        const out = c.toDataURL('image/jpeg', 0.85);
        finish(); resolve(out);
      };
      document.body.appendChild(d);
      d.showModal();
    };
    img.src = url;
  });
}

/* ---------- Recipe text editor: bold / underline / italic / heading / list ---------- */
function setupEditor(editor, toolbar) {
  try { document.execCommand('styleWithCSS', false, false); } catch {}   // use <b>/<u> tags, not inline styles
  const markEmpty = () => editor.classList.toggle('is-empty', !editor.textContent.trim() && !editor.querySelector('li'));

  // While she's writing in the recipe text, the bar sits at the bottom of the screen (just above the keyboard):
  // Android's own copy / paste / search menu appears above the selected text, so up there it would cover the bar.
  const dock = on => { toolbar.classList.toggle('docked', on); document.body.classList.toggle('text-editing', on); };
  editor.addEventListener('focus', () => dock(true));
  editor.addEventListener('blur', () => setTimeout(() => {
    if (document.activeElement !== editor) { dock(false); toolbar.querySelectorAll('.tb-pop').forEach(p => p.hidden = true); }
  }, 150));
  markEmpty();
  editor.addEventListener('input', markEmpty);

  // The browser's own size command only knows 1–7. So we mark the text with 7 (never used otherwise) and swap the mark
  // for the chosen number. With no text selected, the mark only appears once she types — hence also on every input.
  let chosenPt = null, caretAt = null;
  const applySize = () => {
    if (!chosenPt) return;
    for (const f of editor.querySelectorAll('font[size="7"]')) {
      f.removeAttribute('size');
      f.setAttribute('data-pt', chosenPt);
      f.querySelectorAll('font').forEach(x => { x.removeAttribute('size'); x.removeAttribute('data-pt'); });  // the new size wins
    }
  };
  editor.addEventListener('input', applySize);
  // The size at the cursor / at the start of the selected text
  const currentSize = () => {
    if (!saved) return NORMAL_SIZE;
    const { startContainer: node, startOffset: at, collapsed } = saved;
    if (collapsed && caretAt && caretAt.node === node && caretAt.at === at) return +chosenPt;
    let el = node;
    if (!collapsed) {
      const w = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
      for (let t; (t = w.nextNode());) {
        if (saved.intersectsNode(t) && !(t === node && at === t.length)) { el = t; break; }
      }
    }
    if (el.nodeType !== 1) el = el.parentElement;
    const px = e => parseFloat(getComputedStyle(e).fontSize);
    return el ? Math.round(px(el) / px(document.documentElement) * NORMAL_SIZE) : NORMAL_SIZE;
  };

  // Remember the selection, because tapping a toolbar button takes the focus away from the text
  let saved = null;
  const refreshButtons = () => {
    for (const b of toolbar.querySelectorAll('[data-cmd]')) {
      const cmd = b.dataset.cmd;
      let on = false;
      try {
        if (cmd === 'heading') on = /^h3$/i.test(document.queryCommandValue('formatBlock'));
        else if (cmd !== 'clear') on = document.queryCommandState(cmd);
      } catch {}
      b.classList.toggle('on', on);
    }
    const size = currentSize();
    toolbar.querySelector('[data-pop="size"]').textContent = `🔠 גודל ${size}`;
    toolbar.querySelectorAll('button[data-pt]').forEach(b => b.classList.toggle('on', +b.dataset.pt === size));
  };
  document.onselectionchange = () => {
    const s = getSelection();
    if (s.rangeCount && editor.contains(s.anchorNode)) { saved = s.getRangeAt(0).cloneRange(); refreshButtons(); }
  };
  toolbar.addEventListener('pointerdown', e => { if (e.target.closest('button')) e.preventDefault(); });
  const pops = [...toolbar.querySelectorAll('.tb-pop')];
  const closePops = except => pops.forEach(p => { if (p !== except) p.hidden = true; });
  toolbar.onclick = e => {
    const popBtn = e.target.closest('button[data-pop]');
    if (popBtn) {   // open / close the row of colours or sizes
      const pop = toolbar.querySelector(`[data-popfor="${popBtn.dataset.pop}"]`);
      closePops(pop); pop.hidden = !pop.hidden;
      return;
    }
    const b = e.target.closest('button[data-cmd], button[data-color], button[data-pt]');
    if (!b) return;
    editor.focus();
    if (saved) { const s = getSelection(); s.removeAllRanges(); s.addRange(saved); }
    if (b.dataset.color || b.dataset.pt) {
      if (b.dataset.color) document.execCommand('foreColor', false, b.dataset.color);
      else {
        chosenPt = b.dataset.pt;
        const sel = getSelection();
        caretAt = sel.isCollapsed ? { node: sel.anchorNode, at: sel.anchorOffset } : null;
        document.execCommand('fontSize', false, '7');
      }
      closePops();
      editor.dispatchEvent(new Event('input', { bubbles: true }));
      refreshButtons();
      return;
    }
    const cmd = b.dataset.cmd;
    if (cmd === 'heading') {
      const isHeading = /^h3$/i.test(document.queryCommandValue('formatBlock'));
      document.execCommand('formatBlock', false, isHeading ? 'div' : 'h3');
    } else if (cmd === 'clear') {
      document.execCommand('removeFormat');
      document.execCommand('formatBlock', false, 'div');
    } else {
      document.execCommand(cmd);
    }
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    refreshButtons();
  };

  // Pasting from Word / ChatGPT / websites: keep bold, underline, headings and lists — drop everything else
  editor.addEventListener('paste', e => {
    const cd = e.clipboardData;
    if (!cd) return;
    const html = cd.getData('text/html'), text = cd.getData('text/plain');
    if (!html && !text) return;          // probably a picture — the page's picture paste handles it
    e.preventDefault(); e.stopPropagation();
    if (html) document.execCommand('insertHTML', false, sanitizeHtml(html));
    else document.execCommand('insertText', false, text);
  });
}

/* ---------- Draft: keep what she typed if she leaves the app (e.g. to Google) ---------- */
const DRAFT_KEY = 'recipeDraft';
function loadDraft() {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
    return d && Date.now() - d.at < 3 * DAY ? d : null;
  } catch { return null; }
}
function saveDraft(d) {
  try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ ...d, at: Date.now() })); }
  catch { try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ ...d, image: '', at: Date.now() })); } catch {} }
}
const clearDraft = () => { try { localStorage.removeItem(DRAFT_KEY); } catch {} };

/* ---------- Pictures from the clipboard (copied in Google Images) ---------- */
async function imageFromClipboard() {
  if (!navigator.clipboard || !navigator.clipboard.read) return null;
  const items = await navigator.clipboard.read();
  for (const it of items) {
    const type = it.types.find(t => t.startsWith('image/'));
    if (type) return it.getType(type);
  }
  return null;
}
const PASTE_HELP = 'לא מצאתי תמונה להדביק.\n\nבגוגל: לחיצה ארוכה על התמונה ← "העתקת תמונה", ואז לחזור לכאן וללחוץ "הדבקת תמונה".\n\nאם זה לא עובד: לבחור "הורדת תמונה", ואז כאן "בחירה מהגלריה" ולבחור אותה מההורדות.';

function viewEdit(id, folderId) {
  const existing = id ? recipes.find(x => x.id === id) : null;
  if (id && !existing) { go('#/', true); return; }
  // Work on a copy, so nothing changes until she presses "save"
  const r = existing ? { ...existing } : { id: uid(), title: '', catId: catById(folderId) ? folderId : '', html: '', image: '', favorite: false, created: Date.now() };

  // Unsaved work from before (she went to Google / the app was closed)? Continue from there.
  const draft = loadDraft();
  const restored = draft && (existing ? draft.id === r.id : draft.isNew);
  if (restored) {
    Object.assign(r, draft.data, { id: draft.id });
    if (r.html === undefined && draft.data.body !== undefined) r.html = textToHtml(draft.data.body); // draft from an older version
  }
  let image = r.image;
  let pos = posOf(r);
  let adjusting = false;

  app.innerHTML = `
    <header class="top"><button class="back" id="cancel">ביטול</button>
      <h1 class="small">${existing ? 'עריכת מתכון' : 'מתכון חדש'}</h1>
      <button class="btn save-top" type="submit" form="f">💾 שמירה</button></header>
    ${restored ? '<p class="restored">✏️ ממשיכים מאיפה שהפסקת</p>' : ''}
    <form class="form" id="f">
      <div class="photo" id="photoBox"></div>
      <input type="file" accept="image/*" id="photoFile" hidden>
      <input type="file" accept="image/*" capture="environment" id="cameraFile" hidden>
      <div class="photo-actions">
        <button type="button" class="btn secondary" id="fromGallery">🖼️ בחירה מהגלריה</button>
        <button type="button" class="btn secondary" id="fromCamera">📷 צילום תמונה</button>
        <button type="button" class="btn secondary" id="gSearch">🔍 חיפוש תמונה בגוגל</button>
        <button type="button" class="btn secondary" id="pasteImg">📋 הדבקת תמונה</button>
      </div>
      <div id="photoTools"></div>
      <label class="field">שם המתכון
        <input type="text" name="title" required value="${esc(r.title)}"></label>
      <label class="field">תיקייה
        <select name="catId"></select></label>
      <div class="field"><label for="video">🎬 קישור לסרטון <span class="help">(לא חובה)</span></label>
        <div class="video-row"><input type="text" inputmode="url" id="video" name="video" dir="ltr" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(r.video)}">
          <button type="button" class="btn secondary" id="pasteVideo">📋 הדבקה</button></div></div>
      <div class="field">
        <div class="toolbar" id="toolbar">
          <button type="button" data-cmd="bold" title="מודגש"><b>B</b></button>
          <button type="button" data-cmd="underline" title="קו תחתון"><u>U</u></button>
          <button type="button" data-cmd="italic" title="נטוי"><i>I</i></button>
          <button type="button" data-cmd="heading" title="כותרת">כותרת</button>
          <button type="button" data-cmd="insertUnorderedList" title="רשימה עם נקודות">• נקודות</button>
          <button type="button" data-cmd="insertOrderedList" title="רשימה ממוספרת">1. מספרים</button>
          <button type="button" data-pop="color" title="צבע טקסט">🎨 צבע</button>
          <button type="button" data-pop="size" title="גודל טקסט">🔠 גודל 14</button>
          <button type="button" data-cmd="clear" title="ביטול עיצוב">ביטול עיצוב</button>
          <div class="tb-pop" data-popfor="color" hidden>${TEXT_COLORS.map(([c, name]) =>
            `<button type="button" class="swatch" data-color="${c}" title="${name}" aria-label="${name}" style="--sw:${c}"></button>`).join('')}</div>
          <div class="tb-pop" data-popfor="size" hidden>${TEXT_SIZES.map(pt =>
            `<button type="button" data-pt="${pt}"><font data-pt="${pt}">${pt}</font></button>`).join('')}</div>
        </div>
        <div class="editor" id="editor" contenteditable="true" role="textbox" aria-multiline="true" data-placeholder="הכנס מתכון">${sanitizeHtml(r.html)}</div>
      </div>
    </form>`;
  const form = app.querySelector('#f');
  const editor = app.querySelector('#editor');
  setupEditor(editor, app.querySelector('#toolbar'));
  // pin the formatting bar right under the header, using the header's real height
  const header = app.querySelector('header.top');
  const setHeaderH = () => document.documentElement.style.setProperty('--header-h', header.offsetHeight + 'px');
  setHeaderH(); requestAnimationFrame(setHeaderH);
  app.querySelector('#cancel').onclick = () => { clearDraft(); goBack(existing ? '#/r/' + r.id : '#/'); };

  const formData = () => {
    const f = new FormData(form);
    return { title: f.get('title'), catId: f.get('catId') === '__new__' ? '' : f.get('catId'), html: sanitizeHtml(editor.innerHTML), video: f.get('video').trim(), image, imagePos: pos };
  };
  const keepDraft = () => saveDraft({ id: r.id, isNew: !existing, data: formData() });
  form.addEventListener('input', keepDraft);
  form.addEventListener('change', keepDraft);

  // Text boxes grow with the text, so the whole page scrolls instead of a small box inside it.
  app.querySelectorAll('.form textarea').forEach(t => {
    const fit = () => { t.style.height = 'auto'; t.style.height = t.scrollHeight + 2 + 'px'; };
    t.addEventListener('input', fit);
    requestAnimationFrame(fit);
  });

  const box = app.querySelector('#photoBox'), tools = app.querySelector('#photoTools');
  const fileInput = app.querySelector('#photoFile');
  const cameraInput = app.querySelector('#cameraFile');
  fileInput.onchange = cameraInput.onchange = e => { const file = e.target.files[0]; if (file) useImage(file); e.target.value = ''; };
  // Save the draft first: Android sometimes closes the app while the camera or gallery is open
  const pickFrom = input => { keepDraft(); input.click(); };
  app.querySelector('#fromGallery').onclick = () => pickFrom(fileInput);
  app.querySelector('#fromCamera').onclick = () => pickFrom(cameraInput);
  let original = null;   // the full picture, while this page is open: cropping again starts from it
  async function useImage(blob) {
    box.innerHTML = '<span>טוען תמונה…</span>';
    try { image = await resizeImage(blob); original = blob; pos = '50% 50%'; adjusting = false; keepDraft(); } catch { alert('לא הצלחתי לפתוח את התמונה'); }
    drawPhoto();
  }
  async function crop() {
    let out;
    try { out = await cropImage(original || image); }
    catch {   // the original file is gone (e.g. a temporary camera file)
      original = null;
      try { out = await cropImage(image); } catch { alert('לא הצלחתי לפתוח את התמונה'); return; }
    }
    if (!out) return;
    image = out; pos = '50% 50%'; adjusting = false; keepDraft(); drawPhoto();
  }
  function drawPhoto() {
    box.classList.toggle('has-img', !!image);
    box.classList.toggle('adjusting', adjusting);
    box.innerHTML = image
      ? `<img src="${image}" alt="" draggable="false" style="object-position:${pos}">` +
        (adjusting ? '<div class="adjust-hint">✋ גררי את התמונה עד שרואים את מה שצריך</div>' : '')
      : '<span>📷 הוספת תמונה</span>';
    tools.innerHTML = image ? `
      <button type="button" class="btn secondary" id="crop">✂️ חיתוך</button>
      <button type="button" class="btn ${adjusting ? '' : 'secondary'}" id="adjust">${adjusting ? '✔️ סיום כיוון' : '✋ כיוון התמונה'}</button>
      <button type="button" class="btn secondary" id="replace">🔄 החלפת תמונה</button>
      <button type="button" class="link" id="rmPhoto">הסרת התמונה</button>` : '';
    if (!image) return;
    tools.querySelector('#crop').onclick = crop;
    tools.querySelector('#adjust').onclick = () => { adjusting = !adjusting; drawPhoto(); };
    tools.querySelector('#replace').onclick = () => pickFrom(fileInput);
    tools.querySelector('#rmPhoto').onclick = () => { image = ''; original = null; adjusting = false; keepDraft(); drawPhoto(); };
  }
  box.onclick = () => { if (!image) pickFrom(fileInput); };

  // Drag the photo inside its frame to choose which part shows (only in "adjust" mode, so the page still scrolls normally)
  let drag = null;
  box.addEventListener('pointerdown', e => {
    if (!adjusting || !image) return;
    const [px, py] = pos.split(' ').map(parseFloat);
    drag = { x: e.clientX, y: e.clientY, px, py, img: box.querySelector('img') };
    box.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  box.addEventListener('pointermove', e => {
    if (!drag) return;
    const { img } = drag, bw = box.clientWidth, bh = box.clientHeight;
    const s = Math.max(bw / img.naturalWidth, bh / img.naturalHeight);
    const overX = img.naturalWidth * s - bw, overY = img.naturalHeight * s - bh; // how much of the photo is hidden
    const px = overX > 1 ? clamp(drag.px - (e.clientX - drag.x) / overX * 100) : drag.px;
    const py = overY > 1 ? clamp(drag.py - (e.clientY - drag.y) / overY * 100) : drag.py;
    pos = `${px.toFixed(1)}% ${py.toFixed(1)}%`;
    img.style.objectPosition = pos;
  });
  const endDrag = () => { if (drag) { drag = null; keepDraft(); } };
  box.addEventListener('pointerup', endDrag);
  box.addEventListener('pointercancel', endDrag);
  drawPhoto();

  app.querySelector('#gSearch').onclick = () => {
    const title = form.title.value.trim();
    if (!title) { alert('קודם כתבי את שם המתכון, ואז אחפש לו תמונה.'); form.title.focus(); return; }
    keepDraft();
    window.open('https://www.google.com/search?udm=2&q=' + encodeURIComponent(title), '_blank', 'noopener');
  };
  app.querySelector('#pasteImg').onclick = async () => {
    try {
      const blob = await imageFromClipboard();
      if (blob) return useImage(blob);
    } catch {}
    alert(PASTE_HELP);
  };
  // Also works with a regular "paste" (e.g. Ctrl+V on a computer)
  document.onpaste = e => {
    const file = [...(e.clipboardData?.files || [])].find(f => f.type.startsWith('image/'));
    if (file) { e.preventDefault(); useImage(file); }
  };

  app.querySelector('#pasteVideo').onclick = async () => {
    let text = '';
    try { text = await navigator.clipboard.readText(); } catch {}
    const url = videoUrl(text);
    if (!url) { alert('לא מצאתי קישור להדביק.\n\nביוטיוב: "שיתוף" ← "העתקת קישור", ואז לחזור לכאן וללחוץ "הדבקה".'); return; }
    form.video.value = url;
    keepDraft();
  };

  const sel = app.querySelector('select[name=catId]');
  function fillSelect(selected) {
    sel.innerHTML = `<option value="">— בלי תיקייה —</option>` +
      depthFirst().map(({ c, depth }) =>
        `<option value="${c.id}" ${c.id === selected ? 'selected' : ''}>${'    '.repeat(depth)}${c.emoji} ${esc(c.name)}</option>`).join('') +
      `<option value="__new__">＋ תיקייה חדשה…</option>`;
    sel.dataset.prev = selected || '';
  }
  fillSelect(r.catId);
  sel.onchange = async () => {
    if (sel.value !== '__new__') { sel.dataset.prev = sel.value; return; }
    const c = await addFolder(null);
    fillSelect(c ? c.id : sel.dataset.prev);
    keepDraft();
  };

  form.onsubmit = async e => {
    e.preventDefault();
    const d = formData(), video = videoUrl(d.video);
    if (d.video && !video) { alert('הקישור לסרטון לא נראה תקין.\nאפשר להעתיק אותו שוב, או למחוק את מה שכתוב שם.'); form.video.focus(); return; }
    Object.assign(r, { title: d.title.trim(), catId: d.catId, html: d.html, video, image, imagePos: image ? pos : '', updated: Date.now() });
    if (!r.title) return;
    await dbPut(r); await refresh();
    clearDraft();
    goUpTo('#/r/' + r.id);   // back to the recipe she was editing (not a second copy of it)
  };
}

/* ---------- Backup screen ---------- */
// "Last backup: 26.12.2026, 14:30 (today)" + how many recipes changed since
function backupStatus() {
  const last = getNum('lastBackup');
  if (!last) return cloudHealthy()
    ? 'עוד לא נשמר קובץ גיבוי. לא חובה, כי המתכונים מגובים בענן' : '⚠️ עוד לא נשמר גיבוי במכשיר הזה';
  const d = new Date(last), midnight = t => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((midnight(Date.now()) - midnight(last)) / DAY);
  const ago = days <= 0 ? 'היום' : days === 1 ? 'אתמול' : `לפני ${days} ימים`;
  const when = `${d.toLocaleDateString('he-IL')}, ${d.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}`;
  const n = recipes.filter(r => (r.updated || r.created || 0) > last).length;
  const since = !n ? '✔️ כל המתכונים נמצאים בגיבוי'
    : n === 1 ? '⚠️ מתכון אחד נוסף או השתנה מאז' : `⚠️ ${n} מתכונים נוספו או השתנו מאז`;
  return `<b>קובץ גיבוי אחרון:</b> ${when} (${ago})<br>${since}`;
}

function viewSettings() {
  const cloudOK = cloudHealthy();   // no cloud backup → the file buttons are shown right away
  app.innerHTML = `
    <header class="top"><button class="back" id="back">→ חזרה</button><h1 class="small">גיבוי</h1><span style="width:40px"></span></header>
    <section class="panel" id="cloudPanel" hidden>
      <p id="cloudInfo"></p>
      <p class="muted">${recipes.length} מתכונים · ${cats.length} תיקיות</p>
      <button class="btn wide" id="cloudIn">התחברות עם Google</button>
      <button class="btn wide secondary" id="cloudDeleted">🗑 מתכונים שנמחקו</button>
      <div id="deletedList"></div>
    </section>
    <details class="panel more" id="more" ${cloudOK ? '' : 'open'}>
      <summary>אפשרויות נוספות</summary>
      <p class="muted">אפשר לשמור גם עותק בקובץ, ולשלוח אותו למייל או ל-Google Drive.</p>
      <p id="lastBackup">${backupStatus()}</p>
      <button class="btn wide secondary" id="exp">💾 שמירת גיבוי לקובץ</button>
      <label class="btn wide secondary">📂 שחזור מקובץ גיבוי<input type="file" accept=".json,application/json" id="imp" hidden></label>
      <p class="muted" id="msg"></p>
      <button class="later" id="cloudOut" hidden>התנתקות מהענן</button>
    </details>`;
  if (typeof Cloud !== 'undefined') Cloud.paintSettings();
  const msg = app.querySelector('#msg');
  app.querySelector('#back').onclick = () => goBack('#/');
  app.querySelector('#exp').onclick = async () => { if (await doBackup()) { msg.textContent = 'הגיבוי נשמר ✔️'; app.querySelector('#lastBackup').innerHTML = backupStatus(); } };
  app.querySelector('#imp').onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const j = JSON.parse(await file.text());
      const list = Array.isArray(j) ? j : j.recipes;
      if (!Array.isArray(list)) throw new Error('bad');
      // folders keep the backup's date too, unless she changed folders here since
      const catsDate = Math.max((await metaGet('catsMod')) || 0, Date.parse(j.exported) || 1);
      if (Array.isArray(j.categories)) {
        for (const c of j.categories) if (c && c.name && !(c.id && catById(c.id))) {
          cats.push({ id: c.id || uid(), name: c.name, emoji: c.emoji || '📁', parent: c.parent || null, pinned: !!c.pinned });
        }
        await saveCats(catsDate);
      }
      if (Array.isArray(j.meals)) { meals = mergeMeals(meals, cleanMeals(j.meals)); await saveMeals(); }
      let n = 0, kept = 0;
      for (const r of list) if (r && r.id && r.title) {
        const mine = recipes.find(x => x.id === r.id);
        if (mine && modOf(mine) > modOf(r)) { kept++; continue; }
        await dbKeepDate(r); n++;
      }
      await refresh(); await migrateRecipes();
      // After a data wipe the app starts with its default folders; drop the empty ones that the backup also has,
      // otherwise she sees empty folders on top and her recipes in same-named folders below.
      const fromBackup = new Set((j.categories || []).map(c => c && c.id).filter(Boolean));
      if (fromBackup.size) {
        cats = cats.filter(c => fromBackup.has(c.id) || childrenOf(c.id).length || recipes.some(r => r.catId === c.id)
          || !cats.some(b => fromBackup.has(b.id) && b.name === c.name && (b.parent || null) === (c.parent || null)));
        await saveCats(catsDate);
      }
      msg.textContent = `שוחזרו ${n} מתכונים ✔️ הם בתוך התיקיות בדף הבית` + (kept ? `. ${kept} נשארו כמו שהם, כי הגרסה בטאבלט חדשה יותר` : '');
    } catch { msg.textContent = 'הקובץ הזה לא נראה כמו גיבוי של המתכונים.'; }
    e.target.value = '';
  };
}

/* ---------- Remember where she was ----------
   When she switches to Google / WhatsApp, Android sometimes closes the app in the background,
   and reopening it would start from the home page. So we remember the page, the scroll position
   and which folders were open, and go back there when the app restarts. */
const PLACE_KEY = 'lastPlace';
const PLACE_MAX_AGE = 6 * 3600e3; // after 6 hours away, just start from the home page
function rememberPlace() {
  try {
    localStorage.setItem(PLACE_KEY, JSON.stringify({
      hash: location.hash || '#/', y: Math.round(window.scrollY), at: Date.now(),
    }));
  } catch {}
}
function restorePlace() {
  let p = null;
  try { p = JSON.parse(localStorage.getItem(PLACE_KEY) || 'null'); } catch {}
  if (!p || Date.now() - p.at > PLACE_MAX_AGE) return null;
  const startedFresh = !location.hash || location.hash === '#/';
  if (startedFresh && p.hash && p.hash !== '#/') history.replaceState(null, '', p.hash);
  return location.hash === p.hash || (startedFresh && p.hash === '#/') ? p : null;
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') rememberPlace(); });
window.addEventListener('pagehide', rememberPlace);

/* ---------- Start ---------- */
const appReady = (async () => {
  db = await openDB();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  await loadCats();
  meals = cleanMeals(await metaGet('meals'));
  await refresh();
  await migrateRecipes();
  const place = restorePlace();
  window.addEventListener('hashchange', route);
  route();
  // scroll back to where she was (after the page and its text boxes have their full size)
  if (place && place.y) setTimeout(() => window.scrollTo(0, place.y), 60);
  setupUpdates();
})();

/* ---------- Updates: pick up a new version as soon as it's on GitHub ---------- */
function setupUpdates() {
  if (!('serviceWorker' in navigator)) return;
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // A new version just took over. Reload to show it — but never in the middle of typing a recipe.
    const editing = /^#\/(new|edit)/.test(location.hash);
    if (hadController && !reloaded && !editing) { reloaded = true; location.reload(); }
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
    // The tablet may keep the app open for days: check for a new version whenever it comes back to the front.
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
  }).catch(() => {});
}
