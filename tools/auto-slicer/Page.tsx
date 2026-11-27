import { ToolPlaceholder } from '@gdk/ui';
import type { ToolProps } from '@gdk/tool-contracts';

export default function AutoSlicerPage({ host }: ToolProps = {}) {
  return (
    <ToolPlaceholder
      onBack={host?.onBack}
      title="自动切割"
      icon="scissors"
      hint="透明连通区域识别 · 批量拆分导出 —— 功能开发中"
    />
  );
}
