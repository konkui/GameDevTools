import { useState } from 'react';
import { Button, Chip, Modal } from '@gdk/ui';
import { normalizeComfyUIUrl, testComfyUIConnection, type ComfyUICapabilities } from '../comfyui';
import { createId, type ModelKind, type ModelProfile } from '../types';

const URL_KEY = 'gdk:asset-generator:comfyui-url';
const kindLabels: Record<ModelKind, string> = { 'local-checkpoint': '本地 Checkpoint', 'cloud-image-api': '云端图像模型', 'cloud-multimodal-api': '云端通用多模态模型' };

function initialUrl(): string {
  try { return localStorage.getItem(URL_KEY) ?? 'http://127.0.0.1:8188'; } catch { return 'http://127.0.0.1:8188'; }
}

export function ComfyUISettingsDialog({ profiles, usedProfileIds, onSaveProfiles, onClose }: { profiles: ModelProfile[]; usedProfileIds: Set<string>; onSaveProfiles: (profiles: ModelProfile[]) => void; onClose: () => void }) {
  const [url, setUrl] = useState(initialUrl);
  const [draftProfiles, setDraftProfiles] = useState(profiles.map((profile) => ({ ...profile })));
  const [capabilities, setCapabilities] = useState<ComfyUICapabilities>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const connect = async () => {
    setBusy(true); setError(''); setNotice('');
    try {
      const normalized = normalizeComfyUIUrl(url);
      const result = await testComfyUIConnection(normalized);
      setUrl(normalized); setCapabilities(result);
      try { localStorage.setItem(URL_KEY, normalized); } catch { /* URL persistence is optional. */ }
      setNotice('连接成功。仅证明 ComfyUI 服务可访问，不代表模型或工作流已验证。');
    } catch (reason) { setCapabilities(undefined); setError(reason instanceof Error ? reason.message : '连接失败。'); }
    finally { setBusy(false); }
  };
  const update = (id: string, key: keyof ModelProfile, value: string) => setDraftProfiles((current) => current.map((profile) => profile.id === id ? { ...profile, [key]: value } : profile));
  const save = () => {
    if (draftProfiles.some((profile) => !profile.name.trim() || !profile.model.trim() || !profile.nodeType.trim())) { setError('模型名称、模型标识和 ComfyUI 节点类型均需填写。'); return; }
    onSaveProfiles(draftProfiles.map((profile) => ({ ...profile, name: profile.name.trim(), model: profile.model.trim(), nodeType: profile.nodeType.trim() })));
    setError(''); setNotice('模型配置已保存到项目；服务地址仅保存在当前浏览器。');
  };
  return <Modal title="ComfyUI 与模型配置" onClose={onClose} width={780} footer={<><Button onClick={onClose}>关闭</Button><Button variant="primary" icon="save" onClick={save}>保存模型配置</Button></>}>
    <div className="ag-form ag-comfy-settings">
      <label>ComfyUI 服务地址<div className="ag-connect-row"><input aria-label="ComfyUI 服务地址" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="http://127.0.0.1:8188" /><Button icon="play" disabled={busy} onClick={() => void connect()}>{busy ? '正在连接…' : '测试连接'}</Button></div></label>
      <p className="ag-help">地址只保存于当前浏览器，不写入 `.gdk-art` 项目文件。远程服务与云模型凭据需另行安全配置。</p>
      {error && <div className="ag-error" role="alert">{error}</div>}
      {notice && <div className="ag-notice" role="status">{notice}</div>}
      {capabilities && <div className="ag-capabilities">
        <div><span>ComfyUI</span><b>{capabilities.stats.system?.comfyui_version ?? '版本未知'}</b><small>{capabilities.nodeCount} 个节点 · Python {capabilities.stats.system?.python_version ?? '未知'}</small></div>
        <div><span>本地 Checkpoint</span><b>{capabilities.localCheckpoints.length}</b><small>{capabilities.localCheckpoints.length ? '可用于本地模型配置' : 'models/checkpoints 中尚未发现模型'}</small></div>
        <div><span>API 相关节点</span><b>{capabilities.apiNodes.length}</b><small>仅为名称探测，需逐个验证输入输出</small></div>
        {capabilities.stats.devices?.map((device, index) => <div key={`${device.name}-${index}`}><span>{device.type ?? '计算设备'}</span><b className="ag-device-name">{device.name ?? '未知设备'}</b><small>{device.torch_version ?? ''}{typeof device.vram_total === 'number' ? ` · 显存 ${(device.vram_total / 1024 ** 3).toFixed(1)} GiB` : ''}</small></div>)}
      </div>}
      {capabilities && capabilities.apiNodes.length > 0 && <details className="ag-api-nodes"><summary>查看探测到的 API 相关节点</summary><p>{capabilities.apiNodes.slice(0, 20).join(' · ')}{capabilities.apiNodes.length > 20 ? ' …' : ''}</p></details>}
      <div className="ag-section-title"><span>工作流模型配置</span><Button icon="plus" onClick={() => setDraftProfiles((current) => [...current, { id: createId('model'), name: '新模型配置', kind: 'local-checkpoint', model: '', nodeType: 'CheckpointLoaderSimple' }])}>添加模型</Button></div>
      <p className="ag-help">模型配置只描述工作流调用目标，不包含密钥。通用模型必须具备可验证的图像输出；不支持的能力不会自动启用。</p>
      {draftProfiles.length === 0 ? <div className="ag-empty-inline">尚未配置模型。可添加本地 Checkpoint、云端图像模型或通用多模态模型。</div> : <div className="ag-model-list">{draftProfiles.map((profile) => <div className="ag-model-card" key={profile.id}>
        <div className="ag-model-card-head"><Chip tone={profile.kind === 'local-checkpoint' ? 'green' : 'purple'}>{kindLabels[profile.kind]}</Chip><Button icon="trash" disabled={usedProfileIds.has(profile.id)} title={usedProfileIds.has(profile.id) ? '已有批次引用，不能删除' : '删除模型配置'} onClick={() => setDraftProfiles((current) => current.filter((candidate) => candidate.id !== profile.id))} /></div>
        <div className="ag-form-grid"><label>配置名称<input aria-label={`配置名称 ${profile.id}`} value={profile.name} onChange={(event) => update(profile.id, 'name', event.target.value)} /></label><label>模型类型<select aria-label={`模型类型 ${profile.id}`} value={profile.kind} onChange={(event) => { const kind = event.target.value as ModelKind; setDraftProfiles((current) => current.map((candidate) => candidate.id === profile.id ? { ...candidate, kind, nodeType: kind === 'local-checkpoint' ? 'CheckpointLoaderSimple' : '' } : candidate)); }}>{Object.entries(kindLabels).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}</select></label></div>
        <label>模型标识<input aria-label={`模型标识 ${profile.id}`} list={profile.kind === 'local-checkpoint' ? 'ag-checkpoint-options' : undefined} value={profile.model} onChange={(event) => update(profile.id, 'model', event.target.value)} placeholder={profile.kind === 'local-checkpoint' ? 'checkpoint.safetensors' : '服务商模型 ID'} /></label>
        <label>ComfyUI 节点类型<input aria-label={`节点类型 ${profile.id}`} value={profile.nodeType} onChange={(event) => update(profile.id, 'nodeType', event.target.value)} placeholder={profile.kind === 'local-checkpoint' ? 'CheckpointLoaderSimple' : '经确认的 API 节点或受控自定义节点'} /></label>
      </div>)}</div>}
      <datalist id="ag-checkpoint-options">{capabilities?.localCheckpoints.map((checkpoint) => <option key={checkpoint} value={checkpoint} />)}</datalist>
    </div>
  </Modal>;
}
