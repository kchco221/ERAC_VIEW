// Shared "who stored what where" state for the audience experience.
// With data/firebase-config.js filled in, every phone and the presenter screen share Firestore (live).
// Without it, the same rules run inside this browser only (practice mode, labelled "이 기기만").
//
// Firestore layout
//   rooms/<roomNum>     { count, kg, items: { <code>: n }, next, slots }   next = next shelf slot index
//   deposits/<autoId>   { dev, code, name, researcher, room, slot, kg, at, hidden }
//   devices/<uid>       { count, last }                                    max 3 deposits, 10 s apart
//   artifacts/<code>    { kg }                                             weight the server trusts
//
// A deposit is ONE transaction: device limit → free slot → slot number → write room, deposit, device together.

export const LIMITS = { perDevice: 3, gapMs: 10000, nameMax: 20, researcherMax: 10 };
const FIREBASE_VERSION = '10.14.1';

// every stored piece weighs a little different: base weight ±20 %, 0.1 kg steps (the rules accept ±25 %)
export const jitterKg = (base) => Math.max(0.1, Math.round(base * (0.8 + Math.random() * 0.4) * 10) / 10);
export class StoreError extends Error {
  constructor(code, message) { super(message || code); this.code = code; }
}

const empty = () => ({ total: 0, rooms: {}, deposits: [] });

export async function createStore({ onChange }) {
  let cfg = null;
  try { cfg = (await import('./data/firebase-config.js')).default; } catch {}
  if (cfg && cfg.apiKey && cfg.projectId) {
    try { return await firebaseStore(cfg, onChange); }
    catch (e) { console.warn('Firebase unavailable, using practice mode', e); }
  }
  return localStore(onChange);
}

// rooms + deposits → the state the viewer draws
function compose(roomDocs, deposits) {
  const rooms = {};
  for (const [num, r] of Object.entries(roomDocs)) rooms[num] = { count: r.count || 0, kg: r.kg || 0, items: { ...(r.items || {}) }, next: r.next || 0 };
  const total = Object.values(rooms).reduce((t, r) => t + r.count, 0);
  return { total, rooms, deposits: deposits.slice().sort((a, b) => a.at - b.at) };
}

function checkDevice(mine, now) {
  if (mine.length >= LIMITS.perDevice) throw new StoreError('limit', '수장 기회를 모두 썼어요');
  const last = Math.max(0, ...mine.map((d) => d.at || 0));
  if (now - last < LIMITS.gapMs) throw new StoreError('tooFast', `${Math.ceil((LIMITS.gapMs - (now - last)) / 1000)}초 뒤에 다시 눌러 주세요`);
}

// ---------- Firebase (shared) ----------
async function firebaseStore(cfg, onChange) {
  const base = `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}`;
  const { initializeApp } = await import(`${base}/firebase-app.js`);
  const fa = await import(`${base}/firebase-auth.js`);
  const fs = await import(`${base}/firebase-firestore.js`);
  const app = initializeApp(cfg);
  const auth = fa.getAuth(app);
  const db = fs.getFirestore(app);
  const cred = await Promise.race([
    fa.signInAnonymously(auth),
    new Promise((_, no) => setTimeout(() => no(new Error('auth timeout')), 25000)),
  ]);
  const uid = cred.user.uid;

  let roomDocs = {}, deps = [], state = empty(), ready = 0;
  // one deposit changes rooms and deposits together: their two snapshots arrive a moment apart, so redraw once for both
  let emitTimer = 0;
  const emitNow = () => { emitTimer = 0; state = compose(roomDocs, deps); if (ready >= 2) onChange(state); };
  const emit = () => { if (ready < 2) return emitNow(); if (!emitTimer) emitTimer = setTimeout(emitNow, 60); };
  await new Promise((resolve, reject) => {
    const done = () => { if (++ready === 2) { emitNow(); resolve(); } };
    let a = false, b = false;
    fs.onSnapshot(fs.collection(db, 'rooms'), (snap) => {
      roomDocs = {}; snap.forEach((d) => { roomDocs[d.id] = d.data(); });
      if (!a) { a = true; done(); } else emit();
    }, reject);
    fs.onSnapshot(fs.query(fs.collection(db, 'deposits'), fs.orderBy('at'), fs.limit(3000)), (snap) => {
      deps = []; snap.forEach((d) => { const x = d.data(); deps.push({ ...x, id: d.id, at: x.at?.toMillis?.() ?? Date.now() }); });
      if (!b) { b = true; done(); } else emit();
    }, reject);
    setTimeout(() => reject(new Error('snapshot timeout')), 25000); // 12/10: 10 s was too short on a busy presenter PC
  });

  const withTimeout = (p, ms = 10000) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new StoreError('offline', '연결이 끊겼어요')), ms))]);

  const store = {
    mode: 'shared', uid,
    get state() { return state; },
    mine() { return state.deposits.filter((d) => d.dev === uid); },
    async add({ room, artifact, name, researcher, slots }) {
      if (!navigator.onLine) throw new StoreError('offline', '연결이 끊겼어요');
      checkDevice(store.mine(), Date.now());
      const roomRef = fs.doc(db, 'rooms', room), devRef = fs.doc(db, 'devices', uid), artRef = fs.doc(db, 'artifacts', artifact.code);
      const depRef = fs.doc(fs.collection(db, 'deposits'));
      // several phones storing into the same room at once: the slower one's stale write is refused by the rules
      // (count / next must be exactly +1) — read again and retry, the client checks above still stop real refusals
      const attempt = () => fs.runTransaction(db, async (tx) => {
        const [r, d, a] = await Promise.all([tx.get(roomRef), tx.get(devRef), tx.get(artRef)]);
        const dv = d.exists() ? d.data() : { count: 0 };
        if (dv.count >= LIMITS.perDevice) throw new StoreError('limit', '수장 기회를 모두 썼어요');
        if (dv.last && Date.now() - dv.last.toMillis() < LIMITS.gapMs) throw new StoreError('tooFast', '잠시 후 다시 눌러 주세요');
        if (!a.exists()) throw new StoreError('notReady', '유물 무게표가 아직 없어요');
        const rv = r.exists() ? r.data() : { count: 0, kg: 0, items: {}, next: 0, slots };
        const cap = rv.slots ?? slots;
        if ((rv.next || 0) >= cap) throw new StoreError('full', '방금 선반이 가득 찼어요');
        const kg = jitterKg(a.exists() ? a.data().kg : artifact.weightKg);
        const next = rv.next || 0;
        tx.set(roomRef, { count: (rv.count || 0) + 1, kg: (rv.kg || 0) + kg, items: { ...(rv.items || {}), [artifact.code]: (rv.items?.[artifact.code] || 0) + 1 }, next: next + 1, slots: cap });
        tx.set(devRef, { count: dv.count + 1, last: fs.serverTimestamp() });
        tx.set(depRef, { dev: uid, code: artifact.code, name, researcher, room, slot: next, kg, at: fs.serverTimestamp(), hidden: false });
        return { slot: next, kg };
      }, { maxAttempts: 8 });
      const retrying = async () => {
        for (let i = 0; ; i++) {
          try { return await attempt(); }
          catch (e) {
            if (e instanceof StoreError || e?.code !== 'permission-denied' || i >= 14) throw e;
            await new Promise((r) => setTimeout(r, 150 + Math.random() * 350 * Math.min(i + 1, 6)));
          }
        }
      };
      // 40 phones into a few rooms at once (12/7 test): saves queue up and retry, so give them time.
      // If it still has no answer the save may yet land, so say "not confirmed" rather than "failed".
      const { slot, kg } = await Promise.race([retrying(), new Promise((_, no) => setTimeout(() => no(new StoreError('unsure', '저장을 확인하지 못했어요')), 60000))]);
      return { id: depRef.id, room, code: artifact.code, name, researcher, slot, kg, at: Date.now(), dev: uid };
    },
    // ---- admin (signed in with the admin e-mail account) ----
    async adminLogin(email, password) { await fa.signInWithEmailAndPassword(auth, email, password); },
    adminEmail() { const u = auth.currentUser; return u && !u.isAnonymous ? (u.email || '관리자') : ''; },
    async hide(id, hidden) { await fs.updateDoc(fs.doc(db, 'deposits', id), { hidden }); },
    async remove(id) {
      await fs.runTransaction(db, async (tx) => {
        const depRef = fs.doc(db, 'deposits', id);
        const d = await tx.get(depRef);
        if (!d.exists()) return;
        const x = d.data(), roomRef = fs.doc(db, 'rooms', x.room);
        const r = (await tx.get(roomRef)).data() || {};
        const items = { ...(r.items || {}) }; items[x.code] = Math.max(0, (items[x.code] || 1) - 1);
        tx.update(roomRef, { count: Math.max(0, (r.count || 1) - 1), kg: Math.max(0, (r.kg || 0) - (x.kg || 0)), items });
        tx.delete(depRef);
      });
    },
    async reset() {
      for (const col of ['deposits', 'rooms', 'devices']) {
        const snap = await fs.getDocs(fs.collection(db, col));
        let batch = fs.writeBatch(db), n = 0;
        for (const d of snap.docs) { batch.delete(d.ref); if (++n % 450 === 0) { await batch.commit(); batch = fs.writeBatch(db); } }
        await batch.commit();
      }
    },
    async seedArtifacts(list) {
      const batch = fs.writeBatch(db);
      for (const a of list) batch.set(fs.doc(db, 'artifacts', a.code), { kg: a.weightKg });
      await batch.commit();
    },
  };
  return store;
}

// ---------- practice mode (this browser only) ----------
function localStore(onChange) {
  const KEY = 'eracLocal2';
  let uid = 'local';
  try { uid = localStorage.getItem('eracDev') || Math.random().toString(36).slice(2, 10); localStorage.setItem('eracDev', uid); } catch {}
  const read = () => { try { const s = JSON.parse(localStorage.getItem(KEY)); return s && s.deposits ? s : empty(); } catch { return empty(); } };
  let state = read();
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch {} chan?.postMessage('changed'); onChange(state); };
  let chan = null;
  try { chan = new BroadcastChannel('erac2'); chan.onmessage = () => { state = read(); onChange(state); }; } catch {}
  queueMicrotask(() => onChange(state));
  const recount = () => { state.total = Object.values(state.rooms).reduce((t, r) => t + r.count, 0); };
  const store = {
    mode: 'local', uid,
    get state() { return state; },
    mine() { return state.deposits.filter((d) => d.dev === uid); },
    async add({ room, artifact, name, researcher, slots }) {
      checkDevice(store.mine(), Date.now());
      const r = state.rooms[room] || { count: 0, kg: 0, items: {}, next: 0 };
      if (r.next >= slots) throw new StoreError('full', '선반이 가득 찼어요');
      const dep = { id: 'L' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), dev: uid, code: artifact.code, name, researcher, room, slot: r.next, kg: jitterKg(artifact.weightKg), at: Date.now(), hidden: false };
      r.count += 1; r.kg += dep.kg; r.items[artifact.code] = (r.items[artifact.code] || 0) + 1; r.next += 1;
      state = { ...state, rooms: { ...state.rooms, [room]: r }, deposits: [...state.deposits, dep] };
      recount(); save();
      return dep;
    },
    async adminLogin() {},
    adminEmail() { return '이 기기'; },
    async hide(id, hidden) { state.deposits = state.deposits.map((d) => (d.id === id ? { ...d, hidden } : d)); save(); },
    async remove(id) {
      const d = state.deposits.find((x) => x.id === id); if (!d) return;
      const r = state.rooms[d.room];
      if (r) { r.count = Math.max(0, r.count - 1); r.kg = Math.max(0, r.kg - d.kg); r.items[d.code] = Math.max(0, (r.items[d.code] || 1) - 1); }
      state.deposits = state.deposits.filter((x) => x.id !== id);
      recount(); save();
    },
    async reset() { state = empty(); save(); },
    async seedArtifacts() {},
  };
  return store;
}
