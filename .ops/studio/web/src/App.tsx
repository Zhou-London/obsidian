import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { Toast } from "@heroui/react";
import { SettingsProvider } from "@/lib/settings";
import { ThemeProvider } from "@/lib/theme";
import { HomePage } from "@/pages/HomePage";
import { RoadmapPage } from "@/pages/RoadmapPage";
import { WorkspacePage } from "@/pages/WorkspacePage";
import { ReviewPage } from "@/pages/ReviewPage";

export function App() {
  return (
    <ThemeProvider>
      <SettingsProvider>
        <Toast.Provider placement="top end" className="top-16" />
        <BrowserRouter>
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/roadmap/:slug" element={<RoadmapPage />} />
            <Route path="/learn/:slug/:nodeId" element={<WorkspacePage />} />
            <Route path="/review" element={<ReviewPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
      </SettingsProvider>
    </ThemeProvider>
  );
}
