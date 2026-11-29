import { lazy } from 'react';
import type { ToolDefinition } from '@gdk/tool-contracts';

const manifest: ToolDefinition = {
  id: 'asset-generator',
  name: 'AI 美术生产',
  description: '按美术规范管理交付清单、候选版本、审核返工与正式素材交付。',
  icon: 'wand',
  accent: 'linear-gradient(135deg, #6366f1, #8b5cf6)',
  tags: [{ label: '美术生产', tone: 'purple' }],
  order: 15,
  component: lazy(() => import('./Page')),
};

export default manifest;
