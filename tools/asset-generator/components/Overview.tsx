import { useMemo, useState } from 'react';
import { Button, Chip, Icon } from '@gdk/ui';
import { getCategory, getOfficialVersion, getProjectStats, isApprovalSpecStale } from '../logic';
import type { ArtProject, ReviewStatus } from '../types';
import { EmptyState, ReviewChip } from './Common';

interface OverviewProps {
  project: ArtProject;
  selectedItemId?: string;
  selectedIds: Set<string>;
  onSelectItem: (id: string) => void;
  onToggleItem: (id: string) => void;
  onOpenStudio: () => void;
  onAddItem: () => void;
  onEditSpec: () => void;
  onNewBatch: () => void;
  onLoadExample: () => void;
}

export function Overview({ project, selectedItemId, selectedIds, onSelectItem, onToggleItem, onOpenStudio, onAddItem, onEditSpec, onNewBatch, onLoadExample }: OverviewProps) {
  const [categoryId, setCategoryId] = useState('all');
  const [status, setStatus] = useState<'all' | ReviewStatus>('all');
  const [query, setQuery] = useState('');
  const stats = getProjectStats(project);
  const selected = project.items.find((item) => item.id === selectedItemId);
  const filtered = useMemo(() => project.items.filter((item) => {
    if (categoryId !== 'all' && item.categoryId !== categoryId) return false;
    if (status !== 'all' && item.reviewStatus !== status) return false;
    const haystack = `${item.code} ${item.name} ${item.difference}`.toLowerCase();
    return haystack.includes(query.trim().toLowerCase());
  }), [project.items, categoryId, status, query]);
  const latestBatch = project.batches[project.batches.length - 1];
  return <section className="ag-overview">
    <div className="ag-page-head"><div><h1>{project.name}</h1><p>{stats.total} 个独立交付项 · {project.categories.length} 个分类 · 先审样，再分批制作</p></div><Button icon="sheet" onClick={onEditSpec}>美术规范 v{project.spec.version}</Button><Button variant="primary" icon="plus" onClick={onNewBatch} disabled={stats.total === 0}>新建制作批次</Button></div>
    <div className="ag-metrics">
      <div className="ag-metric ag-primary"><span>整体交付进度</span><strong>{stats.approved}<small> / {stats.total} 项已通过</small></strong><div className="ag-progress"><i style={{ width: `${stats.total ? stats.approved / stats.total * 100 : 0}%` }} /></div></div>
      <div className="ag-metric"><span>制作基准</span><strong>{stats.baselines}</strong><small>人工确认的样稿</small></div>
      <div className="ag-metric ag-green"><span>已通过</span><strong>{stats.approved}</strong><small>均有正式版本</small></div>
      <div className="ag-metric ag-amber"><span>待审核</span><strong>{stats.pending}</strong><small>等待人工确认</small></div>
      <div className="ag-metric ag-red"><span>需修改</span><strong>{stats.rework}</strong><small>旧正式版保持不变</small></div>
    </div>
    {project.items.length === 0 ? <EmptyState title="先建立一份明确的交付清单" detail="手动添加交付项，或载入仅含需求的森林示例。示例不会伪造候选图、审核结果或交付进度。" action={<div className="ag-empty-actions"><Button variant="primary" icon="plus" onClick={onAddItem}>添加交付项</Button><Button icon="library" onClick={onLoadExample}>载入森林需求示例</Button></div>} /> : <>
      <div className="ag-overview-body">
        <aside className="ag-panel ag-filters">
          <div className="ag-filter-title">素材分类</div>
          <button className={categoryId === 'all' ? 'on' : ''} onClick={() => setCategoryId('all')}>全部交付项<span>{project.items.length}</span></button>
          {project.categories.map((category) => <button key={category.id} className={categoryId === category.id ? 'on' : ''} onClick={() => setCategoryId(category.id)}>{category.name}<span>{project.items.filter((item) => item.categoryId === category.id).length}</span></button>)}
          <div className="ag-filter-title">审核状态</div>
          {(['all', 'approved', 'pending', 'changes-requested', 'not-ready'] as const).map((value) => <button key={value} className={status === value ? 'on' : ''} onClick={() => setStatus(value)}>{value === 'all' ? '全部状态' : value === 'approved' ? '已通过' : value === 'pending' ? '待审核' : value === 'changes-requested' ? '需修改' : '未审核'}<span>{value === 'all' ? project.items.length : project.items.filter((item) => item.reviewStatus === value).length}</span></button>)}
          <Button icon="plus" onClick={onAddItem}>添加交付项</Button>
        </aside>
        <div className="ag-panel ag-table-panel">
          <div className="ag-table-tools"><label className="ag-search"><Icon name="eye" size={14} /><input aria-label="搜索交付项" placeholder="搜索编号、名称或差异" value={query} onChange={(e) => setQuery(e.target.value)} /></label><span>{filtered.length} / {project.items.length} 项</span><span className="ag-spacer" /><small>候选不计入交付完成数</small></div>
          <div className="ag-table-scroll"><div className="ag-table ag-item-table">
            <div className="ag-tr ag-th"><span /><span>交付项</span><span>差异要求</span><span>制作状态</span><span>审核状态</span><span>正式版本</span></div>
            {filtered.map((item) => {
              const official = getOfficialVersion(item);
              return <div key={item.id} className={`ag-tr ${selectedItemId === item.id ? 'selected' : ''}`} onClick={() => onSelectItem(item.id)}>
                <input type="checkbox" aria-label={`选择 ${item.name}`} checked={selectedIds.has(item.id)} onClick={(e) => e.stopPropagation()} onChange={() => onToggleItem(item.id)} disabled={item.reviewStatus === 'approved'} />
                <div className="ag-item-name"><strong>{item.name}</strong><small>{item.code} · {getCategory(project, item)?.name}</small></div>
                <span className="ag-dim">{item.difference || '沿用分类规范'}</span>
                <Chip tone={item.versions.length ? 'purple' : item.plannedBatchId ? 'amber' : 'dim'}>{item.versions.length ? `${item.versions.length} 个候选` : item.plannedBatchId ? '已列入批次' : '待制作'}</Chip>
                <ReviewChip status={item.reviewStatus} />
                <span>{official ? official.label : '—'}{item.baseline && <small className="ag-baseline">基准</small>}{isApprovalSpecStale(project, item) && <small className="ag-stale">规范变更</small>}</span>
              </div>;
            })}
          </div></div>
          <div className="ag-table-foot">已选择 {selectedIds.size} 项 · 已通过项默认跳过</div>
        </div>
        <aside className="ag-panel ag-item-detail">{selected ? <>
          <div className="ag-detail-head"><div><h2>{selected.name}</h2><span>{selected.code} · {getCategory(project, selected)?.name}</span></div><ReviewChip status={selected.reviewStatus} /></div>
          <dl><dt>实际用途</dt><dd>{selected.usage || '未填写'}</dd><dt>差异要求</dt><dd>{selected.difference || '沿用分类规范'}</dd><dt>分类规格</dt><dd>{getCategory(project, selected)?.width}×{getCategory(project, selected)?.height} · {getCategory(project, selected)?.format.toUpperCase()}</dd><dt>候选 / 返工</dt><dd>{selected.versions.length} / {selected.reworkOrders.length}</dd><dt>正式版本</dt><dd>{getOfficialVersion(selected)?.label ?? '尚未确认'}</dd></dl>
          {isApprovalSpecStale(project, selected) && <div className="ag-warning">规范已变更为 v{project.spec.version}，此正式版本需要重新人工审核。</div>}
          {selected.reworkOrders.some((order) => order.status === 'open') && <div className="ag-warning"><b>{selected.reworkOrders.find((order) => order.status === 'open')?.problem}</b><br />{selected.reworkOrders.find((order) => order.status === 'open')?.changeRequest}</div>}
          <Button variant="primary" icon="eye" onClick={onOpenStudio}>打开美术工作区</Button>
        </> : <EmptyState title="选择一个交付项" detail="查看要求、候选、返工和正式版本。" />}</aside>
      </div>
      <div className="ag-batch-bar">{latestBatch ? <><Chip tone="purple">批次计划</Chip><b>{latestBatch.itemIds.length} 个交付项</b><span>{latestBatch.modelProfileId ? `模型：${project.modelProfiles?.find((profile) => profile.id === latestBatch.modelProfileId)?.name ?? '未知配置'}` : '未指定模型'} · 每项 {latestBatch.candidateLimit} 个候选 · 最多 {latestBatch.attemptLimit} 次尝试</span><span className="ag-spacer" /><small>工作流执行未配置 · 可手动导入候选</small></> : <><Icon name="sheet" /><span>尚未创建制作批次。先选择代表性交付项审样，再安排剩余制作。</span></>}</div>
    </>}
  </section>;
}
