import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { Toast } from "@heroui/react";
import { SettingsProvider, ThemeProvider } from "open-board/web";
import { VaultHomePage } from "./pages/VaultHomePage";
import { VaultNodeBoardPage } from "./pages/VaultNodeBoardPage";
import { VaultReviewPage } from "./pages/VaultReviewPage";
import { VaultRoadmapPage } from "./pages/VaultRoadmapPage";

export function App() {
  return (
    <ThemeProvider>
      <SettingsProvider>
        <Toast.Provider placement="top end" />
        <BrowserRouter>
          <Routes>
            <Route path="/" element={<VaultHomePage />} />
            <Route path="/roadmap/:slug" element={<VaultRoadmapPage />} />
            <Route path="/review" element={<VaultReviewPage />} />
            <Route path="/learn/:slug/:nodeId" element={<VaultNodeBoardPage />} />
            {/* Legacy /vault/* aliases */}
            <Route path="/vault" element={<Navigate to="/" replace />} />
            <Route path="/vault/roadmap/:slug" element={<VaultRoadmapPage />} />
            <Route path="/vault/review" element={<VaultReviewPage />} />
            <Route path="/vault/learn/:slug/:nodeId" element={<VaultNodeBoardPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
      </SettingsProvider>
    </ThemeProvider>
  );
}
