"""Offline integration: python test_configured_comfyui.py (or include in unittest discovery)."""
import asyncio
import base64
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from queue import Empty, Queue

import requests
from PIL import Image
from aiohttp import ClientSession


class ConfiguredComfyIntegration(unittest.TestCase):
    def test_private_registry_object_info_submission_and_artifacts(self):
        source = Path(__file__).resolve().parent
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        package = tmp / 'custom_nodes' / source.name
        package.mkdir(parents=True)
        for py in source.glob('*.py'):
            if not py.name.startswith('test_'):
                shutil.copyfile(py, package / py.name)
        (tmp / 'user').mkdir()
        calls = []
        png = BytesIO()
        Image.new('RGBA', (2, 3), (6, 64, 80, 128)).save(png, 'PNG')

        class Upstream(BaseHTTPRequestHandler):
            def log_message(self, *unused):
                pass

            def do_POST(self):
                payload = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                calls.append((self.path, payload, self.headers.get('Authorization')))
                if self.path == '/chat':
                    data = {'choices': [{'message': {'content': 'local test response'}}]}
                elif self.path == '/images':
                    data = {'data': [{'b64_json': base64.b64encode(png.getvalue()).decode()}]}
                else:
                    data = {'output': [f"{payload['description']} {payload['w']}x{payload['h']}"]}
                raw = json.dumps(data).encode()
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

        upstream = self.enterContext(ThreadingHTTPServer(('127.0.0.1', 0), Upstream))
        threading.Thread(target=upstream.serve_forever, daemon=True).start()
        self.addCleanup(upstream.shutdown)
        base = f'http://127.0.0.1:{upstream.server_port}'
        aliases = {'local-chat': {'protocol': 'chat', 'model': 'team/new-chat:77', 'endpoint': base + '/chat'},
                   'local-image': {'protocol': 'images', 'model': 'private/image-beta', 'apiKeyEnv': 'TEST_ONLY_API_KEY', 'endpoint': base + '/images'},
                   'local-json': {'protocol': 'json', 'model': 'brand-new', 'endpoint': base + '/custom',
                                  'request': {'version': '$model', 'w': '$width', 'h': '$height', 'description': '$prompt'},
                                  'response': {'type': 'text', 'path': '/output/0'}}}
        private = tmp / 'gdk-models.local.json'
        private.write_text(json.dumps({'models': aliases}), encoding='utf-8')
        (tmp / 'gdk-models.json').write_text('{"models":{"default-should-not-show":{}}}', encoding='utf-8')
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = sock.getsockname()[1]
        env = {k: v for k, v in os.environ.items() if not k.upper().endswith('_API_KEY')}
        env.update(TEST_ONLY_API_KEY='synthetic-offline-only', NO_PROXY='127.0.0.1', HF_HUB_OFFLINE='1', PYTHONUNBUFFERED='1')
        server = subprocess.Popen([sys.executable, str(source.parents[1] / 'main.py'), '--cpu', '--offline', '--disable-auto-launch',
                                   '--disable-all-custom-nodes', '--whitelist-custom-nodes', source.name, '--base-directory', str(tmp),
                                   '--user-directory', str(tmp / 'user'), '--listen', '127.0.0.1', '--port', str(port)],
                                  cwd=tmp, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors='replace')
        lines = []
        ready = Queue()

        def watch():
            for line in server.stdout:
                lines.append(line)
                if 'To see the GUI go to' in line:
                    ready.put(True)
            ready.put(False)

        reader = threading.Thread(target=watch, daemon=True)
        reader.start()

        def stop():
            server.terminate()
            server.wait(timeout=20)
            reader.join(timeout=5)
            server.stdout.close()

        self.addCleanup(stop)
        try:
            running = ready.get(timeout=120)
        except Empty:
            running = False
        self.assertTrue(running, ''.join(lines[-18:]))
        api = f'http://127.0.0.1:{port}'
        http = self.enterContext(requests.Session())
        http.trust_env = False
        info = http.get(api + '/object_info/GDKConfiguredModel', timeout=10).json()['GDKConfiguredModel']
        self.assertEqual(info['input']['required']['profile'], ['COMBO', {'options': list(aliases)}])
        self.assertTrue(info['output_node'])
        self.assertNotIn('synthetic-offline-only', json.dumps(info))
        self.assertNotIn(base, json.dumps(info))
        self.assertEqual(calls, [])
        loop = self.enterContext(asyncio.Runner())

        async def connect():
            client = ClientSession(trust_env=False)
            self.addCleanup(lambda: loop.run(client.close()))
            return await client.ws_connect(api + '/ws?clientId=isolated-test')

        ws = loop.run(connect())
        self.addCleanup(lambda: loop.run(ws.close()))

        def submit(alias):
            return http.post(api + '/prompt', json={'client_id': 'isolated-test', 'prompt': {'1': {
                'class_type': 'GDKConfiguredModel', 'inputs': {'profile': alias, 'prompt': 'draw', 'width': 128, 'height': 256}}}}, timeout=10)

        self.assertEqual(submit('not-registered').status_code, 400)
        for alias in aliases:
            r = submit(alias)
            self.assertEqual(r.status_code, 200, r.text)
            job = r.json()['prompt_id']
            while True:
                event = loop.run(ws.receive_json(timeout=30))
                if event['data'].get('prompt_id') != job:
                    continue
                self.assertNotIn(event['type'], ('execution_error', 'execution_interrupted'), event)
                if event['type'] == 'executing' and event['data'].get('node') is None:
                    break
            history = http.get(api + '/history/' + job, timeout=10).json()[job]
            self.assertNotIn('synthetic-offline-only', json.dumps(history))
            self.assertNotIn(base, json.dumps(history))
            ui = history['outputs']['1']
            if alias == 'local-image':
                image = http.get(api + '/view', params=ui['images'][0], timeout=10)
                image.raise_for_status()
                with Image.open(BytesIO(image.content)) as pixels:
                    self.assertEqual(pixels.size, (2, 3))
                    self.assertEqual(pixels.getpixel((0, 0)), (6, 64, 80, 128))
            else:
                self.assertEqual(ui['text'], ['local test response' if alias == 'local-chat' else 'draw 128x256'])
        self.assertEqual([c[2] for c in calls], [None, 'Bearer synthetic-offline-only', None])
        self.assertEqual([c[1].get('model') or c[1]['version'] for c in calls], [s['model'] for s in aliases.values()])
        private.write_text('{ invalid private-detail', encoding='utf-8')
        options = http.get(api + '/object_info/GDKConfiguredModel', timeout=10).json()['GDKConfiguredModel']['input']['required']['profile'][1]
        self.assertEqual(options['options'], [])
        self.assertIn('line 1', options['tooltip'])
        self.assertNotIn('private-detail', options['tooltip'])
        self.assertTrue(http.get(api + '/object_info/GDKTokenLinkChat', timeout=10).json()['GDKTokenLinkChat']['output_node'])


if __name__ == '__main__':
    unittest.main()
