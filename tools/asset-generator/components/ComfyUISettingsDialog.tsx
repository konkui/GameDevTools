import { useState } from 'react';
import { Button, Chip, Modal } from '@gdk/ui';
import { normalizeComfyUIUrl, testComfyUIConnection, type ComfyUICapabilities } from '../comfyui';
import { assertModelProfile, createId, type ModelKind, type ModelProfile } from '../types';

const URL_KEY = 'gdk:asset-generator:comfyui-url';
const kindLabels: Record<ModelKind, string> = { 'local-checkpoint': '本地 Checkpoint', 'cloud-image-api': '云端图像模型', 'cloud-multimodal-api': '云端通用多模态模型' };

function initialUrl(): string {
  try { return localStorage.getItem(URL_KEY) ?? 'http://127.0.0.1:8188'; } catch { return 'http://127.0.0.1:8188'; }
}

export function ComfyUISettingsDialog({ profiles, usedProfileIds, onSaveProfiles, onClose }: { profiles: ModelProfile[]; usedProfileIds: Set<string>; onSaveProfiles: (profiles: ModelProfile[]) => void; onClose: () => void }) {
  const [url, setUrl] = useState(initialUrl);
  const [draftProfiles, setDraftProfiles] = useState(profiles.map((profile) => ({ ...profile })));
  const [capabilities, setCapabilities] = useState<ComfyUICapabilities>();
  const [alias, setAlias] = useState('');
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
  const update = (id: string, key: keyof ModelProfile, value: string) => setDraftProfiles((current) => current.map((profile) => {
    if (profile.id !== id) return profile;
    if (key === 'nodeType' && value === 'GDKConfiguredModel') return { ...profile, nodeType: value, kind: 'cloud-multimodal-api', credentialSlot: undefined };
    return { ...profile, [key]: value };
  }));
  const addRegistered = () => {
    const model = alias.trim();
    const profile: ModelProfile = { id: createId('model'), name: model, kind: 'cloud-multimodal-api', model, nodeType: 'GDKConfiguredModel' };
    setNotice('');
    try { assertModelProfile(profile); }
    catch (reason) { setError(reason instanceof Error ? reason.message : '注册名无效。'); return; }
    if (draftProfiles.some((other) => other.nodeType === profile.nodeType && other.model === model)) { setError('此注册名已在项目配置中。'); return; }
    setDraftProfiles((current) => [...current, profile]); setAlias(''); setError('');
    setNotice(`已添加 ${model}。请保存模型配置。`);
  };
  const save = () => {
    setNotice('');
    const next = draftProfiles.map((profile) => {
      const { credentialSlot, ...fields } = profile;
      const nodeType = fields.nodeType.trim();
      return { ...fields, name: fields.name.trim(), model: fields.model.trim(), nodeType, ...(fields.kind !== 'local-checkpoint' && nodeType !== 'GDKConfiguredModel' ? { credentialSlot: credentialSlot?.trim() || 'DEFAULT' } : {}) };
    });
    try { next.forEach(assertModelProfile); }
    catch (reason) { setError(reason instanceof Error ? reason.message : '模型配置无效。'); return; }
    onSaveProfiles(next);
    setError(''); setNotice('模型配置已保存到项目；服务地址仅保存在当前浏览器。');
  };
  return <Modal title="ComfyUI 与模型配置" onClose={onClose} width={780} footer={<><Button onClick={onClose}>关闭</Button><Button variant="primary" icon="save" onClick={save}>保存模型配置</Button></>}>
    <div className="ag-form ag-comfy-settings">
      <div><label htmlFor="ag-comfy-url">ComfyUI 服务地址</label><div className="ag-connect-row"><input id="ag-comfy-url" disabled={busy} value={url} onChange={(event) => { setUrl(event.target.value); setCapabilities(undefined); setNotice(''); setAlias(''); }} placeholder="http://127.0.0.1:8188" /><Button icon="play" disabled={busy} onClick={() => void connect()}>{busy ? '正在连接…' : '测试连接'}</Button></div></div>
      <p className="ag-help">填写 ComfyUI 地址，不是模型供应商的 API 地址。不要在地址中添加密钥。连接成功后，地址只保存于当前浏览器。</p>
      {error && <div className="ag-error" role="alert">{error}</div>}
      {notice && <div className="ag-notice" role="status">{notice}</div>}
      {capabilities && <div className="ag-capabilities">
        <div><span>ComfyUI</span><b>{capabilities.stats.system?.comfyui_version ?? '版本未知'}</b><small>{capabilities.nodeCount} 个节点 · Python {capabilities.stats.system?.python_version ?? '未知'}</small></div>
        <div><span>本地 Checkpoint</span><b>{capabilities.localCheckpoints.length}</b><small>{capabilities.localCheckpoints.length ? '可用于本地模型配置' : 'models/checkpoints 中尚未发现模型'}</small></div>
        <div><span>API 相关节点</span><b>{capabilities.apiNodes.length}</b><small>仅为名称探测，需逐个验证输入输出</small></div>
        {capabilities.stats.devices?.map((device, index) => <div key={`${device.name}-${index}`}><span>{device.type ?? '计算设备'}</span><b className="ag-device-name">{device.name ?? '未知设备'}</b><small>{device.torch_version ?? ''}{typeof device.vram_total === 'number' ? ` · 显存 ${(device.vram_total / 1024 ** 3).toFixed(1)} GiB` : ''}</small></div>)}
      </div>}
      {capabilities && capabilities.apiNodes.length > 0 && <details className="ag-api-nodes"><summary>查看探测到的 API 相关节点</summary><p>{capabilities.apiNodes.slice(0, 20).join(' · ')}{capabilities.apiNodes.length > 20 ? ' …' : ''}</p></details>}
      <div className="ag-section-title"><b>从服务端添加模型</b></div>
      <p className="ag-help">首次配置：将 <code>runtime/ComfyUI/gdk-models.json</code> 复制为同目录的 <code>gdk-models.local.json</code>。在副本中给每个模型取一个注册名，填写 API 地址、实际模型 ID 和密钥环境变量名。不同供应商可绑定不同密钥；密钥值只在服务端设置，不要粘贴到本页面。</p>
      {capabilities && (capabilities.configuredModels.length > 0
        ? <label>服务端已注册的模型<select aria-label="服务端已注册的模型" value={capabilities.configuredModels.includes(alias) ? alias : ''} onChange={(event) => setAlias(event.target.value)}><option value="">请选择注册名</option>{capabilities.configuredModels.map((name) => <option key={name} value={name}>{name}</option>)}</select></label>
        : <p className="ag-help">未发现已注册模型。{capabilities.configuredModelsNotice || (capabilities.apiNodes.includes('GDKConfiguredModel') ? '请核对本机的模型配置，再测试连接。' : '服务缺少 GDKConfiguredModel 节点，请更新并重启 ComfyUI，再测试连接。')}</p>)}
      <div><label htmlFor="ag-model-alias">模型注册名</label><div className="ag-connect-row"><input id="ag-model-alias" value={alias} onChange={(event) => setAlias(event.target.value)} autoComplete="off" spellCheck={false} placeholder="测试连接后选择，或手动填写已知注册名" /><Button icon="plus" disabled={!alias.trim()} onClick={addRegistered}>添加注册模型</Button></div></div>
      <div className="ag-section-title"><b>项目中的模型配置</b><Button icon="plus" onClick={() => setDraftProfiles((current) => [...current, { id: createId('model'), name: '新模型配置', kind: 'local-checkpoint', model: '', nodeType: 'CheckpointLoaderSimple' }])}>添加本地或旧版节点</Button></div>
      {draftProfiles.length === 0 ? <div className="ag-empty-inline">尚未添加模型。请先添加注册模型，再保存到项目。</div> : <div className="ag-model-list">{draftProfiles.map((profile) => <div className="ag-model-card" key={profile.id}>
        <div className="ag-model-card-head"><Chip tone={profile.kind === 'local-checkpoint' ? 'green' : 'purple'}>{profile.nodeType === 'GDKConfiguredModel' ? '服务端注册模型' : kindLabels[profile.kind]}</Chip><Button icon="trash" disabled={usedProfileIds.has(profile.id)} title={usedProfileIds.has(profile.id) ? '已有批次引用，不能删除' : '删除模型配置'} onClick={() => setDraftProfiles((current) => current.filter((candidate) => candidate.id !== profile.id))} /></div>
        {profile.nodeType === 'GDKConfiguredModel' ? <>
          <label>配置名称<input aria-label={`配置名称 ${profile.id}`} value={profile.name} onChange={(event) => update(profile.id, 'name', event.target.value)} /></label>
          <label>服务端注册名<input aria-label={`服务端注册名 ${profile.id}`} value={profile.model} onChange={(event) => update(profile.id, 'model', event.target.value)} autoComplete="off" spellCheck={false} /></label>
        </> : <>
        <div className="ag-form-grid"><label>配置名称<input aria-label={`配置名称 ${profile.id}`} value={profile.name} onChange={(event) => update(profile.id, 'name', event.target.value)} /></label><label>模型类型<select aria-label={`模型类型 ${profile.id}`} value={profile.kind} onChange={(event) => { const kind = event.target.value as ModelKind; setDraftProfiles((current) => current.map((candidate) => candidate.id === profile.id ? { ...candidate, kind, nodeType: kind === 'local-checkpoint' ? 'CheckpointLoaderSimple' : '' } : candidate)); }}>{Object.entries(kindLabels).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}</select></label></div>
        <label>模型标识<input aria-label={`模型标识 ${profile.id}`} list={profile.kind === 'local-checkpoint' ? 'ag-checkpoint-options' : undefined} value={profile.model} onChange={(event) => update(profile.id, 'model', event.target.value)} placeholder={profile.kind === 'local-checkpoint' ? 'checkpoint.safetensors' : '服务商模型 ID'} /></label>
        {profile.kind !== 'local-checkpoint' && <label>服务端凭据别名（不是密钥）<input aria-label={`凭据别名 ${profile.id}`} value={profile.credentialSlot ?? 'DEFAULT'} onChange={(event) => update(profile.id, 'credentialSlot', event.target.value)} placeholder="DEFAULT" autoComplete="off" spellCheck={false} /><small>默认 DEFAULT；自定义别名以大写字母开头，最多 24 位，只含大写字母、数字或下划线。</small></label>}
        <label>ComfyUI 节点类型<input aria-label={`节点类型 ${profile.id}`} value={profile.nodeType} onChange={(event) => update(profile.id, 'nodeType', event.target.value)} placeholder={profile.kind === 'local-checkpoint' ? 'CheckpointLoaderSimple' : '经确认的 API 节点或受控自定义节点'} /></label>
        </>}
      </div>)}</div>}
      <datalist id="ag-checkpoint-options">{capabilities?.localCheckpoints.map((checkpoint) => <option key={checkpoint} value={checkpoint} />)}</datalist>
    </div>
  </Modal>;
}
