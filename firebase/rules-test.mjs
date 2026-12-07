import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, collection, setDoc, getDoc, updateDoc, deleteDoc, runTransaction, serverTimestamp } from 'firebase/firestore';
import fs from 'node:fs';
const env = await initializeTestEnvironment({ projectId: 'erac-test', firestore: { rules: fs.readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 } });
await env.withSecurityRulesDisabled(async (c) => {
  const db = c.firestore();
  for (const [k, kg] of [['A01', 8], ['A07', 12]]) await setDoc(doc(db, 'artifacts', k), { kg });
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// same transaction as store.js add(); opts lets a test skip the client checks or forge fields
async function add1(uid, { code = 'A01', room = 'R1', name = '항아리', researcher = '김', slots = 100, kg, slot, force } = {}) {
  const db = env.authenticatedContext(uid).firestore();
  const roomRef = doc(db, 'rooms', room), devRef = doc(db, 'devices', uid), artRef = doc(db, 'artifacts', code), depRef = doc(collection(db, 'deposits'));
  return runTransaction(db, async (tx) => {
    const [r, d, a] = await Promise.all([tx.get(roomRef), tx.get(devRef), tx.get(artRef)]);
    const dv = d.exists() ? d.data() : { count: 0 };
    if (!force && dv.count >= 3) throw new Error('limit');
    const rv = r.exists() ? r.data() : { count: 0, kg: 0, items: {}, next: 0, slots };
    if (!force && rv.next >= rv.slots) throw new Error('full');
    const w = kg ?? (a.exists() ? a.data().kg : 1);
    const next = rv.next || 0;
    tx.set(roomRef, { count: rv.count + 1, kg: rv.kg + w, items: { ...rv.items, [code]: (rv.items?.[code] || 0) + 1 }, next: next + 1, slots: rv.slots ?? slots });
    tx.set(devRef, { count: dv.count + 1, last: serverTimestamp() });
    tx.set(depRef, { dev: uid, code, name, researcher, room, slot: slot ?? next, kg: w, at: serverTimestamp(), hidden: false });
    return depRef.id;
  }, { maxAttempts: 5 });
}
async function add(uid, o = {}) { for (let i = 0; ; i++) { try { return await add1(uid, o); } catch (e) { if (e?.code !== 'permission-denied' || i >= 7 || o.noRetry) throw e; await sleep(150 + Math.random() * 350 * (i + 1)); } } }
const R = [];
const t = async (name, p) => { try { await p; R.push(['OK  ', name]); } catch (e) { R.push(['FAIL', name, String(e.message).slice(0, 90)]); } };
let id1;
await t('정상 수장 (u1 1회)', assertSucceeds(add('u1').then((x) => (id1 = x))));
await t('10초 안에 다시 수장 막힘', assertFails(add('u1', { force: true })));
await t('유물 이름 21자 막힘', assertFails(add('u2', { name: '가'.repeat(21) })));
await t('연구원 이름 11자 막힘', assertFails(add('u2', { researcher: '가'.repeat(11) })));
await t('빈 이름 막힘', assertFails(add('u2', { name: '' })));
await t('무게 위조 막힘', assertFails(add('u2', { kg: 0 })));
await t('무게 +30 % 막힘', assertFails(add('u2', { kg: 10.4 })));
await t('무게 -30 % 막힘', assertFails(add('u2', { kg: 5.6 })));
await t('무게 +15 % 허용 (u3)', assertSucceeds(add('u3', { kg: 9.2 })));
await t('없는 카드 코드 막힘', assertFails(add('u2', { code: 'A09' })));
await t('선반 칸 번호 위조 막힘', assertFails(add('u2', { slot: 50 })));
await t('로그인 없이 쓰기 막힘', assertFails(setDoc(doc(env.unauthenticatedContext().firestore(), 'rooms/R1'), { count: 99 })));
await t('집계만 단독 수정 막힘', assertFails(setDoc(doc(env.authenticatedContext('u9').firestore(), 'rooms/R1'), { count: 2, kg: 16, items: {}, next: 2, slots: 100 })));
await t('읽기는 로그인 없이 가능', assertSucceeds(getDoc(doc(env.unauthenticatedContext().firestore(), 'rooms/R1'))));
await t('남의 기기 기록 읽기 막힘', assertFails(getDoc(doc(env.authenticatedContext('u2').firestore(), 'devices/u1'))));
// concurrency: room with 3 free slots, 6 phones at once
await env.withSecurityRulesDisabled(async (c) => { await setDoc(doc(c.firestore(), 'rooms/R2'), { count: 0, kg: 0, items: {}, next: 0, slots: 3 }); });
const res = await Promise.allSettled(['c1', 'c2', 'c3', 'c4', 'c5', 'c6'].map((u) => add(u, { room: 'R2', code: 'A07' })));
let r2; await env.withSecurityRulesDisabled(async (c) => { r2 = (await getDoc(doc(c.firestore(), 'rooms/R2'))).data(); });
R.push([r2.next === 3 && r2.count === 3 && res.filter((x) => x.status === 'fulfilled').length === 3 ? 'OK  ' : 'FAIL', `빈 칸 3개에 6명 동시 → 성공 ${res.filter((x) => x.status === 'fulfilled').length}명, next ${r2.next}, count ${r2.count}, kg ${r2.kg}`]);
await t('가득 찬 실에 강제 수장 막힘', assertFails(add('c7', { room: 'R2', force: true })));
// 3 per device, 10 s apart
await sleep(10500); await t('10초 뒤 2회째 성공', assertSucceeds(add('u1')));
await sleep(10500); await t('3회째 성공', assertSucceeds(add('u1')));
await sleep(10500); await t('4회째 막힘', assertFails(add('u1', { force: true })));
// admin
const adm = env.authenticatedContext('o8gfeHle91adfedTImPjSmr8pwZ2').firestore();
await t('일반 사용자 이름 가리기 막힘', assertFails(updateDoc(doc(env.authenticatedContext('u2').firestore(), 'deposits', id1), { hidden: true })));
await t('관리자 이름 가리기 가능', assertSucceeds(updateDoc(doc(adm, 'deposits', id1), { hidden: true })));
await t('관리자도 이름 자체 수정은 막힘', assertFails(updateDoc(doc(adm, 'deposits', id1), { name: '바꿈' })));
await t('일반 사용자 기록 삭제 막힘', assertFails(deleteDoc(doc(env.authenticatedContext('u1').firestore(), 'deposits', id1))));
await t('관리자 삭제(집계 되돌림 포함) 가능', assertSucceeds(runTransaction(adm, async (tx) => {
  const depRef = doc(adm, 'deposits', id1); const x = (await tx.get(depRef)).data(); const roomRef = doc(adm, 'rooms', x.room); const r = (await tx.get(roomRef)).data();
  tx.update(roomRef, { count: r.count - 1, kg: r.kg - x.kg }); tx.delete(depRef);
})));
await t('관리자 초기화(기기 기록 삭제) 가능', assertSucceeds(deleteDoc(doc(adm, 'devices', 'u1'))));
await t('관리자 무게표 쓰기 가능', assertSucceeds(setDoc(doc(adm, 'artifacts', 'A02'), { kg: 15 })));
await t('일반 사용자 무게표 쓰기 막힘', assertFails(setDoc(doc(env.authenticatedContext('u2').firestore(), 'artifacts', 'A02'), { kg: 0 })));
console.log(R.map((r) => r.join(' ')).join('\n'));
await env.cleanup(); process.exit(0);
