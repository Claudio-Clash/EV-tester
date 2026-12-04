import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { GRAVITY, PhysicsSimulation, heatColor } from './simulation.mjs';
import { PROJECT_VERSION, SUPPORTED_VERSIONS, applyTransform, migrateLegacyGeometry, restoreJoint, serializeJoint, serializePartObject, serializeTransform } from './project-model.mjs';

const PITCH = 8;
const BEAM_THICKNESS = 7.8;
const PICK_PART_OPTION = '__pick_part__';
const PROJECT_DB_NAME = 'benchcad-projects';
const PROJECT_DB_VERSION = 1;
const scene = new THREE.Scene();
scene.background = new THREE.Color('#f1f3f7');
const savedTheme = localStorage.getItem('benchcad-theme');
document.documentElement.dataset.theme = savedTheme === 'dark' ? 'dark' : 'light';
let currentProjectId = null;
let currentProjectName = '';
let projectDialogMode = 'create';
let projectDatabasePromise;
const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100000);
camera.position.set(145, 130, 180);

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.2;
renderer.domElement.setAttribute('aria-label', 'Interactive 3D assembly viewport');
document.querySelector('#viewport').prepend(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.target.set(0, 0, 0);
controls.minDistance = 10;
controls.maxDistance = 10000;
scene.add(new THREE.HemisphereLight(0xffffff, 0x929bb0, 2.1));
const keyLight = new THREE.DirectionalLight(0xffffff, 2.4);
keyLight.position.set(120, 180, 130);
scene.add(keyLight);
const fillLight = new THREE.DirectionalLight(0xffffff, 1.2);
fillLight.position.set(-100, 80, -110);
scene.add(fillLight);

let grid = new THREE.GridHelper(400, 40, 0xc3cad6, 0xe0e4eb);
grid.position.y = -0.5;
scene.add(grid);
const axisX = new THREE.AxesHelper(55);
axisX.material.transparent = true;
axisX.material.opacity = 0.36;
scene.add(axisX);

const assembly = new THREE.Group();
assembly.name = 'assembly';
scene.add(assembly);
const jointOverlay = new THREE.Group();
scene.add(jointOverlay);
const connectorOverlay = new THREE.Group();
scene.add(connectorOverlay);
const measureOverlay = new THREE.Group();
scene.add(measureOverlay);
const forceOverlay = new THREE.Group();
forceOverlay.visible = false;
scene.add(forceOverlay);
let workspaceView = 'editor';
let forcesRefreshQueued = false;
const transformControls = new TransformControls(camera, renderer.domElement);
const transformHelper = transformControls.getHelper();
scene.add(transformHelper);
transformControls.addEventListener('dragging-changed', (event) => {
  controls.enabled = !event.value;
  lastValidComponentTransforms = event.value && selectedPart ? captureComponentTransforms(getConnectorMateComponent(selectedPart)) : null;
  collisionToastShown = false;
});
transformControls.addEventListener('objectChange', () => {
  if (!selectedPart) return;
  const componentStart = lastValidComponentTransforms || captureComponentTransforms(getConnectorMateComponent(selectedPart));
  const proposedTransform = captureTransform(selectedPart);
  const component = new Set(componentStart.keys());
  applyRigidComponentTransform(selectedPart, componentStart, proposedTransform);
  const componentEnd = captureComponentTransforms(component);
  if (!clippingAllowed && componentTransformPathHasCollision(component, componentStart, componentEnd)) {
    restoreComponentTransforms(componentStart);
    lastValidComponentTransforms = componentStart;
    if (!collisionToastShown) {
      showToast('Move blocked: parts cannot overlap while Allow clipping is off.');
      collisionToastShown = true;
    }
  } else {
    lastValidComponentTransforms = componentEnd;
  }
  updatePartUI();
  refreshJointMarkers();
  refreshMateMarkers();
  refreshSelectionOutline();
});
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
const parts = [];
const joints = [];
let selectedPart = null;
const selectedParts = new Set();
let activeTool = 'select';
let measurePoints = [];
let hoveredMateConnector = null;
let objectClipboard = null;
const savedSnapStep = Number(localStorage.getItem('benchcad-grid-snap-step'));
let gridSnapStep = Number.isFinite(savedSnapStep) && savedSnapStep >= 0.1 && savedSnapStep <= 1000 ? savedSnapStep : 8;
let gridSnapEnabled = localStorage.getItem('benchcad-grid-snap-enabled') === 'true';
let clippingAllowed = localStorage.getItem('benchcad-allow-clipping') === 'true';
const allowClippingToggle = document.querySelector('#allow-clipping-toggle');
allowClippingToggle.checked = clippingAllowed;
const selectionOverlay = new THREE.Group();
scene.add(selectionOverlay);
let toastTimer;
let lastValidComponentTransforms = null;
let collisionToastShown = false;

function applyViewportTheme(theme) {
  const dark = theme === 'dark';
  scene.background = new THREE.Color(dark ? '#171f2b' : '#f1f3f7');
  grid.geometry.dispose();
  (Array.isArray(grid.material) ? grid.material : [grid.material]).forEach((material) => material.dispose());
  scene.remove(grid);
  grid = new THREE.GridHelper(400, 40, dark ? 0x4a5669 : 0xc3cad6, dark ? 0x2d3747 : 0xe0e4eb);
  grid.position.y = -0.5;
  grid.visible = true;
  scene.add(grid);
  for (const button of document.querySelectorAll('.theme-toggle')) {
    button.textContent = dark ? '☼' : '☾';
    button.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
    button.setAttribute('aria-label', button.title);
  }
  document.querySelector('meta[name="theme-color"]').content = dark ? '#0c111a' : '#111827';
}
applyViewportTheme(document.documentElement.dataset.theme);
document.querySelectorAll('.theme-toggle').forEach((button) => button.addEventListener('click', () => {
  const nextTheme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = nextTheme;
  localStorage.setItem('benchcad-theme', nextTheme);
  applyViewportTheme(nextTheme);
}));

const catalog = [
  { id: 'beam-5', name: 'Beam 5L', category: 'structure', meta: '5 holes · 40 × 8 × 7.8 mm', massGrams: 1.6, holes: 5, color: '#596cdb', dimensions: [40, 8, 7.8], icon: 'beam' },
  { id: 'beam-7', name: 'Beam 7L', category: 'structure', meta: '7 holes · 56 × 8 × 7.8 mm', massGrams: 2.3, holes: 7, color: '#5267d2', dimensions: [56, 8, 7.8], icon: 'beam' },
  { id: 'beam-11', name: 'Beam 11L', category: 'structure', meta: '11 holes · 88 × 8 × 7.8 mm', massGrams: 3.7, holes: 11, color: '#6478df', dimensions: [88, 8, 7.8], icon: 'beam' },
  { id: 'beam-l', name: 'L-liftarm 3 × 5', category: 'structure', meta: '5 × 3 holes · 40 mm grid', massGrams: 2.7, holes: 7, color: '#7283d8', dimensions: [40, 24, 7.8], icon: 'angle' },
  { id: 'pin', name: 'Friction pin', category: 'structure', meta: 'Cross pin · 16 mm long', massGrams: 0.3, color: '#343a46', dimensions: [4.8, 4.8, 16], icon: 'pin' },
  { id: 'axle-5', name: 'Axle 5L', category: 'motion', meta: 'Cross axle · 40 mm long', massGrams: 0.6, color: '#4b5360', dimensions: [4.8, 4.8, 40], icon: 'axle' },
  { id: 'gear-24', name: 'Gear 24T', category: 'motion', meta: '24 teeth · Ø 20 mm nominal', massGrams: 0.6, teeth: 24, color: '#e8a34c', dimensions: [20, 20, 6], icon: 'gear' },
  { id: 'motor', name: 'Angular motor', category: 'electronics', meta: 'Simplified envelope · 40 × 36 × 25 mm', massGrams: 25, color: '#303742', dimensions: [40, 36, 25], icon: 'motor' },
  { id: 'hub', name: 'Technic hub', category: 'electronics', meta: 'Simplified envelope · 56 × 40 × 16.5 mm', massGrams: 19, color: '#252c36', dimensions: [56, 40, 16.5], icon: 'hub' },
];

function svgPreview(item) {
  const c = item.color;
  const hole = '<circle cx="{x}" cy="30" r="3.1" fill="#edf0f7" stroke="{c}" stroke-width="2"/>';
  if (item.icon === 'beam') {
    const span = item.holes > 7 ? 78 : item.holes === 7 ? 60 : 46;
    const count = Math.min(item.holes, 11);
    const dots = Array.from({ length: count }, (_, i) => hole.replace('{x}', String(46 - span / 2 + i * span / (count - 1 || 1))).replaceAll('{c}', c)).join('');
    return `<svg viewBox="0 0 92 62" aria-hidden="true"><rect x="${46 - span / 2 - 4}" y="22" width="${span + 8}" height="16" rx="8" fill="${c}"/>${dots}</svg>`;
  }
  if (item.icon === 'angle') return `<svg viewBox="0 0 92 62" aria-hidden="true"><path d="M25 14h12v27h37v12H25z" fill="${c}" rx="5"/>${[0,1,2].map((n)=>hole.replace('{x}',String(31+n*8)).replaceAll('{c}',c)).join('')}${[0,1,2].map((n)=>`<circle cx="45" cy="${27+n*8}" r="3" fill="#edf0f7" stroke="${c}" stroke-width="2"/>`).join('')}</svg>`;
  if (item.icon === 'pin') return `<svg viewBox="0 0 92 62" aria-hidden="true"><rect x="26" y="25" width="40" height="12" rx="5" fill="${c}"/><rect x="41" y="20" width="8" height="22" rx="2" fill="#515966"/><path d="M30 25v12m33-12v12" stroke="#828b98" stroke-width="1"/></svg>`;
  if (item.icon === 'axle') return `<svg viewBox="0 0 92 62" aria-hidden="true"><rect x="19" y="27" width="54" height="8" rx="3" fill="${c}"/><path d="M24 24h7v14h-7zm37 0h7v14h-7z" fill="#77818f"/></svg>`;
  if (item.icon === 'gear') return `<svg viewBox="0 0 92 62" aria-hidden="true"><circle cx="46" cy="31" r="20" fill="${c}"/><circle cx="46" cy="31" r="8" fill="#edf0f7"/><circle cx="46" cy="31" r="3" fill="${c}"/><circle cx="46" cy="16" r="2" fill="#f3bd76"/><circle cx="59" cy="24" r="2" fill="#f3bd76"/><circle cx="59" cy="39" r="2" fill="#f3bd76"/><circle cx="46" cy="46" r="2" fill="#f3bd76"/><circle cx="33" cy="39" r="2" fill="#f3bd76"/><circle cx="33" cy="24" r="2" fill="#f3bd76"/></svg>`;
  if (item.icon === 'hub') return `<svg viewBox="0 0 92 62" aria-hidden="true"><path d="M22 22l8-5h35l8 5v23l-8 5H30l-8-5z" fill="${c}"/><rect x="29" y="25" width="8" height="14" rx="2" fill="#657181"/><rect x="43" y="25" width="8" height="14" rx="2" fill="#657181"/><rect x="57" y="25" width="8" height="14" rx="2" fill="#657181"/><circle cx="68" cy="21" r="2" fill="#60c99d"/></svg>`;
  return `<svg viewBox="0 0 92 62" aria-hidden="true"><path d="M28 21h29l8 7v17H28z" fill="${c}"/><circle cx="57" cy="33" r="7" fill="#657181"/><circle cx="57" cy="33" r="3" fill="#bec6d1"/><path d="M34 25h13v9H34z" fill="#667281"/></svg>`;
}

const partsList = document.querySelector('#parts-list');
let categoryFilter = 'all';
function renderLibrary() {
  const term = document.querySelector('#part-search').value.trim().toLowerCase();
  const shown = catalog.filter((item) => (categoryFilter === 'all' || item.category === categoryFilter) && `${item.name} ${item.meta}`.toLowerCase().includes(term));
  document.querySelector('#library-count').textContent = String(shown.length).padStart(2, '0');
  partsList.innerHTML = shown.length ? shown.map((item) => `<button class="part-card" data-part-id="${item.id}" title="Add ${item.name}"><span class="part-preview">${svgPreview(item)}</span><strong>${item.name}</strong><small>${item.meta.split(' · ')[0]} · ${item.massGrams} g</small></button>`).join('') : '<div class="no-results">No matching parts. Try a different search.</div>';
}
renderLibrary();
document.querySelector('#part-search').addEventListener('input', renderLibrary);
document.querySelectorAll('.category-tab').forEach((tab) => tab.addEventListener('click', () => {
  document.querySelector('.category-tab.active').classList.remove('active');
  tab.classList.add('active');
  document.querySelectorAll('.category-tab').forEach((entry) => entry.setAttribute('aria-selected', String(entry === tab)));
  categoryFilter = tab.dataset.category;
  renderLibrary();
}));
partsList.addEventListener('click', (event) => {
  const card = event.target.closest('[data-part-id]');
  if (!card) return;
  const item = catalog.find((part) => part.id === card.dataset.partId);
  if (item) addCatalogPart(item);
});

function makeMaterial(color, options = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.36, metalness: 0, ...options });
}

function shapeExtrusion(shape, depth, material) {
  const geometry = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 18 });
  geometry.translate(0, 0, -depth / 2);
  return new THREE.Mesh(geometry, material);
}

function makeBeamGeometry(holes, material) {
  const length = (holes - 1) * PITCH + 8;
  const radius = 4;
  const shape = new THREE.Shape();
  shape.moveTo(-length / 2 + radius, -4);
  shape.lineTo(length / 2 - radius, -4);
  shape.absarc(length / 2 - radius, 0, radius, -Math.PI / 2, Math.PI / 2, false);
  shape.lineTo(-length / 2 + radius, 4);
  shape.absarc(-length / 2 + radius, 0, radius, Math.PI / 2, Math.PI * 1.5, false);
  for (let i = 0; i < holes; i += 1) {
    const hole = new THREE.Path();
    hole.absellipse((i - (holes - 1) / 2) * PITCH, 0, 2.4, 2.4, 0, Math.PI * 2, true, 0);
    shape.holes.push(hole);
  }
  return shapeExtrusion(shape, BEAM_THICKNESS, material);
}

function makeLBeam(material) {
  const shape = new THREE.Shape();
  shape.moveTo(-20, -4); shape.lineTo(20, -4); shape.lineTo(20, 4); shape.lineTo(-12, 4);
  shape.lineTo(-12, 20); shape.lineTo(-20, 20); shape.closePath();
  const locations = [[-16,0],[-8,0],[0,0],[8,0],[16,0],[-16,8],[-16,16]];
  locations.forEach(([x, y]) => {
    const hole = new THREE.Path();
    hole.absellipse(x, y, 2.4, 2.4, 0, Math.PI * 2, true, 0);
    shape.holes.push(hole);
  });
  const mesh = shapeExtrusion(shape, BEAM_THICKNESS, material);
  return { mesh, anchors: locations.map(([x,y]) => ({ position: new THREE.Vector3(x,y,0), axis: new THREE.Vector3(0,0,1), label: `Hole ${locations.findIndex(([hx,hy]) => hx === x && hy === y) + 1}` })) };
}

function makePin(color, length = 16) {
  const group = new THREE.Group();
  const material = makeMaterial(color);
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(2.35, 2.35, length, 20), material);
  shaft.rotation.x = Math.PI / 2;
  group.add(shaft);
  const collar = new THREE.Mesh(new THREE.CylinderGeometry(2.3, 2.3, 2.2, 20), makeMaterial('#515966'));
  collar.rotation.x = Math.PI / 2;
  group.add(collar);
  return group;
}

function makeAxle(length, color) {
  const group = new THREE.Group();
  const material = makeMaterial(color, { metalness: 0.16, roughness: 0.48 });
  const cross = new THREE.Shape();
  const arm = 1.15;
  const half = 2.4;
  cross.moveTo(-arm, -half); cross.lineTo(arm, -half); cross.lineTo(arm, -arm);
  cross.lineTo(half, -arm); cross.lineTo(half, arm); cross.lineTo(arm, arm);
  cross.lineTo(arm, half); cross.lineTo(-arm, half); cross.lineTo(-arm, arm);
  cross.lineTo(-half, arm); cross.lineTo(-half, -arm); cross.lineTo(-arm, -arm); cross.closePath();
  group.add(shapeExtrusion(cross, length, material));
  return group;
}

function makeGear(item) {
  const shape = new THREE.Shape();
  const count = item.teeth;
  const radii = [9.0, 10.1, 10.1, 9.0];
  for (let i = 0; i < count; i += 1) {
    for (let j = 0; j < 4; j += 1) {
      const angle = 2 * Math.PI * (i + j / 4) / count;
      const radius = radii[j];
      const x = Math.cos(angle) * radius;
      const y = Math.sin(angle) * radius;
      if (i === 0 && j === 0) shape.moveTo(x, y);
      else shape.lineTo(x, y);
    }
  }
  shape.closePath();
  const hole = new THREE.Path();
  hole.absellipse(0, 0, 2.4, 2.4, 0, 2 * Math.PI, true, 0);
  shape.holes.push(hole);
  const mesh = shapeExtrusion(shape, 6, makeMaterial(item.color, { metalness: 0.08 }));
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(4.5, 4.5, 2, 24), makeMaterial('#efb263'));
  hub.rotation.x = Math.PI / 2;
  mesh.add(hub);
  return mesh;
}

function addPort(group, position, axis, material, radius = 4.6) {
  const socket = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, 2.4, 28), material);
  socket.position.copy(position);
  socket.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0), axis.clone().normalize());
  group.add(socket);
  const center = position.clone().add(axis.clone().normalize().multiplyScalar(1.25));
  const inner = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 2.4, 0.5, 20), makeMaterial('#171d26'));
  inner.position.copy(center);
  inner.quaternion.copy(socket.quaternion);
  group.add(inner);
}

function makeHub(item) {
  const group = new THREE.Group();
  const shell = makeMaterial(item.color, { roughness: 0.72 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(56, 40, 14), shell);
  group.add(body);
  const panel = new THREE.Mesh(new THREE.BoxGeometry(41, 27, 1), makeMaterial('#353e4b'));
  panel.position.z = 7.5;
  group.add(panel);
  const portMaterial = makeMaterial('#687588', { metalness: 0.18 });
  const anchors = [];
  for (let i = 0; i < 4; i += 1) {
    const x = -18 + i * 12;
    addPort(group, new THREE.Vector3(x, 0, 8), new THREE.Vector3(0,0,1), portMaterial, 4.2);
    anchors.push({ position: new THREE.Vector3(x,0,9.2), axis: new THREE.Vector3(0,0,1), label: `Port ${i + 1}` });
  }
  const status = new THREE.Mesh(new THREE.SphereGeometry(1.3, 12, 10), makeMaterial('#48c88e', { emissive: '#23734f', emissiveIntensity: 0.4 }));
  status.position.set(22, 14, 7.5);
  group.add(status);
  return { mesh: group, anchors };
}

function makeMotor(item) {
  const group = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(40, 36, 22), makeMaterial(item.color));
  group.add(body);
  const seam = new THREE.Mesh(new THREE.BoxGeometry(39, 2, 20), makeMaterial('#4b5360'));
  seam.position.y = 5;
  group.add(seam);
  const output = new THREE.Mesh(new THREE.CylinderGeometry(4.6, 4.6, 3, 24), makeMaterial('#aab2bd', { metalness: 0.65, roughness: 0.35 }));
  output.rotation.x = Math.PI / 2;
  output.position.set(0, 0, 12);
  group.add(output);
  const axleHole = new THREE.Mesh(new THREE.BoxGeometry(2.3, 6, 6), makeMaterial('#303742'));
  axleHole.position.set(0, 0, 14);
  group.add(axleHole);
  const anchors = [{ position: new THREE.Vector3(0,0,13.5), axis: new THREE.Vector3(0,0,1), label: 'Motor output' }];
  for (const x of [-12, 12]) {
    anchors.push({ position: new THREE.Vector3(x, 0, 11), axis: new THREE.Vector3(0,0,1), label: `Mount ${x < 0 ? 'L' : 'R'}` });
  }
  return { mesh: group, anchors };
}

function preparePart(group, data) {
  group.userData.partId = data.id;
  group.userData.name = data.name;
  group.userData.kind = data.kind || 'Technic part';
  group.userData.catalogId = data.catalogId || null;
  const catalogMass = catalog.find((item) => item.id === group.userData.catalogId)?.massGrams;
  group.userData.massGrams = normalizeMass(data.massGrams ?? catalogMass ?? 0);
  group.userData.dimensions = data.dimensions || measureDimensions(group);
  group.userData.color = data.color || '#667eea';
  group.userData.anchors = data.anchors || [{ position: new THREE.Vector3(), axis: new THREE.Vector3(0, 0, 1), label: 'Origin' }];
  group.userData.source = data.source || 'Technic library';
  group.traverse((object) => {
    if (object.isMesh) {
      object.castShadow = true;
      object.receiveShadow = true;
      object.userData.partRoot = group;
      object.material.side = THREE.DoubleSide;
    }
  });
  placePartApart(group);
  assembly.add(group);
  parts.push(group);
  selectPart(group);
  updatePartUI();
  updateJointPartSelects();
  document.querySelector('#empty-state').classList.add('hidden');
  return group;
}

function normalizeMass(value) {
  const mass = Number(value);
  return Number.isFinite(mass) && mass >= 0 && mass <= 1000000 ? mass : 0;
}

function formatMass(value) {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);
}

function scheduleForcesRefresh() {
  if (forcesRefreshQueued) return;
  forcesRefreshQueued = true;
  requestAnimationFrame(() => {
    forcesRefreshQueued = false;
    refreshForcesAnalysis();
  });
}

function refreshForcesAnalysis() {
  clearOverlay(forceOverlay);
  forceOverlay.visible = workspaceView === 'forces';
  if (workspaceView !== 'forces') return;
  const weightedParts = [];
  const modelBounds = new THREE.Box3();
  let totalMass = 0;
  const weightedCenter = new THREE.Vector3();
  for (const part of parts) {
    part.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(part);
    if (bounds.isEmpty()) continue;
    modelBounds.union(bounds);
    const mass = normalizeMass(part.userData.massGrams);
    if (mass <= 0) continue;
    const center = bounds.getCenter(new THREE.Vector3());
    weightedCenter.addScaledVector(center, mass);
    totalMass += mass;
    weightedParts.push({ part, mass, bounds, center });
  }
  const totalLabel = document.querySelector('#forces-total-weight');
  totalLabel.textContent = formatMass(totalMass);
  const balanceLabel = document.querySelector('#forces-balance-label');
  const balanceOffset = document.querySelector('#forces-balance-offset');
  const explanation = document.querySelector('#forces-explanation');
  const marker = document.querySelector('#balance-marker');
  const backLabel = document.querySelector('#forces-back-weight');
  const frontLabel = document.querySelector('#forces-front-weight');
  if (!totalMass || modelBounds.isEmpty()) {
    balanceLabel.textContent = 'No weighted parts';
    balanceOffset.textContent = '—';
    explanation.textContent = parts.length ? 'Set the imported model weight in the Inspector, or add weighted library parts.' : 'Add parts or enter imported model weights to see the center of mass.';
    backLabel.textContent = 'Back 0 g';
    frontLabel.textContent = 'Front 0 g';
    marker.style.left = '50%';
    return;
  }

  weightedCenter.divideScalar(totalMass);
  const depth = Math.max(modelBounds.max.z - modelBounds.min.z, 1);
  const midpointZ = (modelBounds.min.z + modelBounds.max.z) / 2;
  const frontOffset = weightedCenter.z - midpointZ;
  const relativeOffset = THREE.MathUtils.clamp(frontOffset / (depth / 2), -1, 1);
  const frontMass = weightedParts.reduce((sum, entry) => {
    if (entry.center.z > midpointZ + 1e-8) return sum + entry.mass;
    if (entry.center.z < midpointZ - 1e-8) return sum;
    return sum + entry.mass / 2;
  }, 0);
  const backMass = totalMass - frontMass;
  marker.style.left = `${50 + relativeOffset * 48}%`;
  balanceOffset.textContent = `${frontOffset >= 0 ? '+' : ''}${frontOffset.toFixed(1)} mm from center`;
  backLabel.textContent = `Back ${formatMass(backMass)} g`;
  frontLabel.textContent = `Front ${formatMass(frontMass)} g`;
  if (Math.abs(relativeOffset) < 0.05) {
    balanceLabel.textContent = 'Centered front to back';
    explanation.textContent = 'The center of mass is near the assembly midpoint. This is a mass estimate, not a stability simulation.';
  } else if (relativeOffset > 0) {
    balanceLabel.textContent = 'Front-heavy · may tip forward';
    explanation.textContent = 'The center of mass is shifted toward the front (+Z), so the assembly may lean forward if its support is narrow.';
  } else {
    balanceLabel.textContent = 'Back-heavy · may tip backward';
    explanation.textContent = 'The center of mass is shifted toward the back (−Z), so the assembly may lean backward if its support is narrow.';
  }

  const modelSize = modelBounds.getSize(new THREE.Vector3());
  const diagonal = modelSize.length();
  const maxArrowLength = THREE.MathUtils.clamp(diagonal * 0.32, 18, 55);
  const maxPartMass = weightedParts.reduce((max, entry) => Math.max(max, entry.mass), 0);
  const gravityDirection = new THREE.Vector3(0, -1, 0);
  for (const { mass, bounds, center } of weightedParts) {
    const relativeMass = Math.sqrt(mass / maxPartMass);
    const length = maxArrowLength * relativeMass;
    const origin = center.clone();
    origin.y = bounds.max.y + Math.max(2, modelSize.y * 0.06);
    const headLength = Math.min(5, length * 0.32);
    const headWidth = Math.min(3, length * 0.2);
    forceOverlay.add(new THREE.ArrowHelper(gravityDirection, origin, length, 0xe87559, headLength, headWidth));
  }
  const markerGeometry = new THREE.SphereGeometry(Math.max(2.5, diagonal * 0.025), 18, 12);
  const markerMaterial = new THREE.MeshBasicMaterial({ color: 0x4b67db, depthTest: false, toneMapped: false });
  const centerMarker = new THREE.Mesh(markerGeometry, markerMaterial);
  centerMarker.position.copy(weightedCenter);
  centerMarker.renderOrder = 5;
  forceOverlay.add(centerMarker);
  const resultantOrigin = weightedCenter.clone().add(new THREE.Vector3(0, maxArrowLength, 0));
  forceOverlay.add(new THREE.ArrowHelper(gravityDirection, resultantOrigin, maxArrowLength, 0x4b67db, 7, 4));
  const projection = new THREE.BufferGeometry().setFromPoints([
    weightedCenter,
    new THREE.Vector3(weightedCenter.x, modelBounds.min.y, weightedCenter.z),
  ]);
  const projectionLine = new THREE.Line(projection, new THREE.LineDashedMaterial({
    color: 0x4b67db, dashSize: Math.max(2, diagonal * 0.025), gapSize: Math.max(1, diagonal * 0.015),
    transparent: true, opacity: 0.7, depthTest: false, toneMapped: false,
  }));
  projectionLine.computeLineDistances();
  projectionLine.renderOrder = 4;
  forceOverlay.add(projectionLine);
}

function addCatalogPart(item) {
  const material = makeMaterial(item.color);
  let mesh;
  let anchors;
  if (item.holes && item.id !== 'beam-l') {
    mesh = makeBeamGeometry(item.holes, material);
    anchors = Array.from({ length: item.holes }, (_, index) => ({
      position: new THREE.Vector3((index - (item.holes - 1) / 2) * PITCH, 0, 0),
      axis: new THREE.Vector3(0,0,1),
      label: `Hole ${index + 1}`,
    }));
  } else if (item.id === 'beam-l') {
    ({ mesh, anchors } = makeLBeam(material));
  } else if (item.id === 'pin') {
    mesh = makePin(item.color);
    anchors = [-1, 1].map((direction, i) => ({
      position: new THREE.Vector3(0, 0, direction * BEAM_THICKNESS / 2),
      axis: new THREE.Vector3(0,0,direction),
      label: `Pin seat ${i + 1}`,
    }));
  } else if (item.id === 'axle-5') {
    mesh = makeAxle(40, item.color);
    anchors = [-20, 20].map((z, i) => ({ position: new THREE.Vector3(0,0,z), axis: new THREE.Vector3(0,0,Math.sign(z)), label: `Axle end ${i + 1}` }));
  } else if (item.id === 'gear-24') {
    mesh = makeGear(item);
    anchors = [{ position: new THREE.Vector3(0,0,3), axis: new THREE.Vector3(0,0,1), label: 'Axle hole' }];
  } else if (item.id === 'motor') {
    ({ mesh, anchors } = makeMotor(item));
  } else {
    ({ mesh, anchors } = makeHub(item));
  }
  const group = new THREE.Group();
  group.add(mesh);
  return preparePart(group, { id: crypto.randomUUID(), name: item.name, catalogId: item.id, dimensions: item.dimensions, color: item.color, anchors, kind: item.category, source: 'Technic starter library' });
}

function measureDimensions(object) {
  object.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(object);
  const size = bounds.getSize(new THREE.Vector3());
  return [size.x, size.y, size.z].map((value) => Number.isFinite(value) ? value : 0);
}

function placePartApart(group) {
  if (!parts.length) {
    group.position.set(0, 0, 0);
    return;
  }
  group.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(group);
  let rightmost = -Infinity;
  for (const part of parts) {
    part.updateMatrixWorld(true);
    rightmost = Math.max(rightmost, new THREE.Box3().setFromObject(part).max.x);
  }
  let nextMinX = rightmost + 10;
  if (gridSnapEnabled) nextMinX = Math.ceil(nextMinX / gridSnapStep) * gridSnapStep;
  const relativeMinX = bounds.min.x - group.position.x;
  group.position.x = nextMinX - relativeMinX;
  if (gridSnapEnabled) {
    group.position.x = snapValue(group.position.x);
    while (group.position.x + relativeMinX <= rightmost + 10) group.position.x += gridSnapStep;
  }
  group.updateMatrixWorld(true);
}

const collisionTreeCache = new WeakMap();

function getCollisionTree(geometry) {
  const cached = collisionTreeCache.get(geometry);
  if (cached) return cached;
  const positions = geometry.attributes.position;
  if (!positions || positions.count < 3) return null;
  const index = geometry.index;
  const available = index ? index.count : positions.count;
  const start = geometry.drawRange.start || 0;
  const end = Number.isFinite(geometry.drawRange.count)
    ? Math.min(available, start + geometry.drawRange.count)
    : available;
  const triangles = [];
  const edgeCounts = new Map();
  const vertexKey = (vertexIndex) => {
    const point = new THREE.Vector3().fromBufferAttribute(positions, vertexIndex);
    return `${point.x.toFixed(4)},${point.y.toFixed(4)},${point.z.toFixed(4)}`;
  };
  const addEdge = (first, second) => {
    const a = vertexKey(first);
    const b = vertexKey(second);
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    edgeCounts.set(key, (edgeCounts.get(key) || 0) + 1);
  };

  for (let offset = start; offset + 2 < end; offset += 3) {
    const vertices = index
      ? [index.getX(offset), index.getX(offset + 1), index.getX(offset + 2)]
      : [offset, offset + 1, offset + 2];
    const points = vertices.map((vertex) => new THREE.Vector3().fromBufferAttribute(positions, vertex));
    const bounds = new THREE.Box3().setFromPoints(points);
    triangles.push({
      vertices,
      bounds,
      center: points[0].clone().add(points[1]).add(points[2]).multiplyScalar(1 / 3),
    });
    addEdge(vertices[0], vertices[1]);
    addEdge(vertices[1], vertices[2]);
    addEdge(vertices[2], vertices[0]);
  }
  if (!triangles.length) return null;

  function buildNode(items) {
    const bounds = new THREE.Box3();
    items.forEach((triangle) => bounds.union(triangle.bounds));
    if (items.length <= 10) return { bounds, triangles: items };
    const size = bounds.getSize(new THREE.Vector3());
    const axis = size.x >= size.y && size.x >= size.z ? 'x' : size.y >= size.z ? 'y' : 'z';
    items.sort((a, b) => a.center[axis] - b.center[axis]);
    const middle = Math.floor(items.length / 2);
    return {
      bounds,
      left: buildNode(items.slice(0, middle)),
      right: buildNode(items.slice(middle)),
    };
  }

  const tree = {
    root: buildNode(triangles),
    watertight: edgeCounts.size > 0 && [...edgeCounts.values()].every((count) => count === 2),
  };
  collisionTreeCache.set(geometry, tree);
  return tree;
}

function trianglePoints(mesh, triangle) {
  const positions = mesh.geometry.attributes.position;
  return triangle.vertices.map((vertex) =>
    new THREE.Vector3().fromBufferAttribute(positions, vertex).applyMatrix4(mesh.matrixWorld));
}

function segmentCrossesTriangle(start, end, a, b, c) {
  const direction = end.clone().sub(start);
  const edgeOne = b.clone().sub(a);
  const edgeTwo = c.clone().sub(a);
  const p = direction.clone().cross(edgeTwo);
  const determinant = edgeOne.dot(p);
  if (Math.abs(determinant) < 1e-9) return false;
  const inverse = 1 / determinant;
  const fromA = start.clone().sub(a);
  const u = fromA.dot(p) * inverse;
  const epsilon = 1e-7;
  if (u <= epsilon || u >= 1 - epsilon) return false;
  const q = fromA.clone().cross(edgeOne);
  const v = direction.dot(q) * inverse;
  if (v <= epsilon || u + v >= 1 - epsilon) return false;
  const t = edgeTwo.dot(q) * inverse;
  return t > epsilon && t < 1 - epsilon;
}

function trianglesCross(first, second) {
  for (let index = 0; index < 3; index += 1) {
    if (segmentCrossesTriangle(first[index], first[(index + 1) % 3], ...second)) return true;
    if (segmentCrossesTriangle(second[index], second[(index + 1) % 3], ...first)) return true;
  }
  return coplanarTrianglesOverlap(first, second);
}

function coplanarTrianglesOverlap(first, second) {
  const normalA = first[1].clone().sub(first[0]).cross(first[2].clone().sub(first[0])).normalize();
  const normalB = second[1].clone().sub(second[0]).cross(second[2].clone().sub(second[0])).normalize();
  if (normalA.dot(normalB) < 0.99999 || Math.abs(second[0].clone().sub(first[0]).dot(normalA)) > 1e-5) return false;
  const axis = Math.abs(normalA.x) > Math.abs(normalA.y)
    ? (Math.abs(normalA.x) > Math.abs(normalA.z) ? 'x' : 'z')
    : (Math.abs(normalA.y) > Math.abs(normalA.z) ? 'y' : 'z');
  const axes = axis === 'x' ? ['y','z'] : axis === 'y' ? ['x','z'] : ['x','y'];
  const project = (point) => [point[axes[0]], point[axes[1]]];
  const a = first.map(project);
  const b = second.map(project);
  const strictlyInside = (point, triangle) => {
    const [p0, p1, p2] = triangle;
    const denominator = (p1[1] - p2[1]) * (p0[0] - p2[0]) + (p2[0] - p1[0]) * (p0[1] - p2[1]);
    if (Math.abs(denominator) < 1e-12) return false;
    const u = ((p1[1] - p2[1]) * (point[0] - p2[0]) + (p2[0] - p1[0]) * (point[1] - p2[1])) / denominator;
    const v = ((p2[1] - p0[1]) * (point[0] - p2[0]) + (p0[0] - p2[0]) * (point[1] - p2[1])) / denominator;
    return u > 1e-7 && v > 1e-7 && u + v < 1 - 1e-7;
  };
  if (a.some((point) => strictlyInside(point, b)) || b.some((point) => strictlyInside(point, a))) return true;
  const segmentsCross = (p1, p2, q1, q2) => {
    const cross = (u, v) => u[0] * v[1] - u[1] * v[0];
    const r = [p2[0] - p1[0], p2[1] - p1[1]];
    const s = [q2[0] - q1[0], q2[1] - q1[1]];
    const denominator = cross(r, s);
    if (Math.abs(denominator) < 1e-12) return false;
    const delta = [q1[0] - p1[0], q1[1] - p1[1]];
    const t = cross(delta, s) / denominator;
    const u = cross(delta, r) / denominator;
    return t > 1e-7 && t < 1 - 1e-7 && u > 1e-7 && u < 1 - 1e-7;
  };
  for (let index = 0; index < 3; index += 1) {
    for (let otherIndex = 0; otherIndex < 3; otherIndex += 1) {
      if (segmentsCross(a[index], a[(index + 1) % 3], b[otherIndex], b[(otherIndex + 1) % 3])) return true;
    }
  }
  const centroid = (triangle) => [
    (triangle[0][0] + triangle[1][0] + triangle[2][0]) / 3,
    (triangle[0][1] + triangle[1][1] + triangle[2][1]) / 3,
  ];
  return strictlyInside(centroid(a), b) || strictlyInside(centroid(b), a);
}

function pointInsideMesh(worldPoint, mesh, tree) {
  const localPoint = worldPoint.clone().applyMatrix4(mesh.matrixWorld.clone().invert());
  const ray = new THREE.Ray(localPoint, new THREE.Vector3(1, 0.371, 0.217).normalize());
  const intersections = [];
  const positions = mesh.geometry.attributes.position;
  function visit(node) {
    if (!ray.intersectsBox(node.bounds)) return;
    if (node.triangles) {
      for (const triangle of node.triangles) {
        const vertices = triangle.vertices.map((vertex) => new THREE.Vector3().fromBufferAttribute(positions, vertex));
        const hit = ray.intersectTriangle(vertices[0], vertices[1], vertices[2], false, new THREE.Vector3());
        if (hit) intersections.push(hit.distanceTo(localPoint));
      }
      return;
    }
    visit(node.left);
    visit(node.right);
  }
  visit(tree.root);
  intersections.sort((a, b) => a - b);
  let distinctHits = 0;
  let previous = -Infinity;
  for (const distance of intersections) {
    if (distance < 1e-5) return false;
    if (distance - previous > 1e-5) {
      distinctHits += 1;
      previous = distance;
    }
  }
  return distinctHits % 2 === 1;
}

function sampleMeshPoints(mesh, tree) {
  let leaf = tree.root;
  while (!leaf.triangles) leaf = leaf.left;
  const triangle = leaf.triangles[0];
  const vertices = trianglePoints(mesh, triangle);
  return [...vertices, vertices[0].clone().add(vertices[1]).add(vertices[2]).multiplyScalar(1 / 3)];
}

function meshesIntersect(meshA, meshB) {
  const treeA = getCollisionTree(meshA.geometry);
  const treeB = getCollisionTree(meshB.geometry);
  if (!treeA || !treeB) return false;
  const worldBounds = (node, mesh, cache) => {
    if (!cache.has(node)) cache.set(node, node.bounds.clone().applyMatrix4(mesh.matrixWorld));
    return cache.get(node);
  };
  const boundsA = new Map();
  const boundsB = new Map();

  function visit(nodeA, nodeB) {
    if (!worldBounds(nodeA, meshA, boundsA).intersectsBox(worldBounds(nodeB, meshB, boundsB))) return false;
    if (nodeA.triangles && nodeB.triangles) {
      for (const triangleA of nodeA.triangles) {
        const pointsA = trianglePoints(meshA, triangleA);
        const boxA = new THREE.Box3().setFromPoints(pointsA);
        for (const triangleB of nodeB.triangles) {
          const pointsB = trianglePoints(meshB, triangleB);
          if (boxA.intersectsBox(new THREE.Box3().setFromPoints(pointsB)) && trianglesCross(pointsA, pointsB)) return true;
        }
      }
      return false;
    }
    if (nodeA.triangles || (!nodeB.triangles
      && worldBounds(nodeA, meshA, boundsA).getSize(new THREE.Vector3()).lengthSq()
        < worldBounds(nodeB, meshB, boundsB).getSize(new THREE.Vector3()).lengthSq())) {
      return visit(nodeA, nodeB.left) || visit(nodeA, nodeB.right);
    }
    return visit(nodeA.left, nodeB) || visit(nodeA.right, nodeB);
  }

  if (visit(treeA.root, treeB.root)) return true;
  if (treeB.watertight && sampleMeshPoints(meshA, treeA).some((point) => pointInsideMesh(point, meshB, treeB))) return true;
  return treeA.watertight && sampleMeshPoints(meshB, treeB).some((point) => pointInsideMesh(point, meshA, treeA));
}

function partsIntersect(partA, partB) {
  partA.updateMatrixWorld(true);
  partB.updateMatrixWorld(true);
  const meshesA = [];
  const meshesB = [];
  partA.traverse((object) => { if (object.isMesh && object.geometry?.attributes.position) meshesA.push(object); });
  partB.traverse((object) => { if (object.isMesh && object.geometry?.attributes.position) meshesB.push(object); });
  for (const meshA of meshesA) {
    for (const meshB of meshesB) {
      if (meshesIntersect(meshA, meshB)) return true;
    }
  }
  return false;
}

function partHasCollision(part, otherParts = parts) {
  return otherParts.some((other) => other !== part && partsIntersect(part, other));
}

function findAnyPartCollision() {
  for (let index = 0; index < parts.length; index += 1) {
    if (partHasCollision(parts[index], parts.slice(index + 1))) return true;
  }
  return false;
}

function captureTransform(part) {
  return { position: part.position.clone(), quaternion: part.quaternion.clone(), scale: part.scale.clone() };
}

function restoreTransform(part, transform) {
  if (!part || !transform) return;
  part.position.copy(transform.position);
  part.quaternion.copy(transform.quaternion);
  part.scale.copy(transform.scale);
  part.updateMatrixWorld(true);
}

function getConnectorMateComponent(startPart) {
  const component = new Set([startPart]);
  const queue = [startPart];
  while (queue.length) {
    const current = queue.shift();
    for (const joint of joints) {
      if (joint.type !== 'connector-mate') continue;
      const connected = joint.partA === current ? joint.partB : joint.partB === current ? joint.partA : null;
      if (connected && !component.has(connected)) {
        component.add(connected);
        queue.push(connected);
      }
    }
  }
  return component;
}

function captureComponentTransforms(component) {
  return new Map([...component].map((part) => [part, captureTransform(part)]));
}

function restoreComponentTransforms(transforms) {
  for (const [part, transform] of transforms) restoreTransform(part, transform);
}

function applyRigidComponentTransform(movedPart, startTransforms, endTransform) {
  const movedStart = startTransforms.get(movedPart);
  if (!movedStart) return;
  const rotationDelta = endTransform.quaternion.clone().multiply(movedStart.quaternion.clone().invert()).normalize();
  for (const [part, start] of startTransforms) {
    if (part === movedPart) continue;
    part.position.copy(start.position).sub(movedStart.position).applyQuaternion(rotationDelta).add(endTransform.position);
    part.quaternion.copy(rotationDelta).multiply(start.quaternion).normalize();
    part.scale.copy(start.scale);
    part.updateMatrixWorld(true);
  }
}

function componentTransformPathHasCollision(component, startTransforms, endTransforms) {
  const movingParts = [...component];
  const externalParts = parts.filter((part) => !component.has(part));
  let steps = 1;
  for (const part of movingParts) {
    const start = startTransforms.get(part);
    const end = endTransforms.get(part);
    if (!start || !end) continue;
    const size = new THREE.Box3().setFromObject(part).getSize(new THREE.Vector3());
    const dimensions = [size.x, size.y, size.z].filter((value) => value > 0.01);
    const step = Math.max(0.5, Math.min(2, (Math.min(...dimensions) || 2) / 3));
    steps = Math.max(
      steps,
      Math.ceil(start.position.distanceTo(end.position) / step),
      Math.ceil(start.quaternion.angleTo(end.quaternion) / THREE.MathUtils.degToRad(5)),
      Math.ceil(Math.max(
        Math.abs(start.scale.x - end.scale.x),
        Math.abs(start.scale.y - end.scale.y),
        Math.abs(start.scale.z - end.scale.z),
      ) / 0.02),
    );
  }
  for (let index = 1; index <= steps; index += 1) {
    const progress = index / steps;
    for (const part of movingParts) {
      const start = startTransforms.get(part);
      const end = endTransforms.get(part);
      if (!start || !end) continue;
      part.position.lerpVectors(start.position, end.position, progress);
      part.quaternion.copy(start.quaternion).slerp(end.quaternion, progress);
      part.scale.lerpVectors(start.scale, end.scale, progress);
      part.updateMatrixWorld(true);
    }
    if (movingParts.some((part) => partHasCollision(part, externalParts))) return true;
  }
  restoreComponentTransforms(endTransforms);
  return false;
}

function updatePartUI() {
  document.querySelector('#part-total').textContent = String(parts.length);
  document.querySelector('#joint-total').textContent = String(joints.length);
  document.querySelector('#delete-part').disabled = selectedParts.size === 0;
  document.querySelector('#copy-selection').disabled = selectedParts.size === 0;
  document.querySelector('#paste-selection').disabled = !objectClipboard;
  document.querySelector('#move-tool').disabled = !selectedPart;
  document.querySelector('#rotate-tool').disabled = !selectedPart;
  document.querySelector('#exact-transform-open').disabled = !selectedPart;
  document.querySelector('#part-name-input').disabled = !selectedPart;
  document.querySelector('#part-color-input').disabled = !selectedPart;
  document.querySelector('#imported-weight-input').disabled = !selectedPart || !selectedPart.userData.source.startsWith('Imported ');
  document.querySelectorAll('.transform-input').forEach((input) => { input.disabled = !selectedPart; });
  document.querySelectorAll('.exact-transform-input').forEach((input) => { input.disabled = !selectedPart; });
  if (!selectedPart) {
    document.querySelector('#selection-empty').classList.remove('hidden');
    document.querySelector('#selection-details').classList.add('hidden');
    document.querySelector('#selection-chip').classList.add('hidden');
    document.querySelector('#part-name-input').value = '';
    document.querySelector('#part-color-input').value = '#667eea';
    document.querySelector('#part-color-value').textContent = '#667EEA';
    document.querySelector('#imported-weight-field').classList.add('hidden');
    document.querySelector('#imported-weight-input').value = '0';
    for (const id of ['transform-x','transform-y','transform-z','rotation-x','rotation-y','rotation-z']) document.getElementById(id).value = '0';
    scheduleForcesRefresh();
    return;
  }
  document.querySelector('#selection-empty').classList.add('hidden');
  document.querySelector('#selection-details').classList.remove('hidden');
  document.querySelector('#selection-chip').classList.remove('hidden');
  document.querySelector('#selected-name').textContent = selectedPart.userData.name;
  document.querySelector('#selected-type').textContent = selectedPart.userData.source;
  document.querySelector('#part-name-input').value = selectedPart.userData.name;
  document.querySelector('#part-color-input').value = selectedPart.userData.color;
  document.querySelector('#part-color-value').textContent = selectedPart.userData.color.toUpperCase();
  const isImported = selectedPart.userData.source.startsWith('Imported ');
  document.querySelector('#imported-weight-field').classList.toggle('hidden', !isImported);
  document.querySelector('#imported-weight-input').value = String(selectedPart.userData.massGrams ?? 0);
  const [x,y,z] = selectedPart.userData.dimensions;
  document.querySelector('#selected-dimensions').textContent = `${x.toFixed(1)} × ${y.toFixed(1)} × ${z.toFixed(1)} mm`;
  document.querySelector('#selected-position').textContent = `${selectedPart.position.x.toFixed(1)}, ${selectedPart.position.y.toFixed(1)}, ${selectedPart.position.z.toFixed(1)} mm`;
  document.querySelector('#selected-connectors').textContent = String(selectedPart.userData.anchors.length);
  document.querySelector('#selected-icon').textContent = selectedPart.userData.kind === 'electronics' ? '⌁' : '▦';
  document.querySelector('#selection-chip').textContent = selectedParts.size > 1
    ? `${selectedPart.userData.name} + ${selectedParts.size - 1}`
    : selectedPart.userData.name;
  updateTransformInputs();
  scheduleForcesRefresh();
}

document.querySelector('#part-name-input').addEventListener('change', (event) => {
  if (!selectedPart) return;
  const name = event.currentTarget.value.trim();
  if (!name) {
    event.currentTarget.value = selectedPart.userData.name;
    showToast('Part name cannot be empty');
    return;
  }
  selectedPart.userData.name = name;
  updatePartUI();
  updateJointPartSelects();
  renderJointList();
});

document.querySelector('#part-color-input').addEventListener('input', (event) => {
  if (!selectedPart) return;
  const color = event.currentTarget.value;
  selectedPart.userData.color = color;
  selectedPart.traverse((object) => {
    if (!object.isMesh || !object.material) return;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (material.color) material.color.set(color);
    }
  });
  document.querySelector('#part-color-value').textContent = color.toUpperCase();
});

document.querySelector('#imported-weight-input').addEventListener('input', (event) => {
  if (!selectedPart || !selectedPart.userData.source.startsWith('Imported ')) return;
  const value = event.currentTarget.value.trim();
  if (!value) return;
  const mass = Number(value);
  if (!Number.isFinite(mass) || mass < 0 || mass > 1000000) return;
  selectedPart.userData.massGrams = mass;
  scheduleForcesRefresh();
});

document.querySelector('#imported-weight-input').addEventListener('change', (event) => {
  if (!selectedPart || !selectedPart.userData.source.startsWith('Imported ')) return;
  const value = event.currentTarget.value.trim();
  const mass = value === '' ? 0 : Number(value);
  if (!Number.isFinite(mass) || mass < 0 || mass > 1000000) {
    event.currentTarget.value = String(selectedPart.userData.massGrams ?? 0);
    showToast('Model weight must be between 0 and 1,000,000 grams');
    return;
  }
  selectedPart.userData.massGrams = mass;
  event.currentTarget.value = String(mass);
  scheduleForcesRefresh();
});

function updateTransformInputs() {
  if (!selectedPart) return;
  for (const axis of ['x','y','z']) {
    const position = selectedPart.position[axis].toFixed(1);
    const rotation = THREE.MathUtils.radToDeg(selectedPart.rotation[axis]).toFixed(1);
    document.getElementById(`transform-${axis}`).value = position;
    document.getElementById(`rotation-${axis}`).value = rotation;
    document.querySelectorAll(`.exact-transform-input[data-transform-kind="position"][data-transform-axis="${axis}"]`).forEach((input) => { input.value = position; });
    document.querySelectorAll(`.exact-transform-input[data-transform-kind="rotation"][data-transform-axis="${axis}"]`).forEach((input) => { input.value = rotation; });
  }
}

function applySelectedTransform(update) {
  if (!selectedPart) return;
  const previousTransforms = captureComponentTransforms(getConnectorMateComponent(selectedPart));
  update(selectedPart);
  selectedPart.updateMatrixWorld(true);
  applyRigidComponentTransform(selectedPart, previousTransforms, captureTransform(selectedPart));
  const component = new Set(previousTransforms.keys());
  const proposedTransforms = captureComponentTransforms(component);
  if (!clippingAllowed && componentTransformPathHasCollision(component, previousTransforms, proposedTransforms)) {
    restoreComponentTransforms(previousTransforms);
    lastValidComponentTransforms = previousTransforms;
    showToast('Transform blocked: parts cannot overlap while Allow clipping is off.');
    updatePartUI();
    refreshJointMarkers();
    refreshMateMarkers();
    refreshSelectionOutline();
    return false;
  } else {
    lastValidComponentTransforms = proposedTransforms;
  }
  updatePartUI();
  refreshJointMarkers();
  refreshMateMarkers();
  refreshSelectionOutline();
  return true;
}

function applyTransformInput(event) {
  const field = event.currentTarget;
  const value = Number(field.value);
  if (!Number.isFinite(value)) return;
  const kind = field.dataset.transformKind || (field.id.startsWith('rotation-') ? 'rotation' : 'position');
  const axis = field.dataset.transformAxis || field.id.slice(-1);
  applySelectedTransform((part) => {
    if (kind === 'rotation') part.rotation[axis] = THREE.MathUtils.degToRad(value);
    else part.position[axis] = gridSnapEnabled ? snapValue(value) : value;
  });
}
document.querySelectorAll('.transform-input').forEach((input) => input.addEventListener('change', applyTransformInput));

document.querySelector('#exact-transform-open').addEventListener('click', () => {
  if (!selectedPart) return;
  updateTransformInputs();
  document.querySelector('#exact-transform-dialog').showModal();
});
document.querySelector('#exact-transform-close').addEventListener('click', () => document.querySelector('#exact-transform-dialog').close());
document.querySelector('#exact-transform-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!selectedPart) return;
  const entries = [...document.querySelectorAll('.exact-transform-input')].map((input) => ({
    kind: input.dataset.transformKind,
    axis: input.dataset.transformAxis,
    value: input.value.trim() ? Number(input.value) : NaN,
  }));
  if (entries.some((entry) => !Number.isFinite(entry.value))) {
    showToast('Enter a valid number for every position and rotation');
    return;
  }
  const applied = applySelectedTransform((part) => {
    for (const entry of entries) {
      if (entry.kind === 'rotation') part.rotation[entry.axis] = THREE.MathUtils.degToRad(entry.value);
      else part.position[entry.axis] = gridSnapEnabled ? snapValue(entry.value) : entry.value;
    }
  });
  if (applied) document.querySelector('#exact-transform-dialog').close();
});

function syncTransformControls() {
  if (!selectedPart || !['move','rotate'].includes(activeTool)) {
    transformControls.detach();
    return;
  }
  transformControls.setMode(activeTool === 'move' ? 'translate' : 'rotate');
  transformControls.setTranslationSnap(gridSnapEnabled ? gridSnapStep : null);
  transformControls.attach(selectedPart);
}

const gridSnapToggle = document.querySelector('#grid-snap-toggle');
const gridSnapStepInput = document.querySelector('#grid-snap-step');
gridSnapToggle.checked = gridSnapEnabled;
gridSnapStepInput.value = String(gridSnapStep);
gridSnapStepInput.disabled = !gridSnapEnabled;
gridSnapToggle.addEventListener('change', () => {
  gridSnapEnabled = gridSnapToggle.checked;
  gridSnapStepInput.disabled = !gridSnapEnabled;
  localStorage.setItem('benchcad-grid-snap-enabled', String(gridSnapEnabled));
  syncTransformControls();
  showToast(gridSnapEnabled ? `Grid snap on · ${gridSnapStep} mm` : 'Grid snap off');
});
gridSnapStepInput.addEventListener('change', () => {
  const step = Number(gridSnapStepInput.value);
  if (!Number.isFinite(step) || step < 0.1 || step > 1000) {
    gridSnapStepInput.value = String(gridSnapStep);
    showToast('Grid snap spacing must be between 0.1 and 1000 mm');
    return;
  }
  gridSnapStep = step;
  localStorage.setItem('benchcad-grid-snap-step', String(gridSnapStep));
  syncTransformControls();
  if (gridSnapEnabled) showToast(`Grid snap spacing · ${gridSnapStep} mm`);
});
allowClippingToggle.addEventListener('change', () => {
  if (allowClippingToggle.checked) {
    clippingAllowed = true;
    localStorage.setItem('benchcad-allow-clipping', 'true');
    showToast('Clipping allowed');
    return;
  }
  if (findAnyPartCollision()) {
    allowClippingToggle.checked = true;
    showToast('Separate overlapping parts before disabling Allow clipping.');
    return;
  }
  clippingAllowed = false;
  localStorage.setItem('benchcad-allow-clipping', 'false');
  showToast('Clipping prevention enabled');
});

function snapValue(value) {
  return Math.round(value / gridSnapStep) * gridSnapStep;
}

function selectPart(group, { toggle = false } = {}) {
  if (toggle && group) {
    if (selectedParts.has(group)) selectedParts.delete(group);
    else selectedParts.add(group);
    selectedPart = selectedParts.has(group) ? group : [...selectedParts].pop() || null;
  } else {
    selectedParts.clear();
    if (group) selectedParts.add(group);
    selectedPart = group || null;
  }
  for (const part of parts) {
    part.traverse((object) => {
      if (!object.isMesh) return;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) {
        if (!material.emissive) continue;
        if (material.userData.originalEmissive === undefined) {
          material.userData.originalEmissive = material.emissive.getHex();
          material.userData.originalEmissiveIntensity = material.emissiveIntensity;
        }
        const selected = selectedParts.has(part);
        material.emissive.set(selected ? '#182449' : material.userData.originalEmissive);
        material.emissiveIntensity = selected ? 0.12 : material.userData.originalEmissiveIntensity;
      }
    });
  }
  updatePartUI();
  updateAnchorOptions();
  syncTransformControls();
  rebuildSelectionOutline();
}

function rebuildSelectionOutline() {
  clearOverlay(selectionOverlay);
  const outlinedParts = new Map([...selectedParts].map((part) => [part, '#e5cc3d']));
  const partA = parts.find((part) => part.userData.partId === document.querySelector('#joint-part-a').value);
  const partB = parts.find((part) => part.userData.partId === document.querySelector('#joint-part-b').value);
  if (partA) outlinedParts.set(partA, '#2583ff');
  if (partB && partB !== partA) outlinedParts.set(partB, '#f04f9a');

  for (const [part, color] of outlinedParts) {
    part.updateMatrixWorld(true);
    part.traverse((object) => {
      if (!object.isMesh || !object.geometry) return;
      const material = new THREE.LineBasicMaterial({
        color,
        depthTest: true,
        depthWrite: false,
        toneMapped: false,
      });
      const outline = new THREE.LineSegments(new THREE.EdgesGeometry(object.geometry, 20), material);
      outline.userData.sourceMesh = object;
      outline.userData.sourcePart = part;
      outline.matrixAutoUpdate = false;
      outline.renderOrder = 2;
      selectionOverlay.add(outline);
    });
  }
  refreshSelectionOutline();
}

function refreshSelectionOutline() {
  const outlinedParts = new Set(selectionOverlay.children.map((outline) => outline.userData.sourcePart).filter(Boolean));
  for (const part of outlinedParts) part.updateMatrixWorld(true);
  const outlineScale = new THREE.Matrix4().makeScale(1.002, 1.002, 1.002);
  for (const outline of selectionOverlay.children) {
    const sourceMesh = outline.userData.sourceMesh;
    if (sourceMesh) outline.matrix.copy(sourceMesh.matrixWorld).multiply(outlineScale);
  }
}

function clonePartSnapshot(source) {
  const originalUserData = source.userData;
  const originalPartRoots = [];
  source.userData = {};
  source.traverse((object) => {
    if (!object.userData.partRoot) return;
    originalPartRoots.push([object, object.userData.partRoot]);
    delete object.userData.partRoot;
  });
  let copy;
  try {
    copy = source.clone(true);
  } finally {
    source.userData = originalUserData;
    for (const [object, partRoot] of originalPartRoots) object.userData.partRoot = partRoot;
  }
  copy.userData = {
    partId: crypto.randomUUID(),
    name: source.userData.name,
    kind: source.userData.kind,
    catalogId: source.userData.catalogId,
    massGrams: source.userData.massGrams ?? 0,
    dimensions: [...source.userData.dimensions],
    color: source.userData.color,
    source: source.userData.source,
    anchors: source.userData.anchors.map((anchor) => ({
      position: anchor.position.clone(),
      axis: anchor.axis.clone(),
      label: anchor.label,
      custom: Boolean(anchor.custom),
    })),
  };
  copy.traverse((object) => {
    if (object.isMesh) {
      object.geometry = object.geometry.clone();
      object.material = Array.isArray(object.material)
        ? object.material.map((material) => material.clone())
        : object.material.clone();
      object.userData.partRoot = copy;
    }
  });
  return copy;
}

function copySelectedParts() {
  if (!selectedParts.size) return;
  const copied = [...selectedParts];
  if (objectClipboard) objectClipboard.parts.forEach((entry) => disposePartResources(entry.snapshot));
  objectClipboard = {
    parts: copied.map((part) => ({ sourceId: part.userData.partId, snapshot: clonePartSnapshot(part) })),
    joints: joints
      .filter((joint) => selectedParts.has(joint.partA) && selectedParts.has(joint.partB))
      .map((joint) => ({
        type: joint.type,
        partAId: joint.partA.userData.partId,
        partBId: joint.partB.userData.partId,
        anchorAIndex: joint.anchorAIndex,
        anchorBIndex: joint.anchorBIndex,
        offsets: [...joint.offsets],
      })),
    pasteCount: 0,
  };
  updatePartUI();
  showToast(`${copied.length} ${copied.length === 1 ? 'part' : 'parts'} copied`);
}

function disposePartResources(part) {
  part.traverse((object) => {
    if (object.geometry) object.geometry.dispose();
    if (object.material) (Array.isArray(object.material) ? object.material : [object.material]).forEach((material) => material.dispose());
  });
}

function pasteParts() {
  if (!objectClipboard) return;
  const minimumSpacing = Math.max(16, gridSnapEnabled ? gridSnapStep * 2 : 16);
  const spacing = gridSnapEnabled ? Math.ceil(minimumSpacing / gridSnapStep) * gridSnapStep : minimumSpacing;
  objectClipboard.pasteCount += 1;
  const pastedBySourceId = new Map();
  const pastedParts = [];
  for (const entry of objectClipboard.parts) {
    const part = clonePartSnapshot(entry.snapshot);
    pastedParts.push(part);
    pastedBySourceId.set(entry.sourceId, part);
  }
  const clusterBounds = new THREE.Box3();
  pastedParts.forEach((part) => {
    part.updateMatrixWorld(true);
    clusterBounds.union(new THREE.Box3().setFromObject(part));
  });
  let translation = new THREE.Vector3(spacing * objectClipboard.pasteCount, 0, 0);
  if (!clippingAllowed && parts.length) {
    let rightmost = -Infinity;
    for (const part of parts) {
      part.updateMatrixWorld(true);
      rightmost = Math.max(rightmost, new THREE.Box3().setFromObject(part).max.x);
    }
    let nextMinX = rightmost + 10;
    if (gridSnapEnabled) nextMinX = Math.ceil(nextMinX / gridSnapStep) * gridSnapStep;
    translation.x = nextMinX - clusterBounds.min.x;
  }
  pastedParts.forEach((part) => part.position.add(translation));
  if (!clippingAllowed) {
    const checkedParts = [...parts];
    for (const part of pastedParts) {
      if (partHasCollision(part, checkedParts)) {
        pastedParts.forEach(disposePartResources);
        showToast('Paste blocked: the copied parts would overlap existing geometry.');
        return;
      }
      checkedParts.push(part);
    }
  }
  pastedParts.forEach((part) => {
    assembly.add(part);
    parts.push(part);
  });
  for (const sourceJoint of objectClipboard.joints) {
    const partA = pastedBySourceId.get(sourceJoint.partAId);
    const partB = pastedBySourceId.get(sourceJoint.partBId);
    if (!partA || !partB) continue;
    joints.push({
      id: crypto.randomUUID(),
      type: sourceJoint.type,
      partA,
      partB,
      anchorAIndex: sourceJoint.anchorAIndex,
      anchorBIndex: sourceJoint.anchorBIndex,
      offsets: [...sourceJoint.offsets],
      point: new THREE.Vector3(),
    });
  }
  rebuildMateMarkers();
  renderJointList();
  updateJointPartSelects();
  selectParts([...pastedBySourceId.values()]);
  document.querySelector('#empty-state').classList.add('hidden');
  showToast(`${pastedBySourceId.size} ${pastedBySourceId.size === 1 ? 'part' : 'parts'} pasted`);
}

function selectParts(partsToSelect) {
  selectedParts.clear();
  for (const part of partsToSelect) selectedParts.add(part);
  selectedPart = partsToSelect[partsToSelect.length - 1] || null;
  for (const part of parts) {
    part.traverse((object) => {
      if (!object.isMesh) return;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) {
        if (!material.emissive) continue;
        if (material.userData.originalEmissive === undefined) {
          material.userData.originalEmissive = material.emissive.getHex();
          material.userData.originalEmissiveIntensity = material.emissiveIntensity;
        }
        const selected = selectedParts.has(part);
        material.emissive.set(selected ? '#182449' : material.userData.originalEmissive);
        material.emissiveIntensity = selected ? 0.12 : material.userData.originalEmissiveIntensity;
      }
    });
  }
  updatePartUI();
  updateAnchorOptions();
  syncTransformControls();
  rebuildSelectionOutline();
}

function updateJointPartSelects() {
  for (const id of ['joint-part-a','joint-part-b']) {
    const select = document.getElementById(id);
    const previous = select.dataset.selectedPartId || select.value;
    select.innerHTML = '<option value="">Select part</option>'
      + parts.map((part) => `<option value="${part.userData.partId}">${escapeHtml(part.userData.name)}</option>`).join('')
      + `<option value="${PICK_PART_OPTION}">Pick from viewport…</option>`;
    if (parts.some((part) => part.userData.partId === previous)) select.value = previous;
  }
  if (parts.length >= 2) {
    if (!document.querySelector('#joint-part-a').value) document.querySelector('#joint-part-a').value = parts[0].userData.partId;
    if (!document.querySelector('#joint-part-b').value) document.querySelector('#joint-part-b').value = parts[1].userData.partId;
  } else if (parts.length === 1) {
    document.querySelector('#joint-part-a').value = parts[0].userData.partId;
  }
  for (const id of ['joint-part-a','joint-part-b']) {
    const select = document.getElementById(id);
    select.dataset.selectedPartId = select.value;
  }
  updateAnchorOptions();
  rebuildSelectionOutline();
}

const jointDescriptions = {
  fixed: 'Aligns the parts once; it does not constrain later movement.',
  'connector-mate': 'Locks linked parts into one rigid group so moving one moves the others with it.',
  revolute: 'Aligns the parts around a hinge-like axis; continuous rotational limits are not simulated yet.',
  slider: 'Aligns the parts along a linear axis; continuous sliding limits are not simulated yet.',
  pin: 'Aligns a Technic pin with a beam hole; it does not simulate friction or later motion.',
  axle: 'Aligns a Technic axle with its connector; it does not simulate axle rotation or later motion.',
};
const jointTypeSelect = document.querySelector('#joint-type');
for (const option of jointTypeSelect.options) {
  option.title = jointDescriptions[option.value];
}
function updateJointTypeDescription() {
  const description = jointDescriptions[jointTypeSelect.value];
  document.querySelector('#joint-type-description').textContent = description;
  jointTypeSelect.title = description;
}
jointTypeSelect.addEventListener('change', updateJointTypeDescription);
updateJointTypeDescription();

function getPartById(id) { return parts.find((part) => part.userData.partId === id); }
function updateAnchorOptions() {
  for (const [selectId, partId] of [['joint-anchor-a','joint-part-a'],['joint-anchor-b','joint-part-b']]) {
    const select = document.getElementById(selectId);
    const part = getPartById(document.getElementById(partId).value);
    const old = select.value;
    const anchors = part ? part.userData.anchors : [];
    select.innerHTML = anchors.map((anchor, i) => `<option value="${i}">${escapeHtml(anchor.label)}</option>`).join('') || '<option value="0">Origin</option>';
    if (anchors[Number(old)]) select.value = old;
  }
}

function makeMateMarker(part, anchor) {
  const marker = new THREE.Group();
  marker.add(new THREE.AxesHelper(6));
  const center = new THREE.Mesh(new THREE.SphereGeometry(0.9, 12, 10), makeMaterial('#ffffff', { emissive: '#506ee5', emissiveIntensity: 0.3 }));
  marker.add(center);
  marker.userData.ownerPart = part;
  anchor.marker = marker;
  connectorOverlay.add(marker);
}

function rebuildMateMarkers() {
  clearOverlay(connectorOverlay);
  for (const part of parts) {
    for (const anchor of part.userData.anchors) {
      anchor.marker = null;
      if (anchor.custom) makeMateMarker(part, anchor);
    }
  }
  refreshMateMarkers();
}

function refreshMateMarkers() {
  const localZ = new THREE.Vector3(0,0,1);
  for (const part of parts) {
    part.updateMatrixWorld(true);
    for (const anchor of part.userData.anchors) {
      if (!anchor.marker) continue;
      anchor.marker.position.copy(part.localToWorld(anchor.position.clone()));
      const localFrame = new THREE.Quaternion().setFromUnitVectors(localZ, anchor.axis);
      anchor.marker.quaternion.copy(part.quaternion).multiply(localFrame);
    }
  }
}

function placeMateConnector(which, hit) {
  const part = hit.object.userData.partRoot;
  if (!part || !hit.face) return;
  const worldNormal = hit.face.normal.clone().applyMatrix3(new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld)).normalize();
  const localNormal = worldNormal.applyQuaternion(part.quaternion.clone().invert()).normalize();
  const anchor = {
    position: part.worldToLocal(hit.point.clone()),
    axis: localNormal,
    label: `Mate ${part.userData.anchors.filter((entry) => entry.custom).length + 1}`,
    custom: true,
  };
  part.userData.anchors.push(anchor);
  rebuildMateMarkers();
  chooseMateConnector(which, part, part.userData.anchors.length - 1);
}

function chooseMateConnector(which, part, anchorIndex) {
  selectPart(part);
  const partSelect = document.getElementById(`joint-part-${which}`);
  partSelect.value = part.userData.partId;
  partSelect.dataset.selectedPartId = part.userData.partId;
  rebuildSelectionOutline();
  updateAnchorOptions();
  document.getElementById(`joint-anchor-${which}`).value = String(anchorIndex);
  setTool('select');
  showToast(`${part.userData.anchors[anchorIndex].label} selected on ${part.userData.name}`);
}

function addCircularMateConnector(which, candidate) {
  const anchors = candidate.part.userData.anchors;
  const anchor = {
    position: candidate.localPosition.clone(),
    axis: candidate.localAxis.clone(),
    label: `Circle ${anchors.filter((entry) => entry.custom).length + 1}`,
    custom: true,
  };
  anchors.push(anchor);
  rebuildMateMarkers();
  updateJointPartSelects();
  chooseMateConnector(which, candidate.part, anchors.length - 1);
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (char) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[char]);
}

document.querySelectorAll('.part-select').forEach((select) => select.addEventListener('change', () => {
  if (select.value === PICK_PART_OPTION) {
    select.value = select.dataset.selectedPartId || '';
    if (!parts.length) {
      showToast('Add a part before picking from the viewport');
      return;
    }
    setTool(`pick-part-${select.id.endsWith('-a') ? 'a' : 'b'}`);
    return;
  }
  select.dataset.selectedPartId = select.value;
  updateAnchorOptions();
  rebuildSelectionOutline();
}));
document.querySelector('#create-joint').addEventListener('click', createJoint);

const jointDialog = document.querySelector('#joint-dialog');
const openJointsButton = document.querySelector('#open-joints');
const jointDialogHeading = jointDialog.querySelector('.joint-dialog-heading');
let jointDialogDrag = null;
jointDialogHeading.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || event.target.closest('button')) return;
  const bounds = jointDialog.getBoundingClientRect();
  jointDialogDrag = {
    pointerId: event.pointerId,
    offsetX: event.clientX - bounds.left,
    offsetY: event.clientY - bounds.top,
  };
  jointDialog.style.left = `${bounds.left}px`;
  jointDialog.style.top = `${bounds.top}px`;
  jointDialog.style.right = 'auto';
  event.preventDefault();
});
document.addEventListener('pointermove', (event) => {
  if (!jointDialogDrag || event.pointerId !== jointDialogDrag.pointerId) return;
  const bounds = jointDialog.getBoundingClientRect();
  const left = Math.max(0, Math.min(event.clientX - jointDialogDrag.offsetX, window.innerWidth - bounds.width));
  const top = Math.max(0, Math.min(event.clientY - jointDialogDrag.offsetY, window.innerHeight - bounds.height));
  jointDialog.style.left = `${left}px`;
  jointDialog.style.top = `${top}px`;
});
function stopJointDialogDrag(event) {
  if (jointDialogDrag && event.pointerId === jointDialogDrag.pointerId) jointDialogDrag = null;
}
document.addEventListener('pointerup', stopJointDialogDrag);
document.addEventListener('pointercancel', stopJointDialogDrag);
openJointsButton.addEventListener('click', () => {
  if (jointDialog.open) {
    jointDialog.close();
    return;
  }
  jointDialog.show();
  openJointsButton.classList.add('active');
  openJointsButton.setAttribute('aria-expanded', 'true');
});
document.querySelector('#close-joints').addEventListener('click', () => jointDialog.close());
jointDialog.addEventListener('close', () => {
  openJointsButton.classList.remove('active');
  openJointsButton.setAttribute('aria-expanded', 'false');
  openJointsButton.focus();
});

function createJoint() {
  const partA = getPartById(document.querySelector('#joint-part-a').value);
  const partB = getPartById(document.querySelector('#joint-part-b').value);
  const feedback = document.querySelector('#joint-feedback');
  feedback.classList.remove('hidden', 'success');
  if (!partA || !partB) {
    feedback.textContent = 'Add at least two parts to create a joint.';
    return;
  }
  if (partA === partB) {
    feedback.textContent = 'Choose two different parts for a joint.';
    return;
  }
  let anchorAIndex = Number(document.querySelector('#joint-anchor-a').value) || 0;
  let anchorBIndex = Number(document.querySelector('#joint-anchor-b').value) || 0;
  const type = document.querySelector('#joint-type').value;
  const automaticPinSeat = getAutomaticPinSeat(partA, partB, anchorAIndex, anchorBIndex, type);
  if (automaticPinSeat?.error) {
    feedback.textContent = automaticPinSeat.error;
    return;
  }
  if (automaticPinSeat) {
    if (automaticPinSeat.side === 'a') anchorAIndex = automaticPinSeat.index;
    else anchorBIndex = automaticPinSeat.index;
    document.querySelector(`#joint-anchor-${automaticPinSeat.side}`).value = String(automaticPinSeat.index);
  }
  const anchorA = partA.userData.anchors[anchorAIndex] || partA.userData.anchors[0];
  const anchorB = partB.userData.anchors[anchorBIndex] || partB.userData.anchors[0];
  const offsets = ['x','y','z'].map((axis) => Number(document.getElementById(`offset-${axis}`).value) || 0);
  const originalTransform = captureTransform(partA);
  const connectedComponent = getConnectorMateComponent(partA);
  const rigidComponent = type === 'connector-mate' || connectedComponent.size > 1 ? connectedComponent : null;
  const originalComponentTransforms = rigidComponent ? captureComponentTransforms(rigidComponent) : null;
  const worldAxisA = anchorA.axis.clone().applyQuaternion(partA.quaternion).normalize();
  const worldAxisB = anchorB.axis.clone().applyQuaternion(partB.quaternion).normalize();
  const axisRelation = jointAxisRelation(type);
  const align = new THREE.Quaternion().setFromUnitVectors(worldAxisA, worldAxisB.multiplyScalar(axisRelation));
  partA.quaternion.premultiply(align);
  partA.updateMatrixWorld(true);
  partB.updateMatrixWorld(true);
  const pointA = partA.localToWorld(anchorA.position.clone());
  const pointB = partB.localToWorld(anchorB.position.clone());
  partA.position.add(pointB.sub(pointA));
  partA.position.add(new THREE.Vector3(...offsets).applyQuaternion(partA.quaternion));
  partA.updateMatrixWorld(true);
  if (rigidComponent) applyRigidComponentTransform(partA, originalComponentTransforms, captureTransform(partA));
  const proposedComponentTransforms = rigidComponent ? captureComponentTransforms(rigidComponent) : null;
  const collision = !clippingAllowed && (rigidComponent
    ? componentTransformPathHasCollision(rigidComponent, originalComponentTransforms, proposedComponentTransforms)
    : partHasCollision(partA));
  if (collision) {
    if (rigidComponent) restoreComponentTransforms(originalComponentTransforms);
    else restoreTransform(partA, originalTransform);
    feedback.textContent = 'Joint blocked: moving Part A would overlap another part. Enable Allow clipping to continue.';
    showToast('Joint blocked because it would clip parts together.');
    return;
  }
  const joint = {
    id: crypto.randomUUID(), type, partA, partB, anchorAIndex, anchorBIndex, offsets,
    point: partA.localToWorld(anchorA.position.clone()),
  };
  joints.push(joint);
  lastValidComponentTransforms = captureComponentTransforms(getConnectorMateComponent(partA));
  selectPart(partA);
  renderJointList();
  feedback.classList.add('success');
  feedback.textContent = `${jointTypeName(type)} joint created with ${offsets.map((value) => value.toFixed(1)).join(', ')} mm offset.${automaticPinSeat ? ' Pin seating adjusted to prevent beam overlap.' : ''}`;
  showToast(automaticPinSeat ? 'Beam positioned to avoid pin-side overlap' : `${jointTypeName(type)} joint created`);
  updatePartUI();
}

function jointAxisRelation(type) {
  return type === 'fixed' || type === 'connector-mate' ? -1 : 1;
}

function jointTypeName(type) {
  return type === 'connector-mate' ? 'Connector mate' : capitalize(type);
}

function getAutomaticPinSeat(partA, partB, anchorAIndex, anchorBIndex, type) {
  const isBuiltInPin = (part) => part.userData.source === 'Technic starter library' && part.userData.catalogId === 'pin';
  const isBuiltInBeam = (part) => part.userData.source === 'Technic starter library' && part.userData.catalogId?.startsWith('beam-');
  const pin = isBuiltInPin(partA) ? partA : isBuiltInPin(partB) ? partB : null;
  const beam = isBuiltInBeam(partA) ? partA : isBuiltInBeam(partB) ? partB : null;
  if (!pin || !beam) return null;

  const pinSide = pin === partA ? 'a' : 'b';
  const pinIndex = pin === partA ? anchorAIndex : anchorBIndex;
  const beamIndex = beam === partA ? anchorAIndex : anchorBIndex;
  const pinAnchor = pin.userData.anchors[pinIndex];
  const beamAnchor = beam.userData.anchors[beamIndex];
  if (!pinAnchor?.label.startsWith('Pin seat') || !beamAnchor?.label.startsWith('Hole') || beamAnchor.custom) return null;

  const attachedJoints = joints.filter((joint) => {
    let connectedBeam;
    let pinConnectorIndex;
    let beamConnectorIndex;
    if (joint.partA === pin && isBuiltInBeam(joint.partB)) {
      connectedBeam = joint.partB;
      pinConnectorIndex = joint.anchorAIndex;
      beamConnectorIndex = joint.anchorBIndex;
    } else if (joint.partB === pin && isBuiltInBeam(joint.partA)) {
      connectedBeam = joint.partA;
      pinConnectorIndex = joint.anchorBIndex;
      beamConnectorIndex = joint.anchorAIndex;
    } else {
      return false;
    }
    return pin.userData.anchors[pinConnectorIndex]?.label.startsWith('Pin seat')
      && connectedBeam.userData.anchors[beamConnectorIndex]?.label.startsWith('Hole')
      && !connectedBeam.userData.anchors[beamConnectorIndex].custom;
  });
  const attachedBeams = new Set(attachedJoints.map((joint) => joint.partA === pin ? joint.partB : joint.partA));
  if (attachedBeams.has(beam)) return null;
  if (attachedBeams.size >= 2) return { error: 'Both sides of this friction pin already have beams attached.' };
  if (!attachedJoints.length) return null;

  const previousJoint = attachedJoints[0];
  const previousPinIndex = previousJoint.partA === pin ? previousJoint.anchorAIndex : previousJoint.anchorBIndex;
  if (!pin.userData.anchors[previousPinIndex]?.label.startsWith('Pin seat')) return null;
  const previousRelation = jointAxisRelation(previousJoint.type);
  const currentRelation = jointAxisRelation(type);
  const oppositeSeat = previousRelation === currentRelation ? 1 - previousPinIndex : previousPinIndex;
  return { side: pinSide, index: oppositeSeat };
}

function capitalize(value) { return value.charAt(0).toUpperCase() + value.slice(1); }
function renderJointList() {
  const list = document.querySelector('#joints-list');
  document.querySelector('#joint-list-count').textContent = String(joints.length);
  list.innerHTML = joints.length ? joints.map((joint) => `<div class="joint-item"><span class="joint-item-icon">${joint.type === 'revolute' ? '⟳' : joint.type === 'slider' ? '↔' : '⌁'}</span><div class="joint-item-info"><strong>${escapeHtml(joint.partA.userData.name)} ↔ ${escapeHtml(joint.partB.userData.name)}</strong><span>${jointTypeName(joint.type)} · ${escapeHtml(joint.partA.userData.anchors[joint.anchorAIndex].label)} to ${escapeHtml(joint.partB.userData.anchors[joint.anchorBIndex].label)}</span><span class="joint-offset">Offset ${joint.offsets.map((value) => value.toFixed(1)).join(', ')} mm</span></div><button class="joint-remove" data-remove-joint="${joint.id}" title="Remove joint" aria-label="Remove joint">×</button></div>`).join('') : '<div class="joints-empty">No joints yet. Connect two parts to get started.</div>';
  refreshJointMarkers();
}

function refreshJointMarkers() {
  const activeJointIds = new Set(joints.map((joint) => joint.id));
  for (const marker of [...jointOverlay.children]) {
    if (activeJointIds.has(marker.userData.jointId)) continue;
    jointOverlay.remove(marker);
    disposeOverlayObject(marker);
  }
  joints.forEach((joint) => {
    if (!joint.partA.parent || !joint.partB.parent) return;
    joint.partA.updateMatrixWorld(true);
    joint.point.copy(joint.partA.localToWorld(joint.partA.userData.anchors[joint.anchorAIndex].position.clone()));
    let marker = jointOverlay.children.find((child) => child.userData.jointId === joint.id);
    if (!marker) {
      marker = new THREE.Mesh(new THREE.SphereGeometry(2.15, 16, 12), makeMaterial('#6179e6', { emissive: '#3549b8', emissiveIntensity: 0.22 }));
      marker.userData.jointId = joint.id;
      jointOverlay.add(marker);
    }
    marker.position.copy(joint.point);
  });
  document.querySelector('#joint-total').textContent = String(joints.length);
}
document.querySelector('#joints-list').addEventListener('click', (event) => {
  const button = event.target.closest('[data-remove-joint]');
  if (!button) return;
  const index = joints.findIndex((joint) => joint.id === button.dataset.removeJoint);
  if (index >= 0) joints.splice(index, 1);
  renderJointList();
});

document.querySelector('#delete-part').addEventListener('click', () => {
  if (!selectedParts.size) return;
  const removed = [...selectedParts];
  const removedSet = new Set(removed);
  const label = removed.length === 1 ? removed[0].userData.name : `${removed.length} parts`;
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    if (removedSet.has(parts[i])) parts.splice(i, 1);
  }
  for (let i = joints.length - 1; i >= 0; i -= 1) {
    if (removedSet.has(joints[i].partA) || removedSet.has(joints[i].partB)) joints.splice(i, 1);
  }
  transformControls.detach();
  for (const part of removed) {
    assembly.remove(part);
    disposePartResources(part);
  }
  selectPart(null);
  rebuildMateMarkers();
  renderJointList();
  updateJointPartSelects();
  if (parts.length === 0) document.querySelector('#empty-state').classList.remove('hidden');
  showToast(`${label} removed`);
});

function showToast(message) {
  const toast = document.querySelector('#toast');
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 2300);
}

function disposeOverlayObject(object) {
  object.traverse((child) => {
    if (child.geometry) child.geometry.dispose();
    if (child.material) (Array.isArray(child.material) ? child.material : [child.material]).forEach((material) => material.dispose());
  });
}

function clearOverlay(group) {
  for (const child of [...group.children]) {
    group.remove(child);
    disposeOverlayObject(child);
  }
}

function setTool(tool) {
  if (workspaceView === 'simulate' && tool !== 'select') return;
  if (['move','rotate'].includes(tool) && !selectedPart) {
    showToast('Select a part before moving or rotating it');
    return;
  }
  activeTool = tool;
  hoveredMateConnector = null;
  document.querySelector('#connector-hover').classList.add('hidden');
  for (const [id, value] of [['select-tool','select'],['measure-tool','measure'],['move-tool','move'],['rotate-tool','rotate']]) {
    document.getElementById(id).classList.toggle('active', tool === value);
  }
  document.querySelectorAll('.pick-connector').forEach((button) => {
    button.classList.toggle('active', tool === `pick-anchor-${button.dataset.pickConnector}`);
  });
  document.querySelector('#measure-hint').classList.toggle('hidden', tool !== 'measure');
  const pickingConnector = tool.startsWith('pick-anchor-');
  const pickingPart = tool.startsWith('pick-part-');
  document.querySelector('#viewport-hint').classList.toggle('hidden', !pickingConnector && !pickingPart);
  if (tool.startsWith('pick-anchor-')) {
    const side = tool.endsWith('-a') ? 'A' : 'B';
    document.querySelector('#viewport-hint-text').textContent = `Connector ${side}: hover a circle to snap, or click a surface`;
  } else if (pickingPart) {
    const side = tool.endsWith('-a') ? 'A' : 'B';
    document.querySelector('#viewport-hint-text').textContent = `Part ${side}: click a part in the viewport`;
  }
  renderer.domElement.style.cursor = ['measure','pick-anchor-a','pick-anchor-b','pick-part-a','pick-part-b'].includes(tool) ? 'crosshair' : 'default';
  if (tool !== 'measure') clearMeasurement();
  syncTransformControls();
}
function setWorkspaceView(view) {
  const previousView = workspaceView;
  workspaceView = ['forces', 'simulate'].includes(view) ? view : 'editor';
  if (previousView === 'simulate' && workspaceView !== 'simulate') resetSimulation();
  document.querySelector('.viewport-panel').classList.toggle('forces-mode', workspaceView !== 'editor');
  for (const [id, name] of [['editor-view-tab', 'editor'], ['forces-view-tab', 'forces'], ['simulate-view-tab', 'simulate']]) {
    document.getElementById(id).classList.toggle('active', workspaceView === name);
    document.getElementById(id).setAttribute('aria-selected', String(workspaceView === name));
  }
  document.querySelector('#forces-analysis').classList.toggle('hidden', workspaceView !== 'forces');
  document.querySelector('#sim-panel').classList.toggle('hidden', workspaceView !== 'simulate');
  forceOverlay.visible = workspaceView === 'forces';
  if (workspaceView !== 'editor') setTool('select');
  if (workspaceView === 'simulate') updateSimulationPanel(null);
  scheduleForcesRefresh();
}
document.querySelector('#editor-view-tab').addEventListener('click', () => setWorkspaceView('editor'));
document.querySelector('#forces-view-tab').addEventListener('click', () => setWorkspaceView('forces'));
document.querySelector('#simulate-view-tab').addEventListener('click', () => setWorkspaceView('simulate'));

// ---------- Simulate tab ----------
const RAPIER_URL = 'https://cdn.jsdelivr.net/npm/@dimforge/rapier3d-compat@0.21.0/dist/rapier.mjs';
const simOverlay = new THREE.Group();
scene.add(simOverlay);
let rapierPromise = null;
let simulation = null;
let simRunning = false;
let simSnapshot = null;
let simHeatBackup = null;
let simLastFrame = 0;
let simStarting = false;

function loadRapier() {
  rapierPromise ??= import(RAPIER_URL).then(async (module) => {
    const RAPIER = module.default ?? module;
    await RAPIER.init();
    return RAPIER;
  }).catch((error) => {
    rapierPromise = null;
    throw error;
  });
  return rapierPromise;
}

function setSimMessage(text) {
  const message = document.querySelector('#sim-message');
  message.textContent = text;
  message.classList.toggle('hidden', !text);
}

function applyHeatmap(enabled) {
  if (!enabled) {
    if (simHeatBackup) for (const [material, color] of simHeatBackup) material.color.copy(color);
    simHeatBackup = null;
    return;
  }
  if (!simulation) return;
  simHeatBackup ??= new Map();
  for (const { part, share } of simulation.getState().perPart) {
    const color = heatColor(Math.sqrt(share));
    part.traverse((object) => {
      if (!object.isMesh) return;
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        if (!material.color) continue;
        if (!simHeatBackup.has(material)) simHeatBackup.set(material, material.color.clone());
        material.color.copy(color);
      }
    });
  }
}

function resetSimulation() {
  simRunning = false;
  applyHeatmap(false);
  if (simulation) {
    simulation.dispose();
    simulation = null;
  }
  if (simSnapshot) {
    restoreComponentTransforms(simSnapshot);
    simSnapshot = null;
  }
  clearOverlay(simOverlay);
  grid.visible = true;
  document.querySelector('#sim-play').textContent = '▶ Start';
  setSimMessage('');
  refreshJointMarkers();
  if (selectedPart) refreshSelectionOutline();
  if (workspaceView === 'simulate') updateSimulationPanel(null);
}

async function startOrToggleSimulation() {
  if (simStarting) return;
  if (simulation) {
    simRunning = !simRunning;
    simLastFrame = performance.now();
    document.querySelector('#sim-play').textContent = simRunning ? '❚❚ Pause' : '▶ Resume';
    return;
  }
  if (!parts.length) {
    setSimMessage('Add parts to the editor first, then come back to simulate them.');
    return;
  }
  simStarting = true;
  setSimMessage('Loading physics engine…');
  try {
    const RAPIER = await loadRapier();
    if (workspaceView !== 'simulate') return;
    simSnapshot = captureComponentTransforms(new Set(parts));
    simulation = new PhysicsSimulation(RAPIER, parts, joints, {
      gravityScale: Number(document.querySelector('#sim-gravity').value),
      dropHeightMm: Math.max(0, Number(document.querySelector('#sim-drop').value) || 0),
    });
    grid.visible = false;
    transformControls.detach();
    simRunning = true;
    simLastFrame = performance.now();
    document.querySelector('#sim-play').textContent = '❚❚ Pause';
    const assumed = simulation.getState().assumedMassParts;
    setSimMessage(assumed ? `${assumed} part${assumed === 1 ? ' has' : 's have'} no weight set and simulate as 1 g.` : '');
    if (document.querySelector('#sim-heatmap').checked) applyHeatmap(true);
  } catch (error) {
    setSimMessage(`Could not start the simulation: ${error.message}. The physics engine is loaded from the internet.`);
    if (simulation) { simulation.dispose(); simulation = null; }
    simSnapshot = null;
  } finally {
    simStarting = false;
  }
}

const formatNumber = (value, digits = 1) => Number.isFinite(value) ? value.toFixed(digits) : '—';
const statusText = {
  stable: ['Stable', 'good'], settling: ['Settling', 'warn'], tipping: ['Tipping over', 'bad'], airborne: ['Airborne', 'warn'], ready: ['Ready', 'idle'],
};

function updateSimulationPanel(state) {
  const [label, tone] = statusText[state?.status ?? 'ready'];
  const chip = document.querySelector('#sim-status');
  chip.textContent = label;
  chip.dataset.tone = tone;
  const set = (id, value) => { document.getElementById(id).textContent = value; };
  if (!state) {
    for (const id of ['sim-mass', 'sim-com-height', 'sim-margin', 'sim-speed', 'sim-kinetic', 'sim-potential', 'sim-time', 'sim-supports']) set(id, '—');
    document.querySelector('#sim-loads').innerHTML = '';
    return;
  }
  set('sim-mass', `${formatMass(state.totalGrams)} g`);
  set('sim-com-height', `${formatNumber(state.comHeight)} mm`);
  set('sim-margin', Number.isFinite(state.support.margin) ? `${state.support.margin >= 0 ? '' : '−'}${formatNumber(Math.abs(state.support.margin))} mm` : 'no contact');
  set('sim-speed', `${formatNumber(state.speed, 0)} mm/s`);
  set('sim-kinetic', `${formatNumber(state.kinetic * 1000, 2)} mJ`);
  set('sim-potential', `${formatNumber(state.potential * 1000, 2)} mJ`);
  set('sim-time', `${formatNumber(state.time, 2)} s`);
  set('sim-supports', String(state.support.hull.length));
  const gramsPerNewton = 1000 / (GRAVITY * (simulation?.gravityScale || 1) || 1);
  document.querySelector('#sim-loads').innerHTML = state.support.loads.length
    ? [...state.support.loads].sort((a, b) => b.load - a.load).slice(0, 6)
      .map((entry, index) => `<div><span>Support ${index + 1}</span><strong>${formatNumber(entry.load * gramsPerNewton, 0)} g</strong></div>`).join('')
    : '';
}

function updateSimulationVisuals(state) {
  clearOverlay(simOverlay);
  const groundY = simulation.groundY;
  const bounds = new THREE.Box3();
  parts.forEach((part) => bounds.union(new THREE.Box3().setFromObject(part)));
  const size = Math.max(bounds.getSize(new THREE.Vector3()).length(), 40);
  const arrowMax = THREE.MathUtils.clamp(size * 0.45, 18, 90);

  const gridSize = Math.max(400, Math.ceil(size * 4 / 40) * 40);
  const floor = new THREE.GridHelper(gridSize, gridSize / 10, 0x8c97aa, 0xc9d0dc);
  floor.position.set(Math.round(state.com.x / 10) * 10, groundY - 0.05, Math.round(state.com.z / 10) * 10);
  simOverlay.add(floor);

  const com = state.com;
  const marker = new THREE.Mesh(
    new THREE.SphereGeometry(Math.max(2.5, size * 0.025), 18, 12),
    new THREE.MeshBasicMaterial({ color: 0x4b67db, depthTest: false, toneMapped: false }),
  );
  marker.position.copy(com);
  marker.renderOrder = 6;
  simOverlay.add(marker);
  const gravityLength = Math.min(arrowMax, Math.max(10, com.y - groundY));
  simOverlay.add(new THREE.ArrowHelper(new THREE.Vector3(0, -1, 0), com, gravityLength, 0x4b67db, 6, 4));
  const projection = new THREE.Vector3(com.x, groundY, com.z);
  const drop = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([com, projection]),
    new THREE.LineDashedMaterial({ color: 0x4b67db, dashSize: 3, gapSize: 2, transparent: true, opacity: 0.7, depthTest: false }),
  );
  drop.computeLineDistances();
  drop.renderOrder = 5;
  simOverlay.add(drop);
  const footprint = new THREE.Mesh(
    new THREE.CircleGeometry(Math.max(2, size * 0.02), 20).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x4b67db, depthTest: false, toneMapped: false }),
  );
  footprint.position.copy(projection).setY(groundY + 0.2);
  footprint.renderOrder = 5;
  simOverlay.add(footprint);

  if (!document.querySelector('#sim-supports-toggle').checked || !state.support.hull.length) return;
  const stable = state.support.status === 'stable';
  const color = stable ? 0x2fa66a : 0xe0524a;
  const outline = state.support.hull.map(([x, z]) => new THREE.Vector3(x, groundY + 0.3, z));
  const loop = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(outline), new THREE.LineBasicMaterial({ color, depthTest: false }));
  loop.renderOrder = 5;
  simOverlay.add(loop);
  if (outline.length >= 3) {
    const fan = new THREE.Mesh(
      new THREE.ShapeGeometry(new THREE.Shape(state.support.hull.map(([x, z]) => new THREE.Vector2(x, -z)))).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide }),
    );
    fan.position.y = groundY + 0.2;
    simOverlay.add(fan);
  }
  const heaviest = Math.max(...state.support.loads.map((entry) => entry.load), 1e-9);
  for (const { point, load } of state.support.loads) {
    if (load <= heaviest * 0.02) continue;
    const length = Math.max(4, arrowMax * 0.8 * (load / heaviest));
    simOverlay.add(new THREE.ArrowHelper(new THREE.Vector3(0, 1, 0), new THREE.Vector3(point[0], groundY, point[1]), length, 0x2fa66a, Math.min(5, length * 0.4), 3));
  }
}

function stepSimulationFrame(now) {
  if (!simulation) return;
  const speed = Number(document.querySelector('#sim-timescale').value) || 1;
  if (simRunning) simulation.step(((now - simLastFrame) / 1000) * speed);
  simLastFrame = now;
  const state = simulation.getState();
  if (simRunning && document.querySelector('#sim-heatmap').checked && !simHeatBackup) applyHeatmap(true);
  updateSimulationPanel(state);
  updateSimulationVisuals(state);
}

document.querySelector('#sim-play').addEventListener('click', startOrToggleSimulation);
document.querySelector('#sim-reset').addEventListener('click', resetSimulation);
document.querySelector('#sim-push').addEventListener('click', () => {
  if (!simulation) return;
  simulation.push(new THREE.Vector3(1, 0.15, 0.4), 250);
  simRunning = true;
  simLastFrame = performance.now();
  document.querySelector('#sim-play').textContent = '❚❚ Pause';
});
document.querySelector('#sim-heatmap').addEventListener('change', (event) => applyHeatmap(event.currentTarget.checked));
for (const id of ['sim-gravity', 'sim-drop']) {
  document.getElementById(id).addEventListener('change', () => { if (simulation) resetSimulation(); });
}
document.querySelector('#select-tool').addEventListener('click', () => setTool('select'));
document.querySelector('#measure-tool').addEventListener('click', () => setTool('measure'));
document.querySelector('#move-tool').addEventListener('click', () => setTool('move'));
document.querySelector('#rotate-tool').addEventListener('click', () => setTool('rotate'));
document.querySelectorAll('.pick-connector').forEach((button) => button.addEventListener('click', () => setTool(`pick-anchor-${button.dataset.pickConnector}`)));
document.querySelector('#cancel-viewport-tool').addEventListener('click', () => setTool('select'));
document.querySelector('#clear-measure').addEventListener('click', clearMeasurement);
document.querySelector('#copy-selection').addEventListener('click', copySelectedParts);
document.querySelector('#paste-selection').addEventListener('click', pasteParts);

function clearMeasurement() {
  measurePoints = [];
  clearOverlay(measureOverlay);
  document.querySelector('#measure-hint').textContent = 'Click two points on a part to measure ';
  const clear = document.createElement('button');
  clear.id = 'clear-measure';
  clear.textContent = 'Clear';
  document.querySelector('#measure-hint').append(clear);
  clear.addEventListener('click', clearMeasurement);
}

function addMeasurement(points) {
  clearOverlay(measureOverlay);
  const material = makeMaterial('#e26f54', { emissive: '#963c2b', emissiveIntensity: 0.2 });
  for (const point of points) {
    const marker = new THREE.Mesh(new THREE.SphereGeometry(1.15, 16, 12), material);
    marker.position.copy(point);
    measureOverlay.add(marker);
  }
  const lineGeometry = new THREE.BufferGeometry().setFromPoints(points);
  const line = new THREE.Line(lineGeometry, new THREE.LineBasicMaterial({ color: '#e26f54', depthTest: false }));
  line.renderOrder = 10;
  measureOverlay.add(line);
  const distance = points[0].distanceTo(points[1]);
  const hint = document.querySelector('#measure-hint');
  hint.replaceChildren(document.createTextNode(`Distance: ${distance.toFixed(2)} mm`));
  const clear = document.createElement('button');
  clear.id = 'clear-measure';
  clear.textContent = 'Clear';
  hint.append(clear);
  clear.addEventListener('click', clearMeasurement);
}

const viewport = document.querySelector('#viewport');
function resize() {
  const width = viewport.clientWidth;
  const height = viewport.clientHeight;
  if (!width || !height) return;
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer.setSize(width, height, false);
}
new ResizeObserver(resize).observe(viewport);
resize();

function updatePointer(event) {
  const bounds = renderer.domElement.getBoundingClientRect();
  pointer.x = ((event.clientX - bounds.left) / bounds.width) * 2 - 1;
  pointer.y = -((event.clientY - bounds.top) / bounds.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
}

const circularFeatureCache = new WeakMap();

function getCircularFeatures(geometry) {
  const cached = circularFeatureCache.get(geometry);
  if (cached) return cached;
  const positions = geometry.attributes.position;
  if (!positions || positions.count < 3) return [];
  const index = geometry.index;
  const available = index ? index.count : positions.count;
  const start = geometry.drawRange.start || 0;
  const end = Number.isFinite(geometry.drawRange.count)
    ? Math.min(available, start + geometry.drawRange.count)
    : available;
  const edgeMap = new Map();
  const vertices = new Map();
  const vertexKey = (vertexIndex) => {
    const point = new THREE.Vector3().fromBufferAttribute(positions, vertexIndex);
    const key = `${point.x.toFixed(4)},${point.y.toFixed(4)},${point.z.toFixed(4)}`;
    vertices.set(key, point);
    return key;
  };
  for (let offset = start; offset + 2 < end; offset += 3) {
    const indices = index
      ? [index.getX(offset), index.getX(offset + 1), index.getX(offset + 2)]
      : [offset, offset + 1, offset + 2];
    const points = indices.map((vertex) => new THREE.Vector3().fromBufferAttribute(positions, vertex));
    const normal = points[1].clone().sub(points[0]).cross(points[2].clone().sub(points[0])).normalize();
    for (let edge = 0; edge < 3; edge += 1) {
      const first = vertexKey(indices[edge]);
      const second = vertexKey(indices[(edge + 1) % 3]);
      const key = first < second ? `${first}|${second}` : `${second}|${first}`;
      const entry = edgeMap.get(key) || { first, second, normals: [] };
      entry.normals.push(normal);
      edgeMap.set(key, entry);
    }
  }
  const adjacency = new Map();
  for (const edge of edgeMap.values()) {
    if (edge.normals.length < 2 || !edge.normals.some((normal, index) =>
      edge.normals.slice(index + 1).some((other) => normal.dot(other) < 0.82))) continue;
    for (const [from, to] of [[edge.first, edge.second], [edge.second, edge.first]]) {
      const neighbors = adjacency.get(from) || new Set();
      neighbors.add(to);
      adjacency.set(from, neighbors);
    }
  }
  const visited = new Set();
  const features = [];
  for (const startKey of adjacency.keys()) {
    if (visited.has(startKey)) continue;
    const component = [];
    const stack = [startKey];
    visited.add(startKey);
    while (stack.length) {
      const key = stack.pop();
      component.push(vertices.get(key));
      for (const neighbor of adjacency.get(key)) {
        if (visited.has(neighbor)) continue;
        visited.add(neighbor);
        stack.push(neighbor);
      }
    }
    if (component.length < 8) continue;
    const center = component.reduce((sum, point) => sum.add(point), new THREE.Vector3())
      .multiplyScalar(1 / component.length);
    let farthest = component[0];
    for (const point of component) {
      if (point.distanceToSquared(component[0]) > farthest.distanceToSquared(component[0])) farthest = point;
    }
    const baseline = farthest.clone().sub(component[0]);
    let normal = null;
    let normalLength = 0;
    for (const point of component) {
      const candidate = baseline.clone().cross(point.clone().sub(component[0]));
      if (candidate.lengthSq() > normalLength) {
        normal = candidate;
        normalLength = candidate.lengthSq();
      }
    }
    if (!normal || normalLength < 1e-8) continue;
    normal.normalize();
    const radii = [];
    let planar = true;
    for (const point of component) {
      const offset = point.clone().sub(center);
      if (Math.abs(offset.dot(normal)) > Math.max(0.08, center.distanceTo(point) * 0.025)) planar = false;
      offset.addScaledVector(normal, -offset.dot(normal));
      radii.push(offset.length());
    }
    const radius = radii.reduce((sum, value) => sum + value, 0) / radii.length;
    const deviation = radii.reduce((maximum, value) => Math.max(maximum, Math.abs(value - radius)), 0);
    if (!planar || radius < 1 || deviation > Math.max(0.12, radius * 0.06)) continue;
    features.push({ position: center, axis: normal, radius });
  }
  circularFeatureCache.set(geometry, features);
  return features;
}

function circularMateTargets(part) {
  const rawTargets = [];
  part.updateMatrixWorld(true);
  part.traverse((mesh) => {
    if (!mesh.isMesh || !mesh.geometry) return;
    const features = getCircularFeatures(mesh.geometry);
    if (!features.length) return;
    const partInverse = part.matrixWorld.clone().invert();
    const relativeMatrix = partInverse.multiply(mesh.matrixWorld);
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(relativeMatrix);
    for (const feature of features) {
      const position = feature.position.clone().applyMatrix4(relativeMatrix);
      const axis = feature.axis.clone().applyMatrix3(normalMatrix).normalize();
      rawTargets.push({ position, axis, radius: feature.radius });
    }
  });
  const paired = new Set();
  const targets = [];
  for (let index = 0; index < rawTargets.length; index += 1) {
    if (paired.has(index)) continue;
    const first = rawTargets[index];
    let target = first;
    for (let otherIndex = index + 1; otherIndex < rawTargets.length; otherIndex += 1) {
      if (paired.has(otherIndex)) continue;
      const second = rawTargets[otherIndex];
      if (Math.abs(first.axis.dot(second.axis)) < 0.98 || Math.abs(first.radius - second.radius) > 0.15) continue;
      const delta = second.position.clone().sub(first.position);
      const axialDistance = delta.dot(first.axis);
      delta.addScaledVector(first.axis, -axialDistance);
      if (Math.abs(axialDistance) < 0.2 || delta.length() > 0.2) continue;
      target = {
        position: first.position.clone().add(second.position).multiplyScalar(0.5),
        axis: first.axis,
        radius: (first.radius + second.radius) / 2,
      };
      paired.add(otherIndex);
      break;
    }
    paired.add(index);
    if (part.userData.anchors.some((anchor) => anchor.label !== 'Origin'
      && anchor.position.distanceTo(target.position) < 0.2 && Math.abs(anchor.axis.dot(target.axis)) > 0.98)) continue;
    targets.push({ ...target, label: 'Circle center' });
  }
  return targets;
}

function findHoverMateConnector(event) {
  const canvasBounds = renderer.domElement.getBoundingClientRect();
  const viewportBounds = viewport.getBoundingClientRect();
  const hits = raycaster.intersectObjects(parts.flatMap((part) => part.children), true);
  let closest = null;
  const consider = (part, anchor, index, localPosition, localAxis, radius, isCircle) => {
    const worldPoint = part.localToWorld(localPosition.clone());
    const projected = worldPoint.clone().project(camera);
    if (projected.z < -1 || projected.z > 1) return;
    const screenX = canvasBounds.left + (projected.x + 1) * canvasBounds.width / 2;
    const screenY = canvasBounds.top + (1 - projected.y) * canvasBounds.height / 2;
    const radial = new THREE.Vector3(1,0,0);
    radial.addScaledVector(localAxis, -radial.dot(localAxis)).normalize().multiplyScalar(radius);
    const edge = part.localToWorld(localPosition.clone().add(radial)).project(camera);
    const radiusPixels = Math.hypot((edge.x - projected.x) * canvasBounds.width / 2, (edge.y - projected.y) * canvasBounds.height / 2);
    const threshold = Math.max(6, Math.min(18, radiusPixels * 1.3));
    const pointerDistance = Math.hypot(event.clientX - screenX, event.clientY - screenY);
    if (pointerDistance > threshold) return;
    const anchorDistance = raycaster.ray.origin.distanceTo(worldPoint);
    if (hits[0] && hits[0].distance + 1 < anchorDistance) return;
    const score = pointerDistance / threshold;
    if (!closest || score < closest.score) {
      closest = { part, anchor, index, worldPoint, screenX, screenY, score, isCircle };
      if (isCircle) {
        closest.localPosition = localPosition.clone();
        closest.localAxis = localAxis.clone();
      }
    }
  };
  for (const part of parts) {
    part.updateMatrixWorld(true);
    for (let index = 0; index < part.userData.anchors.length; index += 1) {
      const anchor = part.userData.anchors[index];
      if (anchor.label === 'Origin') continue;
      consider(part, anchor, index, anchor.position, anchor.axis,
        anchor.custom ? 3 : anchor.label.startsWith('Port') ? 4.2 : 2.4, false);
    }
    for (const target of circularMateTargets(part)) {
      consider(part, target, null, target.position, target.axis, target.radius, true);
    }
  }
  if (!closest) return null;
  closest.left = screenXToViewport(closest.screenX, viewportBounds);
  closest.top = closest.screenY - viewportBounds.top;
  return closest;
}

function screenXToViewport(screenX, bounds) {
  return screenX - bounds.left;
}

function showHoveredMateConnector(event) {
  hoveredMateConnector = findHoverMateConnector(event);
  const overlay = document.querySelector('#connector-hover');
  if (!hoveredMateConnector) {
    overlay.classList.add('hidden');
    return;
  }
  overlay.style.left = `${hoveredMateConnector.left}px`;
  overlay.style.top = `${hoveredMateConnector.top}px`;
  document.querySelector('#connector-hover-label').textContent = `${hoveredMateConnector.anchor.label} · ${hoveredMateConnector.part.userData.name}`;
  if (hoveredMateConnector.isCircle) document.querySelector('#connector-hover-label').textContent = `Circle center · ${hoveredMateConnector.part.userData.name}`;
  overlay.classList.remove('hidden');
}

renderer.domElement.addEventListener('pointermove', (event) => {
  updatePointer(event);
  if (activeTool.startsWith('pick-anchor-')) {
    showHoveredMateConnector(event);
    return;
  }
  const hit = raycaster.intersectObjects(parts.flatMap((part) => part.children), true)[0];
  if (hit && activeTool === 'measure') {
    const point = hit.point;
    document.querySelector('#cursor-position').textContent = `X ${point.x.toFixed(1)}   Y ${point.y.toFixed(1)}   Z ${point.z.toFixed(1)} mm`;
  }
});
renderer.domElement.addEventListener('pointerdown', (event) => {
  if (['move','rotate'].includes(activeTool) || transformControls.dragging) return;
  if (event.button !== 0 || !parts.length) return;
  updatePointer(event);
  if (activeTool.startsWith('pick-anchor-')) {
    const side = activeTool.endsWith('-a') ? 'a' : 'b';
    const candidate = findHoverMateConnector(event);
    if (candidate) {
      if (candidate.isCircle) addCircularMateConnector(side, candidate);
      else chooseMateConnector(side, candidate.part, candidate.index);
      return;
    }
  }
  const hit = raycaster.intersectObjects(parts.flatMap((part) => part.children), true)[0];
  if (activeTool.startsWith('pick-part-')) {
    if (!hit) {
      showToast('Click directly on a visible part');
      return;
    }
    const part = hit.object.userData.partRoot;
    if (!part || !parts.includes(part)) {
      showToast('Could not identify the selected part');
      return;
    }
    const side = activeTool.endsWith('-a') ? 'a' : 'b';
    const select = document.getElementById(`joint-part-${side}`);
    select.value = part.userData.partId;
    select.dataset.selectedPartId = part.userData.partId;
    selectPart(part);
    updateAnchorOptions();
    setTool('select');
    showToast(`Part ${side.toUpperCase()} set to ${part.userData.name}`);
    return;
  }
  if (activeTool.startsWith('pick-anchor-')) {
    if (!hit) {
      showToast('Click directly on a visible part surface');
      return;
    }
    placeMateConnector(activeTool.endsWith('-a') ? 'a' : 'b', hit);
    return;
  }
  if (activeTool === 'measure') {
    if (!hit) return;
    measurePoints.push(hit.point.clone());
    if (measurePoints.length === 1) {
      const marker = new THREE.Mesh(new THREE.SphereGeometry(1.15, 16, 12), makeMaterial('#e26f54'));
      marker.position.copy(hit.point);
      measureOverlay.add(marker);
      const hint = document.querySelector('#measure-hint');
      hint.replaceChildren(document.createTextNode('Now click the second point '));
      const clear = document.createElement('button');
      clear.id = 'clear-measure';
      clear.textContent = 'Clear';
      hint.append(clear);
      clear.addEventListener('click', clearMeasurement);
    } else {
      measurePoints = measurePoints.slice(-2);
      addMeasurement(measurePoints);
    }
    return;
  }
  if (!hit) {
    selectPart(null);
    return;
  }
  const root = hit.object.userData.partRoot;
  if (root) selectPart(root, { toggle: event.shiftKey || event.ctrlKey || event.metaKey });
});
renderer.domElement.addEventListener('pointerleave', () => {
  hoveredMateConnector = null;
  document.querySelector('#connector-hover').classList.add('hidden');
});

function fitView() {
  if (!parts.length) {
    controls.target.set(0,0,0);
    camera.position.set(145,130,180);
    controls.update();
    return;
  }
  const bounds = new THREE.Box3().setFromObject(assembly);
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());
  const maxSize = Math.max(size.x, size.y, size.z, 30);
  controls.target.copy(center);
  camera.position.copy(center).add(new THREE.Vector3(maxSize * 1.35, maxSize * 1.15, maxSize * 1.65));
  camera.near = Math.max(maxSize / 1000, 0.01);
  camera.far = Math.max(maxSize * 100, 10000);
  camera.updateProjectionMatrix();
  controls.maxDistance = Math.max(maxSize * 20, 500);
  controls.update();
}
document.querySelector('#fit-view').addEventListener('click', fitView);

document.querySelector('#capture-open').addEventListener('click', () => {
  if (!parts.length) {
    showToast('Add a part to the assembly before capturing');
    return;
  }
  document.querySelector('#capture-dialog').showModal();
});
document.querySelector('#capture-download').addEventListener('click', captureAssembly);

async function captureAssembly() {
  const [width,height] = document.querySelector('#capture-resolution').value.split('x').map(Number);
  const background = document.querySelector('#capture-background').value;
  const includeJoints = document.querySelector('#capture-joints').checked;
  let captureRenderer;
  const originalBackground = scene.background;
  const visibility = [grid, axisX, jointOverlay, connectorOverlay, measureOverlay, transformHelper, selectionOverlay, forceOverlay].map((object) => object.visible);
  const highlightedMaterials = [];
  try {
    captureRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: background === 'transparent', preserveDrawingBuffer: true });
    captureRenderer.outputColorSpace = THREE.SRGBColorSpace;
    captureRenderer.toneMapping = THREE.ACESFilmicToneMapping;
    captureRenderer.toneMappingExposure = 1.2;
    captureRenderer.setSize(width, height, false);
    grid.visible = false;
    axisX.visible = false;
    jointOverlay.visible = includeJoints;
    connectorOverlay.visible = includeJoints;
    measureOverlay.visible = false;
    transformHelper.visible = false;
    selectionOverlay.visible = false;
    forceOverlay.visible = false;
    for (const part of selectedParts) {
      part.traverse((object) => {
        if (!object.isMesh || !object.material) return;
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        materials.forEach((material) => {
          if (!material.emissive) return;
          highlightedMaterials.push({ material, emissive: material.emissive.clone(), intensity: material.emissiveIntensity });
          material.emissive.set('#000000');
          material.emissiveIntensity = 0;
        });
      });
    }

    scene.background = background === 'transparent' ? null : new THREE.Color(background === 'graphite' ? '#202938' : '#f4f6fa');
    captureRenderer.setClearColor(background === 'transparent' ? 0x000000 : background === 'graphite' ? 0x202938 : 0xf4f6fa, background === 'transparent' ? 0 : 1);
    const bounds = new THREE.Box3().setFromObject(assembly);
    const center = bounds.getCenter(new THREE.Vector3());
    const sphere = bounds.getBoundingSphere(new THREE.Sphere());
    const captureCamera = camera.clone();
    const viewDirection = camera.position.clone().sub(controls.target).normalize();
    const distance = Math.max(sphere.radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.25, 50);
    captureCamera.position.copy(center).add(viewDirection.multiplyScalar(distance));
    captureCamera.aspect = width / height;
    captureCamera.near = Math.max(distance / 10000, 0.01);
    captureCamera.far = distance + sphere.radius * 5 + 100;
    captureCamera.lookAt(center);
    captureCamera.updateProjectionMatrix();
    captureRenderer.render(scene, captureCamera);

    const blob = await new Promise((resolve) => captureRenderer.domElement.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('The browser could not create the PNG image.');
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `robot-assembly-${new Date().toISOString().replace(/[:.]/g,'-')}.png`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    document.querySelector('#capture-dialog').close();
    showToast(`${width} × ${height} presentation image saved`);
  } catch (error) {
    console.error('Could not capture assembly', error);
    showToast(`Could not capture assembly: ${error.message}`);
  } finally {
    scene.background = originalBackground;
    [grid, axisX, jointOverlay, connectorOverlay, measureOverlay, transformHelper, selectionOverlay, forceOverlay].forEach((object, index) => { object.visible = visibility[index]; });
    highlightedMaterials.forEach(({ material, emissive, intensity }) => {
      material.emissive.copy(emissive);
      material.emissiveIntensity = intensity;
    });
    if (captureRenderer) captureRenderer.dispose();
  }
}

async function loadFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  for (const file of files) {
    const extension = file.name.split('.').pop().toLowerCase();
    try {
      let group;
      if (['step','stp'].includes(extension)) group = await loadStep(file);
      else if (extension === 'stl') group = await loadStl(file);
      else if (extension === 'obj') group = await loadObj(file);
      else if (extension === '3mf') group = await load3mf(file);
      else if (extension === 'gltf' || extension === 'glb') group = await loadGltf(file);
      else throw new Error('Unsupported file type.');
      const dimensions = measureDimensions(group);
      centerGeometry(group);
      const color = group.children.find((child) => child.isMesh)?.material?.color?.getStyle() || '#7587d9';
      preparePart(group, { id: crypto.randomUUID(), name: file.name.replace(/\.[^.]+$/, ''), kind: 'Imported CAD', dimensions, color, source: `Imported ${extension.toUpperCase()}`, anchors: [{ position: new THREE.Vector3(), axis: new THREE.Vector3(0,0,1), label: 'Origin' }] });
      showToast(`${file.name} imported`);
    } catch (error) {
      console.error(`Could not import ${file.name}`, error);
      showToast(`Could not import ${file.name}: ${error.message || 'unsupported or invalid file'}`);
    }
  }
  fitView();
}

function centerGeometry(group) {
  const box = new THREE.Box3().setFromObject(group);
  const center = box.getCenter(new THREE.Vector3());
  group.position.sub(center);
  group.updateMatrixWorld(true);
}

async function loadStl(file) {
  const geometry = new STLLoader().parse(await file.arrayBuffer());
  geometry.computeVertexNormals();
  const group = new THREE.Group();
  group.add(new THREE.Mesh(geometry, makeMaterial('#8797d4')));
  return group;
}

async function loadObj(file) {
  const text = await file.text();
  const group = new OBJLoader().parse(text);
  group.traverse((object) => {
    if (object.isMesh) object.material = makeMaterial('#8797d4');
  });
  return group;
}

async function load3mf(file) {
  const group = new ThreeMFLoader().parse(await file.arrayBuffer());
  return group;
}

async function loadGltf(file) {
  const loader = new GLTFLoader();
  const data = await file.arrayBuffer();
  const basePath = new URL('.', window.location.href).href;
  return new Promise((resolve, reject) => {
    loader.parse(data, basePath, (result) => {
      result.scene.scale.multiplyScalar(1000);
      resolve(result.scene);
    }, reject);
  });
}

async function loadStep(file) {
  const moduleUrl = 'https://cdn.jsdelivr.net/npm/occt-import-js@0.0.23/+esm';
  const imported = await import(moduleUrl);
  const factory = imported.default || imported.occtimportjs;
  if (typeof factory !== 'function') throw new Error('STEP importer did not initialize.');
  const occt = await factory({
    locateFile: (path) => `https://cdn.jsdelivr.net/npm/occt-import-js@0.0.23/dist/${path}`,
  });
  const result = occt.ReadStepFile(new Uint8Array(await file.arrayBuffer()), {
    linearUnit: 'millimeter', linearDeflection: 0.08, angularDeflection: 0.5,
  });
  if (!result.success || !result.meshes?.length) throw new Error('No solid geometry found in STEP file.');
  const group = new THREE.Group();
  for (const source of result.meshes) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(source.attributes.position.array, 3));
    if (source.attributes.normal?.array) geometry.setAttribute('normal', new THREE.Float32BufferAttribute(source.attributes.normal.array, 3));
    else geometry.computeVertexNormals();
    if (source.index?.array) geometry.setIndex(Array.from(source.index.array));
    const color = source.color ? new THREE.Color(source.color[0], source.color[1], source.color[2]) : new THREE.Color('#8797d4');
    group.add(new THREE.Mesh(geometry, makeMaterial(color, { metalness: 0.04 })));
  }
  return group;
}

const fileInput = document.querySelector('#file-input');
for (const id of ['import-top','open-import','empty-import']) document.getElementById(id).addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  loadFiles(fileInput.files);
  fileInput.value = '';
});

let dragCounter = 0;
viewport.addEventListener('dragenter', (event) => {
  event.preventDefault();
  dragCounter += 1;
  document.querySelector('#drop-overlay').classList.add('active');
});
viewport.addEventListener('dragover', (event) => event.preventDefault());
viewport.addEventListener('dragleave', (event) => {
  event.preventDefault();
  dragCounter = Math.max(0, dragCounter - 1);
  if (dragCounter === 0) document.querySelector('#drop-overlay').classList.remove('active');
});
viewport.addEventListener('drop', (event) => {
  event.preventDefault();
  dragCounter = 0;
  document.querySelector('#drop-overlay').classList.remove('active');
  loadFiles(event.dataTransfer.files);
});

function buildAssemblyData() {
  return {
    format: 'BenchCAD assembly',
    version: 1,
    units: 'mm',
    parts: parts.map((part) => ({
      id: part.userData.partId,
      name: part.userData.name,
      source: part.userData.source,
      kind: part.userData.kind,
      color: part.userData.color,
      massGrams: part.userData.massGrams ?? 0,
      dimensions: part.userData.dimensions,
      position: part.position.toArray(),
      rotationDegrees: [part.rotation.x,part.rotation.y,part.rotation.z].map((value) => Number(THREE.MathUtils.radToDeg(value).toFixed(3))),
      anchors: part.userData.anchors.map((anchor) => ({
        label: anchor.label,
        position: anchor.position.toArray(),
        axis: anchor.axis.toArray(),
        custom: Boolean(anchor.custom),
      })),
    })),
    joints: joints.map((joint) => ({
      type: joint.type,
      partA: joint.partA.userData.partId,
      partB: joint.partB.userData.partId,
      connectorA: joint.anchorAIndex,
      connectorB: joint.anchorBIndex,
      offsetFrame: 'part-a-local',
      offset: joint.offsets,
    })),
    note: 'Assembly metadata only. Imported source CAD files are not embedded.',
  };
}

function openProjectDatabase() {
  if (!projectDatabasePromise) {
    projectDatabasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(PROJECT_DB_NAME, PROJECT_DB_VERSION);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains('projects')) {
          request.result.createObjectStore('projects', { keyPath: 'id' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Could not open the project library.'));
    });
  }
  return projectDatabasePromise;
}

function waitForTransaction(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error || new Error('The project could not be saved.'));
    transaction.onerror = () => reject(transaction.error || new Error('The project could not be saved.'));
  });
}

async function getProject(id) {
  const database = await openProjectDatabase();
  const transaction = database.transaction('projects', 'readonly');
  const request = transaction.objectStore('projects').get(id);
  const result = await new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not read the saved project.'));
  });
  await waitForTransaction(transaction);
  return result;
}

async function getProjects() {
  const database = await openProjectDatabase();
  const transaction = database.transaction('projects', 'readonly');
  const request = transaction.objectStore('projects').getAll();
  const result = await new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not read saved projects.'));
  });
  await waitForTransaction(transaction);
  return result.sort((first, second) => second.updatedAt - first.updatedAt);
}

async function putProject(project) {
  const database = await openProjectDatabase();
  const transaction = database.transaction('projects', 'readwrite');
  transaction.objectStore('projects').put(project);
  await waitForTransaction(transaction);
}

async function deleteProject(id) {
  const database = await openProjectDatabase();
  const transaction = database.transaction('projects', 'readwrite');
  transaction.objectStore('projects').delete(id);
  await waitForTransaction(transaction);
}

function createSavedProject() {
  return {
    id: currentProjectId,
    name: currentProjectName,
    updatedAt: Date.now(),
    version: PROJECT_VERSION,
    parts: parts.map((part) => ({
      id: part.userData.partId,
      name: part.userData.name,
      source: part.userData.source,
      kind: part.userData.kind,
      catalogId: part.userData.catalogId,
      color: part.userData.color,
      massGrams: part.userData.massGrams ?? 0,
      dimensions: part.userData.dimensions,
      transform: serializeTransform(part),
      anchors: part.userData.anchors.map((anchor) => ({
        label: anchor.label,
        position: anchor.position.toArray(),
        axis: anchor.axis.toArray(),
        custom: Boolean(anchor.custom),
      })),
      object: serializePartObject(part, THREE.BufferGeometry),
    })),
    joints: joints.map(serializeJoint),
  };
}

async function saveCurrentProject() {
  if (!currentProjectId || !currentProjectName) throw new Error('Create a project before saving.');
  resetSimulation();
  const project = createSavedProject();
  await putProject(project);
  return project;
}

function updateCurrentProjectName(name) {
  currentProjectName = name;
  document.querySelector('#current-project-name').textContent = name;
  document.title = `${name} - Claudio's Lego Assembly`;
}

function showWorkspace() {
  document.querySelector('#home-screen').classList.add('hidden');
  document.querySelector('#app-shell').classList.remove('hidden');
  requestAnimationFrame(resize);
}

function showHomeError(message) {
  const error = document.querySelector('#home-error');
  error.textContent = message;
  error.classList.remove('hidden');
}

async function refreshHome() {
  const container = document.querySelector('#saved-projects');
  const error = document.querySelector('#home-error');
  error.classList.add('hidden');
  try {
    const savedProjects = await getProjects();
    document.querySelector('#saved-project-count').textContent = `${savedProjects.length} ${savedProjects.length === 1 ? 'project' : 'projects'}`;
    container.innerHTML = savedProjects.length ? savedProjects.map((project) => {
      const date = new Date(project.updatedAt);
      const updated = Number.isNaN(date.getTime()) ? 'Recently saved' : `Edited ${new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(date)}`;
      const partCount = Array.isArray(project.parts) ? project.parts.length : 0;
      return `<article class="saved-project-card">
        <div class="project-card-art"><span class="project-card-grid"></span><span class="project-card-cube">B</span></div>
        <div class="project-card-content">
          <div class="project-card-title"><h3>${escapeHtml(project.name || 'Untitled project')}</h3><span>${partCount} ${partCount === 1 ? 'part' : 'parts'}</span></div>
          <p>${updated}</p>
          <div class="project-card-actions">
            <button class="button button-primary" data-open-project="${escapeHtml(project.id)}">Open project</button>
            <button class="icon-button" data-rename-project="${escapeHtml(project.id)}" aria-label="Rename ${escapeHtml(project.name || 'project')}" title="Rename project">✎</button>
            <button class="icon-button project-delete" data-delete-project="${escapeHtml(project.id)}" aria-label="Delete ${escapeHtml(project.name || 'project')}" title="Delete project">×</button>
          </div>
        </div>
      </article>`;
    }).join('') : '<div class="projects-empty"><span class="empty-project-icon">▦</span><strong>No saved projects yet</strong><span>Your assemblies will appear here after you save them.</span></div>';
  } catch (error) {
    showHomeError(`Could not load your saved projects: ${error.message}`);
  }
}

async function openSavedProject(id) {
  try {
    const project = await getProject(id);
    if (!project) throw new Error('This project is no longer in the library.');
    if (!SUPPORTED_VERSIONS.includes(project.version) || !Array.isArray(project.parts) || !Array.isArray(project.joints)) {
      throw new Error('This saved project uses an unsupported format.');
    }
    restoreProject(project);
    currentProjectId = project.id;
    updateCurrentProjectName(project.name || 'Untitled project');
    showWorkspace();
  } catch (error) {
    showHomeError(`Could not open this project: ${error.message}`);
  }
}

function restoreProject(project) {
  clearCurrentAssembly();
  const objectLoader = new THREE.ObjectLoader();
  const partsById = new Map();
  for (const savedPart of project.parts) {
    if (!savedPart.object || !Array.isArray(savedPart.anchors)) throw new Error('A saved part is incomplete.');
    const part = objectLoader.parse(savedPart.object);
    migrateLegacyGeometry(part, project.version);
    applyTransform(part, savedPart.transform);
    part.userData = {
      partId: savedPart.id,
      name: savedPart.name,
      source: savedPart.source,
      kind: savedPart.kind,
      catalogId: savedPart.catalogId || null,
      color: savedPart.color,
      massGrams: normalizeMass(savedPart.massGrams ?? catalog.find((item) => item.id === savedPart.catalogId)?.massGrams ?? 0),
      dimensions: savedPart.dimensions,
      anchors: savedPart.anchors.map((anchor) => ({
        label: anchor.label,
        position: new THREE.Vector3(...anchor.position),
        axis: new THREE.Vector3(...anchor.axis),
        custom: Boolean(anchor.custom),
      })),
    };
    part.traverse((object) => {
      if (!object.isMesh) return;
      object.userData.partRoot = part;
      object.castShadow = true;
      object.receiveShadow = true;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      materials.forEach((material) => { material.side = THREE.DoubleSide; });
    });
    assembly.add(part);
    parts.push(part);
    partsById.set(savedPart.id, part);
  }
  for (const savedJoint of project.joints) {
    const joint = restoreJoint(savedJoint, partsById, () => new THREE.Vector3());
    joint.id = joint.id || crypto.randomUUID();
    joints.push(joint);
  }
  document.querySelector('#empty-state').classList.toggle('hidden', parts.length > 0);
  rebuildMateMarkers();
  updateJointPartSelects();
  renderJointList();
  selectPart(null);
  fitView();
}

function clearCurrentAssembly() {
  resetSimulation();
  transformControls.detach();
  selectedPart = null;
  selectedParts.clear();
  for (const part of parts) {
    part.traverse((object) => {
      if (!object.isMesh) return;
      object.geometry?.dispose();
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      materials.forEach((material) => material.dispose());
    });
    assembly.remove(part);
  }
  parts.length = 0;
  joints.length = 0;
  clearOverlay(jointOverlay);
  clearOverlay(connectorOverlay);
  clearOverlay(measureOverlay);
  clearOverlay(forceOverlay);
  clearOverlay(selectionOverlay);
  updateJointPartSelects();
  renderJointList();
  selectPart(null);
  document.querySelector('#empty-state').classList.remove('hidden');
}

function showProjectDialog(mode, project = null) {
  projectDialogMode = mode;
  const dialog = document.querySelector('#project-dialog');
  const input = document.querySelector('#project-name-input');
  const isRename = mode === 'rename';
  document.querySelector('#project-dialog-eyebrow').textContent = isRename ? 'RENAME PROJECT' : 'NEW PROJECT';
  document.querySelector('#project-dialog-title').textContent = isRename ? 'Update project name' : 'Name your project';
  document.querySelector('#project-dialog-submit').textContent = isRename ? 'Save name' : 'Create project';
  input.value = project?.name || '';
  dialog.dataset.projectId = project?.id || '';
  dialog.showModal();
  input.focus();
}

document.querySelector('#new-project').addEventListener('click', () => showProjectDialog('create'));
document.querySelector('#project-dialog-close').addEventListener('click', () => document.querySelector('#project-dialog').close());
document.querySelector('#project-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const name = document.querySelector('#project-name-input').value.trim();
  if (!name) return;
  const dialog = document.querySelector('#project-dialog');
  try {
    if (projectDialogMode === 'rename') {
      const project = await getProject(dialog.dataset.projectId);
      if (!project) throw new Error('This project is no longer in the library.');
      project.name = name;
      project.updatedAt = Date.now();
      await putProject(project);
      if (currentProjectId === project.id) updateCurrentProjectName(name);
      dialog.close();
      await refreshHome();
      return;
    }
    clearCurrentAssembly();
    currentProjectId = crypto.randomUUID();
    updateCurrentProjectName(name);
    dialog.close();
    showWorkspace();
  } catch (error) {
    showHomeError(`Could not update the project: ${error.message}`);
  }
});

document.querySelector('#saved-projects').addEventListener('click', async (event) => {
  const openButton = event.target.closest('[data-open-project]');
  const renameButton = event.target.closest('[data-rename-project]');
  const deleteButton = event.target.closest('[data-delete-project]');
  if (openButton) {
    await openSavedProject(openButton.dataset.openProject);
  } else if (renameButton) {
    try {
      const project = await getProject(renameButton.dataset.renameProject);
      if (!project) throw new Error('This project is no longer in the library.');
      showProjectDialog('rename', project);
    } catch (error) {
      showHomeError(`Could not rename this project: ${error.message}`);
    }
  } else if (deleteButton) {
    const projectId = deleteButton.dataset.deleteProject;
    if (!window.confirm('Delete this saved project? This cannot be undone.')) return;
    try {
      await deleteProject(projectId);
      await refreshHome();
    } catch (error) {
      showHomeError(`Could not delete this project: ${error.message}`);
    }
  }
});

document.querySelector('#save-project').addEventListener('click', async () => {
  try {
    await saveCurrentProject();
    showToast('Project saved on this device');
  } catch (error) {
    showToast(`Could not save project: ${error.message}`);
  }
});

document.querySelector('#back-home').addEventListener('click', async () => {
  try {
    await saveCurrentProject();
    document.querySelector('#app-shell').classList.add('hidden');
    document.querySelector('#home-screen').classList.remove('hidden');
    await refreshHome();
  } catch (error) {
    showToast(`Could not save project: ${error.message}`);
  }
});

document.querySelector('#workspace-brand').addEventListener('click', (event) => {
  event.preventDefault();
  document.querySelector('#back-home').click();
});

document.querySelector('#export-project').addEventListener('click', () => {
  const data = buildAssemblyData();
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${currentProjectName.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'benchcad-project'}.benchcad.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  showToast('Assembly metadata exported');
});

document.querySelector('#help-button').addEventListener('click', () => document.querySelector('#help-dialog').showModal());
document.addEventListener('keydown', (event) => {
  const target = event.target;
  if (target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement) {
    if (event.key === 'Escape') target.blur();
    return;
  }
  const modifier = event.ctrlKey || event.metaKey;
  if (modifier && event.key.toLowerCase() === 'c' && selectedParts.size) {
    event.preventDefault();
    copySelectedParts();
    return;
  }
  if (modifier && event.key.toLowerCase() === 'v' && objectClipboard) {
    event.preventDefault();
    pasteParts();
    return;
  }
  if (event.key === 'Escape') setTool('select');
  if (event.key.toLowerCase() === 'm') setTool('measure');
  if (event.key.toLowerCase() === 'v') setTool('select');
  if (event.key.toLowerCase() === 'g') setTool('move');
  if (event.key.toLowerCase() === 'r') setTool('rotate');
  if (event.key === '/' && !event.ctrlKey && !event.metaKey) {
    event.preventDefault();
    document.querySelector('#part-search').focus();
  }
});

function animate(now = performance.now()) {
  requestAnimationFrame(animate);
  controls.update();
  stepSimulationFrame(now);
  renderer.render(scene, camera);
}
refreshHome();
animate();
