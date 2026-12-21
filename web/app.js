import * as THREE from '/static/vendor/three.module.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = (v, n=2) => (v == null || Number.isNaN(Number(v))) ? '—' : Number(v).toFixed(n);
const api = async (url, opts) => {
  const res = await fetch(url, opts);
  if (!res.ok) {
    let msg = res.status + ' ' + res.statusText;
    try { const j = await res.json(); msg = j.detail || msg; } catch (_) {}
    throw new Error(msg);
  }
  return res.json();
};
const state = {
  data: null, golden: null, currentSample: null, sampleCache: {}, selectedCandidate: null,
  viewMode: 'residual', onlyOver: false, goldenOverlay: true, threshold: 0.12,
  three: null, labels: [], llmStatus: null, sampleFilter: '',
};

function toast(msg, err) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.toggle('err', !!err);
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), 3600);
}

/* ----------------------------- Three.js scene ----------------------------- */
const orbit = { target: new THREE.Vector3(26.8, -58.6, 2.2), theta: -Math.PI / 2, phi: 0.62, radius: 18, upTop: false };
let goldenGeo = null, sampleGeo = null, highlightGeo = null, goldenObj = null, sampleObj = null, highlightObj = null;
let markerGroup = null, faiGroup = null, anomalyGroup = null, candidateGroup = null;
let raf = 0;

function residualColor(v) {
  const t = Math.max(0, Math.min(1, Math.abs(v) / 0.25));
  const stops = [
    [0.14, 0.20, 0.27], [0.17, 0.48, 0.55], [0.18, 0.78, 0.72], [0.96, 0.74, 0.29], [0.94, 0.36, 0.36]
  ];
  const p = t * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(p)), f = p - i;
  return [stops[i][0] + (stops[i+1][0]-stops[i][0])*f, stops[i][1] + (stops[i+1][1]-stops[i][1])*f, stops[i][2] + (stops[i+1][2]-stops[i][2])*f];
}

function initThree() {
  const host = $('viewer');
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, 1, 0.05, 200);
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(host.clientWidth || 800, host.clientHeight || 600);
  host.appendChild(renderer.domElement);
  renderer.domElement.style.width = '100%';
  renderer.domElement.style.height = '100%';
  const hemi = new THREE.HemisphereLight(0xbfe9ff, 0x1a2430, 1.25);
  scene.add(hemi);
  const dir = new THREE.DirectionalLight(0xffffff, 0.9); dir.position.set(4, -8, 12); scene.add(dir);
  const grid = new THREE.GridHelper(30, 30, 0x24465a, 0x16222f);
  grid.rotation.x = Math.PI / 2; grid.position.set(26.8, -58.6, 1.25); grid.material.opacity = 0.22; grid.material.transparent = true; scene.add(grid);
  markerGroup = new THREE.Group(); scene.add(markerGroup);
  faiGroup = new THREE.Group(); scene.add(faiGroup);
  anomalyGroup = new THREE.Group(); scene.add(anomalyGroup);
  candidateGroup = new THREE.Group(); scene.add(candidateGroup);
  state.three = { scene, camera, renderer, host };
  const ro = new ResizeObserver(() => {
    const w = host.clientWidth || 1, h = host.clientHeight || 1;
    camera.aspect = w / h; camera.updateProjectionMatrix(); renderer.setSize(w, h);
  });
  ro.observe(host);
  bindOrbit(renderer.domElement);
  updateCamera();
  animate();
}

function updateCamera() {
  const t = state.three; if (!t) return;
  const { camera } = t;
  const cp = Math.cos(orbit.phi), sp = Math.sin(orbit.phi);
  const x = orbit.target.x + orbit.radius * cp * Math.cos(orbit.theta);
  const y = orbit.target.y + orbit.radius * cp * Math.sin(orbit.theta);
  const z = orbit.target.z + orbit.radius * sp;
  camera.position.set(x, y, z);
  camera.up.set(0, orbit.phi > 1.5 ? 1 : 0, orbit.phi > 1.5 ? 0 : 1);
  camera.lookAt(orbit.target);
}

function bindOrbit(canvas) {
  let drag = null;
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, y: e.clientY, button: e.button };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag.x = e.clientX; drag.y = e.clientY;
    if (drag.button === 2) {
      const t = state.three; const right = new THREE.Vector3().setFromMatrixColumn(t.camera.matrixWorld, 0);
      const up = new THREE.Vector3().setFromMatrixColumn(t.camera.matrixWorld, 1);
      const k = orbit.radius * 0.0018;
      orbit.target.addScaledVector(right, -dx * k); orbit.target.addScaledVector(up, dy * k);
    } else {
      orbit.theta -= dx * 0.006;
      orbit.phi = Math.max(-0.15, Math.min(1.56, orbit.phi + dy * 0.006));
    }
    updateCamera();
  });
  canvas.addEventListener('pointerup', (e) => { drag = null; try { canvas.releasePointerCapture(e.pointerId); } catch (_) {} });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    orbit.radius = Math.max(5, Math.min(70, orbit.radius * Math.exp(e.deltaY * 0.0012)));
    updateCamera();
  }, { passive: false });
}

function animate() {
  raf = requestAnimationFrame(animate);
  const t = state.three; if (!t) return;
  t.renderer.render(t.scene, t.camera);
  updateLabels();
}

function projectPoint(v) {
  const t = state.three; if (!t) return null;
  const p = new THREE.Vector3(v[0], v[1], v[2]).project(t.camera);
  const el = t.host;
  if (p.z < -1 || p.z > 1) return null;
  return { x: (p.x * 0.5 + 0.5) * el.clientWidth, y: (-p.y * 0.5 + 0.5) * el.clientHeight };
}

function updateLabels() {
  for (const item of state.labels) {
    const pos = projectPoint(item.pos);
    if (!pos) { item.el.style.display = 'none'; continue; }
    item.el.style.display = '';
    item.el.style.left = pos.x + 'px';
    item.el.style.top = pos.y + 'px';
  }
}

function clearLabels() {
  for (const item of state.labels) item.el.remove();
  state.labels = [];
}

function addLabel(text, pos, cls) {
  const el = document.createElement('div');
  el.className = 'vlabel ' + (cls || '');
  el.textContent = text;
  $('labels').appendChild(el);
  state.labels.push({ el, pos });
  return el;
}

function makePointCloud(points, colors, size, opacity) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(points.flat()), 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(colors.flat()), 3));
  const m = new THREE.PointsMaterial({ size, vertexColors: true, transparent: true, opacity, depthWrite: false, sizeAttenuation: true });
  return new THREE.Points(g, m);
}

function fitGolden() {
  const pts = state.golden.points;
  let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity,minZ=Infinity,maxZ=-Infinity;
  for (const p of pts) { if (p[0]<minX) minX=p[0]; if (p[0]>maxX) maxX=p[0]; if (p[1]<minY) minY=p[1]; if (p[1]>maxY) maxY=p[1]; if (p[2]<minZ) minZ=p[2]; if (p[2]>maxZ) maxZ=p[2]; }
  orbit.target.set((minX+maxX)/2, (minY+maxY)/2, (minZ+maxZ)/2);
  const span = Math.max(maxX-minX, maxY-minY, maxZ-minZ, 1);
  orbit.radius = span * 1.75;
  orbit.theta = -Math.PI / 2; orbit.phi = 0.58; orbit.upTop = false;
  updateCamera();
}

function setGoldenOverlay() {
  if (goldenObj) goldenObj.visible = state.viewMode === 'golden' || state.goldenOverlay;
  if (sampleObj) sampleObj.visible = state.viewMode !== 'golden';
}

function buildGoldenPoints() {
  const g = state.golden;
  const colors = g.colors.map((c) => [c[0]/255*0.55 + 0.08, c[1]/255*0.55 + 0.08, c[2]/255*0.55 + 0.08]);
  goldenObj = makePointCloud(g.points, colors, 0.052, 0.42);
  state.three.scene.add(goldenObj);
  setGoldenOverlay();
}

function buildSamplePoints() {
  if (sampleObj) { state.three.scene.remove(sampleObj); sampleObj.geometry.dispose(); sampleObj.material.dispose(); sampleObj = null; }
  const s = state.currentSample; if (!s) return;
  const pts = [], cols = [];
  const thr = state.threshold;
  for (let i = 0; i < s.points.length; i++) {
    const r = s.residual[i];
    if (state.onlyOver && Math.abs(r) < thr) continue;
    pts.push(s.points[i]);
    if (state.viewMode === 'sample') {
      const gc = state.golden.colors[i] || [180, 190, 200];
      cols.push([gc[0]/255*0.8 + 0.12, gc[1]/255*0.8 + 0.12, gc[2]/255*0.8 + 0.12]);
    } else {
      cols.push(residualColor(r));
    }
  }
  sampleObj = makePointCloud(pts, cols, state.viewMode === 'sample' ? 0.06 : 0.075, 0.96);
  state.three.scene.add(sampleObj);
  setGoldenOverlay();
}

function clearGroup(g) {
  while (g.children.length) { const c = g.children.pop(); if (c.geometry) c.geometry.dispose(); if (c.material) c.material.dispose(); }
}

function addSphere(group, pos, color, radius, opacity=0.95) {
  const geo = new THREE.SphereGeometry(radius, 14, 10);
  const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity });
  const m = new THREE.Mesh(geo, mat); m.position.set(pos[0], pos[1], pos[2]); group.add(m); return m;
}

function buildFaiMarkers() {
  clearGroup(faiGroup);
  const fai = state.data.analysis.existing_fai;
  const pts = fai.points.map((p) => [p.cad_x_mm, p.cad_y_mm, p.cad_z_mm != null ? p.cad_z_mm : 0]);
  const lineGeo = new THREE.BufferGeometry().setFromPoints(pts.map((p) => new THREE.Vector3(p[0], p[1], p[2])));
  const lineMat = new THREE.LineBasicMaterial({ color: 0xef5b5b, transparent: true, opacity: 0.7 });
  faiGroup.add(new THREE.Line(lineGeo, lineMat));
  for (let i = 0; i < pts.length; i++) {
    addSphere(faiGroup, [pts[i][0], pts[i][1], pts[i][2]], 0xef5b5b, 0.17, 0.95);
    addLabel((fai.id || 'REF-01') + ' ' + fai.points[i].point, [pts[i][0], pts[i][1], pts[i][2] + 0.3], 'fai');
  }
}

function buildCandidateMarkers() {
  clearGroup(candidateGroup);
  const cands = state.data.analysis.candidates;
  cands.forEach((c, i) => {
    const col = i === 0 ? 0xf5b94a : (i === 1 ? 0xa78bfa : 0x5eead4);
    const center = c.geometry.center_cad_mm || [c.geometry.center_cad_xy_mm[0], 0, c.geometry.center_cad_xy_mm[1]];
    addSphere(candidateGroup, [center[0], center[1], center[2]], col, 0.22, 0.92);
    addLabel(c.id, [center[0], center[1], center[2] + 0.35], 'candlab');
  });
}

function buildCandidateHighlight() {
  clearGroup(markerGroup);
  const cid = state.selectedCandidate; if (!cid) return;
  const c = state.data.analysis.candidates.find((x) => x.id === cid); if (!c) return;
  const idx = (c.evidence && c.evidence.region_point_indices) || [];
  const pts = [], cols = [];
  for (const i of idx.slice(0, 2600)) {
    const p = state.golden.points[i]; if (!p) continue;
    pts.push(p); cols.push([1.0, 0.72, 0.25]);
  }
  if (pts.length) {
    highlightObj = makePointCloud(pts, cols, 0.10, 0.98);
    state.three.scene.add(highlightObj);
  }
}

function clearHighlight() {
  if (highlightObj) { state.three.scene.remove(highlightObj); highlightObj.geometry.dispose(); highlightObj.material.dispose(); highlightObj = null; }
  clearGroup(markerGroup);
}

function buildSampleAnomalies() {
  clearGroup(anomalyGroup);
  const s = state.currentSample; if (!s) return;
  for (const a of (s.anomalies || [])) {
    const c = a.center_cad_mm || [a.center_cad_xy_mm[0], 0, a.center_cad_xy_mm[1]];
    const col = a.kind === 'systematic' ? 0xf5b94a : 0x8fb4d6;
    addSphere(anomalyGroup, [c[0], c[1], c[2]], col, a.kind === 'systematic' ? 0.20 : 0.12, 0.8);
  }
}

/* ------------------------------- UI render -------------------------------- */
function renderPills() {
  const d = state.data;
  const a = d.analysis;
  $('dataset-pill').innerHTML = '<b>' + esc(d.dataset.name || 'knob-cloud-sample-set') + '</b> · ' + (a.samples || []).length + ' samples';
  $('golden-count').textContent = (a.golden.points || 0).toLocaleString() + ' pts';
  $('golden-name').textContent = 'golden.ply';
  $('golden-meta').textContent = 'CAD ' + fmt(a.golden.bbox_cad_mm.x[0], 1) + '…' + fmt(a.golden.bbox_cad_mm.x[1], 1) + ' / Y ' + fmt(a.golden.bbox_cad_mm.y[0], 1) + '…' + fmt(a.golden.bbox_cad_mm.y[1], 1);
  $('sample-count').textContent = (a.samples || []).length + ' 件';
  const fai = a.existing_fai;
  $('fai-meta').innerHTML = '<b>' + esc(fai.id) + '</b> · ' + esc(fai.feature) + '<br>' + esc(fai.method) + ' · 覆盖半径 ' + fmt(fai.coverage_radius_mm, 1) + ' mm';
  $('fai-points').innerHTML = fai.points.map((p) => '<div class="fai-point"><span>' + esc(p.point) + '</span><span>CAD ' + fmt(p.cad_x_mm,2) + ', ' + fmt(p.cad_y_mm,2) + '</span></div>').join('');
  $('cand-count').textContent = (a.candidates || []).length + ' 项';
  $('m-cands').innerHTML = (a.candidates || []).length + '<small>项</small>';
  $('viewer-badge').innerHTML = 'Golden ' + (a.golden.points || 0).toLocaleString() + ' pts<br>' + esc(a.coordinate_frame || '');
  $('threshold').value = state.threshold;
  $('threshold-val').textContent = state.threshold.toFixed(2);
}

function renderLlmPill() {
  const st = state.llmStatus || {};
  const dot = $('llm-dot');
  dot.className = 'dot ' + (st.connected ? 'ok' : 'warn');
  $('llm-pill').textContent = st.connected ? ('Strata · ' + (st.model || 'connected')) : 'Strata 未连接 · 本地规则';
}

function sampleAnomalyCount(sid) {
  return (state.data.analysis.per_sample_anomalies[sid] || []).length;
}

function renderSampleList() {
  const a = state.data.analysis;
  const q = state.sampleFilter.trim().toLowerCase();
  const rows = (a.samples || []).filter((s) => !q || s.id.toLowerCase().includes(q));
  $('sample-list').innerHTML = rows.map((s) => {
    const n = sampleAnomalyCount(s.id);
    const width = Math.min(100, Math.max(6, n * 22));
    const active = state.currentSample && state.currentSample.id === s.id ? ' active' : '';
    return '<div class="sample-row' + active + '" data-sample="' + esc(s.id) + '"><span class="s-name">' + esc(s.id) + '</span><span class="s-bar"><i style="width:' + width + '%"></i></span><span class="s-val">' + n + ' 簇</span></div>';
  }).join('');
}

function candidateColor(i) { return ['#f5b94a','#a78bfa','#5eead4','#f472b6'][i % 4]; }

function renderCandidates() {
  const a = state.data.analysis;
  $('candidate-list').innerHTML = (a.candidates || []).map((c, i) => {
    const st = c.statistics;
    const active = state.selectedCandidate === c.id ? ' active' : '';
    return '<div class="cand' + active + '" data-cand="' + esc(c.id) + '" style="--c:' + candidateColor(i) + '">' +
      '<div class="cand-top"><span class="cand-id">' + esc(c.id) + '</span><span class="cand-title">' + esc(c.label) + '</span></div>' +
      '<div class="cand-sub"><span>' + fmt(st.support*100, 0) + '% · ' + st.occurrence + '/' + st.total_samples + '</span><span>峰值 ' + fmt(st.max_abs_residual_mm, 2) + ' mm</span><span class="gap no">' + esc(c.coverage.nearest_existing_fai || 'REF-01') + ' 未覆盖 ' + fmt(c.coverage.nearest_distance_mm, 1) + ' mm</span></div>' +
      '<div class="support-bar"><i style="width:' + fmt(st.support*100, 0) + '%"></i></div></div>';
  }).join('');
}

function renderCandidateDetail() {
  const wrap = $('candidate-detail');
  const cid = state.selectedCandidate;
  if (!cid) { wrap.className = 'detail-empty'; wrap.innerHTML = '选择候选测量项查看证据与建议。'; $('detail-tag').textContent = ''; return; }
  const c = state.data.analysis.candidates.find((x) => x.id === cid); if (!c) return;
  const st = c.statistics, g = c.geometry, cov = c.coverage, ctrl = c.suggested_control, ms = c.suggested_msop;
  const ai = c.ai || {};
  const aiMode = ai.mode === 'strata' ? ('Strata · ' + esc(ai.model || '') + ' · ' + esc(ai.status || '')) : ('本地规则 · ' + esc(ai.status || ''));
  const aiWarn = ai.warning ? '<div style="color:var(--amber);margin-top:4px">' + esc(ai.warning) + '</div>' : '';
  const ptsHtml = (ms.points || []).map((p) => '<tr><td>' + esc(p.point || 'P') + '</td><td>' + fmt(p.cad_x_mm,2) + '</td><td>' + fmt(p.cad_y_mm,2) + '</td><td>' + fmt(p.cad_z_mm,2) + '</td></tr>').join('');
  wrap.className = '';
  wrap.innerHTML = '<div class="detail-head"><h3>' + esc(c.title) + '</h3><span class="tag">候选 · 待评审</span></div>' +
    '<div class="control-box"><div class="control-main">' + esc(ctrl.type) + ' · 建议 ' + (ctrl.tolerance_mm != null ? '±' + fmt(ctrl.tolerance_mm, 2) + ' mm' : '待确认') + '</div><div class="control-sub">参考 <b>' + esc(ctrl.reference) + '</b>；' + esc(ctrl.measurement_method) + '；' + esc(ctrl.note) + '</div></div>' +
    '<div class="section-label">证据统计</div><dl class="kv">' +
      '<dt>出现率</dt><dd><b>' + fmt(st.support*100, 0) + '%</b> · ' + st.occurrence + ' / ' + st.total_samples + ' 件</dd>' +
      '<dt>有符号残差</dt><dd class="mono">' + fmt(st.mean_signed_residual_mm, 3) + ' mm（均值）</dd>' +
      '<dt>峰值残差</dt><dd class="mono">' + fmt(st.max_abs_residual_mm, 3) + ' mm</dd>' +
      '<dt>CAD 位置</dt><dd class="mono">X ' + fmt((g.center_cad_mm || [0,0,0])[0], 3) + ', Y ' + fmt((g.center_cad_mm || [0,0,0])[1], 3) + ', Z ' + fmt((g.center_cad_mm || [0,0,0])[2], 3) + '</dd>' +
      '<dt>区域点数</dt><dd class="mono">' + g.point_count + ' pts · 半径 ' + fmt(g.radius_mm, 2) + ' mm</dd>' +
      '<dt>现有参考 ' + esc(cov.nearest_existing_fai || 'REF-01') + '</dt><dd>' + (cov.covered ? '已覆盖' : '<span style="color:var(--amber)">未覆盖</span>') + ' · 最近 ' + fmt(cov.nearest_distance_mm, 2) + ' mm / 覆盖半径 ' + fmt(cov.coverage_radius_mm, 1) + ' mm</dd>' +
    '</dl>' +
    '<div class="section-label">建议 MSOP（仅候选）</div>' +
    '<dl class="kv"><dt>Feature</dt><dd>' + esc(ms.feature) + '</dd><dt>测量类型</dt><dd>' + esc(ms.measurement_type) + '</dd><dt>Datum</dt><dd>' + esc(ms.datum) + '</dd><dt>方法</dt><dd>' + esc(ms.method) + '</dd></dl>' +
    '<table class="points-table" style="margin-top:6px"><thead><tr><th>点</th><th>CAD X</th><th>CAD Y</th><th>CAD Z</th></tr></thead><tbody>' + ptsHtml + '</tbody></table>' +
    '<div class="hint" style="margin-top:5px">点位来自候选区域 golden 点；坐标为 golden / CAD 显示坐标系；需工程确认。</div>' +
    '<div class="section-label">AI 建议</div>' +
    '<div class="ai-box"><b class="' + (ai.mode === 'strata' ? 'ai-ok' : 'ai-warn') + '">' + aiMode + '</b><br>' + esc(c.rationale || '') + aiWarn + '</div>' +
    '<div class="btn-row"><button class="btn primary sm" data-action="llm" data-cand="' + esc(c.id) + '">让 Strata 生成建议</button><button class="btn sm" data-action="show-occurrence" data-cand="' + esc(c.id) + '">看首个出现样本</button><button class="btn sm" data-action="open-sample" data-sample="' + esc((st.occurrence_samples || [])[0] || '') + '">出现样本 ' + (st.occurrence || 0) + ' 件</button></div>';
  $('detail-tag').textContent = c.id;
}

function renderSampleAnomalies() {
  const s = state.currentSample;
  $('anomaly-count').textContent = s ? ((s.anomalies || []).length + ' 簇') : '';
  const rows = s ? (s.anomalies || []) : [];
  if (!rows.length) { $('sample-anomalies').innerHTML = '该样本没有超过单件阈值的异常簇。'; return; }
  $('sample-anomalies').innerHTML = rows.map((a, i) => '<div class="anomaly-row"><span><b>' + esc((a.candidate_id || '单件') + ' · ' + fmt(a.max_abs_residual_mm, 2) + ' mm') + '</b> <span class="tag ' + (a.kind === 'systematic' ? 'sys' : 'single') + '">' + (a.kind === 'systematic' ? '系统候选' : '单件') + '</span></span><span>' + fmt((a.center_cad_mm||[0,0,0])[0],1) + ', ' + fmt((a.center_cad_mm||[0,0,0])[1],1) + ', ' + fmt((a.center_cad_mm||[0,0,0])[2],1) + '</span></div>').join('');
}

function renderMetrics() {
  const s = state.currentSample;
  if (!s) return;
  $('m-rmse').innerHTML = fmt(s.registration.rmse_mm, 3) + '<small>mm</small>';
  $('m-max').innerHTML = fmt(s.metrics.max_abs_residual_mm, 2) + '<small>mm</small>';
  let over = 0; for (const r of s.residual) if (Math.abs(r) >= state.threshold) over++;
  $('m-over').innerHTML = over.toLocaleString() + '<small>pts</small>';
}

async function selectSample(sid, {silent=false}={}) {
  if (!sid) return;
  let s = state.sampleCache[sid];
  if (!s) {
    s = await api('/api/sample/' + encodeURIComponent(sid));
    state.sampleCache[sid] = s;
  }
  state.currentSample = s;
  await buildSamplePoints();
  buildSampleAnomalies();
  renderSampleList(); renderSampleAnomalies(); renderMetrics();
  setGoldenOverlay();
  if (!silent) toast('已载入 ' + sid);
}

function selectCandidate(cid) {
  state.selectedCandidate = cid;
  renderCandidates(); renderCandidateDetail();
  clearHighlight(); buildCandidateHighlight();
  setGoldenOverlay();
}

function setViewMode(mode) {
  state.viewMode = mode;
  document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === mode));
  buildSamplePoints(); setGoldenOverlay();
  if (mode === 'golden') toast('当前仅显示 golden sample；候选 / REF-01 仍以标记叠加');
}

function toggleOver() {
  state.onlyOver = !state.onlyOver;
  $('btn-only-over').classList.toggle('active', state.onlyOver);
  buildSamplePoints(); renderMetrics();
}

function toggleGolden() {
  state.goldenOverlay = !state.goldenOverlay;
  $('btn-golden-overlay').classList.toggle('active', state.goldenOverlay);
  setGoldenOverlay();
}

function resetView() {
  fitGolden();
}

function topView() {
  orbit.theta = -Math.PI / 2; orbit.phi = 1.54; orbit.upTop = true;
  const t = state.three; if (t) t.camera.up.set(0, 1, 0);
  updateCamera();
}

/* ----------------------------- events / boot ------------------------------ */
function bindUI() {
  $('sample-search').addEventListener('input', (e) => { state.sampleFilter = e.target.value; renderSampleList(); });
  $('sample-list').addEventListener('click', (e) => {
    const row = e.target.closest('[data-sample]'); if (row) selectSample(row.dataset.sample).catch((err) => toast(err.message, true));
  });
  $('candidate-list').addEventListener('click', (e) => {
    const row = e.target.closest('[data-cand]'); if (row) selectCandidate(row.dataset.cand);
  });
  $('candidate-detail').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]'); if (!btn) return;
    if (btn.dataset.action === 'llm') await proposeLlm(btn.dataset.cand, btn);
    if (btn.dataset.action === 'show-occurrence' || btn.dataset.action === 'open-sample') {
      const cid = btn.dataset.cand || state.selectedCandidate;
      const c = state.data.analysis.candidates.find((x) => x.id === cid);
      const sid = btn.dataset.sample || ((c && c.statistics.occurrence_samples || [])[0]);
      if (sid) selectSample(sid).catch((err) => toast(err.message, true));
    }
  });
  document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => setViewMode(b.dataset.view)));
  $('btn-only-over').addEventListener('click', toggleOver);
  $('btn-golden-overlay').addEventListener('click', toggleGolden);
  $('btn-reset-view').addEventListener('click', resetView);
  $('btn-top-view').addEventListener('click', topView);
  $('threshold').addEventListener('input', (e) => { state.threshold = parseFloat(e.target.value); $('threshold-val').textContent = state.threshold.toFixed(2); if (state.onlyOver) buildSamplePoints(); renderMetrics(); });
  $('btn-settings').addEventListener('click', openSettings);
  $('btn-import').addEventListener('click', () => $('import-modal').classList.add('open'));
  $('btn-close-import').addEventListener('click', () => $('import-modal').classList.remove('open'));
  $('btn-close-settings').addEventListener('click', () => $('settings-modal').classList.remove('open'));
  $('btn-save-settings').addEventListener('click', saveSettings);
  $('btn-test-llm').addEventListener('click', testSettings);
  $('btn-export').addEventListener('click', () => { window.location.href = '/api/export/report?format=md'; });
  $('btn-recompute').addEventListener('click', recompute);
  $('btn-upload-golden').addEventListener('click', () => uploadFile('/api/upload/golden', 'file-golden', 'Golden 已替换'));
  $('btn-upload-samples').addEventListener('click', () => uploadFile('/api/upload/samples', 'file-samples', 'Samples 已加入'));
  $('btn-upload-fai').addEventListener('click', () => uploadFile('/api/upload/fai', 'file-fai', 'FAI 已更新'));
}

async function uploadFile(url, inputId, okMsg) {
  const input = $(inputId); const files = Array.from(input.files || []);
  if (!files.length) { toast('请选择文件', true); return; }
  const fd = new FormData(); files.forEach((f) => fd.append('files', f));
  try {
    const res = await fetch(url, { method: 'POST', body: fd });
    if (!res.ok) { let m = res.statusText; try { m = (await res.json()).detail || m; } catch (_) {} throw new Error(m); }
    const j = await res.json();
    toast(okMsg + (j.added ? '：' + j.added.join(', ') : '；请点“重新分析”'));
    input.value = '';
  } catch (err) { toast(err.message, true); }
}

async function recompute() {
  const btn = $('btn-recompute'); btn.disabled = true; btn.textContent = '分析中…';
  try {
    const j = await api('/api/recompute', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    state.data = j.state; state.sampleCache = {}; state.selectedCandidate = null; state.currentSample = null;
    await reloadAfterData();
    toast('重新分析完成：' + j.seconds + 's');
  } catch (err) { toast(err.message, true); }
  finally { btn.disabled = false; btn.textContent = '重新分析'; }
}

function openSettings() {
  const cfg = state.data.llm_config;
  $('cfg-base').value = cfg.base_url || '';
  $('cfg-model').value = cfg.model || '';
  $('cfg-backend').value = cfg.backend || 'strata-native';
  $('cfg-key').value = '';
  $('cfg-key').placeholder = cfg.api_key_set ? '已设置（留空保持）' : '未设置';
  $('cfg-enabled').checked = !!cfg.enabled;
  $('settings-modal').classList.add('open');
  const st = state.llmStatus || {};
  $('settings-dot').className = 'dot ' + (st.connected ? 'ok' : 'warn');
  $('settings-status').textContent = st.detail || '未检测';
}

function settingsPayload() {
  return { llm: {
    base_url: $('cfg-base').value.trim(), model: $('cfg-model').value.trim(), backend: $('cfg-backend').value,
    api_key: $('cfg-key').value, enabled: $('cfg-enabled').checked,
  }};
}

async function saveSettings() {
  try {
    const j = await api('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settingsPayload()) });
    state.data.llm_config = j.llm_config; state.llmStatus = j.llm_status;
    renderLlmPill(); $('settings-modal').classList.remove('open'); toast('Strata 配置已保存');
  } catch (err) { toast(err.message, true); }
}

async function testSettings() {
  $('settings-status').textContent = '测试中…';
  try {
    const j = await api('/api/llm/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settingsPayload()) });
    state.llmStatus = j.llm_status;
    $('settings-dot').className = 'dot ' + (j.llm_status.connected ? 'ok' : 'warn');
    $('settings-status').textContent = j.llm_status.detail || ('connected=' + j.llm_status.connected);
    renderLlmPill();
  } catch (err) { $('settings-status').textContent = err.message; toast(err.message, true); }
}

async function proposeLlm(cid, btn) {
  if (!cid) return;
  const old = btn.textContent; btn.disabled = true; btn.textContent = 'Strata 生成中…';
  try {
    const j = await api('/api/llm/propose', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ candidate_id: cid }) });
    const idx = state.data.analysis.candidates.findIndex((x) => x.id === cid);
    if (idx >= 0) state.data.analysis.candidates[idx] = j.candidate;
    renderCandidates(); renderCandidateDetail();
    toast(j.ok ? ('Strata 已生成候选建议：' + cid) : ('Strata 未连接，保留本地规则：' + (j.warning || '')), !j.ok);
  } catch (err) { toast(err.message, true); }
  finally { btn.disabled = false; btn.textContent = old; }
}

async function reloadAfterData() {
  state.golden = await api('/api/golden');
  state.llmStatus = state.data.llm_status;
  const t = state.three;
  if (goldenObj) { t.scene.remove(goldenObj); goldenObj.geometry.dispose(); goldenObj.material.dispose(); goldenObj = null; }
  if (sampleObj) { t.scene.remove(sampleObj); sampleObj.geometry.dispose(); sampleObj.material.dispose(); sampleObj = null; }
  clearLabels(); clearHighlight(); clearGroup(faiGroup); clearGroup(candidateGroup); clearGroup(anomalyGroup);
  buildGoldenPoints(); buildFaiMarkers(); buildCandidateMarkers();
  renderPills(); renderLlmPill(); renderCandidates(); renderCandidateDetail();
  const firstSample = (state.data.analysis.samples || [])[0];
  if (firstSample) await selectSample(firstSample.id, {silent: true});
  const firstCand = (state.data.analysis.candidates || [])[0];
  if (firstCand) selectCandidate(firstCand.id); else { clearHighlight(); renderCandidateDetail(); }
  fitGolden();
}

async function boot() {
  bindUI();
  try {
    state.data = await api('/api/state');
    state.llmStatus = state.data.llm_status;
    state.threshold = Math.max(0.04, Math.min(0.30, Number((state.data.analysis.detection.params || {}).single_sample_threshold_mm || 0.12)));
    state.golden = await api('/api/golden');
    initThree();
    buildGoldenPoints(); buildFaiMarkers(); buildCandidateMarkers();
    renderPills(); renderLlmPill(); renderCandidates();
    const firstSample = (state.data.analysis.samples || [])[0];
    if (firstSample) await selectSample(firstSample.id, {silent: true});
    const firstCand = (state.data.analysis.candidates || [])[0];
    if (firstCand) selectCandidate(firstCand.id); else { renderCandidateDetail(); }
    fitGolden();
    $('viewer-empty') && $('viewer-empty').remove();
  } catch (err) {
    console.error(err);
    $('viewer').innerHTML = '<div class="viewer-empty">加载失败：' + esc(err.message) + '<br>请确认后端已启动 /api/state。</div>';
    toast('加载失败：' + err.message, true);
  }
}
boot();
