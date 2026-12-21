#!/usr/bin/env python3
"""Tiny local Strata/OpenAI-compatible mock used to verify Cloud FAI Scout's LLM path."""
import json, sys
from http.server import BaseHTTPRequestHandler, HTTPServer

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 18081

class H(BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def _send(self, payload, status=200):
        raw = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        self.send_response(status); self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(raw))); self.end_headers(); self.wfile.write(raw)
    def do_GET(self):
        if self.path == '/health':
            self._send({'ok': True, 'model': 'qwen3.8-flash-next-iq2_xs', 'backend': 'strata-native', 'mock': True})
        elif self.path == '/v1/models':
            self._send({'data': [{'id': 'qwen3.8-flash-next-iq2_xs', 'object': 'model'}]})
        else:
            self._send({'error': 'not found'}, 404)
    def do_POST(self):
        n = int(self.headers.get('Content-Length') or 0)
        body = json.loads(self.rfile.read(n) or b'{}')
        if self.path != '/v1/chat/completions':
            return self._send({'error': 'not found'}, 404)
        prompt = ''
        for m in body.get('messages', []):
            c = m.get('content')
            if isinstance(c, str): prompt += c
        # extract candidate id if present
        cid = 'CAND-01'
        if 'CAND-02' in prompt: cid = 'CAND-02'
        if 'CAND-03' in prompt: cid = 'CAND-03'
        content = json.dumps({
            'title': f'{cid} · Strata 建议：局部轮廓度新增候选',
            'rationale': '该局部偏差在多数样本中重复出现，且距现有 REF-01 覆盖轮廓较远，现有测量项无法捕获；建议先以候选测量项形式提交工程评审。',
            'suggested_control': {
                'type': '局部轮廓度（相对 golden 表面）',
                'tolerance_mm': 0.12,
                'measurement_method': '点云局部残差筛选后，用三坐标/线激光对 5 个候选点复测',
                'sampling': '首件 + 每批抽检；频次由质量工程师确认',
                'note': 'Strata 建议值，不得直接作为正式公差；需工程确认'
            },
            'suggested_msop': {
                'feature': '局部轮廓度 / 高度差（golden 参考）',
                'measurement_type': '5 点向量局部轮廓',
                'datum': 'CAD 基准（沿用 REF-01，需确认）',
                'method': 'Measure 5 vector points; evaluate local profile deviation from golden',
                'note': '仅候选 MSOP 建议，未批准，不写入正式 MSOP'
            },
            'risk': '候选点位来自 CAD 派生点云；需真实测量系统与工程确认后固化。',
            'confidence': 0.78,
            'requires_engineering_confirmation': True
        }, ensure_ascii=False)
        self._send({'id': 'mock-' + cid, 'object': 'chat.completion', 'model': body.get('model'), 'choices': [{'index': 0, 'message': {'role': 'assistant', 'content': content}, 'finish_reason': 'stop'}], 'usage': {'prompt_tokens': 100, 'completion_tokens': 100}})

if __name__ == '__main__':
    HTTPServer(('127.0.0.1', PORT), H).serve_forever()
