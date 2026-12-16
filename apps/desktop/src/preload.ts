import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("researchNotes", {
  connection: () => ipcRenderer.invoke("connection"),
  terminal: {
    start: () => ipcRenderer.invoke("terminal:start"),
    write: (data: string) => ipcRenderer.send("terminal:write", data),
    resize: (cols: number, rows: number) => ipcRenderer.send("terminal:resize", { cols, rows }),
    onData: (callback: (data: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, data: string) => callback(data);
      ipcRenderer.on("terminal:data", listener);
      return () => ipcRenderer.removeListener("terminal:data", listener);
    },
    onExit: (callback: (code: number) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, code: number) => callback(code);
      ipcRenderer.on("terminal:exit", listener);
      return () => ipcRenderer.removeListener("terminal:exit", listener);
    }
  },
  savePdf: (noteId: string, title: string) => ipcRenderer.invoke("save-pdf", { noteId, title }),
  getSettings: () => ipcRenderer.invoke("settings:get"),
  setSettings: (settings: { distribution: string; workspaceRoot: string }) => ipcRenderer.invoke("settings:set", settings)
});
