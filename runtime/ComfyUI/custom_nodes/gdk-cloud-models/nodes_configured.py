import ipaddress
import json
import math
import re
from pathlib import Path
from urllib.parse import unquote, urlsplit

from . import model_poll
from .cloud_io import MAX_PIXELS, environment_key, post_json_headers, raster_tensor, request_bytes
from .nodes_tokenlink import MAX_IMAGE_BYTES, MAX_RESPONSE_BYTES, base64_image, image_ui, inline_image, message_ui, text_ui

REGISTRY_DIR = Path(__file__).resolve().parents[2]
MAX_CONFIG_BYTES = 256 * 1024
ALIAS = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}")
ENV_NAME = re.compile(r"[A-Z][A-Z0-9_]*_API_KEY")
DNS_LABEL = re.compile(r"[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?")
PREFIX = "GameDevKit/Configured"


class RegistryError(ValueError):
    pass


def valid_host(host):
    if not isinstance(host, str) or not host or len(host) > 253 or '%' in host:
        return False
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        return all(DNS_LABEL.fullmatch(label) for label in host.split('.'))


def http_url(value):
    if (not isinstance(value, str) or len(value) > 16_384 or '\\' in value or '#' in value
            or any(c.isspace() or ord(c) < 32 or ord(c) == 127 for c in value)):
        raise ValueError()
    parts = urlsplit(value)
    if (parts.scheme not in ('https', 'http') or not valid_host(parts.hostname) or parts.username is not None
            or '%' in parts.netloc or not parts.netloc.isascii() or parts.port == 0):
        raise ValueError()
    # Require an unambiguous authority shared by urllib and the HTTP client.
    host = f'[{parts.hostname}]' if ':' in parts.hostname else parts.hostname
    if parts.port is not None:
        host += f':{parts.port}'
    if host != parts.netloc.lower():
        raise ValueError()
    return parts


def pointer_tokens(path):
    if not isinstance(path, str) or (path and not path.startswith('/')) or re.search(r'~(?![01])', path):
        raise ValueError('response.path must be a JSON Pointer (for example /results/0/image).')
    return [token.replace('~1', '/').replace('~0', '~') for token in path.split('/')[1:]]


def select_response(value, path):
    for token in pointer_tokens(path):
        if isinstance(value, dict) and token in value:
            value = value[token]
        elif isinstance(value, list) and re.fullmatch(r'0|[1-9][0-9]{0,9}', token) and int(token) < len(value):
            value = value[int(token)]
        else:
            raise RuntimeError('Configured response.path did not match the model response.')
    return value


def render(value, variables):
    if isinstance(value, dict):
        return {key: render(item, variables) for key, item in value.items()}
    if isinstance(value, list):
        return [render(item, variables) for item in value]
    return variables.get(value, value) if isinstance(value, str) else value


def validate_profile(spec):
    if not isinstance(spec, dict) or spec.get('protocol') not in ('chat', 'images', 'json'):
        raise ValueError('protocol must be chat, images or json.')
    fields = {'protocol', 'endpoint', 'model', 'apiKeyEnv', 'authHeader', 'authScheme', 'downloadHosts', 'headers'}
    if spec['protocol'] == 'json':
        fields.update(('request', 'response', 'poll'))
    if spec.keys() - fields:
        raise ValueError('Unexpected profile field; put credentials in the environment, not in the registry.')
    try:
        endpoint = http_url(spec.get('endpoint'))
        if '?' in spec['endpoint'] or (endpoint.scheme == 'http' and not ipaddress.ip_address(endpoint.hostname).is_loopback):
            raise ValueError()
    except ValueError:
        raise ValueError('endpoint must be HTTPS or literal loopback HTTP, without userinfo, query or fragment.') from None
    model = spec.get('model')
    if not isinstance(model, str) or not model.strip() or not all(c.isprintable() for c in model):
        raise ValueError('model must be a nonempty upstream model ID.')
    if 'apiKeyEnv' in spec and (not isinstance(spec['apiKeyEnv'], str) or not ENV_NAME.fullmatch(spec['apiKeyEnv'])):
        raise ValueError('apiKeyEnv must be an uppercase environment variable name ending in _API_KEY.')
    if ('authHeader' in spec or 'authScheme' in spec) and 'apiKeyEnv' not in spec:
        raise ValueError('authHeader and authScheme require apiKeyEnv.')
    header, scheme = spec.get('authHeader', 'Authorization'), spec.get('authScheme', 'Bearer')
    if (not isinstance(header, str) or not re.fullmatch(r'[A-Za-z][A-Za-z0-9-]*', header)
            or header.lower() in ('host', 'accept', 'connection', 'cookie', 'set-cookie', 'expect', 'te', 'trailer', 'upgrade')
            or header.lower().startswith(('proxy-', 'content-', 'transfer-'))):
        raise ValueError('authHeader must be an authentication header name.')
    if not isinstance(scheme, str) or not re.fullmatch(r'(?:[A-Za-z][A-Za-z0-9._-]*)?', scheme):
        raise ValueError('authScheme must be an authentication scheme or an empty string.')
    headers = spec.get('headers', {})
    if not isinstance(headers, dict) or len(headers) > 12:
        raise ValueError('headers must be a small object of public version or feature headers.')
    seen = {header.lower()}
    for name, value in headers.items():
        lower = name.lower()
        if (not re.fullmatch(r'[a-z][a-z0-9-]{0,50}-(?:version|beta|features?)', lower)
                or lower in seen or re.search(r'auth|token|secret|password|credential|cookie|key|signature', lower)
                or lower.startswith(('proxy-', 'content-', 'transfer-', 'forwarded-', 'x-forwarded-', 'sec-'))
                or not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9 .,;=_/+:-]{0,127}', value)
                or re.search(r'bearer|basic |\b(?:sk|ghp|ghs|akia)[_-]|[A-Za-z0-9_+/=]{24,}', value, re.I)):
            raise ValueError('headers supports only public version/beta/feature flags; credentials must use apiKeyEnv.')
        seen.add(lower)
    hosts = spec.get('downloadHosts', [])
    if not isinstance(hosts, list) or not all(valid_host(host) for host in hosts):
        raise ValueError('downloadHosts must be a list of exact host names, without ports or wildcards.')
    if spec['protocol'] == 'json':
        if spec.get('request') is None:
            raise ValueError('json requires a non-null request template.')
        response = spec.get('response')
        if not isinstance(response, dict) or response.keys() != {'type', 'path'} or response['type'] not in ('text', 'base64', 'url'):
            raise ValueError('json requires response.type (text, base64 or url) and response.path.')
        pointer_tokens(response['path'])
        if 'poll' in spec:
            model_poll.validate_poll(spec['poll'])


def unique_keys(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError('Duplicate JSON key.')
    return obj


def finite_float(value):
    number = float(value)
    if not math.isfinite(number):
        raise ValueError('Invalid JSON number.')
    return number


def load_registry():
    path = REGISTRY_DIR / 'gdk-models.local.json'
    try:
        try:
            file = path.open('rb')
        except FileNotFoundError:
            path = REGISTRY_DIR / 'gdk-models.json'
            file = path.open('rb')
        with file:
            raw = file.read(MAX_CONFIG_BYTES + 1)
        if len(raw) > MAX_CONFIG_BYTES:
            raise RegistryError(f'{path.name}: registry exceeds 256 KiB.')
        data = json.loads(raw.decode('utf-8-sig'), object_pairs_hook=unique_keys, parse_float=finite_float, parse_constant=finite_float)
    except json.JSONDecodeError as e:
        raise RegistryError(f'{path.name}: invalid JSON at line {e.lineno}, column {e.colno}.') from None
    except RegistryError:
        raise
    except (OSError, ValueError, RecursionError):
        raise RegistryError(f'{path.name}: cannot read registry or invalid UTF-8/JSON; check permissions, nesting and duplicate keys.') from None
    if not isinstance(data, dict) or data.keys() != {'models'} or not isinstance(data['models'], dict):
        raise RegistryError(f'{path.name}: expected a JSON object containing a models object.')
    for index, (alias, spec) in enumerate(data['models'].items(), 1):
        if not ALIAS.fullmatch(alias):
            raise RegistryError(f'{path.name}: model entry {index} has an invalid alias.')
        try:
            validate_profile(spec)
        except ValueError as e:
            # validate_profile emits field names and instructions only; never include the local field values.
            raise RegistryError(f'{path.name}: model entry {index}: {e}') from None
    return data['models']


def download_image(url, hosts, key):
    try:
        parts = http_url(url)
        if (parts.scheme != 'https' or parts.port not in (None, 443) or parts.hostname not in {h.lower() for h in hosts}
                or (key and key in unquote(url))):
            raise ValueError()
    except ValueError:
        raise RuntimeError('Image download denied: expected an allowed HTTPS host on port 443 without embedded credentials.') from None
    raw = request_bytes('Configured image download', 'GET', url, limit=MAX_IMAGE_BYTES, timeout=120)
    return raster_tensor(raw)


class GDKConfiguredModel:
    RETURN_TYPES = ()
    OUTPUT_NODE = True
    FUNCTION = 'generate'
    CATEGORY = 'GameDevKit/cloud'

    @classmethod
    def INPUT_TYPES(cls):
        try:
            profile = {'options': list(load_registry())}
        except RegistryError as e:
            profile = {'options': [], 'tooltip': str(e)}
        return {'required': {
            'profile': ('COMBO', profile),
            'prompt': ('STRING', {'multiline': True, 'default': ''}),
            'width': ('INT', {'default': 1024, 'min': 1, 'max': 8192}),
            'height': ('INT', {'default': 1024, 'min': 1, 'max': 8192}),
        }}

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        return float('nan')

    def generate(self, profile, prompt, width, height):
        registry = load_registry()
        if not isinstance(profile, str) or profile not in registry:
            raise ValueError('Unknown model profile. Refresh the server model list.')
        if not isinstance(prompt, str) or not prompt.strip():
            raise ValueError('Prompt is required.')
        if any(type(n) is not int or not 1 <= n <= 8192 for n in (width, height)) or width * height > MAX_PIXELS:
            raise ValueError('Invalid width or height (maximum 8192 per side and 16,777,216 pixels).')
        spec = registry[profile]
        key = environment_key(spec['apiKeyEnv']) if 'apiKeyEnv' in spec else None
        headers = dict(spec.get('headers', {}))
        if key:
            headers[spec.get('authHeader', 'Authorization')] = (spec.get('authScheme', 'Bearer') + ' ' + key).lstrip()
        model, protocol, size = spec['model'], spec['protocol'], f'{width}x{height}'
        if protocol == 'chat':
            payload = {'model': model, 'messages': [{'role': 'user', 'content': prompt}], 'stream': False}
        elif protocol == 'images':
            payload = {'model': model, 'prompt': prompt, 'n': 1, 'size': size}
        else:
            payload = render(spec['request'], {'$model': model, '$prompt': prompt, '$width': width, '$height': height, '$size': size})
        result = post_json_headers('Configured model', spec['endpoint'], headers, payload, limit=MAX_RESPONSE_BYTES, timeout=300)

        def download(url):
            return download_image(url, spec.get('downloadHosts', []), key)

        if protocol == 'chat':
            return {'ui': message_ui(result, key, filename_prefix=PREFIX, download_image=download)}
        if protocol == 'images':
            try:
                first = result['data'][0]
                if not isinstance(result['data'], list) or not isinstance(first, dict) or 'error' in result:
                    raise ValueError()
                kind, value = ('base64', first['b64_json']) if first.get('b64_json') is not None else ('url', first['url'])
            except (KeyError, IndexError, TypeError, ValueError):
                raise RuntimeError('Expected data[0].b64_json or data[0].url from the images API.') from None
        else:
            if 'poll' in spec:
                result = model_poll.finish_job(result, spec['poll'], headers=headers, endpoint=spec['endpoint'])
            kind, value = spec['response']['type'], select_response(result, spec['response']['path'])
        if not isinstance(value, str) or not value:
            raise RuntimeError('Configured result must be a nonempty string of the declared response type.')
        if kind == 'text':
            ui = text_ui(value, key)
        elif kind == 'url':
            ui = image_ui(download(value), PREFIX)
        else:
            tensor = inline_image(value) if value[:5].lower() == 'data:' else base64_image(value)
            ui = image_ui(tensor, PREFIX)
        return {'ui': ui}
