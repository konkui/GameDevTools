import { useState, type FormEvent } from 'react';
import { Button, Modal } from '@gdk/ui';
import type { ArtCategory, ArtSpec, ModelProfile, RegionAnnotation } from '../types';

export interface NewItemInput {
  code: string;
  name: string;
  categoryId: string;
  usage: string;
  difference: string;
  required: string;
  forbidden: string;
}

export function AddItemDialog({ categories, nextCode, onClose, onSubmit }: { categories: ArtCategory[]; nextCode: string; onClose: () => void; onSubmit: (input: NewItemInput) => void }) {
  const [input, setInput] = useState<NewItemInput>({ code: nextCode, name: '', categoryId: categories[0]?.id ?? '', usage: '', difference: '', required: '', forbidden: '' });
  const update = (key: keyof NewItemInput, value: string) => setInput((current) => ({ ...current, [key]: value }));
  const submit = (event: FormEvent) => { event.preventDefault(); onSubmit(input); };
  return <Modal title="新增交付项" onClose={onClose} width={600} footer={<><Button type="button" onClick={onClose}>取消</Button><Button type="submit" form="ag-add-item" variant="primary">添加交付项</Button></>}>
    <form id="ag-add-item" className="ag-form" onSubmit={submit}>
      <div className="ag-form-grid"><label>稳定编号<input required value={input.code} onChange={(e) => update('code', e.target.value)} /></label><label>名称<input required autoFocus value={input.name} onChange={(e) => update('name', e.target.value)} placeholder="例如：灌木 03" /></label></div>
      <label>素材分类<select required value={input.categoryId} onChange={(e) => update('categoryId', e.target.value)}>{categories.map((category) => <option key={category.id} value={category.id}>{category.name} · {category.width}×{category.height}</option>)}</select></label>
      <label>实际用途<input value={input.usage} onChange={(e) => update('usage', e.target.value)} placeholder="例如：森林地表环境物件" /></label>
      <label>本项差异安排<textarea value={input.difference} onChange={(e) => update('difference', e.target.value)} placeholder="固定项沿用规范，这里只写本项需要变化的内容" /></label>
      <div className="ag-form-grid"><label>必须出现<textarea value={input.required} onChange={(e) => update('required', e.target.value)} /></label><label>禁止内容<textarea value={input.forbidden} onChange={(e) => update('forbidden', e.target.value)} /></label></div>
      <p className="ag-help">一个交付项只对应一个验收目标；候选数量在批次中单独设置。</p>
    </form>
  </Modal>;
}

export function SpecDialog({ name, spec, categories, usedCategoryIds, onClose, onSubmit }: { name: string; spec: ArtSpec; categories: ArtCategory[]; usedCategoryIds: Set<string>; onClose: () => void; onSubmit: (name: string, spec: ArtSpec, categories: ArtCategory[]) => void }) {
  const [projectName, setProjectName] = useState(name);
  const [draftSpec, setDraftSpec] = useState({ ...spec });
  const [draftCategories, setDraftCategories] = useState(categories.map((category) => ({ ...category })));
  const updateCategory = (id: string, key: keyof ArtCategory, value: string) => setDraftCategories((current) => current.map((category) => category.id === id ? { ...category, [key]: key === 'width' || key === 'height' ? Number(value) : value } : category));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const changed = JSON.stringify(draftSpec) !== JSON.stringify(spec) || JSON.stringify(draftCategories) !== JSON.stringify(categories);
    onSubmit(projectName, { ...draftSpec, version: changed ? spec.version + 1 : spec.version }, draftCategories);
  };
  return <Modal title="项目与美术规范" onClose={onClose} width={720} footer={<><Button type="button" onClick={onClose}>取消</Button><Button type="submit" form="ag-spec" variant="primary">保存规范</Button></>}>
    <form id="ag-spec" className="ag-form" onSubmit={submit}>
      <label>项目名称<input required value={projectName} onChange={(e) => setProjectName(e.target.value)} /></label>
      <div className="ag-form-grid"><label>整体风格<textarea value={draftSpec.style} onChange={(e) => setDraftSpec({ ...draftSpec, style: e.target.value })} /></label><label>共同视角<textarea value={draftSpec.viewpoint} onChange={(e) => setDraftSpec({ ...draftSpec, viewpoint: e.target.value })} /></label></div>
      <div className="ag-form-grid"><label>共同光照<textarea value={draftSpec.lighting} onChange={(e) => setDraftSpec({ ...draftSpec, lighting: e.target.value })} /></label><label>背景约定<textarea value={draftSpec.background} onChange={(e) => setDraftSpec({ ...draftSpec, background: e.target.value })} /></label></div>
      <label>命名模板<input required value={draftSpec.naming} onChange={(e) => setDraftSpec({ ...draftSpec, naming: e.target.value })} /><span className="ag-help">可用变量：{'{category}'}、{'{id}'}、{'{name}'}、{'{version}'}、{'{ext}'}</span></label>
      <div className="ag-section-title">分类规格 <Button type="button" icon="plus" onClick={() => setDraftCategories((current) => [...current, { id: crypto.randomUUID(), name: '新分类', width: 1024, height: 1024, format: 'png', anchor: '中心' }])}>添加分类</Button></div>
      <div className="ag-category-list">{draftCategories.map((category) => <div className="ag-category-row" key={category.id}>
        <input aria-label="分类名称" required value={category.name} onChange={(e) => updateCategory(category.id, 'name', e.target.value)} />
        <input aria-label="宽度" required type="number" min="1" max="16384" value={category.width} onChange={(e) => updateCategory(category.id, 'width', e.target.value)} />
        <span>×</span><input aria-label="高度" required type="number" min="1" max="16384" value={category.height} onChange={(e) => updateCategory(category.id, 'height', e.target.value)} />
        <select aria-label="格式" value={category.format} onChange={(e) => updateCategory(category.id, 'format', e.target.value)}><option value="png">PNG</option><option value="jpeg">JPEG</option></select>
        <input aria-label="对齐基准" value={category.anchor} onChange={(e) => updateCategory(category.id, 'anchor', e.target.value)} />
        <Button type="button" icon="trash" title={usedCategoryIds.has(category.id) ? '已有交付项使用，不能删除' : '删除分类'} disabled={usedCategoryIds.has(category.id) || draftCategories.length === 1} onClick={() => setDraftCategories((current) => current.filter((candidate) => candidate.id !== category.id))} />
      </div>)}</div>
      <p className="ag-help">修改规范会产生新规范版本；已有正式素材不会自动重做或自动通过。</p>
    </form>
  </Modal>;
}

export function BatchDialog({ itemCount, profiles, onClose, onSubmit }: { itemCount: number; profiles: ModelProfile[]; onClose: () => void; onSubmit: (candidateLimit: number, attemptLimit: number, modelProfileId?: string) => void }) {
  const [candidateLimit, setCandidateLimit] = useState(2);
  const [attemptLimit, setAttemptLimit] = useState(3);
  const [modelProfileId, setModelProfileId] = useState('');
  return <Modal title="新建制作批次" onClose={onClose} footer={<><Button type="button" onClick={onClose}>取消</Button><Button type="button" variant="primary" disabled={itemCount === 0} onClick={() => onSubmit(candidateLimit, attemptLimit, modelProfileId || undefined)}>确认批次计划</Button></>}>
    <div className="ag-form"><p>已选择 <b>{itemCount}</b> 个未通过交付项。候选图不计入交付完成数。</p><label>模型配置<select aria-label="批次模型配置" value={modelProfileId} onChange={(event) => setModelProfileId(event.target.value)}><option value="">暂不指定模型</option>{profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name} · {profile.model}</option>)}</select></label><div className="ag-form-grid"><label>每项候选数<input type="number" min="1" max="8" value={candidateLimit} onChange={(e) => setCandidateLimit(Number(e.target.value))} /></label><label>尝试上限<input type="number" min="1" max="20" value={attemptLimit} onChange={(e) => setAttemptLimit(Number(e.target.value))} /></label></div><div className="ag-notice">当前仅创建批次计划，不会自动生成或产生费用。模型用于绑定后续 ComfyUI 工作流，仍需配置受测工作流与必要凭据。</div></div>
  </Modal>;
}

export function ReworkDialog({ region, onClose, onSubmit }: { region?: RegionAnnotation; onClose: () => void; onSubmit: (problem: string, changeRequest: string, preserve: string) => void }) {
  const [problem, setProblem] = useState('');
  const [changeRequest, setChangeRequest] = useState('');
  const [preserve, setPreserve] = useState('整体轮廓、主色、视角与体量保持');
  const submit = (event: FormEvent) => { event.preventDefault(); onSubmit(problem, changeRequest, preserve); };
  return <Modal title="创建返工单" onClose={onClose} width={580} footer={<><Button type="button" onClick={onClose}>取消</Button><Button type="submit" form="ag-rework" variant="primary">确认退回返工</Button></>}>
    <form id="ag-rework" className="ag-form" onSubmit={submit}>
      {region && <div className="ag-notice">已附带区域批注：X {Math.round(region.x * 100)}% · Y {Math.round(region.y * 100)}% · {Math.round(region.width * 100)}% × {Math.round(region.height * 100)}%</div>}
      <label>1. 问题<textarea required autoFocus value={problem} onChange={(e) => setProblem(e.target.value)} placeholder="例如：叶片太碎，缩小后看不清" /></label>
      <label>2. 修改要求<textarea required value={changeRequest} onChange={(e) => setChangeRequest(e.target.value)} placeholder="例如：合并细碎叶片，减少内部纹理" /></label>
      <label>3. 保留要求<textarea required value={preserve} onChange={(e) => setPreserve(e.target.value)} /></label>
      <p className="ag-help">返工不会删除当前正式版本；新版本人工通过后才替换。</p>
    </form>
  </Modal>;
}
