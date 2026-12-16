export {};

declare global {
  interface Window {
    researchNotes: {
      connection(): Promise<{ baseUrl: string; token: string }>;
      terminal: {
        start(): Promise<void>;
        write(data: string): void;
        resize(cols: number, rows: number): void;
        onData(callback: (data: string) => void): () => void;
        onExit(callback: (code: number) => void): () => void;
      };
      savePdf(noteId: string, title: string): Promise<{ canceled: boolean; path?: string }>;
      getSettings(): Promise<{ distribution: string; workspaceRoot: string; terminalBackground: string }>;
      setSettings(settings: { distribution: string; workspaceRoot: string; terminalBackground: string }): Promise<void>;
    };
  }
}
