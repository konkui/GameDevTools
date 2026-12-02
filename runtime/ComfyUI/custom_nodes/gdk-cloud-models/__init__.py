from .nodes_configured import GDKConfiguredModel
from .nodes_hunyuan import GDKHunyuanImage
from .nodes_tokenlink import GDKTokenLinkChat

NODE_CLASS_MAPPINGS = {
    "GDKConfiguredModel": GDKConfiguredModel, "GDKHunyuanImage": GDKHunyuanImage, "GDKTokenLinkChat": GDKTokenLinkChat,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "GDKConfiguredModel": "GameDevKit · Configured Model",
    "GDKHunyuanImage": "GameDevKit · Tencent Hunyuan Image",
    "GDKTokenLinkChat": "GameDevKit · TokenLink Hy4 Flash",
}

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS"]
