import json
import os
import re
from io import BytesIO

import numpy as np
import requests
import torch
from PIL import Image

MAX_PIXELS = 16_777_216
RASTER_FORMATS = ("PNG", "JPEG", "WEBP")


def provider_key(provider, slot):
    if not isinstance(slot, str) or not re.fullmatch(r"[A-Z][A-Z0-9_]{0,23}", slot):
        raise ValueError("Invalid credential slot. Use 1–24 uppercase letters, digits or underscores, starting with a letter.")
    name = f"{provider}_API_KEY" if slot == "DEFAULT" else f"{provider}_{slot}_API_KEY"
    return environment_key(name)


def environment_key(name):
    key = os.environ.get(name, "").strip()
    if not key:
        raise RuntimeError(f"{name} is not configured in runtime/ComfyUI/.env.")
    if not key.isascii() or any(not 33 <= ord(c) <= 126 for c in key):
        raise RuntimeError(f"Invalid credential configured for {name}.")
    return key


def request_bytes(service, method, url, *, limit, timeout, **kwargs):
    # Reject redirects before requests prepares a follow-up (and consumes its body).
    def check_status(response, **_):
        if not 200 <= response.status_code < 300:
            response.close()
            raise RuntimeError(f"{service}: HTTP {response.status_code}.")

    # Plain HTTP is used only by configured literal-loopback endpoints. Never hand these off to an environment proxy.
    if url.lower().startswith('http://'):
        kwargs['proxies'] = {'http': None, 'https': None, 'all': None}
    # Explicit auth also prevents requests from substituting a user's .netrc credentials.
    try:
        with requests.request(method, url, stream=True, allow_redirects=False, timeout=(10, timeout),
                              hooks={"response": check_status}, auth=lambda request: request, **kwargs) as response:
            body = bytearray()
            for chunk in response.iter_content(chunk_size=64 * 1024):
                if len(body) + len(chunk) > limit:
                    raise RuntimeError(f"{service}: response exceeds the size limit.")
                body.extend(chunk)
            return body
    except requests.Timeout:
        raise RuntimeError(f"{service}: request timed out.") from None
    except (requests.RequestException, OSError, ValueError):
        raise RuntimeError(f"{service}: network request failed.") from None


def post_json(service, url, key, payload, *, limit, timeout):
    return post_json_headers(service, url, {"Authorization": f"Bearer {key}"}, payload, limit=limit, timeout=timeout)


def post_json_headers(service, url, headers, payload, *, limit, timeout):
    raw = request_bytes(service, "POST", url, headers=headers, json=payload, limit=limit, timeout=timeout)
    try:
        return json.loads(raw)
    except (ValueError, RecursionError):
        raise RuntimeError(f"{service}: invalid JSON response.") from None


def raster_tensor(raw, expected_format=None):
    # Restrict Pillow's decoders before opening; verify the container and then fully decode pixels.
    try:
        with Image.open(BytesIO(raw), formats=RASTER_FORMATS) as image:
            if expected_format and image.format != expected_format:
                raise ValueError()
            if image.width * image.height > MAX_PIXELS or max(image.size) > 8192 or getattr(image, "is_animated", False):
                raise ValueError()
            image.verify()
        with Image.open(BytesIO(raw), formats=RASTER_FORMATS) as image:
            pixels = np.asarray(image.convert("RGBA"), dtype=np.float32)
    except Exception:
        # Codec errors may contain arbitrary input bytes. Never return them in ComfyUI history.
        raise RuntimeError("Invalid, animated or oversized image; expected a static PNG, JPEG or WebP.") from None
    pixels /= 255.0
    return torch.from_numpy(pixels).unsqueeze(0)
