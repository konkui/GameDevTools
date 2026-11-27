import { ToolPlaceholder } from '@gdk/ui';
import type { ToolProps } from '@gdk/tool-contracts';

export default function BgRemoverPage({ host }: ToolProps = {}) {
  return (
    <ToolPlaceholder
      onBack={host?.onBack}
      title="图片去背景"
      icon="wand"
      hint="AI 模型浏览器本地运行，一键透明化 —— 功能开发中"
    />
  );
}
