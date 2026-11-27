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
const dbPut = rec => asPromise(store('readwrite').put(rec));
const dbDelete = id => asPromise(store('readwrite').delete(id));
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
const EMOJIS = ['📁', '🍰', '🎂', '🧁', '🍪', '🥐', '🍞', '🥧', '🍮', '🍨', '🍫', '🍗', '🥩', '🍖', '🐟', '🍤',
  '🍲', '🥘', '🍝', '🍕', '🍚', '🥔', '🥗', '🥒', '🥕', '🥣', '🍳', '🫓', '🥙', '🕯️', '🍷', '☕', '🍋', '🍎', '🌶️', '❤️', '⭐', '🍽️'];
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
  const stored = (await metaGet('categories')) || DEFAULT_CATS;
  // older versions stored {name, emoji} without ids
  cats = stored.map(c => ({ id: c.id || uid(), name: c.name, emoji: c.emoji || '📁', parent: c.parent || null, pinned: !!c.pinned }));
  await saveCats();
}
const saveCats = () => metaPut('categories', cats);

// Older versions stored the category *name* on the recipe; move to folder ids.
async function migrateRecipes() {
  let changed = false;
  for (const r of recipes) {
    if (r.catId !== undefined) continue;
    let c = r.category ? cats.find(x => x.name === r.category && !x.parent) : null;
    if (!c && r.category) { c = { id: uid(), name: r.category, emoji: '📁', parent: null }; cats.push(c); }
    r.catId = c ? c.id : '';
    delete r.category;
    await dbPut(r); changed = true;
  }
  if (changed) await saveCats();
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
    d.innerHTML = `<div class="emoji-inner"><h3>בחרי סמל</h3><div class="emoji-grid">${EMOJIS.map(e =>
      `<button type="button" class="${e === current ? 'on' : ''}">${e}</button>`).join('')}</div>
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
function route() {
  const [, page, id] = (location.hash.slice(1) || '/').split('/');
  window.scrollTo(0, 0);
  keepAwake(page === 'r');
  if (page === 'r') return viewRecipe(id);
  if (page === 'edit') return viewEdit(id);
  if (page === 'new') return viewEdit(null, id);
  if (page === 'tree') return viewTree();
  if (page === 'settings') return viewSettings();
  return viewHome();
}
const goBack = () => (history.length > 1 ? history.back() : (location.hash = '#/'));

/* ---------- Backup ---------- */
const DAY = 864e5;
const getNum = k => { try { return Number(localStorage.getItem(k)) || 0; } catch { return 0; } };
const setNum = (k, v) => { try { localStorage.setItem(k, String(v)); } catch {} };
function needsBackup() {
  if (!recipes.length) return false;
  const last = getNum('lastBackup');
  if (Date.now() < getNum('remindAfter')) return false;
  const latestChange = Math.max(...recipes.map(r => r.updated || r.created || 0));
  if (latestChange <= last) return false;
  return last ? Date.now() - last > 7 * DAY : recipes.length >= 3;
}
function backupReminder() {
  if (!needsBackup()) return '';
  return `<div class="remind" id="remind"><span>💾 יש מתכונים שעוד לא נשמרו בגיבוי.</span>
    <button class="btn" id="remindNow">לגבות עכשיו</button><button class="later" id="remindLater">אחר כך</button></div>`;
}
async function doBackup() {
  const data = JSON.stringify({ app: 'mom-recipes', version: 3, exported: new Date().toISOString(), categories: cats, recipes });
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

/* ---------- Home ---------- */
const ui = { q: '', cat: 'all' };   // cat: 'all' | id of a quick-access folder being shown

/* Choose which folders appear as quick-access tiles on the home screen */
function pickPinned() {
  return new Promise(resolve => {
    const d = document.createElement('dialog');
    d.className = 'emoji-dlg pin-dlg';
    const list = depthFirst();
    d.innerHTML = `<div class="emoji-inner"><h3>גישה מהירה</h3>
      <p class="muted center">סמני תיקיות שיופיעו במסך הראשי</p>
      <div class="pin-list">${list.map(({ c, depth }) => `
        <button type="button" class="pin-item ${c.pinned ? 'on' : ''}" data-id="${c.id}" style="padding-inline-start:${12 + depth * 24}px">
          <span>${c.emoji} ${esc(c.name)}</span><span class="pin-check">${c.pinned ? '✔' : ''}</span></button>`).join('')
        || '<p class="muted center">עוד אין תיקיות. אפשר ליצור אותן ב"כל התיקיות".</p>'}</div>
      <button type="button" class="btn wide" data-done>סיום</button></div>`;
    const done = () => { d.close(); d.remove(); resolve(); };
    d.oncancel = e => { e.preventDefault(); done(); };
    d.onclick = async ev => {
      const b = ev.target.closest('button');
      if (!b) { if (ev.target === d) done(); return; }
      if ('done' in b.dataset) return done();
      const c = catById(b.dataset.id);
      c.pinned = !c.pinned;
      b.classList.toggle('on', c.pinned);
      b.querySelector('.pin-check').textContent = c.pinned ? '✔' : '';
      await saveCats();
    };
    document.body.appendChild(d);
    d.showModal();
  });
}

function viewHome() {
  const pinned = cats.filter(c => c.pinned);
  if (ui.cat !== 'all' && !pinned.some(c => c.id === ui.cat)) ui.cat = 'all';
  const shown = catById(ui.cat);
  app.innerHTML = `
    <header class="top"><h1>המתכונים של אמא</h1>
      <a class="icon-btn" href="#/settings" aria-label="גיבוי">⚙️</a></header>
    ${backupReminder()}
    <div class="search"><input id="q" type="search" placeholder="חיפוש לפי שם או מצרך…" value="${esc(ui.q)}"></div>
    <nav class="quick">
      <a class="tile" href="#/tree"><span class="t-emoji">🗂️</span><span class="t-name">כל התיקיות</span></a>
      ${pinned.map(c => `<button class="tile ${c.id === ui.cat ? 'on' : ''}" data-cat="${c.id}">
        <span class="t-emoji">${c.emoji}</span><span class="t-name">${esc(c.name)}</span></button>`).join('')}
      <button class="tile add" id="pinEdit" aria-label="הוספת תיקייה לגישה מהירה">
        <span class="t-emoji">＋</span><span class="t-name">${pinned.length ? 'עריכה' : 'גישה מהירה'}</span></button>
    </nav>
    ${shown ? `<div class="filter-bar"><span>${shown.emoji} <b>${esc(catPath(shown.id))}</b></span>
      <button class="later" id="clearFilter">✕ הצגת כל המתכונים</button></div>` : ''}
    <main id="list" class="grid"></main>
    <a class="fab" href="#/new${shown ? '/' + shown.id : ''}">＋ מתכון חדש</a>`;
  app.querySelector('#q').addEventListener('input', e => { ui.q = e.target.value; renderList(); });
  app.querySelectorAll('button.tile[data-cat]').forEach(b => b.onclick = () => {
    ui.cat = ui.cat === b.dataset.cat ? 'all' : b.dataset.cat; // tap again to go back to everything
    viewHome();
  });
  app.querySelector('#pinEdit').onclick = async () => { await pickPinned(); viewHome(); };
  const clear = app.querySelector('#clearFilter');
  if (clear) clear.onclick = () => { ui.cat = 'all'; viewHome(); };
  const remind = app.querySelector('#remind');
  if (remind) {
    app.querySelector('#remindNow').onclick = async () => { if (await doBackup()) remind.remove(); };
    app.querySelector('#remindLater').onclick = () => { setNum('remindAfter', Date.now() + 3 * DAY); remind.remove(); };
  }
  renderList();
}

function renderList() {
  const el = document.getElementById('list');
  if (!recipes.length) {
    el.innerHTML = `<div class="empty"><div class="big">📖</div><p>עוד אין כאן מתכונים.</p><p>לחצי על <b>＋ מתכון חדש</b> כדי להוסיף את הראשון.</p></div>`;
    return;
  }
  const q = ui.q.trim().toLowerCase();
  const inFolder = ui.cat === 'all' ? null : descendantIds(ui.cat); // folder + everything inside it
  const list = recipes.filter(r =>
    (!inFolder || inFolder.has(r.catId)) &&
    (!q || `${r.title} ${r.ingredients} ${r.notes || ''}`.toLowerCase().includes(q)));
  if (!list.length) { el.innerHTML = `<div class="empty"><p>לא נמצאו מתכונים.</p></div>`; return; }
  el.innerHTML = list.map(r => `
    <a class="card" href="#/r/${r.id}">
      ${r.image ? `<img src="${r.image}" alt="" loading="lazy">` : `<div class="ph">${emojiOf(r.catId)}</div>`}
      <div class="card-body">
        <div class="card-title">${r.favorite ? '❤️ ' : ''}${esc(r.title)}</div>
        <div class="card-cat">${esc(catPath(r.catId))}</div>
      </div>
    </a>`).join('');
}

/* ---------- Folder tree ---------- */
const openFolders = new Set();
let treeEdit = false;

function viewTree() {
  const deepCount = id => { const ids = descendantIds(id); return recipes.filter(r => ids.has(r.catId)).length; };
  const recipeLink = r => `<a class="f-recipe" href="#/r/${r.id}">📄 ${r.favorite ? '❤️ ' : ''}${esc(r.title)}</a>`;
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

  app.innerHTML = `
    <header class="top"><a class="back" href="#/">→ חזרה</a><h1 class="small">התיקיות שלי</h1>
      <button class="chip ${treeEdit ? 'on' : ''}" id="editToggle">${treeEdit ? '✔️ סיום' : '✏️ עריכה'}</button></header>
    ${treeEdit ? '<p class="muted center">לחיצה על הסמל משנה אותו · ＋📁 מוסיף תיקייה בתוך תיקייה</p>' : ''}
    <div class="tree" id="tree">
      ${childrenOf(null).map(folderHTML).join('')}
      ${loose.length ? `<details class="folder" data-id="none" ${openFolders.has('none') ? 'open' : ''}>
        <summary><span class="f-arrow"></span><span class="f-emoji">📂</span><span class="f-name">${NO_CAT}</span><span class="f-count">${loose.length}</span></summary>
        <div class="f-body">${loose.map(recipeLink).join('')}</div></details>` : ''}
      ${!cats.length && !loose.length ? '<p class="empty">עוד אין תיקיות.</p>' : ''}
    </div>
    <button class="btn wide secondary" id="addRoot">＋ תיקייה חדשה</button>`;

  const tree = app.querySelector('#tree');
  tree.querySelectorAll('details').forEach(d => d.addEventListener('toggle', () => {
    d.open ? openFolders.add(d.dataset.id) : openFolders.delete(d.dataset.id);
  }));
  app.querySelector('#editToggle').onclick = () => { treeEdit = !treeEdit; viewTree(); };
  app.querySelector('#addRoot').onclick = async () => { if (await addFolder(null)) viewTree(); };

  tree.onclick = async e => {
    const b = e.target.closest('button');
    if (!b) return;
    e.preventDefault(); // don't open/close the folder when a tool button is pressed
    const ds = b.dataset;
    if (ds.sub) {
      const c = await addFolder(ds.sub);
      if (c) { openFolders.add(ds.sub); viewTree(); }
    } else if (ds.rename) {
      const c = catById(ds.rename);
      const name = askFolderName(c.parent, c.name, c.id);
      if (name) { c.name = name; await saveCats(); viewTree(); }
    } else if (ds.emoji) {
      const c = catById(ds.emoji);
      const em = await pickEmoji(c.emoji);
      if (em) { c.emoji = em; await saveCats(); viewTree(); }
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
      await saveCats(); await refresh(); viewTree();
    }
  };
}

/* ---------- Recipe ---------- */
function viewRecipe(id) {
  const r = recipes.find(x => x.id === id);
  if (!r) { location.hash = '#/'; return; }
  const ings = lines(r.ingredients), steps = lines(r.steps);
  app.innerHTML = `
    <header class="top"><button class="back" id="back">→ חזרה</button>
      <button class="icon-btn" id="fav" aria-label="מועדף">${r.favorite ? '❤️' : '🤍'}</button></header>
    ${r.image ? `<img class="hero" src="${r.image}" alt="">` : ''}
    <article class="recipe">
      <h1>${esc(r.title)}</h1>
      ${catById(r.catId) ? `<span class="tag">${emojiOf(r.catId)} ${esc(catPath(r.catId))}</span>` : ''}
      <div class="cols">
        ${ings.length ? `<section class="col-ings"><h2>מצרכים</h2><ul class="ings">${ings.map(l => `<li><label><input type="checkbox"><span>${esc(l)}</span></label></li>`).join('')}</ul></section>` : ''}
        <section class="col-steps">
          ${steps.length ? `<h2>אופן ההכנה</h2><ol class="steps">${steps.map(l => `<li>${esc(l)}</li>`).join('')}</ol>` : ''}
          ${r.notes ? `<h2>הערות</h2><p class="notes">${esc(r.notes)}</p>` : ''}
        </section>
      </div>
      <div class="actions">
        <a class="btn" href="#/edit/${r.id}">✏️ עריכה</a>
        <button class="btn danger" id="del">🗑 מחיקה</button>
      </div>
    </article>`;
  app.querySelector('#back').onclick = goBack;
  app.querySelector('#fav').onclick = async e => {
    r.favorite = !r.favorite; r.updated = Date.now();
    await dbPut(r);
    e.currentTarget.textContent = r.favorite ? '❤️' : '🤍';
  };
  app.querySelector('#del').onclick = async () => {
    if (!confirm(`למחוק את "${r.title}"? אי אפשר לבטל את זה.`)) return;
    await dbDelete(r.id); await refresh();
    location.replace('#/');
  };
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

function viewEdit(id, folderId) {
  const existing = id ? recipes.find(x => x.id === id) : null;
  if (id && !existing) { location.hash = '#/'; return; }
  const r = existing || { id: uid(), title: '', catId: catById(folderId) ? folderId : '', ingredients: '', steps: '', notes: '', image: '', favorite: false, created: Date.now() };
  let image = r.image;

  app.innerHTML = `
    <header class="top"><button class="back" id="cancel">ביטול</button>
      <h1 class="small">${existing ? 'עריכת מתכון' : 'מתכון חדש'}</h1><span style="width:40px"></span></header>
    <form class="form" id="f">
      <label class="photo" id="photoBox"></label>
      <div id="photoTools"></div>
      <label class="field">שם המתכון
        <input type="text" name="title" required value="${esc(r.title)}" placeholder="למשל: עוגת שמרים של סבתא"></label>
      <label class="field">תיקייה
        <select name="catId"></select></label>
      <label class="field">מצרכים <span class="help">כל מצרך בשורה נפרדת</span>
        <textarea name="ingredients" rows="8" placeholder="3 כוסות קמח&#10;1 כוס סוכר&#10;2 ביצים">${esc(r.ingredients)}</textarea></label>
      <label class="field">אופן ההכנה <span class="help">כל שלב בשורה נפרדת</span>
        <textarea name="steps" rows="8" placeholder="מחממים תנור ל-180 מעלות&#10;מערבבים את כל היבשים">${esc(r.steps)}</textarea></label>
      <label class="field">הערות <span class="help">לא חובה</span>
        <textarea name="notes" rows="3" placeholder="בפעם הבאה פחות סוכר…">${esc(r.notes)}</textarea></label>
      <button class="btn" type="submit">💾 שמירה</button>
    </form>`;
  app.querySelector('#cancel').onclick = goBack;

  const box = app.querySelector('#photoBox'), tools = app.querySelector('#photoTools');
  function drawPhoto() {
    box.innerHTML = (image ? `<img src="${image}" alt="">` : '<span>📷 הוספת תמונה</span>') +
      '<input type="file" accept="image/*" id="photo" hidden>';
    tools.innerHTML = image ? '<button type="button" class="link" id="rmPhoto">הסרת התמונה</button>' : '';
    box.querySelector('#photo').onchange = async e => {
      const file = e.target.files[0];
      if (!file) return;
      box.innerHTML = '<span>טוען תמונה…</span>';
      try { image = await resizeImage(file); } catch { alert('לא הצלחתי לפתוח את התמונה'); }
      drawPhoto();
    };
    const rm = tools.querySelector('#rmPhoto');
    if (rm) rm.onclick = () => { image = ''; drawPhoto(); };
  }
  drawPhoto();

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
  };

  app.querySelector('#f').onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target);
    Object.assign(r, {
      title: f.get('title').trim(), catId: f.get('catId'),
      ingredients: f.get('ingredients'), steps: f.get('steps'), notes: f.get('notes').trim(),
      image, updated: Date.now(),
    });
    if (!r.title) return;
    await dbPut(r); await refresh();
    location.replace('#/r/' + r.id);
  };
}

/* ---------- Backup screen ---------- */
function viewSettings() {
  app.innerHTML = `
    <header class="top"><a class="back" href="#/">→ חזרה</a><h1 class="small">גיבוי</h1><span style="width:40px"></span></header>
    <section class="panel">
      <p>המתכונים שמורים בתוך המכשיר הזה. כדאי לשמור גיבוי מדי פעם, למשל לשלוח אותו לעצמך בוואטסאפ או במייל.</p>
      <p class="muted">${recipes.length} מתכונים · ${cats.length} תיקיות</p>
      <button class="btn wide" id="exp">💾 שמירת גיבוי</button>
      <label class="btn wide secondary">📂 שחזור מגיבוי<input type="file" accept=".json,application/json" id="imp" hidden></label>
      <p class="muted" id="msg"></p>
    </section>`;
  const msg = app.querySelector('#msg');
  app.querySelector('#exp').onclick = async () => { if (await doBackup()) msg.textContent = 'הגיבוי נשמר ✔️'; };
  app.querySelector('#imp').onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const j = JSON.parse(await file.text());
      const list = Array.isArray(j) ? j : j.recipes;
      if (!Array.isArray(list)) throw new Error('bad');
      if (Array.isArray(j.categories)) {
        for (const c of j.categories) if (c && c.name && !(c.id && catById(c.id))) {
          cats.push({ id: c.id || uid(), name: c.name, emoji: c.emoji || '📁', parent: c.parent || null, pinned: !!c.pinned });
        }
        await saveCats();
      }
      let n = 0;
      for (const r of list) if (r && r.id && r.title) { await dbPut(r); n++; }
      await refresh(); await migrateRecipes();
      msg.textContent = `שוחזרו ${n} מתכונים ✔️`;
    } catch { msg.textContent = 'הקובץ הזה לא נראה כמו גיבוי של המתכונים.'; }
    e.target.value = '';
  };
}

/* ---------- Start ---------- */
(async () => {
  db = await openDB();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  await loadCats();
  await refresh();
  await migrateRecipes();
  window.addEventListener('hashchange', route);
  route();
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
