"""OpenAI-compatible Strata connection for Cloud FAI Scout (standalone)."""
from __future__ import annotations
import json, urllib.error, urllib.request
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
SETTINGS = BASE / 'data' / 'settings.json'
FENCE = chr(96) * 3

DEFAULT_SETTINGS = {
    'llm': {
        'enabled': True,
        'base_url': 'http://127.0.0.1:8081',
        'model': 'qwen3.8-flash-next-iq2_xs',
        'backend': 'strata-native',
        'api_key': '',
        'temperature': 0.15,
        'max_tokens': 1200,
    },
    'ui': {'default_view': 'residual', 'residual_threshold_mm': 0.12},
}


def load_settings():
    data = json.loads(json.dumps(DEFAULT_SETTINGS))
    if SETTINGS.is_file():
        try:
            raw = json.loads(SETTINGS.read_text(encoding='utf-8'))
            for section, values in raw.items():
                if isinstance(values, dict):
                    data.setdefault(section, {}).update(values)
                else:
                    data[section] = values
        except Exception:
            pass
    return data


def save_settings(settings):
    SETTINGS.parent.mkdir(parents=True, exist_ok=True)
    SETTINGS.write_text(json.dumps(settings, ensure_ascii=False, indent=2), encoding='utf-8')
    return settings


def _headers(cfg):
    h = {'Accept': 'application/json'}
    if cfg.get('api_key'):
        h['Authorization'] = 'Bearer ' + str(cfg['api_key'])
    return h


def _request(cfg, path, *, method='GET', payload=None, timeout=8):
    headers = _headers(cfg)
    data = None
    if payload is not None:
        headers['Content-Type'] = 'application/json'
        data = json.dumps(payload, ensure_ascii=False).encode('utf-8')
    req = urllib.request.Request(str(cfg.get('base_url') or '').rstrip('/') + path, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        raw = r.read()
    return json.loads(raw.decode('utf-8')) if raw else {}


def probe(cfg=None, timeout=2.5):
    cfg = cfg or load_settings()['llm']
    if not cfg.get('enabled'):
        return {'connected': False, 'status': 'disabled', 'detail': 'Strata 连接已禁用', 'model': cfg.get('model'), 'base_url': cfg.get('base_url')}
    if not cfg.get('base_url') or not cfg.get('model'):
        return {'connected': False, 'status': 'unconfigured', 'detail': '未配置 Strata URL / 模型', 'model': cfg.get('model'), 'base_url': cfg.get('base_url')}
    try:
        _request(cfg, '/health', timeout=timeout)
        return {'connected': True, 'status': 'connected', 'detail': 'Strata 服务可用', 'model': cfg.get('model'), 'base_url': cfg.get('base_url')}
    except Exception as exc:
        try:
            payload = _request(cfg, '/v1/models', timeout=timeout)
            rows = payload.get('data', []) if isinstance(payload, dict) else []
            if any(isinstance(r, dict) and r.get('id') == cfg.get('model') for r in rows):
                return {'connected': True, 'status': 'connected', 'detail': 'Strata /v1/models 可用', 'model': cfg.get('model'), 'base_url': cfg.get('base_url')}
        except Exception:
            pass
        return {'connected': False, 'status': 'offline', 'detail': 'Strata 不可用: ' + type(exc).__name__ + ': ' + str(exc)[:160], 'model': cfg.get('model'), 'base_url': cfg.get('base_url')}


def _extract_json(text):
    text = str(text or '').strip()
    if text.startswith(FENCE):
        lines = text.splitlines()
        text = chr(10).join(lines[1:]).rsplit(FENCE, 1)[0]
    try:
        return json.loads(text)
    except Exception:
        pass
    start = text.find('{'); end = text.rfind('}')
    if start >= 0 and end > start:
        try:
            return json.loads(text[start:end + 1])
        except Exception:
            pass
    return None


def propose_candidate(candidate, fai, cfg=None):
    """Ask Strata to refine a candidate proposal. Returns (proposal, error)."""
    cfg = cfg or load_settings()['llm']
    system = (
        '你是制造质量工程师助手。根据 golden sample + 多产品点云比对得到的候选测量项证据，'
        '输出一份供工程师评审的中文候选建议。只能提出候选/建议，不能声称已批准 FAI，'
        '不能编造图纸名义值或正式公差；没有依据的数值写 null 并标注待工程确认。'
        '必须输出严格 JSON，不要解释文字，不要 markdown 代码块。'
    )
    user = {
        'task': 'refine_candidate_measurement_item',
        'project': 'knob point-cloud review',
        'golden': 'CAD-derived fake development cloud (not measured); existing reference feature REF-01 is a small arc on the knob top rim',
        'candidate': {
            'id': candidate.get('id'),
            'label': candidate.get('label'),
            'geometry': candidate.get('geometry'),
            'statistics': {k: candidate.get('statistics', {}).get(k) for k in ('occurrence', 'total_samples', 'support', 'mean_signed_residual_mm', 'max_abs_residual_mm', 'mean_peak_residual_mm')},
            'coverage': candidate.get('coverage'),
            'heuristic_control': candidate.get('suggested_control'),
            'heuristic_msop': candidate.get('suggested_msop'),
            'existing_fai_points': fai.get('points'),
        },
        'required_json_schema': {
            'title': 'string, <=40 Chinese chars',
            'rationale': 'string, 2-4 sentences, cite occurrence/amplitude/reference gap',
            'suggested_control': {'type': 'string', 'tolerance_mm': 'number or null', 'measurement_method': 'string', 'sampling': 'string', 'note': 'string; mark needs engineering confirmation'},
            'suggested_msop': {'feature': 'string', 'measurement_type': 'string', 'datum': 'string', 'method': 'string', 'note': 'string; must say candidate only'},
            'risk': 'string',
            'confidence': 'number 0..1',
            'requires_engineering_confirmation': 'boolean true',
        },
    }
    payload = {
        'model': cfg.get('model'),
        'messages': [
            {'role': 'system', 'content': system},
            {'role': 'user', 'content': json.dumps(user, ensure_ascii=False)},
        ],
        'temperature': float(cfg.get('temperature', 0.15)),
        'max_tokens': int(cfg.get('max_tokens', 1200)),
    }
    if cfg.get('backend') == 'strata-native':
        payload['repeat_penalty'] = 1.05
        payload['chat_template_kwargs'] = {'enable_thinking': False}
    else:
        payload['repetition_penalty'] = 1.05
        payload['chat_template_kwargs'] = {'enable_thinking': False}
    try:
        result = _request(cfg, '/v1/chat/completions', method='POST', payload=payload, timeout=300)
        choice = (result.get('choices') or [{}])[0]
        text = (choice.get('message') or {}).get('content') or ''
        proposal = _extract_json(text)
        if not isinstance(proposal, dict):
            return None, 'Strata 返回不是合法 JSON'
        return proposal, None
    except Exception as exc:
        return None, type(exc).__name__ + ': ' + str(exc)[:240]
