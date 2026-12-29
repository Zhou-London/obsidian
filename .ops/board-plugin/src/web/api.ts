import type {
  ArchiveConfirmRequest,
  ArchiveConfirmResponse,
  BoardIntentResponse,
  BoardState,
  HomeSummaryResponse,
  NodeWorkspaceResponse,
  OverrideRequest,
  ReviewPoolGradeRequest,
  ReviewPoolGradeResponse,
  ReviewPoolObserveRequest,
  ReviewPoolObserveResponse,
  ReviewPoolResponse,
  RoadmapGraph,
  RoadmapNode,
  VaultIntentRequest,
} from "@vault-study/shared/types";
import { requestJson } from "@/lib/api";

const VAULT_API_BASE = "/api/plugins/vault-study";

export function getVaultAssetBaseUrl(slug: string): string {
  return `${VAULT_API_BASE}/roadmaps/${encodeURIComponent(slug)}/assets/`;
}

export const vaultApi = {
  getHome(date?: string): Promise<HomeSummaryResponse> {
    const qs = date ? `?date=${encodeURIComponent(date)}` : "";
    return requestJson<HomeSummaryResponse>(`${VAULT_API_BASE}/home${qs}`);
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
