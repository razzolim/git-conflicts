import { contextBridge, ipcRenderer } from 'electron';
import type { ConflictApi, ConflictFileData, ConflictFileInfo, Side } from '../shared/types';

const api: ConflictApi = {
  info: () => ipcRenderer.invoke('app:info'),
  list: (): Promise<ConflictFileInfo[]> => ipcRenderer.invoke('conflicts:list'),
  load: (path: string): Promise<ConflictFileData> => ipcRenderer.invoke('conflicts:load', path),
  accept: (path, content, options) => ipcRenderer.invoke('conflicts:accept', path, content, options),
  acceptSide: (path: string, side: Side | 'none', options) =>
    ipcRenderer.invoke('conflicts:acceptSide', path, side, options),
  listChanges: () => ipcRenderer.invoke('changes:list'),
  loadChange: (path, options) => ipcRenderer.invoke('changes:load', path, options),
  writeChange: (path: string, content: string) => ipcRenderer.invoke('changes:write', path, content),
  stageChange: (path: string) => ipcRenderer.invoke('changes:stage', path),
  stagePartialChange: (path: string, content: string) =>
    ipcRenderer.invoke('changes:stagePartial', path, content),
  rollbackChange: (path: string, options: { staged: boolean; oldPath?: string }) =>
    ipcRenderer.invoke('changes:rollback', path, options),
  quit: (code?: number) => ipcRenderer.invoke('app:quit', code),
};

contextBridge.exposeInMainWorld('api', api);
