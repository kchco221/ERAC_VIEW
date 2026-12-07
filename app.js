import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import { createStore } from './store.js';

const MODEL_URL = 'model/building.glb.gz'; // made from the Revit IFC by tools/ifc_to_web.mjs
const SPACE = 'space', CEILING = 'ceiling';
const DATA_URL = 'data/rooms.json';
const STRUCT_URL = 'data/structure.json';
const LOADING_URL = 'data/loading.json';
const ARTIFACTS_URL = 'data/artifacts.json';
const COLLECTION_URL = 'model/collection.json';
const ARTIFACT_MODEL_URL = 'model/artifacts.glb.gz'; // simplified artifact family meshes (tools/artifacts_to_web.mjs) // shelves (tier heights) and artifacts already placed in the Revit model
const params = new URLSearchParams(location.search);
const SCREEN = params.has('screen'); // presenter view for the projector: live board, exploded floors
const ENV = { bone: '뼈보관실', inorganic: '무기물 보관실', organic: '유기물(목재·종이) 보관' };
const ENV_WHY = { bone: '사람·동물 뼈는 2층 뼈보관실에 모아 체질인류학 분석실과 함께 써요', inorganic: '토기·석기·금속·유리 같은 무기물 유물은 3층 무기물 보관실에 보관해요', organic: '목재·종이는 4층 유기물 분석실에서 다루는 재질이에요. 이 건물엔 유기물 전용 보관실이 없어 가까운 보관실에 함께 보관해요' };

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
renderer.setAnimationLoop(() => { controls.update(); if (flashes.size) runFlashes(); if (trips.length) runTrips(); renderer.render(scene, camera); });

// ---------- materials ----------
const spaceIdle = () => new THREE.MeshBasicMaterial({ color: 0x1b5fc1, transparent: true, opacity: 0.05, depthWrite: false });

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
// The IFC is converted ahead of time (tools/ifc_to_web.mjs): geometry merged per storey, one node per IfcSpace
// with its room number, name and floor area. That keeps the download ~6 MB instead of 79 MB.
async function fetchModel(url = MODEL_URL, report = setMsg) {
  const r = await fetch(url);
  if (!r.ok) throw new Error('3D 모델 파일을 찾을 수 없어요');
  const total = Number(r.headers.get('content-length')) || 0;
  let got = 0;
  const counted = r.body.pipeThrough(new TransformStream({ transform(chunk, c) {
    got += chunk.byteLength;
    report(`BIM 모델 내려받는 중… ${total ? Math.min(99, Math.round((got / total) * 100)) + '%' : (got / 1e6).toFixed(1) + ' MB'}`);
    c.enqueue(chunk);
  } }));
  // GitHub Pages may already unzip it in transit (content-encoding); otherwise unzip here
  const enc = r.headers.get('content-encoding');
  const stream = enc && enc.includes('gzip') ? counted : counted.pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

function parseGlb(buf) {
  const dv = new DataView(buf);
  const jsonLen = dv.getUint32(12, true);
  const gltf = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jsonLen)));
  const binStart = 20 + jsonLen + 8;
  const acc = (i) => {
    const a = gltf.accessors[i], v = gltf.bufferViews[a.bufferView];
    const T = a.componentType === 5125 ? Uint32Array : Float32Array;
    const n = a.count * (a.type === 'VEC3' ? 3 : 1);
    return new T(buf, binStart + (v.byteOffset || 0), n);
  };
  return { gltf, acc };
}

async function load() {
  const [buf, data, , , , structBuf, coll, artBuf] = await Promise.all([
    fetchModel(),
    fetch(DATA_URL).then((r) => r.json()).catch(() => ({})),
    fetch(STRUCT_URL).then((r) => r.json()).then((j) => { structure = j; }).catch(() => {}),
    fetch(LOADING_URL).then((r) => r.json()).then((j) => { loading = { ...loading, ...j }; }).catch(() => {}),
    fetch(ARTIFACTS_URL).then((r) => r.json()).then((j) => { artifacts = j.items || []; }).catch(() => {}),
    fetchModel(STRUCT_MODEL_URL, () => {}).catch((e) => { console.warn('structure model', e); return null; }),
    fetch(COLLECTION_URL).then((r) => r.json()).catch(() => null),
    fetchModel(ARTIFACT_MODEL_URL, () => {}).catch(() => null),
  ]);
  rooms = data;
  if (coll) useCollection(coll);

  setMsg('3D 형상 만드는 중…');
  const { gltf, acc } = parseGlb(buf);
  const mats = gltf.materials.map((m) => {
    const [r, g, b, a] = m.pbrMetallicRoughness.baseColorFactor;
    return new THREE.MeshLambertMaterial({ color: new THREE.Color(r, g, b), transparent: a < 0.99, opacity: a, depthWrite: a >= 0.99, side: THREE.DoubleSide });
  });
  const root = new THREE.Group();
  modelRoot = root;
  scene.add(root);
  for (const ni of gltf.scenes[0].nodes) {
    const sn = gltf.nodes[ni];
    const st = { id: sn.extras.storey, name: sn.extras.name, elevation: sn.extras.y ?? sn.extras.storey, group: new THREE.Group(), arch: new THREE.Group(), struct: new THREE.Group() };
        st.group.add(st.arch, st.struct);
    storeys.push(st);
    root.add(st.group);
    for (const ci of sn.children || []) {
      const node = gltf.nodes[ci];
      const prim = gltf.meshes[node.mesh].primitives[0];
      const bg = new THREE.BufferGeometry();
      bg.setAttribute('position', new THREE.BufferAttribute(acc(prim.attributes.POSITION), 3));
      bg.setAttribute('normal', new THREE.BufferAttribute(acc(prim.attributes.NORMAL), 3));
      bg.setIndex(new THREE.BufferAttribute(acc(prim.indices), 1));
      const x = node.extras || {};
      if (x.space) {
        const obj = new THREE.Mesh(bg, spaceIdle());
        obj.userData = { eid: ci, type: SPACE };
        obj.renderOrder = 2;
        const edge = new THREE.LineSegments(new THREE.EdgesGeometry(bg, 30), new THREE.LineBasicMaterial({ color: 0x1b5fc1 }));
        edge.visible = false;
        obj.add(edge);
        spaces.set(ci, { num: x.num, name: x.name, storeyId: st.id, mesh: obj, edge, area: x.area });
        if (rooms[x.num]?.storage) obj.add(makeLabel(x.name, bg)); // tags only on the artifact rooms, so the floor stays readable
        st.group.add(obj);
      } else {
        const obj = new THREE.Mesh(bg, mats[prim.material]);
        obj.userData = { type: x.kind };
        st.arch.add(obj);
      }
    }
  }
  storeys.sort((a, b) => a.id - b.id);
  if (structBuf) addStructure(structBuf);
  if (artBuf) readArtifactMeshes(artBuf);
  buildSlots();
  drawPlaced();

  if (SCREEN) explode(root);
  fitCamera(root);
  buildFloorButtons();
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

// ---------- structure model (02_ERAC_BS.ifc, converted the same way) ----------
// one combined building: the structural frame sits inside the architecture, same origin and storeys
const STRUCT_MODEL_URL = 'model/structure.glb.gz';
const STRUCT_COLORS = { column: 0xd9534f, beam: 0xf0a03c, slab: 0xc5ccd4, wall: 0x8c99a6, stair: 0xb0a48f };
function addStructure(buf) {
  const { gltf, acc } = parseGlb(buf);
  const mats = {};
  // polygonOffset: where a structural face lies exactly on an architectural one, the architecture wins (no flicker)
  const matFor = (kind) => mats[kind] ||= new THREE.MeshLambertMaterial({ color: STRUCT_COLORS[kind] ?? 0xa7b0ba, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  for (const ni of gltf.scenes[0].nodes) {
    const sn = gltf.nodes[ni];
    const target = storeys.reduce((b, s) => (Math.abs(s.elevation - sn.extras.y) < Math.abs(b.elevation - sn.extras.y) ? s : b), storeys[0]);
    for (const ci of sn.children || []) {
      const node = gltf.nodes[ci];
      const prim = gltf.meshes[node.mesh].primitives[0];
      const bg = new THREE.BufferGeometry();
      bg.setAttribute('position', new THREE.BufferAttribute(acc(prim.attributes.POSITION), 3));
      bg.setAttribute('normal', new THREE.BufferAttribute(acc(prim.attributes.NORMAL), 3));
      bg.setIndex(new THREE.BufferAttribute(acc(prim.indices), 1));
      const obj = new THREE.Mesh(bg, matFor(node.extras?.kind));
      obj.userData = { type: 'struct', kind: node.extras?.kind };
      target.struct.add(obj);
    }
  }
}

// "2F-202-01" -> "202-01": the storey is already shown by the floor buttons
const shortNum = (num) => String(num).replace(/^[^-]+-(?=.*-)/, '');
// room name for buttons/toasts; add the number only when two rooms share a name
const roomLabel = (s) => ([...spaces.values()].filter((x) => x.name === s.name).length > 1 ? `${s.name} ${shortNum(s.num)}` : s.name);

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
function makeLabel(text, geo) {
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d');
  const font = '700 44px -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif';
  ctx.font = font;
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


function fitCamera(obj, box = new THREE.Box3().setFromObject(obj), dir = new THREE.Vector3(1, 0.9, 1.15), tight = 1) {
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const r = (size.length() / 2) * tight;
  const vHalf = (camera.fov * Math.PI) / 360;
  const hHalf = Math.atan(Math.tan(vHalf) * camera.aspect);
  const dist = (r / Math.tan(Math.min(vHalf, hHalf))) * 1.12;
  camera.position.copy(center).add(dir.clone().normalize().multiplyScalar(dist));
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

// look down on one floor: frame its rooms from a steeper angle
function frameFloor(key) {
  if (key === 'all') return fitCamera(modelRoot);
  const box = new THREE.Box3();
  for (const s of spaces.values()) if (String(s.storeyId) === key) { s.mesh.geometry.computeBoundingBox(); box.union(s.mesh.geometry.boundingBox.clone().applyMatrix4(s.mesh.matrixWorld)); }
  if (!box.isEmpty()) fitCamera(null, box, new THREE.Vector3(0.55, 1.5, 0.8), 0.8);
}
let modelRoot = null;
function showFloor(key) {
  const changed = key !== currentFloor;
  currentFloor = key;
  if (changed && modelRoot) { modelRoot.updateMatrixWorld(true); frameFloor(key); }
  const idx = storeys.findIndex((s) => String(s.id) === key);
  storeys.forEach((s, i) => {
    s.group.visible = key === 'all' || i <= idx;
    // hide the slab/roof of the selected floor's ceiling: show only up to the chosen floor
    s.group.traverse((o) => {
      if (o.isSprite) { o.visible = key !== 'all' || exploded; return; }
      if (!o.isMesh) return;
      if (o.userData.type === CEILING) o.visible = key === 'all' && !exploded;
      if (o.userData.kind === 'beam') o.visible = key === 'all' && !exploded; // beams sit at ceiling height and cover the rooms
      if (key !== 'all' && i < idx && o.userData.type === SPACE) o.visible = false;
      else if (o.userData.type === SPACE) o.visible = true;
    });
  });
  document.querySelectorAll('#floors button[data-key]').forEach((b) => b.classList.toggle('on', b.dataset.key === key));
  const s = storeys[idx];
  if (!SCREEN) $('subtitle').textContent = s ? `${s.name} · ${heatOn ? '보관실별 수장 현황' : '실을 터치해 보세요'}` : 'BIM 기반 3D 건물 지도';
  if (selected && !isSpaceVisible(selected)) closeCard();
  drawDeposits();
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
  if (d?.capacity) return Math.min(n / d.capacity, 1);
  const most = Math.max(...Object.keys(rooms).map(roomCount)); // no capacity given: compare with the fullest room
  return most ? n / most : 0;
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
  $('heatLabel').textContent = heatOn ? '현황 끄기' : '보관 현황';
  $('legend').hidden = !heatOn;
  const firstStore = storageSpaces()[0]?.[1];
  if (heatOn && currentFloor === 'all' && firstStore) showFloor(String(firstStore.storeyId));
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
  const eid = hit && hit.object.userData.type === SPACE ? hit.object.userData.eid : null;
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
  $('cName').textContent = s.name;
  $('cFloor').textContent = `${st ? st.name + ' · ' : ''}IFC 실 번호 ${s.num} · ${s.area.toFixed(1)} m²`;
  const body = $('cBody');
  body.replaceChildren();
  if (!d.count) {
    const p = document.createElement('div');
    p.className = 'empty';
    p.textContent = isStorage(s.num) ? '아직 이 보관실에 수장된 유물이 없어요. 유물 카드를 스캔해 넣어보세요!' : '유물 보관실이 아닌 실이에요.';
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
    if (d.capacity) box('수장률', `${Math.round((d.count / d.capacity) * 100)}%`, 'n');
    if (isStorage(s.num)) box('오늘 청중이 수장', `${(lv?.count || 0).toLocaleString('ko-KR')}점`, 'n');
    if (d.temp != null) box('온도', `${d.temp} °C`, 'v');
    if (d.humidity != null) box('습도', `${d.humidity} %`, 'v');
    body.appendChild(grid);
    if (d.items?.length) {
      const chips = document.createElement('div'); chips.className = 'chips';
      for (const [n, c] of d.items) { const sp = document.createElement('span'); sp.textContent = `${n} ${c.toLocaleString('ko-KR')}`; if (catColor[n]) sp.style.borderColor = catColor[n]; chips.appendChild(sp); }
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

// ---------- shelves: where stored artifacts go ----------
// collection.json comes from the IFC: every shelf with its board heights, and the artifacts already on them.
// Each board is cut into slots; slots under an existing artifact are taken. The n-th audience deposit in a room
// goes to the room's n-th free slot, so every phone draws the same shelves from the same shared counts.
let collection = null;
const catColor = {};
const SLOT_W = 0.3;
function useCollection(c) {
  collection = c;
  for (const k of c.categories) catColor[k.name] = k.color;
  // what is already on the shelves becomes the room's starting stock
  const per = {};
  for (const a of c.placed) if (a.room) (per[a.room] ||= {})[a.cat] = (per[a.room][a.cat] || 0) + 1;
  for (const [num, cats] of Object.entries(per)) {
    const r = (rooms[num] ||= {});
    r.items = Object.entries(cats).sort((a, b) => b[1] - a[1]);
    r.count = r.items.reduce((t, [, n]) => t + n, 0);
  }
}
const slotsByRoom = new Map(); // num -> [{x, y, z, w, d, h}]
function buildSlots() {
  if (!collection) return;
  const byRoom = new Map();
  for (const sh of collection.shelves) if (sh.room) (byRoom.get(sh.room) || byRoom.set(sh.room, []).get(sh.room)).push(sh);
  for (const [num, list] of byRoom) {
    const floorY = Math.min(...list.map((sh) => sh.mn[1]));
    const slots = [];
    list.forEach((sh) => {
      const alongX = sh.mx[0] - sh.mn[0] >= sh.mx[2] - sh.mn[2];
      const len = alongX ? sh.mx[0] - sh.mn[0] : sh.mx[2] - sh.mn[2];
      const depth = alongX ? sh.mx[2] - sh.mn[2] : sh.mx[0] - sh.mn[0];
      const n = Math.max(1, Math.floor(len / SLOT_W));
      const tiers = sh.tiers.slice();
      tiers.forEach((h, ti) => {
        const clear = (tiers[ti + 1] ?? sh.mx[1]) - h; // free height above this board
        for (let k = 0; k < n; k++) {
          const t = (k + 0.5) / n;
          const x = alongX ? sh.mn[0] + t * len : (sh.mn[0] + sh.mx[0]) / 2;
          const z = alongX ? (sh.mn[2] + sh.mx[2]) / 2 : sh.mn[2] + t * len;
          const taken = collection.placed.some((a) => a.room === num && a.mn[1] < h + 0.15 && a.mx[1] > h && x > a.mn[0] - 0.05 && x < a.mx[0] + 0.05 && z > a.mn[2] - 0.05 && z < a.mx[2] + 0.05);
          if (!taken && clear > 0.12) slots.push({ x, y: h, z, alongX, w: Math.min(len / n, SLOT_W) * 0.85, d: depth * 0.8, h: Math.min(clear - 0.04, 0.3), eye: Math.abs(h - floorY - 1.2) });
        }
      });
    });
    // fill the top boards first: the 3D view looks down on the shelves, so those are the ones people can see
    slots.sort((a, b) => b.y - a.y || a.x - b.x || a.z - b.z);
    slotsByRoom.set(num, slots);
  }
}
const depositGroup = new THREE.Group();
const catMats = {};
const catMat = (cat) => catMats[cat] ||= new THREE.MeshLambertMaterial({ color: catColor[cat] || '#619e75', emissive: catColor[cat] || '#619e75', emissiveIntensity: 0.25, side: THREE.DoubleSide, flatShading: true });
// weight class (team table): <1 kg tiny, 1–5 small, 5–20 medium, 20+ large
const sizeFor = (kg) => (kg < 1 ? 0.6 : kg < 5 ? 0.75 : kg < 20 ? 0.9 : 1);

// real artifact shapes: one mesh per Revit family, origin at the bottom centre, real size in metres
const artGeo = {}; // type -> {geo, size:[x,y,z]}
function readArtifactMeshes(buf) {
  const { gltf, acc } = parseGlb(buf);
  for (const node of gltf.nodes) {
    const prim = gltf.meshes[node.mesh].primitives[0];
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(acc(prim.attributes.POSITION), 3));
    geo.setIndex(new THREE.BufferAttribute(acc(prim.indices), 1));
    geo.computeVertexNormals();
    artGeo[node.extras.type] = { geo, size: node.extras.size };
  }
}
const unitBox = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0); // fallback, bottom-centred like the family meshes
const storeyOfY = (y) => storeys.reduce((b, s) => (y >= s.elevation - 0.3 ? s : b), storeys[0]);

// artifacts already on the shelves in the Revit model: one instanced mesh per storey × type × colour
function drawPlaced() {
  if (!collection || !storeys.length) return;
  const groups = new Map();
  for (const a of collection.placed) {
    const st = storeyOfY(a.mn[1]);
    const k = `${st.id}|${a.type}|${a.cat}`;
    (groups.get(k) || groups.set(k, { st, type: a.type, cat: a.cat, list: [] }).get(k)).list.push(a);
  }
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
  for (const g of groups.values()) {
    const shape = artGeo[g.type];
    const im = new THREE.InstancedMesh(shape?.geo || unitBox, catMat(g.cat), g.list.length);
    g.list.forEach((a, i) => {
      const d = [a.mx[0] - a.mn[0], a.mx[1] - a.mn[1], a.mx[2] - a.mn[2]];
      const pos = new THREE.Vector3((a.mn[0] + a.mx[0]) / 2, a.mn[1], (a.mn[2] + a.mx[2]) / 2);
      let scale;
      if (shape) {
        const [sx, , sz] = shape.size;
        // the placed bounding box tells which way the family is turned (0° or 90°)
        const turned = Math.abs(d[0] - sz) + Math.abs(d[2] - sx) < Math.abs(d[0] - sx) + Math.abs(d[2] - sz);
        q.setFromAxisAngle(up, turned ? Math.PI / 2 : 0);
        const k = d[1] / shape.size[1] || 1;
        scale = new THREE.Vector3(k, k, k);
      } else {
        q.identity();
        scale = new THREE.Vector3(d[0], d[1], d[2]);
      }
      im.setMatrixAt(i, m4.compose(pos, q, scale));
    });
    im.userData = { type: 'artifact' };
    g.st.arch.add(im);
  }
}
function drawDeposits() {
  if (!slotsByRoom.size) return;
  if (!depositGroup.parent && storeys.length) modelRoot.add(depositGroup);
  depositGroup.clear();
  for (const [num, r] of Object.entries(live.rooms)) {
    const slots = slotsByRoom.get(num);
    const sp = [...spaces.values()].find((x) => x.num === num);
    if (!slots || !sp) continue;
    const st = storeys.find((x) => x.id === sp.storeyId);
    let i = 0;
    for (const code of Object.keys(r.items || {}).sort()) {
      const a = artifactByCode(code);
      for (let n = 0; n < r.items[code] && i < slots.length; n++, i++) {
        const sl = slots[i];
        const shape = artGeo[a?.model];
        const fx = sl.alongX ? sl.w : sl.d, fz = sl.alongX ? sl.d : sl.w; // free space in the slot
        let m;
        if (shape) {
          // real size, shrunk only when it does not fit the slot (a big vase on a low board)
          const [sx, sy, sz] = shape.size;
          const k = Math.min(1, fx / sx, sl.h / sy, fz / sz, fx / sz, fz / sx);
          m = new THREE.Mesh(shape.geo, catMat(a?.cat));
          m.scale.setScalar(k);
          m.position.set(sl.x, sl.y, sl.z);
        } else {
          const k = sizeFor(a?.weightKg ?? 4);
          m = new THREE.Mesh(unitBox, catMat(a?.cat));
          m.scale.set(fx * k, sl.h * k, fz * k);
          m.position.set(sl.x, sl.y, sl.z);
        }
        m.position.y += st?.group.position.y || 0; // exploded floors on the presenter screen
        m.userData.deposit = num;
        m.userData.key = `${num}|${code}|${n}`;
        if (arriving.has(m.userData.key)) m.userData.hold = true; // still riding the elevator
        depositGroup.add(m);
      }
    }
  }
  // deposits follow floor visibility like everything else
  for (const m of depositGroup.children) { const sp = [...spaces.values()].find((x) => x.num === m.userData.deposit); m.visible = !m.userData.hold && !!sp && isVisible(sp.mesh); }
}
const freeSlots = (num) => Math.max(0, (slotsByRoom.get(num)?.length || 0) - (live.rooms[num]?.count || 0));

// ---------- artifact route: loading dock → freight elevator → storage room → shelf ----------
// A cart with the artifact drives in at 1F, rides the freight elevator (shafts are closed by slabs in the model;
// the cart simply passes through), crosses to the room and sets the artifact on its shelf slot.
// Drawn on top of everything (no depth test) so the route reads through walls.
const trips = [];
const arriving = new Set(); // deposit keys whose box waits until the cart arrives
const routeMat = new THREE.MeshBasicMaterial({ color: 0xff7a1a, depthTest: false, transparent: true, opacity: 0.85 });
const cartMat = new THREE.MeshBasicMaterial({ color: 0xd9480f, depthTest: false, transparent: true });
const cartGeo = new THREE.BoxGeometry(0.9, 0.5, 0.6).translate(0, 0.25, 0);
function elevatorXZ() {
  const e = [...spaces.values()].find((x) => /화물용\s*ELEV/i.test(x.name));
  if (!e) return null;
  e.mesh.geometry.computeBoundingBox();
  const c = e.mesh.geometry.boundingBox.getCenter(new THREE.Vector3());
  return [c.x, c.z];
}
function startTrip(num, code, done, index) {
  const sp = [...spaces.values()].find((x) => x.num === num);
  const ev = elevatorXZ();
  const st1 = storeys.find((x) => x.name === '1F') || storeys[1] || storeys[0];
  const st = sp && storeys.find((x) => x.id === sp.storeyId);
  if (!sp || !ev || !st) { done?.(); return; }
  const n = index ?? (live.rooms[num]?.items?.[code] || 1) - 1;
  const key = `${num}|${code}|${n}`;
  arriving.add(key);
  drawDeposits();
  const slot = depositGroup.children.find((m) => m.userData.key === key);
  sp.mesh.geometry.computeBoundingBox();
  const rc = sp.mesh.geometry.boundingBox.getCenter(new THREE.Vector3());
  const y1 = st1.elevation + st1.group.position.y + 0.3, yT = st.elevation + st.group.position.y + 0.3;
  const pts = [
    new THREE.Vector3(ev[0] - 9, y1, ev[1]),  // loading dock outside the west wall
    new THREE.Vector3(ev[0], y1, ev[1]),      // into the freight elevator
    new THREE.Vector3(ev[0], yT, ev[1]),      // up to the room's floor
    new THREE.Vector3(rc.x, yT, rc.z),        // across to the room
  ];
  if (slot) pts.push(slot.position.clone().setY(yT), slot.position.clone()); // under the shelf, then up onto the slot
  // route as a thick tube (WebGL lines are 1 px), so it reads on a phone and on the projector
  const path = new THREE.CurvePath();
  for (let i = 1; i < pts.length; i++) if (pts[i].distanceToSquared(pts[i - 1]) > 1e-6) path.add(new THREE.LineCurve3(pts[i - 1], pts[i]));
  const line = new THREE.Mesh(new THREE.TubeGeometry(path, Math.max(8, path.curves.length * 16), SCREEN ? 0.22 : 0.15, 6, false), routeMat);
  line.renderOrder = 20;
  const a = artifactByCode(code);
  const cart = new THREE.Group();
  cart.scale.setScalar(SCREEN ? 2 : 1.4);
  const body = new THREE.Mesh(cartGeo, cartMat); body.renderOrder = 21;
  cart.add(body);
  const shape = artGeo[a?.model];
  if (shape) {
    const art = new THREE.Mesh(shape.geo, new THREE.MeshBasicMaterial({ color: catColor[a.cat] || '#619e75', depthTest: false, transparent: true }));
    art.scale.setScalar(Math.min(2.5, 0.7 / Math.max(...shape.size))); art.position.y = 0.5; art.renderOrder = 22;
    cart.add(art);
  }
  modelRoot.add(line, cart);
  const lens = pts.slice(1).map((p, i) => p.distanceTo(pts[i]));
  const total = lens.reduce((t, x) => t + x, 0);
  trips.push({ key, pts, lens, total, line, cart, t0: performance.now(), dur: (SCREEN ? 7000 : 6000) + Math.min(total, 60) * 40, done });
}
function runTrips() {
  const now = performance.now();
  for (let i = trips.length - 1; i >= 0; i--) {
    const t = trips[i];
    const k = Math.min(1, (now - t.t0) / t.dur);
    const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2; // ease in-out
    let d = e * t.total, j = 0;
    while (j < t.lens.length - 1 && d > t.lens[j]) { d -= t.lens[j]; j++; }
    t.cart.position.lerpVectors(t.pts[j], t.pts[j + 1], t.lens[j] ? Math.min(1, d / t.lens[j]) : 1);
    if (k >= 1) {
      modelRoot.remove(t.line, t.cart);
      arriving.delete(t.key);
      trips.splice(i, 1);
      drawDeposits();
      t.done?.();
    }
  }
}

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
  const wc = a.weightKg < 1 ? '초소형' : a.weightKg < 5 ? '소형' : a.weightKg < 20 ? '중형' : a.weightKg < 50 ? '대형' : '중량';
  info.append(el('h2', null, a.name), el('div', 'meta', `${a.era} · ${a.cat || a.material} · 카드 ${a.code}`), el('div', 'meta', `${wc} 유물 · 포장 포함 약 ${a.weightKg} kg`));
  if (catColor[a.cat]) ph.style.boxShadow = `inset 0 0 0 4px ${catColor[a.cat]}`;
  const head = el('div', 'art');
  head.append(ph, info);
  const envBox = el('div', 'env', `권장 보관: ${ENV[a.env]} — ${ENV_WHY[a.env]}`);
  const nodes = [head, envBox];
  if (mine[a.code]) {
    const sp = [...spaces.values()].find((x) => x.num === mine[a.code]);
    nodes.push(el('div', 'env warn', `이미 ${sp ? roomLabel(sp) : mine[a.code]}에 수장한 유물이에요`));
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
    const b = el('button', rooms[s.num].env === a.env ? 'rec' : '', `${roomLabel(s)}${rooms[s.num].env === a.env ? ' · 추천' : ''}`);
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
  $('cName').textContent = `${roomLabel(s)}`;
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
  if (slotsByRoom.has(s.num)) {
    const free = freeSlots(s.num);
    blocked = free <= 0;
    body.appendChild(el('div', free > 0 ? 'env' : 'env bad', free > 0 ? `🗄 선반 빈 칸 ${free.toLocaleString('ko-KR')}개 · 수장하면 선반 맨 윗단부터 채워져요` : '선반에 빈 칸이 없어요. 다른 보관실을 골라주세요'));
  }
  if (L) {
    const after = L.usedT + a.weightKg / 1000;
    const pct = (x) => (L.capT > 0 ? (x / L.capT) * 100 : Infinity);
    blocked = blocked || after > L.capT;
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
    selectSpace(eid);
    toast(`🚚 ${a.name} 반입 중… 화물 승강기로 ${roomLabel(s)}까지 옮겨요`);
    startTrip(s.num, a.code, () => { flashes.set(eid, performance.now()); toast(`✅ ${a.name} → ${roomLabel(s)} 수장 완료!`); });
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
  if (prevLoaded && SCREEN) {
    for (const [num, r] of Object.entries(live.rooms)) for (const [code, n] of Object.entries(r.items || {})) {
      const before = prev.rooms[num]?.items?.[code] || 0;
      for (let k = before; k < n && trips.length < 6; k++) startTrip(num, code, null, k);
    }
  }
  prevLoaded = true;
  const tag = liveTag();
  if (live.total > prev.total) { tag.classList.remove('bump'); void tag.offsetWidth; tag.classList.add('bump'); }
  paintSpaces();
  drawDeposits();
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
    const left = el('span', null, `${roomLabel(s)}`);
    if (L) left.appendChild(el('small', null, ` · 하중 ${((L.usedT / L.capT) * 100).toFixed(1)}%`));
    r.append(left, el('b', null, `+${n}`));
    b.appendChild(r);
  }
}

window.__viewer = { camera, controls, artGeo, spaces, THREE, storeys, depositGroup, slotsByRoom, get live() { return live; } };
load().catch((err) => {
  console.error(err);
  setMsg(`모델을 불러오지 못했어요: ${err.message}`);
  document.querySelector('.spinner')?.remove();
});
