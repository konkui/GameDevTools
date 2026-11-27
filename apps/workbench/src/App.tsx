import { Component, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ErrorInfo, type ReactNode } from 'react';
import { createHashRouter, RouterProvider, useBlocker, useNavigate, useParams, Navigate } from 'react-router-dom';
import type { ToolHost } from '@gdk/tool-contracts';
import { Button, Icon, Modal } from '@gdk/ui';
import { HubPage } from './pages/HubPage';
import { getTool } from './core/registry';
import { useRecentStore } from './core/recent';

class ToolErrorBoundary extends Component<
  { children: ReactNode; onBack: () => void },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[workbench] 工具渲染失败', error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="tool-shell">
          <div className="tool-placeholder" role="alert">
            <h2>工具暂时无法显示</h2>
            <p>{this.state.error.message}</p>
            <Button onClick={this.props.onBack}>返回工作台</Button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function ToolRoute() {
  const { toolId = '' } = useParams();
  const navigate = useNavigate();
  const handlers = useRef(new Set<() => Promise<void>>());
  const saving = useRef(false);
  const [leaveError, setLeaveError] = useState<string | null>(null);
  const blocker = useBlocker(useCallback(() => handlers.current.size > 0, []));
  const host = useMemo<ToolHost>(() => ({
    onBack: () => navigate('/'),
    onActivity: (activity) => useRecentStore.getState().addRecent({
      ...activity,
      id: `${toolId}:${activity.id}`,
      toolId,
    }),
    registerBeforeLeave: (handler) => {
      handlers.current.add(handler);
      return () => { handlers.current.delete(handler); };
    },
  }), [navigate, toolId]);

  const saveAndLeave = useCallback(async () => {
    if (blocker.state !== 'blocked' || saving.current) return;
    saving.current = true;
    setLeaveError(null);
    try {
      for (const handler of [...handlers.current]) await handler();
      blocker.proceed();
    } catch (error) {
      setLeaveError(error instanceof Error ? error.message : '保存失败，请重试。');
    } finally {
      saving.current = false;
    }
  }, [blocker]);

  useEffect(() => {
    if (blocker.state === 'blocked' && leaveError === null) void saveAndLeave();
  }, [blocker.state, leaveError, saveAndLeave]);

  const tool = getTool(toolId);
  if (!tool) return <Navigate to="/" replace />;
  const Page = tool.component;
  return (
    <>
      <ToolErrorBoundary key={tool.id} onBack={() => navigate('/')}>
        <Suspense fallback={
          <div className="tool-shell">
            <div className="tool-placeholder">
              <div className="icon-ring"><Icon name={tool.icon} size={28} /></div>
              <div>正在加载 {tool.name}…</div>
            </div>
          </div>
        }>
          <Page host={host} />
        </Suspense>
      </ToolErrorBoundary>
      {blocker.state === 'blocked' && (
        <Modal title={leaveError ? '保存失败，已留在当前工具' : '正在保存'} onClose={() => {
          if (saving.current) return;
          blocker.reset();
          setLeaveError(null);
        }}>
          <p role={leaveError ? 'alert' : 'status'}>{leaveError ?? '正在保存本地修改，请稍候…'}</p>
          {leaveError && <div style={{ display: 'flex', gap: 8 }}>
            <Button onClick={() => void saveAndLeave()}>重试保存并离开</Button>
            <Button onClick={() => { blocker.reset(); setLeaveError(null); }}>取消离开</Button>
          </div>}
        </Modal>
      )}
    </>
  );
}

const router = createHashRouter([
  { path: '/', element: <HubPage /> },
  { path: '/tools/:toolId', element: <ToolRoute /> },
  { path: '*', element: <Navigate to="/" replace /> },
]);

export default function App() {
  return <RouterProvider router={router} />;
}
