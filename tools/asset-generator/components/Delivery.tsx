import { useEffect, useMemo, useState } from 'react';
import { Button, Chip } from '@gdk/ui';
import { getCategory, getDeliveryEntries, getDeliveryReadiness, getOfficialVersion, getOfficialVersionError, outputPath } from '../logic';
import type { ArtProject } from '../types';
import { AssetImage, EmptyState, ReviewChip } from './Common';

export function Delivery({ project, onExport }: { project: ArtProject; onExport: (selectedIds: Set<string>) => Promise<void> }) {
  const approved = useMemo(() => project.items.filter((item) => item.reviewStatus === 'approved' && item.officialVersionId), [project.items]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showIncomplete, setShowIncomplete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => setSelectedIds((current) => {
    const validIds = new Set(approved.map((item) => item.id));
    const retained = [...current].filter((id) => validIds.has(id));
    return new Set(retained.length || current.size ? retained : approved.map((item) => item.id));
  }), [approved]);
  const entries = getDeliveryEntries(project, selectedIds);
  const readiness = getDeliveryReadiness(project, entries);
  const visibleItems = showIncomplete ? project.items.filter((item) => !item.officialVersionId) : approved;
  const exportFiles = async () => {
    setBusy(true); setError('');
    try { await onExport(selectedIds); } catch (reason) { setError(reason instanceof Error ? reason.message : '导出失败。'); } finally { setBusy(false); }
  };
  return <section className="ag-delivery">
    <div className="ag-page-head"><div><h1>正式交付</h1><p>只导出人工确认的正式版本 · 候选与否决版保留在项目中</p></div><Button icon="library" onClick={() => setShowIncomplete((value) => !value)}>{showIncomplete ? '查看正式项' : '查看未完成项'}</Button></div>
    <div className="ag-metrics ag-delivery-metrics"><div className="ag-metric ag-primary"><span>本次可交付</span><strong>{readiness.valid.length}<small> / {project.items.length} 项</small></strong><div className="ag-progress"><i style={{ width: `${project.items.length ? readiness.valid.length / project.items.length * 100 : 0}%` }} /></div></div><div className="ag-metric ag-green"><span>已选正式项</span><strong>{entries.length}</strong><small>正式版本均已人工确认</small></div><div className="ag-metric ag-amber"><span>规格异常</span><strong>{readiness.invalid.length}</strong><small>异常项不会被打包</small></div><div className="ag-metric ag-red"><span>尚未完成</span><strong>{project.items.length - approved.length}</strong><small>将列入未完成清单</small></div></div>
    {approved.length === 0 ? <EmptyState title="还没有可交付的正式版本" detail="请先在美术工作区导入候选并人工确认通过。生成成功或导入成功都不等于验收通过。" /> : <div className="ag-delivery-body">
      <div className="ag-panel ag-table-panel"><div className="ag-table-tools"><Button active={!showIncomplete} onClick={() => setShowIncomplete(false)}>正式项 {approved.length}</Button><Button active={showIncomplete} onClick={() => setShowIncomplete(true)}>未完成项 {project.items.length - approved.length}</Button><span className="ag-spacer" /><small>已选择 {entries.length} 项</small></div>
        <div className="ag-table-scroll"><div className="ag-table ag-delivery-table"><div className="ag-tr ag-th"><span /><span>交付项</span><span>正式版本</span><span>人工审核</span><span>规格检查</span><span>输出路径</span></div>{visibleItems.map((item) => {
          const version = getOfficialVersion(item);
          const specError = version ? getOfficialVersionError(project, item, version) : undefined;
          return <div className="ag-tr" key={item.id}>{version ? <input type="checkbox" aria-label={`导出 ${item.name}`} checked={selectedIds.has(item.id)} onChange={() => setSelectedIds((current) => { const next = new Set(current); if (next.has(item.id)) next.delete(item.id); else next.add(item.id); return next; })} /> : <span />}<div className="ag-delivery-asset">{version && <AssetImage image={version.image} alt="" />}<div className="ag-item-name"><strong>{item.name}</strong><small>{item.code} · {getCategory(project, item)?.name}</small></div></div><span>{version?.label ?? '—'}</span><ReviewChip status={item.reviewStatus} />{version ? specError ? <Chip tone="amber">{specError}</Chip> : <Chip tone="green">通过</Chip> : <Chip tone="dim">待完成</Chip>}<code>{version ? outputPath(project, item, version) : '不纳入本次交付'}</code></div>;
        })}</div></div><div className="ag-table-foot">部分交付不会将项目标记为全部完成</div>
      </div>
      <aside className="ag-panel ag-export-panel"><h2>导出设置</h2><p>沿用项目与分类规范</p><dl><dt>引用规范</dt><dd>规范 v{project.spec.version}</dd><dt>命名模板</dt><dd><code>{project.spec.naming}</code></dd><dt>清单格式</dt><dd>delivery-manifest.json</dd><dt>打包格式</dt><dd>ZIP · 原始图片不重新压缩</dd></dl>
        {readiness.invalid.length > 0 && <div className="ag-warning"><b>{readiness.invalid.length} 个选中项规格异常</b>{readiness.invalid.map(({ entry, error }) => <p key={entry.itemId}>{project.items.find((item) => item.id === entry.itemId)?.name}：{error}</p>)}<small>请调整分类规范后重新检查，或取消选择异常项。</small></div>}
        {error && <div className="ag-error" role="alert">{error}</div>}
        <div className="ag-export-total"><span>本次打包</span><b>{readiness.valid.length} 张图片</b></div>
        <Button variant="primary" icon="download" disabled={busy || readiness.valid.length === 0} onClick={() => void exportFiles()}>{busy ? '正在打包…' : readiness.invalid.length ? '导出规格通过的正式项' : '导出正式素材 ZIP'}</Button>
        <small>清单会列出未交付项；浏览器下载已发起不代表引擎内验收完成。</small>
        {project.deliveries.length > 0 && <div className="ag-delivery-history"><h3>最近导出记录</h3>{project.deliveries.slice(-3).reverse().map((record) => <div key={record.id}><span>{record.filename}</span><small>{record.entries.length} 项 · {new Date(record.createdAt).toLocaleString()}</small></div>)}</div>}
      </aside>
    </div>}
  </section>;
}
