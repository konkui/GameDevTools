import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent } from 'react';
import { Button, Chip, Icon } from '@gdk/ui';
import { getCategory, getOfficialVersion, getVersionSpecError, isApprovalSpecStale } from '../logic';
import type { ArtProject, ReferencePurpose, RegionAnnotation } from '../types';
import { AssetImage, EmptyState, ReviewChip } from './Common';

interface StudioProps {
  project: ArtProject;
  itemId?: string;
  onSelectItem: (id: string) => void;
  onImportVersion: (file: File) => Promise<void>;
  onApprove: (versionId: string) => void;
  onRework: (versionId: string, region?: RegionAnnotation) => void;
  onToggleBaseline: () => void;
  onImportReference: (file: File, purpose: ReferencePurpose) => Promise<void>;
  onGenerate: (modelProfileId: string) => Promise<{ text: string; promptId: string } | void>;
}

const purposeLabels: Record<ReferencePurpose, string> = { style: '风格', shape: '造型', color: '颜色', viewpoint: '视角', material: '材质', negative: '负面参考' };

function clamp(value: number, min = 0, max = 1) { return Math.max(min, Math.min(max, value)); }

export function Studio({ project, itemId, onSelectItem, onImportVersion, onApprove, onRework, onToggleBaseline, onImportReference, onGenerate }: StudioProps) {
  const item = project.items.find((candidate) => candidate.id === itemId) ?? project.items[0];
  const [selectedVersionId, setSelectedVersionId] = useState<string>();
  const [scale, setScale] = useState(0.85);
  const [offset, setOffset] = useState({ x: 15, y: 15 });
  const [panning, setPanning] = useState<{ x: number; y: number; startX: number; startY: number }>();
  const [annotate, setAnnotate] = useState(false);
  const [region, setRegion] = useState<RegionAnnotation>();
  const [draftRegion, setDraftRegion] = useState<RegionAnnotation>();
  const [referencePurpose, setReferencePurpose] = useState<ReferencePurpose>('style');
  const [busy, setBusy] = useState(false);
  const [cloudBusy, setCloudBusy] = useState(false);
  const [modelProfileId, setModelProfileId] = useState('');
  const [error, setError] = useState('');
  const [cloudResponse, setCloudResponse] = useState<{ itemId: string; profileId: string } & ({ text: string; promptId: string } | { error: string })>();
  const versionInput = useRef<HTMLInputElement>(null);
  const referenceInput = useRef<HTMLInputElement>(null);
  const selectedVersion = item?.versions.find((version) => version.id === selectedVersionId) ?? item?.versions[item.versions.length - 1];
  const official = item ? getOfficialVersion(item) : undefined;
  const category = item ? getCategory(project, item) : undefined;
  const cloudProfiles = (project.modelProfiles ?? []).filter((profile) => (profile.kind === 'cloud-image-api' && profile.nodeType === 'GDKHunyuanImage') || (profile.kind === 'cloud-multimodal-api' && ['GDKConfiguredModel', 'GDKTokenLinkChat'].includes(profile.nodeType)));
  const selectedProfile = cloudProfiles.find((profile) => profile.id === modelProfileId);
  const imageOnly = selectedProfile?.nodeType === 'GDKHunyuanImage';
  const response = cloudResponse && cloudResponse.itemId === item?.id && cloudResponse.profileId === selectedProfile?.id ? cloudResponse : undefined;

  useEffect(() => {
    setSelectedVersionId(item?.versions[item.versions.length - 1]?.id);
    setRegion(undefined);
    setAnnotate(false);
  }, [item?.id, item?.versions.length]);

  if (!item) return <EmptyState title="还没有交付项" detail="请先在生产总览建立交付清单。" />;

  const importVersion = async (file?: File) => {
    if (!file) return;
    setBusy(true); setError('');
    try { await onImportVersion(file); } catch (reason) { setError(reason instanceof Error ? reason.message : '图片导入失败。'); } finally { setBusy(false); }
  };
  const importReference = async (file?: File) => {
    if (!file) return;
    setBusy(true); setError('');
    try { await onImportReference(file, referencePurpose); } catch (reason) { setError(reason instanceof Error ? reason.message : '参考图导入失败。'); } finally { setBusy(false); }
  };
  const generateCloud = async () => {
    if (!selectedProfile) return;
    const binding = selectedProfile.nodeType === 'GDKConfiguredModel' ? `服务端配置：${selectedProfile.model}` : `模型：${selectedProfile.model}，凭据别名：${selectedProfile.credentialSlot ?? 'DEFAULT'}`;
    if (!window.confirm(`将通过 ${selectedProfile.name}（${binding}）处理「${item.name}」。${imageOnly ? '生成 1 个图像候选。' : '实际返回图片才添加候选；仅返回文本时只展示文本。'}提示词会发送到所选服务，可能产生费用。是否继续？`)) return;
    setCloudBusy(true); setError(''); setCloudResponse(undefined);
    const scope = { itemId: item.id, profileId: selectedProfile.id };
    try {
      const result = await onGenerate(selectedProfile.id);
      if (result) setCloudResponse({ ...scope, ...result });
    } catch (reason) { setCloudResponse({ ...scope, error: reason instanceof Error ? reason.message : '云端生成失败。' }); }
    finally { setCloudBusy(false); }
  };
  const startPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('.ag-canvas-card')) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setPanning({ x: event.clientX, y: event.clientY, startX: offset.x, startY: offset.y });
  };
  const movePan = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (panning) setOffset({ x: panning.startX + event.clientX - panning.x, y: panning.startY + event.clientY - panning.y });
  };
  const zoom = (event: WheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    setScale((current) => clamp(current + (event.deltaY < 0 ? 0.08 : -0.08), 0.4, 1.6));
  };
  const startRegion = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!annotate) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = clamp((event.clientX - bounds.left) / bounds.width);
    const y = clamp((event.clientY - bounds.top) / bounds.height);
    setDraftRegion({ x, y, width: 0, height: 0 });
  };
  const moveRegion = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!draftRegion || !annotate) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = clamp((event.clientX - bounds.left) / bounds.width);
    const y = clamp((event.clientY - bounds.top) / bounds.height);
    setDraftRegion({ x: Math.min(draftRegion.x, x), y: Math.min(draftRegion.y, y), width: Math.abs(x - draftRegion.x), height: Math.abs(y - draftRegion.y) });
  };
  const finishRegion = () => {
    if (draftRegion && draftRegion.width > 0.02 && draftRegion.height > 0.02) setRegion(draftRegion);
    setDraftRegion(undefined);
    setAnnotate(false);
  };
  const shownRegion = draftRegion ?? region;

  return <section className="ag-studio">
    <aside className="ag-studio-side ag-panel">
      <div className="ag-side-title">同组交付项 <span>{project.items.length}</span></div>
      <div className="ag-side-items">{project.items.map((candidate) => <button key={candidate.id} className={candidate.id === item.id ? 'on' : ''} onClick={() => onSelectItem(candidate.id)}><span><b>{candidate.name}</b><small>{candidate.code} · {candidate.versions.length} 候选</small></span><ReviewChip status={candidate.reviewStatus} /></button>)}</div>
      <div className="ag-side-title">参考图 <span>{project.references.length}</span></div>
      <div className="ag-reference-controls"><select aria-label="参考用途" value={referencePurpose} onChange={(e) => setReferencePurpose(e.target.value as ReferencePurpose)}>{Object.entries(purposeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select><Button icon="upload" onClick={() => referenceInput.current?.click()}>导入参考</Button><input ref={referenceInput} hidden type="file" accept="image/*" onChange={(e) => { void importReference(e.target.files?.[0]); e.target.value = ''; }} /></div>
      <div className="ag-reference-list">{project.references.map((reference) => <div key={reference.id}><AssetImage image={reference.image} alt={reference.image.name} /><span>{purposeLabels[reference.purpose]}<small>{reference.image.name}</small></span></div>)}</div>
    </aside>
    <main className="ag-canvas-column">
      <div className="ag-canvas-toolbar"><div><b>{item.name}</b><span>{item.code} · {category?.name}</span></div><ReviewChip status={item.reviewStatus} /><span className="ag-spacer" /><Button active={annotate} icon="wand" onClick={() => setAnnotate((current) => !current)} disabled={!selectedVersion}>{annotate ? '在图片上拖出批注区域' : '区域批注'}</Button><Button icon="plus" onClick={() => { setOffset({ x: 15, y: 15 }); setScale(0.85); }}>整理视图</Button></div>
      <div className={`ag-canvas ${panning ? 'panning' : ''}`} onPointerDown={startPan} onPointerMove={movePan} onPointerUp={() => setPanning(undefined)} onPointerCancel={() => setPanning(undefined)} onWheel={zoom}>
        <div className="ag-canvas-board" style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})` }}>
          {item.versions.length === 0 ? <div className="ag-canvas-empty"><Icon name="eye" size={28} /><h2>为 {item.name} 添加候选图</h2><p>可在下方选择模型，也可手动导入图片。候选图均需经过规格检查与人工审核。</p><Button variant="primary" icon="upload" disabled={busy} onClick={() => versionInput.current?.click()}>导入第一张候选图</Button></div> : <div className="ag-candidate-grid">{item.versions.map((version) => {
            const selected = selectedVersion?.id === version.id;
            const isOfficial = official?.id === version.id;
            return <article key={version.id} className={`ag-canvas-card ${selected ? 'selected' : ''}`} onClick={() => setSelectedVersionId(version.id)}>
              <header><b>候选 {version.label}</b>{isOfficial && <Chip tone="green">正式版本</Chip>}{selected && !isOfficial && <Chip tone="purple">当前选中</Chip>}</header>
              <div className={`ag-candidate-art ${annotate && selected ? 'annotating' : ''}`} onPointerDown={selected ? startRegion : undefined} onPointerMove={selected ? moveRegion : undefined} onPointerUp={selected ? finishRegion : undefined}>
                <AssetImage image={version.image} alt={`${item.name} ${version.label}`} />
                {selected && shownRegion && <div className="ag-region" style={{ left: `${shownRegion.x * 100}%`, top: `${shownRegion.y * 100}%`, width: `${shownRegion.width * 100}%`, height: `${shownRegion.height * 100}%` }}><span>1</span></div>}
              </div>
              <footer><span>{version.image.width}×{version.image.height}</span><span>{version.source === 'manual-import' ? '手动导入' : 'ComfyUI'}</span></footer>
            </article>;
          })}</div>}
          {region && <div className="ag-canvas-note"><b>1 · 区域批注</b><span>创建返工单时将附带此区域；问题、修改和保留要求需进一步填写。</span><button onClick={() => setRegion(undefined)}>清除</button></div>}
          <div className="ag-scene-preview"><header>使用效果预览 <Chip tone="dim">背景不参与生成</Chip></header><div>{selectedVersion ? <AssetImage image={selectedVersion.image} alt="使用效果预览" /> : <span>选择候选后预览</span>}</div></div>
        </div>
        <div className="ag-zoom"><button onClick={() => setScale((value) => clamp(value - 0.1, 0.4, 1.6))}>−</button><span>{Math.round(scale * 100)}%</span><button onClick={() => setScale((value) => clamp(value + 0.1, 0.4, 1.6))}>+</button></div><small className="ag-canvas-hint">拖动画布平移 · 滚轮缩放</small>
      </div>
      {isApprovalSpecStale(project, item) && <div className="ag-warning">当前正式版本依据规范 v{item.approvedSpecVersion ?? '未知'} 通过，项目已切换到 v{project.spec.version}。请重新检查并再次“确认通过”，否则不会进入交付包。</div>}
      {error && <div className="ag-error" role="alert">{error}</div>}
      {response && ('error' in response ? <div className="ag-error" role="alert">{response.error}</div> : <div className="ag-notice" role="status" style={{ maxHeight: '24vh', overflow: 'auto', overflowWrap: 'anywhere' }}><b>文本响应 · {item.name}（未添加候选）</b><p style={{ whiteSpace: 'pre-wrap' }}>{response.text}</p><small>Prompt ID：{response.promptId}</small></div>)}
      <div className="ag-review-bar">
        <input ref={versionInput} data-testid="candidate-file-input" hidden type="file" accept="image/*" onChange={(e) => { void importVersion(e.target.files?.[0]); e.target.value = ''; }} />
        <Button icon="upload" disabled={busy || cloudBusy} onClick={() => versionInput.current?.click()}>{busy ? '正在导入…' : '导入候选图'}</Button>
        {cloudProfiles.length > 0 ? <select aria-label="生成模型配置" title={selectedProfile?.model} style={{ maxWidth: '17em' }} value={selectedProfile?.id ?? ''} disabled={cloudBusy} onChange={(event) => { setModelProfileId(event.target.value); setCloudResponse(undefined); }}><option value="">请选择模型配置</option>{cloudProfiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name === profile.model ? profile.model : `${profile.name} · ${profile.model}`}</option>)}</select> : <span>请先在生成服务中添加模型</span>}
        <Button icon="wand" disabled={!selectedProfile || cloudBusy || busy} title={selectedProfile ? `${selectedProfile.model}：${imageOnly ? '生成 1 个候选' : '图片才加入候选；文本单独显示'}，可能产生费用` : '请先选择模型配置'} onClick={() => void generateCloud()}>{cloudBusy ? '正在等待模型响应…' : imageOnly ? '云端生成 1 候选' : '调用所选模型'}</Button>
        <span className="ag-spacer" /><Button disabled={!selectedVersion} onClick={() => selectedVersion && onRework(selectedVersion.id, region)}>退回返工</Button><Button disabled={!selectedVersion || item.reviewStatus !== 'approved'} onClick={onToggleBaseline}>{item.baseline ? '取消制作基准' : '设为制作基准'}</Button><Button variant="primary" icon="check" disabled={!selectedVersion} onClick={() => selectedVersion && onApprove(selectedVersion.id)}>确认通过</Button>
      </div>
    </main>
    <aside className="ag-inspector ag-panel">{selectedVersion ? <>
      <div className="ag-inspector-head"><h2>候选 {selectedVersion.label}</h2>{official?.id === selectedVersion.id && <Chip tone="green">正式</Chip>}</div>
      <dl><dt>源文件</dt><dd title={selectedVersion.image.name}>{selectedVersion.image.name}</dd><dt>图像尺寸</dt><dd>{selectedVersion.image.width}×{selectedVersion.image.height}</dd><dt>分类要求</dt><dd>{category?.width}×{category?.height} · {category?.format.toUpperCase()}</dd><dt>对齐基准</dt><dd>{category?.anchor}</dd><dt>来源</dt><dd>{selectedVersion.source === 'manual-import' ? '手动导入' : 'ComfyUI'}</dd>{selectedVersion.recipe && <><dt>生成模型</dt><dd>{selectedVersion.recipe.model}</dd><dt>Prompt ID</dt><dd title={selectedVersion.recipe.promptId}>{selectedVersion.recipe.promptId}</dd></>}</dl>
      <div className="ag-check-section"><h3>规格检查 · 自动</h3>{getVersionSpecError(project, item, selectedVersion) ? <div className="ag-warning">{getVersionSpecError(project, item, selectedVersion)}</div> : <p className="ag-pass"><Icon name="check" />尺寸和格式符合分类规范</p>}<small>主体占比、内容与艺术质量仍需人工审核。</small></div>
      <div className="ag-check-section"><h3>本项要求</h3><p>{item.required || '未填写必须出现的内容'}</p>{item.difference && <p>差异：{item.difference}</p>}{item.forbidden && <p>禁止：{item.forbidden}</p>}</div>
      <div className="ag-check-section"><h3>返工记录 · {item.reworkOrders.length}</h3>{item.reworkOrders.length === 0 ? <small>尚无返工记录</small> : item.reworkOrders.map((order) => <div className="ag-rework-record" key={order.id}><b>{order.status === 'open' ? '待返工' : '已解决'} · {order.problem}</b><p>{order.changeRequest}</p><small>保留：{order.preserve}</small></div>)}</div>
    </> : <EmptyState title="等待候选图" detail="导入后在这里检查规格、内容和返工记录。" />}</aside>
  </section>;
}
