import os
import unittest
from unittest.mock import patch

import app


class FakeUpstreamResponse:
    def __init__(self, payload: bytes, status_code: int = 200):
        self._payload = payload
        self.status_code = status_code
        self.headers = {'Content-Length': str(len(payload))}
        self.closed = False

    def iter_content(self, chunk_size: int = 65536):
        for i in range(0, len(self._payload), chunk_size):
            yield self._payload[i : i + chunk_size]

    def close(self):
        self.closed = True


class OriginAppTests(unittest.TestCase):
    def setUp(self):
        self.client = app.app.test_client()
        self.prev_token = os.environ.pop('ORIGIN_TOKEN', None)

    def tearDown(self):
        if self.prev_token is not None:
            os.environ['ORIGIN_TOKEN'] = self.prev_token
        else:
            os.environ.pop('ORIGIN_TOKEN', None)

    def test_resolve_direct_url_without_token(self):
        resp = self.client.post(
            '/api/resolve',
            json={'text': '分享视频 https://www.douyin.com/video/7401234567890123456 看看'},
            headers={'Accept': 'application/json'},
        )
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.get_json(), {'video_id': '7401234567890123456'})

    def test_resolve_rejects_missing_or_wrong_origin_token(self):
        os.environ['ORIGIN_TOKEN'] = 'super-secret-token'

        resp_missing = self.client.post(
            '/api/resolve',
            json={'text': 'https://www.douyin.com/video/7401234567890123456'},
            headers={'Accept': 'application/json'},
        )
        self.assertEqual(resp_missing.status_code, 401)

        resp_wrong = self.client.post(
            '/api/resolve',
            json={'text': 'https://www.douyin.com/video/7401234567890123456'},
            headers={'Accept': 'application/json', 'X-Origin-Token': 'wrong'},
        )
        self.assertEqual(resp_wrong.status_code, 401)

        resp_ok = self.client.post(
            '/api/resolve',
            json={'text': 'https://www.douyin.com/video/7401234567890123456'},
            headers={'Accept': 'application/json', 'X-Origin-Token': 'super-secret-token'},
        )
        self.assertEqual(resp_ok.status_code, 200)
        self.assertEqual(resp_ok.get_json(), {'video_id': '7401234567890123456'})

    def test_download_includes_video_metadata_headers_and_checks_token(self):
        os.environ['ORIGIN_TOKEN'] = 'secret-123'
        fake_mp4 = b'\x00\x00\x00\x18ftypmp42' + b'0' * 100
        fake_detail = {
            'aweme_id': '7401234567890123456',
            'desc': '测试视频标题',
            'video': {
                'play_addr': {
                    'width': 1080,
                    'height': 1920,
                    'data_size': len(fake_mp4),
                    'url_list': ['https://v26-web.douyinvod.com/demo/video.mp4'],
                }
            },
        }

        resp_unauth = self.client.post(
            '/download',
            data={'text': 'https://www.douyin.com/video/7401234567890123456'},
            headers={'Accept': 'application/json'},
        )
        self.assertEqual(resp_unauth.status_code, 401)

        with patch.object(app, 'player_detail', return_value=fake_detail), patch.object(
            app.requests, 'get', return_value=FakeUpstreamResponse(fake_mp4)
        ):
            resp = self.client.post(
                '/download',
                data={'text': 'https://www.douyin.com/video/7401234567890123456'},
                headers={'X-Origin-Token': 'secret-123'},
            )
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(resp.data, fake_mp4)
            self.assertEqual(resp.headers['X-Video-Id'], '7401234567890123456')
            self.assertEqual(
                resp.headers['X-Video-Title'],
                '%E6%B5%8B%E8%AF%95%E8%A7%86%E9%A2%91%E6%A0%87%E9%A2%98',
            )

    def test_skill_md_endpoint_without_leaking_origin_token(self):
        os.environ['ORIGIN_TOKEN'] = 'top-secret-origin-token'
        resp = self.client.get('/skill.md?download=1')
        self.assertEqual(resp.status_code, 200)
        self.assertIn('text/markdown', resp.content_type)
        self.assertEqual(resp.headers['Content-Disposition'], 'attachment; filename="SKILL.md"')
        body = resp.get_data(as_text=True)
        self.assertIn('name: douyin-share-download', body)
        self.assertIn('<ORIGIN_TOKEN>', body)
        self.assertNotIn('top-secret-origin-token', body)

        upper = self.client.get('/SKILL.md')
        self.assertEqual(upper.status_code, 200)


if __name__ == '__main__':
    unittest.main()
