# GameDevKit 开发约定

## 项目定位

游戏开发工具工作台，React 18 + TypeScript + Vite + Zustand，使用 npm workspaces 管理。工作台额外使用 React Router，工具不能依赖工作台的路由环境。

帧动画和 AI 美术生产已有实际业务；地图编辑、去背景和自动切割仍为独立占位工具。真实 ComfyUI 生成尚未接入。架构设计见 `.agent/architecture.md`。

## AI 美术工具接续入口

继续此功能前先读 `.agent/ai-art-production-handoff.md`，它是最新产品共识、已实现范围和下一步的交接依据，优先于早期 `.agent/comfyui-asset-generator-plan.md` 的产品范围和界面草图。

产品目标是**面向游戏开发的图像美术生产工具，适用于 2D 和 3D 游戏**，不是仅面向 2D 游戏的生图面板。主线：规范与需求 → 审样确认基准 → 批量制作 → 审核返工 → 规格整理与交付 → 增量补做。区分交付项、候选、正式版本；生成成功不等于验收通过。

用户已确认三工作区与轻量无限画布方向。`tools/asset-generator/` 已实现首版生产流程、私有持久化、完整 `.gdk-art` 项目文件、规范变更复核、ComfyUI 连接与模型配置，以及混元单候选云端生成闭环；真实 TokenHub 调用仍需用户本地配置 `TOKENHUB_API_KEY`，不得把模拟测试冒称真实生图验证。保留 ComfyUI 作为统一工作流层，模型可配置为本地 Checkpoint、云端 API 或具备图像能力的通用模型。

## 命令

- `npm install`：安装并链接所有工作区。
- `npm run dev`：启动工作台，默认 `http://127.0.0.1:5173`。
- `npm run build`：依赖边界检查、全量 TypeScript 检查、工作台构建。
- `npm run build:tools`：各工具独立构建。
- `npm run dev --workspace=./tools/frame-animator`：单独运行帧动画。
- `npm run build --workspace=./tools/frame-animator`：只构建帧动画。
- `npm test`：数据层、持久化和契约测试。
- `npm run test:e2e`：隔离浏览器中的工作台/独立版回归；测试默认使用本机 Chrome。
- `npm run check:boundaries`：检查包引用方向与公开入口。
- `npm run check:portability`：打包迁出及工具移除验证，产物放在忽略目录中。
- `npm run comfyui:start` / `comfyui:stop` / `comfyui:status`：管理项目内 ComfyUI。
- `npm run comfyui:logs`：实时查看 ComfyUI 日志，`Ctrl+C` 只停止查看。

## 目录与依赖方向

- `apps/workbench/`：首页、侧边栏、路由、注册表、最近操作、加载/错误边界及受控导航。
- `tools/<tool-id>/`：每个工具的完整业务包。包含 `manifest.ts`、`Page.tsx`、独立入口 `standalone.tsx`、独立构建配置、私有状态/持久化/组件。
- `runtime/ComfyUI/`：项目管理的官方 ComfyUI 源码；Python 环境、模型、输入输出、用户数据和日志不进入 Git。React 工具通过 API 调用，不 import Python 源码。
- `packages/tool-contracts/`：工具接入、可选宿主能力、版本化图片/帧序列产物契约；`/react` 提供可选宿主上下文。
- `packages/ui/`：主题、图标、基础组件、无 Router 依赖的 `ToolShell`。`styles.css` 为组件样式，`app.css` 由应用入口显式导入。
- `packages/browser-kit/`：图像处理、下载/剪贴板、通用 IndexedDB 封装，不包含工具数据库结构。
- `tests/`：自动回归；`tests/e2e/` 为浏览器测试。

禁止工具引用工作台或其他工具，禁止公共包反向引用业务包，禁止跨包相对路径和未公开深层导入。唯一的工具发现入口是工作台注册表对 `tools/*/manifest.ts` 的受控扫描。共享的是版本化代码与类型，不是业务 store 或数据库。

新增工具：在 `tools/` 新建一个独立包，提供轻量 manifest 和懒加载 Page，声明依赖、独立入口及构建配置，然后运行 `npm install` 更新锁文件。不要修改公共路由或首页列表。删除工具无需手工删路由。注册是构建期行为，不是运行时插件安装。

## 工具接入约定

- 页面接收 `ToolProps`，`host` 可缺省；缺少宿主不能影响导入、编辑、保存和导出。
- `ToolShell` 接收可选 `onBack`，不直接使用 Router。
- 最近操作通过 `host.onActivity` 上报，不能 import 工作台 Zustand store。
- 异步保存可注册 `host.registerBeforeLeave`；宿主等待成功后才进行 SPA 导航。浏览器强制关闭不能承诺异步保存一定完成。
- 工具业务 store、数据库及项目格式由自身管理。素材协作只交换版本化产物，不传内部 store、运行时 URL 或位图所有权。
- 素材交换协议已定义；工作台中转 UI 与中央素材服务不是现有能力。

## 帧动画持久化

- 工具私有仓储在 `tools/frame-animator/repository.ts`，数据库为 `gdk:frame-animator`。
- 从旧 `gamedevkit` 的 `project/frame-animator:current` 与 `animLib` 进行非破坏、可重试复制迁移，不能删除用户旧库。
- 业务格式有 `schemaVersion`。新数据不能被遗留迁移覆盖；跨 origin 不能直接读取旧浏览器存储。
- 完整项目文件 `.gdk-animation` 用于继续编辑和跨设备迁移，区别于面向引擎的 PNG + `.anim.json`。
- 会话使用 Web Locks 单写者锁，要求现代浏览器及 localhost/HTTPS；同源多个入口使用同一工具命名空间。
- 自动保存只追踪业务变更，串行写入并确认版本；播放/选中变化不应推迟保存，失败不能清除脏状态。
- Blob URL 和 ImageBitmap 必须明确归属并释放，卸载后迟到的解码/导入结果不能回写下一次会话。

## 界面与业务约定

- 工具使用 `ToolShell` 保持交互统一，私有 CSS 限定在工具根作用域。公共 UI 样式限定在 `.gdk-root`，宿主首页样式不得进入公共包。
- 图标集中在 `packages/ui/src/icons.tsx`；不散落内联 SVG。
- 高保真原型在 `mockup/index.html` 及 `mockup/shot-*.png`。
- `mockup/e2e-*.js` 是历史脚本，部分硬编码旧源码路径或删除整库，不得在用户真实浏览器数据中直接运行；优先使用 `tests/` 中的隔离测试。
- 帧动画使用 Canvas 2D。地图编辑未来可使用 PixiJS。
- 帧动画导出为逐帧 rect + 归一化锚点，帧尺寸可以不同。不要添加“保留格子尺寸”“统一画布导出”开关，除非目标引擎明确要求；播放防抖可将锚点设为脚底 Y=100%。
- ComfyUI 客户端、工作流、任务和生成历史应归未来素材生成工具所有，不进入工作台公共业务层。
