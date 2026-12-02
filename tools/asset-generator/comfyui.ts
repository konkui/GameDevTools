export interface ComfyUISystemStats {
  system?: {
    os?: string;
    python_version?: string;
    comfyui_version?: string;
  };
  devices?: Array<{
    name?: string;
    type?: string;
    vram_total?: number;
    vram_free?: number;
    torch_version?: string;
  }>;
}

export interface ComfyUICapabilities {
  stats: ComfyUISystemStats;
  nodeCount: number;
  localCheckpoints: string[];
  apiNodes: string[];
  configuredModels: string[];
  configuredModelsNotice?: string;
}

export function normalizeComfyUIUrl(value: string): string {
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new Error('请输入有效的 ComfyUI 地址，例如 http://127.0.0.1:8188。'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('ComfyUI 地址仅支持 HTTP 或 HTTPS。');
  if (url.username || url.password) throw new Error('请不要在地址中填写账号或密码。');
  let pathname: string;
  try { pathname = decodeURIComponent(url.pathname); } catch { throw new Error('ComfyUI 地址路径编码无效。'); }
  if (/(?:^|\/)(?:(?:sk|rk|tk|tl)[-_][\w-]{6,}|bearer(?:\s|%20)+[^/]+)(?:\/|$)/i.test(pathname)) throw new Error('请勿在 ComfyUI 服务地址中填写密钥。');
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/$/, '');
}

async function requestJson(url: string, path: string, timeoutMs = 8000, init: RequestInit = {}): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(`${url}${path}`, { ...init, signal: controller.signal, headers: { Accept: 'application/json', ...init.headers } });
  } catch (error) {
    if (controller.signal.aborted) throw new Error('连接 ComfyUI 超时，请检查服务和地址。');
    throw new Error(`无法连接 ComfyUI。请确认服务已启动，并允许当前页面跨域访问。${error instanceof Error ? `（${error.message}）` : ''}`);
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) throw new Error(`ComfyUI 返回 HTTP ${response.status}。`);
  try { return await response.json(); } catch { throw new Error('ComfyUI 返回了无效 JSON。'); }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export async function testComfyUIConnection(baseUrl: string): Promise<ComfyUICapabilities> {
  const url = normalizeComfyUIUrl(baseUrl);
  const statsValue = await requestJson(url, '/system_stats');
  if (!isRecord(statsValue)) throw new Error('ComfyUI system_stats 响应无效。');
  const objectInfo = await requestJson(url, '/object_info', 20000);
  if (!isRecord(objectInfo)) throw new Error('ComfyUI object_info 响应无效。');
  const checkpointEntry = objectInfo.CheckpointLoaderSimple;
  let localCheckpoints: string[] = [];
  if (isRecord(checkpointEntry) && isRecord(checkpointEntry.input) && isRecord(checkpointEntry.input.required)) {
    const checkpointInput = checkpointEntry.input.required.ckpt_name;
    if (Array.isArray(checkpointInput) && Array.isArray(checkpointInput[0])) {
      localCheckpoints = checkpointInput[0].filter((name): name is string => typeof name === 'string');
    }
  }
  const configured = objectInfo.GDKConfiguredModel;
  const profile = isRecord(configured) && isRecord(configured.input) && isRecord(configured.input.required) ? configured.input.required.profile : undefined;
  const meta = Array.isArray(profile) && isRecord(profile[1]) ? profile[1] : undefined;
  const options = Array.isArray(profile) && Array.isArray(profile[0]) ? profile[0] : meta?.options;
  const configuredModelsNotice = typeof meta?.tooltip === 'string' ? meta.tooltip.slice(0, 512) : undefined;
  const configuredModels = Array.isArray(options) ? [...new Set(options.filter((id): id is string => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)))] : [];
  const apiNodes = Object.keys(objectInfo).filter((name) => /api|openai|gemini|claude|deepseek|stability|replicate|fal|GDKTokenLinkChat|GDKHunyuanImage|GDKConfiguredModel/i.test(name)).sort();
  return { stats: statsValue as ComfyUISystemStats, nodeCount: Object.keys(objectInfo).length, localCheckpoints, apiNodes, configuredModels, configuredModelsNotice };
}

export interface HunyuanGenerateRequest {
  prompt: string;
  model: string;
  width: number;
  height: number;
  filenamePrefix: string;
}

export interface HunyuanGenerateResult {
  promptId: string;
  filename: string;
  content: Blob;
}

export function createHunyuanWorkflow(request: HunyuanGenerateRequest, credentialSlot = 'DEFAULT') {
  if (!request.prompt.trim()) throw new Error('生图提示词不能为空。');
  if (request.model !== 'hy-image-v3.5-preview') throw new Error('当前仅支持 hy-image-v3.5-preview 云端生图。');
  if (!Number.isSafeInteger(request.width) || !Number.isSafeInteger(request.height) || request.width < 256 || request.height < 256 || request.width > 8192 || request.height > 8192 || request.width * request.height > 16777216) throw new Error('生图尺寸超出混元接口限制。');
  return {
    '1': { class_type: 'GDKHunyuanImage', inputs: { prompt: request.prompt, model: request.model, width: request.width, height: request.height, ...(credentialSlot === 'DEFAULT' ? {} : { credential_slot: credentialSlot }) } },
    '2': { class_type: 'SaveImage', inputs: { filename_prefix: request.filenamePrefix, images: ['1', 0] } },
  };
}

function historyError(value: unknown): string {
  if (!isRecord(value) || !Array.isArray(value.messages)) return 'ComfyUI 工作流执行失败。';
  const messages = value.messages.flatMap((message) => {
    if (!Array.isArray(message) || !isRecord(message[1])) return [];
    const detail = message[1];
    return typeof detail.exception_message === 'string' ? [detail.exception_message] : [];
  });
  return messages[messages.length - 1] ?? 'ComfyUI 工作流执行失败。';
}

async function downloadOutput(url: string, image: Record<string, unknown>): Promise<{ filename: string; content: Blob }> {
  if (typeof image.filename !== 'string' || typeof image.subfolder !== 'string' || typeof image.type !== 'string') throw new Error('ComfyUI 输出图片信息无效。');
  const query = new URLSearchParams({ filename: image.filename, subfolder: image.subfolder, type: image.type });
  const response = await fetch(`${url}/view?${query}`);
  if (!response.ok) throw new Error(`下载 ComfyUI 输出图片失败（HTTP ${response.status}）。`);
  const content = await response.blob();
  if (!content.type.startsWith('image/') || content.size === 0) throw new Error('ComfyUI 输出不是有效图片。');
  return { filename: image.filename, content };
}

export interface CloudModelRequest extends HunyuanGenerateRequest {
  nodeType: string;
  credentialSlot?: string;
}

export type CloudModelResult = ({ kind: 'image' } & HunyuanGenerateResult) | { kind: 'text'; promptId: string; text: string };

function selectWorkflow(request: CloudModelRequest) {
  const slot = request.credentialSlot ?? 'DEFAULT';
  if (!/^[A-Z][A-Z0-9_]{0,23}$/.test(slot)) throw new Error('密钥槽位无效：请填别名，而不是 API Key。');
  if (!request.prompt.trim()) throw new Error('提示词不能为空。');
  if (request.nodeType === 'GDKConfiguredModel') {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(request.model)) throw new Error('无效的服务端模型注册名。');
    const inputs = { profile: request.model, prompt: request.prompt, width: request.width, height: request.height };
    return { outputId: '1', prompt: { '1': { class_type: 'GDKConfiguredModel', inputs } } };
  }
  const inputs = { model: request.model, prompt: request.prompt, credential_slot: slot };
  if (request.nodeType === 'GDKTokenLinkChat' && request.model === 'hy4-flash') {
    return { outputId: '1', prompt: { '1': { class_type: 'GDKTokenLinkChat', inputs } } };
  }
  if (request.nodeType === 'GDKHunyuanImage') {
    return { outputId: '2', prompt: createHunyuanWorkflow(request, slot) };
  }
  throw new Error('没有与所选模型和节点匹配的工作流，不会改用其他模型。');
}

export async function runCloudModel(baseUrl: string, request: CloudModelRequest): Promise<CloudModelResult> {
  const url = normalizeComfyUIUrl(baseUrl);
  const workflow = selectWorkflow(request);
  const submitted = await requestJson(url, '/prompt', 15000, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: workflow.prompt }),
  });
  if (!isRecord(submitted) || typeof submitted.prompt_id !== 'string') throw new Error('ComfyUI 未返回 prompt_id，提交结果不确定，请勿立即重复提交。');
  const promptId = submitted.prompt_id;
  const deadline = Date.now() + 10 * 60 * 1000;
  while (Date.now() < deadline) {
    const history = await requestJson(url, `/history/${encodeURIComponent(promptId)}`, 10000);
    if (isRecord(history) && isRecord(history[promptId])) {
      const record = history[promptId];
      if (isRecord(record.status) && record.status.status_str === 'error') throw new Error(historyError(record.status));
      const output = isRecord(record.outputs) ? record.outputs[workflow.outputId] : undefined;
      if (isRecord(output)) {
        if (Array.isArray(output.images)) {
          const image = output.images.find((image) => isRecord(image) && image.type === 'output');
          if (image) return { kind: 'image', promptId, ...await downloadOutput(url, image) };
        }
        if ((request.nodeType === 'GDKConfiguredModel' || request.nodeType === 'GDKTokenLinkChat') && Array.isArray(output.text)) {
          const text = output.text.filter((part): part is string => typeof part === 'string').join('\n').trim();
          if (text) return { kind: 'text', promptId, text };
        }
      }
      if (isRecord(record.status) && record.status.completed === true) throw new Error(`任务 ${promptId} 已完成，但指定输出节点未返回可用结果。`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`等待 ComfyUI 结果超时（prompt_id: ${promptId}）。请先在 ComfyUI 中核对任务，不要直接重复提交。`);
}

export async function generateHunyuanImage(baseUrl: string, request: HunyuanGenerateRequest): Promise<HunyuanGenerateResult> {
  const result = await runCloudModel(baseUrl, { ...request, nodeType: 'GDKHunyuanImage' });
  if (result.kind !== 'image') throw new Error('混元生图节点未返回图片。');
  return result;
}
