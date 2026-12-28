import type { AgentContract, Annotation, HighlightColor, Manifest, NormalizedRect } from "./types";

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    /* ignore */
  }
  if (!res.ok) {
    const err: any = new Error(data?.message || `请求失败 (${res.status})`);
    err.status = res.status;
    err.code = data?.code || data?.error;
    err.payload = data;
    throw err;
  }
  return data as T;
}

export const api = {
  manifest: () => request<Manifest>("/api/manifest"),
  annotations: (docId: string) =>
    request<{ annotations: Annotation[] }>(`/api/annotations?docId=${encodeURIComponent(docId)}`).then((r) => r.annotations),
  createAnnotation: (payload: {
    docId: string;
    page: number;
    rects: NormalizedRect[];
    color: HighlightColor;
    text: string;
    blockId?: string | null;
  }) => request<{ annotation: Annotation }>("/api/annotations", { method: "POST", body: JSON.stringify(payload) }).then((r) => r.annotation),
  patchAnnotation: (id: string, payload: { color?: HighlightColor; note?: string }) =>
    request<{ annotation: Annotation }>(`/api/annotations/${id}`, { method: "PATCH", body: JSON.stringify(payload) }).then((r) => r.annotation),
  deleteAnnotation: (id: string) => request<{ ok: boolean }>(`/api/annotations/${id}`, { method: "DELETE" }),
  contract: () => request<AgentContract>("/api/agent/contract"),
  agentPreview: (payload: Record<string, unknown>) =>
    request<any>("/api/agent/preview", { method: "POST", body: JSON.stringify(payload) }),
};
