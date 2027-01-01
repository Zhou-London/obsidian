import type {
  ArchiveConfirmRequest,
  ArchiveConfirmResponse,
  BoardIntentResponse,
  BoardState,
  HomeSummaryResponse,
  NodeWorkspaceResponse,
  NoteContentResponse,
  NoteSrsMutationRequest,
  NoteSrsMutationResponse,
  NotesListResponse,
  OverrideRequest,
  ReviewPoolGradeRequest,
  ReviewPoolGradeResponse,
  ReviewPoolObserveRequest,
  ReviewPoolObserveResponse,
  ReviewPoolResponse,
  RoadmapGraph,
  RoadmapNode,
  VaultIntentRequest,
} from "../shared/types";
import { requestJson } from "open-board/web";

const VAULT_API_BASE = "/api/vault";

export function getVaultAssetBaseUrl(slug: string): string {
  return `${VAULT_API_BASE}/roadmaps/${encodeURIComponent(slug)}/assets/`;
}

export function getNotesAssetBaseUrl(folder?: string): string {
  const clean = (folder ?? "").trim().replace(/^\/+|\/+$/g, "");
  if (!clean) return `${VAULT_API_BASE}/notes/assets/`;
  const encoded = clean
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return `${VAULT_API_BASE}/notes/assets/${encoded}/`;
}

export const vaultApi = {
  getHome(date?: string): Promise<HomeSummaryResponse> {
    const qs = date ? `?date=${encodeURIComponent(date)}` : "";
    return requestJson<HomeSummaryResponse>(`${VAULT_API_BASE}/home${qs}`);
  },

  getNotes(date?: string): Promise<NotesListResponse> {
    const qs = date ? `?date=${encodeURIComponent(date)}` : "";
    return requestJson<NotesListResponse>(`${VAULT_API_BASE}/notes${qs}`);
  },

  getNoteContent(notePath: string, date?: string): Promise<NoteContentResponse> {
    const params = new URLSearchParams({ path: notePath });
    if (date) params.set("date", date);
    return requestJson<NoteContentResponse>(
      `${VAULT_API_BASE}/notes/content?${params.toString()}`,
    );
  },

  mutateNoteSrs(body: NoteSrsMutationRequest): Promise<NoteSrsMutationResponse> {
    return requestJson<NoteSrsMutationResponse>(`${VAULT_API_BASE}/notes/srs`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  getRoadmap(slug: string): Promise<RoadmapGraph> {
    return requestJson<RoadmapGraph>(
      `${VAULT_API_BASE}/roadmaps/${encodeURIComponent(slug)}`,
    );
  },

  getNodeWorkspace(slug: string, nodeId: string): Promise<NodeWorkspaceResponse> {
    return requestJson<NodeWorkspaceResponse>(
      `${VAULT_API_BASE}/nodes/${encodeURIComponent(slug)}/${encodeURIComponent(nodeId)}`,
    );
  },

  sendNodeIntent(
    slug: string,
    nodeId: string,
    body: VaultIntentRequest,
  ): Promise<BoardIntentResponse> {
    return requestJson<BoardIntentResponse>(
      `${VAULT_API_BASE}/nodes/${encodeURIComponent(slug)}/${encodeURIComponent(nodeId)}/intent`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    );
  },

  confirmArchive(
    slug: string,
    nodeId: string,
    body: ArchiveConfirmRequest,
  ): Promise<ArchiveConfirmResponse> {
    return requestJson<ArchiveConfirmResponse>(
      `${VAULT_API_BASE}/nodes/${encodeURIComponent(slug)}/${encodeURIComponent(nodeId)}/archive/confirm`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    );
  },

  dismissArchive(
    slug: string,
    nodeId: string,
  ): Promise<{ ok: boolean; board: BoardState }> {
    return requestJson<{ ok: boolean; board: BoardState }>(
      `${VAULT_API_BASE}/nodes/${encodeURIComponent(slug)}/${encodeURIComponent(nodeId)}/archive/dismiss`,
      {
        method: "POST",
      },
    );
  },

  overrideNode(
    slug: string,
    nodeId: string,
    body: OverrideRequest,
  ): Promise<{ ok: boolean; node: RoadmapNode }> {
    return requestJson<{ ok: boolean; node: RoadmapNode }>(
      `${VAULT_API_BASE}/nodes/${encodeURIComponent(slug)}/${encodeURIComponent(nodeId)}/override`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    );
  },

  getReviewPool(date?: string): Promise<ReviewPoolResponse> {
    const qs = date ? `?date=${encodeURIComponent(date)}` : "";
    return requestJson<ReviewPoolResponse>(`${VAULT_API_BASE}/review-pool${qs}`);
  },

  gradeReviewItem(body: ReviewPoolGradeRequest): Promise<ReviewPoolGradeResponse> {
    return requestJson<ReviewPoolGradeResponse>(`${VAULT_API_BASE}/review-pool/grade`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  observeReviewScratchpad(
    body: ReviewPoolObserveRequest,
  ): Promise<ReviewPoolObserveResponse> {
    return requestJson<ReviewPoolObserveResponse>(
      `${VAULT_API_BASE}/review-pool/observe`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    );
  },
};
