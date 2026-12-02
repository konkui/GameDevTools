import base64
import importlib
import json
import math
import os
import sys
import traceback
import unittest
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock, patch

import requests
from PIL import Image

# Load exactly the same custom-node package as ComfyUI, without starting a server.
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
package = importlib.import_module("custom_nodes.gdk-cloud-models")
hub = importlib.import_module(package.__name__ + ".nodes_hunyuan")
link = importlib.import_module(package.__name__ + ".nodes_tokenlink")
common = importlib.import_module(package.__name__ + ".cloud_io")


def raster(fmt="PNG", size=(2, 3)):
    output = BytesIO()
    image = Image.new("RGBA", size, (20, 40, 60, 128))
    if fmt == "JPEG":
        image = image.convert("RGB")
    image.save(output, format=fmt)
    return output.getvalue()


def data_uri(fmt="PNG"):
    return f"data:image/{fmt.lower()};base64," + base64.b64encode(raster(fmt)).decode("ascii")


class CloudNodeTest(unittest.TestCase):
    def setUp(self):
        self.env = self.enterContext(patch.object(os, "environ", {
            "TOKENHUB_API_KEY": "test-hub-key", "TOKENLINK_API_KEY": "test-link-key",
            "TOKENHUB_ART_2_API_KEY": "test-hub-art", "TOKENLINK_ART_2_API_KEY": "test-link-art",
        }))
        self.responses = []
        self.http = self.enterContext(patch.object(requests, "request", side_effect=self.request))
        self.save = Mock()
        self.file = {"filename": "test_00001_.png", "subfolder": "GameDevKit", "type": "output"}
        self.save.return_value.save_images.return_value = {"ui": {"images": [self.file]}, "result": ("unused",)}
        self.enterContext(patch.dict(sys.modules, {"nodes": SimpleNamespace(SaveImage=self.save)}))

    def queue(self, body, status=200):
        raw = body if isinstance(body, bytes) else json.dumps(body).encode()
        response = MagicMock(status_code=status)
        response.__enter__.return_value = response
        response.iter_content.return_value = [raw]
        self.responses.append(response)
        return response

    def request(self, method, url, **kwargs):
        response = self.responses.pop(0)
        kwargs["hooks"]["response"](response)
        return response

    def chat(self, message, slot="DEFAULT"):
        self.queue({"choices": [{"message": message}]})
        return link.GDKTokenLinkChat.execute("draw a tree", link.MODEL, slot).ui

    def test_registration_inputs_and_cache_behavior(self):
        self.assertIs(package.NODE_CLASS_MAPPINGS["GDKTokenLinkChat"], link.GDKTokenLinkChat)
        self.assertIs(package.NODE_CLASS_MAPPINGS["GDKHunyuanImage"], hub.GDKHunyuanImage)
        self.assertTrue(link.GDKTokenLinkChat.OUTPUT_NODE)
        for cls, hook in [(link.GDKTokenLinkChat, "fingerprint_inputs"), (hub.GDKHunyuanImage, "IS_CHANGED")]:
            inputs = cls.INPUT_TYPES()
            self.assertEqual(inputs["optional"]["credential_slot"][1]["default"], "DEFAULT")
            self.assertTrue(math.isnan(getattr(cls, hook)(prompt="same")))
        self.assertEqual(set(link.GDKTokenLinkChat.INPUT_TYPES()["required"]), {"prompt", "model"})

    def test_hunyuan_contract_and_unsigned_download(self):
        for slot, key in [("DEFAULT", "test-hub-key"), ("ART_2", "test-hub-art")]:
            with self.subTest(slot=slot):
                self.queue({"choices": [{"delta": {"image": {"url": "https://cdn.example/asset?signature=test"}}}]})
                self.queue(raster())
                result = hub.GDKHunyuanImage().generate("draw a tree", hub.MODEL, 256, 256, slot)
                post, get = self.http.call_args_list[-2:]
                self.assertEqual(post.args, ("POST", hub.ENDPOINT))
                self.assertEqual(post.kwargs["headers"], {"Authorization": f"Bearer {key}"})
                self.assertEqual(post.kwargs["json"], {"model": hub.MODEL, "size": "256x256", "messages": [
                    {"role": "user", "content": [{"type": "text", "text": "draw a tree"}]}]})
                self.assertFalse(post.kwargs["allow_redirects"])
                self.assertFalse(get.kwargs["allow_redirects"])
                self.assertNotIn("headers", get.kwargs)
                self.assertEqual(get.args, ("GET", "https://cdn.example/asset?signature=test"))
                self.assertEqual(tuple(result[0].shape), (1, 3, 2, 4))
                self.assertAlmostEqual(float(result[0][0, 0, 0, 3]), 128 / 255, places=5)

    def test_tokenlink_contract_and_selected_credentials(self):
        for slot, key in [("DEFAULT", "test-link-key"), ("ART_2", "test-link-art")]:
            with self.subTest(slot=slot):
                self.assertEqual(self.chat({"content": "only text"}, slot), {"text": ["only text"]})
                req = self.http.call_args
                self.assertEqual(req.args, ("POST", "https://tokenlink.woa.com/openapi/v1/chat/completions"))
                self.assertEqual(req.kwargs["headers"], {"Authorization": f"Bearer {key}"})
                self.assertEqual(req.kwargs["json"], {"model": "hy4-flash", "stream": False,
                                                     "messages": [{"role": "user", "content": "draw a tree"}]})
                self.assertFalse(req.kwargs["allow_redirects"])
                self.assertTrue(all(0 < t <= 300 for t in req.kwargs["timeout"]))
        self.save.assert_not_called()

    def test_slots_never_fall_back(self):
        for provider, generate in [("TOKENLINK", lambda s: link.GDKTokenLinkChat.execute("tree", link.MODEL, s)),
                                   ("TOKENHUB", lambda s: hub.GDKHunyuanImage().generate("tree", hub.MODEL, 256, 256, s))]:
            for slot, suffix in [("ART_2", "ART_2_API_KEY"), ("DEFAULT", "API_KEY")]:
                name = f"{provider}_{suffix}"
                with self.subTest(name=name), patch.dict(self.env, {name: "  "}):
                    with self.assertRaisesRegex(RuntimeError, name):
                        generate(slot)
            for bad in ["", "art", "ART-1", "../KEY", "ART\n", "A" * 25, None]:
                with self.subTest(slot=bad), self.assertRaisesRegex(ValueError, "Invalid credential slot"):
                    generate(bad)
        self.http.assert_not_called()

    def test_reject_unknown_model_and_blank_prompt_before_network(self):
        for prompt, model in [("\t", link.MODEL), ("ok", "private-response-token")]:
            with self.assertRaises(ValueError) as exc:
                link.GDKTokenLinkChat.execute(prompt, model)
            self.assertNotIn("private-response-token", str(exc.exception))
        self.http.assert_not_called()

    def test_redacted_failure_without_body_or_chained_secrets(self):
        for code in [301, 307, 401, 429, 500]:
            response = self.queue(b"Authorization: Bearer test-link-key; private detail", code)
            with self.subTest(code=code), self.assertRaisesRegex(RuntimeError, f"HTTP {code}") as exc:
                link.GDKTokenLinkChat.execute("tree", link.MODEL)
            response.iter_content.assert_not_called()
            response.close.assert_called_once()
            self.assertNotIn("private", str(exc.exception))
            self.assertNotIn("test-link-key", str(exc.exception))
        for failure in [requests.Timeout, requests.ConnectionError, requests.exceptions.InvalidURL]:
            self.http.side_effect = failure("Authorization: Bearer test-link-key; private detail")
            with self.assertRaises(RuntimeError) as exc:
                link.GDKTokenLinkChat.execute("tree", link.MODEL)
            self.assertNotIn("test-link-key", "".join(traceback.format_exception(exc.exception)))
            self.assertNotIn("private detail", str(exc.exception))

    def test_invalid_json_and_shapes_do_not_echo_remote_response(self):
        for body in [b"<html>private detail</html>", {"error": "private detail"}, {"choices": []},
                     {"choices": [{"message": "private detail"}]},
                     {"choices": [{"message": {"content": "private detail"}}], "error": "private detail"}]:
            self.queue(body)
            with self.assertRaises(RuntimeError) as exc:
                link.GDKTokenLinkChat.execute("tree", link.MODEL)
            self.assertNotIn("private detail", str(exc.exception))

    def test_typed_text_is_bounded_and_never_evaluated(self):
        text = self.chat({"content": [{"type": "text", "text": "```python\nraise RuntimeError()\n```"},
                                      {"type": "output_text", "text": "<svg/>\0" + "草" * link.MAX_TEXT}]})["text"][0]
        self.assertTrue(text.startswith("```python\nraise RuntimeError()\n```\n<svg/>"))
        self.assertEqual(len(text), link.MAX_TEXT)
        self.assertTrue(text.endswith("…"))
        self.assertNotIn("\0", text)
        self.save.assert_not_called()

    def test_text_containing_auth_is_withheld(self):
        for text in ["Authorization: Bearer test-link-key", "prefix test-link-key", "Bearer different-sensitive-string"]:
            with self.assertRaises(RuntimeError) as exc:
                self.chat({"content": text})
            self.assertNotIn(text, str(exc.exception))
            self.assertNotIn("test-link-key", str(exc.exception))

    def test_native_inline_rasters_are_saved_as_local_output_only(self):
        cases = [
            {"content": data_uri("PNG")},
            {"content": [{"type": "text", "text": "caption"},
                         {"type": "image_url", "image_url": {"url": data_uri("JPEG")}}]},
            {"content": None, "images": [{"type": "image_url", "image_url": {"url": data_uri("WEBP")}}]},
        ]
        for message in cases:
            ui = self.chat(message)
            self.assertEqual(ui, {"images": [self.file]})
            args, kwargs = self.save.return_value.save_images.call_args
            self.assertEqual(kwargs, {"filename_prefix": "GameDevKit/TokenLink"})
            self.assertEqual(tuple(args[0].shape), (1, 3, 2, 4))
        self.assertEqual(self.http.call_count, 3)

    def test_remote_image_link_is_never_fetched(self):
        ref = {"type": "image_url", "image_url": {"url": "https://remote.example/private.png"}}
        self.assertEqual(self.chat({"content": "text only", "images": [ref]}), {"text": ["text only"]})
        with self.assertRaisesRegex(RuntimeError, "external images are not fetched"):
            self.chat({"content": [ref]})
        self.assertEqual(self.http.call_count, 2)
        self.save.assert_not_called()

    def test_invalid_inline_images_fail_closed(self):
        for value in ["data:image/png;base64,wrong$", "data:image/png;base64,PHN2Zy8+",
                      data_uri().replace("image/png", "image/jpeg"), "data:image/svg+xml;base64,PHN2Zy8+",
                      data_uri()[:-16]]:
            with self.assertRaises(RuntimeError):
                self.chat({"content": value})
        with patch.object(common, "MAX_PIXELS", 5), self.assertRaisesRegex(RuntimeError, "oversized image"):
            self.chat({"content": data_uri()})
        with patch.object(link, "MAX_IMAGE_BYTES", 4), self.assertRaisesRegex(RuntimeError, "size limit"):
            self.chat({"content": data_uri()})
        with patch.object(link, "MAX_RESPONSE_BYTES", 40), self.assertRaisesRegex(RuntimeError, "size limit"):
            self.chat({"content": "valid but too large"})
        self.save.assert_not_called()

    def test_hunyuan_signed_url_not_exposed_on_download_failure(self):
        self.queue({"choices": [{"delta": {"image": {"url": "https://cdn.example/private?signature=test"}}}]})
        response = self.queue(b"test-hub-key", 403)
        with self.assertRaisesRegex(RuntimeError, "HTTP 403") as exc:
            hub.GDKHunyuanImage().generate("draw a tree", hub.MODEL, 256, 256)
        self.assertNotIn("private", str(exc.exception))
        self.assertNotIn("test-hub-key", str(exc.exception))
        response.iter_content.assert_not_called()


if __name__ == "__main__":
    unittest.main()
