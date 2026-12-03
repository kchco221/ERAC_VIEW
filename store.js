// Shared "who stored what where" state for the audience game.
// With data/firebase-config.js filled in, everyone shares one Firestore summary document.
// Without it, the state lives in this browser only (handy for rehearsing offline).
//
// Firestore layout
//   stats/summary   { total, rooms: { <roomNum>: { count, kg, items: { <code>: n } } } }
//   deposits/<id>   { room, code, kg, at, client }   (one row per stored artifact, for the record)

const FIREBASE_VERSION = '10.14.1';
const POLL_MS = 15000; // phones refresh every 15 s; the presenter screen listens live

const empty = () => ({ total: 0, rooms: {} });

export async function createStore({ live = false, onChange }) {
  let cfg = null;
  try { cfg = (await import('./data/firebase-config.js')).default; } catch {}
  if (cfg && cfg.apiKey && cfg.projectId) {
    try { return await firebaseStore(cfg, live, onChange); }
    catch (e) { console.warn('Firebase unavailable, using local mode', e); }
  }
  return localStore(onChange);
}

function clientId() {
  try {
    let id = localStorage.getItem('eracClient');
    if (!id) { id = Math.random().toString(36).slice(2, 10); localStorage.setItem('eracClient', id); }
    return id;
  } catch { return 'anon'; }
}

// ---------- Firebase (shared) ----------
async function firebaseStore(cfg, live, onChange) {
  const base = `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}`;
  const { initializeApp } = await import(`${base}/firebase-app.js`);
  const fs = await import(`${base}/firebase-firestore.js`);
  const app = initializeApp(cfg);
  const db = fs.getFirestore(app);
  const summaryRef = fs.doc(db, 'stats', 'summary');
  let state = empty();
  const emit = (s) => { state = { ...empty(), ...s }; onChange(state); };

  if (live) {
    fs.onSnapshot(summaryRef, (snap) => emit(snap.exists() ? snap.data() : empty()));
  } else {
    const refresh = async () => {
      try { const snap = await fs.getDoc(summaryRef); emit(snap.exists() ? snap.data() : empty()); } catch (e) { console.warn(e); }
    };
    await refresh();
    setInterval(() => { if (!document.hidden) refresh(); }, POLL_MS);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  }

  return {
    mode: 'shared',
    get state() { return state; },
    async add(room, artifact) {
      const batch = fs.writeBatch(db);
      batch.set(summaryRef, {
        total: fs.increment(1),
        rooms: { [room]: { count: fs.increment(1), kg: fs.increment(artifact.weightKg), items: { [artifact.code]: fs.increment(1) } } },
      }, { merge: true });
      batch.set(fs.doc(fs.collection(db, 'deposits')), {
        room, code: artifact.code, kg: artifact.weightKg, at: fs.serverTimestamp(), client: clientId(),
      });
      await batch.commit();
      // show our own deposit at once instead of waiting for the next poll
      const r = state.rooms[room] || { count: 0, kg: 0, items: {} };
      const items = { ...r.items, [artifact.code]: (r.items?.[artifact.code] || 0) + 1 };
      emit({ total: state.total + 1, rooms: { ...state.rooms, [room]: { count: r.count + 1, kg: r.kg + artifact.weightKg, items } } });
    },
  };
}

// ---------- local (this browser only) ----------
function localStore(onChange) {
  const KEY = 'eracLocalState';
  const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) || empty(); } catch { return empty(); } };
  let state = read();
  let chan = null;
  try { chan = new BroadcastChannel('erac'); chan.onmessage = () => { state = read(); onChange(state); }; } catch {}
  queueMicrotask(() => onChange(state));
  return {
    mode: 'local',
    get state() { return state; },
    async add(room, artifact) {
      const r = state.rooms[room] || { count: 0, kg: 0, items: {} };
      r.count += 1; r.kg += artifact.weightKg; r.items[artifact.code] = (r.items[artifact.code] || 0) + 1;
      state = { total: state.total + 1, rooms: { ...state.rooms, [room]: r } };
      try { localStorage.setItem(KEY, JSON.stringify(state)); } catch {}
      chan?.postMessage('changed');
      onChange(state);
    },
  };
}
