import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import * as WebIFC from './vendor/web-ifc-api.js';
import { createStore } from './store.js';

const MODEL_URL = 'model/building.ifc';
const DATA_URL = 'data/rooms.json';
const STRUCT_URL = 'data/structure.json';
const LOADING_URL = 'data/loading.json';
const ARTIFACTS_URL = 'data/artifacts.json';
const params = new URLSearchParams(location.search);
const SCREEN = params.has('screen'); // presenter view for the projector: live board, exploded floors
const ENV = { general: '일반수장고', dry: '저습 특수수장고' };
const ENV_WHY = { general: '토기·석기·기와·도자기는 온습도가 안정된 일반수장고에 보관해요', dry: '금속·유리 유물은 녹과 부식을 막으려고 습도를 낮춘 수장고에 보관해요' };

const $ = (id) => document.getElementById(id);
const setMsg = (t) => { $('loadMsg').textContent = t; };

// ---------- three.js scene ----------
const host = $('viewer');
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(host.clientWidth, host.clientHeight);
host.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, host.clientWidth / host.clientHeight, 0.1, 2000);
scene.add(new THREE.HemisphereLight(0xffffff, 0xb8c2cc, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.4);
sun.position.set(30, 60, 20);
scene.add(sun);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.49;
controls.screenSpacePanning = true;

// On phones the info card covers the bottom of the screen: render the model higher up so the room stays visible.
function shiftView() {
  const w = host.clientWidth, h = host.clientHeight;
  const card = document.getElementById('card');
  const covered = card && !card.hidden && w < 820 ? card.offsetHeight : 0;
  if (covered) camera.setViewOffset(w, h, 0, Math.min(covered * 0.5, h * 0.22), w, h);
  else camera.clearViewOffset();
}
function resize() {
  shiftView();
  camera.aspect = host.clientWidth / host.clientHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(host.clientWidth, host.clientHeight);
}
window.addEventListener('resize', resize);
renderer.setAnimationLoop(() => { controls.update(); if (flashes.size) runFlashes(); renderer.render(scene, camera); });

// ---------- materials ----------
const M = {
  wallExt: new THREE.MeshLambertMaterial({ color: 0xc9d1da }),
  wallInt: new THREE.MeshLambertMaterial({ color: 0xe6eaef }),
  slab: new THREE.MeshLambertMaterial({ color: 0xf2efe8 }),
  roof: new THREE.MeshLambertMaterial({ color: 0xaeb8c3 }),
  other: new THREE.MeshLambertMaterial({ color: 0xd5dbe2 }),
};
const spaceIdle = () => new THREE.MeshBasicMaterial({ color: 0x1b5fc1, transparent: true, opacity: 0.05, depthWrite: false });

// IFC strings such as \X2\C77CBC18\X0\ -> Korean text
function decodeIfc(s) {
  if (typeof s !== 'string') return s ?? '';
  return s.replace(/\\X2\\([0-9A-F]+)\\X0\\/gi, (_, hex) =>
    hex.match(/.{4}/g).map((h) => String.fromCharCode(parseInt(h, 16))).join(''));
}
const val = (v) => (v && typeof v === 'object' && 'value' in v ? v.value : v);

// ---------- state ----------
const storeys = [];             // {id, name, elevation, group}
const elementStorey = new Map(); // expressID -> storey id
const spaces = new Map();        // expressID -> {num, name, storeyId, mesh, edge}
let rooms = {};
let structure = null; // slab load-capacity results (Robot Structural Analysis)
let loading = { unitKg: {}, defaultKg: 4, rack_kPa: 0 }; // assumed artifact weights + rack load
let selected = null;
let heatOn = false;
let currentFloor = 'all';
let artifacts = [];               // the cards handed to the audience (data/artifacts.json)
let store = null;                 // shared deposit counter (Firebase) or local fallback
let live = { total: 0, rooms: {} }; // audience deposits: rooms[num] = {count, kg, items:{code:n}}
let picking = null;               // artifact being placed, while the user chooses a vault
let cardMode = 'room';            // what #card shows: 'room' info or 'confirm' deposit
let exploded = false;             // floors pulled apart (presenter screen)
const flashes = new Map();        // eid -> start time, green pulse after a deposit
const mine = (() => { try { return JSON.parse(localStorage.getItem('eracMine')) || {}; } catch { return {}; } })(); // code -> room stored from this phone

// ---------- load ----------
async function load() {
  const ifc = new WebIFC.IfcAPI();
  ifc.SetWasmPath(new URL('./vendor/', location.href).href, true);
  await ifc.Init();

  setMsg('BIM 모델(IFC) 내려받는 중…');
  const [buf, data] = await Promise.all([
    fetch(MODEL_URL).then((r) => { if (!r.ok) throw new Error('IFC 파일을 찾을 수 없어요'); return r.arrayBuffer(); }),
    fetch(DATA_URL).then((r) => r.json()).catch(() => ({})),
    fetch(STRUCT_URL).then((r) => r.json()).then((j) => { structure = j; }).catch(() => {}),
    fetch(LOADING_URL).then((r) => r.json()).then((j) => { loading = { ...loading, ...j }; }).catch(() => {}),
    fetch(ARTIFACTS_URL).then((r) => r.json()).then((j) => { artifacts = j.items || []; }).catch(() => {}),
  ]);
  rooms = data;

  setMsg('3D 형상 만드는 중…');
  const model = ifc.OpenModel(new Uint8Array(buf), { COORDINATE_TO_ORIGIN: true });

  // storeys
  for (const id of ids(ifc.GetLineIDsWithType(model, WebIFC.IFCBUILDINGSTOREY))) {
    const s = ifc.GetLine(model, id);
    storeys.push({ id, name: decodeIfc(val(s.Name)) || `층 ${storeys.length + 1}`, elevation: Number(val(s.Elevation)) || 0, group: new THREE.Group() });
  }
  storeys.sort((a, b) => a.elevation - b.elevation);
  const storeyIds = new Set(storeys.map((s) => s.id));

  // element -> storey (contained elements + aggregated spaces)
  for (const id of ids(ifc.GetLineIDsWithType(model, WebIFC.IFCRELCONTAINEDINSPATIALSTRUCTURE))) {
    const r = ifc.GetLine(model, id);
    const st = val(r.RelatingStructure);
    if (!storeyIds.has(st)) continue;
    for (const e of r.RelatedElements || []) elementStorey.set(val(e), st);
  }
  for (const id of ids(ifc.GetLineIDsWithType(model, WebIFC.IFCRELAGGREGATES))) {
    const r = ifc.GetLine(model, id);
    const parent = val(r.RelatingObject);
    if (!storeyIds.has(parent)) continue;
    for (const e of r.RelatedObjects || []) elementStorey.set(val(e), parent);
  }
  const root = new THREE.Group();
  for (const s of storeys) root.add(s.group);
  const loose = new THREE.Group();
  root.add(loose);
  scene.add(root);

  const spaceType = WebIFC.IFCSPACE;
  const seen = new Set();
  const addMesh = (mesh) => {
    const eid = mesh.expressID;
    if (seen.has(eid)) return;
    seen.add(eid);
    const type = ifc.GetLineType(model, eid);
    const geos = [];
    const pg = mesh.geometries;
    for (let i = 0; i < pg.size(); i++) {
      const p = pg.get(i);
      const g = ifc.GetGeometry(model, p.geometryExpressID);
      const v = ifc.GetVertexArray(g.GetVertexData(), g.GetVertexDataSize());
      const idx = ifc.GetIndexArray(g.GetIndexData(), g.GetIndexDataSize());
      const pos = new Float32Array(v.length / 2), nor = new Float32Array(v.length / 2);
      for (let k = 0, j = 0; k < v.length; k += 6, j += 3) {
        pos[j] = v[k]; pos[j + 1] = v[k + 1]; pos[j + 2] = v[k + 2];
        nor[j] = v[k + 3]; nor[j + 1] = v[k + 4]; nor[j + 2] = v[k + 5];
      }
      const bg = new THREE.BufferGeometry();
      bg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      bg.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      bg.setIndex(new THREE.BufferAttribute(idx, 1));
      bg.applyMatrix4(new THREE.Matrix4().fromArray(p.flatTransformation));
      geos.push({ bg, color: p.color });
      g.delete();
    }
    const stId = elementStorey.get(eid);
    const parent = storeys.find((s) => s.id === stId)?.group || loose;
    for (const { bg, color } of geos) {
      let mat;
      if (type === spaceType) mat = spaceIdle();
      else if (type === WebIFC.IFCWALL || type === WebIFC.IFCWALLSTANDARDCASE) {
        const line = ifc.GetLine(model, eid);
        mat = /외벽|ext/i.test(decodeIfc(val(line.Name))) ? M.wallExt : M.wallInt;
      } else if (type === WebIFC.IFCSLAB) mat = M.slab;
      else if (type === WebIFC.IFCROOF) mat = M.roof;
      else if (type === WebIFC.IFCWINDOW) mat = new THREE.MeshLambertMaterial({ color: 0x9fb8d0, transparent: true, opacity: 0.6 });
      else mat = color && color.w < 1
        ? new THREE.MeshLambertMaterial({ color: new THREE.Color(color.x, color.y, color.z), transparent: true, opacity: color.w })
        : M.other;
      const obj = new THREE.Mesh(bg, mat);
      obj.userData.eid = eid;
      obj.userData.type = type;
      if (type === spaceType) {
        const line = ifc.GetLine(model, eid);
        const num = decodeIfc(val(line.Name));
        const name = decodeIfc(val(line.LongName)) || num;
        obj.renderOrder = 2;
        const edge = new THREE.LineSegments(new THREE.EdgesGeometry(bg), new THREE.LineBasicMaterial({ color: 0x1b5fc1 }));
        edge.visible = false;
        obj.add(edge);
        spaces.set(eid, { num, name, storeyId: stId, mesh: obj, edge, area: floorArea(bg) });
        obj.add(makeLabel(num, name, bg));
      }
      parent.add(obj);
    }
  };
  ifc.StreamAllMeshes(model, addMesh);
  ifc.StreamAllMeshesWithTypes(model, [spaceType], addMesh);

  // web-ifc already returns Y-up. On the presenter screen, pull the floors apart so every vault is visible.
  if (SCREEN) explode(root);
  fitCamera(root);
  buildFloorButtons();
  ifc.CloseModel(model);

  setMsg('참여 현황 연결 중…');
  store = await createStore({ live: SCREEN, onChange: onLive });
  liveTag();
  $('loading').hidden = true;
  if (SCREEN) return startScreen();

  const deep = artifactByCode(params.get('a')); // card QR opened with the phone's own camera app
  let seenGuide = false;
  try { seenGuide = localStorage.getItem('guideSeen') === '1'; } catch {}
  if (deep) {
    history.replaceState(null, '', location.pathname);
    try { localStorage.setItem('guideSeen', '1'); } catch {}
    openArtifact(deep);
  } else if (!seenGuide) $('guide').hidden = false;
}

function explode(root) {
  const box = new THREE.Box3().setFromObject(root);
  const gap = Math.max(4, box.getSize(new THREE.Vector3()).y / Math.max(storeys.length, 1)) * 1.6;
  storeys.forEach((s, i) => { s.group.position.y = i * gap; });
  exploded = true;
}

// floor area of an IfcSpace = summed area of its downward-facing triangles (m²)
function floorArea(geo) {
  const p = geo.attributes.position, idx = geo.index;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  let sum = 0;
  for (let i = 0; i < idx.count; i += 3) {
    a.fromBufferAttribute(p, idx.getX(i)); b.fromBufferAttribute(p, idx.getX(i + 1)); c.fromBufferAttribute(p, idx.getX(i + 2));
    const n = b.clone().sub(a).cross(c.clone().sub(a));
    const len = n.length();
    if (len > 0 && n.y / len < -0.9) sum += len / 2;
  }
  return sum;
}

// room-number tag floating just above each IfcSpace
function makeLabel(num, name, geo) {
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d');
  const font = '700 44px -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif';
  ctx.font = font;
  const text = window.innerWidth < 820 ? num : `${num} ${name}`;
  c.width = Math.ceil(ctx.measureText(text).width) + 40; c.height = 72;
  ctx.font = font;
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.beginPath(); ctx.roundRect(0, 0, c.width, c.height, 36); ctx.fill();
  ctx.fillStyle = '#1d2530'; ctx.textBaseline = 'middle'; ctx.fillText(text, 20, 38);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, sizeAttenuation: false }));
  geo.computeBoundingBox();
  const b = geo.boundingBox, ctr = b.getCenter(new THREE.Vector3());
  const h = 0.034; // fraction of screen height, same size at any zoom
  sp.scale.set(h * c.width / c.height, h, 1);
  sp.position.set(ctr.x, b.max.y + 0.3, ctr.z);
  sp.renderOrder = 10;
  sp.userData.label = true;
  return sp;
}

function* ids(vec) { for (let i = 0; i < vec.size(); i++) yield vec.get(i); }

function fitCamera(obj) {
  const box = new THREE.Box3().setFromObject(obj);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const r = size.length() / 2;
  const vHalf = (camera.fov * Math.PI) / 360;
  const hHalf = Math.atan(Math.tan(vHalf) * camera.aspect);
  const dist = (r / Math.tan(Math.min(vHalf, hHalf))) * 1.12;
  camera.position.copy(center).add(new THREE.Vector3(1, 0.9, 1.15).normalize().multiplyScalar(dist));
  camera.near = dist / 100; camera.far = dist * 10; camera.updateProjectionMatrix();
  controls.target.copy(center);
  controls.minDistance = r * 0.3;
  controls.maxDistance = dist * 2.5;
  controls.update();
}

// ---------- floors ----------
function buildFloorButtons() {
  const nav = $('floors');
  const mk = (key, label) => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = label; b.dataset.key = key;
    b.addEventListener('click', () => showFloor(key));
    nav.appendChild(b);
  };
  [...storeys].reverse().forEach((s) => mk(String(s.id), s.name));
  mk('all', '전체');
  showFloor('all');
}

function showFloor(key) {
  currentFloor = key;
  const idx = storeys.findIndex((s) => String(s.id) === key);
  storeys.forEach((s, i) => {
    s.group.visible = key === 'all' || i <= idx;
    // hide the slab/roof of the selected floor's ceiling: show only up to the chosen floor
    s.group.traverse((o) => {
      if (o.isSprite) { o.visible = key !== 'all' || exploded; return; }
      if (!o.isMesh) return;
      if (o.userData.type === WebIFC.IFCROOF) o.visible = key === 'all' && !exploded;
      if (key !== 'all' && i < idx && o.userData.type === WebIFC.IFCSPACE) o.visible = false;
      else if (o.userData.type === WebIFC.IFCSPACE) o.visible = true;
    });
  });
  document.querySelectorAll('#floors button').forEach((b) => b.classList.toggle('on', b.dataset.key === key));
  const s = storeys[idx];
  if (!SCREEN) $('subtitle').textContent = s ? `${s.name} · ${heatOn ? '유물 보관량' : '실을 터치해 보세요'}` : 'BIM 기반 3D 건물 지도';
  if (selected && !isSpaceVisible(selected)) closeCard();
}

function isVisible(o) {
  while (o) { if (!o.visible) return false; o = o.parent; }
  return true;
}
const isSpaceVisible = (eid) => isVisible(spaces.get(eid)?.mesh);

// ---------- heatmap ----------
const heatColor = (t) => {
  const a = new THREE.Color(0xfff1c9), b = new THREE.Color(0xf4a259), c = new THREE.Color(0xc8442b);
  return t < 0.5 ? a.lerp(b, t / 0.5) : b.lerp(c, (t - 0.5) / 0.5);
};
const roomCount = (num) => (rooms[num]?.count || 0) + (live.rooms[num]?.count || 0);
const isStorage = (num) => !!rooms[num]?.storage;
function ratio(num) {
  const d = rooms[num], n = roomCount(num);
  if (!n) return null;
  return d?.capacity ? Math.min(n / d.capacity, 1) : 1;
}
function paintSpaces() {
  for (const [eid, s] of spaces) {
    const m = s.mesh.material;
    const isSel = eid === selected;
    if (picking) {
      // choosing a vault: storage rooms light up (green = recommended environment), the rest fade out
      if (!isStorage(s.num)) { m.color.set(0x9aa5b1); m.opacity = 0.08; }
      else { m.color.set(rooms[s.num].env === picking.env ? 0x22a35a : 0x1b5fc1); m.opacity = isSel ? 0.85 : 0.45; }
    } else if (heatOn) {
      const r = ratio(s.num);
      const dim = selected && !isSel;
      if (r === null) { m.color.set(0xb8c2cc); m.opacity = isSel ? 0.55 : dim ? 0.2 : 0.35; }
      else { m.color.copy(heatColor(r)); m.opacity = isSel ? 1 : dim ? 0.4 : 0.8; }
    } else {
      m.color.set(0x1b5fc1);
      m.opacity = isSel ? 0.35 : 0.05;
    }
    s.edge.visible = isSel;
  }
}
$('heatBtn').addEventListener('click', () => {
  heatOn = !heatOn;
  $('heatBtn').setAttribute('aria-pressed', String(heatOn));
  $('heatLabel').textContent = heatOn ? '보관량 끄기' : '유물 보관량 보기';
  $('legend').hidden = !heatOn;
  if (heatOn && currentFloor === 'all' && storeys.length) showFloor(String(storeys[0].id));
  else showFloor(currentFloor);
  paintSpaces();
});

// ---------- picking ----------
const ray = new THREE.Raycaster();
let down = null;
renderer.domElement.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!down) return;
  const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
  const quick = performance.now() - down.t < 400;
  down = null;
  if (moved > 8 || !quick) return;
  const rect = renderer.domElement.getBoundingClientRect();
  const p = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
  ray.setFromCamera(p, camera);
  // first visible thing under the finger; a room only counts if nothing (roof, wall) is in front of it
  const hit = ray.intersectObjects(scene.children, true).find((h) => h.object.isMesh && isVisible(h.object));
  const eid = hit && hit.object.userData.type === WebIFC.IFCSPACE ? hit.object.userData.eid : null;
  if (picking) {
    if (eid && isStorage(spaces.get(eid).num)) openConfirm(eid);
    else if (eid) toast('수장고가 아닌 실이에요. 색이 칠해진 수장고를 골라주세요');
    return;
  }
  if (eid) selectSpace(eid);
  else if (!hit) closeCard();
});

function selectSpace(eid) {
  selected = eid;
  cardMode = 'room';
  paintSpaces();
  const s = spaces.get(eid);
  const st = storeys.find((x) => x.id === s.storeyId);
  const base = rooms[s.num] || {};
  const lv = live.rooms[s.num];
  const d = { ...base, count: roomCount(s.num) };
  $('cTag').textContent = isStorage(s.num) ? `수장고 · ${ENV[base.env] || ''}` : '선택한 실 · IfcSpace';
  $('cNote').textContent = '※ 프로토타입 · 기존 유물 수치는 가상 값입니다';
  $('cName').textContent = `${s.num} ${s.name}`;
  $('cFloor').textContent = st ? `${st.name} · IFC 실 번호 ${s.num}` : `IFC 실 번호 ${s.num}`;
  const body = $('cBody');
  body.replaceChildren();
  if (!d.count) {
    const p = document.createElement('div');
    p.className = 'empty';
    p.textContent = '이 실에는 보관 중인 유물이 없어요.';
    body.appendChild(p);
  } else {
    const grid = document.createElement('div');
    grid.className = 'grid';
    const box = (label, value, cls) => {
      const b = document.createElement('div'); b.className = 'box';
      const l = document.createElement('div'); l.className = 'l'; l.textContent = label;
      const v = document.createElement('div'); v.className = cls; v.textContent = value;
      b.append(l, v); grid.appendChild(b);
    };
    box('보관 유물', `${d.count.toLocaleString('ko-KR')}점`, 'n');
    box('수장률', d.capacity ? `${Math.round((d.count / d.capacity) * 100)}%` : '-', 'n');
    if (isStorage(s.num)) box('오늘 청중이 수장', `${(lv?.count || 0).toLocaleString('ko-KR')}점`, 'n');
    if (d.temp != null) box('온도', `${d.temp} °C`, 'v');
    if (d.humidity != null) box('습도', `${d.humidity} %`, 'v');
    body.appendChild(grid);
    if (d.items?.length) {
      const chips = document.createElement('div'); chips.className = 'chips';
      for (const [n, c] of d.items) { const sp = document.createElement('span'); sp.textContent = `${n} ${c.toLocaleString('ko-KR')}`; chips.appendChild(sp); }
      for (const [code, c] of Object.entries(lv?.items || {})) {
        const a = artifactByCode(code); if (!a) continue;
        const sp = document.createElement('span'); sp.className = 'new'; sp.textContent = `${a.icon} ${a.name} ${c}`; chips.appendChild(sp);
      }
      body.appendChild(chips);
    }
  }
  // storage rooms with a structural result get two tabs: 유물 / 구조 — keeps the card short on phones
  if (d.zone && structure?.zones?.[d.zone]) {
    const artifactPart = document.createElement('div');
    artifactPart.append(...body.childNodes);
    const structPart = structureSection(d.zone, s, d);
    structPart.hidden = true;
    const tabs = document.createElement('div');
    tabs.className = 'tabs';
    const mkTab = (label, show, on) => {
      const t = document.createElement('button');
      t.type = 'button'; t.textContent = label; if (on) t.classList.add('on');
      t.addEventListener('click', () => {
        tabs.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === t));
        artifactPart.hidden = show !== artifactPart; structPart.hidden = show !== structPart;
        shiftView();
      });
      tabs.appendChild(t);
    };
    mkTab('유물 보관', artifactPart, true);
    mkTab('적재 하중', structPart, false);
    body.append(tabs, artifactPart, structPart);
  }
  $('card').hidden = false;
  document.body.classList.add('card-open');
  shiftView();
}
// "적재 하중" block: the slab's max allowable load is the ceiling; how much of it the artifacts use, and what is left
function structureSection(zoneKey, s, d) {
  const z = structure.zones[zoneKey];
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const fmt = (n, k = 1) => n.toLocaleString('ko-KR', { maximumFractionDigits: k, minimumFractionDigits: k });
  const A = s.area;
  const items = d.items || [];
  const L = roomLoad(s.num, A);
  const artKg = L.baseKg + L.liveKg;
  const rackT = (loading.rack_kPa * A) / 9.81;          // kN -> t
  const usedT = rackT + artKg / 1000;
  const main = items[0];
  const mainKg = main ? (loading.unitKg[main[0]] ?? loading.defaultKg) : loading.defaultKg;

  const sec = el('div', 'struct');
  const gaugeBox = el('div', 'gauge-box');
  const rhoRow = el('div', 'rho-row');
  rhoRow.appendChild(el('span', 'rl', '슬래브 철근비 ρ'));
  const chips = el('div', 'rho-chips');
  rhoRow.appendChild(chips);
  sec.append(gaugeBox, rhoRow);
  sec.appendChild(el('div', 'note', `구역 ${zoneKey} · 수용하중: Robot 해석 · 면적: IFC 실 형상 · 유물 무게·선반 하중은 가정값${L.temp ? ` · 이 구역 최종 철근비 미정, 기존 적재를 받는 최소값 ${L.rho}%로 표시` : ''}`));

  const draw = (i) => {
    chips.querySelectorAll('button').forEach((b, j) => b.classList.toggle('on', j === i));
    const q = z.q_kPa[i];
    const capT = (q * A) / 9.81;
    const ratio = capT > 0 ? usedT / capT : Infinity;
    const state = ratio >= 1 ? 'over' : ratio >= 0.8 ? 'warn' : 'ok';
    gaugeBox.replaceChildren();
    const top = el('div', 'g-top');
    top.appendChild(el('div', 'g-pct ' + state, capT > 0 ? `${Math.round(ratio * 100)}%` : '적재 불가'));
    top.appendChild(el('div', 'g-cap', capT > 0 ? `최대 ${fmt(capT)} t 중 ${fmt(usedT)} t 사용` : `이 철근비로는 바닥이 하중을 받을 수 없어요`));
    gaugeBox.appendChild(top);
    const bar = el('div', 'g-bar');
    const fill = el('i', state);
    fill.style.width = `${Math.min(ratio, 1) * 100}%`;
    bar.appendChild(fill);
    gaugeBox.appendChild(bar);
    const rows = el('div', 'g-rows');
    const row = (k, v, cls) => { const r = el('div', 'g-row ' + (cls || '')); r.append(el('span', null, k), el('b', null, v)); rows.appendChild(r); };
    row('바닥 최대 수용하중', `${fmt(q)} kPa × ${fmt(A, 0)} m²`);
    row('선반·설비 하중', `${fmt(rackT)} t`);
    row('유물 하중', `${fmt(artKg / 1000)} t`);
    if (capT > usedT) {
      const leftT = capT - usedT;
      row('추가 적재 가능', `${fmt(leftT)} t${main ? ` ≈ ${main[0]} ${Math.floor((leftT * 1000) / mainKg).toLocaleString('ko-KR')}점` : ''}`, 'good');
    } else {
      row('초과 하중', `${fmt(usedT - capT)} t → 철근비를 올리거나 적재를 줄여야 해요`, 'bad');
    }
    gaugeBox.appendChild(rows);
  };
  const ai = structure.rho.indexOf(L.rho);
  structure.rho.forEach((r, i) => {
    const b = el('button', null, `${r.toFixed(r < 1 ? 2 : 1)}%`);
    b.type = 'button';
    if (i === ai && z.rho_applied != null) b.title = '설계 적용 철근비';
    b.addEventListener('click', () => draw(i));
    chips.appendChild(b);
  });
  draw(ai >= 0 ? ai : 1);
  return sec;
}

function closeCard() {
  selected = null;
  cardMode = 'room';
  $('card').hidden = true;
  document.body.classList.remove('card-open');
  shiftView();
  paintSpaces();
}
$('cardClose').addEventListener('click', closeCard);
$('guideOk').addEventListener('click', () => {
  $('guide').hidden = true;
  try { localStorage.setItem('guideSeen', '1'); } catch {}
});

// ---------- slab load of a vault ----------
// cap = max allowable floor load (Robot result, design rebar ratio) × floor area; used = racks + stored artifacts
function roomLoad(num, area) {
  const d = rooms[num] || {};
  const z = structure?.zones?.[d.zone];
  if (!z) return null;
  const baseKg = (d.items || []).reduce((t, [n, c]) => t + c * (loading.unitKg[n] ?? loading.defaultKg), 0);
  const liveKg = live.rooms[num]?.kg || 0;
  const rackT = (loading.rack_kPa * area) / 9.81;
  let i = z.rho_applied != null ? structure.rho.indexOf(z.rho_applied) : -1;
  const temp = i < 0;
  if (temp) { // final ratio not decided yet: smallest one that carries what is already stored
    i = structure.rho.findIndex((_, k) => (z.q_kPa[k] * area) / 9.81 > rackT + baseKg / 1000);
    if (i < 0) i = structure.rho.length - 1;
  }
  const capT = (z.q_kPa[i] * area) / 9.81;
  return { zone: d.zone, rho: structure.rho[i], temp, capT, rackT, baseKg, liveKg, usedT: rackT + (baseKg + liveKg) / 1000 };
}

// ---------- audience: scan a card → pick a vault → check the load → store ----------
const artifactByCode = (code) => (code ? artifacts.find((a) => a.code === String(code).toUpperCase()) : null);
function parseCode(text) {
  const t = String(text || '').trim();
  const m = t.match(/[?&]a=([A-Za-z]\d{2})/) || t.match(/^ERAC:([A-Za-z]\d{2})$/i) || t.match(/^([A-Za-z]\d{2})$/);
  return m ? artifactByCode(m[1]) : null;
}
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const fmt1 = (n) => n.toLocaleString('ko-KR', { maximumFractionDigits: 1, minimumFractionDigits: 1 });

let stream = null, scanTimer = 0;
function stopCam() {
  cancelAnimationFrame(scanTimer);
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
}
function openSheet(...nodes) {
  stopCam();
  closeCard();
  $('sheetBody').replaceChildren(...nodes);
  $('sheet').hidden = false;
  $('sheet').scrollTop = 0;
  document.body.classList.add('sheet-open');
}
function closeSheet() {
  stopCam();
  $('sheet').hidden = true;
  document.body.classList.remove('sheet-open');
}
$('sheetClose').addEventListener('click', closeSheet);
$('scanBtn').addEventListener('click', openScan);

function artifactList() {
  const grid = el('div', 'art-grid');
  for (const a of artifacts) {
    const b = el('button');
    b.type = 'button';
    if (mine[a.code]) b.classList.add('done');
    b.append(el('span', 'ic', a.icon), el('span', null, a.name), el('span', 'code', a.code));
    b.addEventListener('click', () => openArtifact(a));
    grid.appendChild(b);
  }
  return grid;
}

async function openScan() {
  const video = el('video');
  video.setAttribute('playsinline', ''); video.muted = true;
  const cam = el('div', 'cam');
  cam.append(video, el('div', 'frame'));
  const msg = el('p', 'cam-msg', '카메라 켜는 중…');
  const list = artifactList();
  list.hidden = true;
  const toggle = el('button', 'btn', '카메라 대신 목록에서 고르기');
  toggle.type = 'button';
  toggle.addEventListener('click', () => { list.hidden = !list.hidden; if (!list.hidden) list.scrollIntoView({ behavior: 'smooth' }); });
  openSheet(el('h2', null, '유물 카드의 QR을 비춰주세요'), el('div', 'sub', '나눠드린 카드 아래쪽 QR 코드를 네모 안에 맞추면 자동으로 읽어요'), cam, msg, toggle, list);

  if (!navigator.mediaDevices?.getUserMedia || !window.jsQR) {
    cam.hidden = toggle.hidden = true; msg.textContent = '이 브라우저에서는 카메라를 쓸 수 없어요. 목록에서 골라주세요'; list.hidden = false; return;
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
  } catch {
    cam.hidden = toggle.hidden = true; msg.textContent = '카메라를 켜지 못했어요(권한 거부 등). 목록에서 골라주세요'; list.hidden = false; return;
  }
  if ($('sheet').hidden) return stopCam(); // closed while asking for permission
  video.srcObject = stream;
  await video.play().catch(() => {});
  msg.textContent = 'QR을 찾는 중…';
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let last = 0;
  const tick = (t) => {
    if (!stream) return;
    scanTimer = requestAnimationFrame(tick);
    if (t - last < 120 || video.readyState < 2) return; // ~8 reads a second is plenty
    last = t;
    const w = Math.min(480, video.videoWidth), h = Math.round((video.videoHeight / video.videoWidth) * w);
    if (!w || !h) return;
    canvas.width = w; canvas.height = h;
    ctx.drawImage(video, 0, 0, w, h);
    const code = window.jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' });
    if (!code) return;
    const a = parseCode(code.data);
    if (a) { navigator.vibrate?.(60); openArtifact(a); }
    else msg.textContent = '이 QR은 유물 카드가 아니에요';
  };
  scanTimer = requestAnimationFrame(tick);
}

function openArtifact(a) {
  const ph = el('div', 'ph');
  if (a.photo) { const img = el('img'); img.src = a.photo; img.alt = a.name; ph.appendChild(img); } else ph.textContent = a.icon;
  const info = el('div');
  info.append(el('h2', null, a.name), el('div', 'meta', `${a.era} · ${a.material} · 카드 ${a.code}`), el('div', 'meta', `무게(포장 포함) 약 ${a.weightKg} kg`));
  const head = el('div', 'art');
  head.append(ph, info);
  const envBox = el('div', 'env', `권장 보관: ${ENV[a.env]} — ${ENV_WHY[a.env]}`);
  const nodes = [head, envBox];
  if (mine[a.code]) {
    const sp = [...spaces.values()].find((x) => x.num === mine[a.code]);
    nodes.push(el('div', 'env warn', `이미 ${mine[a.code]} ${sp?.name || ''}에 수장한 유물이에요`));
    const again = el('button', 'btn', '다른 카드 스캔'); again.type = 'button'; again.addEventListener('click', openScan);
    nodes.push(again);
  } else {
    const go = el('button', 'btn primary', '수장고 고르기'); go.type = 'button'; go.addEventListener('click', () => startPick(a));
    const again = el('button', 'btn', '다른 카드 스캔'); again.type = 'button'; again.addEventListener('click', openScan);
    nodes.push(go, again);
  }
  openSheet(...nodes);
}

function storageSpaces() {
  return [...spaces].filter(([, s]) => isStorage(s.num)).sort((a, b) => a[1].num.localeCompare(b[1].num));
}
function startPick(a) {
  closeSheet();
  picking = a;
  document.body.classList.add('picking');
  $('pbText').textContent = `${a.icon} ${a.name}을(를) 넣을 수장고를 터치하세요`;
  const row = $('pbRooms');
  row.replaceChildren();
  const list = storageSpaces();
  for (const [eid, s] of list) {
    const b = el('button', rooms[s.num].env === a.env ? 'rec' : '', `${s.num} ${s.name}${rooms[s.num].env === a.env ? ' · 추천' : ''}`);
    b.type = 'button';
    b.addEventListener('click', () => openConfirm(eid));
    row.appendChild(b);
  }
  $('pickBar').hidden = false;
  // jump to the floor of the first recommended vault
  const first = list.find(([, s]) => rooms[s.num].env === a.env) || list[0];
  if (first) showFloor(String(first[1].storeyId));
  paintSpaces();
}
function endPick() {
  picking = null;
  document.body.classList.remove('picking');
  $('pickBar').hidden = true;
  paintSpaces();
}
$('pbCancel').addEventListener('click', () => { closeCard(); endPick(); });

function openConfirm(eid) {
  const a = picking;
  if (!a) return;
  const s = spaces.get(eid);
  if (!isSpaceVisible(eid)) showFloor(String(s.storeyId));
  selected = eid;
  cardMode = 'confirm';
  paintSpaces();
  const d = rooms[s.num];
  $('cTag').textContent = '수장 확인';
  $('cName').textContent = `${s.num} ${s.name}`;
  $('cFloor').textContent = `${storeys.find((x) => x.id === s.storeyId)?.name || ''} · ${ENV[d.env] || ''} · 지금 ${roomCount(s.num).toLocaleString('ko-KR')}점 보관 중`;
  const body = $('cBody');
  body.replaceChildren();
  const mini = el('div', 'mini-art');
  mini.append(el('span', 'ic', a.icon), el('span', null, `${a.name} (${a.weightKg} kg)`));
  body.appendChild(mini);
  body.appendChild(d.env === a.env
    ? el('div', 'env', `✅ 권장 환경(${ENV[a.env]})과 맞는 수장고예요`)
    : el('div', 'env warn', `⚠️ 이 유물은 ${ENV[a.env]} 보관을 권장해요. 그래도 넣을 수는 있어요`));

  const L = roomLoad(s.num, s.area);
  let blocked = false;
  if (L) {
    const after = L.usedT + a.weightKg / 1000;
    const pct = (x) => (L.capT > 0 ? (x / L.capT) * 100 : Infinity);
    blocked = after > L.capT;
    const st = blocked ? 'over' : pct(after) >= 80 ? 'warn' : 'ok';
    const box = el('div', 'gauge-box');
    const top = el('div', 'g-top');
    top.append(el('div', 'g-pct ' + st, L.capT > 0 ? `${pct(after).toFixed(pct(after) < 10 ? 2 : 1)}%` : '적재 불가'),
      el('div', 'g-cap', `바닥 허용하중 ${fmt1(L.capT)} t 중 수장 후 ${fmt1(after)} t`));
    const bar = el('div', 'g-bar');
    const fill = el('i', st); fill.style.width = `${Math.min(pct(after), 100)}%`;
    bar.appendChild(fill);
    const rows = el('div', 'g-rows');
    const row = (k, v, cls) => { const r = el('div', 'g-row ' + (cls || '')); r.append(el('span', null, k), el('b', null, v)); rows.appendChild(r); };
    row('슬래브 철근비', `ρ ${L.rho}%${L.temp ? ' (임시)' : ''} · 구역 ${L.zone}`);
    row('청중이 넣은 유물', `${fmt1(L.liveKg)} kg`);
    if (!blocked) row('이 유물을 더 넣을 수 있는 수', `약 ${Math.floor(((L.capT - after) * 1000) / a.weightKg).toLocaleString('ko-KR')}점`, 'good');
    else row('허용하중 초과', `${fmt1(after - L.capT)} t → 수장할 수 없어요`, 'bad');
    box.append(top, bar, rows);
    body.appendChild(box);
  }
  const back = el('button', 'btn', '다른 수장고'); back.type = 'button';
  back.addEventListener('click', () => { closeCard(); paintSpaces(); });
  const ok = el('button', 'btn primary', blocked ? '하중 초과' : '여기에 수장하기'); ok.type = 'button';
  ok.disabled = blocked;
  ok.addEventListener('click', async () => {
    ok.disabled = true; ok.textContent = '수장 중…';
    try {
      await store.add(s.num, a);
    } catch (e) {
      console.error(e);
      ok.disabled = false; ok.textContent = '여기에 수장하기';
      return toast('저장하지 못했어요. 잠시 후 다시 눌러주세요');
    }
    mine[a.code] = s.num;
    try { localStorage.setItem('eracMine', JSON.stringify(mine)); } catch {}
    endPick();
    flashes.set(eid, performance.now());
    selectSpace(eid);
    toast(`✅ ${a.name} → ${s.num} ${s.name} 수장 완료!`);
  });
  const btns = el('div', 'btn-row'); btns.append(back, ok);
  body.appendChild(btns);
  $('cNote').textContent = L ? '※ 허용하중: Robot 구조해석 결과 · 면적: IFC 실 형상 · 유물·선반 무게는 가정값' : '※ 이 수장고는 하중 해석 구역이 아직 연결되지 않았어요';
  $('card').hidden = false;
  document.body.classList.add('card-open');
  shiftView();
}

let toastTimer = 0;
function toast(text) {
  const t = $('toast');
  t.textContent = text; t.hidden = false;
  t.style.animation = 'none'; void t.offsetWidth; t.style.animation = '';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

// green pulse on a room that just received an artifact
const FLASH_MS = 1600, green = new THREE.Color(0x22c55e);
function runFlashes() {
  paintSpaces();
  const now = performance.now();
  for (const [eid, t0] of flashes) {
    const k = 1 - (now - t0) / FLASH_MS;
    const m = spaces.get(eid)?.mesh.material;
    if (!m || k <= 0) { flashes.delete(eid); continue; }
    m.color.lerp(green, k);
    m.opacity = Math.max(m.opacity, 0.9 * k);
  }
  if (!flashes.size) paintSpaces();
}

// ---------- live counts ----------
function onLive(state) {
  const prev = live;
  live = { total: state.total || 0, rooms: state.rooms || {} };
  for (const [eid, s] of spaces) {
    if ((live.rooms[s.num]?.count || 0) > (prev.rooms[s.num]?.count || 0) && prevLoaded) flashes.set(eid, performance.now());
  }
  prevLoaded = true;
  const tag = liveTag();
  if (live.total > prev.total) { tag.classList.remove('bump'); void tag.offsetWidth; tag.classList.add('bump'); }
  paintSpaces();
  if (selected && cardMode === 'room' && !$('card').hidden) selectSpace(selected);
  if (SCREEN) drawBoard(prev);
}
let prevLoaded = false;
function liveTag() {
  const tag = $('live');
  tag.hidden = false;
  tag.textContent = `🏛 청중이 수장한 유물 ${live.total.toLocaleString('ko-KR')}점${store?.mode === 'local' ? ' · 이 기기만' : ''}`;
  return tag;
}

// ---------- presenter screen (?screen) ----------
function startScreen() {
  document.body.classList.add('screen');
  $('actions').hidden = true;
  $('board').hidden = false;
  heatOn = true;
  $('legend').hidden = false;
  controls.autoRotate = true;
  controls.autoRotateSpeed = 0.6;
  showFloor('all');
  paintSpaces();
  $('subtitle').textContent = '청중 참여 · 실시간 유물 수장 현황';
  drawBoard(live);
}
function drawBoard(prev) {
  const b = $('board');
  b.replaceChildren(el('div', 'cap', '지금까지 청중이 수장한 유물'), el('div', 'big', `${live.total.toLocaleString('ko-KR')}점`),
    el('div', 'cap', store?.mode === 'local' ? '공유 저장소 미연결 · 이 기기 기록만 표시' : '휴대폰에서 수장하면 바로 반영돼요'));
  for (const [, s] of storageSpaces()) {
    const n = live.rooms[s.num]?.count || 0;
    const L = roomLoad(s.num, s.area);
    const r = el('div', 'row' + (n > (prev.rooms[s.num]?.count || 0) ? ' flash' : ''));
    const left = el('span', null, `${s.num} ${s.name}`);
    if (L) left.appendChild(el('small', null, ` · 하중 ${((L.usedT / L.capT) * 100).toFixed(1)}%`));
    r.append(left, el('b', null, `+${n}`));
    b.appendChild(r);
  }
}

window.__viewer = { camera, spaces, THREE, get live() { return live; } };
load().catch((err) => {
  console.error(err);
  setMsg(`모델을 불러오지 못했어요: ${err.message}`);
  document.querySelector('.spinner')?.remove();
});
