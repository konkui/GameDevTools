import base64
import binascii
import re

from comfy_api.latest import io

from .cloud_io import post_json, provider_key, raster_tensor

ENDPOINT = "https://tokenlink.woa.com/openapi/v1/chat/completions"
MODEL = "hy4-flash"
MAX_IMAGE_BYTES = 8 * 1024 * 1024
MAX_RESPONSE_BYTES = 12 * 1024 * 1024
MAX_TEXT = 8192
DATA_IMAGE = re.compile(r"data:image/(png|jpeg|webp);base64,", re.IGNORECASE | re.ASCII)
BEARER = re.compile(r"\bBearer[ \t]+[^\s,;\"'<>]+", re.IGNORECASE | re.ASCII)


def base64_image(value, expected_format=None):
    if len(value) > 4 * ((MAX_IMAGE_BYTES + 2) // 3):
        raise RuntimeError("Inline image exceeds the size limit.")
    try:
        raw = base64.b64decode(value, validate=True)
    except (ValueError, binascii.Error):
        raise RuntimeError("Invalid base64 image data.") from None
    if len(raw) > MAX_IMAGE_BYTES:
        raise RuntimeError("Inline image exceeds the size limit.")
    return raster_tensor(raw, expected_format=expected_format)


def inline_image(value):
    match = DATA_IMAGE.match(value)
    if not match:
        raise RuntimeError("Unsupported inline image format.")
    return base64_image(value[match.end():], match[1].upper())


def image_ui(tensor, filename_prefix):
    from nodes import SaveImage

    return SaveImage().save_images(tensor, filename_prefix=filename_prefix)["ui"]


def text_ui(value, key):
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff]", "", value).strip()
    if (key and key in text) or BEARER.search(text):
        raise RuntimeError("Model returned credential-like text; output withheld.")
    if not text:
        raise RuntimeError("Model returned no displayable text.")
    return {"text": [text if len(text) <= MAX_TEXT else text[:MAX_TEXT - 1] + "…"]}


def message_ui(result, key, *, filename_prefix="GameDevKit/TokenLink", download_image=None):
    try:
        if not isinstance(result, dict) or "error" in result or not isinstance(result["choices"], list):
            raise ValueError()
        message = result["choices"][0]["message"]
        if not isinstance(message, dict):
            raise ValueError()
    except (ValueError, KeyError, IndexError, TypeError):
        raise RuntimeError("Model did not return a chat message.") from None

    text_parts = []
    image_data = None

    def accept(value, *, text_allowed):
        nonlocal image_data
        if not isinstance(value, str):
            return
        value = value.strip()
        if value[:5].lower() == "data:" or (download_image and not text_allowed and value):
            if image_data is None:
                image_data = value
        elif text_allowed and value:
            text_parts.append(value)

    def image_part(part):
        if isinstance(part, dict):
            ref = part.get("image_url")
            accept(ref.get("url") if isinstance(ref, dict) else ref, text_allowed=False)

    content = message.get("content")
    if isinstance(content, str):
        accept(content, text_allowed=True)
    elif isinstance(content, list):
        if len(content) > 64:
            raise RuntimeError("Model returned too many message parts.")
        for part in content:
            if not isinstance(part, dict):
                continue
            if part.get("type") in ("text", "output_text"):
                accept(part.get("text"), text_allowed=True)
            elif part.get("type") == "image_url":
                image_part(part)

    images = message.get("images")
    if isinstance(images, list):
        if len(images) > 64:
            raise RuntimeError("Model returned too many image parts.")
        for part in images:
            image_part(part)
    if image_data is not None:
        tensor = inline_image(image_data) if image_data[:5].lower() == "data:" else download_image(image_data)
        return image_ui(tensor, filename_prefix)
    if not text_parts:
        if download_image is None:
            raise RuntimeError("Model returned neither text nor an inline image; external images are not fetched.")
        raise RuntimeError("Model returned neither text nor a supported image part.")
    return text_ui("\n".join(text_parts), key)


class GDKTokenLinkChat(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="GDKTokenLinkChat", display_name="GameDevKit · TokenLink Hy4 Flash", category="GameDevKit/cloud",
            is_output_node=True,
            inputs=[
                io.String.Input("prompt", multiline=True, default=""),
                io.Combo.Input("model", options=[MODEL], default=MODEL),
                io.String.Input("credential_slot", optional=True, default="DEFAULT"),
            ], outputs=[],
        )

    @classmethod
    def fingerprint_inputs(cls, **kwargs):
        return float("nan")  # V3 equivalent of IS_CHANGED; each confirmed request is independent.

    @classmethod
    def execute(cls, prompt: str, model: str, credential_slot: str = "DEFAULT"):
        if not isinstance(prompt, str) or not prompt.strip():
            raise ValueError("Prompt is required.")
        if model != MODEL:
            raise ValueError("Unsupported TokenLink chat model.")
        key = provider_key("TOKENLINK", credential_slot)
        result = post_json("TokenLink", ENDPOINT, key, {
            "model": MODEL, "messages": [{"role": "user", "content": prompt}], "stream": False,
        }, limit=MAX_RESPONSE_BYTES, timeout=180)
        return io.NodeOutput(ui=message_ui(result, key))
