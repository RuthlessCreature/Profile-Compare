(function(){
  'use strict';
  var $ = function(id){ return document.getElementById(id); };
  var COLORS = {'CAND-01':'#2de2e6','CAND-02':'#ffb454','CAND-03':'#a78bfa'};
  var ST = { state:null, A:null, cands:[], samples:[], anoms:{}, per:{}, focusCand:null, focusSample:null,
             golden:null, bounds:null, mapCanvas:null, mapCtx:null, dpr:1, cw:0, ch:0, reg:null, fai:null, quant:[], thr:0.09, angle:0, raf:0 };
  var TAU = Math.PI * 2;
  function esc(s){ return String(s == null ? '' : s).replace(/[&<>"]/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); }
  function fmt(v, n){ if (v == null || isNaN(v)) return '—'; return Number(v).toFixed(n == null ? 2 : n); }
  function pct(v, n){ return (v * 100).toFixed(n == null ? 0 : n); }
  function api(p){ return fetch(p).then(function(r){ if (!r.ok) throw new Error(p + ' HTTP ' + r.status); return r.json(); }); }
  function clock(){ var d = new Date(); function p(n){ return (n<10?'0':'')+n; } $('clock').textContent = p(d.getHours())+':'+p(d.getMinutes())+':'+p(d.getSeconds())+' CST'; }
  function col(id){ return COLORS[id] || '#2de2e6'; }
  function fai(){ return ST.fai || {}; }
  function activeCand(){ return ST.cands.find(function(c){ return c.id === ST.focusCand; }) || ST.cands[0]; }
  function hits(c){ var s = new Set(); ((c.statistics && c.statistics.occurrence_samples) || []).forEach(function(x){ s.add(x); }); return s; }
  function cLabel(c){ return c.label || c.title || c.id; }

  function compute(){
    var A = ST.A; ST.samples = (A.samples || []).map(function(x){ return x.id; });
    ST.anoms = A.per_sample_anomalies || {};
    ST.per = {}; var total = 0, sys = 0, single = 0, byCand = {}, kinds = {};
    ST.samples.forEach(function(sid){
      var arr = ST.anoms[sid] || []; var sc = 0, sg = 0, mx = 0;
      arr.forEach(function(a){
        total++; var isSys = !!a.candidate_id || a.kind === 'systematic';
        if (isSys) { sc++; sys++; if (a.candidate_id) byCand[a.candidate_id] = (byCand[a.candidate_id] || 0) + 1; }
        else { sg++; single++; kinds[a.kind || 'single'] = (kinds[a.kind || 'single'] || 0) + 1; }
        if (a.max_abs_residual_mm > mx) mx = a.max_abs_residual_mm;
      });
      ST.per[sid] = { total: arr.length, sys: sc, single: sg, max: mx, items: arr };
    });
    ST.totals = { total: total, sys: sys, single: single, byCand: byCand, kinds: kinds };
    ST.fai = A.existing_fai || {};
    ST.reg = A.registration || {};
    ST.quant = (A.detection && A.detection.residual_quantiles_abs_mm) || [];
    ST.thr = (A.detection && A.detection.params && A.detection.params.residual_threshold_mm) || 0.09;
    ST.covered = ST.cands.filter(function(c){ return c.coverage && c.coverage.covered; }).length;
    if (!ST.focusCand) ST.focusCand = ST.cands[0] && ST.cands[0].id;
    if (!ST.focusSample) ST.focusSample = ST.samples[0] || null;
  }

  function renderKpis(){
    var C = ST.cands; var sup = C.map(function(c){ return c.statistics && c.statistics.support || 0; });
    var avg = sup.length ? sup.reduce(function(a,b){ return a+b; }, 0) / sup.length : 0;
    var best = C.slice().sort(function(a,b){ return (b.statistics.support||0) - (a.statistics.support||0); })[0];
    var dists = C.map(function(c){ return (c.coverage && c.coverage.nearest_distance_mm) || 0; });
    var minD = Math.min.apply(null, dists), maxD = Math.max.apply(null, dists);
    var regS = (ST.reg.samples || []);
    var meanRmse = (ST.reg.summary && ST.reg.summary.mean_rmse_mm) || (regS.length ? regS.reduce(function(a,b){ return a+(b.rmse_mm||0); },0)/regS.length : 0);
    var meanInl = (ST.reg.summary && ST.reg.summary.mean_inliers) || (regS.length ? Math.round(regS.reduce(function(a,b){ return a+(b.inliers||0); },0)/regS.length) : 0);
    var T = ST.totals;
    var items = [
      ['SYSTEMATIC CANDIDATES', C.length, '', '候选测量项 · 待评审', 'cyan'],
      ['AVG SUPPORT', pct(avg) + '<small>%</small>', '', '最高 ' + (best ? best.id + ' · ' + pct(best.statistics.support) + '%' : '—'), 'cyan'],
      ['ANOMALY CLUSTERS', T.total, '', '系统 ' + T.sys + ' · 单件 ' + T.single, 'amber'],
      ['SINGLE-SAMPLE', T.single, '', '占异常簇 ' + (T.total ? (T.single / T.total * 100).toFixed(0) : 0) + '% · 非系统性', 'amber'],
      ['FAI GAP', (C.length - ST.covered) + '<small>/' + C.length + '</small>', '', '最近 ' + fmt(minD, 2) + '–' + fmt(maxD, 2) + ' mm · FAI3 半径 1.5 mm', 'violet'],
      ['MEAN REG RMSE', fmt(meanRmse, 4) + '<small> mm</small>', '', '平均 inlier ' + meanInl.toLocaleString(), 'green']
    ];
    $('kpis').innerHTML = items.map(function(x){
      return '<div class="kpi ' + x[4] + '"><div class="kl">' + x[0] + '</div><div class="kv2">' + x[1] + '</div><div class="ks">' + x[3] + '</div></div>';
    }).join('');
  }

  function renderSupport(){
    var html = '';
    ST.cands.forEach(function(c, i){
      var s = c.statistics || {}; var sup = pct(s.support); var cls = 'c' + (i + 1);
      html += '<div class="rcard ' + cls + (c.id === ST.focusCand ? ' active' : '') + '" data-cand="' + esc(c.id) + '" title="' + esc(c.id + ' · ' + cLabel(c) + ' · ' + (s.occurrence||0) + '/' + (s.total_samples||ST.samples.length)) + '">' +
        '<div class="rk">' + esc(c.id.replace('CAND-','#')) + '</div>' +
        '<div class="mini-ring" style="background:conic-gradient(' + col(c.id) + ' ' + sup + '%, rgba(255,255,255,.07) 0)"><b>' + sup + '%</b></div>' +
        '<div class="rn">' + esc(cLabel(c)) + '</div><div class="rs">' + (s.occurrence || 0) + '/' + (s.total_samples || ST.samples.length) + ' · ' + esc(c.kind === 'bump' ? '凸起' : '凹陷') + '</div></div>';
    });
    $('support-rings').innerHTML = html;
    Array.prototype.forEach.call($('support-rings').querySelectorAll('.rcard'), function(el){ el.addEventListener('click', function(){ focusCand(el.getAttribute('data-cand')); }); });
  }

  function renderMix(){
    var T = ST.totals; var total = T.total || 1; var sp = T.sys / total * 100; var sip = T.single / total * 100;
    $('mix-donut').style.background = 'conic-gradient(var(--cyan) 0 ' + sp + '%, rgba(255,180,84,.78) ' + sp + '% 100%)';
    $('mix-center').textContent = T.total;
    $('mix-total').textContent = T.total + ' CLUSTERS';
    var bump = ST.cands.filter(function(c){ return c.kind === 'bump'; }).length; var dent = ST.cands.filter(function(c){ return c.kind === 'dent'; }).length;
    $('mix-legend').innerHTML =
      '<div class="lg-row"><i style="background:var(--cyan)"></i><span>系统候选簇</span><b>' + T.sys + ' · ' + sp.toFixed(0) + '%</b></div>' +
      '<div class="lg-row"><i style="background:rgba(255,180,84,.85)"></i><span>单件异常簇</span><b>' + T.single + ' · ' + sip.toFixed(0) + '%</b></div>' +
      '<div class="lg-row"><i style="background:var(--violet)"></i><span>候选形态</span><b>凸起 ' + bump + ' / 凹陷 ' + dent + '</b></div>' +
      '<div class="lg-row"><i style="background:rgba(255,255,255,.25)"></i><span>平均每件</span><b>' + (T.total / Math.max(1, ST.samples.length)).toFixed(2) + ' 簇</b></div>';
  }

  function renderBars(){
    var maxC = 1; ST.samples.forEach(function(s){ maxC = Math.max(maxC, ST.per[s].total); });
    var avg = ST.totals.total / Math.max(1, ST.samples.length);
    $('load-avg').textContent = '均值 ' + avg.toFixed(2) + ' 簇/件';
    var html = '';
    ST.samples.forEach(function(sid){
      var p = ST.per[sid]; var sel = sid === ST.focusSample;
      var hs = p.sys / maxC * 100, hg = p.single / maxC * 100;
      html += '<div class="sbar' + (sel ? ' sel' : '') + '" data-sample="' + esc(sid) + '" title="' + esc(sid + ' · 异常簇 ' + p.total + '（系统 ' + p.sys + ' / 单件 ' + p.single + '）') + '">' +
        (p.single ? '<i class="s-single" style="height:' + hg.toFixed(1) + '%"></i>' : '') +
        (p.sys ? '<i class="s-sys" style="height:' + hs.toFixed(1) + '%"></i>' : '') + '</div>';
    });
    $('sample-bars').innerHTML = html;
    var axis = ''; for (var i = 0; i < ST.samples.length; i += 10) axis += '<span>' + esc(String(ST.samples[i]).replace('sample','S')) + '</span>';
    $('bar-axis').innerHTML = axis;
    Array.prototype.forEach.call($('sample-bars').querySelectorAll('.sbar'), function(el){ el.addEventListener('click', function(){ focusSample(el.getAttribute('data-sample')); }); });
  }

  function renderMatrix(){
    var axis = ''; for (var i = 0; i < ST.samples.length; i += 10) axis += '<span>' + esc(String(ST.samples[i]).replace('sample','S')) + '</span>';
    $('matrix-axis').innerHTML = axis;
    var html = '';
    ST.cands.forEach(function(c, idx){
      var h = hits(c); var cells = '';
      ST.samples.forEach(function(sid){
        cells += '<div class="mcell' + (h.has(sid) ? ' hit' : '') + (sid === ST.focusSample ? ' sel' : '') + '" data-sample="' + esc(sid) + '" data-cand="' + esc(c.id) + '" title="' + esc(sid + ' · ' + c.id + (h.has(sid) ? ' 命中' : ' 未命中')) + '"></div>';
      });
      html += '<div class="mrow c' + (idx+1) + (c.id === ST.focusCand ? ' active' : '') + '"><div class="mlabel"><b>' + esc(c.id) + '</b><br>' + pct(c.statistics.support) + '%</div><div class="mcells" style="--n:' + ST.samples.length + '">' + cells + '</div></div>';
    });
    $('matrix').innerHTML = html;
    Array.prototype.forEach.call($('matrix').querySelectorAll('.mcell'), function(el){ el.addEventListener('click', function(){ focusSample(el.getAttribute('data-sample'), el.getAttribute('data-cand')); }); });
  }

  function renderQuant(){
    var labels = ['P50', 'P90', 'P95', 'P97', 'P99'];
    var vals = ST.quant || []; var maxV = Math.max(ST.thr * 1.15, Math.max.apply(null, vals.concat([0.01])) * 1.08);
    var html = '';
    vals.forEach(function(v, i){
      html += '<div class="quant-row"><div class="q-label">' + (labels[i] || ('Q' + i)) + '</div><div class="q-track"><div class="q-fill" style="width:' + (v / maxV * 100).toFixed(1) + '%"></div>' + (i === 0 ? '<em class="q-thr" style="left:' + (ST.thr / maxV * 100).toFixed(1) + '%"></em>' : '') + '</div><div class="q-val">' + fmt(v, 4) + ' <small>mm</small></div></div>';
    });
    $('quant').innerHTML = html;
  }

  function renderRank(){
    var order = ST.cands.slice().sort(function(a, b){ return (b.statistics.support || 0) - (a.statistics.support || 0); });
    var html = '';
    order.forEach(function(c, i){
      var s = c.statistics || {}; var cov = c.coverage || {}; var cls = ' c' + (ST.cands.indexOf(c) + 1);
      html += '<div class="rank-item' + cls + (c.id === ST.focusCand ? ' active' : '') + '" data-cand="' + esc(c.id) + '" title="' + esc(c.title || cLabel(c)) + '">' +
        '<div class="rank-no">' + (i + 1) + '</div><div class="rank-main"><div class="rank-top"><b>' + esc(c.id) + ' · ' + esc(cLabel(c)) + '</b><span>' + pct(s.support) + '%</span></div>' +
        '<div class="rank-bar"><i style="width:' + pct(s.support) + '%"></i></div>' +
        '<div class="rank-sub"><span>出现 ' + (s.occurrence || 0) + '/' + (s.total_samples || ST.samples.length) + ' · 峰值 ' + fmt(s.max_abs_residual_mm, 2) + ' mm</span><em>' + (cov.covered ? '已覆盖' : '缺口 ' + fmt(cov.nearest_distance_mm, 2) + ' mm') + '</em></div></div></div>';
    });
    $('rank-list').innerHTML = html;
    Array.prototype.forEach.call($('rank-list').querySelectorAll('.rank-item'), function(el){ el.addEventListener('click', function(){ focusCand(el.getAttribute('data-cand')); }); });
  }

  function renderInsights(){
    var C = ST.cands; var T = ST.totals; var order = C.slice().sort(function(a, b){ return (b.statistics.support || 0) - (a.statistics.support || 0); });
    var best = order[0]; var dists = C.map(function(c){ return (c.coverage && c.coverage.nearest_distance_mm) || 0; });
    var minD = Math.min.apply(null, dists), maxD = Math.max.apply(null, dists);
    var q = ST.quant; var regS = ST.reg.samples || []; var rmses = regS.map(function(r){ return r.rmse_mm || 0; }); var maxR = rmses.length ? Math.max.apply(null, rmses) : 0;
    var meanR = (ST.reg.summary && ST.reg.summary.mean_rmse_mm) || (rmses.length ? rmses.reduce(function(a,b){ return a+b; },0)/rmses.length : 0);
    var items = [
      ['支持', '最高支持候选 <b>' + esc(best.id) + ' ' + esc(cLabel(best)) + '</b>：出现 <b>' + (best.statistics.occurrence||0) + '/' + (best.statistics.total_samples||ST.samples.length) + '（' + pct(best.statistics.support) + '%）</b>；三个候选支持度集中在 52%–56%，均呈跨样本重复出现。', ''],
      ['覆盖', '<b>' + (C.length - ST.covered) + '/' + C.length + ' 个候选位于 FAI3 覆盖半径外</b>：最近距离 ' + fmt(minD, 2) + '–' + fmt(maxD, 2) + ' mm（覆盖半径 1.5 mm）；FAI3 仅覆盖 BL INNER PROFILE Q29–Q33，存在明确测量缺口。', 'warn'],
      ['异常', '异常簇 <b>' + T.total + '</b> 个：系统候选簇 <b>' + T.sys + '</b>（' + (T.total ? (T.sys/T.total*100).toFixed(0) : 0) + '%），单件异常 <b>' + T.single + '</b>（' + (T.total ? (T.single/T.total*100).toFixed(0) : 0) + '%）；候选形态为凸起 ' + C.filter(function(c){return c.kind==='bump';}).length + ' 个、凹陷 ' + C.filter(function(c){return c.kind==='dent';}).length + ' 个。', ''],
      ['残差', '|residual| 分位：P50 <b>' + fmt(q[0], 4) + '</b> / P90 <b>' + fmt(q[1], 4) + '</b> / P95 <b>' + fmt(q[2], 4) + '</b> / P99 <b>' + fmt(q[4], 4) + '</b> mm；检测阈值 <b>' + fmt(ST.thr, 2) + ' mm</b>，P90 已贴近阈值，P95 以上进入支持区。', 'violet'],
      ['配准', '平均配准 RMSE <b>' + fmt(meanR, 4) + ' mm</b>（最大 ' + fmt(maxR, 4) + ' mm），平均 inlier <b>' + (((ST.reg.summary && ST.reg.summary.mean_inliers) || 0).toLocaleString()) + '</b>；配准质量满足候选定位需要。', ''],
      ['建议', '<b>优先评审 ' + esc(best.id) + '</b>，并按支持度依次复核 ' + order.slice(1).map(function(c){ return esc(c.id); }).join('、') + '；三个候选均建议补充 5 点局部轮廓 MSOP，由工程确认公差与基准；不自动写入正式 FAI / MSOP。', 'warn']
    ];
    $('ins-count').textContent = items.length + ' NOTES';
    $('insights').innerHTML = items.map(function(x){ return '<div class="ins-item"><span class="ins-tag ' + x[2] + '">' + x[0] + '</span><div>' + x[1] + '</div></div>'; }).join('');
  }

  function renderReg(){
    var regS = ST.reg.samples || [];
    var rmses = regS.map(function(r){ return r.rmse_mm || 0; });
    var inls = regS.map(function(r){ return r.inliers || 0; });
    var meanR = (ST.reg.summary && ST.reg.summary.mean_rmse_mm) || (rmses.length ? rmses.reduce(function(a,b){ return a+b; },0)/rmses.length : 0);
    var meanI = (ST.reg.summary && ST.reg.summary.mean_inliers) || (inls.length ? Math.round(inls.reduce(function(a,b){ return a+b; },0)/inls.length) : 0);
    $('reg-count').textContent = regS.length + ' SAMPLES';
    $('reg-metrics').innerHTML = '<div class="reg-m"><b>' + fmt(meanR, 4) + '</b><span>MEAN RMSE mm</span></div><div class="reg-m"><b>' + meanI.toLocaleString() + '</b><span>MEAN INLIERS</span></div><div class="reg-m"><b>' + fmt(Math.max.apply(null, rmses.concat([0])), 3) + '</b><span>MAX RMSE mm</span></div>';
    var cv = $('reg-spark'); var dpr = Math.min(2, window.devicePixelRatio || 1); var w = cv.clientWidth || 300, h = 48; cv.width = w * dpr; cv.height = h * dpr;
    var ctx = cv.getContext('2d'); ctx.setTransform(dpr,0,0,dpr,0,0); ctx.clearRect(0,0,w,h);
    if (!rmses.length) return;
    var mx = Math.max.apply(null, rmses) * 1.12, mn = 0; var bw = w / rmses.length;
    rmses.forEach(function(v, i){ var bh = Math.max(1, (v - mn) / (mx - mn || 1) * (h - 10)); var x = i * bw; var g = ctx.createLinearGradient(0, h, 0, h - bh); g.addColorStop(0, 'rgba(45,226,230,.20)'); g.addColorStop(1, 'rgba(45,226,230,.85)'); ctx.fillStyle = g; ctx.fillRect(x, h - bh, Math.max(1, bw - 0.8), bh); });
    ctx.strokeStyle = 'rgba(255,180,84,.65)'; ctx.setLineDash([3,3]); ctx.beginPath(); var my = h - 2 - (meanR / mx) * (h - 10); ctx.moveTo(0, my); ctx.lineTo(w, my); ctx.stroke(); ctx.setLineDash([]);
    ctx.font = '8px ui-monospace, Menlo, monospace'; ctx.fillStyle = 'rgba(255,180,84,.85)'; ctx.fillText('mean ' + fmt(meanR, 4), 4, Math.max(9, my - 3));
    ctx.fillStyle = 'rgba(130,150,175,.85)'; ctx.fillText('max ' + fmt(Math.max.apply(null, rmses), 3), w - 62, 9);
  }

  function renderFocus(){
    var sid = ST.focusSample; if (!sid) { $('sample-focus').innerHTML = '<div class="note">选择样本查看详情。</div>'; return; }
    var p = ST.per[sid] || { total:0, sys:0, single:0, items:[] };
    var reg = ((ST.reg.samples) || []).find(function(r){ return r.sample === sid; });
    var hitC = ST.cands.filter(function(c){ return hits(c).has(sid); });
    var rows = '';
    (p.items || []).forEach(function(a){
      var cid = a.candidate_id; var c = ST.cands.find(function(x){ return x.id === cid; });
      var color = cid ? col(cid) : '#ffb454';
      rows += '<div class="focus-row"><i style="background:' + color + '"></i><span>' + esc(cid ? (cid + ' · ' + (c ? cLabel(c) : (a.kind === 'bump' ? '局部凸起' : '局部凹陷'))) : '单件异常') + '</span><b>' + fmt(a.max_abs_residual_mm, 2) + ' mm</b></div>';
    });
    $('sample-focus').innerHTML = '<div class="focus-head"><b>' + esc(sid) + '</b>' + (hitC.length ? '<span class="badge cyan">命中 ' + hitC.map(function(c){return esc(c.id.replace('CAND-','#'));}).join(' ') + '</span>' : '<span class="badge">未命中候选</span>') + '</div>' +
      '<div class="focus-meta">异常簇 ' + p.total + '（系统 ' + p.sys + ' / 单件 ' + p.single + '） · 峰值 ' + fmt(p.max, 3) + ' mm' + (reg ? '<br>配准 RMSE ' + fmt(reg.rmse_mm, 4) + ' mm · inlier ' + (reg.inliers || 0).toLocaleString() : '') + '</div>' +
      '<div class="focus-list">' + (rows || '<div class="micro">该样本无异常簇</div>') + '</div>';
  }

  function focusCand(id){
    if (!ST.cands.some(function(c){ return c.id === id; })) return;
    ST.focusCand = id; renderSupport(); renderRank(); renderMatrix(); renderFocus();
    $('map-focus').textContent = 'FOCUS ' + id + ' · ' + (activeCand() ? cLabel(activeCand()) : '');
    history.replaceState(null, '', '?candidate=' + encodeURIComponent(id) + (ST.focusSample ? '&sample=' + encodeURIComponent(ST.focusSample) : ''));
  }
  function focusSample(sid, cand){
    if (!ST.samples.includes(sid)) return;
    ST.focusSample = sid; if (cand) ST.focusCand = cand;
    renderMatrix(); renderBars(); renderFocus(); renderSupport(); renderRank();
    history.replaceState(null, '', '?candidate=' + encodeURIComponent(ST.focusCand) + '&sample=' + encodeURIComponent(sid));
  }

  /* ---------- spatial map ---------- */
  function resizeMap(){
    var cv = ST.mapCanvas; if (!cv) return; var r = cv.getBoundingClientRect(); var dpr = Math.min(2, window.devicePixelRatio || 1);
    ST.cw = Math.max(300, Math.round(r.width)); ST.ch = Math.max(180, Math.round(r.height)); ST.dpr = dpr; cv.width = Math.round(ST.cw * dpr); cv.height = Math.round(ST.ch * dpr);
  }
  function boundsOf(pts){ var mnx=1e9,mny=1e9,mxx=-1e9,mxy=-1e9; for (var i=0;i<pts.length;i+=3){ if(pts[i]<mnx)mnx=pts[i]; if(pts[i]>mxx)mxx=pts[i]; if(pts[i+1]<mny)mny=pts[i+1]; if(pts[i+1]>mxy)mxy=pts[i+1]; } return {mnx:mnx,mny:mny,mxx:mxx,mxy:mxy,cx:(mnx+mxx)/2,cy:(mny+mxy)/2,sx:Math.max(1,mxx-mnx),sy:Math.max(1,mxy-mny)}; }
  function drawMap(){
    var cv = ST.mapCanvas, ctx = ST.mapCtx; if (!cv || !ctx) return;
    var w = ST.cw || 600, h = ST.ch || 255, dpr = ST.dpr || 1; ctx.setTransform(dpr,0,0,dpr,0,0); ctx.clearRect(0,0,w,h);
    var cx = w * 0.5, cy = h * 0.52; var R = Math.min(w, h) * 0.42;
    // radar rings / grid
    for (var r = 1; r <= 4; r++) { ctx.strokeStyle = 'rgba(45,226,230,' + (0.11 - r*0.018) + ')'; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(cx, cy, R * r / 4, 0, TAU); ctx.stroke(); }
    ctx.strokeStyle = 'rgba(130,180,230,.09)'; ctx.beginPath(); ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy); ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R); ctx.stroke();
    // sweep
    var sweep = (performance.now() / 1000) % 6 / 6 * TAU;
    var g = ctx.createConicGradient ? ctx.createConicGradient(sweep, cx, cy) : null;
    if (g) { g.addColorStop(0, 'rgba(45,226,230,.18)'); g.addColorStop(0.12, 'rgba(45,226,230,0)'); g.addColorStop(1, 'rgba(45,226,230,0)'); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.fill(); }
    var b = ST.bounds; if (!b) return;
    var scale = Math.min(w * 0.78 / b.sx, h * 0.78 / b.sy) * 0.94;
    var ang = ST.angle * 0.55; var ca = Math.cos(ang), sa = Math.sin(ang);
    function proj(x, y){ var dx = (x - b.cx) * scale, dy = (y - b.cy) * scale; var rx = dx * ca - dy * sa, ry = dx * sa + dy * ca; var persp = 1; return [cx + rx, cy - ry]; }
    // golden
    if (ST.golden && ST.golden.points) {
      var gp = ST.golden.points; var stride = gp.length > 40000 ? 2 : 1;
      for (var i = 0; i < gp.length; i += stride) { var q = proj(gp[i][0], gp[i][1]); ctx.fillStyle = 'rgba(45,226,230,.17)'; ctx.fillRect(q[0], q[1], 1.2, 1.2); }
    }
    // all anomaly centers
    ST.samples.forEach(function(sid){ var arr = ST.anoms[sid] || []; arr.forEach(function(a){
      if (!a.center_cad_xy_mm) return; var q = proj(a.center_cad_xy_mm[0], a.center_cad_xy_mm[1]);
      var cid = a.candidate_id; var alpha = cid ? 0.72 : 0.5;
      ctx.fillStyle = cid ? ('rgba(255,180,84,' + alpha + ')') : ('rgba(255,122,69,' + alpha + ')');
      ctx.beginPath(); ctx.arc(q[0], q[1], cid ? 2 : 1.4, 0, TAU); ctx.fill();
    }); });
    // selected sample anomalies
    (ST.anoms[ST.focusSample] || []).forEach(function(a){ if (!a.center_cad_xy_mm) return; var q = proj(a.center_cad_xy_mm[0], a.center_cad_xy_mm[1]);
      var colr = a.candidate_id ? col(a.candidate_id) : '#ffb454';
      ctx.strokeStyle = colr; ctx.lineWidth = 1.6; ctx.beginPath(); ctx.arc(q[0], q[1], 7, 0, TAU); ctx.stroke(); ctx.fillStyle = colr; ctx.beginPath(); ctx.arc(q[0], q[1], 2, 0, TAU); ctx.fill();
    });
    // FAI points + coverage
    var f = fai(); var fp = f.points || []; var rad = f.coverage_radius_mm || 1.5;
    fp.forEach(function(p){ if (p.cad_x_mm == null) return; var q = proj(p.cad_x_mm, p.cad_y_mm); ctx.strokeStyle = 'rgba(255,93,115,.75)'; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.arc(q[0], q[1], 4.5, 0, TAU); ctx.stroke(); });
    if (fp.length) {
      var fc = fp[Math.floor(fp.length/2)]; var fq = proj(fc.cad_x_mm, fc.cad_y_mm);
      ctx.strokeStyle = 'rgba(255,93,115,.45)'; ctx.setLineDash([3,3]); ctx.beginPath(); ctx.arc(fq[0], fq[1], Math.max(9, rad * scale), 0, TAU); ctx.stroke(); ctx.setLineDash([]);
      ctx.font = '8px ui-monospace, Menlo, monospace'; ctx.fillStyle = 'rgba(255,150,165,.9)'; ctx.fillText('FAI3', fq[0] + 6, fq[1] - 6);
    }
    // candidates
    ST.cands.forEach(function(c){
      var ctr = c.geometry && c.geometry.center_cad_xy_mm; if (!ctr) return; var q = proj(ctr[0], ctr[1]);
      var active = c.id === ST.focusCand; var ccol = col(c.id); var pulse = 0.5 + 0.5 * Math.sin(performance.now() / 380 + (c.id === 'CAND-02' ? 1.8 : (c.id === 'CAND-03' ? 3.2 : 0)));
      ctx.strokeStyle = ccol; ctx.globalAlpha = active ? 0.95 : 0.5; ctx.lineWidth = active ? 2 : 1.2;
      ctx.beginPath(); ctx.arc(q[0], q[1], active ? 14 + pulse * 5 : 8, 0, TAU); ctx.stroke();
      ctx.fillStyle = ccol; ctx.beginPath(); ctx.arc(q[0], q[1], active ? 3.8 : 2.4, 0, TAU); ctx.fill(); ctx.globalAlpha = 1;
      ctx.font = '9px ui-monospace, Menlo, monospace'; ctx.fillStyle = ccol; ctx.fillText(c.id.replace('CAND-','C'), q[0] + 10, q[1] - 7);
    });
    // selected sample marker in HUD not needed
  }
  function mapLoop(){ ST.angle += 0.0012; drawMap(); ST.raf = requestAnimationFrame(mapLoop); }

  function init(){
    clock(); setInterval(clock, 1000);
    api('/api/state').then(function(st){
      ST.state = st; ST.A = st.analysis; ST.cands = (st.analysis.candidates || []).slice();
      var q = new URLSearchParams(location.search); var qc = q.get('candidate'); var qs = q.get('sample');
      ST.focusCand = ST.cands.some(function(c){ return c.id === qc; }) ? qc : (ST.cands[0] && ST.cands[0].id);
      ST.focusSample = ST.samples.includes(qs) ? qs : null;
      compute();
      if (!ST.focusSample) {
        var best = ST.cands.find(function(c){ return c.id === ST.focusCand; });
        var ex = ST.samples.find(function(sid){ return (ST.anoms[sid] || []).some(function(a){ return a.candidate_id === (best && best.id); }); });
        var maxS = ST.samples.slice().sort(function(a,b){ return (ST.per[b].total||0) - (ST.per[a].total||0); })[0];
        ST.focusSample = ex || maxS || ST.samples[0] || null;
      }
      renderKpis(); renderSupport(); renderMix(); renderBars(); renderMatrix(); renderQuant(); renderRank(); renderInsights(); renderReg(); renderFocus();
      $('dataset-pill').innerHTML = '<b>' + esc(st.dataset && st.dataset.name || st.analysis.dataset) + '</b> · ' + ST.samples.length + ' samples';
      $('map-focus').textContent = 'FOCUS ' + ST.focusCand + ' · ' + cLabel(activeCand());
      ST.mapCanvas = $('map'); ST.mapCtx = ST.mapCanvas.getContext('2d'); resizeMap(); window.addEventListener('resize', function(){ resizeMap(); renderReg(); });
      api('/api/golden').then(function(g){
        ST.golden = g; var flat = []; for (var i = 0; i < g.points.length; i++) flat.push(g.points[i][0], g.points[i][1], 0);
        ST.bounds = boundsOf(flat); ST.mapStarted = true; mapLoop();
      }).catch(function(e){ console.error(e); ST.bounds = {mnx:0,mny:0,mxx:1,mxy:1,cx:0,cy:0,sx:1,sy:1}; ST.mapStarted = true; mapLoop(); });
      renderReg();
    }).catch(function(e){ console.error(e); $('dataset-pill').textContent = 'LOAD FAILED'; });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
