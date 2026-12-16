import type { BuildStatus, ServiceEvent, SessionState, WorkspaceSnapshot } from "@research-notes/shared";

export class ApiClient {
  constructor(public readonly baseUrl: string, private readonly token: string) {}

  async get<T>(route: string): Promise<T> { return this.request<T>("GET", route); }
  async post<T>(route: string, body: unknown = {}): Promise<T> { return this.request<T>("POST", route, body); }
  async patch<T>(route: string, body: unknown): Promise<T> { return this.request<T>("PATCH", route, body); }
  async put<T>(route: string, body: unknown): Promise<T> { return this.request<T>("PUT", route, body); }

  async bytes(route: string): Promise<ArrayBuffer> {
    const response = await fetch(`${this.baseUrl}${route}`, { headers: this.headers() });
    if (!response.ok) throw new Error(await errorText(response));
    return response.arrayBuffer();
  }

  events(onEvent: (event: ServiceEvent) => void, onState: (connected: boolean) => void): () => void {
    const url = new URL(this.baseUrl);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = "/events";
    url.searchParams.set("token", this.token);
    const socket = new WebSocket(url);
    socket.onopen = () => onState(true);
    socket.onclose = () => onState(false);
    socket.onerror = () => onState(false);
    socket.onmessage = (message) => onEvent(JSON.parse(String(message.data)) as ServiceEvent);
    return () => socket.close();
  }

  workspace(): Promise<WorkspaceSnapshot> { return this.get("/api/workspace"); }
  session(): Promise<SessionState> { return this.get("/api/session"); }
  buildStatus(noteId: string): Promise<BuildStatus> { return this.get(`/api/build/status?noteId=${encodeURIComponent(noteId)}`); }

  private async request<T>(method: string, route: string, body?: unknown): Promise<T> {
    const response = await fetch(`${this.baseUrl}${route}`, {
      method,
      headers: { ...this.headers(), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    if (!response.ok) throw new Error(await errorText(response));
    return response.json() as Promise<T>;
  }

  private headers(): Record<string, string> { return { authorization: `Bearer ${this.token}` }; }
}

async function errorText(response: Response): Promise<string> {
  const text = await response.text();
  try { return (JSON.parse(text) as { error?: string }).error ?? text; } catch { return text || `${response.status} ${response.statusText}`; }
}
