/** 保存到素材库对话框：名称 + 标签 */
import { useState } from 'react';
import { Button, Modal } from '@gdk/ui';
import { useLibraryStore } from '../library';
import { useAnimatorStore } from '../store';
import { useToolHost } from '@gdk/tool-contracts/react';

export function SaveLibraryDialog({ onClose }: { onClose: () => void }) {
  const projectName = useAnimatorStore((s) => s.projectName);
  const serialize = useAnimatorStore((s) => s.serialize);
  const setLeftTab = useAnimatorStore((s) => s.setLeftTab);
  const save = useLibraryStore((s) => s.save);
  const [name, setName] = useState(projectName);
  const [tags, setTags] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { onActivity } = useToolHost();

  const onSave = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const project = serialize();
      if (name.trim()) project.name = name.trim();
      const tagList = tags.split(/[,，\s]+/).map((t) => t.trim()).filter(Boolean);
      const id = await save(project, tagList);
      onActivity?.({
        id: `animlib:${id}`,
        name: project.name,
        resourceId: id,
        detail: `${project.frames.length} 帧`,
      });
      setLeftTab('library');
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="保存到素材库"
      onClose={onClose}
      width={400}
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" onClick={onSave} disabled={busy}>
            {busy ? '保存中…' : '保存'}
          </Button>
        </>
      }
    >
      <div className="field-row">
        <span className="k">名称</span>
        <input
          className="input"
          style={{ width: 220, textAlign: 'left' }}
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoFocus
        />
      </div>
      <div className="field-row">
        <span className="k">标签</span>
        <input
          className="input"
          style={{ width: 220, textAlign: 'left' }}
          placeholder="如：像素, 史莱姆, 待机"
          value={tags}
          onChange={(e) => setTags(e.target.value)}
        />
      </div>
      <div style={{ fontSize: 11.5, color: 'var(--text-faint)' }}>
        标签便于以后检索，也会写进给 AI 的文字描述里
      </div>
      {error && <div role="alert" style={{ color: 'var(--red)', marginTop: 8 }}>{error}</div>}
    </Modal>
  );
}
