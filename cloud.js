'use strict';
/* ---------- Automatic cloud backup (Firebase) ----------
   The tablet stays the main copy: everything works without internet and without signing in.
   Every change is marked "dirty" in the same step that saves it (see writeRec in app.js), and uploaded here.
   Cloud:  users/{her id}/recipes/{recipe id}   and   users/{her id}/meta/folders , meta/meals
   A recipe deleted in the app is only marked as deleted in the cloud, so it can be brought back.
   The config below is public by design; access is decided by the Firestore rules, not by hiding it. */
const Cloud = (() => {
  const SDK = window.FirebaseSDK;
  const CONFIG = {
    apiKey: 'AIzaSyAJ2UlBNc3Ut5xbgDzsuZKRZNbmRreUec0',
    authDomain: 'recipes-cfa57.firebaseapp.com',
    projectId: 'recipes-cfa57',
    storageBucket: 'recipes-cfa57.firebasestorage.app',
    messagingSenderId: '801178705307',
    appId: '1:801178705307:web:52830d7c2f3aa85fa6d53e',
  };
  const MAX_BYTES = 900000;               // a cloud document can hold 1 MB
  let auth, fs, user = null, known = false;   // known = we already know whether she is signed in
  let state = 'idle', pending = 0;            // idle | syncing | ok | offline | denied | error
  let running = null, again = false, timer = 0;

  /* ----- small helpers over the app's own storage ----- */
  const dirtyAll = () => new Promise((res, rej) => {
    const out = [], q = store('readonly', 'meta').openCursor(IDBKeyRange.bound('dirty:', 'dirty:\uffff'));
    q.onsuccess = () => { const c = q.result; if (!c) return res(out); out.push({ id: c.key.slice(6), ...c.value }); c.continue(); };
    q.onerror = () => rej(q.error);
  });
  const txDone = tx => new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = tx.onabort = () => rej(tx.error); });
  const recCol = () => SDK.collection(fs, 'users', user.uid, 'recipes');
  const recDoc = id => SDK.doc(fs, 'users', user.uid, 'recipes', id);
  const foldersDoc = () => SDK.doc(fs, 'users', user.uid, 'meta', 'folders');
  const mealsDoc = () => SDK.doc(fs, 'users', user.uid, 'meta', 'meals');

  function fromCloud(id, d) {
    const { st, deleted, ...rec } = d;
    rec.id = id;
    rec.title = String(rec.title || 'ללא שם');
    if (!/^data:image\/[a-z+.-]+;base64,[A-Za-z0-9+/=]*$/i.test(rec.image || '')) rec.image = '';
    return rec;
  }

  /* One cloud recipe → the tablet. The newer version wins; decided inside one transaction, so an edit
     she makes at that very moment is never overwritten. Returns true if the tablet's copy changed. */
  async function applyRemote(id, d) {
    if (!/^[\w-]+$/.test(id)) return false;
    const tx = db.transaction(['recipes', 'meta'], 'readwrite'), done = txDone(tx);
    const R = tx.objectStore('recipes'), M = tx.objectStore('meta'), key = 'dirty:' + id;
    const local = await asPromise(R.get(id)), mark = await asPromise(M.get(key));
    const remoteMod = d.mod || 0;
    let changed = false;
    if (d.deleted) {
      if (local && mark && mark.op === 'restore') {            // she brought it back from a backup file
        local.mod = Math.max(modOf(local), remoteMod + 1);
        R.put(local); M.put({ op: 'put', mod: local.mod }, key);
      } else if (local && modOf(local) > remoteMod) M.put({ op: 'put', mod: modOf(local) }, key);
      else { if (local) { R.delete(id); changed = true; } M.delete(key); }
    } else if (mark && mark.op === 'del' && mark.mod >= remoteMod) { /* deleted here later: will be uploaded */ }
    else if (!local || remoteMod > modOf(local)) { R.put(fromCloud(id, d)); M.delete(key); changed = true; }
    else if (remoteMod < modOf(local)) M.put({ op: 'put', mod: modOf(local) }, key);
    else M.delete(key);
    await done;
    return changed;
  }

  async function pull() {
    const last = (await metaGet('cloudPull')) || 0;
    // one minute of overlap, so nothing written at the edge of the last check is missed
    const snap = await SDK.getDocs(last
      ? SDK.query(recCol(), SDK.where('st', '>', SDK.Timestamp.fromMillis(last - 60000)))
      : recCol());
    const changed = [];
    let newest = last;
    for (const s of snap.docs) {
      const d = s.data();
      if (await applyRemote(s.id, d)) changed.push(s.id);
      if (d.st && d.st.toMillis) newest = Math.max(newest, d.st.toMillis());
    }
    if (newest !== last) await metaPut('cloudPull', newest);
    return changed;
  }

  // Very large photo: a smaller copy goes to the cloud, the tablet keeps the original
  async function fitForCloud(rec) {
    const size = r => new Blob([JSON.stringify(r)]).size;
    for (const max of [1000, 800, 600, 400]) {
      if (size(rec) <= MAX_BYTES || !rec.image) break;
      rec = { ...rec, image: await resizeImage(await (await fetch(rec.image)).blob(), max) };
    }
    return rec;
  }

  async function push() {
    let failed = null;
    for (const m of (await dirtyAll()).filter(m => m.id[0] !== '~')) {
      try {
        let rec = m.op === 'del' ? m.rec : await asPromise(store('readonly').get(m.id));
        if (rec) {
          rec = JSON.parse(JSON.stringify(await fitForCloud(rec)));   // drops undefined fields
          await SDK.setDoc(recDoc(m.id), { ...rec, mod: m.op === 'del' ? m.mod : modOf(rec), deleted: m.op === 'del', st: SDK.serverTimestamp() });
        }
        // done — unless she changed it again while it was uploading
        const tx = db.transaction('meta', 'readwrite'), M = tx.objectStore('meta'), done = txDone(tx);
        const now = await asPromise(M.get('dirty:' + m.id));
        if (now && now.mod === m.mod && now.op === m.op) M.delete('dirty:' + m.id);
        await done;
      } catch (err) {
        failed = err;
        if (isOffline(err) || err.code === 'permission-denied') break;
      }
    }
    if (failed) throw failed;
  }

  /* Folder list: the newer list wins, but a folder that still holds recipes is never dropped */
  async function syncFolders() {
    const snap = await SDK.getDoc(foldersDoc());
    const localMod = (await metaGet('catsMod')) || 0, before = JSON.stringify(cats);
    const remote = snap.exists() ? snap.data() : null;
    const remoteList = remote ? (remote.list || []).filter(c => c && /^[\w-]+$/.test(c.id || '') && c.name) : [];
    const remoteWins = remote && (remote.mod || 0) > localMod;
    const win = (remoteWins ? remoteList : cats).map(c => ({ ...c })), lose = remoteWins ? cats : remoteList;
    const has = id => win.some(c => c.id === id);
    for (const r of recipes) {
      for (let c = lose.find(x => x.id === r.catId); c && !has(c.id); c = lose.find(x => x.id === c.parent)) win.push({ ...c });
    }
    for (const c of win) if (c.parent && !has(c.parent)) c.parent = null;
    const clean = win.map(c => ({ id: c.id, name: String(c.name), emoji: String(c.emoji || '📁'), parent: c.parent || null, pinned: !!c.pinned }));
    if (JSON.stringify(cats) !== before) { again = true; return false; }   // she edited folders meanwhile: next round
    const mod = Math.max(localMod, remote ? remote.mod || 0 : 0, 1);
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const plain = l => l.map(c => ({ id: c.id, name: c.name, emoji: c.emoji, parent: c.parent || null, pinned: !!c.pinned }));
    const changed = !same(clean, plain(cats));
    if (changed) { cats = clean; await storeCats(mod); }
    if (!remote || !same(clean, plain(remoteList)) || (remote.mod || 0) !== mod) {
      await SDK.setDoc(foldersDoc(), { list: clean, mod, st: SDK.serverTimestamp() });
    }
    if (((await metaGet('catsMod')) || 0) <= mod) await asPromise(store('readwrite', 'meta').delete('dirty:~folders'));
    return changed;
  }

  /* Planned meals: one small document with the whole list; for each meal the newer copy wins */
  async function syncMeals() {
    const mark = await metaGet('dirty:~meals');
    const snap = await SDK.getDoc(mealsDoc());
    const remote = snap.exists() ? cleanMeals(snap.data().list) : [];
    const same = (a, b) => JSON.stringify(cleanMeals(a)) === JSON.stringify(cleanMeals(b));
    const merged = mergeMeals(meals, remote), changed = !same(merged, mergeMeals(meals, []));
    if (changed) { meals = merged; await storeMeals(); }
    if (!same(merged, remote)) await SDK.setDoc(mealsDoc(), { list: cleanMeals(merged), st: SDK.serverTimestamp() });
    // done — unless she changed something while it was uploading
    const tx = db.transaction('meta', 'readwrite'), M = tx.objectStore('meta'), done = txDone(tx);
    const now = await asPromise(M.get('dirty:~meals'));
    if (now && mark && now.mod === mark.mod) M.delete('dirty:~meals');
    await done;
    return changed;
  }

  // First time with this account on this tablet: everything already here must be uploaded too
  async function link() {
    if ((await metaGet('cloudUid')) === user.uid) return;
    const tx = db.transaction(['recipes', 'meta'], 'readwrite'), M = tx.objectStore('meta'), done = txDone(tx);
    const all = await asPromise(tx.objectStore('recipes').getAll());
    for (const r of all) if (!(await asPromise(M.get('dirty:' + r.id)))) M.put({ op: 'put', mod: modOf(r) }, 'dirty:' + r.id);
    M.put(0, 'cloudPull'); M.put(user.uid, 'cloudUid');
    await done;
  }

  const isOffline = err => !navigator.onLine || /unavailable|network|deadline/i.test(`${err.code} ${err.message}`) || err instanceof TypeError;

  async function syncOnce() {
    await link();
    const changed = await pull();
    if (changed.length) await refresh();
    await push();
    const foldersChanged = await syncFolders();
    const mealsChanged = await syncMeals();
    if (changed.length || foldersChanged || mealsChanged) redrawPage(changed);
  }
  function sync() {
    clearTimeout(timer);
    if (!user) return Promise.resolve();
    if (running) { again = true; return running; }
    running = (async () => {
      const who = user;
      state = 'syncing'; paint();
      try {
        let rounds = 0;
        do { again = false; await syncOnce(); } while (again && user === who && ++rounds < 5);
        state = 'ok'; setNum('lastCloud', Date.now());
      } catch (err) {
        state = err.code === 'permission-denied' ? 'denied' : isOffline(err) ? 'offline' : 'error';
        if (state === 'error') console.error('cloud backup:', err);
      }
      running = null;
      await paint();
      if (state === 'error' || (state === 'offline' && navigator.onLine)) later(60000);
      else if (again) later(1500);
    })();
    return running;
  }
  const later = ms => { clearTimeout(timer); timer = setTimeout(sync, ms); };
  function changed() { paint(); if (user) later(1200); }   // called by app.js after every save

  function redrawPage(ids) {
    const [, page, id] = curHash().slice(1).split('/');
    const wrap = document.querySelector('#treeWrap');
    if (wrap && !document.querySelector('.drag-ghost')) { renderTree(wrap); showSearchOrTree(); }
    else if (page === 'r' && ids.includes(id)) { const y = scrollY; viewRecipe(id); scrollTo(0, y); }
    else if ((page === 'meals' || page === 'meal') && !document.querySelector('dialog[open]')) { const y = scrollY; page === 'meal' ? viewMeal(id) : viewMeals(); scrollTo(0, y); }
    // the add / edit screen is never touched while she is typing
  }

  /* ----- signing in ----- */
  async function signIn() {
    const provider = new SDK.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    try { await SDK.signInWithPopup(auth, provider); }
    catch (err) {
      if (/popup-closed|cancelled-popup/.test(err.code)) return;
      alert(/popup-blocked/.test(err.code) ? 'הדפדפן חסם את חלון ההתחברות. נסי שוב, ואם מופיעה שאלה — לאשר חלונות קופצים.'
        : /network/.test(err.code) ? 'אין חיבור לאינטרנט. נסי שוב כשיש חיבור.'
        : `ההתחברות לא הצליחה (${err.code || err.message})`);
    }
  }

  /* ----- what she sees ----- */
  function status() {
    if (!known) return null;
    if (!user) return { bad: true, text: '⚠️ לא מחוברת — המתכונים לא מגובים לענן' };
    if (state === 'denied') return { bad: true, text: '⚠️ החשבון הזה לא מורשה לגיבוי' };
    if (state === 'error') return { bad: true, text: '⚠️ הגיבוי לענן לא הצליח, ננסה שוב עוד רגע' };
    if (state === 'offline') return pending ? { text: '☁️ יגובה כשיהיה אינטרנט' } : { text: '☁️ אין כרגע חיבור לענן' };
    if (!pending && (state === 'ok' || getNum('lastCloud'))) return { text: '☁️ הכול מגובה' };
    return { text: '☁️ מגבה…' };
  }
  // (until we know whether she is signed in, go by the last successful backup)
  const healthy = () => (!known || !!user) && state !== 'denied' && state !== 'error' && Date.now() - getNum('lastCloud') < 7 * DAY;

  async function paint() {
    try { pending = (await dirtyAll()).length; } catch {}
    paintHome(); paintSettings();
    if (healthy()) document.querySelector('#remind')?.remove();
  }
  function paintHome() {
    const el = document.querySelector('#cloudHome'), s = status();
    if (!el) return;
    if (!s) { el.innerHTML = ''; return; }
    el.className = s.bad ? 'remind' : 'cloud-ok';
    el.innerHTML = `<span>${s.text}</span>` + (user && state !== 'denied' ? '' : '<button class="btn" type="button">התחברות</button>');
    const b = el.querySelector('button');
    if (b) b.onclick = signIn;
  }
  function paintSettings() {
    const el = document.querySelector('#cloudPanel'), s = status();
    if (!el) return;
    el.hidden = !s;
    if (!s) return;
    const last = getNum('lastCloud');
    el.querySelector('#cloudInfo').innerHTML = `<b>גיבוי אוטומטי לענן</b><br>${s.text}` +
      (user ? `<br><span class="muted">${esc(user.email || '')}${last ? ' · גיבוי אחרון: ' + new Date(last).toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' }) : ''}</span>` : '');
    const inBtn = el.querySelector('#cloudIn'), outBtn = document.querySelector('#cloudOut'), delBtn = el.querySelector('#cloudDeleted');
    inBtn.hidden = !!user; outBtn.hidden = !user; delBtn.hidden = !user || state === 'denied';
    inBtn.onclick = signIn;
    outBtn.onclick = () => { if (confirm('להתנתק? המתכונים יישארו בטאבלט, אבל לא יגובו לענן.')) SDK.signOut(auth); };
    delBtn.onclick = showDeleted;
  }
  async function showDeleted() {
    const box = document.querySelector('#deletedList');
    box.textContent = 'טוען…';
    try {
      const snap = await SDK.getDocs(SDK.query(recCol(), SDK.where('deleted', '==', true)));
      const list = snap.docs.map(s => ({ id: s.id, d: s.data() })).filter(x => x.d.title && !recipes.some(r => r.id === x.id)).sort((a, b) => b.d.mod - a.d.mod);
      box.innerHTML = list.length ? '' : '<p class="muted">אין מתכונים שנמחקו.</p>';
      for (const { id, d } of list) {
        const row = document.createElement('div');
        row.className = 'deleted-row';
        row.innerHTML = `<span>${esc(d.title)}<br><span class="muted">נמחק ב-${new Date(d.mod).toLocaleDateString('he-IL')}</span></span><button type="button" class="btn secondary">החזרה</button>`;
        row.querySelector('button').onclick = async () => {
          const rec = fromCloud(id, d);
          await dbPut(rec); await refresh();
          row.remove();
          showToast(`✔️ "${rec.title}" חזר`);
        };
        box.append(row);
      }
    } catch { box.innerHTML = '<p class="muted">לא הצלחתי לטעון. צריך חיבור לאינטרנט.</p>'; }
  }

  /* ----- start ----- */
  (async () => {
    if (!SDK) return;
    await appReady;
    const fb = SDK.initializeApp(CONFIG);
    auth = SDK.getAuth(fb); fs = SDK.getFirestore(fb);
    let emu = false;
    try { emu = location.hostname === 'localhost' && localStorage.getItem('cloudEmulator') === '1'; } catch {}
    if (emu) {   // local tests only
      SDK.connectAuthEmulator(auth, 'http://localhost:9099', { disableWarnings: true });
      SDK.connectFirestoreEmulator(fs, 'localhost', 8181);
    }
    SDK.onAuthStateChanged(auth, u => { user = u; known = true; state = 'idle'; paint(); if (u) sync(); });
    window.addEventListener('online', () => sync());
    window.addEventListener('offline', () => { if (user) { state = 'offline'; paint(); } });
    document.addEventListener('visibilitychange', () => { sync(); });
  })().catch(err => console.error('cloud backup:', err));

  return { changed, sync, paintHome, paintSettings, healthy, status, get auth() { return auth; }, get pending() { return pending; } };
})();
