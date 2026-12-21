#!/usr/bin/env python3
"""Generate a standalone 50-sample synthetic point-cloud inspection dataset.

Golden sample: data/golden/golden.ply (613-13599 FAI3 CAD-frame crop).
Outputs: data/samples/sample01..sample50.ply, qa/ground_truth.json, qa/golden_normals.npy.
"""
from __future__ import annotations
import json, math
from pathlib import Path
import numpy as np
from scipy.spatial import cKDTree

BASE = Path(__file__).resolve().parent.parent
GOLD = BASE / 'data' / 'golden' / 'golden.ply'
OUT_SAMPLES = BASE / 'data' / 'samples'
QA = BASE / 'qa'
OUT_SAMPLES.mkdir(parents=True, exist_ok=True)
QA.mkdir(parents=True, exist_ok=True)

def read_ply(path):
    with open(path, encoding='utf-8') as f:
        header = []
        for line in f:
            header.append(line)
            if line.strip() == 'end_header':
                break
    data = np.loadtxt(path, skiprows=len(header))
    return data, len(header)

def write_ply(path, points, colors, comment):
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f:
        f.write('ply\nformat ascii 1.0\n')
        f.write(f'comment {comment}\n')
        f.write(f'element vertex {len(points)}\n')
        for p in ('x','y','z'): f.write(f'property float {p}\n')
        for p in ('red','green','blue'): f.write(f'property uchar {p}\n')
        f.write('end_header\n')
        for i in range(len(points)):
            x,y,z = points[i]
            r,g,b = colors[i]
            f.write(f'{x:.5f} {y:.5f} {z:.5f} {int(r)} {int(g)} {int(b)}\n')

def estimate_normals(points, k=24):
    tree = cKDTree(points)
    _, idx = tree.query(points, k=k)
    normals = np.zeros_like(points)
    for i in range(len(points)):
        nb = points[idx[i]]
        cov = np.cov((nb - nb.mean(axis=0)).T)
        vals, vecs = np.linalg.eigh(cov)
        n = vecs[:, 0]
        n = n / max(np.linalg.norm(n), 1e-12)
        if n[2] < 0: n = -n
        normals[i] = n
    return normals

def euler_xyz(rx, ry, rz):
    cx,sx = math.cos(rx), math.sin(rx); cy,sy = math.cos(ry), math.sin(ry); cz,sz = math.cos(rz), math.sin(rz)
    Rx = np.array([[1,0,0],[0,cx,-sx],[0,sx,cx]])
    Ry = np.array([[cy,0,sy],[0,1,0],[-sy,0,cy]])
    Rz = np.array([[cz,-sz,0],[sz,cz,0],[0,0,1]])
    return Rz @ Ry @ Rx

def seg_dist_xy(P, q):
    d = np.full(len(P), 1e9)
    for a,b in zip(q[:-1], q[1:]):
        ab = b - a
        t = np.clip(((P - a) @ ab) / (ab @ ab), 0, 1)
        d = np.minimum(d, np.linalg.norm(P - (a + t[:,None] * ab), axis=1))
    return d

def main():
    arr, header_len = read_ply(GOLD)
    P = arr[:, :3].astype(np.float64)
    C = arr[:, 3:6].astype(np.int32)
    fai = json.loads((BASE / 'data' / 'existing_fai' / 'FAI3.json').read_text(encoding='utf-8'))
    fai_pts = np.array([[r['cad_x_mm'], r['cad_y_mm']] for r in fai['points']], dtype=float)
    fai_dist = seg_dist_xy(P[:, :2], fai_pts)
    print('golden points', len(P), 'fai distance min/median/max', fai_dist.min(), np.median(fai_dist), fai_dist.max())
    normals = estimate_normals(P)
    np.save(QA / 'golden_normals.npy', normals)

    # Systematic FAI3-uncovered defect zones, defined in golden CAD XY.
    zones = [
        {'id': 'SYS-A', 'label': '上侧局部凹陷', 'center_xy': [25.36, -53.60], 'sigma_mm': 1.05, 'amplitude_mm': -0.20, 'samples': 28, 'kind': 'dent'},
        {'id': 'SYS-B', 'label': '左侧局部凸起', 'center_xy': [23.51, -56.03], 'sigma_mm': 1.10, 'amplitude_mm': 0.17, 'samples': 27, 'kind': 'bump'},
        {'id': 'SYS-C', 'label': '左下局部凹陷', 'center_xy': [24.20, -59.93], 'sigma_mm': 0.95, 'amplitude_mm': -0.22, 'samples': 25, 'kind': 'dent'},
    ]
    for z in zones:
        c = np.array(z['center_xy']); z['fai_distance_mm'] = float(seg_dist_xy(c[None,:], fai_pts)[0])
        z['nearby_golden_points'] = int(((P[:,0]-c[0])**2 + (P[:,1]-c[1])**2 < (2.5*z['sigma_mm'])**2).sum())
        print(z)

    rng = np.random.default_rng(20261215)
    ids = list(range(1, 51))
    # assign systematic defects
    assigned = {z['id']: set() for z in zones}
    for z in zones:
        idx = rng.choice(ids, size=z['samples'], replace=False)
        assigned[z['id']] = set(int(x) for x in idx)
    eligible_unique = np.where((fai_dist > 3.4) & (P[:, 2] > 1.6))[0]
    density_tree = cKDTree(P[:, :2])
    systematic_centers = np.array([z['center_xy'] for z in zones])
    ground = {'schema':'cloud-fai-scout-ground-truth-v1','golden':'data/golden/golden.ply','coordinate_frame':'613-13599 CAD display frame (mm)','note':'CAD-derived fake development cloud; ground truth is only for QA, not read by the app analysis.','zones':zones,'samples':[]}
    for sid in ids:
        defects = []
        for z in zones:
            if sid in assigned[z['id']]:
                defects.append({'id':z['id'],'kind':z['kind'],'center_xy':z['center_xy'],'sigma_mm':z['sigma_mm'],'amplitude_mm':z['amplitude_mm'],'label':z['label']})
        # unique defects: 1 or 2 per sample, different each time
        n_unique = 1 if sid % 3 else 2
        used = []
        for _ in range(n_unique):
            for attempt in range(200):
                idx = int(rng.choice(eligible_unique))
                c = P[idx, :2]
                if np.min(np.linalg.norm(systematic_centers - c, axis=1)) < 3.4:
                    continue
                if used and np.min(np.linalg.norm(np.array(used) - c, axis=1)) < 3.0:
                    continue
                if len(density_tree.query_ball_point(c, 2.0)) < 250:
                    continue
                used.append(c); break
            else:
                c = P[int(rng.choice(eligible_unique)), :2]
            sigma = float(rng.uniform(0.90, 1.30))
            amp = float(rng.choice([-1,1]) * rng.uniform(0.13, 0.22))
            defects.append({'id':f'UNI-{sid}-{len(used)}','kind':'bump' if amp > 0 else 'dent','center_xy':[float(c[0]),float(c[1])],'sigma_mm':sigma,'amplitude_mm':amp,'label':'单件局部异常'})
        # apply defects in golden frame
        Pd = P.copy()
        for d in defects:
            c = np.array(d['center_xy']); sigma = d['sigma_mm']; amp = d['amplitude_mm']
            d2 = ((P[:,0]-c[0])**2 + (P[:,1]-c[1])**2)
            w = np.exp(-d2/(2*sigma*sigma)); w[d2 > (3.4*sigma)**2] = 0
            Pd = Pd + normals * (amp * w)[:, None]
        # rigid fixture pose: small tilt + offset
        rx = math.radians(float(rng.uniform(-0.7, 0.7)))
        ry = math.radians(float(rng.uniform(-0.7, 0.7)))
        rz = math.radians(float(rng.uniform(-0.4, 0.4)))
        R = euler_xyz(rx, ry, rz)
        t = np.array([rng.uniform(-0.22,0.22), rng.uniform(-0.22,0.22), rng.uniform(-0.10,0.10)])
        Ps = (R @ Pd.T).T + t
        # measurement noise
        Ps = Ps + rng.normal(0, 0.0035, Ps.shape)
        out = OUT_SAMPLES / f'sample{sid:02d}.ply'
        write_ply(out, Ps, C, f'Cloud FAI Scout sample{sid:02d}; synthetic fixture pose + subtle defects; not measured data')
        ground['samples'].append({'id':f'sample{sid:02d}','file':f'data/samples/sample{sid:02d}.ply','rotation_matrix':R.tolist(),'translation_mm':t.tolist(),'euler_deg':[math.degrees(rx),math.degrees(ry),math.degrees(rz)],'defects':defects})
        if sid in (1, 10, 25, 50):
            print('wrote', out.name, 'defects', len(defects), [d['id'] for d in defects], 'tilt', [round(math.degrees(v),2) for v in (rx,ry,rz)], 't', np.round(t,3))
    index = {'dataset':'cloud-fai-scout-613-13599-fai3','golden':'data/golden/golden.ply','samples':[f'sample{i:02d}' for i in ids],'count':len(ids),'coordinate_frame':ground['coordinate_frame'],'existing_fai':['FAI3']}
    (OUT_SAMPLES / 'index.json').write_text(json.dumps(index, ensure_ascii=False, indent=2), encoding='utf-8')
    (BASE / 'data' / 'dataset.json').write_text(json.dumps({'name':'613-13599 FAI3 Cloud Sample Set','golden':'data/golden/golden.ply','existing_fai':'data/existing_fai/FAI3.json','sample_count':len(ids),'coordinate_frame':ground['coordinate_frame'],'source':'CAD-derived fake development cloud, synthetic fixture poses and defects','created_for':'Cloud FAI Scout standalone demo'}, ensure_ascii=False, indent=2), encoding='utf-8')
    (QA / 'ground_truth.json').write_text(json.dumps(ground, ensure_ascii=False, indent=2), encoding='utf-8')
    print('zones', {z['id']: z['samples'] for z in zones})
    print('unique total', sum(len([d for d in s['defects'] if d['id'].startswith('UNI')]) for s in ground['samples']))
    print('done')

if __name__ == '__main__':
    main()
