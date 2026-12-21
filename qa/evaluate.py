#!/usr/bin/env python3
"""QA evaluation for Cloud FAI Scout against the hidden ground truth."""
from __future__ import annotations
import json, math
from pathlib import Path
import numpy as np

BASE = Path(__file__).resolve().parent.parent
analysis = json.loads((BASE/'data/analysis/analysis.json').read_text(encoding='utf-8'))
gt = json.loads((BASE/'qa/ground_truth.json').read_text(encoding='utf-8'))

def angle_deg(Ra, Rb):
    v = (np.trace(np.array(Ra).T @ np.array(Rb)) - 1.0) / 2.0
    return math.degrees(math.acos(max(-1.0, min(1.0, v))))

reg_rows = []
for row in analysis['registration']['samples']:
    g = next(x for x in gt['samples'] if x['id'] == row['sample'])
    R_est = np.array(row['rotation_matrix']); t_est = np.array(row['translation_mm'])
    R_true = np.array(g['rotation_matrix']); t_true = np.array(g['translation_mm'])
    R_inv = R_est.T; t_inv = -R_est.T @ t_est
    reg_rows.append({'sample': row['sample'],
                     'angle_error_deg': round(angle_deg(R_inv, R_true), 4),
                     'translation_error_mm': round(float(np.linalg.norm(t_inv - t_true)), 4),
                     'rmse_mm': row['rmse_mm'], 'inliers': row['inliers']})

# match candidates to systematic ground truth
matches = []
for z in gt['zones']:
    gc = np.array(z['center_cad_mm'])
    best = min(analysis['candidates'], key=lambda c: float(np.linalg.norm(np.array(c['geometry']['center_cad_mm']) - gc)))
    d = float(np.linalg.norm(np.array(best['geometry']['center_cad_mm']) - gc))
    matches.append({'ground_truth': z['id'], 'label': z['label'], 'gt_occurrence': z['samples'],
                    'candidate': best['id'], 'candidate_label': best['label'],
                    'candidate_occurrence': best['statistics']['occurrence'],
                    'center_error_mm': round(d, 3), 'support_error': best['statistics']['occurrence'] - z['samples']})
# unique per-sample recall: per-sample clusters not labelled systematic; evaluate against GT unique centers
unique_total = 0; unique_hit = 0
for row in gt['samples']:
    sid = row['id']
    found = analysis['per_sample_anomalies'].get(sid, [])
    for d in row['defects']:
        if not d['id'].startswith('UNI'):
            continue
        unique_total += 1
        c = np.array(d['center_cad_mm'])
        hit = any(np.linalg.norm(np.array(f.get('center_cad_mm') or [f['center_cad_xy_mm'][0], 0.0, f['center_cad_xy_mm'][1]]) - c) < 1.8 for f in found if f['kind'] == 'single_sample')
        unique_hit += int(hit)

reg_angles = np.array([r['angle_error_deg'] for r in reg_rows])
reg_trans = np.array([r['translation_error_mm'] for r in reg_rows])
eval_out = {
    'schema': 'cloud-fai-scout-qa-v1',
    'registration': {'samples': len(reg_rows), 'mean_angle_error_deg': round(float(reg_angles.mean()), 4),
                     'max_angle_error_deg': round(float(reg_angles.max()), 4),
                     'mean_translation_error_mm': round(float(reg_trans.mean()), 4),
                     'max_translation_error_mm': round(float(reg_trans.max()), 4)},
    'systematic_detection': {'ground_truth_zones': len(gt['zones']), 'candidates': len(analysis['candidates']),
                             'matched': len(matches), 'matches': matches},
    'unique_detection': {'ground_truth_unique_defects': unique_total, 'recalled_single_sample_detections': unique_hit,
                         'recall': round(unique_hit / unique_total, 3) if unique_total else None,
                         'note': 'single-sample anomalies overlapping systematic zones are intentionally absorbed into the systematic candidate.'},
    'candidate_count': len(analysis['candidates']),
    'false_systematic_candidates': len(analysis['candidates']) - len(gt['zones']),
}
eval_out['pass'] = bool(
    eval_out['systematic_detection']['matched'] == len(gt['zones']) and
    eval_out['false_systematic_candidates'] == 0 and
    all(m['center_error_mm'] < 1.0 and abs(m['support_error']) <= 5 for m in matches) and
    eval_out['registration']['mean_angle_error_deg'] < 0.15 and
    eval_out['registration']['mean_translation_error_mm'] < 0.10
)
(BASE/'qa/evaluation.json').write_text(json.dumps(eval_out, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps(eval_out, ensure_ascii=False, indent=2))
