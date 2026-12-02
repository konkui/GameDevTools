import base64
import importlib
import json
import math
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock, patch

import requests

from test_nodes_hunyuan import raster

cfg = importlib.import_module('custom_nodes.gdk-cloud-models.nodes_configured')
Node = cfg.GDKConfiguredModel
CHAT = {'protocol': 'chat', 'endpoint': 'https://one.example/v77/messages', 'model': 'arbitrary-端点/future:77'}
IMAGES = {**CHAT, 'protocol': 'images', 'endpoint': 'https://two.example/pictures', 'model': 'team/another-model'}
JSON = {**CHAT, 'protocol': 'json', 'request': {'id': '$model', 'item': '$prompt'},
        'response': {'type': 'text', 'path': '/result'}}


class ConfiguredNodeTest(unittest.TestCase):
    def setUp(self):
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(cfg, 'REGISTRY_DIR', tmp))
        self.default = tmp / 'gdk-models.json'
        self.private = tmp / 'gdk-models.local.json'
        self.enterContext(patch.dict(os.environ, {'ONE_API_KEY': 'stub-first-secret', 'TWO_API_KEY': 'stub-second-secret'}, clear=True))
        self.http = self.enterContext(patch.object(requests, 'request', side_effect=self.request))
        self.replies = []
        self.save = Mock()
        self.saved = {'images': [{'filename': 'local.png', 'subfolder': 'GameDevKit', 'type': 'output'}]}
        self.save.return_value.save_images.return_value = {'ui': self.saved}
        self.enterContext(patch.dict(sys.modules, {'nodes': SimpleNamespace(SaveImage=self.save)}))

    def request(self, method, url, **kwargs):
        status, body = self.replies.pop(0)
        response = MagicMock(status_code=status)
        response.__enter__.return_value = response
        response.iter_content.return_value = [body if isinstance(body, bytes) else json.dumps(body).encode()]
        kwargs['hooks']['response'](response)
        return response

    def register(self, entries, private=False):
        (self.private if private else self.default).write_text(json.dumps({'models': entries}), encoding='utf-8')

    def generate(self, alias='my.1', prompt='draw a castle'):
        return Node().generate(alias, prompt, 128, 256)['ui']

    def test_registry_discovery_override_reload_and_credential_isolation(self):
        self.register({'my.1': {**CHAT, 'apiKeyEnv': 'ONE_API_KEY'}})
        required = Node.INPUT_TYPES()['required']
        self.assertEqual(set(required), {'profile', 'prompt', 'width', 'height'})
        self.assertEqual(required['profile'], ('COMBO', {'options': ['my.1']}))
        self.assertTrue(Node.OUTPUT_NODE and math.isnan(Node.IS_CHANGED()))
        self.assertNotIn('one.example', json.dumps(required))
        message = {'choices': [{'message': {'content': '文字回复'}}]}
        self.replies.append((200, message))
        self.assertEqual(self.generate(), {'text': ['文字回复']})
        req = self.http.call_args
        self.assertEqual(req.args, ('POST', CHAT['endpoint']))
        self.assertEqual(req.kwargs['headers'], {'Authorization': 'Bearer stub-first-secret'})
        self.assertEqual(req.kwargs['json'], {'model': CHAT['model'], 'messages': [{'role': 'user', 'content': 'draw a castle'}], 'stream': False})
        self.register({'artist-B': {**JSON, 'apiKeyEnv': 'TWO_API_KEY', 'authHeader': 'X-Api-Key', 'authScheme': '',
                                    'headers': {'anthropic-version': '2023-06-01'}}}, private=True)
        self.assertEqual(Node.INPUT_TYPES()['required']['profile'][1], {'options': ['artist-B']})
        with self.assertRaisesRegex(ValueError, 'Unknown model profile'):
            self.generate()
        self.replies.append((200, {'result': 'ok'}))
        self.assertEqual(self.generate('artist-B'), {'text': ['ok']})
        self.assertEqual(self.http.call_args.kwargs['headers'], {'X-Api-Key': 'stub-second-secret', 'anthropic-version': '2023-06-01'})
        del os.environ['TWO_API_KEY']
        with self.assertRaisesRegex(RuntimeError, 'TWO_API_KEY'):
            self.generate('artist-B')
        self.assertEqual(self.http.call_count, 2)

    def test_invalid_private_file_is_diagnostic_never_falls_back(self):
        self.register({'my.1': CHAT})
        for data, message in [(b'{ bad private-data', 'line 1'), (b'{"models":{},"models":{}}', 'duplicate'),
                              (b'{"models":{"secret@invalid":{}}}', 'entry 1'), (b'[]', 'models'),
                              (b'x' * (cfg.MAX_CONFIG_BYTES + 1), '256 KiB')]:
            self.private.write_bytes(data)
            opts = Node.INPUT_TYPES()['required']['profile'][1]
            self.assertEqual(opts['options'], [])
            self.assertIn('gdk-models.local.json', opts['tooltip'])
            self.assertIn(message, opts['tooltip'])
            self.assertNotIn('secret@invalid', opts['tooltip'])
            self.assertNotIn('private-data', opts['tooltip'])
            with self.assertRaises(cfg.RegistryError):
                self.generate()
        self.http.assert_not_called()

    def test_invalid_configuration_never_dials_or_exposes_values(self):
        invalid = [{'endpoint': e} for e in ['http://not-local.example/t', 'http://localhost/t', 'ftp://a.example',
                  'https://user:password@a.example/t', 'https://a.example/t?key=private-detail', 'https://a.example/t#secret',
                  'https://a.example:bad/', 'https://x.example\\@a.example/', 'http://127.0.0.1\n.example/',
                  'http://127.0.0.1.example/', 'https://[::1]ignored/']]
        invalid += [{'apiKeyEnv': 'HOME'}, {'apiKeyEnv': 'one_api_key'}, {'apiKeyEnv': None}, {'authHeader': 'x-api-key'},
                    {'apiKeyEnv': 'TWO_API_KEY', 'authHeader': 'Proxy-Authorization'}, {'authScheme': 'Private\nDetail'},
                    {'protocol': 'other'}, {'protocol': 'json'}, {'apiKey': 'private-detail'}, {'model': []}, {'poll': {}},
                    {'downloadHosts': 'x.example'}, {'downloadHosts': ['*.cdn.example']}, {'downloadHosts': ['x.example:443']}]
        for item in invalid:
            with self.subTest(item=item):
                self.register({'my.1': {**CHAT, **item}})
                with self.assertRaises(cfg.RegistryError) as exc:
                    self.generate()
                self.assertNotIn('private-detail', str(exc.exception))
                self.assertNotIn('password@', str(exc.exception))
        for name, value in [('host', 'a.example'), ('Proxy-Version', '1'), ('X-Secret-Beta', 'private-detail'),
                            ('Authorization', 'Bearer key'), ('x-z-version', 'test\r\nnext: yep'),
                            ('Vendor-Version', 'sk-12345678901234567890'), ('my-beta', 'A' * 130), ('X-Version', 'v1')]:
            self.register({'my.1': {**CHAT, 'apiKeyEnv': 'ONE_API_KEY', 'authHeader': 'x-version', 'headers': {name: value}}})
            with self.subTest(name=name), self.assertRaises(cfg.RegistryError):
                self.generate()
        self.http.assert_not_called()

    def test_json_template_is_data_pointer_escaping_and_local_no_key(self):
        template = {'$model': ['prefix $prompt', '$prompt', '$model', {'sizes': ['$width', '$height', '$size']}],
                    'literal': '__import__("os").environ', 'flag': True, 'value': None}
        spec = {**JSON, 'request': template, 'response': {'type': 'text', 'path': '/r~1s/~0/0'}, 'endpoint': 'http://[::1]:8888/completion'}
        self.register({'my.1': spec})
        self.replies.append((200, {'r/s': {'~': ['No key required']}}))
        self.assertEqual(self.generate(prompt='$model'), {'text': ['No key required']})
        req = self.http.call_args
        self.assertEqual(req.kwargs['headers'], {})
        self.assertEqual(req.kwargs['json'], {**template, '$model': ['prefix $prompt', '$model', CHAT['model'], {'sizes': [128, 256, '128x256']}]})
        self.assertIsNone(req.kwargs['proxies']['http'])
        self.register({'my.1': {**CHAT, 'endpoint': 'http://127.0.0.1:11999/chat'}})
        self.replies.append((200, {'choices': [{'message': {'content': 'no key chat'}}]}))
        self.assertEqual(self.generate(), {'text': ['no key chat']})

    def test_error_shapes_and_credentials_are_never_frontend_output(self):
        for spec, response in [(CHAT, {'choices': []}), (CHAT, {'error': 'private-detail'}),
                               (CHAT, {'choices': [{'message': {'content': 'stub-first-secret'}}]}),
                               (JSON, {'result': 'prefix stub-first-secret'}), (JSON, {'result': 'Bearer private-detail'}),
                               (JSON, {'result': 1234}), (JSON, {'other': 'private-detail'}), (IMAGES, {'data': []}),
                               (IMAGES, {'error': 'private-detail', 'data': [{'url': 'https://cdn.example/p'}]})]:
            self.register({'my.1': {**spec, 'apiKeyEnv': 'ONE_API_KEY'}})
            self.replies.append((200, response))
            with self.subTest(spec=spec, response=response), self.assertRaises(RuntimeError) as exc:
                self.generate()
            self.assertNotIn('stub-first-secret', str(exc.exception))
            self.assertNotIn('private-detail', str(exc.exception))
        self.register({'my.1': JSON})
        for status in (301, 307, 403, 429, 503):
            self.replies.append((status, b'private-detail'))
            with self.assertRaisesRegex(RuntimeError, f'HTTP {status}'):
                self.generate()
            self.assertFalse(self.http.call_args.kwargs['allow_redirects'])
        self.replies.append((200, b'<html>private-detail'))
        with self.assertRaisesRegex(RuntimeError, 'invalid JSON'):
            self.generate()
        self.save.assert_not_called()

    def test_images_and_json_base64_decode_and_return_only_local_artifact(self):
        data = base64.b64encode(raster()).decode('ascii')
        for spec, result in [(IMAGES, {'data': [{'b64_json': data}]}),
                             ({**JSON, 'response': {'type': 'base64', 'path': '/result'}}, {'result': data}),
                             (CHAT, {'choices': [{'message': {'content': 'data:image/png;base64,' + data}}]})]:
            self.register({'my.1': spec})
            self.replies.append((200, result))
            self.assertEqual(self.generate(), self.saved)
            self.assertEqual(tuple(self.save.return_value.save_images.call_args.args[0].shape), (1, 3, 2, 4))
            if spec['protocol'] == 'images':
                self.assertEqual(self.http.call_args.kwargs['json'], {'model': IMAGES['model'], 'prompt': 'draw a castle', 'n': 1, 'size': '128x256'})
        self.register({'my.1': IMAGES})
        for data in ['$$$$', 'U1ZH', 'data:image/svg;base64,U1ZH']:
            self.replies.append((200, {'data': [{'b64_json': data}]}))
            with self.assertRaises(RuntimeError):
                self.generate()
        self.replies.append((200, {'data': [{'b64_json': base64.b64encode(raster()).decode('ascii')}]}))
        with patch.object(importlib.import_module('custom_nodes.gdk-cloud-models.nodes_tokenlink'), 'MAX_IMAGE_BYTES', 1), self.assertRaisesRegex(RuntimeError, 'size limit'):
            self.generate()

    def test_allowlisted_downloads_never_forward_model_headers(self):
        url = 'https://cdn.example/outputs/a.png?signature=test-only'
        for spec, result in [(IMAGES, {'data': [{'url': url}]}), ({**JSON, 'response': {'type': 'url', 'path': '/result'}}, {'result': url}),
                             (CHAT, {'choices': [{'message': {'images': [{'image_url': {'url': url}}]}}]})]:
            self.register({'my.1': {**spec, 'apiKeyEnv': 'ONE_API_KEY', 'downloadHosts': ['CDN.example'], 'headers': {'vendor-version': '1'}}})
            self.replies.extend([(200, result), (200, raster())])
            self.assertEqual(self.generate(), self.saved)
            req = self.http.call_args
            self.assertEqual(req.args, ('GET', url))
            self.assertNotIn('headers', req.kwargs)
            self.assertFalse(req.kwargs['allow_redirects'])
        self.register({'my.1': {**IMAGES, 'apiKeyEnv': 'ONE_API_KEY', 'downloadHosts': ['cdn.example']}})
        for bad in ['http://cdn.example/p', 'https://cdn.example.evil/p', 'https://x.cdn.example/p', 'https://user@cdn.example/p',
                    'https://cdn.example:8443/p', 'https://cdn.example/p?ref=stub-first-secret', 'https://other.example/#cdn.example']:
            self.replies.append((200, {'data': [{'url': bad}]}))
            with self.assertRaisesRegex(RuntimeError, 'denied'):
                self.generate()
            self.assertEqual(self.http.call_args.args[0], 'POST')
        self.replies.extend([(200, {'data': [{'url': url}]}), (302, b'private-detail')])
        with self.assertRaisesRegex(RuntimeError, 'HTTP 302'):
            self.generate()

    def test_json_poll_uses_selected_endpoint_headers_and_then_extracts_response(self):
        poll = {'idPath': '/id', 'statusPath': '/status', 'path': '/jobs/{id}', 'success': ['done'], 'failure': ['failed']}
        self.register({'my.1': {**JSON, 'poll': poll, 'apiKeyEnv': 'TWO_API_KEY'}})
        self.replies.extend([(200, {'id': 'abc'}), (200, {'status': 'done', 'result': 'ready'})])
        self.assertEqual(self.generate(), {'text': ['ready']})
        self.assertEqual(self.http.call_args.args, ('GET', 'https://one.example/jobs/abc'))
        self.assertEqual(self.http.call_args.kwargs['headers'], {'Authorization': 'Bearer stub-second-secret'})

    def test_invalid_dimensions_prompt_and_response_pointer(self):
        self.register({'my.1': CHAT})
        for args in [(None, 128, 128), ('   ', 128, 128), ('tree', 0, 32), ('tree', 8192, 8192)]:
            with self.assertRaises(ValueError):
                Node().generate('my.1', *args)
        for pointer in ('x', '/x~2', None):
            self.register({'my.1': {**JSON, 'response': {'type': 'text', 'path': pointer}}})
            with self.assertRaises(cfg.RegistryError):
                self.generate()
        self.http.assert_not_called()
        self.assertEqual(cfg.select_response('top-level', ''), 'top-level')
        for pointer in ('/-1', '/00', '/+1'):
            with self.assertRaises(RuntimeError):
                cfg.select_response([1], pointer)


if __name__ == '__main__':
    unittest.main()
