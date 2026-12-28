import type {
  ArchiveConfirmRequest,
  ArchiveConfirmResponse,
  BoardState,
  HealthResponse,
  HomeSummaryResponse,
  IntentRequest,
  IntentResponse,
  NodeWorkspaceResponse,
  OverrideRequest,
  PermissionResolveRequest,
  ReviewPoolGradeRequest,
  ReviewPoolGradeResponse,
  ReviewPoolObserveRequest,
  ReviewPoolObserveResponse,
  ReviewPoolResponse,
  RoadmapGraph,
  RoadmapNode,
  StudioSettings,
  UpdateBoardRequest,
  WidgetTelemetryRequest,
} from "@shared/types";

export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(message: string, status: number, body?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...(init?.headers ?? {}),
      },
    });
  } catch {
    throw new ApiError("无法连接到本地学习服务，请确认服务已启动后重试。", 0);
  }

  let data: unknown = null;
  const text = await response.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }

  if (!response.ok) {
    const serverMessage =
      typeof data === "object" && data !== null && "error" in data && typeof data.error === "string"
        ? data.error
        : typeof data === "object" &&
            data !== null &&
            "message" in data &&
            typeof data.message === "string"
          ? data.message
          : null;

    const fallback =
      response.status === 404
        ? "未找到对应的学习内容，请返回重试。"
        : response.status === 409
          ? "白板内容已有更新，正在同步最新版本。"
          : "请求暂时未完成，请稍后重试。";

    throw new ApiError(serverMessage ?? fallback, response.status, data);
  }

  return data as T;
}

export const api = {
  getHealth(): Promise<HealthResponse> {
    return requestJson<HealthResponse>("/api/health");
  },

  getSettings(): Promise<StudioSettings> {
    return requestJson<StudioSettings>("/api/settings");
  },

  updateSettings(payload: Partial<StudioSettings>): Promise<StudioSettings> {
    return requestJson<StudioSettings>("/api/settings", {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  },

  getHome(): Promise<HomeSummaryResponse> {
    return requestJson<HomeSummaryResponse>("/api/home");
  },

  getRoadmap(slug: string): Promise<RoadmapGraph> {
    return requestJson<RoadmapGraph>(`/api/roadmaps/${encodeURIComponent(slug)}`);
  },

  getNodeWorkspace(slug: string, nodeId: string): Promise<NodeWorkspaceResponse> {
    return requestJson<NodeWorkspaceResponse>(
      `/api/nodes/${encodeURIComponent(slug)}/${encodeURIComponent(nodeId)}`,
    );
  },

  updateBoard(
    slug: string,
    nodeId: string,
    payload: UpdateBoardRequest,
  ): Promise<{ ok: true; board: BoardState }> {
    return requestJson<{ ok: true; board: BoardState }>(
      `/api/nodes/${encodeURIComponent(slug)}/${encodeURIComponent(nodeId)}`,
      {
        method: "PUT",
        body: JSON.stringify(payload),
      },
    );
  },

  sendIntent(slug: string, nodeId: string, payload: IntentRequest): Promise<IntentResponse> {
    return requestJson<IntentResponse>(
      `/api/nodes/${encodeURIComponent(slug)}/${encodeURIComponent(nodeId)}/intent`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
  },

  cancelTurn(slug: string, nodeId: string): Promise<{ ok: true }> {
    return requestJson<{ ok: true }>(
      `/api/nodes/${encodeURIComponent(slug)}/${encodeURIComponent(nodeId)}/cancel`,
      {
        method: "POST",
      },
    );
  },

  confirmArchive(
    slug: string,
    nodeId: string,
    payload: ArchiveConfirmRequest,
  ): Promise<ArchiveConfirmResponse> {
    return requestJson<ArchiveConfirmResponse>(
      `/api/nodes/${encodeURIComponent(slug)}/${encodeURIComponent(nodeId)}/archive/confirm`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
  },

  dismissArchive(slug: string, nodeId: string): Promise<{ ok: true; board: BoardState }> {
    return requestJson<{ ok: true; board: BoardState }>(
      `/api/nodes/${encodeURIComponent(slug)}/${encodeURIComponent(nodeId)}/archive/dismiss`,
      {
        method: "POST",
      },
    );
  },

  overrideNode(
    slug: string,
    nodeId: string,
    payload: OverrideRequest,
  ): Promise<{ ok: true; node: RoadmapNode }> {
    return requestJson<{ ok: true; node: RoadmapNode }>(
      `/api/nodes/${encodeURIComponent(slug)}/${encodeURIComponent(nodeId)}/override`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
  },

  sendWidgetTelemetry(
    slug: string,
    nodeId: string,
    payload: WidgetTelemetryRequest,
  ): Promise<{ ok: true; board: BoardState }> {
    return requestJson<{ ok: true; board: BoardState }>(
      `/api/nodes/${encodeURIComponent(slug)}/${encodeURIComponent(nodeId)}/widget-telemetry`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
  },

  resolvePermission(
    requestId: string,
    payload: PermissionResolveRequest,
  ): Promise<{ ok: true }> {
    return requestJson<{ ok: true }>(`/api/permissions/${encodeURIComponent(requestId)}`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  getReviewPool(): Promise<ReviewPoolResponse> {
    return requestJson<ReviewPoolResponse>("/api/review-pool");
  },

  gradeReviewItem(payload: ReviewPoolGradeRequest): Promise<ReviewPoolGradeResponse> {
    return requestJson<ReviewPoolGradeResponse>("/api/review-pool/grade", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  observeReviewScratchpad(
    payload: ReviewPoolObserveRequest,
  ): Promise<ReviewPoolObserveResponse> {
    return requestJson<ReviewPoolObserveResponse>("/api/review-pool/observe", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
};
