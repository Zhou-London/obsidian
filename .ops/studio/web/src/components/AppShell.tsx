import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { Button, Tooltip } from "@heroui/react";
import { ArrowLeft, Moon, Settings, Sun } from "lucide-react";
import { SettingsModal } from "@/components/modals/SettingsModal";
import { useStudioSettings } from "@/lib/settings";
import { useTheme } from "@/lib/theme";

interface AppShellProps {
  title: string;
  backTo?: string;
  backLabel?: string;
  headerMeta?: ReactNode;
  headerActions?: ReactNode;
  fullBleed?: boolean;
  children: ReactNode;
}

export function AppShell({
  title,
  backTo,
  backLabel = "返回",
  headerMeta,
  headerActions,
  fullBleed = false,
  children,
}: AppShellProps) {
  const navigate = useNavigate();
  const { resolved } = useTheme();
  const { updateSettings } = useStudioSettings();
  const [settingsOpen, setSettingsOpen] = useState(false);

  const handleToggleTheme = () => {
    const nextTheme = resolved === "dark" ? "light" : "dark";
    void updateSettings({ theme: nextTheme }).catch(() => {
      // Theme already applied optimistically
    });
  };

  return (
    <div
      className={
        fullBleed
          ? "h-dvh overflow-hidden flex flex-col bg-background text-foreground"
          : "min-h-dvh flex flex-col bg-background text-foreground"
      }
    >
      <header className="sticky top-0 z-30 h-14 shrink-0 border-b border-separator bg-surface/90 backdrop-blur-md px-4 md:px-6 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {backTo ? (
            <Tooltip delay={400}>
              <Button
                isIconOnly
                variant="ghost"
                size="sm"
                aria-label={backLabel}
                onPress={() => navigate(backTo)}
              >
                <ArrowLeft className="size-4" aria-hidden="true" />
              </Button>
              <Tooltip.Content>
                <p>{backLabel}</p>
              </Tooltip.Content>
            </Tooltip>
          ) : null}
          <h1 className="text-base md:text-2xl font-semibold tracking-tight truncate m-0 leading-tight text-foreground">
            {title}
          </h1>
          {headerMeta ? (
            <div className="hidden xs:flex items-center gap-2 shrink-0">{headerMeta}</div>
          ) : null}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {headerActions}
          <Tooltip delay={400}>
            <Button
              isIconOnly
              variant="ghost"
              size="sm"
              aria-label="设置"
              onPress={() => setSettingsOpen(true)}
            >
              <Settings className="size-4" aria-hidden="true" />
            </Button>
            <Tooltip.Content>
              <p>设置</p>
            </Tooltip.Content>
          </Tooltip>
          <Tooltip delay={400}>
            <Button
              isIconOnly
              variant="ghost"
              size="sm"
              aria-label={resolved === "dark" ? "切换到浅色模式" : "切换到深色模式"}
              onPress={handleToggleTheme}
            >
              {resolved === "dark" ? (
                <Sun className="size-4" aria-hidden="true" />
              ) : (
                <Moon className="size-4" aria-hidden="true" />
              )}
            </Button>
            <Tooltip.Content>
              <p>{resolved === "dark" ? "浅色模式" : "深色模式"}</p>
            </Tooltip.Content>
          </Tooltip>
        </div>
      </header>

      <main
        className={
          fullBleed
            ? "flex-1 min-h-0 flex flex-col overflow-hidden"
            : "flex-1 w-full max-w-[1040px] mx-auto px-4 md:px-6 lg:px-8 py-6 md:py-8"
        }
      >
        {children}
      </main>

      <SettingsModal isOpen={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </div>
  );
}
