from urllib.parse import urlsplit

from .cloud_io import MAX_PIXELS, post_json, provider_key, raster_tensor, request_bytes

ENDPOINT = "https://tokenhub.tencentmaas.com/v1/wand/hunyuan-image/v35-generation"
MODEL = "hy-image-v3.5-preview"


class GDKHunyuanImage:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "prompt": ("STRING", {"multiline": True, "default": ""}),
                "model": ([MODEL], {"default": MODEL}),
                "width": ("INT", {"default": 1024, "min": 256, "max": 8192, "step": 16}),
                "height": ("INT", {"default": 1024, "min": 256, "max": 8192, "step": 16}),
            },
            "optional": {"credential_slot": ("STRING", {"default": "DEFAULT"})},
        }

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "generate"
    CATEGORY = "GameDevKit/cloud"

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        return float("nan")

    def generate(self, prompt: str, model: str, width: int, height: int, credential_slot: str = "DEFAULT"):
        if not prompt.strip():
            raise ValueError("Prompt is required.")
        if model != MODEL:
            raise ValueError("Unsupported Hunyuan image model.")
        if width * height > MAX_PIXELS:
            raise ValueError("Width x height must not exceed 16,777,216 pixels.")
        key = provider_key("TOKENHUB", credential_slot)
        result = post_json("TokenHub", ENDPOINT, key, {
            "model": model,
            "size": f"{width}x{height}",
            "messages": [{"role": "user", "content": [{"type": "text", "text": prompt}]}],
        }, limit=1024 * 1024, timeout=300)
        try:
            image_url = result["choices"][0]["delta"]["image"]["url"]
            if not isinstance(image_url, str) or len(image_url) > 16_384:
                raise ValueError()
            parts = urlsplit(image_url)
            if parts.scheme != "https" or not parts.hostname or parts.username is not None or parts.password is not None:
                raise ValueError()
        except (KeyError, IndexError, TypeError, ValueError):
            raise RuntimeError("TokenHub response did not contain a valid HTTPS image URL.") from None

        # TokenHub supplies a temporary signed URL. Never attach the API credential to it.
        raw = request_bytes("TokenHub image download", "GET", image_url, limit=64 * 1024 * 1024, timeout=120)
        return (raster_tensor(raw),)
