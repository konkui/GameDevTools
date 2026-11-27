import { createContext, useContext, type ReactNode } from 'react';
import type { ToolHost } from './index';

const EMPTY_HOST: ToolHost = Object.freeze({});
const HostContext = createContext<ToolHost>(EMPTY_HOST);

export function ToolHostProvider({ host, children }: { host?: ToolHost; children: ReactNode }) {
  return <HostContext.Provider value={host ?? EMPTY_HOST}>{children}</HostContext.Provider>;
}

export function useToolHost(): ToolHost {
  return useContext(HostContext);
}
