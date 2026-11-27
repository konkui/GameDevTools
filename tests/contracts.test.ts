import { describe, expect, it } from 'vitest';
import { isAssetTransfer } from '../packages/tool-contracts/src/index';

const image = { name: 'item', mime: 'image/png', width: 2, height: 2, content: new Blob(['png'], { type: 'image/png' }) };

describe('素材交换协议', () => {
  it('支持图片以及携带时长、归一化锚点的帧序列', () => {
    expect(isAssetTransfer({ contractVersion: 1, requestId: 'a', kind: 'image', image })).toBe(true);
    expect(isAssetTransfer({ contractVersion: 1, requestId: 'b', kind: 'frame-sequence', frames: [
      { image, durationMs: 80, anchor: { x: 0.5, y: 1 } },
    ] })).toBe(true);
  });
  it('拒绝未来版本、URL代替内容和非法元数据', () => {
    expect(isAssetTransfer({ contractVersion: 2, requestId: 'a', kind: 'image', image })).toBe(false);
    expect(isAssetTransfer({ contractVersion: 1, requestId: 'a', kind: 'image', image: { ...image, content: 'blob:test' } })).toBe(false);
    expect(isAssetTransfer({ contractVersion: 1, requestId: 'b', kind: 'frame-sequence', frames: [
      { image, durationMs: -1, anchor: { x: 0, y: 2 } },
    ] })).toBe(false);
  });
});
