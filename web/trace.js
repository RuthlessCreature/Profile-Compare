(function(){
  'use strict';
  var $ = function(id){ return document.getElementById(id); };
  var COLORS = {'CAND-01':'#2de2e6','CAND-02':'#ffb454','CAND-03':'#a78bfa'};
  var ST = { state:null, A:null, cands:[], samples:[], anoms:{}, selCand:null, selSample:null,
             golden:null, sampleData:null, sampleCache:{}, reqSeq:0, angle:0, canvas:null, ctx:null, dpr:1 };
  var TAU = Math.PI * 2;

  function esc(s){ return String(s == null ? '' : s).replace(/[&<>"]/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); }
  function fmt(v, n){ if (v == null || isNaN(v)) return '—'; return Number(v).toFixed(n == null ? 2 : n); }
  function pct(v){ return Math.round((v || 0) * 100); }
  function api(path){ return fetch(path).then(function(r){ if (!r.ok) throw new Error(path + ' HTTP ' + r.status); return r.json(); }); }
  function clock(){ var d = new Date(); function p(n){ return (n<10?'0':'')+n; } $('clock').textContent = p(d.getHours())+':'+p(d.getMinutes())+':'+p(d.getSeconds())+' CST'; }
  function candColor(id){ return COLORS[id] || '#2de2e6'; }
  function candNum(id){ return String(id).replace('CAND-',''); }
  function fai(){ return (ST.A && ST.A.existing_fai) || {}; }
  function occSet(c){
    var s = new Set();
    ((c.statistics && c.statistics.occurrence_samples) || []).forEach(function(x){ s.add(x); });
    if (!s.size && ST.anoms) { Object.keys(ST.anoms).forEach(function(sid){ (ST.anoms[sid]||[]).forEach(function(a){ if (a.candidate_id === c.id) s.add(sid); }); }); }
    return s;
  }
  function curCand(){ return ST.cands.find(function(c){ return c.id === ST.selCand; }) || ST.cands[0]; }
  function sampleAnoms(sid){ return (ST.anoms && ST.anoms[sid]) || []; }
  function firstTraceSample(c){
    var hit = occSet(c);
    var explicit = ST.samples.find(function(sid){ return sampleAnoms(sid).some(function(a){ return a.candidate_id === c.id; }); });
    if (explicit) return explicit;
    var occ = (c.statistics && c.statistics.occurrence_samples) || [];
    if (occ.length) return occ[0];
    var any = ST.samples.find(function(sid){ return hit.has(sid); });
    return any || ST.samples[0];
  }

  function buildCandidates(){
    var html = '';
    ST.cands.forEach(function(c, i){
      var occ = (c.statistics && c.statistics.occurrence) || 0;
      var tot = (c.statistics && c.statistics.total_samples) || ST.samples.length;
      var sup = pct(c.statistics && c.statistics.support);
      var cls = i === 0 ? '' : (i === 1 ? ' c2' : ' c3');
      html += '<div class="cand-card' + cls + (c.id === ST.selCand ? ' active' : '') + '" data-cand="' + esc(c.id) + '">' +
        '<div class="cand-top"><span class="cand-id">' + esc(c.id) + ' · ' + esc(c.kind === 'bump' ? 'BULGE' : 'DENT') + '</span><span class="badge ' + (i === 0 ? 'cyan' : (i === 1 ? 'amber' : 'violet')) + '">' + sup + '%</span></div>' +
        '<div class="cand-name">' + esc(c.title || c.label) + '</div>' +
        '<div class="cand-bar"><i style="width:' + sup + '%"></i></div>' +
        '<div class="cand-foot"><span>出现 <b>' + occ + '</b>/' + tot + '</span><span>最近 FAI3 <b>' + fmt(c.coverage && c.coverage.nearest_distance_mm, 2) + '</b> mm</span></div>' +
      '</div>';
    });
    $('cand-list').innerHTML = html;
    Array.prototype.forEach.call($('cand-list').querySelectorAll('.cand-card'), function(el){
      el.addEventListener('click', function(){ selectCandidate(el.getAttribute('data-cand'), true); });
    });
    $('cand-count').textContent = ST.cands.length;
  }

  function buildSampleList(){
    var c = curCand(); var hits = c ? occSet(c) : new Set();
    var html = '';
    ST.samples.forEach(function(sid){
      html += '<button class="sample-chip' + (hits.has(sid) ? ' hit' : '') + (sid === ST.selSample ? ' sel' : '') + '" data-sample="' + esc(sid) + '" title="' + esc(sid) + ' · ' + (hits.has(sid) ? '命中 ' + esc(c.id) : '未命中当前候选') + '">' + esc(String(sid).replace('sample','S')) + '</button>';
    });
    $('sample-list').innerHTML = html;
    Array.prototype.forEach.call($('sample-list').querySelectorAll('.sample-chip'), function(el){
      el.addEventListener('click', function(){ selectSample(el.getAttribute('data-sample'), null); });
    });
    $('occ-count').textContent = c ? (hits.size + ' / ' + ST.samples.length) : '—';
  }

  function buildStrip(){
    var axis = '';
    for (var i = 0; i < ST.samples.length; i += 10) {
      axis += '<span>' + esc(String(ST.samples[i]).replace('sample','S')) + '</span>';
    }
    $('strip-axis').innerHTML = axis;
    var html = '';
    ST.cands.forEach(function(c, idx){
      var hits = occSet(c);
      var cells = '';
      ST.samples.forEach(function(sid){
        cells += '<div class="strip-cell' + (hits.has(sid) ? ' hit' : '') + (sid === ST.selSample ? ' sel' : '') + '" data-sample="' + esc(sid) + '" data-cand="' + esc(c.id) + '" title="' + esc(sid + ' · ' + c.id + (hits.has(sid) ? ' 命中' : ' 未命中')) + '"></div>';
      });
      html += '<div class="strip-row' + (idx === 1 ? ' c2' : (idx === 2 ? ' c3' : '')) + (c.id === ST.selCand ? ' active' : '') + '">' +
        '<div class="strip-label"><b>' + esc(c.id) + '</b><br>' + pct(c.statistics && c.statistics.support) + '%</div>' +
        '<div class="strip-cells" style="--n:' + ST.samples.length + '">' + cells + '</div></div>';
    });
    $('strip').innerHTML = html;
    Array.prototype.forEach.call($('strip').querySelectorAll('.strip-cell'), function(el){
      el.addEventListener('click', function(){ selectSample(el.getAttribute('data-sample'), el.getAttribute('data-cand')); });
    });
  }

  function chainNode(k, v, s, cls){ return '<div class="chain-node ' + (cls || '') + '"><div class="cn-k">' + k + '</div><div class="cn-v">' + v + '</div><div class="cn-s">' + (s || '') + '</div></div>'; }
  function chainArrow(){ return '<div class="chain-arrow"><i></i></div>'; }

  function renderChain(){
    var c = curCand(); if (!c) return;
    var sid = ST.selSample;
    var sAn = sampleAnoms(sid);
    var hitAn = sAn.filter(function(a){ return a.candidate_id === c.id; });
    var reg = null;
    ((ST.A.registration && ST.A.registration.samples) || []).forEach(function(r){ if (r.sample === sid) reg = r; });
    var cov = c.coverage || {}; var f = fai();
    var covText = cov.covered ? '已覆盖' : '未覆盖';
    var covCls = cov.covered ? '' : ' warn';
    var m = c.suggested_msop || {};
    var html = '';
    var hitBand = occSet(c).has(sid);
    var clusterLabel = hitAn.length ? (hitAn.length + ' 个异常簇') : (hitBand ? '候选区域有信号' : (sAn.length + ' 个异常簇'));
    var clusterSub = hitAn.length ? ('命中 ' + c.id) : (hitBand ? ('命中带内 · ' + sAn.length + ' 个 top 异常簇') : (sAn.length ? ('未命中 ' + c.id) : '无异常'));
    html += chainNode('01 / SAMPLE', '样本 ' + esc(sid), (reg ? 'RMSE ' + fmt(reg.rmse_mm, 3) + ' mm' : '已配准'), 'on');
    html += chainArrow();
    html += chainNode('02 / CLUSTER', clusterLabel, clusterSub, (hitAn.length || hitBand) ? 'on' : '');
    html += chainArrow();
    html += chainNode('03 / CANDIDATE', esc(c.id) + ' · ' + esc(c.label), '出现 ' + ((c.statistics && c.statistics.occurrence) || 0) + '/' + ((c.statistics && c.statistics.total_samples) || ST.samples.length), 'on');
    html += chainArrow();
    html += chainNode('04 / FAI COVERAGE', (f.id || 'FAI3') + ' · ' + covText, '距 ' + fmt(cov.nearest_distance_mm, 2) + ' mm / 半径 ' + fmt(cov.coverage_radius_mm, 1) + ' mm', covCls);
    html += chainArrow();
    html += chainNode('05 / NEW MEASUREMENT', (m.proposed_id || c.id) + ' · 待评审', (m.status || 'proposed_for_review'), '');
    $('chain').innerHTML = html;
  }

  function renderTarget(){
    var c = curCand(); if (!c) return;
    var st = c.statistics || {}; var occ = st.occurrence || 0; var tot = st.total_samples || ST.samples.length; var sup = pct(st.support);
    var col = candColor(c.id);
    $('target-title').textContent = (c.title || c.label || c.id);
    $('target-kind').textContent = (c.kind === 'bump' ? '局部凸起' : '局部凹陷') + ' · 候选';
    $('target-kind').className = 'badge ' + (c.id === 'CAND-01' ? 'cyan' : (c.id === 'CAND-02' ? 'amber' : 'violet'));
    $('support-ring').style.background = 'conic-gradient(' + col + ' ' + sup + '%, rgba(255,255,255,.07) 0)';
    $('support-num').textContent = sup + '%';
    $('occ-big').textContent = occ + ' / ' + tot;
    $('occ-sub').textContent = '样本出现率 ' + sup + '%；峰值残差 ' + fmt(st.max_abs_residual_mm, 2) + ' mm；均值 ' + fmt(st.mean_signed_residual_mm, 3) + ' mm';
    var g = c.geometry || {};
    var metrics = [
      ['MEAN RESIDUAL', fmt(st.mean_signed_residual_mm, 3) + ' <small>mm</small>'],
      ['MAX ABS', fmt(st.max_abs_residual_mm, 3) + ' <small>mm</small>'],
      ['CLUSTER POINTS', (g.point_count || '—') + ' <small>pts</small>'],
      ['CLUSTER RADIUS', fmt(g.radius_mm, 2) + ' <small>mm</small>'],
      ['DETECT THRESHOLD', fmt(st.detection_threshold_mm, 2) + ' <small>mm</small>'],
      ['OCCURRENCE', occ + ' <small>/ ' + tot + '</small>']
    ];
    $('metrics').innerHTML = metrics.map(function(m){ return '<div class="metric"><div class="mk">' + m[0] + '</div><div class="mv">' + m[1] + '</div></div>'; }).join('');
    var cov = c.coverage || {}; var covered = !!cov.covered;
    var dist = cov.nearest_distance_mm || 0; var rad = cov.coverage_radius_mm || 1.5;
    var scale = Math.max(rad * 3.2, dist * 1.15, 0.1);
    var fill = Math.min(100, dist / scale * 100); var mark = Math.min(100, rad / scale * 100);
    $('cover-card').className = 'cover-card' + (covered ? ' ok' : '');
    $('cover-label').textContent = (cov.nearest_existing_fai || 'FAI3') + (covered ? ' 已覆盖' : ' 未覆盖');
    $('cover-dist').textContent = fmt(dist, 2) + ' mm';
    $('cover-dist').className = covered ? 'green' : 'amber';
    $('cover-fill').style.width = fill + '%';
    $('cover-mark').style.left = mark + '%';
    $('cover-note').textContent = (cov.note || '') + ' 覆盖半径 ' + fmt(rad, 1) + ' mm。';
    var ctl = c.suggested_control || {}; var msop = c.suggested_msop || {};
    $('sug-control').textContent = ctl.type || '—';
    $('sug-msop').textContent = (msop.measurement_type || msop.feature || '—');
    $('sug-points').textContent = ((msop.points || []).length || g.point_count || '—') + ' 点 / ' + (msop.program || '—');
    $('target-note').textContent = c.rationale || '候选测量项为 AI / 启发式建议，需工程评审。';
  }

  function renderSample(){
    var sid = ST.selSample; if (!sid) return;
    var arr = sampleAnoms(sid); var c = curCand();
    var reg = null; ((ST.A.registration && ST.A.registration.samples) || []).forEach(function(r){ if (r.sample === sid) reg = r; });
    $('sample-title').textContent = '样本 ' + sid;
    $('sample-badge').textContent = arr.length + ' 个异常簇';
    var sd = ST.sampleData && ST.sampleData.id === sid ? ST.sampleData : null;
    var ms = sd ? sd.metrics : null;
    var mm = [
      ['REG RMSE', (reg ? fmt(reg.rmse_mm, 3) : '—') + ' <small>mm</small>'],
      ['INLIERS', reg ? (reg.inliers || '—') : '—'],
      ['MAX RESIDUAL', ms ? fmt(ms.max_abs_residual_mm, 3) : (arr.length ? fmt(Math.max.apply(null, arr.map(function(a){return a.max_abs_residual_mm || 0;})), 3) : '—') + ' <small>mm</small>'],
      ['CLUSTER COUNT', arr.length]
    ];
    $('sample-metrics').innerHTML = mm.map(function(m){ return '<div class="metric"><div class="mk">' + m[0] + '</div><div class="mv">' + m[1] + '</div></div>'; }).join('');
    var bandHit = c && occSet(c).has(sid);
    var matchedAn = arr.filter(function(a){ return a.candidate_id === c.id; });
    if (!arr.length) {
      $('sample-anoms').innerHTML = '<div class="note">该样本未检测到异常簇。</div>';
    } else {
      $('sample-anoms').innerHTML = arr.map(function(a){
        var cid = a.candidate_id; var col = cid ? candColor(cid) : '#8b9aab';
        var cobj = cid ? ST.cands.find(function(x){ return x.id === cid; }) : null;
        var nm = cid ? (cid + ' · ' + (cobj ? cobj.label : (a.kind === 'bump' ? '局部凸起' : '局部凹陷'))) : '单件异常';
        var extra = cid ? (' · ' + ((a.max_abs_residual_mm != null) ? fmt(a.max_abs_residual_mm, 2) + ' mm' : '')) : (' · ' + (a.kind === 'dent' ? '凹陷' : '凸起') + ' · ' + fmt(a.max_abs_residual_mm, 2) + ' mm');
        return '<div class="anom-item" data-anom-cand="' + esc(cid || '') + '"><i class="ai" style="background:' + col + ';box-shadow:0 0 8px ' + col + '"></i><span class="an">' + esc(nm) + '</span><span class="av">' + (a.point_count || '—') + ' pts' + esc(extra) + '</span></div>';
      }).join('');
      Array.prototype.forEach.call($('sample-anoms').querySelectorAll('.anom-item'), function(el){
        var cid = el.getAttribute('data-anom-cand');
        if (cid) el.addEventListener('click', function(){ if (cid !== ST.selCand) selectCandidate(cid, false); });
      });
      if (bandHit && !matchedAn.length && c) {
        $('sample-anoms').insertAdjacentHTML('beforeend', '<div class="note" style="margin-top:6px">本样本在 <b>' + esc(c.id) + '</b> 命中带内（候选区域有信号）；上方为 per-sample 异常簇，仅列 top 簇，未逐一列出该候选区域。</div>');
      }
    }
  }

  function renderVerdict(){
    var c = curCand(); if (!c) return;
    var cov = c.coverage || {}; var f = fai(); var m = c.suggested_msop || {}; var ctl = c.suggested_control || {};
    var covered = !!cov.covered;
    var txt = covered
      ? '候选 <b>' + esc(c.id) + '</b> 位于 <b>' + esc(f.id || 'FAI3') + '</b> 覆盖范围内（距参考点 ' + fmt(cov.nearest_distance_mm, 2) + ' mm ≤ 半径 ' + fmt(cov.coverage_radius_mm, 1) + ' mm）。按当前规则不进入新增候选，建议由现有测量项覆盖。'
      : '候选 <b>' + esc(c.id) + '</b> 距 <b>' + esc(f.id || 'FAI3') + '</b> 最近 ' + fmt(cov.nearest_distance_mm, 2) + ' mm，超出 ' + fmt(cov.coverage_radius_mm, 1) + ' mm 覆盖半径。按当前规则进入新增候选，建议以 ' + esc(ctl.type || '局部轮廓度') + ' 纳入评审，并补充 ' + esc(m.measurement_type || '5 点轮廓') + ' MSOP。';
    $('verdict').innerHTML = txt;
    var badges = '<span class="v-badge warn">候选 · 待评审</span><span class="v-badge ' + (covered ? 'ok' : 'warn') + '">' + (covered ? 'FAI3 已覆盖' : 'FAI3 未覆盖') + '</span><span class="v-badge">' + ((m.points || []).length || 5) + ' 点 MSOP 建议</span><span class="v-badge">不写入正式 FAI</span>';
    $('verdict-badges').innerHTML = badges;
  }

  function updateHeader(){
    var c = curCand(); var a = ST.A; if (!a) return;
    $('dataset-pill').innerHTML = '<b>' + esc(ST.state.dataset && ST.state.dataset.name || a.dataset || 'dataset') + '</b> · ' + ST.samples.length + ' samples';
    $('trace-id').textContent = 'TR-' + (c ? candNum(c.id) : '00') + '-' + String(ST.selSample || '').replace('sample','S');
    $('map-focus').textContent = (c ? c.id + ' / ' + c.label : '—') + ' · ' + ST.selSample;
    $('map-dataset').textContent = (ST.state.dataset && ST.state.dataset.name) || a.dataset || '';
  }

  function selectCandidate(id, pickSample){
    if (!ST.cands.some(function(c){ return c.id === id; })) return;
    ST.selCand = id;
    var c = curCand(); var hits = occSet(c);
    if (pickSample !== false && !hits.has(ST.selSample)) {
      var first = firstTraceSample(c);
      if (first) ST.selSample = first;
    }
    refreshAll();
    if (ST.selSample) loadSample(ST.selSample);
    history.replaceState(null, '', '?candidate=' + encodeURIComponent(ST.selCand) + '&sample=' + encodeURIComponent(ST.selSample || ''));
  }

  function selectSample(sid, fromCand){
    if (!ST.samples.includes(sid)) return;
    ST.selSample = sid;
    if (fromCand) ST.selCand = fromCand;
    else {
      var a = sampleAnoms(sid).filter(function(x){ return x.candidate_id; })[0];
      if (a) ST.selCand = a.candidate_id;
    }
    refreshAll();
    loadSample(sid);
    history.replaceState(null, '', '?candidate=' + encodeURIComponent(ST.selCand) + '&sample=' + encodeURIComponent(sid));
  }

  function refreshAll(){ buildCandidates(); buildSampleList(); buildStrip(); renderChain(); renderTarget(); renderSample(); renderVerdict(); updateHeader(); }

  /* ---------- point cloud ---------- */
  function resizeCanvas(){
    var cv = ST.canvas; if (!cv) return;
    var rect = cv.getBoundingClientRect(); var dpr = Math.min(2, window.devicePixelRatio || 1);
    var w = Math.max(320, Math.round(rect.width)), h = Math.max(200, Math.round(rect.height));
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    ST.dpr = dpr; ST.cw = w; ST.ch = h;
  }
  function boundsOf(pts){
    var mn = [1e9,1e9,1e9], mx = [-1e9,-1e9,-1e9];
    for (var i = 0; i < pts.length; i += 3) { for (var k = 0; k < 3; k++) { var v = pts[i+k]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; } }
    return {mn:mn, mx:mx, cx:(mn[0]+mx[0])/2, cy:(mn[1]+mx[1])/2, cz:(mn[2]+mx[2])/2, sx:Math.max(1,mx[0]-mn[0]), sy:Math.max(1,mx[1]-mn[1]), sz:Math.max(1,mx[2]-mn[2])};
  }
  function drawCloud(){
    var cv = ST.canvas, ctx = ST.ctx; if (!cv || !ctx) return;
    var w = ST.cw || 800, h = ST.ch || 330, dpr = ST.dpr || 1;
    ctx.setTransform(dpr,0,0,dpr,0,0);
    ctx.clearRect(0,0,w,h);
    // backdrop rings + horizon
    var cx = w * 0.5, cy = h * 0.52;
    ctx.save();
    for (var r = 1; r <= 4; r++) { ctx.strokeStyle = 'rgba(45,226,230,' + (0.07 - r * 0.012) + ')'; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(cx, cy, 42 + r * 28, 0, TAU); ctx.stroke(); }
    ctx.strokeStyle = 'rgba(130,180,230,.10)'; ctx.beginPath(); ctx.moveTo(0, cy); ctx.lineTo(w, cy); ctx.stroke();
    ctx.restore();
    if (!ST.golden) {
      ctx.fillStyle = 'rgba(130,160,190,.6)'; ctx.font = '11px ui-monospace, Menlo, monospace'; ctx.textAlign = 'center';
      ctx.fillText('LOADING POINT CLOUD…', cx, cy);
      return;
    }
    var G = ST.golden; var gp = G.points || []; var b = ST.bounds || boundsOf(gp);
    var angle = ST.angle; var tilt = 0.62; var ca = Math.cos(angle), sa = Math.sin(angle), ct = Math.cos(tilt), st = Math.sin(tilt);
    var span = Math.max(b.sx, b.sy, b.sz) || 1;
    var scale = Math.min(w * 0.58 / span, h * 0.86 / Math.max(b.sy, b.sz * 0.72 || 1));
    if (scale < 0) scale = Math.min(w, h) / span * 0.4;
    var scaleX = w * 0.62 / Math.max(b.sx, 1), scaleY = h * 0.80 / Math.max(b.sy, b.sz * 0.7 || 1);
    var sc = Math.min(scaleX, scaleY);
    function proj(p, offx, offy){
      var x = (p[0] - b.cx) * sc, y = (p[1] - b.cy) * sc, z = (p[2] - b.cz) * sc * 0.72;
      var x2 = x * ca - z * sa; var z2 = x * sa + z * ca;
      var y2 = y * ct - z2 * st; var z3 = y * st + z2 * ct;
      var persp = 1 + z3 / 1600;
      return [cx + (x2 + (offx || 0)) * persp, cy - y2 * 0.82 * persp, z3];
    }
    // golden points
    var stride = gp.length > 50000 ? 2 : 1;
    ctx.globalCompositeOperation = 'lighter';
    for (var i = 0; i < gp.length; i += stride) {
      var q = proj(gp[i]); var alpha = 0.13 + (i % 7) * 0.012;
      ctx.fillStyle = 'rgba(45,226,230,' + alpha + ')'; ctx.fillRect(q[0], q[1], 1.2, 1.2);
    }
    // sample points
    var sd = ST.sampleData && ST.sampleData.id === ST.selSample ? ST.sampleData : null;
    if (sd && sd.points && sd.points.length) {
      var pts = sd.points, res = sd.residual || []; var th = (ST.A && ST.A.detection && ST.A.detection.params && ST.A.detection.params.residual_threshold_mm) || 0.09;
      for (var j = 0; j < pts.length; j += 2) {
        var z = proj(pts[j]); var rv = Math.abs(res[j] || 0);
        if (rv > th * 1.25) { ctx.fillStyle = 'rgba(255,122,69,.9)'; ctx.fillRect(z[0]-0.6, z[1]-0.6, 1.8, 1.8); if (j % 18 === 0) { ctx.fillStyle = 'rgba(255,180,84,.24)'; ctx.beginPath(); ctx.arc(z[0], z[1], 3.2, 0, TAU); ctx.fill(); } }
        else if (rv > th) { ctx.fillStyle = 'rgba(255,180,84,.62)'; ctx.fillRect(z[0], z[1], 1.4, 1.4); }
        else { ctx.fillStyle = 'rgba(79,140,255,.28)'; ctx.fillRect(z[0], z[1], 1.1, 1.1); }
      }
    }
    ctx.globalCompositeOperation = 'source-over';
    // FAI3 points + coverage rings
    var f = fai(); var fpts = f.points || []; var rad = f.coverage_radius_mm || 1.5;
    fpts.forEach(function(fp){
      if (fp.cad_x_mm == null || fp.cad_y_mm == null) return;
      var q = proj([fp.cad_x_mm, fp.cad_y_mm, 1.5]);
      ctx.strokeStyle = 'rgba(255,93,115,.75)'; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.arc(q[0], q[1], 5.5, 0, TAU); ctx.stroke();
      ctx.fillStyle = 'rgba(255,93,115,.9)'; ctx.beginPath(); ctx.arc(q[0], q[1], 1.7, 0, TAU); ctx.fill();
    });
    if (fpts.length) {
      var fq = proj([fpts[Math.floor(fpts.length/2)].cad_x_mm, fpts[Math.floor(fpts.length/2)].cad_y_mm, 1.5]);
      ctx.strokeStyle = 'rgba(255,93,115,.5)'; ctx.setLineDash([3,3]); ctx.beginPath(); ctx.arc(fq[0], fq[1], Math.max(7, rad * sc), 0, TAU); ctx.stroke(); ctx.setLineDash([]);
    }
    // candidate centers
    ST.cands.forEach(function(c){
      var ctr = (c.geometry && c.geometry.center_cad_xy_mm) || (c.coverage && c.coverage.center) || null;
      if (!ctr) return;
      var q = proj([ctr[0], ctr[1], 1.7]); var selected = c.id === ST.selCand; var col = candColor(c.id);
      var pulse = 0.5 + 0.5 * Math.sin(performance.now() / 420 + (c.id === 'CAND-02' ? 1.7 : (c.id === 'CAND-03' ? 3.1 : 0)));
      ctx.strokeStyle = col; ctx.globalAlpha = selected ? 0.9 : 0.45; ctx.lineWidth = selected ? 2 : 1.2;
      ctx.beginPath(); ctx.arc(q[0], q[1], selected ? 17 + pulse * 5 : 9, 0, TAU); ctx.stroke(); ctx.globalAlpha = 1;
      ctx.fillStyle = col; ctx.beginPath(); ctx.arc(q[0], q[1], selected ? 4.2 : 2.8, 0, TAU); ctx.fill();
      if (selected) {
        ctx.font = '10px ui-monospace, Menlo, monospace'; var txt = c.id; var tw = ctx.measureText(txt).width;
        ctx.fillStyle = 'rgba(5,9,15,.82)'; ctx.fillRect(q[0] + 12, q[1] - 19, tw + 12, 18);
        ctx.strokeStyle = 'rgba(45,226,230,.35)'; ctx.strokeRect(q[0] + 12, q[1] - 19, tw + 12, 18);
        ctx.fillStyle = col; ctx.fillText(txt, q[0] + 18, q[1] - 6);
      }
    });
    // selected sample anomalies
    if (sd && sd.anomalies) {
      sd.anomalies.forEach(function(a){
        if (!a.center_cad_xy_mm) return;
        var q = proj([a.center_cad_xy_mm[0], a.center_cad_xy_mm[1], 1.7]);
        var isHit = a.candidate_id && a.candidate_id === ST.selCand;
        var col = a.candidate_id ? candColor(a.candidate_id) : '#ffb454';
        ctx.strokeStyle = col; ctx.globalAlpha = isHit ? 0.95 : 0.6; ctx.lineWidth = isHit ? 1.8 : 1.2;
        ctx.beginPath(); ctx.arc(q[0], q[1], isHit ? 10 : 7, 0, TAU); ctx.stroke();
        ctx.fillStyle = col; ctx.globalAlpha = isHit ? 1 : 0.65; ctx.beginPath(); ctx.arc(q[0], q[1], 2.2, 0, TAU); ctx.fill(); ctx.globalAlpha = 1;
      });
    }
    // scan line sweep
    var sx = ((performance.now() / 12) % (w + 220)) - 110;
    var g = ctx.createLinearGradient(sx - 70, 0, sx + 70, 0);
    g.addColorStop(0, 'rgba(45,226,230,0)'); g.addColorStop(0.5, 'rgba(45,226,230,.10)'); g.addColorStop(1, 'rgba(45,226,230,0)');
    ctx.fillStyle = g; ctx.fillRect(sx - 70, 0, 140, h);
    ctx.fillStyle = 'rgba(180,255,255,.22)'; ctx.fillRect(sx, 0, 1, h);
  }

  function tick(){
    ST.angle += 0.0011;
    drawCloud();
    ST.raf = requestAnimationFrame(tick);
  }

  function loadGolden(){
    api('/api/golden').then(function(g){
      ST.golden = g;
      var flat = []; for (var i = 0; i < g.points.length; i++) { flat.push(g.points[i][0], g.points[i][1], g.points[i][2]); }
      ST.bounds = boundsOf(flat);
      if (!ST.raf) { ST.canvas = $('cloud'); ST.ctx = ST.canvas.getContext('2d'); resizeCanvas(); tick(); }
    }).catch(function(e){ console.error(e); });
  }

  function loadSample(sid){
    var seq = ++ST.reqSeq;
    var cached = ST.sampleCache[sid];
    if (cached) { ST.sampleData = cached; if (seq === ST.reqSeq) { renderSample(); updateHeader(); } return; }
    ST.sampleData = null;
    api('/api/sample/' + encodeURIComponent(sid)).then(function(d){
      ST.sampleCache[sid] = d;
      if (seq !== ST.reqSeq) return;
      ST.sampleData = d;
      renderSample(); updateHeader();
    }).catch(function(e){ console.error(e); if (seq === ST.reqSeq) { ST.sampleData = null; renderSample(); } });
  }

  function init(){
    clock(); setInterval(clock, 1000);
    api('/api/state').then(function(st){
      ST.state = st; ST.A = st.analysis; ST.cands = (st.analysis.candidates || []).slice(); ST.samples = (st.analysis.samples || []).map(function(s){ return s.id; }); ST.anoms = st.analysis.per_sample_anomalies || {};
      var q = new URLSearchParams(location.search);
      var qc = q.get('candidate'); var qs = q.get('sample');
      ST.selCand = ST.cands.some(function(c){ return c.id === qc; }) ? qc : (ST.cands[0] && ST.cands[0].id);
      var c = curCand(); var hits = c ? occSet(c) : new Set();
      if (qs && ST.samples.includes(qs)) ST.selSample = qs;
      else { ST.selSample = c ? firstTraceSample(c) : (ST.samples[0] || null); }
      ST.canvas = $('cloud'); ST.ctx = ST.canvas.getContext('2d');
      resizeCanvas(); window.addEventListener('resize', function(){ resizeCanvas(); });
      refreshAll();
      if (ST.selSample) loadSample(ST.selSample);
      loadGolden();
      $('dataset-pill').textContent = 'LOADING DATASET…';
      updateHeader();
      ST.raf = requestAnimationFrame(tick);
      $('dataset-pill').innerHTML = '<b>' + esc(st.dataset && st.dataset.name || st.analysis.dataset) + '</b> · ' + ST.samples.length + ' samples';
    }).catch(function(e){
      console.error(e); $('dataset-pill').textContent = 'LOAD FAILED'; $('cloud').parentNode.insertAdjacentHTML('beforeend', '<div class="note" style="position:absolute;left:20px;bottom:40px">数据加载失败：' + esc(e.message) + '</div>');
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
