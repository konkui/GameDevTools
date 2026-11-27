import { ToolPlaceholder } from '@gdk/ui';
import type { ToolProps } from '@gdk/tool-contracts';

export default function MapEditorPage({ host }: ToolProps = {}) {
  return (
    <ToolPlaceholder
      onBack={host?.onBack}
      title="地图编辑器"
      icon="map"
      hint="瓦片绘制 · 多图层 · 碰撞标记 · JSON 导出 —— 功能开发中"
    />
  );
}
