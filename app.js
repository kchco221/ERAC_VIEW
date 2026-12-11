import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import { createStore, LIMITS } from './store.js?v=12110720';

const MODEL_URL = 'model/building.glb.gz?v=1210chair'; // made from the Revit IFC by tools/ifc_to_web.mjs
const SPACE = 'space', CEILING = 'ceiling';
const DATA_URL = 'data/rooms.json?v=' + Date.now(); // small files: always fresh, so a cached old copy never mixes with new code
const DESC_URL = 'data/room-desc.json?v=' + Date.now(); // 12/10 채현: what each non-storage room is for
let roomDesc = { names: {}, rules: [] };
const STRUCT_URL = 'data/structure.json?v=' + Date.now(); // small files: always fresh, so a cached old copy never mixes with new code
const LOADING_URL = 'data/loading.json?v=' + Date.now(); // small files: always fresh, so a cached old copy never mixes with new code
const ARTIFACTS_URL = 'data/artifacts.json?v=' + Date.now(); // small files: always fresh, so a cached old copy never mixes with new code
const COLLECTION_URL = 'model/collection.json?v=1207c';
const SITE_MODEL_URL = 'model/site.glb.gz?v=1207'; // 06_ERAC_BC_전체배치도.ifc: terrain, paths, neighbouring building masses
const ARTIFACT_MODEL_URL = 'model/artifacts.glb.gz'; // simplified artifact family meshes (tools/artifacts_to_web.mjs) // shelves (tier heights) and artifacts already placed in the Revit model
const params = new URLSearchParams(location.search);
// 12/9 채현: short addresses ?sc (= ?screen&demo) and ?ad (= ?admin); the long ones still work
const SC = params.has('sc');
// 12/11 채현: the first ?sc visit in a browser tab plays a how-to tour on the ordinary site view (TOUR), then reloads
// into the presenter screen behind the 4-step image. sessionStorage keeps the 'seen' mark through F5 / Ctrl+F5 in that
// tab only; a new tab (or T on the presenter screen) plays it again. Default: each click / → moves one step (PPT-like);
// ?sc&auto runs it on timers (5 s, 3 s, 10 s, 13 s). ?sc&tour forces the tour.
let TOUR = false;
if (SC) { TOUR = params.has('tour') || params.has('auto'); try { if (sessionStorage.getItem('scTourDone') !== '1') TOUR = true; } catch {} }
const TOUR_CLICK = !params.has('auto');
const SCREEN = !TOUR && (SC || params.has('screen')); // presenter view for the projector: live board, exploded floors
const DEMO = !TOUR && (SC || params.has('demo'));     // presenter screen also plays the artifact routes (when 채현 demonstrates)
const ADMIN = params.has('ad') || params.has('admin');
const CLEAN = !params.has('classic'); // clean look is the default since 12/7 (채현); ?classic shows the old colours
if (CLEAN) document.body.classList.add('clean');   // reset / hide names / delete deposits
const ENV = { bone: '뼈보관실', inorganic: '무기물 보관실', organic: '유기물 보관실' };
// recommended storage climate per room type: National Museum of Korea storage standard (이승은·노현숙, 박물관보존과학 7, 2006, Table 1 p.77)
const CLIMATE = {
  organic: { t: '20 ± 4 °C', rh: '50~60 %', t0: 20, rh0: [50, 60], why: '목기·서화·고서 기준' },
  inorganic: { t: '20 ± 4 °C', rh: '40~50 %', t0: 20, rh0: [40, 50], why: '금속 40~50 %, 토기·석기·유리 40~60 % → 둘 다 맞는 범위' },
  // not in the Korean museum table: National Museum of Australia, skeletal remains safe at RH 40-60 %, 10-25 °C; we keep the middle
  bone: { t: '20 ± 4 °C', rh: '45~55 %', t0: 20, rh0: [45, 55], why: '뼈는 유기물(콜라겐)+무기물 복합 재질이라 중간 범위 · 출처: 호주국립박물관 인골 보관 기준(RH 40~60 %, 10~25 °C)의 가운데', src: false },
};
const CLIMATE_SRC = '국립중앙박물관 수장고 환경 기준 (박물관보존과학 7호, 2006, 표 1)';
const ENV_WHY = { bone: '사람·동물 뼈는 2층 뼈보관실에 모아 체질인류학 분석실과 함께 써요', inorganic: '토기·석기·금속·유리 같은 무기물 유물은 3층 무기물 보관실에 보관해요', organic: '목재·종이 같은 유기물 유물은 2층 유기물시료보관실에 따로 보관해요' };

const $ = (id) => document.getElementById(id);
const setMsg = (t) => { $('loadMsg').textContent = t; };

// ---------- three.js scene ----------
const host = $('viewer');
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, (new URLSearchParams(location.search).has('screen') || new URLSearchParams(location.search).has('sc')) ? 1.5 : 2)); // presenter PC: big screen, keep the frame rate up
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
// 12/9 채현: one-finger turn on phones was too quick (default 1 = a full turn per screen height) → 0.5, and the glide stops sooner
if (matchMedia('(pointer: coarse)').matches) { controls.rotateSpeed = 0.5; controls.dampingFactor = 0.1; }
controls.maxPolarAngle = Math.PI * 0.49;
controls.screenSpacePanning = true;

// On phones the info card covers the bottom of the screen: render the model higher up so the room stays visible.
function shiftView() {
  const w = host.clientWidth, h = host.clientHeight;
  const card = document.getElementById('card');
  const covered = card && !card.hidden && w < 820 ? card.offsetHeight : 0;
  // presenter screen: the live board covers the right side, so centre the model in the space left of it
  const board = document.getElementById('board');
  const side = board && !board.hidden && w >= 820 ? Math.max(0, host.getBoundingClientRect().right - board.getBoundingClientRect().left) : 0;
  if (covered || side) camera.setViewOffset(w, h, side * 0.5, covered ? Math.min(covered * 0.5, h * 0.22) : 0, w, h);
  else camera.clearViewOffset();
}
function resize() {
  shiftView();
  camera.aspect = host.clientWidth / host.clientHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(host.clientWidth, host.clientHeight);
}
window.addEventListener('resize', resize);
// 12/10: no drawing while the loading screen covers the page, so a busy PC still connects to the shared store in time
// 12/10 채현 "자동 회전 안 된다": OrbitControls turned a fixed angle per frame, so on the slow presenter PC the auto-turn
// all but stopped; now it turns by elapsed time (autoRotateSpeed 1 = one turn a minute at any frame rate)
let lastFrame = 0;
// 12/11 채현 "렉": while the opaque 4-step intro covers the presenter screen, draw only twice a second (the model still
// reaches the GPU before the intro closes, but the PC is free for loading and the live connection)
let lastIntroDraw = 0;
const introUp = () => { const d = document.getElementById('intro'); return d && !d.classList.contains('out'); };
renderer.setAnimationLoop((now) => { if (!$('loading').hidden) return; if (introUp()) { if (now - lastIntroDraw < 500) return; lastIntroDraw = now; } const dt = lastFrame ? Math.min(0.1, (now - lastFrame) / 1000) : 1 / 60; lastFrame = now; if (trips.length || tripQueue.length) runTrips(); if (camTween) runCamTween(); controls.update(dt); if (flashes.size) runFlashes(); renderer.render(scene, camera); });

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
let boardHover = null; // presenter board: room whose name the pointer is on
let live = { total: 0, rooms: {}, deposits: [] }; // audience deposits: rooms[num] = {count, kg, items, next}, deposits = [{id, room, slot, code, name, researcher, dev, at, hidden}]
let picking = null;               // artifact being placed, while the user chooses a vault
let cardMode = 'room';            // what #card shows: 'room' info or 'confirm' deposit
let exploded = false;             // floors pulled apart (presenter screen)
const flashes = new Map();        // eid -> start time, green pulse after a deposit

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
  const [buf, data, , , , structBuf, coll, artBuf, siteBuf] = await Promise.all([
    fetchModel(),
    fetch(DATA_URL).then((r) => r.json()).catch(() => ({})),
    Promise.all([fetch(STRUCT_URL).then((r) => r.json()).then((j) => { structure = j; }).catch(() => {}), fetch(DESC_URL).then((r) => r.json()).then((j) => { roomDesc = j; }).catch(() => {})]),
    fetch(LOADING_URL).then((r) => r.json()).then((j) => { loading = { ...loading, ...j }; }).catch(() => {}),
    fetch(ARTIFACTS_URL).then((r) => r.json()).then((j) => { artifacts = j.items || []; }).catch(() => {}),
    fetchModel(STRUCT_MODEL_URL, () => {}).catch((e) => { console.warn('structure model', e); return null; }),
    fetch(COLLECTION_URL).then((r) => r.json()).catch(() => null),
    fetchModel(ARTIFACT_MODEL_URL, () => {}).catch(() => null),
    fetchModel(SITE_MODEL_URL, () => {}).catch((e) => { console.warn('site model', e); return null; }),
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
      // Rooms Revit couldn't close with walls come out as 4.5 m² full-height boxes (1F 로비·복도·화학전처리실-2 조각,
      // 5F 화장실·승강기·복도…): a see-through blue block in the middle of the floor, so leave them out (채현 12/10)
      if (x.space && x.area < 5) continue;
      if (x.space) {
        const obj = new THREE.Mesh(bg, spaceIdle());
        obj.userData = { eid: ci, type: SPACE };
        obj.renderOrder = 2;
        const edge = new THREE.LineSegments(new THREE.EdgesGeometry(bg, 30), new THREE.LineBasicMaterial({ color: 0x1b5fc1 }));
        edge.visible = false;
        obj.add(edge);
        spaces.set(ci, { num: x.num, name: x.name, storeyId: st.id, mesh: obj, edge, area: x.area });
        st.group.add(obj);
      } else {
        const obj = new THREE.Mesh(bg, mats[prim.material]);
        obj.userData = { type: x.kind };
        st.arch.add(obj);
      }
    }
  }
  storeys.sort((a, b) => a.id - b.id);
  addVirtualRooms();
  addRoomLabels();
  if (structBuf) addStructure(structBuf);
  if (siteBuf) addSite(siteBuf);
  if (artBuf) readArtifactMeshes(artBuf);
  buildSlots();
  prefillShelves();
  drawPlaced();

  if (SCREEN) explode(root);
  fitCamera(root, undefined, START_DIR, 0.95);
  buildFloorButtons();
  setMsg('참여 현황 연결 중…');
  store = await createStore({ onChange: onLive });
  liveTag();
  $('loading').hidden = true;
  if (SCREEN) return startScreen();
  if (ADMIN) return startAdmin();
  if (TOUR) return startTour();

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
const STRUCT_COLORS = CLEAN ? { column: 0xd3d7dc, beam: 0xdfe2e6, slab: 0xe4e6e9, wall: 0xc9cdd2, stair: 0xd6d3cc } : { column: 0xd9534f, beam: 0xf0a03c, slab: 0xc5ccd4, wall: 0x8c99a6, stair: 0xb0a48f };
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

// ---------- site plan (06_ERAC_BC_전체배치도.ifc, converted with --align so it shares the building's origin) ----------
// shown around the whole building only; hidden when one floor is opened or the floors are pulled apart
let siteRoot = null;
const SITE_COLORS = { geographicelement: 0xdcdcd6, buildingelementproxy: 0xf2f2f0 };
function addSite(buf) {
  const { gltf, acc } = parseGlb(buf);
  siteRoot = new THREE.Group();
  const mats = gltf.materials.map((m) => {
    const [r, g, b] = m.pbrMetallicRoughness.baseColorFactor;
    const earth = Math.abs(r - 0.38) < 0.03 && Math.abs(g - 0.29) < 0.03 && Math.abs(b - 0.24) < 0.03; // Revit 'Earth' = the ground itself
    if (earth) return new THREE.MeshLambertMaterial({ color: CLEAN ? 0xc3d1b4 : 0x8fb07a, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }); // muted green (채현 12/7)
    const c = new THREE.Color(r, g, b);
    if (CLEAN) c.lerp(new THREE.Color(0xf0f0ec), 0.7); // keep the Revit material hues, but quiet
    return new THREE.MeshLambertMaterial({ color: c, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 });
  });
  const massMat = new THREE.MeshLambertMaterial({ color: SITE_COLORS.buildingelementproxy, transparent: true, opacity: 0.35, depthWrite: false }); // neighbouring buildings: see-through (채현 12/7)
  for (const ni of gltf.scenes[0].nodes) for (const ci of gltf.nodes[ni].children || []) {
    const node = gltf.nodes[ci];
    const prim = gltf.meshes[node.mesh].primitives[0];
    const bg = new THREE.BufferGeometry();
    bg.setAttribute('position', new THREE.BufferAttribute(acc(prim.attributes.POSITION), 3));
    bg.setAttribute('normal', new THREE.BufferAttribute(acc(prim.attributes.NORMAL), 3));
    bg.setIndex(new THREE.BufferAttribute(acc(prim.indices), 1));
    const kind = node.extras?.kind;
    const obj = new THREE.Mesh(bg, kind === 'buildingelementproxy' ? massMat : mats[prim.material]);
    obj.userData = { type: 'site', kind };
    if (kind === 'buildingelementproxy') obj.renderOrder = 1;
    siteRoot.add(obj);
  }
  scene.add(siteRoot);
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
// one tag per room name on each floor (a room split into pieces gets one, on its largest piece); corridors,
// lifts and the wind lobby get none
const NO_TAG = /복도|ELEV|방풍실|로비/i;
function addRoomLabels() {
  // 12/10 채현: a name that appears twice on a floor gets a tag on each piece, with its room number
  // ("무기물재료보관실 301-02"); slivers under 8 m² stay untagged
  const byKey = new Map();
  for (const s of spaces.values()) {
    if (s.virtual || !s.name || NO_TAG.test(s.name)) continue;
    const k = `${s.storeyId}|${s.name}`;
    (byKey.get(k) || byKey.set(k, []).get(k)).push(s);
  }
  for (const list of byKey.values()) {
    const big = list.filter((s) => s.area >= 8);
    const tagged = big.length > 1 ? big : [list.reduce((m, s) => (s.area > m.area ? s : m))];
    for (const s of tagged) { s.label = makeLabel(tagged.length > 1 ? `${s.name} ${shortNum(s.num)}` : s.name, s.mesh.geometry, !isStorage(s.num)); s.mesh.add(s.label); }
  }
}
// room name tags (12/8 채현: a little smaller, and on every room, not only the artifact rooms).
// Artifact rooms get the dark tag; other rooms a smaller, lighter one so the vaults still stand out.
function makeLabel(text, geo, minor = false) {
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d');
  const font = `${minor ? 600 : 700} 44px -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif`;
  ctx.font = font;
  c.width = Math.ceil(ctx.measureText(text).width) + 40; c.height = 72;
  // 12/10 채현: the room chosen while storing gets an orange tag (paint(true)); paint(false) puts it back
  const paint = (on) => {
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.font = font;
    ctx.fillStyle = on ? '#ff6a13' : minor ? 'rgba(255,255,255,0.72)' : 'rgba(255,255,255,0.94)';
    ctx.beginPath(); ctx.roundRect(0, 0, c.width, c.height, 36); ctx.fill();
    ctx.fillStyle = on ? '#fff' : minor ? '#5b6472' : '#1d2530'; ctx.textBaseline = 'middle'; ctx.fillText(text, 20, 38);
  };
  paint(false);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, sizeAttenuation: false }));
  geo.computeBoundingBox();
  const b = geo.boundingBox, ctr = b.getCenter(new THREE.Vector3());
  const h = minor ? 0.019 : 0.026; // fraction of screen height, same size at any zoom
  sp.scale.set(h * c.width / c.height, h, 1);
  sp.position.set(ctr.x, b.max.y + 0.3, ctr.z);
  sp.renderOrder = minor ? 9 : 10;
  sp.userData.label = true;
  sp.userData.paint = (on) => { if (sp.userData.on === on) return; sp.userData.on = on; paint(on); tex.needsUpdate = true; sp.renderOrder = on ? 11 : minor ? 9 : 10; };
  return sp;
}


// opening view: from the entrance side, looking down a little (채현 12/7)
const START_DIR = new THREE.Vector3(-0.8, 0.75, -1.25);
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

// tapping a room: glide the camera in a little towards it (same viewing angle), ~0.6 s
let camTween = null;
function focusRoom(eid) {
  const s = spaces.get(eid);
  if (!s || SCREEN) return;
  s.mesh.geometry.computeBoundingBox();
  const box = s.mesh.geometry.boundingBox.clone().applyMatrix4(s.mesh.matrixWorld);
  const center = box.getCenter(new THREE.Vector3());
  const r = Math.max(4, box.getSize(new THREE.Vector3()).length() / 2);
  const dir = camera.position.clone().sub(controls.target).normalize();
  const dist = Math.min(camera.position.distanceTo(controls.target), r * 2.6); // only ever zooms in
  camTween = { t0: performance.now(), p0: camera.position.clone(), q0: controls.target.clone(), p1: center.clone().add(dir.multiplyScalar(dist)), q1: center };
}
function runCamTween() {
  const k = Math.min(1, (performance.now() - camTween.t0) / (camTween.dur || 600)), e = 1 - (1 - k) ** 3;
  camera.position.lerpVectors(camTween.p0, camTween.p1, e);
  controls.target.lerpVectors(camTween.q0, camTween.q1, e);
  if (k >= 1) camTween = null;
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
  if (key === 'all') return fitCamera(modelRoot, undefined, START_DIR, 0.95);
  const box = new THREE.Box3();
  for (const s of spaces.values()) if (String(s.storeyId) === key) { s.mesh.geometry.computeBoundingBox(); box.union(s.mesh.geometry.boundingBox.clone().applyMatrix4(s.mesh.matrixWorld)); }
  // 12/10 채현: every floor looks from the same side as 전체 (START_DIR), only steeper (~57°) so the rooms stay visible
  if (!box.isEmpty()) fitCamera(null, box, new THREE.Vector3(START_DIR.x, Math.hypot(START_DIR.x, START_DIR.z) * 1.55, START_DIR.z), 0.8);
}
let modelRoot = null;
function showFloor(key) {
  const changed = key !== currentFloor;
  currentFloor = key;
  if (changed && modelRoot) { modelRoot.updateMatrixWorld(true); frameFloor(key); }
  const idx = storeys.findIndex((s) => String(s.id) === key);
  if (siteRoot) siteRoot.visible = key === 'all' && !exploded;
  storeys.forEach((s, i) => {
    s.group.visible = (key === 'all' && !(SCREEN && i > screenTop())) || i <= idx; // presenter screen: up to 3F only (채현 12/7)
    // hide the slab/roof of the selected floor's ceiling: show only up to the chosen floor
    s.group.traverse((o) => {
      if (o.isSprite) { o.visible = key !== 'all' || (exploded && !SCREEN); return; } // the projector board lists the rooms; labels would pile up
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
// presenter screen: rooms are coloured by the audience's deposits only (the model's own items would drown 40 new ones),
// against the busiest room so far — pale before the talk, deepening orange as the audience fills them (채현 12/7)
const liveCount = (num) => live.rooms[num]?.count || 0;
function liveRatio(num) {
  if (!isStorage(num)) return null;
  const most = Math.max(10, ...storageSpaces().map(([, s]) => liveCount(s.num)));
  return liveCount(num) / most;
}
const liveHeat = (t) => new THREE.Color(0xffb27d).lerp(new THREE.Color(0xff6a13), Math.min(1, t * 1.6)).lerp(new THREE.Color(0xb3261e), Math.max(0, t - 0.62) / 0.38); // 1 artifact = light orange … busiest = deep red-orange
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
      else { const ok = rooms[s.num].env === picking.a.env && freeSlots(s.num) > 0; m.color.set(ok ? (CLEAN ? 0xff6a13 : 0x22a35a) : 0x9aa5b1); m.opacity = isSel ? 0.35 : ok ? 0.45 : 0.12; }
    } else if (heatOn) {
      const dim = selected && !isSel;
      if (SCREEN) {
        const r = liveRatio(s.num);
        const has = r !== null && liveCount(s.num) > 0;
        if (r === null) { m.color.set(0xd5d9de); m.opacity = 0.12; }
        else if (!has) { m.color.set(0xe4e2df); m.opacity = 0.4; }
        else { m.color.copy(liveHeat(Math.sqrt(r))); m.opacity = 0.62 + 0.3 * r; }
        m.depthTest = !has; // a room holding the audience's artifacts reads through walls and the floor above
        s.edge.visible = false; s.edge.material.depthTest = true;
        const focus = boardHover ?? selected;
        if (eid === focus) { // named on the board: bright, through everything, outlined
          m.color.set(0xff6a13); m.opacity = 0.92; m.depthTest = false;
          s.edge.visible = true; s.edge.material.color.set(0xe02424); s.edge.material.depthTest = false;
        } else if (focus != null) { // 12/9 채현: the other rooms go quiet so only that one shows
          m.color.set(0xdcdcdc); m.opacity = r === null ? 0.06 : 0.14; m.depthTest = true;
        }
        continue;
      }
      const r = ratio(s.num);
      if (r === null) { m.color.set(0xb8c2cc); m.opacity = isSel ? 0.2 : dim ? 0.2 : 0.35; }
      else { m.color.copy(heatColor(r)); m.opacity = isSel ? 0.3 : dim ? 0.35 : 0.6; } // selected: see-through + outline, so the shelves inside show (채현 12/7)
    } else {
      m.color.set(0x1b5fc1);
      m.opacity = isSel ? 0.42 : 0.05;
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
  if (hit?.object.userData.dep && !picking) return showDepositInfo(hit.object.userData.dep);
  if (picking) {
    if (eid && isStorage(spaces.get(eid).num)) tryRoom(eid);
    else if (eid) toast('수장고가 아닌 실이에요. 색이 칠해진 수장고를 골라주세요');
    return;
  }
  if (eid) { selectSpace(eid); focusRoom(eid); }
  else if (!hit) closeCard();
});

// 12/10 채현: room climate shown like a live sensor readout, the same on every device.
// No server: the value is a pure function of (room number, 3-second time slot), so every phone and the
// presenter screen show the same numbers at the same moment (as long as their clocks are right).
const CLIMATE_STEP = 3000;
let climateTimer = null;
const hash01 = (str) => { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15; return (h >>> 0) / 4294967296; };
function climateAt(c, num, slot) {
  const rhMid = (c.rh0[0] + c.rh0[1]) / 2, rhHalf = (c.rh0[1] - c.rh0[0]) / 2;
  const p1 = hash01(num + 'a') * 6.283, p2 = hash01(num + 'b') * 6.283, p3 = hash01(num + 'c') * 6.283, p4 = hash01(num + 'd') * 6.283;
  // slow waves + a little per-slot jitter, all kept in the middle of the recommended range
  const t = c.t0 + 0.8 * Math.sin(slot * 0.021 + p1) + 0.35 * Math.sin(slot * 0.13 + p2) + (hash01(`${num}t${slot}`) - 0.5) * 0.2;
  const rh = rhMid + rhHalf * (0.35 * Math.sin(slot * 0.017 + p3) + 0.15 * Math.sin(slot * 0.11 + p4)) + (hash01(`${num}h${slot}`) - 0.5) * 0.4;
  return { t, rh };
}
function liveClimate(c, num) {
  clearTimeout(climateTimer);
  const wrap = el('div', 'sensor');
  const head = el('div', 'sensor-head');
  head.append(el('i', 'dot'), el('span', null, '실시간 센서'), el('span', 'sensor-time', ''));
  const cell = (label, unit) => { const d = el('div', 'sensor-cell'); const v = el('b', null, ''); d.append(el('span', null, label), v, el('em', null, unit)); return [d, v]; };
  const [tCell, tVal] = cell('온도', '°C');
  const [hCell, hVal] = cell('습도', '%');
  const row = el('div', 'sensor-row'); row.append(tCell, hCell);
  const ok = el('span', 'sensor-ok', '권장 범위 안 · 정상');
  wrap.append(head, row, ok);
  const draw = (flash) => {
    const slot = Math.floor(Date.now() / CLIMATE_STEP);
    const v = climateAt(c, String(num), slot);
    tVal.textContent = v.t.toFixed(1); hVal.textContent = v.rh.toFixed(1);
    const n = new Date(slot * CLIMATE_STEP);
    head.lastChild.textContent = `${String(n.getHours()).padStart(2, '0')}:${String(n.getMinutes()).padStart(2, '0')}:${String(n.getSeconds()).padStart(2, '0')} 갱신`;
    if (flash) { wrap.classList.remove('tick'); void wrap.offsetWidth; wrap.classList.add('tick'); }
  };
  const tick = () => {
    if (!wrap.isConnected) return;
    draw(true);
    climateTimer = setTimeout(tick, CLIMATE_STEP - (Date.now() % CLIMATE_STEP) + 20); // fire right after the next 3-second boundary
  };
  draw(false);
  climateTimer = setTimeout(tick, CLIMATE_STEP - (Date.now() % CLIMATE_STEP) + 20);
  return wrap;
}

let cardTab = 'room', cardTabRoom = null;
function selectSpace(eid) {
  selected = eid;
  cardMode = 'room';
  paintSpaces();
  const s = spaces.get(eid);
  const st = storeys.find((x) => x.id === s.storeyId);
  const base = rooms[s.num] || {};
  const lv = live.rooms[s.num];
  const d = { ...base, count: roomCount(s.num) };
  $('cTag').textContent = isStorage(s.num) ? `수장고 · ${ENV[base.env] || ''}` : base.tagOnly ? '선택한 실' : '선택한 실 · IfcSpace';
  $('cNote').hidden = true; // 12/10 채현: no prototype / made-up-numbers note
  $('cName').textContent = s.name;
  $('cFloor').textContent = `${st ? st.name + ' · ' : ''}${base.tagOnly ? '' : `${s.virtual ? '실 번호' : 'IFC 실 번호'} ${s.num} · `}${s.area.toFixed(1)} m²`;
  const body = $('cBody');
  body.replaceChildren();
  $('card').classList.remove('tabbed');
  if (isStorage(s.num)) {
    // 12/10 채현: storage cards have two tabs — 실 정보 (live sensor + floor load) / 유물 정보 (what sits on the shelves)
    if (cardTabRoom !== eid) { cardTabRoom = eid; cardTab = 'room'; }
    const roomPart = el('div'), artPart = el('div');
    const c = CLIMATE[base.env];
    const env = el('div', 'env climate');
    if (c) {
      env.classList.add('sensor-box');
      env.append(liveClimate(c, s.num));
    } else env.append(el('b', null, '권장 온습도: 공식 기준 확인 중'), el('small', null, '뼈(인골)는 국립중앙박물관 수장고 기준표에 항목이 없어 출처를 찾는 중이에요'));
    roomPart.appendChild(env);
    if (d.zone && structure?.zones?.[d.zone]) {
      roomPart.appendChild(el('div', 'part-cap', '적재 하중'));
      roomPart.appendChild(structureSection(d.zone, s, d));
    } else if (slotsByRoom.has(s.num)) roomPart.appendChild(capBar(s.num));
    artPart.appendChild(artifactTable(s.num, d.count));
    const tabs = el('div', 'tabs');
    const parts = { room: roomPart, art: artPart };
    const mkTab = (key, label) => {
      const t = el('button', key === cardTab ? 'on' : null, label);
      t.type = 'button';
      t.addEventListener('click', () => {
        cardTab = key;
        tabs.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === t));
        for (const [k, part] of Object.entries(parts)) part.hidden = k !== key;
        shiftView();
      });
      tabs.appendChild(t);
    };
    mkTab('room', '실 정보');
    mkTab('art', '유물 정보');
    for (const [k, part] of Object.entries(parts)) part.hidden = k !== cardTab;
    roomPart.className = 'tab-part'; artPart.className = 'tab-part';
    body.append(tabs, roomPart, artPart);
    $('card').classList.add('tabbed'); // 12/10 채현: fixed card size, only the tab content scrolls
  } else if (!d.count) {
    body.appendChild(el('div', 'empty', describeRoom(s.name)));
  } else {
    const grid = el('div', 'grid');
    const b = el('div', 'box'); b.append(el('div', 'l', '보관 유물'), el('div', 'n', `${d.count.toLocaleString('ko-KR')}점`)); grid.appendChild(b);
    body.appendChild(grid);
    if (d.items?.length) {
      const chips = el('div', 'chips');
      for (const [n, c] of d.items) { const sp = el('span', null, `${n} ${c.toLocaleString('ko-KR')}`); if (catColor[n]) sp.style.borderColor = catColor[n]; chips.appendChild(sp); }
      body.appendChild(chips);
    }
  }
  $('card').hidden = false;
  document.body.classList.add('card-open');
  shiftView();
}
// "적재 하중" block: the slab's max allowable load is the ceiling; how much of it the artifacts use, and what is left
function structureSection(zoneKey, s, d) {
  const z = structure.zones[zoneKey];
  const EMOJI = /^(?:[\p{Extended_Pictographic}\uFE0F\u200D]+\s*)+/u;
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = CLEAN ? String(text).replace(EMOJI, '') : text; return e; };
  const fmt = (n, k = 1) => n.toLocaleString('ko-KR', { maximumFractionDigits: k, minimumFractionDigits: k });
  const A = s.area;
  const items = d.items || [];
  const L = roomLoad(s.num, A);
  const artKg = L.baseKg + L.liveKg;
  const rackT = furniture(s.num).kg / 1000;            // shelf units / cabinets, data/loading.json
  const usedT = rackT + artKg / 1000;
  const main = items[0];
  const mainKg = main ? (loading.unitKg[main[0]] ?? loading.defaultKg) : loading.defaultKg;

  const sec = el('div', 'struct');
  const gaugeBox = el('div', 'gauge-box');
  sec.append(gaugeBox); // 12/10 채현: the building is built — one reinforcement ratio per zone, no picking
  sec.appendChild(el('div', 'note', `구역 ${zoneKey} · 설계 철근비 ρ ${L.rho}% · 수용하중: Robot 해석 · 면적: IFC 실 형상`));

  const draw = (i) => {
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
    row('선반·캐비닛 자중', `${fmt(rackT)} t`);
    row('유물 하중', `${fmt(artKg / 1000)} t`);
    if (capT > usedT) {
      const leftT = capT - usedT;
      row('추가 적재 가능', `${fmt(leftT)} t${main ? ` ≈ ${main[0]} ${Math.floor((leftT * 1000) / mainKg).toLocaleString('ko-KR')}점` : ''}`, 'good');
    } else {
      row('초과 하중', `${fmt(usedT - capT)} t → 철근비를 올리거나 적재를 줄여야 해요`, 'bad');
    }
    gaugeBox.appendChild(rows);
  };
  draw(zoneRho(z).i);
  return sec;
}

function closeCard() {
  selected = null;
  cardMode = 'room';
  $('card').hidden = true;
  document.body.classList.remove('card-open');
  shiftView();
  paintSpaces();
  if (SCREEN) drawBoard(live, []);
}
$('cardClose').addEventListener('click', closeCard);
$('guideOk').addEventListener('click', () => {
  $('guide').hidden = true;
  try { localStorage.setItem('guideSeen', '1'); } catch {}
});

// ---------- shelves: where stored artifacts go ----------
// collection.json comes from the IFC: every shelf with its board heights, and the artifacts already on them.
// Each board is cut into slots; slots under an existing artifact are taken. The server gives every deposit a slot
// number (the room's n-th free slot), so every phone and the presenter screen draw the same shelves.
let collection = null;
const catColor = {};
const SLOT_W = 0.3;
const placedTypes = {}; // num -> {artifact type name: count} already on the shelves in the Revit model
const placedByRoom = {}; // num -> artifacts already on the shelves in the Revit model
// rooms with no IfcSpace geometry get a box from rooms.json (the shelves' footprint); what stands inside belongs to it
function inPoly(x, z, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
function virtualRoomAt(x, y, z) {
  for (const [num, r] of Object.entries(rooms)) {
    if (!r?.poly || !r.storage) continue; // name-only stand-ins (tagOnly) hold no shelves
    if (Math.abs(y - r.floor) < 1.6 && inPoly(x, z, r.poly)) return num;
  }
  return null;
}
function useCollection(c) {
  collection = c;
  for (const k of c.categories) catColor[k.name] = k.color;
  const at = (o) => [(o.mn[0] + o.mx[0]) / 2, o.mn[1], (o.mn[2] + o.mx[2]) / 2];
  for (const sh of c.shelves) if (!sh.room) sh.room = virtualRoomAt(...at(sh));
  for (const a of c.placed) if (!a.room) a.room = virtualRoomAt(...at(a));
  // a stand-in room with cabinets but no shelves: the cabinet tops become its storage boards
  const shelved = new Set(c.shelves.map((sh) => sh.room));
  for (const t of c.tables || []) {
    const room = t.room || virtualRoomAt(...at(t));
    if (room && rooms[room]?.poly && !shelved.has(room)) c.shelves.push({ ...t, room, tiers: [t.mx[1]], top: t.mx[1] + 0.6, cabinet: true });
  }
  // what is already on the shelves becomes the room's starting stock
  const per = {};
  for (const a of c.placed) if (a.room) (per[a.room] ||= {})[a.cat] = (per[a.room][a.cat] || 0) + 1;
  for (const a of c.placed) if (a.room) { const t = (placedTypes[a.room] ||= {}); t[a.name] = (t[a.name] || 0) + 1; }
  for (const [num, cats] of Object.entries(per)) {
    const r = (rooms[num] ||= {});
    r.items = Object.entries(cats).sort((a, b) => b[1] - a[1]);
    r.count = r.items.reduce((t, [, n]) => t + n, 0);
    placedByRoom[num] = r.count;
  }
}
// stand-in for a storage room the IFC has no geometry for: a prism on the room's outline (lined up with the walls)
function addVirtualRooms() {
  for (const [num, r] of Object.entries(rooms)) {
    if (!r?.poly) continue;
    const st = storeys.reduce((b, s) => (Math.abs(s.elevation - r.floor) < Math.abs(b.elevation - r.floor) ? s : b), storeys[0]);
    const h = 2.6;
    const shape = new THREE.Shape(r.poly.map(([x, z]) => new THREE.Vector2(x, -z)));
    const bg = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false }).rotateX(-Math.PI / 2).translate(0, r.floor, 0);
    const key = `v:${num}`;
    const obj = new THREE.Mesh(bg, spaceIdle());
    obj.userData = { eid: key, type: SPACE };
    obj.renderOrder = 2;
    const edge = new THREE.LineSegments(new THREE.EdgesGeometry(bg), new THREE.LineBasicMaterial({ color: 0x1b5fc1 }));
    edge.visible = false;
    const label = makeLabel(r.name, bg, !r.storage);
    obj.add(edge, label);
    const area = Math.abs(r.poly.reduce((t, [x, z], i) => { const [x2, z2] = r.poly[(i + 1) % r.poly.length]; return t + x * z2 - x2 * z; }, 0)) / 2;
    spaces.set(key, { num, name: r.name, storeyId: st.id, mesh: obj, edge, area, virtual: true, label });
    st.group.add(obj);
  }
}
const spaceByNum = (num) => [...spaces.values()].find((x) => x.num === num);
const eidByNum = (num) => [...spaces].find(([, x]) => x.num === num)?.[0];

const slotsByRoom = new Map(); // num -> [{x, y, z, w, d, h, tier}]
function buildSlots() {
  if (!collection) return;
  const byRoom = new Map();
  for (const sh of collection.shelves) if (sh.room) (byRoom.get(sh.room) || byRoom.set(sh.room, []).get(sh.room)).push(sh);
  for (const [num, list] of byRoom) {
    const floorY = Math.min(...list.map((sh) => sh.mn[1]));
    const slots = [];
    list.forEach((sh) => {
      // shelf frame: centre, turn, length, depth (older collection.json: axis-aligned box)
      const alongX = sh.mx[0] - sh.mn[0] >= sh.mx[2] - sh.mn[2];
      const ang = sh.ang ?? (alongX ? 0 : Math.PI / 2);
      const len = sh.len ?? (alongX ? sh.mx[0] - sh.mn[0] : sh.mx[2] - sh.mn[2]);
      const depth = sh.dep ?? (alongX ? sh.mx[2] - sh.mn[2] : sh.mx[0] - sh.mn[0]);
      const [cx, cz] = sh.c ?? [(sh.mn[0] + sh.mx[0]) / 2, (sh.mn[2] + sh.mx[2]) / 2];
      const ux = Math.cos(ang), uz = Math.sin(ang);
      const n = Math.max(1, Math.floor(len / SLOT_W));
      const tiers = sh.tiers.slice();
      tiers.forEach((h, ti) => {
        const clear = (tiers[ti + 1] ?? sh.top ?? sh.mx[1]) - h; // free height above this board
        for (let k = 0; k < n; k++) {
          const off = ((k + 0.5) / n - 0.5) * len;
          const x = cx + ux * off, z = cz + uz * off;
          const taken = collection.placed.some((a) => a.room === num && a.mn[1] < h + 0.15 && a.mx[1] > h && x > a.mn[0] - 0.05 && x < a.mx[0] + 0.05 && z > a.mn[2] - 0.05 && z < a.mx[2] + 0.05);
          if (!taken && clear > 0.12) slots.push({ x, y: h, z, rot: ang, w: Math.min(len / n, SLOT_W) * 0.85, d: depth * 0.8, h: Math.min(clear - 0.04, 0.3), tier: ti + 1 });
        }
      });
    });
    // fill the top boards first: the 3D view looks down on the shelves, so those are the ones people can see
    slots.sort((a, b) => b.y - a.y || a.x - b.x || a.z - b.z);
    slotsByRoom.set(num, slots);
  }
}
// starting stock (12/8 채현: the vaults should look fuller before the audience starts): every client fills the same
// free slots with the room's own kind of artifacts — a fixed shuffle per room, so phones and the presenter screen agree
// and the audience's slot numbers still mean the same slot. Filled up to loading.prefill.pct % of the room's
// gauge, never more than loading.prefill.share of its free slots, so there is always room left to store.
function prefillShelves() {
  const P = { pct: 40, share: 0.45, ...(loading.prefill || {}) };
  if (!P.pct) return;
  const byEnv = {}, nameOf = {};
  for (const p of collection.placed) nameOf[p.type] ||= p.name; // same wording as the Revit-placed ones ("금속 청동등")
  for (const a of artifacts) (byEnv[a.env] ||= []).push(a);
  for (const [num, slots] of slotsByRoom) {
    const pool = byEnv[rooms[num]?.env];
    if (!pool?.length || !slots.length) continue;
    let seed = [...num].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const c = capacity(num);
    let budget = (c.capKg * P.pct) / 100 - c.usedKg + c.addKg; // what the model already holds counts too
    const order = slots.map((_, i) => [rnd(), i]).sort((x, y) => x[0] - y[0]).map(([, i]) => i);
    const take = new Set(), added = [];
    for (const i of order) {
      if (take.size >= slots.length * P.share) break;
      const a = pool[Math.floor(rnd() * pool.length)];
      const w = loading.unitKg[a.cat] ?? loading.defaultKg;
      if (w > budget) continue;
      const sl = slots[i], shape = artGeo[a.model];
      if (!shape) continue;
      const [sx, sy, sz] = shape.size;
      const k = Math.min(1, sl.w / sx, sl.h / sy, sl.d / sz, sl.w / sz, sl.d / sx);
      const hx = (Math.max(sx, sz) * k) / 2;
      const p = { room: num, name: nameOf[a.model] || a.name, type: a.model, cat: a.cat, preset: true, mn: [sl.x - hx, sl.y, sl.z - hx], mx: [sl.x + hx, sl.y + sy * k, sl.z + hx] };
      collection.placed.push(p); added.push(p);
      budget -= w;
      take.add(i);
    }
    if (!take.size) continue;
    slotsByRoom.set(num, slots.filter((_, i) => !take.has(i)));
    // the room's starting stock and type list include them
    const r = rooms[num], per = Object.fromEntries(r.items || []), t = (placedTypes[num] ||= {});
    for (const p of added) { per[p.cat] = (per[p.cat] || 0) + 1; t[p.name] = (t[p.name] || 0) + 1; }
    r.items = Object.entries(per).sort((x, y) => y[1] - x[1]);
    r.count = r.items.reduce((s, [, n]) => s + n, 0);
    placedByRoom[num] = r.count;
  }
}
const depositGroup = new THREE.Group();
const catMats = {}, mineMats = {};
const catMat = (cat) => catMats[cat] ||= new THREE.MeshLambertMaterial({ color: catColor[cat] || '#619e75', emissive: catColor[cat] || '#619e75', emissiveIntensity: 0.25, side: THREE.DoubleSide, flatShading: true });
const mineMat = (cat) => mineMats[cat] ||= new THREE.MeshLambertMaterial({ color: catColor[cat] || '#619e75', emissive: 0xff7a1a, emissiveIntensity: 0.55, side: THREE.DoubleSide, flatShading: true });
const outlineMat = new THREE.LineBasicMaterial({ color: 0xff6a00 });
const sizeFor = (kg) => (kg < 1 ? 0.6 : kg < 5 ? 0.75 : kg < 20 ? 0.9 : 1);

// real artifact shapes: one mesh per Revit family, origin at the bottom centre, real size in metres
const artGeo = {}; // type -> {geo, size:[x,y,z], edges}
function readArtifactMeshes(buf) {
  const { gltf, acc } = parseGlb(buf);
  for (const node of gltf.nodes) {
    const prim = gltf.meshes[node.mesh].primitives[0];
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(acc(prim.attributes.POSITION), 3));
    geo.setIndex(new THREE.BufferAttribute(acc(prim.indices), 1));
    geo.computeVertexNormals();
    artGeo[node.extras.type] = { geo, size: node.extras.size, low: SC || SCREEN ? lowPoly(geo) : geo };
  }
}
// 12/11 채현: on the presenter PC (?sc / ?screen) the ~2,000 artifacts already on the shelves are a few pixels each, yet
// at ~2,800 triangles apiece they made up most of the 9 million triangles drawn every frame. Draw them from a coarse
// copy (vertex clustering on an 8-cell grid, ~150–540 triangles); the artifacts deposited live keep the full shape.
function lowPoly(geo, cells = 8) {
  const pos = geo.attributes.position.array, idx = geo.index.array;
  geo.computeBoundingBox();
  const { min, max } = geo.boundingBox;
  const s = Math.max(max.x - min.x, max.y - min.y, max.z - min.z) / cells || 1;
  const ids = new Map(), remap = new Uint32Array(pos.length / 3), sum = [];
  for (let v = 0; v < pos.length / 3; v++) {
    const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    const k = Math.floor((x - min.x) / s) + ',' + Math.floor((y - min.y) / s) + ',' + Math.floor((z - min.z) / s);
    let id = ids.get(k);
    if (id == null) { id = sum.length; ids.set(k, id); sum.push([0, 0, 0, 0]); }
    const a = sum[id]; a[0] += x; a[1] += y; a[2] += z; a[3]++;
    remap[v] = id;
  }
  const out = [], seen = new Set();
  for (let i = 0; i < idx.length; i += 3) {
    const a = remap[idx[i]], b = remap[idx[i + 1]], c = remap[idx[i + 2]];
    if (a === b || b === c || a === c) continue;
    const k = [a, b, c].sort((m, n) => m - n).join(',');
    if (seen.has(k)) continue;
    seen.add(k); out.push(a, b, c);
  }
  if (out.length < idx.length * 0.05 || out.length < 120) return geo; // too thin to cluster (the scroll): keep it as it is
  const p = new Float32Array(sum.length * 3);
  sum.forEach((a, i) => { p[i * 3] = a[0] / a[3]; p[i * 3 + 1] = a[1] / a[3]; p[i * 3 + 2] = a[2] / a[3]; });
  const low = new THREE.BufferGeometry();
  low.setAttribute('position', new THREE.BufferAttribute(p, 3));
  low.setIndex(out);
  low.computeVertexNormals();
  return low;
}
const unitBox = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0); // fallback, bottom-centred like the family meshes
const storeyOfY = (y) => storeys.reduce((b, s) => (y >= s.elevation - 0.3 ? s : b), storeys[0]);

const shelfAt = (p) => collection.shelves.find((sh) => p.x >= sh.mn[0] - 0.05 && p.x <= sh.mx[0] + 0.05 && p.z >= sh.mn[2] - 0.05 && p.z <= sh.mx[2] + 0.05 && p.y >= sh.mn[1] - 0.1 && p.y <= sh.mx[1]);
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
    const im = new THREE.InstancedMesh(shape?.low || shape?.geo || unitBox, catMat(g.cat), g.list.length);
    g.list.forEach((a, i) => {
      const d = [a.mx[0] - a.mn[0], a.mx[1] - a.mn[1], a.mx[2] - a.mn[2]];
      const pos = new THREE.Vector3((a.mn[0] + a.mx[0]) / 2, a.mn[1], (a.mn[2] + a.mx[2]) / 2);
      let scale;
      if (shape) {
        const [sx, , sz] = shape.size;
        // the placed bounding box tells which way the family is turned (0° or 90°)
        const sh = shelfAt(pos);
        if (sh?.ang != null) q.setFromAxisAngle(up, -sh.ang); // square to the shelf it stands on
        else {
          const turned = Math.abs(d[0] - sz) + Math.abs(d[2] - sx) < Math.abs(d[0] - sx) + Math.abs(d[2] - sz);
          q.setFromAxisAngle(up, turned ? Math.PI / 2 : 0);
        }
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
const myId = () => store?.uid;
let holdSince = 0; // while my own deposit is being sent, keep my newest artifacts off the shelf until the cart brings them
function drawDeposits() {
  if (!slotsByRoom.size || !modelRoot) return;
  if (!depositGroup.parent) modelRoot.add(depositGroup);
  depositGroup.clear();
  for (const dep of live.deposits) {
    const slots = slotsByRoom.get(dep.room);
    const sp = spaceByNum(dep.room);
    const sl = slots?.[dep.slot];
    if (!sl || !sp) continue;
    const st = storeys.find((x) => x.id === sp.storeyId);
    const a = artifactByCode(dep.code);
    const shape = artGeo[a?.model];
    const mine = dep.dev === myId();
    const fx = sl.w, fz = sl.d; // free space in the slot, in the shelf's own axes
    let m;
    if (shape) {
      // real size, shrunk only when it does not fit the slot (a big vase on a low board)
      const [sx, sy, sz] = shape.size;
      const k = Math.min(1, fx / sx, sl.h / sy, fz / sz, fx / sz, fz / sx);
      m = new THREE.Mesh(shape.geo, mine ? mineMat(a?.cat) : catMat(a?.cat));
      m.scale.setScalar(k);
      if (mine) m.add(new THREE.LineSegments(shape.edges ||= new THREE.EdgesGeometry(shape.geo, 35), outlineMat));
    } else {
      const k = sizeFor(a?.weightKg ?? 4);
      m = new THREE.Mesh(unitBox, mine ? mineMat(a?.cat) : catMat(a?.cat));
      m.scale.set(fx * k, sl.h * k, fz * k);
    }
    m.position.set(sl.x, sl.y + (st?.group.position.y || 0), sl.z); // + exploded floors on the presenter screen
    m.rotation.y = -(sl.rot || 0); // square to the shelf
    m.userData = { deposit: dep.room, key: dep.id, dep, hold: arriving.has(dep.id) || (holdSince && mine && dep.at >= holdSince - 5000) };
    depositGroup.add(m);
  }
  // deposits follow floor visibility like everything else
  for (const m of depositGroup.children) { const sp = spaceByNum(m.userData.deposit); m.visible = !m.userData.hold && !!sp && isVisible(sp.mesh); }
}
const freeSlots = (num) => Math.max(0, (slotsByRoom.get(num)?.length || 0) - (live.rooms[num]?.next || 0));
// load gauge of a storage room (채현 12/10): the ceiling is the slab's allowable load from the Robot analysis
// (data/structure.json, the room's zone in data/rooms.json) × the room's floor area (IFC); what is used starts with the
// furniture's own weight (shelf units / cabinets, data/loading.json) and the artifacts already on it, then the audience's
// the audience check itself still only needs a free slot
const furnitureByRoom = {};
function furniture(num) {
  if (!(num in furnitureByRoom)) {
    const list = (collection?.shelves || []).filter((sh) => sh.room === num);
    const shelves = list.filter((sh) => !sh.cabinet).length, cabinets = list.length - shelves;
    furnitureByRoom[num] = { shelves, cabinets, kg: shelves * (loading.shelfUnitKg ?? 35) + cabinets * (loading.cabinetKg ?? 60) };
  }
  return furnitureByRoom[num];
}
// the zone's reinforcement ratio: the one applied in the design, else loading.rhoDefault (undecided zones)
function zoneRho(z) {
  let i = z.rho_applied != null ? structure.rho.indexOf(z.rho_applied) : -1;
  const temp = i < 0;
  if (temp) i = Math.max(0, structure.rho.indexOf(loading.rhoDefault ?? 1.0));
  return { i, rho: structure.rho[i], temp };
}
function capacity(num) {
  const d = rooms[num] || {};
  const z = structure?.zones?.[d.zone];
  const area = spaceByNum(num)?.area || 0;
  const f = furniture(num);
  const baseKg = (d.items || []).reduce((t, [n, c]) => t + c * (loading.unitKg[n] ?? loading.defaultKg), 0);
  const addKg = live.rooms[num]?.kg || 0;
  const usedKg = f.kg + baseKg + addKg;
  if (!z || !area) return { capKg: 0, usedKg, addKg, baseKg, furnKg: f.kg, pct: 0 };
  const R = zoneRho(z);
  const capKg = (z.q_kPa[R.i] * area * 1000) / 9.81; // kN -> kg
  return { capKg, usedKg, addKg, baseKg, furnKg: f.kg, area, zone: d.zone, q: z.q_kPa[R.i], rho: R.rho, temp: R.temp, pct: capKg ? Math.min(100, (usedKg / capKg) * 100) : 100 };
}
const describeRoom = (name) => roomDesc.names?.[name] || roomDesc.rules?.find(([re]) => new RegExp(re).test(name))?.[1] || `${name}이에요.`;
const kg = (v) => (v >= 1000 ? `${(v / 1000).toLocaleString('ko-KR', { maximumFractionDigits: v < 100000 ? 1 : 0, minimumFractionDigits: v < 100000 ? 1 : 0 })} t` : `${(v < 100 ? Math.round(v * 10) / 10 : Math.round(v)).toLocaleString('ko-KR')} kg`);
const visibleDeposits = (num) => live.deposits.filter((d) => !num || d.room === num);
const shownName = (d) => (d.hidden ? '(가려진 이름)' : `'${d.name}'`);
const shownWho = (d) => (d.hidden ? '' : `${d.researcher} 연구원`);

// ---------- artifact route: loading dock → freight elevator → storage room → shelf ----------
// A cart with the artifact drives in at 1F, rides the freight elevator (shafts are closed by slabs in the model;
// the cart simply passes through), crosses to the room and sets the artifact on its shelf slot.
// Drawn on top of everything (no depth test) so the route reads through walls.
const trips = [];
const arriving = new Set(); // deposit ids whose artifact waits until the cart arrives
const routeMat = new THREE.MeshBasicMaterial({ color: 0xe02424, depthTest: false, transparent: true, opacity: 0.9 }); // route in red (채현 12/7)
const cartMat = new THREE.MeshBasicMaterial({ color: CLEAN ? 0xe02424 : 0xd9480f, depthTest: false, transparent: true });
const cartGeo = CLEAN ? new THREE.CylinderGeometry(0.42, 0.42, 0.12, 32).translate(0, 0.06, 0) : new THREE.BoxGeometry(0.9, 0.5, 0.6).translate(0, 0.25, 0);
function elevatorXZ() {
  const e = [...spaces.values()].find((x) => /화물용\s*ELEV/i.test(x.name));
  if (!e) return null;
  e.mesh.geometry.computeBoundingBox();
  const c = e.mesh.geometry.boundingBox.getCenter(new THREE.Vector3());
  return [c.x, c.z];
}
// The route follows the team's Revit review (ERAC-review.html): 1F loading entrance → freight elevator → corridors → room.
// A timetable of steps (drive, call, board, ride up, unload, drive), each with its own time, like the team's player.
const SCREEN_TRIP_MS = 6000;
const SPEED_H = 4.2, SPEED_V = 2.2; // m/s on screen (sped up from real walking pace)
function startTrip(dep, done, opts = {}) {
  const sp = spaceByNum(dep.room);
  const ev = elevatorXZ();
  const st1 = storeys.find((x) => x.name === '1F') || storeys[1] || storeys[0];
  const st = sp && storeys.find((x) => x.id === sp.storeyId);
  if (!sp || !ev || !st) { arriving.delete(dep.id); drawDeposits(); done?.(); return null; }
  // 12/11 채현 "다른 사람 수장이 시연 화면에 늦게 보인다": on the presenter screen the piece sits on its shelf at once,
  // the cart route only plays over it (phone sim still waits for the cart)
  if (!SCREEN) arriving.add(dep.id);
  drawDeposits();
  const slot = depositGroup.children.find((m) => m.userData.key === dep.id);
  sp.mesh.geometry.computeBoundingBox();
  const rc = sp.mesh.geometry.boundingBox.getCenter(new THREE.Vector3());
  const y1 = st1.elevation + st1.group.position.y + 0.3, yT = st.elevation + st.group.position.y + 0.3;
  const P = (xz, y) => new THREE.Vector3(xz[0], y, xz[1]);
  const start = rooms._start?.route || [[ev[0] - 9, ev[1]], ev];
  const lift = start[start.length - 1];
  const corridor = rooms[dep.room]?.route?.slice(1) || [[rc.x, rc.z]];
  // [point, step label, wait ms at the point]
  const plan = [];
  const go = (p, label, wait = 0) => plan.push({ p, label, wait });
  go(P(start[0], y1), '적재 카트 출발', 500);
  start.slice(1).forEach((xz) => go(P(xz, y1), '반입구 통로 이동'));
  plan[plan.length - 1].wait = 700; plan[plan.length - 1].after = '승강기 호출 · 문 열림';
  go(P(lift, yT), '승강기 상승', 700); plan[plan.length - 1].after = `${st.name} 도착 · 문 열림`;
  corridor.forEach((xz) => go(P(xz, yT), '복도로 보관실 이동'));
  if (slot) { go(slot.position.clone().setY(yT), '선반 앞 정차', 300); go(slot.position.clone(), '선반에 올리는 중'); }
  // segments with times
  const segs = [];
  let tAcc = 0;
  const add = (a, b, label, dur) => { segs.push({ a, b, label, t0: tAcc, dur }); tAcc += dur; };
  plan.forEach((q, i) => {
    if (i > 0) {
      const a = plan[i - 1].p, b = q.p;
      const dur = Math.abs(a.y - b.y) > 0.5 ? (Math.abs(b.y - a.y) / SPEED_V) * 1000 + 800 : Math.max(250, (a.distanceTo(b) / SPEED_H) * 1000);
      add(a, b, q.label, dur);
    }
    if (q.wait) add(q.p, q.p, q.after || q.label, q.wait);
  });
  // 12/11 채현 "시연 모드 동선이 느리다": the presenter screen plays each route in at most 6 s (phone sim stays ~15 s)
  const k = Math.min(1, (SCREEN ? SCREEN_TRIP_MS : 15000) / tAcc); // keep it under ~15 s
  segs.forEach((g) => { g.t0 *= k; g.dur *= k; });
  const total = tAcc * k;
  const labels = [...new Set(segs.map((g) => g.label))];
  segs.forEach((g) => { g.n = labels.indexOf(g.label); });
  // three route pieces: on 1F, up the shaft, on the room's floor — the sim shows only the piece on the floor in view
  const pts = plan.map((q) => q.p);
  const iLift = start.length - 1;
  const tube = (from, to) => {
    const path = new THREE.CurvePath();
    for (let i = from + 1; i <= to; i++) if (pts[i].distanceToSquared(pts[i - 1]) > 1e-6) path.add(new THREE.LineCurve3(pts[i - 1], pts[i]));
    if (!path.curves.length) return new THREE.Group();
    const m = new THREE.Mesh(new THREE.TubeGeometry(path, Math.max(8, path.curves.length * 16), CLEAN ? (SCREEN ? 0.14 : 0.1) : SCREEN ? 0.22 : 0.15, 6, false), routeMat);
    m.renderOrder = 20;
    return m;
  };
  const line = new THREE.Group();
  const legs = { low: tube(0, iLift), shaft: tube(iLift, iLift + 1), top: tube(iLift + 1, pts.length - 1) };
  line.add(legs.low, legs.shaft, legs.top);
  const a = artifactByCode(dep.code);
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
  cart.position.copy(pts[0]);
  modelRoot.add(line, cart);
  const trip = { key: dep.id, segs, labels, line, legs, st1, st, shown: null, cart, t0: performance.now(), dur: total, done, follow: opts.follow, onStep: opts.onStep, step: -1 };
  trips.push(trip);
  return trip;
}
// steep enough to look over one floor's walls, close enough to see the cart
const followOffset = new THREE.Vector3(6, 31, 16);
// route sim: only the floor the cart is on (no ceiling, beams or labels), so other floors never get in the way
function simFloor(t, st) {
  t.shown = st;
  if (siteRoot) siteRoot.visible = false;
  storeys.forEach((s) => {
    s.group.visible = s === st;
    if (s !== st) return;
    s.group.traverse((o) => {
      if (o.isSprite) { o.visible = false; return; }
      if (!o.isMesh) return;
      if (o.userData.type === CEILING || o.userData.kind === 'beam') o.visible = false;
      else if (o.userData.type === SPACE) o.visible = true;
    });
  });
  t.legs.low.visible = st === t.st1;
  t.legs.top.visible = st === t.st;
  for (const m of depositGroup.children) { const sp = spaceByNum(m.userData.deposit); m.visible = !m.userData.hold && !!sp && isVisible(sp.mesh); }
  $('simFloor').textContent = st.name;
}
// presenter demo: deposits wait in line and set off a little apart, at most MAX_TRIPS on screen at once,
// so 20 phones storing together give 20 routes one after another instead of 6 and the rest lost
const tripQueue = [];
const MAX_TRIPS = 8, TRIP_GAP_MS = 400; // 12/11: 0.7 s → 0.4 s apart, routes are shorter now
let lastTripStart = -1e9;
function pumpTrips(now = performance.now()) {
  while (tripQueue.length && trips.length < MAX_TRIPS && now - lastTripStart >= TRIP_GAP_MS) {
    const d = tripQueue.shift();
    if (!live.deposits.some((x) => x.id === d.id)) { arriving.delete(d.id); continue; } // deleted meanwhile
    lastTripStart = now;
    startTrip(d, null);
  }
}
function runTrips() {
  const now = performance.now();
  for (let i = trips.length - 1; i >= 0; i--) {
    const t = trips[i];
    const el = Math.min(t.dur, now - t.t0);
    const g = t.segs.find((x) => el < x.t0 + x.dur) || t.segs[t.segs.length - 1];
    const k = g.dur ? Math.min(1, (el - g.t0) / g.dur) : 1;
    const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
    t.cart.position.lerpVectors(g.a, g.b, Math.abs(g.a.y - g.b.y) > 0.5 ? e : k);
    if (t.onStep && g.n !== t.step) { t.step = g.n; t.onStep(g.n, t.labels); }
    if (t.follow) { // the camera rides along with the cart, and the floor in view changes as it climbs
      const cur = storeyOfY(t.cart.position.y - (t.st1.group.position.y || 0));
      if (cur !== t.shown) simFloor(t, cur);
      const bar = $('simBar'); if (bar) bar.style.width = `${(Math.min(1, (now - t.t0) / t.dur) * 100).toFixed(1)}%`;
      controls.target.lerp(t.cart.position, 0.12);
      camera.position.lerp(t.cart.position.clone().add(followOffset), 0.06);
    }
    if (now - t.t0 >= t.dur) {
      modelRoot.remove(t.line, t.cart);
      t.line.traverse((o) => o.geometry?.dispose());
      arriving.delete(t.key);
      trips.splice(i, 1);
      drawDeposits();
      t.done?.();
    }
  }
  pumpTrips(now);
}

// ---------- slab load of a vault (reference only: the audience check uses free shelf slots) ----------
function roomLoad(num, area) {
  const d = rooms[num] || {};
  const z = structure?.zones?.[d.zone];
  if (!z) return null;
  const baseKg = (d.items || []).reduce((t, [n, c]) => t + c * (loading.unitKg[n] ?? loading.defaultKg), 0);
  const liveKg = live.rooms[num]?.kg || 0;
  const rackT = furniture(num).kg / 1000;
  const { i, temp } = zoneRho(z);
  const capT = (z.q_kPa[i] * area) / 9.81;
  return { zone: d.zone, rho: structure.rho[i], temp, capT, rackT, baseKg, liveKg, usedT: rackT + (baseKg + liveKg) / 1000 };
}

// ---------- audience: card → name it → pick a room → store → route → reveal ----------
const artifactByCode = (code) => (code ? artifacts.find((a) => a.code === String(code).toUpperCase()) : null);
const EMOJI = /^(?:[\p{Extended_Pictographic}\uFE0F\u200D]+\s*)+/u;
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = CLEAN ? String(text).replace(EMOJI, '') : text; return e; };
const btn = (cls, text, fn) => { const b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', fn); return b; };
// 을/를 after a word: Hangul syllable with a final consonant takes 을
const eulReul = (w) => { const c = String(w).trim().slice(-1).charCodeAt(0) - 0xac00; return c >= 0 && c < 11172 && c % 28 ? '을' : '를'; };
const SLOGAN = ['Artifact Meets Architecture', '유물 정보와 건축 정보가 만나는 BIM 통합관리'];
const sloganEl = (cls = 'slogan') => { const s = el('div', cls); s.append(el('b', null, SLOGAN[0]), el('span', null, SLOGAN[1])); return s; };
const left = () => Math.max(0, LIMITS.perDevice - (store?.mine().length || 0));
const quota = () => el('div', 'quota', `이 휴대폰으로 남은 수장 ${left()}/${LIMITS.perDevice}회`);
// 12/10 UI pass: a slim 4-part progress line with the step's name, instead of four grey tabs
const STEP_NAMES = ['유물 고르기', '이름 붙이기', '보관실 고르기', '수장 확인'];
function stepsBar(n) {
  const box = el('div', 'stepper');
  const lab = el('div', 'st-lab');
  lab.append(el('b', null, `${n}/4`), el('span', null, STEP_NAMES[n - 1]));
  const bar = el('ol', 'st-seg');
  STEP_NAMES.forEach((t, i) => bar.appendChild(el('li', i + 1 <= n ? 'on' : '')));
  box.append(lab, bar);
  return box;
}
// rendered picture of the artifact's Revit family (img/art/<code>.png, made from model/artifacts.glb.gz)
function thumb(a, cls = 'thumb') {
  const w = el('span', cls);
  if (catColor[a?.cat]) w.style.setProperty('--cat', catColor[a.cat]);
  if (!a) return w;
  const img = el('img');
  img.src = `img/art/${a.code}.png`; img.alt = a.name; img.decoding = 'async';
  img.onerror = () => img.remove();
  w.appendChild(img);
  return w;
}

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
$('scanBtn').addEventListener('click', () => openPicker());

function artifactList() {
  const grid = el('div', 'art-grid');
  // no cards to hand out any more (12/8 채현): the audience picks one of the 8 artifacts here, as often as they like
  for (const a of artifacts) {
    const b = btn('art-item', null, () => (left() > 0 ? openNaming(a) : openArtifact(a)));
    const cat = el('span', 'code');
    cat.append(el('i', 'dot'), document.createTextNode(`${a.cat || a.material} · ${a.weightKg} kg`));
    if (catColor[a.cat]) cat.firstChild.style.background = catColor[a.cat];
    b.append(thumb(a), el('span', 'nm', a.name), cat);
    grid.appendChild(b);
  }
  return grid;
}
function openPicker() {
  openSheet(stepsBar(1), el('h2', null, '어떤 유물을 수장할까요?'), el('div', 'sub', '고른 유물에 이름을 붙여 원하는 보관실 선반에 올려요'), artifactList(), quota());
}

const weightClass = (kg) => (kg < 1 ? '초소형' : kg < 5 ? '소형' : kg < 20 ? '중형' : kg < 50 ? '대형' : '중량');
function artHead(a) {
  const ph = thumb(a, 'ph');
  const info = el('div');
  const tags = el('div', 'a-tags');
  tags.append(el('span', null, a.era), el('span', null, a.cat || a.material), el('span', null, `${weightClass(a.weightKg)} · 약 ${a.weightKg} kg`));
  info.append(el('h2', null, a.name), tags, el('div', 'meta', `보관: ${ENV[a.env] || ''}`));
  const head = el('div', 'art');
  head.append(ph, info);
  return head;
}
function openArtifact(a) {
  const nodes = [stepsBar(1), artHead(a), el('div', 'env', `보관 환경: ${ENV[a.env]} — ${ENV_WHY[a.env]}`)];
  if (left() <= 0) {
    nodes.push(el('div', 'env warn', `이 휴대폰으로 수장할 수 있는 ${LIMITS.perDevice}번을 모두 썼어요. 건물에서 내 유물(주황 테두리)을 찾아보세요!`));
    nodes.push(btn('btn', '내가 수장한 유물 보기', showMine));
  } else {
    nodes.push(btn('btn primary', '다음 · 유물에 이름 붙이기', () => openNaming(a)));
    nodes.push(btn('btn', '다른 유물 고르기', openPicker));
  }
  nodes.push(quota());
  openSheet(...nodes);
}

// ---- step 2: the audience names their artifact (one family IFC → many individual artifacts) ----
const BAD = ['시발', '씨발', '씨바', 'ㅅㅂ', 'ㅆㅂ', '병신', 'ㅂㅅ', '븅신', '좆', '존나', '졸라', '개새', '개색', '새끼', '쌔끼', 'ㅅㄲ', '미친놈', '미친년', '지랄', '염병', '엠창', '느금', '니미', '애미', '애비', '섹스', '보지', '자지', '꺼져', '닥쳐', '등신', '찐따', '한남', '김치녀', '일베', 'fuck', 'shit', 'bitch', 'sex', 'porn'];
const isBad = (s) => { const t = s.toLowerCase().replace(/[^\p{L}]/gu, ''); return BAD.some((w) => t.includes(w)); };
const cleanText = (s, max) => [...String(s || '').normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, '').replace(/[\p{Extended_Pictographic}️‍]/gu, '').replace(/\s+/g, ' ').trim()].slice(0, max).join('');
function field(label, max, placeholder, value) {
  const wrap = el('label', 'field');
  const top = el('div', 'f-top');
  const count = el('span', 'count', `0/${max}`);
  top.append(el('span', null, label), count);
  const input = el('input');
  input.type = 'text'; input.maxLength = max; input.placeholder = placeholder; input.value = value || '';
  input.autocomplete = 'off'; input.enterKeyHint = 'next';
  const upd = () => { count.textContent = `${[...input.value].length}/${max}`; };
  input.addEventListener('input', upd); upd();
  wrap.append(top, input);
  return { wrap, input };
}
function openNaming(a, prev = {}) {
  if (left() <= 0) return openArtifact(a);
  const n = field('유물 이름', LIMITS.nameMax, `예) 우리 동네 ${a.name}`, prev.name);
  const r = field('연구원 이름', LIMITS.researcherMax, '예) 홍길동', prev.researcher);
  const err = el('div', 'env bad'); err.hidden = true;
  const go = btn('btn primary', '다음', () => {
    const name = cleanText(n.input.value, LIMITS.nameMax), researcher = cleanText(r.input.value, LIMITS.researcherMax);
    if (isBad(name) || isBad(researcher)) { err.textContent = '쓸 수 없는 말이 들어 있어요. 다른 이름을 써 주세요'; err.hidden = false; return; }
    startPick(a, { name: name || `${a.name} #${(live.total || 0) + 1}`, researcher: researcher || '익명', typed: { name, researcher } });
  });
  n.input.addEventListener('keydown', (e) => { if (e.key === 'Enter') r.input.focus(); });
  r.input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go.click(); });
  // 12/10 UI pass: picking an artifact lands here directly (the separate info screen only shows when the 3 tries are used up)
  openSheet(stepsBar(2), artHead(a), n.wrap, r.wrap, el('div', 'hint', '비워 두면 자동으로 이름이 붙어요. 이름은 선반과 발표 화면에 보여요'), err, go, btn('btn ghost', '다른 유물 고르기', openPicker));
}

// ---- step 3: rooms ranked — right environment first, then the most free slots ----
function storageSpaces() {
  return [...spaces].filter(([, s]) => isStorage(s.num)).sort((a, b) => a[1].num.localeCompare(b[1].num));
}
// 12/9 채현: recommending the room with the most free slots sent everyone to 뼈보관실-1 (1,301 slots).
// Now: the room the audience has stored least in so far; rooms tied on that are shuffled, so people
// choosing at the same moment are spread over the rooms instead of all landing in one
function rankRooms(a) {
  return storageSpaces().map(([eid, s]) => ({ eid, s, ok: rooms[s.num].env === a.env, free: freeSlots(s.num), n: liveCount(s.num), r: Math.random() }))
    .sort((x, y) => (y.ok - x.ok) || ((y.free > 0) - (x.free > 0)) || (x.n - y.n) || (x.r - y.r));
}
function whyNot(a, num) {
  if (rooms[num].env !== a.env) return `이 유물은 ${ENV[a.env]}에 보관해야 해요 (${ENV_WHY[a.env]})`;
  if (freeSlots(num) <= 0) return '이 보관실은 선반이 가득 찼어요';
  return null;
}
function startPick(a, meta) {
  closeSheet();
  picking = { a, meta };
  document.body.classList.add('picking');
  $('pbText').replaceChildren(el('small', null, '3/4 보관실 고르기'), el('b', null, `'${meta.name}'${eulReul(meta.name)} 어디에 둘까요?`));
  const row = $('pbRooms');
  row.replaceChildren();
  const list = rankRooms(a);
  const rec = list.find((x) => x.ok && x.free > 0);
  for (const x of list) {
    const usable = x.ok && x.free > 0;
    const b = btn(x === rec ? 'rec' : usable ? '' : 'no', null, () => tryRoom(x.eid));
    if (x === rec) b.appendChild(el('em', null, '추천'));
    b.append(el('span', null, roomLabel(x.s)), el('small', null, !x.ok ? '환경 다름' : x.free > 0 ? `빈 칸 ${x.free.toLocaleString('ko-KR')}` : '만실'));
    b.dataset.eid = x.eid;
    row.appendChild(b);
  }
  $('pickBar').hidden = false;
  paintSpaces();
  if (rec) openConfirm(rec.eid);
  else { const f = list[0]; if (f) showFloor(String(f.s.storeyId)); toast('지금 이 유물을 넣을 수 있는 보관실이 없어요'); }
}
function tryRoom(eid) {
  const s = spaces.get(eid);
  const why = whyNot(picking.a, s.num);
  if (why) { toast(why); return; }
  openConfirm(eid);
}
// a room split into pieces carries its tag on one piece: light every tag with the same room number
let litLabels = [];
function lightLabel(eid) {
  const num = eid != null ? spaces.get(eid)?.num : null;
  const next = num != null ? [...spaces.values()].filter((x) => x.num === num && x.label).map((x) => x.label) : [];
  for (const sp of litLabels) if (!next.includes(sp)) sp.userData.paint(false);
  for (const sp of next) sp.userData.paint(true);
  litLabels = next;
}
function endPick() {
  lightLabel(null);
  picking = null;
  document.body.classList.remove('picking');
  $('pickBar').hidden = true;
  paintSpaces();
}
$('pbCancel').addEventListener('click', () => { const p = picking; closeCard(); endPick(); if (p) openNaming(p.a, p.meta.typed); });

// ---- step 4: confirm and store (the server decides the slot) ----
function openConfirm(eid) {
  if (!picking) return;
  const { a, meta } = picking;
  const s = spaces.get(eid);
  // 12/8: the chosen room is the dark chip in the top bar (before, the recommended one stayed dark and a tap looked dead)
  for (const b of $('pbRooms').children) {
    const on = b.dataset.eid === String(eid);
    b.classList.toggle('on', on);
    if (on) b.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }
  if (!isSpaceVisible(eid) || currentFloor !== String(s.storeyId)) showFloor(String(s.storeyId));
  selected = eid;
  lightLabel(eid);
  cardMode = 'confirm';
  paintSpaces();
  const d = rooms[s.num];
  $('card').classList.remove('tabbed');
  $('cTag').textContent = '4/4 수장 확인';
  $('cName').textContent = roomLabel(s);
  $('cFloor').textContent = `${storeys.find((x) => x.id === s.storeyId)?.name || ''} · ${ENV[d.env] || ''} · 지금 ${roomCount(s.num).toLocaleString('ko-KR')}점 보관 중`;
  const body = $('cBody');
  body.replaceChildren();
  const mini = el('div', 'cf-art');
  const mt = el('div');
  mt.append(el('b', null, `'${meta.name}'`), el('span', null, `${meta.researcher} 연구원 · ${a.name} · 약 ${a.weightKg} kg`));
  mini.append(thumb(a), mt);
  body.append(mini, el('div', 'cf-ok', `${ENV[a.env]}에 맞는 실 · 선반 빈 칸 ${freeSlots(s.num).toLocaleString('ko-KR')}개`));
  const err = el('div', 'env bad'); err.hidden = true;
  const back = btn('btn', '다른 보관실', () => { closeCard(); paintSpaces(); });
  const ok = btn('btn primary', '여기에 수장하기', () => deposit(eid, ok, err));
  const btns = el('div', 'btn-row'); btns.append(back, ok);
  body.append(err, btns);
  $('cNote').hidden = true; // 12/9 채현: route note removed from the confirm card
  $('card').hidden = false;
  document.body.classList.add('card-open');
  shiftView();
}
const ERR_TEXT = {
  limit: `이 휴대폰으로 수장할 수 있는 ${LIMITS.perDevice}번을 모두 썼어요`,
  tooFast: '방금 수장했어요. 10초 뒤에 다시 눌러 주세요',
  full: '방금 선반이 가득 찼어요. 다른 보관실을 골라 주세요',
  offline: '연결이 끊겼어요. 인터넷을 확인하고 다시 눌러 주세요',
  unsure: '저장을 아직 확인하지 못했어요. 발표 화면에 내 유물 이름이 보이면 저장된 거예요. 안 보이면 다시 눌러 주세요',
  notReady: '아직 수장을 받을 준비가 안 됐어요. 관리자 화면(?ad)에서 초기화를 먼저 해 주세요',
  'permission-denied': '서버가 이 수장을 거절했어요. 관리자 초기화가 됐는지 확인해 주세요',
};
async function deposit(eid, ok, err) {
  const { a, meta } = picking;
  const s = spaces.get(eid);
  ok.disabled = true; ok.textContent = '수장 중…'; err.hidden = true;
  // many phones at once queue up on the server: keep them waiting calmly instead of calling it a lost connection
  const slow = setTimeout(() => { ok.textContent = '저장 확인 중…'; }, 3000);
  const slower = setTimeout(() => { ok.textContent = '사람이 몰려 저장 확인 중… 조금만 기다려 주세요'; }, 12000);
  holdSince = Date.now();
  let dep;
  try {
    dep = await store.add({ room: s.num, artifact: a, name: meta.name, researcher: meta.researcher, slots: slotsByRoom.get(s.num)?.length || 0 });
  } catch (e) {
    console.warn(e);
    holdSince = 0; drawDeposits();
    clearTimeout(slow); clearTimeout(slower);
    ok.disabled = false; ok.textContent = '여기에 수장하기';
    err.textContent = ERR_TEXT[e.code] || `저장하지 못했어요. 잠시 후 다시 눌러 주세요 (${e.code || e.message || '알 수 없음'})`;
    err.hidden = false;
    if (e.code === 'full') { const p = picking; startPick(p.a, p.meta); }
    if (e.code === 'limit') { closeCard(); endPick(); openArtifact(a); }
    return;
  }
  clearTimeout(slow); clearTimeout(slower);
  arriving.add(dep.id);
  holdSince = 0;
  startSim(dep, eid);
}

// ---- step 5: the route plays full screen, the camera rides along ----
let simTrip = null;
function startSim(dep, eid) {
  closeCard(); endPick(); closeSheet();
  const sp = spaces.get(eid);
  document.body.classList.add('sim');
  $('sim').hidden = false;
  $('simTitle').textContent = `'${dep.name}' → ${roomLabel(sp)}`;
  showFloor(String(sp.storeyId));
  controls.enabled = false;
  simTrip = startTrip(dep, () => finishSim(dep, eid), { follow: true, onStep: (n, labels) => { $('simStep').textContent = `${String(n + 1).padStart(2, '0')} / ${String(labels.length).padStart(2, '0')}  ${labels[n]}`; } });
  if (!simTrip) finishSim(dep, eid);
}
$('simSkip').addEventListener('click', () => { if (simTrip) simTrip.t0 = performance.now() - simTrip.dur; });
function finishSim(dep, eid) {
  simTrip = null;
  showFloor(String(spaces.get(eid).storeyId)); // back to the normal floor view
  document.body.classList.remove('sim');
  $('sim').hidden = true;
  controls.enabled = true;
  flashes.set(eid, performance.now());
  navigator.vibrate?.([40, 60, 40]);
  showReveal(dep, eid);
}

// ---- step 6: ta-da — the room's storage info, with my artifact in it ----
function countUp(node, to, ms = 900) {
  const t0 = performance.now();
  const step = (t) => { const k = Math.min(1, (t - t0) / ms); node.textContent = Math.round(to * (1 - (1 - k) ** 3)).toLocaleString('ko-KR'); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
function capBar(num) {
  const c = capacity(num);
  const box = el('div', 'cap-box');
  const top = el('div', 'cap-top');
  top.append(el('span', null, c.capKg ? `허용하중 ${kg(c.capKg)} 중` : '적재 무게'), el('b', null, c.capKg ? `${kg(c.usedKg)} · ${c.pct.toFixed(1)}%` : `${kg(c.usedKg)} (구조 구역 없음)`));
  const bar = el('div', 'cap-bar'); const fill = el('i'); fill.style.width = `${c.pct}%`; bar.appendChild(fill);
  box.append(top, bar);
  if (c.capKg) box.appendChild(el('div', 'cap-src', `선반 자중 ${kg(c.furnKg)} + 기존 유물 ${kg(c.baseKg)}${c.addKg ? ` + 금일 수장 ${kg(c.addKg)}` : ''} · Robot 구역 ${c.zone} (${c.q} kPa, ρ ${c.rho}%) × ${Math.round(c.area)} m²`));
  if (c.addKg) box.appendChild(el('div', 'cap-add', `금일 +${kg(c.addKg)} 수장`));
  return box;
}
function recentList(num, n = 4) {
  const list = visibleDeposits(num).slice(-n).reverse();
  const box = el('div', 'recent');
  if (!list.length) return box;
  box.appendChild(el('div', 'r-cap', '최근 금일 수장 유물'));
  for (const d of list) {
    const a = artifactByCode(d.code);
    const r = el('div', 'r-row' + (d.dev === myId() ? ' mine' : ''));
    r.append(el('span', 'ic', a?.icon || '📦'), el('span', 'nm', shownName(d)), el('span', 'who', `${shownWho(d)}${d.kg != null ? ` · ${kg(d.kg)}` : ''}`));
    box.appendChild(r);
  }
  return box;
}
// 12/10 채현 (엑셀 예시): "유물 정보" = one row per artifact — 유물 / 연구원 / 무게 / 수장일자, a few rows then 더보기.
// Today's audience deposits come first (real name, researcher, weight, date). The starting stock on the shelves has no
// record of its own, so each piece gets a stable sample record (same on every device): researcher from a sample list,
// weight = the family's weight ± 20 %, date between 2024-03 and yesterday.
const SAMPLE_RESEARCHERS = ['김서연', '이도윤', '박지우', '최민준', '정하은', '강예준', '조수아', '윤시우', '장유진', '임건우'];
const stockCache = {};
function stockRows(num) {
  if (stockCache[num]) return stockCache[num];
  const unitOf = {};
  for (const a of artifacts) unitOf[a.model] = a.weightKg;
  const t0 = Date.UTC(2024, 2, 1), t1 = Date.UTC(2026, 11, 9);
  const rows = (collection?.placed || []).filter((a) => a.room === num).map((a, i) => {
    const key = `${num}#${i}`;
    const base = unitOf[a.type] ?? loading.unitKg[a.cat] ?? loading.defaultKg;
    return {
      name: a.name, cat: a.cat,
      who: SAMPLE_RESEARCHERS[Math.floor(hash01(key + 'r') * SAMPLE_RESEARCHERS.length)],
      kg: Math.max(0.1, Math.round(base * (0.8 + hash01(key + 'k') * 0.4) * 10) / 10),
      at: t0 + Math.floor(hash01(key + 'd') * (t1 - t0) / 86400000) * 86400000,
    };
  });
  rows.sort((x, y) => y.at - x.at);
  return (stockCache[num] = rows);
}
const ymd = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
let artPage = { num: null, p: 0 };
function artifactTable(num, total) {
  const PAGE = 8; // 12/10 채현: pages (쪽수) instead of growing the list
  if (artPage.num !== num) artPage = { num, p: 0 };
  const box = el('div', 'art-info');
  const aud = live.rooms[num]?.count || 0;
  const grid = el('div', 'grid');
  const cell = (label, value) => { const b = el('div', 'box'); b.append(el('div', 'l', label), el('div', 'n', value)); grid.appendChild(b); };
  cell('보관 유물', `${(total || 0).toLocaleString('ko-KR')}점`);
  cell('금일 수장', `${aud.toLocaleString('ko-KR')}점`);
  box.appendChild(grid);
  const deps = visibleDeposits(num).slice().reverse().map((d) => ({
    name: d.hidden ? '(가려진 이름)' : d.name, sub: artifactByCode(d.code)?.name, cat: artifactByCode(d.code)?.cat,
    who: d.hidden ? '-' : d.researcher, kg: d.kg, at: d.at, today: true, mine: d.dev === myId(),
  }));
  const all = deps.concat(stockRows(num));
  if (!all.length) { box.appendChild(el('div', 'r-empty', '아직 보관된 유물이 없어요')); return box; }
  const tb = el('table', 'r-table a-table');
  const head = el('tr');
  for (const h of ['유물', '연구원', '무게', '수장일자']) head.appendChild(el('th', null, h));
  tb.appendChild(el('thead')).appendChild(head);
  const tbody = tb.appendChild(el('tbody'));
  const pager = el('div', 'a-pager');
  const pages = Math.max(1, Math.ceil(all.length / PAGE));
  const go = (p) => { artPage.p = Math.max(0, Math.min(pages - 1, p)); draw(); };
  const draw = () => {
    const cur = artPage.p = Math.min(artPage.p, pages - 1);
    tbody.replaceChildren();
    for (const r of all.slice(cur * PAGE, cur * PAGE + PAGE)) {
      const tr = el('tr', [r.today ? 'today' : '', r.mine ? 'mine' : ''].join(' ').trim() || null);
      const art = el('td', 'acell');
      const nm = el('b', null, r.name);
      if (catColor[r.cat]) { const dot = el('i', 'cat-dot'); dot.style.background = catColor[r.cat]; nm.prepend(dot); }
      art.appendChild(nm);
      if (r.sub) art.appendChild(el('small', null, r.sub));
      tr.append(art, el('td', null, r.who || '-'), el('td', 'num', r.kg != null ? kg(r.kg) : '-'), el('td', 'num', r.at ? ymd(r.at) : '-'));
      tbody.appendChild(tr);
    }
    // ‹ 1 … 4 5 [6] 7 8 … 82 ›
    pager.replaceChildren();
    pager.hidden = pages <= 1;
    const pb = (label, p, cls, off) => { const x = el('button', cls, label); x.type = 'button'; x.disabled = !!off; x.addEventListener('click', () => go(p)); pager.appendChild(x); };
    pb('‹', cur - 1, 'pg-arrow', cur === 0);
    const lo = Math.max(0, Math.min(cur - 2, pages - 5)), hi = Math.min(pages - 1, lo + 4);
    if (lo > 0) { pb('1', 0, 'pg'); if (lo > 1) pager.appendChild(el('span', 'pg-gap', '…')); }
    for (let i = lo; i <= hi; i++) pb(String(i + 1), i, i === cur ? 'pg on' : 'pg');
    if (hi < pages - 1) { if (hi < pages - 2) pager.appendChild(el('span', 'pg-gap', '…')); pb(String(pages), pages - 1, 'pg'); }
    pb('›', cur + 1, 'pg-arrow', cur === pages - 1);
  };
  draw();
  const wrap = el('div', 'a-wrap');
  wrap.append(tb);
  box.appendChild(wrap);
  box.appendChild(pager);
  return box;
}

function showReveal(dep, eid) {
  const s = spaces.get(eid);
  const st = storeys.find((x) => x.id === s.storeyId);
  const a = artifactByCode(dep.code);
  const sl = slotsByRoom.get(dep.room)?.[dep.slot];
  const card = el('div', 'rv-card');
  const total = el('b', 'big', '0'), aud = el('b', 'big', '0');
  const stats = el('div', 'rv-stats');
  const s1 = el('div'); s1.append(total, el('span', null, '이 보관실 유물'));
  const s2 = el('div'); s2.append(aud, el('span', null, '금일 수장'));
  stats.append(s1, s2);
  const mineBox = el('div', 'rv-mine');
  mineBox.append(thumb(a));
  const mi = el('div');
  mi.append(el('b', null, `'${dep.name}'`), el('span', null, `${dep.researcher} 연구원 · ${kg(dep.kg)} · ${sl ? `선반 ${sl.tier}단` : '선반'}에 놓였어요`));
  mineBox.appendChild(mi);
  const chips = el('div', 'chips');
  for (const [n, c] of rooms[s.num]?.items || []) { const sp = el('span', null, `${n} ${c.toLocaleString('ko-KR')}`); if (catColor[n]) sp.style.borderColor = catColor[n]; chips.appendChild(sp); }
  for (const [code, c] of Object.entries(live.rooms[s.num]?.items || {})) { const x = artifactByCode(code); if (x && c) chips.appendChild(el('span', 'new', `${x.icon} ${x.name} ${c}`)); }
  const more = left();
  const btns = el('div', 'btn-row');
  btns.append(btn('btn', '건물 둘러보기', () => { closeReveal(); selectSpace(eid); focusRoom(eid); }));
  if (more > 0) btns.append(btn('btn primary', `다른 유물 수장 · ${more}회`, () => { closeReveal(); openPicker(); }));
  card.append(el('div', 'rv-kick', '수장 완료'), el('h2', null, roomLabel(s)), el('div', 'sub', `${st?.name || ''} · ${ENV[rooms[s.num]?.env] || ''} · 실 번호 ${s.num}`),
    mineBox, stats, capBar(s.num), chips, btns, sloganEl('slogan small'));
  $('reveal').replaceChildren(card);
  $('reveal').hidden = false;
  document.body.classList.add('reveal-open');
  countUp(total, roomCount(s.num));
  countUp(aud, live.rooms[s.num]?.count || 0);
}
function closeReveal() {
  $('reveal').hidden = true;
  document.body.classList.remove('reveal-open');
}
function showMine() {
  closeSheet();
  const list = store.mine();
  if (!list.length) return toast('아직 수장한 유물이 없어요');
  const d = list[list.length - 1];
  const eid = eidByNum(d.room);
  if (eid) { showFloor(String(spaces.get(eid).storeyId)); selectSpace(eid); }
  toast(list.map((x) => `'${x.name}' → ${roomLabel(spaceByNum(x.room) || { name: x.room })}`).join(' · '));
}
function showDepositInfo(d) {
  const a = artifactByCode(d.code);
  const t = new Date(d.at);
  toast(`${a?.icon || '📦'} ${shownName(d)}${d.hidden ? '' : ` · ${shownWho(d)}`} · ${a?.name || d.code} · ${t.getHours()}:${String(t.getMinutes()).padStart(2, '0')} 수장${d.dev === myId() ? ' · 내 유물' : ''}`);
}

let toastTimer = 0;
function toast(text) {
  const t = $('toast');
  t.textContent = text; t.hidden = false;
  t.style.animation = 'none'; void t.offsetWidth; t.style.animation = '';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
}

// pulse on a room that just received an artifact. On the presenter screen it is a big one (채현 12/7: with ~40 phones
// storing at once the colour change must read from the back of the room): a white-hot spark, a bright orange glow that
// beats with every deposit landing while it is still lit, an outline flash, then it settles into the room's new, deeper colour.
const FLASH_MS = 1600, green = new THREE.Color(0x22c55e);
const SPARK = new THREE.Color(0xfff4d6), GLOW = new THREE.Color(0xff6a13), HOTTER = new THREE.Color(0xe02424);
const pulses = new Map(); // eid -> { t0, hits } (presenter screen)
function hitRoom(eid, n = 1) {
  const now = performance.now();
  const p = pulses.get(eid);
  const lit = p && now - p.t0 < flashMs(p.hits);
  pulses.set(eid, { t0: now, hits: Math.min(8, (lit ? p.hits : 0) + n) });
  flashes.set(eid, now);
}
const flashMs = (hits) => 2400 + 500 * Math.min(hits, 6); // more deposits in a row → the room stays lit longer
function runFlashes() {
  paintSpaces();
  const now = performance.now();
  for (const [eid, t0] of flashes) {
    const s = spaces.get(eid), m = s?.mesh.material;
    if (!SCREEN) {
      const k = 1 - (now - t0) / FLASH_MS;
      if (!m || k <= 0) { flashes.delete(eid); continue; }
      m.color.lerp(green, k);
      m.opacity = Math.max(m.opacity, 0.9 * k);
      continue;
    }
    const p = pulses.get(eid) || { t0, hits: 1 };
    const age = now - p.t0, dur = flashMs(p.hits);
    if (!m || age >= dur) {
      flashes.delete(eid); pulses.delete(eid);
      if (s) { s.edge.visible = false; s.edge.material.color.set(0x1b5fc1); }
      paintSpaces();
      continue;
    }
    const k = 1 - age / dur;                                   // 1 → 0
    const glow = Math.min(1, k * 1.6);                         // holds full for the first part, then fades
    const beat = 0.8 + 0.2 * Math.cos((age / 260) * Math.PI);  // gentle throb while lit
    const c = GLOW.clone().lerp(HOTTER, Math.min(1, (p.hits - 1) / 5));  // many at once → redder
    if (age < 220) c.lerp(SPARK, 1 - age / 220);               // spark at the moment it lands
    m.color.lerp(c, glow * beat);
    m.opacity = Math.max(m.opacity, 0.95 * glow);
    s.edge.visible = glow > 0.05;
    s.edge.material.color.copy(c);
    s.edge.material.depthTest = m.depthTest = false; // while it glows it shows through the walls and the floor above
  }
  if (!flashes.size) paintSpaces();
}

// ---------- live counts ----------
let prevLoaded = false;
const seen = new Set();
function onLive(state) {
  const prev = live;
  live = { total: state.total || 0, rooms: state.rooms || {}, deposits: state.deposits || [] };
  const fresh = live.deposits.filter((d) => !seen.has(d.id));
  for (const d of live.deposits) seen.add(d.id);
  if (prevLoaded) {
    for (const [eid, s] of spaces) {
      const up = (live.rooms[s.num]?.count || 0) - (prev.rooms[s.num]?.count || 0);
      if (up > 0) { if (SCREEN) hitRoom(eid, up); else flashes.set(eid, performance.now()); }
    }
    if (SCREEN && DEMO) for (const d of fresh) tripQueue.push(d); // every deposit gets its route (12/9: past 6 at once they were dropped)
  }
  prevLoaded = true;
  const tag = liveTag();
  if (live.total > prev.total) { tag.classList.remove('bump'); void tag.offsetWidth; tag.classList.add('bump'); }
  paintSpaces();
  drawDeposits();
  if (selected && cardMode === 'room' && !$('card').hidden) selectSpace(selected);
  if (SCREEN) drawBoard(prev, prevLoaded ? fresh : []);
  if (ADMIN) drawAdmin();
}
function liveTag() {
  const tag = $('live');
  tag.hidden = false;
  tag.textContent = `🏛 금일 수장 유물 ${live.total.toLocaleString('ko-KR')}점${store?.mode === 'local' ? ' · 이 기기만' : ''}`;
  return tag;
}

// ---------- presenter screen (?screen, ?screen&demo) ----------
// The point on the projector: per-room counts and the orange shelf-capacity gauges move live.
// The 3D model behind turns slowly; the route animation plays only in demo mode.
// presenter screen shows the building only up to 3F: the storage rooms are on 2F and 3F
const screenTop = () => { const i = storeys.findIndex((s) => s.name === '3F'); return i < 0 ? storeys.length - 1 : i; };
// compile the route / cart / flash shaders before the first deposit arrives: on Windows (ANGLE → Direct3D) compiling
// a shader the first time it is drawn froze the presenter screen for a moment (12/8 채현: "렉")
function warmShaders() {
  const tmp = new THREE.Group();
  const geo = new THREE.BoxGeometry(0.1, 0.1, 0.1);
  for (const m of [routeMat, cartMat, new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true }), catMat('토기류'), mineMat('토기류')]) tmp.add(new THREE.Mesh(geo, m));
  modelRoot.add(tmp);
  try { renderer.compile(scene, camera); } catch {}
  modelRoot.remove(tmp);
}
function startScreen() {
  warmShaders();
  document.body.classList.add('screen');
  $('actions').hidden = true;
  $('board').hidden = false;
  shiftView();
  heatOn = true;
  // auto-turn with an on/off switch (12/9 채현: on by default; off = the model stays put like the other views)
  let spin = true;
  try { spin = localStorage.getItem('screenSpin') !== '0'; } catch {}
  const spinBtn = el('button', 'spin-btn');
  spinBtn.type = 'button';
  const setSpin = (on) => {
    spin = on; controls.autoRotate = on;
    spinBtn.textContent = on ? '자동 회전 켜짐' : '자동 회전 꺼짐';
    spinBtn.classList.toggle('off', !on);
    try { localStorage.setItem('screenSpin', on ? '1' : '0'); } catch {}
  };
  spinBtn.addEventListener('click', () => setSpin(!spin));
  document.body.appendChild(spinBtn);
  // entry QR in the corner (12/9 채현: her own vase-shaped QR, green; it opens https://kchco221.github.io/ERAC_VIEW/)
  const join = el('div', 'join-qr');
  const qr = el('img'); qr.src = 'img/join-qr.png'; qr.alt = '참여 QR 코드';
  join.append(qr, el('b', null, '휴대폰 카메라로 찍고'), el('span', null, '유물을 수장해 보세요'));
  // 12/11 채현: two icons beside the QR (?sc only) — ▶ plays the how-to tour again, 🖼 shows the 4-step image again
  if (SC) {
    const corner = el('div', 'sc-corner');
    const tools = el('div', 'sc-tools');
    const tool = (cls, label, fn) => { const b = el('button', 'sc-tool ' + cls); b.type = 'button'; b.title = label; b.setAttribute('aria-label', label); b.append(el('i'), el('span', null, label)); b.addEventListener('click', fn); tools.appendChild(b); };
    tool('play', '사용법 시연', replayTour);
    tool('pic', '수장 안내', () => window.showScIntro?.());
    corner.append(join, tools);
    document.body.appendChild(corner);
  } else document.body.appendChild(join);
  controls.autoRotateSpeed = 1; // one turn per minute (time-based, see the animation loop)
  setSpin(spin);
  showFloor('all');
  modelRoot.updateMatrixWorld(true);
  const shown = new THREE.Box3();
  storeys.forEach((st, i) => { if (i <= screenTop()) shown.union(new THREE.Box3().setFromObject(st.group)); });
  fitCamera(modelRoot, shown, undefined, 1.05); // a little further out: the model now has the left part of the screen
  paintSpaces();
  $('subtitle').textContent = DEMO ? '시연 모드 · 수장 동선 재생' : '실시간 유물 수장 현황';
  drawBoard(live, []);
  let rt; window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => drawBoard(live, []), 200); }); // log count follows the panel height
}
const bumped = new Map(); // room -> time its number last went up
function drawBoard(prev, fresh) {
  const b = $('board');
  const now = performance.now();
  const head = el('div', 'b-head');
  head.append(sloganEl('slogan big'), el('div', 'b-total'));
  head.lastChild.append(el('b', null, live.total.toLocaleString('ko-KR')), el('span', null, '금일 수장 유물'));
  const rows = el('div', 'b-rows');
  for (const [eid, s] of storageSpaces()) {
    const n = live.rooms[s.num]?.count || 0;
    if (n > (prev.rooms[s.num]?.count || 0)) bumped.set(s.num, now);
    const hot = now - (bumped.get(s.num) || -1e9) < 2500;
    const c = capacity(s.num);
    const r = el('div', 'b-row' + (hot ? ' hot' : '') + (eid === boardHover || eid === selected ? ' on' : ''));
    // 12/8 채현: pointing at a room name lights the room up in 3D, clicking it opens the room card
    r.addEventListener('mouseenter', () => { boardHover = eid; r.classList.add('on'); paintSpaces(); });
    r.addEventListener('mouseleave', () => { if (boardHover === eid) boardHover = null; if (eid !== selected) r.classList.remove('on'); paintSpaces(); });
    r.addEventListener('click', () => { if (selected === eid && !$('card').hidden) closeCard(); else selectSpace(eid); drawBoard(live, []); });
    const nm = el('div', 'b-name');
    nm.append(el('b', null, roomLabel(s)), el('span', null, `${storeys.find((x) => x.id === s.storeyId)?.name || ''} · ${c.capKg ? `${kg(c.usedKg)} / ${kg(c.capKg)}` : '구조 구역 없음'}`));
    const cnt = el('div', 'b-count', `+${n}`);
    const g = el('div', 'b-gauge'); const fill = el('i'); fill.style.width = `${c.pct}%`; g.appendChild(fill);
    const pct = el('div', 'b-pct', `${c.pct.toFixed(1)}%`);
    r.append(nm, g, pct, cnt);
    rows.appendChild(r);
  }
  const recent = el('div', 'b-recent');
  recent.appendChild(el('div', 'r-cap', '방금 수장된 유물'));
  for (const d of visibleDeposits().slice(-30).reverse()) { // 12/9 채현: as many as the panel has room for (trimmed below)
    const a = artifactByCode(d.code);
    const line = el('div', 'r-line' + (fresh.some((f) => f.id === d.id) ? ' new' : ''));
    line.textContent = `${a?.icon || '📦'} ${d.hidden ? '(가려진 이름)을' : `${d.researcher} 연구원이 '${d.name}'${eulReul(d.name)}`} ${roomLabel(spaceByNum(d.room) || { name: d.room })}에 수장`;
    recent.appendChild(line);
  }
  // footnote removed (12/9 채현); only the warning stays, when the shared store is not connected
  b.replaceChildren(head, rows, recent, ...(store?.mode === 'local' ? [el('div', 'b-foot', '공유 저장소 미연결 · 이 기기 기록만 표시')] : []));
  // keep only the lines that fit whole in the space left under the room list
  const bottom = recent.getBoundingClientRect().bottom;
  for (const line of [...recent.querySelectorAll('.r-line')]) if (line.getBoundingClientRect().bottom > bottom + 0.5) line.remove();
  clearTimeout(drawBoard.t);
  if ([...bumped.values()].some((t) => now - t < 2500)) drawBoard.t = setTimeout(() => drawBoard(live, []), 2600); // let the highlight fade
}

// ---------- admin (?admin): hide names, delete deposits, reset before the talk ----------
function startAdmin() {
  document.body.classList.add('admin');
  $('actions').hidden = true;
  $('admin').hidden = false;
  // 12/11: the panel covers the whole screen, but the 3D scene kept drawing behind it and on a busy PC
  // the second press of '전체 초기화' landed after the 5 s confirm window → it only re-armed, never reset
  renderer.setAnimationLoop(null);
  drawAdmin();
}
let adminArmed = 0;
// 12/11: toasts sat under this panel (z-index), so login/reset results were invisible → keep the result in the panel itself
let adminMsg = null, adminBusy = false;
const adminForm = { email: '', pw: '' };
const adminErr = (e) => ({
  'permission-denied': '권한 없음 — 관리자 로그인이 안 된 상태예요. 위에서 관리자 로그인부터 해 주세요',
  'auth/invalid-credential': '이메일 또는 비밀번호가 틀렸어요', 'auth/wrong-password': '비밀번호가 틀렸어요',
  'auth/user-not-found': '그 이메일의 관리자 계정이 없어요', 'auth/invalid-email': '이메일 형식이 틀렸어요',
  'auth/too-many-requests': '시도가 너무 많아요. 잠시 뒤 다시 해 주세요', 'auth/network-request-failed': '인터넷 연결을 확인해 주세요',
}[e?.code] || (e?.code || e?.message || '알 수 없는 오류'));
function setAdminMsg(text, kind) { adminMsg = { text, kind }; toast(text); drawAdmin(); }
function drawAdmin() {
  const box = $('admin');
  if (box.hidden) return;
  const head = el('div', 'ad-head');
  head.append(el('h2', null, '관리자'), el('span', null, store.mode === 'local' ? '연습 모드(이 기기)' : 'Firebase 공유'));
  const nodes = [head];
  const who = store.adminEmail?.() || '';
  if (store.mode === 'shared') {
    if (who) nodes.push(el('div', 'ad-status ok', `관리자 로그인됨: ${who}`));
    else {
      const email = el('input'); email.type = 'email'; email.placeholder = '관리자 이메일'; email.value = adminForm.email;
      const pw = el('input'); pw.type = 'password'; pw.placeholder = '비밀번호'; pw.value = adminForm.pw;
      email.oninput = () => { adminForm.email = email.value; };
      pw.oninput = () => { adminForm.pw = pw.value; };
      const doLogin = async () => {
        try { await store.adminLogin(email.value.trim(), pw.value); adminForm.pw = ''; setAdminMsg('관리자 로그인했어요. 이제 전체 초기화를 누를 수 있어요', 'ok'); }
        catch (e) { setAdminMsg('로그인 실패: ' + adminErr(e), 'bad'); }
      };
      pw.onkeydown = (ev) => { if (ev.key === 'Enter') doLogin(); };
      const login = btn('btn', '관리자 로그인', doLogin);
      const f = el('div', 'ad-login'); f.append(email, pw, login);
      nodes.push(f);
      nodes.push(el('div', 'ad-status bad', '아직 관리자 로그인 전이에요 (새로고침하면 다시 로그인해야 해요). 초기화·삭제는 로그인 후에만 돼요'));
    }
  }
  if (adminMsg) nodes.push(el('div', 'ad-status ' + (adminMsg.kind || ''), adminMsg.text));
  const reset = btn('btn danger', adminBusy ? '초기화하는 중…' : adminArmed > Date.now() ? '정말 전부 지울까요? 한 번 더 누르면 초기화' : `전체 초기화 (수장 ${live.total}건)`, async () => {
    if (adminBusy) return;
    if (store.mode === 'shared' && !store.adminEmail?.()) return setAdminMsg('초기화 실패: ' + adminErr({ code: 'permission-denied' }), 'bad');
    if (adminArmed < Date.now()) { adminArmed = Date.now() + 15000; drawAdmin(); setTimeout(drawAdmin, 15100); return; }
    adminArmed = 0; adminBusy = true; drawAdmin();
    try { await store.reset(); await store.seedArtifacts(artifacts); adminBusy = false; setAdminMsg(`초기화했어요 (지금 수장 ${live.total}건)`, 'ok'); }
    catch (e) { adminBusy = false; setAdminMsg('초기화 실패: ' + adminErr(e), 'bad'); }
  });
  if (adminBusy) reset.disabled = true;
  const dl = btn('btn', '수장 기록 내려받기 (JSON)', () => {
    const blob = new Blob([JSON.stringify(live, null, 1)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `erac-deposits-${new Date().toISOString().slice(0, 16)}.json`; a.click();
  });
  nodes.push(el('div', 'btn-row'));
  nodes.at(-1).append(reset, dl);
  const table = el('div', 'ad-list');
  for (const d of live.deposits.slice().reverse()) {
    const a = artifactByCode(d.code);
    const row = el('div', 'ad-row' + (d.hidden ? ' hid' : ''));
    const t = new Date(d.at);
    row.append(el('span', null, `${t.getHours()}:${String(t.getMinutes()).padStart(2, '0')}`), el('b', null, `'${d.name}'`), el('span', null, d.researcher), el('span', null, `${a?.name || d.code} → ${d.room}`),
      btn('mini', d.hidden ? '보이기' : '가리기', () => store.hide(d.id, !d.hidden).catch((e) => toast('실패: ' + (e.code || e.message)))),
      btn('mini bad', '삭제', () => store.remove(d.id).catch((e) => toast('실패: ' + (e.code || e.message)))));
    table.appendChild(row);
  }
  if (!live.deposits.length) table.appendChild(el('div', 'sub', '아직 수장 기록이 없어요'));
  nodes.push(table);
  box.replaceChildren(...nodes);
}


// ---------- ?sc how-to tour (채현 12/11) ----------
// Plays on the real site with live data: a pointer glides to each button and presses it, as a person would.
// Auto: 전체 turns 5 s → 지하층·1F·2F·3F·지붕층 3 s each → back to 2F → 보관 현황 10 s → off → 뼈보관실-1 10 s →
// 유물 정보 tab 13 s → 유물 수장하기 → the 4-step image (reload into ?sc). Default: every step waits for a click / → / Space;
// with ?sc&auto the timers run (a click still skips ahead). Esc jumps to the end.
// ▶ on the ?sc presenter screen (or T): play the tour again in this tab
function replayTour() { try { sessionStorage.removeItem('scTourDone'); } catch {} location.replace(location.pathname + '?sc'); }
if (SC && !TOUR) window.addEventListener('keydown', (e) => {
  if ((e.key === 't' || e.key === 'T' || e.key === 'ㅅ') && !e.target.closest?.('input, textarea')) replayTour();
});
function startTour() {
  $('guide').hidden = true;
  const shield = el('div', 'tour-shield'); // the audience's view stays untouched by stray mouse moves
  const ptr = el('div', 'tour-ptr');
  document.body.append(shield, ptr);
  let next = null, timer = 0, ended = false, queued = false;
  // a click while the pointer is still moving is kept (one at most) and used by the next step, so no click is lost
  const go = (byUser) => { clearTimeout(timer); const f = next; next = null; if (f) f(); else if (byUser === true) queued = true; };
  const hold = (ms) => new Promise((res) => {
    if (queued) { queued = false; return res(); }
    next = res; if (!TOUR_CLICK || ms === 0) timer = setTimeout(go, ms);
  });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  shield.addEventListener('click', () => go(true));
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { ended = true; go(); return finish(); }
    if (e.key === ' ' || e.key === 'Enter' || e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); go(true); }
  });
  // pointer: glide to a screen point, then a press ripple
  const moveTo = async (x, y) => { ptr.classList.add('on'); ptr.style.transform = `translate(${x}px, ${y}px)`; await sleep(750); };
  const press = async () => { ptr.classList.remove('press'); void ptr.offsetWidth; ptr.classList.add('press'); await sleep(250); };
  const centre = (node) => { const r = node.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
  ptr.style.transform = `translate(${innerWidth * 0.62}px, ${innerHeight * 0.72}px)`;
  // the camera jumps inside showFloor; turn that jump into a slow glide
  const glide = (fn, dur = 1300) => {
    const p0 = camera.position.clone(), q0 = controls.target.clone();
    fn();
    if (p0.distanceTo(camera.position) + q0.distanceTo(controls.target) < 1e-3) return;
    camTween = { t0: performance.now(), dur, p0, q0, p1: camera.position.clone(), q1: controls.target.clone() };
    camera.position.copy(p0); controls.target.copy(q0);
  };
  const clickNode = async (node, act = () => node.click()) => { if (!node) return; await moveTo(...centre(node)); await press(); glide(act); };
  const floorBtn = (name) => { const st = storeys.find((s) => s.name === name); return st && document.querySelector(`#floors button[data-key="${st.id}"]`); };
  function finish() {
    try { sessionStorage.setItem('scTourDone', '1'); } catch {}
    location.replace(location.pathname + '?sc'); // same tab, same ?sc: the 4-step image shows first, the presenter screen loads behind
  }
  const run = async () => {
    // 1. 전체 view turning, ~100° over 5 s (time-based, so a slow PC turns the same amount)
    ptr.classList.remove('on');
    let spinning = true;
    const t0 = performance.now(), rate = (Math.PI * 0.55) / 5000;
    let last = t0;
    const spin = (t) => {
      if (!spinning) return;
      const off = camera.position.clone().sub(controls.target);
      off.applyAxisAngle(new THREE.Vector3(0, 1, 0), rate * Math.min(t - last, 5000 - (last - t0)) * (t - t0 < 5000 ? 1 : 0));
      camera.position.copy(controls.target).add(off);
      last = t;
      if (t - t0 < 5000) requestAnimationFrame(spin);
    };
    requestAnimationFrame(spin);
    await hold(5000); spinning = false;
    // 2. floors from the bottom, 3 s each
    for (const f of ['지하층', '1F', '2F', '3F', '지붕층']) {
      if (ended) return;
      await clickNode(floorBtn(f));
      await hold(3000 + 1300);
    }
    if (ended) return;
    // 3. back to 2F, 보관 현황 on for 10 s, then off
    await clickNode(floorBtn('2F')); await hold(1800);
    if (ended) return;
    await clickNode($('heatBtn')); await hold(10000);
    if (ended) return;
    await clickNode($('heatBtn')); await hold(1200);
    if (ended) return;
    // 4. 뼈보관실-1: point at the room in the model and open its card, 10 s
    const room = [...spaces.entries()].find(([, s]) => s.name === '뼈보관실-1' && !s.virtual) || [...spaces.entries()].find(([, s]) => s.name === '뼈보관실-1');
    if (room) {
      const [eid, s] = room;
      s.mesh.geometry.computeBoundingBox();
      const c = s.mesh.geometry.boundingBox.clone().applyMatrix4(s.mesh.matrixWorld).getCenter(new THREE.Vector3()).project(camera);
      const r = renderer.domElement.getBoundingClientRect();
      await moveTo(r.left + (c.x + 1) / 2 * r.width, r.top + (1 - c.y) / 2 * r.height);
      await press();
      selectSpace(eid); focusRoom(eid);
    }
    await hold(10000);
    if (ended) return;
    // 5. 유물 정보 tab, 13 s
    await clickNode([...document.querySelectorAll('#cBody .tabs button')].find((b) => b.textContent.includes('유물 정보')));
    await hold(13000);
    if (ended) return;
    // 6. 유물 수장하기 → the 4-step image
    await moveTo(...centre($('scanBtn'))); await press(); await sleep(350);
    finish();
  };
  // the tour starts with the first click (or key) on the site view
  next = () => { queued = false; run(); };
}

window.__viewer = { selectSpace, eidByNum, camera, controls, artGeo, spaces, THREE, storeys, depositGroup, slotsByRoom, get live() { return live; }, get store() { return store; } };
load().catch((err) => {
  console.error(err);
  setMsg(`모델을 불러오지 못했어요: ${err.message}`);
  document.querySelector('.spinner')?.remove();
});
