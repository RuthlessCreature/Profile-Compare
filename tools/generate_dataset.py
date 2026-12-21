#!/usr/bin/env python3
"""Generate a standalone synthetic point-cloud inspection dataset for a knob.

Golden: data/golden/golden.ply, sampled from data/source/knob.stl
(potentiometer knob STEP model).
Outputs: data/samples/sample01..sample100.ply, data/samples/index.json,
qa/ground_truth.json, qa/golden_normals.npy, data/existing_fai/REF-01.json,
data/dataset.json, data/frame_transform.json.
All data is synthetic / development-only; not measured data.
"""
from __future__ import annotations
import json, math, struct
from pathlib import Path
import numpy as np
from scipy.spatial import cKDTree

BASE = Path(__file__).resolve().parent.parent
STL = BASE / 'data' / 'source' / 'knob.stl'
GOLD = BASE / 'data' / 'golden' / 'golden.ply'
OUT_SAMPLES = BASE / 'data' / 'samples'
QA = BASE / 'qa'
N_SAMPLES = 100
N_GOLDEN = 30000
SEED = 20261221


def read_binary_stl(path):
    raw = Path(path).read_bytes()
    if raw[:5] == b'solid' and b'facet' in raw[:200]:
        raise ValueError('ASCII STL not supported; use binary STL')
    n = struct.unpack('<I', raw[80:84])[0]
    arr = np.frombuffer(raw[84:84 + n * 50], dtype=np.dtype([('n', '<3f4'), ('v', '<9f4'), ('attr', '<u2')]))
    facets = arr['v'].reshape(-1, 3, 3).astype(np.float64)
    normals = arr['n'].astype(np.float64)
    return facets, normals


def sample_mesh(facets, normals, n, rng):
    v0, v1, v2 = facets[:, 0], facets[:, 1], facets[:, 2]
    area = 0.5 * np.linalg.norm(np.cross(v1 - v0, v2 - v0), axis=1)
    prob = area / area.sum()
    idx = rng.choice(len(facets), size=n, p=prob)
    u = rng.random(n); w = rng.random(n)
    flip = u + w > 1.0
    u[flip] = 1.0 - u[flip]; w[flip] = 1.0 - w[flip]
    pts = v0[idx] + (v1[idx] - v0[idx]) * u[:, None] + (v2[idx] - v0[idx]) * w[:, None]
    nrm = normals[idx].copy()
    nrm /= np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-12)
    centroid = pts.mean(axis=0)
    # orient outward (the knob is a closed surface around its centroid)
    sign = np.sign(((pts - centroid) * nrm).sum(axis=1))
    sign[sign == 0] = 1.0
    nrm *= sign[:, None]
    return pts, nrm


def make_colors(pts, nrm):
    y = pts[:, 1]
    t = np.clip((y - y.min()) / max(1e-9, (y.max() - y.min())), 0, 1)
    base = np.stack([150 + 40 * t, 160 + 35 * t, 175 + 30 * t], axis=1)
    return np.clip(base, 0, 255).astype(np.int32)


def write_ply(path, points, colors, comment):
    path = Path(path); path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f:
        f.write('ply\nformat ascii 1.0\n')
        f.write(f'comment {comment}\n')
        f.write(f'element vertex {len(points)}\n')
        for p in ('x', 'y', 'z'):
            f.write(f'property float {p}\n')
        for p in ('red', 'green', 'blue'):
            f.write(f'property uchar {p}\n')
        f.write('end_header\n')
        for i in range(len(points)):
            x, y, z = points[i]
            r, g, b = colors[i]
            f.write(f'{x:.5f} {y:.5f} {z:.5f} {int(r)} {int(g)} {int(b)}\n')


def euler_xyz(rx, ry, rz):
    cx, sx = math.cos(rx), math.sin(rx); cy, sy = math.cos(ry), math.sin(ry); cz, sz = math.cos(rz), math.sin(rz)
    Rx = np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]])
    Ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])
    Rz = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]])
    return Rz @ Ry @ Rx


def seg_dist(P, q):
    d = np.full(len(P), 1e9)
    for a, b in zip(q[:-1], q[1:]):
        ab = b - a
        t = np.clip(((P - a) @ ab) / (ab @ ab), 0, 1)
        d = np.minimum(d, np.linalg.norm(P - (a + t[:, None] * ab), axis=1))
    return d


def nearest_point(P, target):
    d = np.linalg.norm(P - np.asarray(target, dtype=float), axis=1)
    return int(np.argmin(d))


def main():
    rng = np.random.default_rng(SEED)
    facets, facet_normals = read_binary_stl(STL)
    P, N = sample_mesh(facets, facet_normals, N_GOLDEN, rng)
    C = make_colors(P, N)
    write_ply(GOLD, P, C, 'synthetic golden point cloud sampled from potentiometer knob CAD mesh; development data only')
    np.save(QA / 'golden_normals.npy', N)
    print('golden points', len(P), 'bbox', P.min(0).round(3), P.max(0).round(3))

    # Existing reference feature: 5-point arc on the top rim (synthetic "already measured" baseline).
    ref_angles = [-24, -12, 0, 12, 24]
    ref_pts = []
    for i, a in enumerate(ref_angles):
        ang = math.radians(a)
        target = np.array([6.55 * math.cos(ang), 5.62, 6.55 * math.sin(ang)])
        j = nearest_point(P, target)
        ref_pts.append({'point': f'R{i+1}', 'cad_x_mm': round(float(P[j, 0]), 4), 'cad_y_mm': round(float(P[j, 1]), 4),
                        'cad_z_mm': round(float(P[j, 2]), 4), 'nx': round(float(N[j, 0]), 4), 'ny': round(float(N[j, 1]), 4),
                        'nz': round(float(N[j, 2]), 4)})
    ref_arr = np.array([[p['cad_x_mm'], p['cad_y_mm'], p['cad_z_mm']] for p in ref_pts])
    ref = {
        'id': 'REF-01',
        'feature': 'TOP RIM PROFILE (reference)',
        'method': '5-point arc on top rim',
        'gdt': 'PROFILE',
        'source': 'synthetic reference feature on the knob CAD mesh (development sample)',
        'program': 'VIEW',
        'coordinate_frame': 'CAD display frame',
        'coordinate_unit': 'mm',
        'points': ref_pts,
    }
    (BASE / 'data' / 'existing_fai' / 'REF-01.json').write_text(json.dumps(ref, ensure_ascii=False, indent=2), encoding='utf-8')

    # Systematic defect zones, defined on the knob surface in the golden CAD frame.
    zones = [
        {'id': 'SYS-A', 'label': '上部侧面局部凹陷', 'target_mm': [0.0, 1.5, 7.0], 'sigma_mm': 1.05, 'amplitude_mm': -0.20, 'samples': 56, 'kind': 'dent'},
        {'id': 'SYS-B', 'label': '中部侧面局部凸起', 'target_mm': [-6.1, -3.0, -3.5], 'sigma_mm': 1.10, 'amplitude_mm': 0.17, 'samples': 54, 'kind': 'bump'},
        {'id': 'SYS-C', 'label': '下部侧面局部凹陷', 'target_mm': [6.1, -6.0, -3.5], 'sigma_mm': 0.95, 'amplitude_mm': -0.22, 'samples': 50, 'kind': 'dent'},
    ]
    for z in zones:
        j = nearest_point(P, z['target_mm'])
        z['center_cad_mm'] = [round(float(v), 4) for v in P[j]]
        z['center_cad_xy_mm'] = [round(float(P[j, 0]), 4), round(float(P[j, 2]), 4)]
        z['fai_distance_mm'] = round(float(seg_dist(P[j][None, :], ref_arr)[0]), 3)
        z['nearby_golden_points'] = int((np.linalg.norm(P - P[j], axis=1) < 2.5 * z['sigma_mm']).sum())
        print(z)

    rng = np.random.default_rng(SEED + 1)
    ids = list(range(1, N_SAMPLES + 1))
    assigned = {z['id']: set() for z in zones}
    for z in zones:
        ids_for_zone = rng.choice(ids, size=z['samples'], replace=False)
        assigned[z['id']] = set(int(x) for x in ids_for_zone)
    tree = cKDTree(P)
    ref_dist = seg_dist(P, ref_arr)
    systematic_centers = np.array([z['center_cad_mm'] for z in zones])
    eligible = np.where((ref_dist > 3.4) & (np.linalg.norm(P - systematic_centers[0], axis=1) > 3.4)
                        & (np.linalg.norm(P - systematic_centers[1], axis=1) > 3.4)
                        & (np.linalg.norm(P - systematic_centers[2], axis=1) > 3.4))[0]
    ground = {
        'schema': 'cloud-fai-scout-ground-truth-v1',
        'golden': 'data/golden/golden.ply',
        'coordinate_frame': 'knob CAD display frame (mm)',
        'note': 'CAD-derived synthetic development cloud; ground truth is only for QA, not read by the app analysis.',
        'existing_fai': 'REF-01',
        'zones': zones,
        'samples': [],
    }
    for sid in ids:
        defects = []
        for z in zones:
            if sid in assigned[z['id']]:
                defects.append({'id': z['id'], 'kind': z['kind'], 'center_cad_mm': z['center_cad_mm'],
                                'center_cad_xy_mm': z['center_cad_xy_mm'], 'sigma_mm': z['sigma_mm'],
                                'amplitude_mm': z['amplitude_mm'], 'label': z['label']})
        n_unique = 1 if sid % 3 else 2
        used = []
        for _ in range(n_unique):
            for attempt in range(300):
                j = int(rng.choice(eligible))
                c = P[j]
                if used and min(np.linalg.norm(c - u) for u in used) < 3.0:
                    continue
                if len(tree.query_ball_point(c, 2.0)) < 120:
                    continue
                used.append(c)
                break
            else:
                c = P[int(rng.choice(eligible))]
                used.append(c)
            sigma = float(rng.uniform(0.90, 1.30))
            amp = float(rng.choice([-1, 1]) * rng.uniform(0.13, 0.22))
            defects.append({'id': f'UNI-{sid}-{len(used)}', 'kind': 'bump' if amp > 0 else 'dent',
                            'center_cad_mm': [round(float(v), 4) for v in c],
                            'center_cad_xy_mm': [round(float(c[0]), 4), round(float(c[2]), 4)],
                            'sigma_mm': sigma, 'amplitude_mm': amp, 'label': '单件局部异常'})
        Pd = P.copy()
        for d in defects:
            c = np.array(d['center_cad_mm']); sigma = d['sigma_mm']; amp = d['amplitude_mm']
            d2 = np.sum((P - c) ** 2, axis=1)
            w = np.exp(-d2 / (2 * sigma * sigma)); w[d2 > (3.4 * sigma) ** 2] = 0
            Pd = Pd + N * (amp * w)[:, None]
        rx = math.radians(float(rng.uniform(-0.6, 0.6)))
        ry = math.radians(float(rng.uniform(-0.6, 0.6)))
        rz = math.radians(float(rng.uniform(-0.6, 0.6)))
        R = euler_xyz(rx, ry, rz)
        t = np.array([rng.uniform(-0.20, 0.20), rng.uniform(-0.20, 0.20), rng.uniform(-0.20, 0.20)])
        Ps = (R @ Pd.T).T + t + rng.normal(0, 0.0035, Pd.shape)
        write_ply(OUT_SAMPLES / f'sample{sid:03d}.ply', Ps, C,
                  f'Cloud FAI Scout sample{sid:03d}; synthetic pose + defects; development data only')
        ground['samples'].append({
            'id': f'sample{sid:03d}', 'file': f'data/samples/sample{sid:03d}.ply',
            'rotation_matrix': R.tolist(), 'translation_mm': t.tolist(),
            'euler_deg': [math.degrees(rx), math.degrees(ry), math.degrees(rz)],
            'defects': defects,
        })
        if sid in (1, 2, 3, 10, 50, 100):
            print('wrote', f'sample{sid:03d}', 'defects', len(defects), [d['id'] for d in defects])

    index = {'dataset': 'knob-cloud-sample-set', 'golden': 'data/golden/golden.ply',
             'samples': [f'sample{i:03d}' for i in ids], 'count': len(ids),
             'coordinate_frame': ground['coordinate_frame'], 'existing_fai': ['REF-01']}
    (OUT_SAMPLES / 'index.json').write_text(json.dumps(index, ensure_ascii=False, indent=2), encoding='utf-8')
    dataset = {
        'name': 'Potentiometer Knob Synthetic Cloud Set',
        'golden': 'data/golden/golden.ply',
        'existing_fai': 'data/existing_fai/REF-01.json',
        'sample_count': len(ids),
        'coordinate_frame': ground['coordinate_frame'],
        'source': 'synthetic point cloud sampled from a potentiometer knob STEP model; poses and defects are synthetic; development-only data',
        'source_model': 'data/source/knob.stp',
        'created_for': 'Cloud FAI Scout standalone demo',
    }
    (BASE / 'data' / 'dataset.json').write_text(json.dumps(dataset, ensure_ascii=False, indent=2), encoding='utf-8')
    frame = {
        'name': 'CAD display frame (identity)',
        'systems': ['CAD'],
        'x_sign': 1, 'y_sign': 1, 'x_offset_mm': 0, 'y_offset_mm': 0,
        'z_mapping': None,
        'z_mapping_note': 'Synthetic golden and samples share the CAD display frame; no source-to-CAD transform is applied.',
        'calibration_basis': 'Dataset generated directly from the CAD mesh; this is development data, not a metrology calibration.',
    }
    (BASE / 'data' / 'frame_transform.json').write_text(json.dumps(frame, ensure_ascii=False, indent=2), encoding='utf-8')
    (QA / 'ground_truth.json').write_text(json.dumps(ground, ensure_ascii=False, indent=2), encoding='utf-8')
    print('zones', {z['id']: z['samples'] for z in zones})
    print('unique total', sum(len([d for d in s['defects'] if d['id'].startswith('UNI')]) for s in ground['samples']))
    print('done')


if __name__ == '__main__':
    main()
