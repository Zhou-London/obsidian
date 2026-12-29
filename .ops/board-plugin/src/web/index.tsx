import "./plugin.css";
import { VaultHomePage } from "./pages/VaultHomePage";
import { VaultNodeBoardPage } from "./pages/VaultNodeBoardPage";
import { VaultReviewPage } from "./pages/VaultReviewPage";
import { VaultRoadmapPage } from "./pages/VaultRoadmapPage";

export { VaultHomePage, VaultRoadmapPage, VaultReviewPage, VaultNodeBoardPage };

export const routes = [
  { path: "/vault", element: VaultHomePage },
  { path: "/vault/roadmap/:slug", element: VaultRoadmapPage },
  { path: "/vault/review", element: VaultReviewPage },
  { path: "/vault/learn/:slug/:nodeId", element: VaultNodeBoardPage },
  // Backwards-compatible aliases for legacy Vault Studio bookmarks
  { path: "/roadmap/:slug", element: VaultRoadmapPage },
  { path: "/review", element: VaultReviewPage },
  { path: "/learn/:slug/:nodeId", element: VaultNodeBoardPage },
];

export default {
  id: "vault-study",
  routes,
};
