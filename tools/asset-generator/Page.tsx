import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Modal, ToolShell } from '@gdk/ui';
import type { ToolProps } from '@gdk/tool-contracts';
import { downloadBlob } from '@gdk/browser-kit/download';
import { fileToBitmap } from '@gdk/browser-kit/image/load';
import { Overview } from './components/Overview';
import { Studio } from './components/Studio';
import { Delivery } from './components/Delivery';
import { AddItemDialog, BatchDialog, ReworkDialog, SpecDialog, type NewItemInput } from './components/Dialogs';
import { ComfyUISettingsDialog } from './components/ComfyUISettingsDialog';
import { runCloudModel } from './comfyui';
import { addImportedVersion, approveVersion, buildDeliveryManifest, createForestExample, createProductionBatch, getCategory, getDeliveryEntries, getDeliveryReadiness, outputPath, requestRework, sanitizeFilePart } from './logic';
import { decodeProjectFile, encodeProjectFile } from './projectFile';
import { createArtRepository } from './repository';
import { createId, createEmptyProject, type ArtCategory, type ArtProject, type ArtSpec, type ModelProfile, type ReferencePurpose, type RegionAnnotation, type StoredImage } from './types';
import { createZip } from './zip';
import './style.css';

type Workspace = 'overview' | 'studio' | 'delivery';
type SaveStatus = 'loading' | 'dirty' | 'saving' | 'saved' | 'error';

async function readImage(file: File): Promise<StoredImage> {
  if (!file.type.startsWith('image/')) throw new Error('请选择有效的图片文件。');
  if (file.size === 0 || file.size > 32 * 1024 * 1024) throw new Error('图片不能为空，且单张不能超过 32 MiB。');
  const bitmap = await fileToBitmap(file);
  try {
    if (bitmap.width <= 0 || bitmap.height <= 0) throw new Error('图片尺寸无效。');
    return { name: file.name, mime: file.type, width: bitmap.width, height: bitmap.height, content: file };
  } finally {
    bitmap.close();
  }
}

function buildGenerationPrompt(project: ArtProject, item: ArtProject['items'][number]): string {
  return [
    `制作一张游戏美术素材：${item.name}。`,
    item.usage && `用途：${item.usage}。`,
    project.spec.style && `整体风格：${project.spec.style}。`,
    project.spec.viewpoint && `视角：${project.spec.viewpoint}。`,
    project.spec.lighting && `光照：${project.spec.lighting}。`,
    project.spec.background && `背景：${project.spec.background}。`,
    item.difference && `本项差异：${item.difference}。`,
    item.required && `必须出现：${item.required}。`,
    item.forbidden && `禁止出现：${item.forbidden}。`,
    '只生成一个完整主体，保持构图清晰。',
  ].filter(Boolean).join('\n');
}

export default function AssetGeneratorPage({ host }: ToolProps = {}) {
  const repository = useMemo(() => createArtRepository(), []);
  const [project, setProject] = useState<ArtProject>();
  const projectRef = useRef<ArtProject>();
  const projectSession = useRef(0); // Imports may replace the project with an older copy of the same ID.
  const revisionRef = useRef(0);
  const changeRef = useRef(0);
  const savedChangeRef = useRef(0);
  const savingRef = useRef<Promise<void>>();
  const flushRef = useRef<() => Promise<void>>(async () => {});
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('loading');
  const [saveError, setSaveError] = useState('');
  const [actionError, setActionError] = useState('');
  const [workspace, setWorkspace] = useState<Workspace>('overview');
  const [selectedItemId, setSelectedItemId] = useState<string>();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<'add' | 'spec' | 'batch' | 'rework' | 'models'>();
  const [reworkTarget, setReworkTarget] = useState<{ versionId: string; region?: RegionAnnotation }>();
  const [pendingImport, setPendingImport] = useState<ArtProject>();
  const [projectBusy, setProjectBusy] = useState(false);
  const projectFileInput = useRef<HTMLInputElement>(null);

  const commit = useCallback((update: (current: ArtProject) => ArtProject) => {
    setProject((current) => {
      if (!current) return current;
      const next = update(current);
      projectRef.current = next;
      changeRef.current += 1;
      setSaveStatus('dirty');
      setSaveError('');
      return next;
    });
  }, []);

  const flush = useCallback(async () => {
    if (savingRef.current) return savingRef.current;
    const saving = (async () => {
      while (savedChangeRef.current < changeRef.current) {
        const snapshotChange = changeRef.current;
        const snapshot = projectRef.current;
        if (!snapshot) return;
        setSaveStatus('saving');
        try {
          revisionRef.current = await repository.save(snapshot, revisionRef.current);
          savedChangeRef.current = snapshotChange;
          setSaveStatus(savedChangeRef.current === changeRef.current ? 'saved' : 'dirty');
          setSaveError('');
        } catch (error) {
          setSaveStatus('error');
          setSaveError(error instanceof Error ? error.message : '项目保存失败。');
          throw error;
        }
      }
    })();
    savingRef.current = saving;
    try { await saving; } finally { savingRef.current = undefined; }
  }, [repository]);
  flushRef.current = flush;

  useEffect(() => {
    let active = true;
    setSaveStatus('loading');
    repository.load().then((stored) => {
      if (!active) return;
      const restored = stored?.project ?? createEmptyProject();
      revisionRef.current = stored?.revision ?? 0;
      projectRef.current = restored;
      changeRef.current = stored ? 0 : 1;
      savedChangeRef.current = 0;
      setProject(restored);
      setSelectedItemId(restored.items[0]?.id);
      setSaveStatus(stored ? 'saved' : 'dirty');
    }).catch((error) => {
      if (!active) return;
      setSaveStatus('error');
      setSaveError(error instanceof Error ? error.message : '项目恢复失败。');
    });
    return () => { active = false; projectSession.current += 1; repository.close(); };
  }, [repository]);

  useEffect(() => {
    if (!project || saveStatus === 'loading' || savedChangeRef.current === changeRef.current) return;
    const timer = window.setTimeout(() => { flushRef.current().catch(() => {}); }, 600);
    return () => window.clearTimeout(timer);
  }, [project, saveStatus]);

  useEffect(() => host?.registerBeforeLeave?.(() => flushRef.current()), [host]);
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (savedChangeRef.current !== changeRef.current) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, []);

  useEffect(() => {
    if (project && !project.items.some((item) => item.id === selectedItemId)) setSelectedItemId(project.items[0]?.id);
  }, [project, selectedItemId]);

  const runAction = (action: () => void) => {
    try { action(); setActionError(''); } catch (error) { setActionError(error instanceof Error ? error.message : '操作失败。'); }
  };
  const addItem = (input: NewItemInput) => runAction(() => {
    if (!project) return;
    if (project.items.some((item) => item.code.toLowerCase() === input.code.trim().toLowerCase())) throw new Error('交付项编号必须唯一。');
    if (!project.categories.some((category) => category.id === input.categoryId)) throw new Error('请选择有效的素材分类。');
    const id = createId('item');
    commit((current) => ({ ...current, updatedAt: new Date().toISOString(), items: [...current.items, { ...input, code: input.code.trim(), name: input.name.trim(), id, reviewStatus: 'not-ready', baseline: false, versions: [], reworkOrders: [] }] }));
    setSelectedItemId(id); setDialog(undefined);
  });
  const saveSpec = (name: string, spec: ArtSpec, categories: ArtCategory[]) => runAction(() => {
    commit((current) => ({ ...current, name: name.trim(), spec, categories, updatedAt: new Date().toISOString() }));
    setDialog(undefined);
  });
  const importVersion = async (file: File) => {
    if (!selectedItemId) throw new Error('请先选择交付项。');
    const image = await readImage(file);
    commit((current) => addImportedVersion(current, selectedItemId, image));
  };
  const importReference = async (file: File, purpose: ReferencePurpose) => {
    const image = await readImage(file);
    commit((current) => ({ ...current, updatedAt: new Date().toISOString(), references: [...current.references, { id: createId('reference'), purpose, note: '', image }] }));
  };
  const generateVersion = async (modelProfileId: string) => {
    if (!project || !selectedItemId) throw new Error('请先选择交付项。');
    const item = project.items.find((candidate) => candidate.id === selectedItemId);
    const profile = project.modelProfiles?.find((candidate) => candidate.id === modelProfileId);
    if (!item || !profile) throw new Error('交付项或模型配置不存在。');
    const category = getCategory(project, item);
    if (!category) throw new Error('交付项分类不存在。');
    let baseUrl = 'http://127.0.0.1:8188';
    try { baseUrl = localStorage.getItem('gdk:asset-generator:comfyui-url') ?? baseUrl; } catch { /* Use the local default. */ }
    const session = projectSession.current;
    const result = await runCloudModel(baseUrl, {
      nodeType: profile.nodeType,
      credentialSlot: profile.credentialSlot,
      prompt: buildGenerationPrompt(project, item),
      model: profile.model,
      width: category.width,
      height: category.height,
      filenamePrefix: `GameDevKit/${sanitizeFilePart(item.code)}`,
    });
    if (session !== projectSession.current) return;
    if (result.kind === 'text') return { text: result.text, promptId: result.promptId };
    const image = await readImage(new File([result.content], result.filename, { type: result.content.type }));
    if (session !== projectSession.current || projectRef.current?.id !== project.id) return;
    commit((current) => addImportedVersion(current, item.id, image, {
      source: 'comfyui',
      recipe: { provider: 'comfyui', modelProfileId: profile.id, model: profile.model, nodeType: profile.nodeType, promptId: result.promptId },
    }));
    host?.onActivity?.({ id: 'generate-art-candidate', name: '生成云端美术候选', detail: `${item.name} · ${profile.name}`, resourceId: project.id });
  };
  const exportDelivery = async (itemIds: Set<string>) => {
    if (!project) return;
    const entries = getDeliveryEntries(project, itemIds);
    const { valid } = getDeliveryReadiness(project, entries);
    if (valid.length === 0) throw new Error('没有规格通过的正式版本可导出。');
    const manifest = buildDeliveryManifest(project, valid);
    const images = valid.map((entry) => {
      const item = project.items.find((candidate) => candidate.id === entry.itemId)!;
      const version = item.versions.find((candidate) => candidate.id === entry.versionId)!;
      return { name: outputPath(project, item, version), data: version.image.content };
    });
    const filename = `${sanitizeFilePart(project.name)}-delivery.zip`;
    const zip = await createZip([...images, { name: 'delivery-manifest.json', data: JSON.stringify(manifest, null, 2) }]);
    downloadBlob(zip, filename);
    commit((current) => ({ ...current, updatedAt: new Date().toISOString(), deliveries: [...current.deliveries, { id: createId('delivery'), createdAt: new Date().toISOString(), filename, entries: valid }] }));
    host?.onActivity?.({ id: 'export-art-delivery', name: '导出正式美术素材', detail: `${valid.length} 个交付项 · ${project.name}`, resourceId: project.id });
  };
  const exportProject = async () => {
    if (!project) return;
    setProjectBusy(true); setActionError('');
    try {
      const blob = await encodeProjectFile(project);
      downloadBlob(blob, `${sanitizeFilePart(project.name)}.gdk-art`);
      host?.onActivity?.({ id: 'export-art-project', name: '导出完整美术项目', detail: project.name, resourceId: project.id });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '项目文件导出失败。');
    } finally { setProjectBusy(false); }
  };
  const importProject = async (file?: File) => {
    if (!file) return;
    setProjectBusy(true); setActionError('');
    try { setPendingImport(await decodeProjectFile(file)); }
    catch (error) { setActionError(error instanceof Error ? error.message : '项目文件导入失败。'); }
    finally { setProjectBusy(false); }
  };
  const confirmImport = () => {
    if (!pendingImport) return;
    const restored = pendingImport;
    projectSession.current += 1;
    commit(() => restored);
    setSelectedItemId(restored.items[0]?.id);
    setSelectedIds(new Set());
    setPendingImport(undefined);
    setWorkspace('overview');
    host?.onActivity?.({ id: 'import-art-project', name: '导入完整美术项目', detail: restored.name, resourceId: restored.id });
  };

  const saveLabel = saveStatus === 'loading' ? '正在恢复…' : saveStatus === 'saving' ? '正在保存…' : saveStatus === 'dirty' ? '有未保存更改' : saveStatus === 'error' ? '保存失败' : '已保存';
  return <ToolShell title="AI 美术生产" file={project?.name} onBack={host?.onBack} className="asset-generator" actions={<><span className={`ag-save ${saveStatus}`}><i />{saveLabel}</span>{saveStatus === 'error' && <Button onClick={() => { flushRef.current().catch(() => {}); }}>重试保存</Button>}<input ref={projectFileInput} data-testid="project-file-input" hidden type="file" accept=".gdk-art,application/json" onChange={(event) => { void importProject(event.target.files?.[0]); event.target.value = ''; }} /><Button icon="upload" disabled={!project || projectBusy} onClick={() => projectFileInput.current?.click()}>导入项目</Button><Button icon="download" disabled={!project || projectBusy} onClick={() => void exportProject()}>{projectBusy ? '处理中…' : '导出项目'}</Button><Button icon="wand" onClick={() => setDialog('models')} disabled={!project}>生成服务</Button><Button icon="settings" onClick={() => setDialog('spec')} disabled={!project}>项目规范</Button></>}>
    {!project && saveStatus === 'loading' ? <div className="ag-loading">正在恢复美术项目…</div> : !project ? <div className="ag-loading ag-error">{saveError}</div> : <>
      <nav className="ag-workspaces"><button className={workspace === 'overview' ? 'on' : ''} onClick={() => setWorkspace('overview')}><span>生产总览</span><small>{project.items.length} 项</small></button><button className={workspace === 'studio' ? 'on' : ''} onClick={() => setWorkspace('studio')}><span>美术工作区</span><small>{project.items.filter((item) => item.reviewStatus === 'pending').length} 待审</small></button><button className={workspace === 'delivery' ? 'on' : ''} onClick={() => setWorkspace('delivery')}><span>交付区</span><small>{project.items.filter((item) => item.reviewStatus === 'approved').length} 通过</small></button></nav>
      {(saveError || actionError) && <div className="ag-global-error" role="alert">{saveError || actionError}<button onClick={() => { setSaveError(''); setActionError(''); }}>关闭</button></div>}
      <div className="ag-workspace-content">
        {workspace === 'overview' && <Overview project={project} selectedItemId={selectedItemId} selectedIds={selectedIds} onSelectItem={setSelectedItemId} onToggleItem={(id) => setSelectedIds((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; })} onOpenStudio={() => setWorkspace('studio')} onAddItem={() => setDialog('add')} onEditSpec={() => setDialog('spec')} onNewBatch={() => setDialog('batch')} onLoadExample={() => runAction(() => commit((current) => ({ ...createForestExample(), modelProfiles: current.modelProfiles })))} />}
        {workspace === 'studio' && <Studio project={project} itemId={selectedItemId} onSelectItem={setSelectedItemId} onImportVersion={importVersion} onApprove={(versionId) => runAction(() => { if (!selectedItemId) return; commit((current) => approveVersion(current, selectedItemId, versionId)); const item = project.items.find((candidate) => candidate.id === selectedItemId); host?.onActivity?.({ id: 'approve-art-version', name: '确认美术正式版本', detail: `${item?.name ?? selectedItemId} · ${project.name}`, resourceId: project.id }); })} onRework={(versionId, region) => { setReworkTarget({ versionId, region }); setDialog('rework'); }} onToggleBaseline={() => runAction(() => { if (!selectedItemId) return; commit((current) => ({ ...current, updatedAt: new Date().toISOString(), items: current.items.map((item) => item.id === selectedItemId ? { ...item, baseline: !item.baseline } : item) })); })} onImportReference={importReference} onGenerate={generateVersion} />}
        {workspace === 'delivery' && <Delivery project={project} onExport={exportDelivery} />}
      </div>
      {dialog === 'add' && <AddItemDialog categories={project.categories} nextCode={`A${String(project.items.length + 1).padStart(3, '0')}`} onClose={() => setDialog(undefined)} onSubmit={addItem} />}
      {dialog === 'spec' && <SpecDialog name={project.name} spec={project.spec} categories={project.categories} usedCategoryIds={new Set(project.items.map((item) => item.categoryId))} onClose={() => setDialog(undefined)} onSubmit={saveSpec} />}
      {dialog === 'batch' && <BatchDialog itemCount={[...selectedIds].filter((id) => project.items.some((item) => item.id === id && item.reviewStatus !== 'approved')).length} profiles={project.modelProfiles ?? []} onClose={() => setDialog(undefined)} onSubmit={(candidateLimit, attemptLimit, modelProfileId) => runAction(() => { commit((current) => createProductionBatch(current, [...selectedIds], candidateLimit, attemptLimit, modelProfileId)); setSelectedIds(new Set()); setDialog(undefined); })} />}
      {dialog === 'models' && <ComfyUISettingsDialog profiles={project.modelProfiles ?? []} usedProfileIds={new Set(project.batches.flatMap((batch) => batch.modelProfileId ? [batch.modelProfileId] : []))} onClose={() => setDialog(undefined)} onSaveProfiles={(profiles: ModelProfile[]) => runAction(() => commit((current) => ({ ...current, modelProfiles: profiles, updatedAt: new Date().toISOString() })))} />}
      {dialog === 'rework' && reworkTarget && selectedItemId && <ReworkDialog region={reworkTarget.region} onClose={() => setDialog(undefined)} onSubmit={(problem, changeRequest, preserve) => runAction(() => { commit((current) => requestRework(current, selectedItemId, reworkTarget.versionId, { problem, changeRequest, preserve, region: reworkTarget.region })); setDialog(undefined); setReworkTarget(undefined); })} />}
      {pendingImport && <Modal title="导入完整美术项目" onClose={() => setPendingImport(undefined)} footer={<><Button onClick={() => setPendingImport(undefined)}>取消</Button><Button variant="primary" onClick={confirmImport}>确认替换当前项目</Button></>}><div className="ag-form"><p><b>{pendingImport.name}</b></p><p>{pendingImport.items.length} 个交付项 · {pendingImport.items.reduce((sum, item) => sum + item.versions.length, 0)} 个候选版本 · {pendingImport.references.length} 份参考</p><div className="ag-warning">当前打开的项目将被替换。文件已通过结构和图片校验，但此操作不会自动保留当前项目的副本；如有需要请先取消并导出当前项目。</div></div></Modal>}
    </>}
  </ToolShell>;
}
