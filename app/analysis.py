#!/usr/bin/env python3
"""Cloud FAI Scout analysis: register samples to golden, compute local residuals,
detect systematic defect zones not covered by the existing reference feature,
and propose candidate measurement items.

Inputs: data/golden/golden.ply, data/samples/*.ply,
data/existing_fai/REF-01.json, data/frame_transform.json.
"""
from __future__ import annotations
import json, math, time
from datetime import datetime, timezone
from pathlib import Path
import numpy as np
from scipy.spatial import cKDTree
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

BASE = Path(__file__).resolve().parent.parent
GOLDEN = BASE / 'data' / 'golden' / 'golden.ply'
SAMPLES = BASE / 'data' / 'samples'
EXISTING_PATH = BASE / 'data' / 'existing_fai' / 'REF-01.json'
FRAME_PATH = BASE / 'data' / 'frame_transform.json'
ANALYSIS_DIR = BASE / 'data' / 'analysis'

# Detection parameters (documented in the report / UI)
RESIDUAL_THRESHOLD_MM = 0.09       # point residual needed for support map
SUPPORT_THRESHOLD = 0.40           # fraction of samples per golden point
CLUSTER_RADIUS_MM = 0.80           # spatial connectivity for support clusters
OCCURRENCE_THRESHOLD_MM = 0.12     # per-sample peak residual for occurrence
MIN_SYSTEMATIC_POINTS = 15
SINGLE_SAMPLE_THRESHOLD_MM = 0.10  # per-sample anomaly mask
MIN_SINGLE_POINTS = 10
FAI_COVERAGE_RADIUS_MM = 1.5


def read_ply(path):
    path = Path(path)
    with open(path, encoding='utf-8') as f:
        for i, line in enumerate(f):
            if line.strip() == 'end_header':
                header_lines = i + 1
                break
        else:
            raise ValueError(f'PLY header missing: {path}')
    data = np.loadtxt(path, skiprows=header_lines)
    if data.ndim == 1:
        data = data[None, :]
    return data


def estimate_normals(points, k=24):
    tree = cKDTree(points)
    _, idx = tree.query(points, k=k)
    normals = np.zeros_like(points)
    centroid = points.mean(axis=0)
    for i in range(len(points)):
        nb = points[idx[i]]
        cov = np.cov((nb - nb.mean(axis=0)).T)
        _, vecs = np.linalg.eigh(cov)
        n = vecs[:, 0]
        n = n / max(np.linalg.norm(n), 1e-12)
        # orient outward from the cloud centroid (closed knob surface)
        if np.dot(n, nb.mean(axis=0) - centroid) < 0:
            n = -n
        normals[i] = n
    return normals


def _rigid(A, B):
    ca, cb = A.mean(0), B.mean(0)
    H = (A - ca).T @ (B - cb)
    U, _, Vt = np.linalg.svd(H)
    d = np.sign(np.linalg.det(Vt.T @ U.T))
    R = Vt.T @ np.diag([1, 1, d]) @ U.T
    return R, cb - R @ ca


def register_sample(golden, sample, rng, *, iters=500, inlier_mm=0.02, min_spread_mm=4.0):
    """Register sample -> golden.

    Primary path: topology-preserving corresponding-point RANSAC + inlier rigid fit
    (same scan/sampling program, same point count). Fallback: centroid-aligned ICP
    when point counts differ.
    """
    if len(sample) != len(golden):
        return _icp_fallback(golden, sample)
    n = len(sample)
    eval_idx = rng.choice(n, min(2500, n), replace=False)
    best = (-1, None, None)
    for _ in range(iters):
        ii = rng.choice(n, 3, replace=False)
        pts = sample[ii]
        spread = min(np.linalg.norm(pts[0] - pts[1]), np.linalg.norm(pts[0] - pts[2]), np.linalg.norm(pts[1] - pts[2]))
        if spread < min_spread_mm:
            continue
        R, t = _rigid(pts, golden[ii])
        rr = np.linalg.norm((R @ sample[eval_idx].T).T + t - golden[eval_idx], axis=1)
        score = int((rr < inlier_mm).sum())
        if score > best[0]:
            best = (score, R, t)
    if best[1] is None:
        return _icp_fallback(golden, sample)
    _, R, t = best
    for _ in range(6):
        rr = np.linalg.norm((R @ sample.T).T + t - golden, axis=1)
        mask = rr < inlier_mm
        if mask.sum() < 20:
            break
        R, t = _rigid(sample[mask], golden[mask])
    rr = np.linalg.norm((R @ sample.T).T + t - golden, axis=1)
    return R, t, int((rr < inlier_mm).sum())


def _icp_fallback(golden, sample, iters=30, trim=0.85, subset=6000):
    rng = np.random.default_rng(0)
    S = sample.copy()
    if len(S) > subset:
        S = S[rng.choice(len(S), subset, replace=False)]
    S = S - S.mean(0) + golden.mean(0)
    R = np.eye(3); t = np.zeros(3)
    tree = cKDTree(golden)
    for _ in range(iters):
        d, idx = tree.query(S)
        th = np.quantile(d, trim)
        m = d <= max(th, 0.3)
        R2, t2 = _rigid(S[m], golden[idx[m]])
        S = (S @ R2.T) + t2
        R, t = R2, t2
    return R, t, 0


def fit_residual_plane(golden, signed):
    """Remove residual global tilt/offset left by the rigid fit (robust plane)."""
    X = np.column_stack([np.ones(len(golden)), golden[:, 0], golden[:, 1], golden[:, 0] * golden[:, 1]])
    coef = np.linalg.lstsq(X, signed, rcond=None)[0]
    for _ in range(8):
        r = signed - X @ coef
        w = np.minimum(1.0, 0.03 / np.maximum(np.abs(r), 1e-9))
        coef = np.linalg.lstsq(X * w[:, None], signed * w, rcond=None)[0]
    return signed - X @ coef, coef


def _segment_distance(P, q):
    d = np.full(len(P), 1e9)
    for a, b in zip(q[:-1], q[1:]):
        ab = b - a
        t = np.clip(((P - a) @ ab) / (ab @ ab), 0, 1)
        d = np.minimum(d, np.linalg.norm(P - (a + t[:, None] * ab), axis=1))
    return d


def _component_centers(mask_idx, coords, radius):
    if len(mask_idx) < 2:
        return []
    tree = cKDTree(coords[mask_idx])
    pairs = tree.query_pairs(r=radius, output_type='ndarray')
    if len(pairs) == 0:
        return []
    rows = np.r_[pairs[:, 0], pairs[:, 1]]; cols = np.r_[pairs[:, 1], pairs[:, 0]]
    mat = coo_matrix((np.ones(len(rows)), (rows, cols)), shape=(len(mask_idx), len(mask_idx))).tocsr()
    n, labels = connected_components(mat, directed=False)
    out = []
    for c in range(n):
        local = np.where(labels == c)[0]
        out.append(mask_idx[local])
    return out


def _pick_five_points(golden, idx):
    """Pick center + 4 spread points for a proposed 5-point MSOP item."""
    if len(idx) == 0:
        return []
    center = golden[idx].mean(0)
    chosen = [int(idx[np.argmin(np.linalg.norm(golden[idx] - center, axis=1))])]
    remaining = [int(i) for i in idx if int(i) != chosen[0]]
    while remaining and len(chosen) < 5:
        best = max(remaining, key=lambda i: min(np.linalg.norm(golden[i] - golden[j]) for j in chosen))
        chosen.append(best); remaining.remove(best)
    return chosen


def build_candidate(cid, idx, res, golden, normals, existing_pts, frame, gold_meta, occurrence_samples=None):
    idx = np.asarray(idx)
    center = golden[idx].mean(0)
    signed = res[:, idx].mean(0)
    peak = np.abs(res[:, idx]).max(1)
    occurrence = int((peak > OCCURRENCE_THRESHOLD_MM).sum())
    support = occurrence / res.shape[0]
    mean_signed = float(res[:, idx].mean())
    max_abs = float(np.abs(res[:, idx]).max())
    fai_gap = float(_segment_distance(center[None, :], existing_pts)[0])
    existing_id = str((gold_meta or {}).get('id') or 'REF-01')
    y = float(center[1])
    if y > 3.5:
        region = '顶部'
    elif y > -0.5:
        region = '上侧'
    elif y > -5.0:
        region = '中部'
    else:
        region = '下侧'
    kind = '凸起' if mean_signed > 0 else '凹陷'
    label = f'{region}局部{kind}'
    kind_key = 'bump' if mean_signed > 0 else 'dent'
    points_idx = _pick_five_points(golden, idx)
    pts = []
    for pi, j in enumerate(points_idx):
        c = golden[j]
        pts.append({
            'point': f'P{pi+1}',
            'cad_x_mm': round(float(c[0]), 4), 'cad_y_mm': round(float(c[1]), 4), 'cad_z_mm': round(float(c[2]), 4),
        })
    tolerance = 0.10
    candidate = {
        'id': cid,
        'title': f'{existing_id} 未覆盖 · {label}',
        'label': label,
        'kind': kind_key,
        'geometry': {
            'center_cad_mm': [round(float(v), 3) for v in center],
            'center_cad_xy_mm': [round(float(center[0]), 3), round(float(center[2]), 3)],
            'point_count': int(len(idx)),
            'radius_mm': round(float(np.max(np.linalg.norm(golden[idx] - center, axis=1))), 3),
            'y_range_cad_mm': [round(float(golden[idx, 1].min()), 3), round(float(golden[idx, 1].max()), 3)],
            'z_range_cad_mm': [round(float(golden[idx, 2].min()), 3), round(float(golden[idx, 2].max()), 3)],
        },
        'statistics': {
            'occurrence': occurrence, 'total_samples': int(res.shape[0]), 'support': round(support, 4),
            'occurrence_samples': occurrence_samples or [],
            'mean_signed_residual_mm': round(mean_signed, 4), 'max_abs_residual_mm': round(max_abs, 4),
            'mean_peak_residual_mm': round(float(peak[peak > OCCURRENCE_THRESHOLD_MM].mean()), 4) if occurrence else 0.0,
            'detection_threshold_mm': OCCURRENCE_THRESHOLD_MM,
        },
        'coverage': {
            'nearest_existing_fai': existing_id, 'nearest_distance_mm': round(fai_gap, 3),
            'coverage_radius_mm': FAI_COVERAGE_RADIUS_MM,
            'covered': bool(fai_gap <= FAI_COVERAGE_RADIUS_MM),
            'note': f'{existing_id} 是旋钮顶面参考轮廓（示例基准）；本候选位于其覆盖半径外。',
        },
        'suggested_control': {
            'type': '局部轮廓度 / 局部高度差',
            'reference': 'golden sample surface',
            'nominal_mm': 0.0,
            'tolerance_mm': tolerance,
            'limits_mm': [-tolerance, tolerance],
            'measurement_method': '点云局部偏差筛选 + 三坐标/线激光 5 点轮廓复测',
            'sampling': '首件 + 抽检（频次待工程确认）',
            'note': 'AI 建议值，需工程确认；未写入正式 FAI / 控制计划。',
        },
        'suggested_msop': {
            'status': 'proposed_for_review',
            'proposed_id': cid,
            'feature': f'{region}局部{kind}（相对 golden）',
            'measurement_type': '5 点向量局部轮廓 / 高度',
            'datum': 'CAD 基准（待确认）',
            'program': 'VIEW',
            'method': 'Measure 5 vector points; local profile / height check',
            'points': pts,
            'frame_transform': frame.get('name'),
            'z_mapping_note': frame.get('z_mapping_note'),
            'note': '仅候选 MSOP 建议；点位为 CAD 坐标，Z 为 CAD 值。',
        },
        'rationale': f'在 {occurrence}/{res.shape[0]} 个 sample 中检测到相同位置的局部{kind}（峰值约 {max_abs:.2f} mm）；该位置距现有 {existing_id} {fai_gap:.2f} mm，已超出其覆盖半径，现有测量项无法覆盖。',
        'evidence': {
            'region_point_indices': [int(v) for v in idx[:1000]],
            'representative_points': pts,
        },
        'ai': {'mode': 'heuristic', 'model': None, 'status': 'local_rule', 'rationale': None},
    }
    return candidate


def analyze(base: Path = BASE, make_cache: bool = True, llm_config: dict | None = None):
    base = Path(base)
    golden_data = read_ply(base / 'data' / 'golden' / 'golden.ply')
    golden = golden_data[:, :3].astype(np.float64)
    colors = golden_data[:, 3:6].astype(np.int32) if golden_data.shape[1] >= 6 else np.full((len(golden), 3), 180)
    fai = json.loads((base / 'data' / 'existing_fai' / 'REF-01.json').read_text(encoding='utf-8'))
    frame = json.loads((base / 'data' / 'frame_transform.json').read_text(encoding='utf-8'))
    fai_pts = np.array([[p['cad_x_mm'], p['cad_y_mm'], p['cad_z_mm']] for p in fai['points']], dtype=float)
    index = json.loads((base / 'data' / 'samples' / 'index.json').read_text(encoding='utf-8'))
    ids = index.get('samples') or []
    normals = estimate_normals(golden)
    rng = np.random.default_rng(7)
    residual_rows = []
    registrations = []
    for sid in ids:
        sample_data = read_ply(base / 'data' / 'samples' / f'{sid}.ply')
        sample = sample_data[:, :3].astype(np.float64)
        R, t, inliers = register_sample(golden, sample, rng)
        registered = (R @ sample.T).T + t
        signed = ((registered - golden) * normals).sum(1)
        # Synthetic knob scans are registered in 3D; keep signed normal residuals
        # directly (a planar detrend in XY would absorb genuine local defects).
        local = signed
        residual_rows.append(local.astype(np.float32))
        registrations.append({
            'sample': sid, 'method': 'correspondence-RANSAC+inlier-rigid' if len(sample) == len(golden) else 'ICP-fallback',
            'rotation_matrix': R.tolist(), 'translation_mm': t.tolist(), 'inliers': int(inliers),
            'rmse_mm': round(float(np.sqrt(((registered - golden) ** 2).sum(1).mean())), 4),
            'inlier_rms_mm': round(float(np.sqrt((np.sort(np.linalg.norm(registered - golden, axis=1))[:max(1, len(golden)//2)] ** 2).mean())), 4),
        })
    res = np.array(residual_rows)
    support = (np.abs(res) > RESIDUAL_THRESHOLD_MM).mean(0)
    sel = np.where(support > SUPPORT_THRESHOLD)[0]
    components = _component_centers(sel, golden, CLUSTER_RADIUS_MM)
    components = [c for c in components if len(c) >= MIN_SYSTEMATIC_POINTS]
    # occurrence sets for each component
    comp_occ = []
    for idx in components:
        peak = np.abs(res[:, idx]).max(1)
        occ = set(int(i) for i in np.where(peak > OCCURRENCE_THRESHOLD_MM)[0])
        comp_occ.append(occ)
    # candidate order by support then amplitude
    order = sorted(range(len(components)), key=lambda i: (len(comp_occ[i]), float(np.abs(res[:, components[i]]).max())), reverse=True)
    candidates = []
    for n, i in enumerate(order, 1):
        if len(comp_occ[i]) < 1:
            continue
        c = build_candidate(f'CAND-{n:02d}', components[i], res, golden, normals, fai_pts, frame, {'fai': fai, 'id': fai.get('id', 'REF-01')}, [ids[j] for j in sorted(comp_occ[i])])
        c['evidence']['region_point_indices'] = [int(v) for v in components[i]]
        candidates.append(c)
    # per-sample anomaly clusters (systematic + single-sample)
    per_sample = {}
    cand_centers = np.array([c['geometry']['center_cad_mm'] for c in candidates]) if candidates else np.zeros((0, 3))
    for si, sid in enumerate(ids):
        idx = np.where(np.abs(res[si]) > SINGLE_SAMPLE_THRESHOLD_MM)[0]
        clusters = []
        for comp in _component_centers(idx, golden, 1.1):
            if len(comp) < MIN_SINGLE_POINTS:
                continue
            center = golden[comp].mean(0)
            cid = None
            if len(cand_centers):
                d = np.linalg.norm(cand_centers - center, axis=1)
                j = int(np.argmin(d))
                if d[j] <= 1.5 and si in comp_occ[order[j]]:
                    cid = candidates[j]['id']
            clusters.append({
                'center_cad_mm': [round(float(v), 3) for v in center],
                'center_cad_xy_mm': [round(float(center[0]), 3), round(float(center[2]), 3)],
                'point_count': int(len(comp)),
                'max_abs_residual_mm': round(float(np.abs(res[si, comp]).max()), 3),
                'mean_signed_residual_mm': round(float(res[si, comp].mean()), 3),
                'candidate_id': cid,
                'kind': 'systematic' if cid else 'single_sample',
            })
        per_sample[sid] = clusters
    analysis = {
        'schema': 'cloud-fai-scout-analysis-v1',
        'generated_at': datetime.now(timezone.utc).isoformat(),
        'dataset': index.get('dataset'),
        'coordinate_frame': index.get('coordinate_frame'),
        'golden': {'points': int(len(golden)), 'file': 'data/golden/golden.ply', 'bbox_cad_mm': {'x': [round(float(golden[:,0].min()),3), round(float(golden[:,0].max()),3)], 'y': [round(float(golden[:,1].min()),3), round(float(golden[:,1].max()),3)], 'z': [round(float(golden[:,2].min()),3), round(float(golden[:,2].max()),3)]}},
        'existing_fai': {'id': fai.get('id', 'REF-01'), 'feature': fai.get('feature'), 'method': fai.get('method'), 'points': fai['points'], 'coverage_radius_mm': FAI_COVERAGE_RADIUS_MM, 'frame_transform': frame},
        'samples': [{'id': sid, 'file': f'data/samples/{sid}.ply'} for sid in ids],
        'registration': {'method': 'correspondence-RANSAC+inlier-rigid', 'params': {'ransac_inlier_mm': 0.02, 'min_spread_mm': 4.0}, 'summary': {'mean_rmse_mm': round(float(np.mean([r['rmse_mm'] for r in registrations])), 4), 'mean_inliers': int(np.mean([r['inliers'] for r in registrations]))}, 'samples': registrations},
        'detection': {
            'params': {'residual_threshold_mm': RESIDUAL_THRESHOLD_MM, 'support_threshold': SUPPORT_THRESHOLD, 'cluster_radius_mm': CLUSTER_RADIUS_MM, 'occurrence_threshold_mm': OCCURRENCE_THRESHOLD_MM, 'single_sample_threshold_mm': SINGLE_SAMPLE_THRESHOLD_MM, 'min_systematic_points': MIN_SYSTEMATIC_POINTS, 'min_single_points': MIN_SINGLE_POINTS},
            'residual_quantiles_abs_mm': [round(float(v), 4) for v in np.quantile(np.abs(res), [0.5, 0.9, 0.95, 0.97, 0.99])],
            'max_support': round(float(support.max()), 3),
            'candidate_count': len(candidates),
        },
        'candidates': candidates,
        'per_sample_anomalies': per_sample,
        'summary': {
            'systematic_candidates': len(candidates),
            'systematic_support': [{'id': c['id'], 'label': c['label'], 'occurrence': c['statistics']['occurrence'], 'support': c['statistics']['support'], 'center': c['geometry']['center_cad_xy_mm']} for c in candidates],
            'single_sample_clusters': int(sum(1 for rows in per_sample.values() for row in rows if row['kind'] == 'single_sample')),
            'all_anomaly_clusters': int(sum(len(rows) for rows in per_sample.values())),
            'note': 'Candidate measurement items are AI/heuristic proposals for engineering review only; they are not approved FAI or executable MSOP.',
        },
    }
    if make_cache:
        ANALYSIS_DIR.mkdir(parents=True, exist_ok=True)
        (ANALYSIS_DIR / 'analysis.json').write_text(json.dumps(analysis, ensure_ascii=False, indent=2), encoding='utf-8')
        np.save(ANALYSIS_DIR / 'residuals.npy', res)
        np.save(ANALYSIS_DIR / 'golden_normals.npy', normals)
        np.save(ANALYSIS_DIR / 'golden_points.npy', golden)
    return analysis


if __name__ == '__main__':
    t0 = time.time()
    analysis = analyze()
    print('candidates', len(analysis['candidates']))
    for c in analysis['candidates']:
        print(c['id'], c['label'], c['statistics']['occurrence'], c['statistics']['total_samples'], c['statistics']['support'], c['geometry']['center_cad_xy_mm'], c['statistics']['mean_signed_residual_mm'])
    print('single sample clusters', analysis['summary']['single_sample_clusters'])
    print('registration', analysis['registration']['summary'])
    print('elapsed', round(time.time() - t0, 2))
