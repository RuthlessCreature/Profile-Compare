#!/usr/bin/env python3
"""Cloud FAI Scout local API server."""
from __future__ import annotations
import io, json, shutil, time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from . import analysis as analysis_mod
from . import llm as llm_mod

BASE = Path(__file__).resolve().parent.parent
WEB = BASE / 'web'
DATA = BASE / 'data'
ANALYSIS = DATA / 'analysis'
APP_INFO = {'name': 'Cloud FAI Scout', 'version': '0.1.0', 'tagline': '点云偏差 → 候选测量项（独立 Mac App）'}


def _cache():
    p = ANALYSIS / 'analysis.json'
    if not p.is_file():
        analysis_mod.analyze(BASE)
    return json.loads(p.read_text(encoding='utf-8'))


def _public_llm(cfg):
    return {k: ('' if k == 'api_key' else v) for k, v in cfg.items()} | {'api_key_set': bool(cfg.get('api_key'))}


def _state():
    a = _cache()
    settings = llm_mod.load_settings()
    status = llm_mod.probe(settings['llm'], timeout=1.2)
    return {
        'app': APP_INFO,
        'dataset': json.loads((DATA / 'dataset.json').read_text(encoding='utf-8')) if (DATA / 'dataset.json').is_file() else {},
        'analysis': a,
        'llm_config': _public_llm(settings['llm']),
        'llm_status': status,
        'capabilities': {'upload': True, 'native_mac_app': True, 'independent_of_taokan': True},
    }


def _markdown_report():
    a = _cache()
    lines = []
    lines.append('# Cloud FAI Scout — 点云偏差候选测量项报告')
    lines.append('')
    lines.append(f'- 生成时间：{datetime.now(timezone.utc).isoformat()}')
    lines.append(f'- 数据集：{a.get("dataset")}')
    lines.append(f'- 坐标系：{a.get("coordinate_frame")}')
    lines.append('- 声明：本报告是 AI/规则候选建议，不是已批准 FAI，不是可执行 MSOP，不是测量结果。')
    lines.append('')
    lines.append('## 现有参考')
    fai = a.get('existing_fai') or {}
    lines.append(f'- {fai.get("id")}：{fai.get("feature")}；{fai.get("method")}；覆盖半径 {fai.get("coverage_radius_mm")} mm')
    lines.append('')
    lines.append('## 数据统计')
    lines.append(f'- 样本数：{len(a.get("samples", []))}')
    lines.append(f'- Golden 点数：{a.get("golden", {}).get("points")}')
    lines.append(f'- 配准：{a.get("registration", {}).get("summary")}')
    lines.append(f'- 检测参数：{a.get("detection", {}).get("params")}')
    lines.append('')
    lines.append('## 候选测量项')
    for c in a.get('candidates', []):
        st = c['statistics']; cov = c['coverage']; ctrl = c['suggested_control']; ms = c['suggested_msop']
        lines.append(f'### {c["id"]} · {c["label"]}')
        lines.append(f'- 出现率：{st["occurrence"]}/{st["total_samples"]}（{st["support"]*100:.0f}%）；平均有符号残差 {st["mean_signed_residual_mm"]} mm；峰值 {st["max_abs_residual_mm"]} mm')
        lines.append(f'- 位置：CAD XY {c["geometry"]["center_cad_xy_mm"]}；z {c["geometry"]["z_range_cad_mm"]}')
        lines.append(f'- 现有参考 覆盖：{cov["nearest_existing_fai"]} 最近距离 {cov["nearest_distance_mm"]} mm，covered={cov["covered"]}')
        lines.append(f'- 建议管控：{ctrl["type"]}，参考 {ctrl["reference"]}，名义 {ctrl["nominal_mm"]} mm，建议公差 ±{ctrl["tolerance_mm"]} mm（{ctrl["note"]}）')
        lines.append(f'- 建议测量方法：{ctrl["measurement_method"]}')
        lines.append(f'- 建议 MSOP：{ms.get("proposed_id")} / {ms.get("feature")} / {ms.get("method")} / {ms.get("datum")}')
        lines.append(f'- 理由：{c.get("rationale")}')
        ai = c.get('ai') or {}
        lines.append(f'- AI 模式：{ai.get("mode")} / {ai.get("model")} / {ai.get("status")}')
        lines.append('')
    lines.append('## 单件异常')
    lines.append(f'- 单件异常簇：{a.get("summary", {}).get("single_sample_clusters")}；所有异常簇：{a.get("summary", {}).get("all_anomaly_clusters")}')
    lines.append('- 注：单件异常中与系统候选区域重叠的部分会归入候选，不单独作为候选测量项。')
    lines.append('')
    lines.append('## 结论')
    lines.append('仅建议将上述候选提交工程评审；批准前不得写入正式 FAI、图纸、控制计划或 Venus XML。')
    return '\n'.join(lines) + '\n'


def create_app():
    app = FastAPI(title='Cloud FAI Scout', version=APP_INFO['version'])

    @app.get('/healthz')
    def healthz():
        return {'ok': True, 'app': APP_INFO['name']}

    @app.get('/api/state')
    def state():
        return _state()

    @app.get('/api/golden')
    def golden():
        pts = np.load(ANALYSIS / 'golden_points.npy')
        data = analysis_mod.read_ply(DATA / 'golden' / 'golden.ply')
        colors = data[:, 3:6] if data.shape[1] >= 6 else np.full((len(pts), 3), 180)
        return {'points': [[round(float(v), 4) for v in row] for row in pts],
                'colors': [[int(v) for v in row] for row in colors],
                'point_count': int(len(pts))}

    @app.get('/api/sample/{sid}')
    def sample(sid: str):
        a = _cache()
        row = next((r for r in a['samples'] if r['id'] == sid), None)
        if not row:
            raise HTTPException(404, 'sample not found')
        reg = next((r for r in a['registration']['samples'] if r['sample'] == sid), None)
        if not reg:
            raise HTTPException(404, 'registration not found')
        data = analysis_mod.read_ply(DATA / 'samples' / f'{sid}.ply')
        pts = data[:, :3].astype(np.float64)
        R = np.array(reg['rotation_matrix']); t = np.array(reg['translation_mm'])
        registered = (R @ pts.T).T + t
        residuals = np.load(ANALYSIS / 'residuals.npy')
        idx = a['samples'].index(row)
        res = residuals[idx]
        return {
            'id': sid,
            'points': [[round(float(v), 4) for v in p] for p in registered],
            'residual': [round(float(v), 4) for v in res],
            'registration': reg,
            'anomalies': a.get('per_sample_anomalies', {}).get(sid, []),
            'metrics': {'max_abs_residual_mm': round(float(np.abs(res).max()), 4), 'rms_residual_mm': round(float(np.sqrt((res * res).mean())), 4)},
        }

    @app.get('/api/candidate/{cid}')
    def candidate(cid: str):
        a = _cache()
        c = next((x for x in a['candidates'] if x['id'] == cid), None)
        if not c:
            raise HTTPException(404, 'candidate not found')
        return c

    @app.post('/api/recompute')
    def recompute():
        started = time.time()
        analysis_mod.analyze(BASE)
        return {'ok': True, 'seconds': round(time.time() - started, 2), 'state': _state()}

    @app.post('/api/settings')
    def save_settings(payload: dict):
        settings = llm_mod.load_settings()
        incoming = payload.get('llm') or {}
        for k, v in incoming.items():
            if k == 'api_key' and (v is None or v == ''):
                continue
            settings['llm'][k] = v
        llm_mod.save_settings(settings)
        return {'ok': True, 'llm_config': _public_llm(settings['llm']), 'llm_status': llm_mod.probe(settings['llm'])}

    @app.post('/api/llm/test')
    def llm_test(payload: dict | None = None):
        settings = llm_mod.load_settings()
        cfg = dict(settings['llm'])
        if payload and isinstance(payload.get('llm'), dict):
            for k, v in payload['llm'].items():
                if k == 'api_key' and not v:
                    continue
                cfg[k] = v
        return {'llm_status': llm_mod.probe(cfg, timeout=3.0), 'llm_config': _public_llm(cfg)}

    @app.post('/api/llm/propose')
    def llm_propose(payload: dict):
        cid = str(payload.get('candidate_id') or '')
        a = _cache()
        c = next((x for x in a['candidates'] if x['id'] == cid), None)
        if not c:
            raise HTTPException(404, 'candidate not found')
        settings = llm_mod.load_settings()
        proposal, error = llm_mod.propose_candidate(c, a.get('existing_fai') or {}, settings['llm'])
        if error or not proposal:
            c.setdefault('ai', {})
            c['ai'].update({'mode': 'local_rule', 'model': settings['llm'].get('model'), 'status': 'fallback', 'warning': error or 'Strata 未返回可用结果', 'rationale': None})
            (ANALYSIS / 'analysis.json').write_text(json.dumps(a, ensure_ascii=False, indent=2), encoding='utf-8')
            return {'ok': False, 'used_fallback': True, 'warning': error or 'Strata 未返回可用结果', 'candidate': c}
        # merge only reviewable suggestion fields; never mark approved
        if isinstance(proposal.get('title'), str) and proposal['title'].strip():
            c['title'] = proposal['title'].strip()[:80]
        if isinstance(proposal.get('rationale'), str) and proposal['rationale'].strip():
            c['rationale'] = proposal['rationale'].strip()
        ctrl = proposal.get('suggested_control') if isinstance(proposal.get('suggested_control'), dict) else {}
        for key in ('type', 'measurement_method', 'sampling', 'note'):
            if isinstance(ctrl.get(key), str) and ctrl[key].strip():
                c['suggested_control'][key] = ctrl[key].strip()
        if isinstance(ctrl.get('tolerance_mm'), (int, float)):
            c['suggested_control']['tolerance_mm'] = float(ctrl['tolerance_mm'])
            c['suggested_control']['limits_mm'] = [-float(ctrl['tolerance_mm']), float(ctrl['tolerance_mm'])]
        c['suggested_control']['note'] = str(c['suggested_control'].get('note') or '') + '（Strata 建议；需工程确认）'
        ms = proposal.get('suggested_msop') if isinstance(proposal.get('suggested_msop'), dict) else {}
        for key in ('feature', 'measurement_type', 'datum', 'method', 'note'):
            if isinstance(ms.get(key), str) and ms[key].strip():
                c['suggested_msop'][key] = ms[key].strip()
        c['ai'] = {
            'mode': 'strata', 'model': settings['llm'].get('model'), 'backend': settings['llm'].get('backend'),
            'status': 'ok', 'proposal': proposal,
            'confidence': proposal.get('confidence'), 'risk': proposal.get('risk'),
            'requires_engineering_confirmation': True,
        }
        (ANALYSIS / 'analysis.json').write_text(json.dumps(a, ensure_ascii=False, indent=2), encoding='utf-8')
        return {'ok': True, 'used_fallback': False, 'candidate': c}

    @app.get('/api/export/report')
    def export_report(format: str = 'md'):
        if format == 'json':
            payload = json.dumps(_cache(), ensure_ascii=False, indent=2)
            return Response(payload, media_type='application/json', headers={'Content-Disposition': 'attachment; filename="cloud-fai-scout-report.json"'})
        payload = _markdown_report()
        return Response(payload, media_type='text/markdown; charset=utf-8', headers={'Content-Disposition': 'attachment; filename="cloud-fai-scout-report.md"'})

    @app.post('/api/upload/golden')
    async def upload_golden(file: UploadFile = File(...)):
        raw = await file.read()
        if not raw.startswith(b'ply'):
            raise HTTPException(400, 'golden 必须是 PLY 文件')
        (DATA / 'golden' / 'golden.ply').write_bytes(raw)
        return {'ok': True, 'message': 'golden 已替换；请重新分析，并确认样本点云拓扑/数量与 golden 一致。'}

    @app.post('/api/upload/samples')
    async def upload_samples(files: list[UploadFile] = File(...)):
        index_path = DATA / 'samples' / 'index.json'
        index = json.loads(index_path.read_text(encoding='utf-8')) if index_path.is_file() else {'samples': []}
        existing = list(index.get('samples') or [])
        added = []
        for f in files:
            raw = await f.read()
            if not raw.startswith(b'ply'):
                raise HTTPException(400, f'{f.filename} 不是 PLY 文件')
            stem = Path(f.filename or 'sample').stem
            safe = ''.join(ch for ch in stem if ch.isalnum() or ch in ('-', '_'))[:40] or 'sample'
            name = safe
            n = 2
            while name in existing or (DATA / 'samples' / f'{name}.ply').exists():
                name = f'{safe}-{n}'; n += 1
            (DATA / 'samples' / f'{name}.ply').write_bytes(raw)
            existing.append(name); added.append(name)
        index['samples'] = existing
        index['count'] = len(existing)
        index_path.write_text(json.dumps(index, ensure_ascii=False, indent=2), encoding='utf-8')
        return {'ok': True, 'added': added, 'count': len(existing), 'message': '样本已加入；请重新分析。'}

    @app.post('/api/upload/fai')
    async def upload_fai(file: UploadFile = File(...)):
        raw = await file.read()
        try:
            payload = json.loads(raw.decode('utf-8-sig'))
        except Exception:
            raise HTTPException(400, 'FAI JSON 解析失败')
        points = payload.get('points') if isinstance(payload, dict) else None
        if not isinstance(points, list) or len(points) < 2:
            raise HTTPException(400, 'FAI JSON 至少需要 points 数组（含 cad_x_mm/cad_y_mm）')
        for p in points:
            if not isinstance(p, dict) or 'cad_x_mm' not in p or 'cad_y_mm' not in p:
                raise HTTPException(400, '每个 FAI 点需要 cad_x_mm / cad_y_mm')
        (DATA / 'existing_fai' / 'REF-01.json').write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding='utf-8')
        return {'ok': True, 'message': '现有参考 测量项已更新；请重新分析。'}

    @app.get('/trace')
    def trace_page():
        return FileResponse(WEB / 'trace.html')

    @app.get('/analyze')
    def analyze_page():
        return FileResponse(WEB / 'analyze.html')

    @app.get('/')
    def index():
        return FileResponse(WEB / 'index.html')

    @app.get('/favicon.ico')
    def favicon():
        return Response(status_code=204)

    app.mount('/static', StaticFiles(directory=str(WEB)), name='static')
    return app
