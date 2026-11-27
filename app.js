'use strict';

/* ---------- Storage (IndexedDB, on the phone itself) ---------- */
let db;
function openDB() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('recipes-db', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('recipes', { keyPath: 'id' });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
const store = mode => db.transaction('recipes', mode).objectStore('recipes');
const asPromise = req => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
const dbAll = () => asPromise(store('readonly').getAll());
const dbPut = rec => asPromise(store('readwrite').put(rec));
const dbDelete = id => asPromise(store('readwrite').delete(id));

/* ---------- Helpers ---------- */
const CATS = ['עוגות ומאפים', 'קינוחים', 'בשר ועוף', 'דגים', 'תבשילים', 'תוספות', 'סלטים', 'מרקים', 'חגים', 'אחר'];
const EMOJI = { 'עוגות ומאפים': '🍰', 'קינוחים': '🍮', 'בשר ועוף': '🍗', 'דגים': '🐟', 'תבשילים': '🍲', 'תוספות': '🍚', 'סלטים': '🥗', 'מרקים': '🥣', 'חגים': '🕯️', 'אחר': '🍽️' };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const lines = s => String(s || '').split('\n').map(l => l.trim()).filter(Boolean);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const app = document.getElementById('app');

let recipes = [];
const ui = { q: '', cat: 'הכל' };

async function refresh() {
  recipes = (await dbAll()).sort((a, b) => a.title.localeCompare(b.title, 'he'));
}

/* ---------- Router ---------- */
function route() {
  const [, page, id] = (location.hash.slice(1) || '/').split('/');
  window.scrollTo(0, 0);
  if (page === 'r') return viewRecipe(id);
  if (page === 'edit') return viewEdit(id);
  if (page === 'new') return viewEdit(null);
  if (page === 'settings') return viewSettings();
  return viewHome();
}

/* ---------- Home ---------- */
function installHint() {
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  let dismissed = false;
  try { dismissed = localStorage.getItem('hintDismissed') === '1'; } catch {}
  if (!isIOS || navigator.standalone || dismissed) return '';
  return `<div class="hint" id="hint"><span>📲 כדי שזה יהיה כמו אפליקציה: לחצי על כפתור השיתוף <b>⬆︎</b> למטה, ואז <b>"הוספה למסך הבית"</b>.</span><button aria-label="סגירה" id="hintX">✕</button></div>`;
}

function viewHome() {
  app.innerHTML = `
    <header class="top"><h1>המתכונים של אמא</h1><a class="icon-btn" href="#/settings" aria-label="גיבוי והגדרות">⚙️</a></header>
    ${installHint()}
    <div class="search"><input id="q" type="search" placeholder="חיפוש לפי שם או מצרך…" value="${esc(ui.q)}"></div>
    <nav class="chips">${['הכל', 'מועדפים', ...CATS].map(c =>
      `<button class="chip ${c === ui.cat ? 'on' : ''}" data-cat="${esc(c)}">${c === 'מועדפים' ? '❤️ ' : ''}${esc(c)}</button>`).join('')}</nav>
    <main id="list" class="grid"></main>
    <a class="fab" href="#/new">＋ מתכון חדש</a>`;
  app.querySelector('#q').addEventListener('input', e => { ui.q = e.target.value; renderList(); });
  app.querySelectorAll('.chip').forEach(b => b.onclick = () => {
    ui.cat = b.dataset.cat;
    app.querySelectorAll('.chip').forEach(x => x.classList.toggle('on', x === b));
    renderList();
  });
  const x = app.querySelector('#hintX');
  if (x) x.onclick = () => { try { localStorage.setItem('hintDismissed', '1'); } catch {} app.querySelector('#hint').remove(); };
  renderList();
}

function renderList() {
  const el = document.getElementById('list');
  if (!recipes.length) {
    el.innerHTML = `<div class="empty"><div class="big">📖</div><p>עוד אין כאן מתכונים.</p><p>לחצי על <b>＋ מתכון חדש</b> כדי להוסיף את הראשון.</p></div>`;
    return;
  }
  const q = ui.q.trim().toLowerCase();
  const list = recipes.filter(r =>
    (ui.cat === 'הכל' || (ui.cat === 'מועדפים' ? r.favorite : r.category === ui.cat)) &&
    (!q || `${r.title} ${r.ingredients} ${r.notes || ''}`.toLowerCase().includes(q)));
  if (!list.length) { el.innerHTML = `<div class="empty"><p>לא נמצאו מתכונים.</p></div>`; return; }
  el.innerHTML = list.map(r => `
    <a class="card" href="#/r/${r.id}">
      ${r.image ? `<img src="${r.image}" alt="" loading="lazy">` : `<div class="ph">${EMOJI[r.category] || '🍽️'}</div>`}
      <div class="card-body">
        <div class="card-title">${r.favorite ? '❤️ ' : ''}${esc(r.title)}</div>
        <div class="card-cat">${esc(r.category || '')}</div>
      </div>
    </a>`).join('');
}

/* ---------- Recipe ---------- */
function viewRecipe(id) {
  const r = recipes.find(x => x.id === id);
  if (!r) { location.hash = '#/'; return; }
  const ings = lines(r.ingredients), steps = lines(r.steps);
  app.innerHTML = `
    <header class="top"><a class="back" href="#/">→ כל המתכונים</a>
      <button class="icon-btn" id="fav" aria-label="מועדף">${r.favorite ? '❤️' : '🤍'}</button></header>
    ${r.image ? `<img class="hero" src="${r.image}" alt="">` : ''}
    <article class="recipe">
      <h1>${esc(r.title)}</h1>
      ${r.category ? `<span class="tag">${EMOJI[r.category] || ''} ${esc(r.category)}</span>` : ''}
      ${ings.length ? `<h2>מצרכים</h2><ul class="ings">${ings.map(l => `<li><label><input type="checkbox"><span>${esc(l)}</span></label></li>`).join('')}</ul>` : ''}
      ${steps.length ? `<h2>אופן ההכנה</h2><ol class="steps">${steps.map(l => `<li>${esc(l)}</li>`).join('')}</ol>` : ''}
      ${r.notes ? `<h2>הערות</h2><p class="notes">${esc(r.notes)}</p>` : ''}
      <div class="actions">
        <a class="btn" href="#/edit/${r.id}">✏️ עריכה</a>
        <button class="btn danger" id="del">🗑 מחיקה</button>
      </div>
    </article>`;
  app.querySelector('#fav').onclick = async e => {
    r.favorite = !r.favorite; r.updated = Date.now();
    await dbPut(r);
    e.currentTarget.textContent = r.favorite ? '❤️' : '🤍';
  };
  app.querySelector('#del').onclick = async () => {
    if (!confirm(`למחוק את "${r.title}"? אי אפשר לבטל את זה.`)) return;
    await dbDelete(r.id); await refresh();
    location.hash = '#/';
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

function viewEdit(id) {
  const existing = id ? recipes.find(x => x.id === id) : null;
  if (id && !existing) { location.hash = '#/'; return; }
  const r = existing || { id: uid(), title: '', category: '', ingredients: '', steps: '', notes: '', image: '', favorite: false, created: Date.now() };
  let image = r.image;

  app.innerHTML = `
    <header class="top"><a class="back" href="${existing ? '#/r/' + r.id : '#/'}">ביטול</a>
      <h1 class="small">${existing ? 'עריכת מתכון' : 'מתכון חדש'}</h1><span style="width:40px"></span></header>
    <form class="form" id="f">
      <label class="photo" id="photoBox"></label>
      <div id="photoTools"></div>
      <label class="field">שם המתכון
        <input type="text" name="title" required value="${esc(r.title)}" placeholder="למשל: עוגת שמרים של סבתא"></label>
      <label class="field">קטגוריה
        <select name="category"><option value="">— בחרי —</option>
          ${CATS.map(c => `<option ${c === r.category ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
      <label class="field">מצרכים <span class="help">כל מצרך בשורה נפרדת</span>
        <textarea name="ingredients" rows="8" placeholder="3 כוסות קמח&#10;1 כוס סוכר&#10;2 ביצים">${esc(r.ingredients)}</textarea></label>
      <label class="field">אופן ההכנה <span class="help">כל שלב בשורה נפרדת</span>
        <textarea name="steps" rows="8" placeholder="מחממים תנור ל-180 מעלות&#10;מערבבים את כל היבשים">${esc(r.steps)}</textarea></label>
      <label class="field">הערות <span class="help">לא חובה</span>
        <textarea name="notes" rows="3" placeholder="בפעם הבאה פחות סוכר…">${esc(r.notes)}</textarea></label>
      <button class="btn" type="submit">💾 שמירה</button>
    </form>`;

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

  app.querySelector('#f').onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target);
    Object.assign(r, {
      title: f.get('title').trim(), category: f.get('category'),
      ingredients: f.get('ingredients'), steps: f.get('steps'), notes: f.get('notes').trim(),
      image, updated: Date.now(),
    });
    if (!r.title) return;
    await dbPut(r); await refresh();
    location.replace('#/r/' + r.id);
  };
}

/* ---------- Backup ---------- */
function viewSettings() {
  app.innerHTML = `
    <header class="top"><a class="back" href="#/">→ חזרה</a><h1 class="small">גיבוי</h1><span style="width:40px"></span></header>
    <section class="panel">
      <p>המתכונים שמורים בתוך הטלפון הזה. כדאי לשמור גיבוי מדי פעם, למשל לשלוח אותו לעצמך בוואטסאפ או במייל.</p>
      <p class="muted">${recipes.length} מתכונים שמורים</p>
      <button class="btn wide" id="exp">💾 שמירת גיבוי</button>
      <label class="btn wide secondary">📂 שחזור מגיבוי<input type="file" accept=".json,application/json" id="imp" hidden></label>
      <p class="muted" id="msg"></p>
    </section>`;
  const msg = app.querySelector('#msg');

  app.querySelector('#exp').onclick = async () => {
    const data = JSON.stringify({ app: 'mom-recipes', version: 1, exported: new Date().toISOString(), recipes });
    const name = `recipes-backup-${new Date().toISOString().slice(0, 10)}.json`;
    const file = new File([data], name, { type: 'application/json' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'גיבוי מתכונים' }); return; }
      catch (err) { if (err.name === 'AbortError') return; }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };

  app.querySelector('#imp').onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const j = JSON.parse(await file.text());
      const list = Array.isArray(j) ? j : j.recipes;
      if (!Array.isArray(list)) throw new Error('bad');
      let n = 0;
      for (const r of list) if (r && r.id && r.title) { await dbPut(r); n++; }
      await refresh();
      msg.textContent = `שוחזרו ${n} מתכונים ✔️`;
    } catch { msg.textContent = 'הקובץ הזה לא נראה כמו גיבוי של המתכונים.'; }
    e.target.value = '';
  };
}

/* ---------- Start ---------- */
(async () => {
  db = await openDB();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  await refresh();
  window.addEventListener('hashchange', route);
  route();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
