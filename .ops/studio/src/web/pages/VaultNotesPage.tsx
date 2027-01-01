import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Alert,
  Button,
  Card,
  Chip,
  EmptyState,
  Input,
  Label,
  ListBox,
  Modal,
  ScrollShadow,
  Select,
  Separator,
  Skeleton,
  Spinner,
  Surface,
  Tabs,
  TextArea,
  TextField,
  toast,
} from "@heroui/react";
import {
  BookMarked,
  Folder,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import type {
  NoteContentResponse,
  NoteFolderSummary,
  NoteSrsAction,
  NotesListResponse,
  VaultNoteItem,
} from "../../shared/types";
import { AppShell, RichMarkdown } from "open-board/web";
import { getNotesAssetBaseUrl, vaultApi } from "../api";
import { AgentSelector } from "../components/AgentSelector";
import {
  formatShortDate,
  getNoteSrsStatusChipColor,
  getNoteSrsStatusLabel,
} from "../labels";

type SrsFilter = "all" | "srs" | "plain";

const ALL_FOLDERS_KEY = "__all__";
const ROOT_FOLDER_KEY = "__root__";
const ROOT_FOLDER_LABEL = "未分类";

const OBSIDIAN_IMAGE_EMBED_RE =
  /!\[\[([^\[\]\n|]+?\.(?:png|jpe?g|webp|gif|svg))(?:\|([^\[\]\n]*))?\]\]/gi;

function normalizeObsidianImageEmbeds(markdown: string): string {
  if (!markdown || !markdown.includes("![[")) return markdown;
  const segments = markdown.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return segments
    .map((segment, index) => {
      if (index % 2 === 1) return segment;
      return segment.replace(
        OBSIDIAN_IMAGE_EMBED_RE,
        (_full, rawTarget: string, rawAlias?: string) => {
          const target = rawTarget.trim();
          const encodedTarget = target
            .split("/")
            .map((part) => encodeURIComponent(part))
            .join("/");
          const alias = (rawAlias ?? "").trim();
          const alt =
            alias && !/^\d+(?:x\d+)?$/i.test(alias)
              ? alias
              : (target.split("/").pop()?.replace(/\.[^.]+$/, "") ?? "图片");
          return `![${alt}](${encodedTarget})`;
        },
      );
    })
    .join("");
}

function folderKeyOf(folder: string): string {
  return folder || ROOT_FOLDER_KEY;
}

function recomputeFoldersSummary(
  prevFolders: NoteFolderSummary[],
  notes: VaultNoteItem[],
): NoteFolderSummary[] {
  const stats = new Map<string, { active: number; due: number }>();
  for (const n of notes) {
    const cur = stats.get(n.folder) ?? { active: 0, due: 0 };
    if (n.srsStatus === "active" || n.srsStatus === "due") cur.active += 1;
    if (n.srsStatus === "due") cur.due += 1;
    stats.set(n.folder, cur);
  }
  return prevFolders.map((f) => {
    const next = stats.get(f.folder) ?? { active: 0, due: 0 };
    return { ...f, srsActiveCount: next.active, srsDueCount: next.due };
  });
}

export function VaultNotesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [data, setData] = useState<NotesListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [srsFilter, setSrsFilter] = useState<SrsFilter>("all");
  const [selectedFolder, setSelectedFolder] = useState<string>(
    () => searchParams.get("folder") || ALL_FOLDERS_KEY,
  );
  const [query, setQuery] = useState("");

  const [activeNotePath, setActiveNotePath] = useState<string | null>(null);
  const [noteDetail, setNoteDetail] = useState<NoteContentResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [showEnrollForm, setShowEnrollForm] = useState(false);
  const [promptsInput, setPromptsInput] = useState("");
  const [mutatingAction, setMutatingAction] = useState<NoteSrsAction | null>(null);
  const modalBodyRef = useRef<HTMLDivElement>(null);

  const loadNotes = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await vaultApi.getNotes();
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载笔记列表失败，请重试。");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadNotes();
  }, [loadNotes]);

  const openNote = useCallback(async (notePath: string) => {
    setActiveNotePath(notePath);
    setNoteDetail(null);
    setDetailError(null);
    setDetailLoading(true);
    setShowEnrollForm(false);
    setPromptsInput("");
    try {
      const res = await vaultApi.getNoteContent(notePath);
      setNoteDetail(res);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : "读取笔记内容失败。");
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const selectFolder = useCallback(
    (nextFolder: string) => {
      const normalized = nextFolder || ALL_FOLDERS_KEY;
      setSelectedFolder(normalized);
      const nextParams = new URLSearchParams(searchParams);
      if (normalized === ALL_FOLDERS_KEY) {
        nextParams.delete("folder");
      } else {
        nextParams.set("folder", normalized);
      }
      setSearchParams(nextParams, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  useEffect(() => {
    const urlFolder = searchParams.get("folder") || ALL_FOLDERS_KEY;
    setSelectedFolder(urlFolder);
  }, [searchParams]);

  useEffect(() => {
    const requested = searchParams.get("open");
    if (!requested) return;
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete("open");
    setSearchParams(nextParams, { replace: true });
    void openNote(requested);
  }, [searchParams, setSearchParams, openNote]);

  const closeNote = () => {
    setActiveNotePath(null);
    setNoteDetail(null);
    setDetailError(null);
    setShowEnrollForm(false);
    setPromptsInput("");
  };

  const applyUpdatedNote = (updated: VaultNoteItem) => {
    setNoteDetail((prev) => (prev ? { ...prev, note: updated } : prev));
    setData((prev) => {
      if (!prev) return prev;
      const notes = prev.notes.map((n) => (n.path === updated.path ? updated : n));
      return {
        ...prev,
        notes,
        folders: recomputeFoldersSummary(prev.folders, notes),
        srsActiveCount: notes.filter(
          (n) => n.srsStatus === "active" || n.srsStatus === "due",
        ).length,
        srsDueCount: notes.filter((n) => n.srsStatus === "due").length,
      };
    });
  };

  const handleSrsMutation = async (action: NoteSrsAction) => {
    if (!noteDetail || mutatingAction) return;
    setMutatingAction(action);
    try {
      const prompts =
        action === "add"
          ? promptsInput
              .split("\n")
              .map((line) => line.trim())
              .filter(Boolean)
          : undefined;
      const res = await vaultApi.mutateNoteSrs({
        path: noteDetail.note.path,
        action,
        prompts,
      });
      applyUpdatedNote(res.note);
      setShowEnrollForm(false);
      setPromptsInput("");
      // Keep focus inside dialog when the clicked SRS action button unmounts so Escape/Tab stay active
      requestAnimationFrame(() => {
        modalBodyRef.current?.closest<HTMLElement>("[role='dialog']")?.focus();
      });
      const message =
        action === "add"
          ? "已加入全局遗忘池"
          : action === "pause"
            ? "已暂停复习（保留历史记录）"
            : action === "resume"
              ? "已恢复复习调度"
              : "已移出遗忘池";
      toast.success(message);
    } catch (err) {
      toast.danger(err instanceof Error ? err.message : "更新遗忘池状态失败");
    } finally {
      setMutatingAction(null);
    }
  };

  const filteredNotes = useMemo(() => {
    const notes = data?.notes ?? [];
    const normalizedQuery = query.trim().toLowerCase();
    return notes.filter((note) => {
      if (srsFilter === "srs" && note.srsStatus === "none") return false;
      if (srsFilter === "plain" && note.srsStatus !== "none") return false;
      if (selectedFolder !== ALL_FOLDERS_KEY) {
        if (folderKeyOf(note.folder) !== selectedFolder) return false;
      }
      if (normalizedQuery) {
        const haystack = [note.title, note.folder, note.path, ...note.tags]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(normalizedQuery)) return false;
      }
      return true;
    });
  }, [data?.notes, srsFilter, selectedFolder, query]);

  const groupedNotes = useMemo(() => {
    const buckets = new Map<string, VaultNoteItem[]>();
    for (const note of filteredNotes) {
      const key = folderKeyOf(note.folder);
      const list = buckets.get(key);
      if (list) list.push(note);
      else buckets.set(key, [note]);
    }
    const orderedKeys: string[] = [];
    for (const f of data?.folders ?? []) {
      const key = folderKeyOf(f.folder);
      if (buckets.has(key)) orderedKeys.push(key);
    }
    for (const key of buckets.keys()) {
      if (!orderedKeys.includes(key)) orderedKeys.push(key);
    }
    const labelByKey = new Map(
      (data?.folders ?? []).map((f) => [folderKeyOf(f.folder), f.label]),
    );
    return orderedKeys.map((key) => {
      const notes = buckets.get(key) ?? [];
      return {
        folderKey: key,
        label:
          labelByKey.get(key) ??
          (key === ROOT_FOLDER_KEY ? ROOT_FOLDER_LABEL : key),
        notes,
        srsActiveCount: notes.filter(
          (n) => n.srsStatus === "active" || n.srsStatus === "due",
        ).length,
        srsDueCount: notes.filter((n) => n.srsStatus === "due").length,
      };
    });
  }, [filteredNotes, data?.folders]);

  const selectedFolderLabel = useMemo(() => {
    if (selectedFolder === ALL_FOLDERS_KEY) return "全部目录";
    const matched = data?.folders.find(
      (f) => folderKeyOf(f.folder) === selectedFolder,
    );
    if (matched) return matched.label;
    return selectedFolder === ROOT_FOLDER_KEY ? ROOT_FOLDER_LABEL : selectedFolder;
  }, [selectedFolder, data?.folders]);

  const renderedMarkdown = useMemo(
    () => normalizeObsidianImageEmbeds(noteDetail?.markdown || "（空笔记）"),
    [noteDetail?.markdown],
  );

  return (
    <AppShell
      title="笔记"
      backTo="/"
      backLabel="返回首页"
      headerMeta={
        data ? (
          <>
            <Chip size="sm" variant="soft" color="default">
              <Chip.Label className="font-mono tabular-nums">
                {data.totalNotes} 篇
              </Chip.Label>
            </Chip>
            {data.srsActiveCount > 0 ? (
              <Chip size="sm" variant="soft" color="success">
                <Chip.Label className="font-mono tabular-nums">
                  遗忘池 {data.srsActiveCount}
                </Chip.Label>
              </Chip>
            ) : null}
          </>
        ) : null
      }
      headerActions={<AgentSelector compact />}
    >
      {loading ? (
        <div className="flex flex-col gap-4" aria-busy="true" aria-label="正在加载笔记列表">
          <Skeleton className="h-12 w-full rounded-2xl" />
          <Skeleton className="h-20 w-full rounded-2xl" />
          <Skeleton className="h-20 w-full rounded-2xl" />
        </div>
      ) : error ? (
        <Alert status="danger">
          <Alert.Indicator />
          <Alert.Content className="flex flex-col gap-4">
            <Alert.Title>无法加载笔记列表</Alert.Title>
            <Alert.Description>{error}</Alert.Description>
            <div>
              <Button variant="primary" onPress={() => void loadNotes()}>
                <RefreshCw className="size-4" aria-hidden="true" />
                <span>重新加载</span>
              </Button>
            </div>
          </Alert.Content>
        </Alert>
      ) : data ? (
        <div className="flex flex-col gap-6">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <Tabs
              className="shrink-0"
              selectedKey={srsFilter}
              onSelectionChange={(key) => {
                const val = String(key);
                if (val === "all" || val === "srs" || val === "plain") {
                  setSrsFilter(val);
                }
              }}
            >
              <Tabs.ListContainer>
                <Tabs.List aria-label="按遗忘池状态筛选">
                  <Tabs.Tab id="all" className="whitespace-nowrap px-3">
                    全部
                    <Tabs.Indicator />
                  </Tabs.Tab>
                  <Tabs.Tab id="srs" className="whitespace-nowrap px-3">
                    遗忘池
                    <Tabs.Indicator />
                  </Tabs.Tab>
                  <Tabs.Tab id="plain" className="whitespace-nowrap px-3">
                    未纳管
                    <Tabs.Indicator />
                  </Tabs.Tab>
                </Tabs.List>
              </Tabs.ListContainer>
            </Tabs>

            <div className="flex items-center gap-2 flex-1 md:max-w-md justify-end">
              {data.folders.length > 0 ? (
                <Select
                  aria-label="按目录筛选"
                  variant="secondary"
                  value={selectedFolder}
                  onChange={(val) =>
                    selectFolder(val ? String(val) : ALL_FOLDERS_KEY)
                  }
                  className="w-32 xs:w-40 shrink-0"
                >
                  <Select.Trigger>
                    <Select.Value className="truncate">
                      {() => selectedFolderLabel}
                    </Select.Value>
                    <Select.Indicator />
                  </Select.Trigger>
                  <Select.Popover placement="bottom end" className="min-w-52">
                    <ListBox>
                      <ListBox.Item id={ALL_FOLDERS_KEY} textValue="全部目录">
                        <div className="flex items-center justify-between gap-2 w-full">
                          <span className="truncate">全部目录</span>
                          <span className="font-mono text-xs text-muted tabular-nums shrink-0">
                            {data.totalNotes}
                          </span>
                        </div>
                        <ListBox.ItemIndicator />
                      </ListBox.Item>
                      {data.folders.map((folder) => {
                        const key = folderKeyOf(folder.folder);
                        return (
                          <ListBox.Item
                            key={key}
                            id={key}
                            textValue={folder.label}
                          >
                            <div className="flex items-center justify-between gap-2 w-full">
                              <span className="truncate">{folder.label}</span>
                              <span className="font-mono text-xs text-muted tabular-nums shrink-0">
                                {folder.noteCount}
                              </span>
                            </div>
                            <ListBox.ItemIndicator />
                          </ListBox.Item>
                        );
                      })}
                    </ListBox>
                  </Select.Popover>
                </Select>
              ) : null}

              <TextField
                fullWidth
                aria-label="搜索笔记"
                value={query}
                onChange={setQuery}
              >
                <div className="relative flex items-center w-full">
                  <Search
                    className="size-4 text-muted absolute left-3 pointer-events-none"
                    aria-hidden="true"
                  />
                  <Input
                    variant="secondary"
                    placeholder="搜索笔记…"
                    className="pl-9 w-full"
                  />
                </div>
              </TextField>
            </div>
          </div>

          {data.totalNotes === 0 ? (
            <Card variant="default" className="p-8">
              <Card.Content>
                <EmptyState className="flex flex-col items-center gap-3 text-center py-4">
                  <BookMarked className="size-8 text-muted" aria-hidden="true" />
                  <p className="text-base font-medium text-foreground m-0">
                    Notes/ 还没有笔记文件
                  </p>
                  <p className="text-sm text-muted m-0 max-w-md">
                    将已有知识、实战复盘或概念卡片放入 Notes/（支持任意浅层主题子目录）。写完后可在这里一键加入全局遗忘池，或在 Obsidian 属性中直接设置 srs: true。
                  </p>
                </EmptyState>
              </Card.Content>
            </Card>
          ) : filteredNotes.length === 0 ? (
            <Card variant="default" className="p-8">
              <Card.Content>
                <EmptyState className="flex flex-col items-center gap-3 text-center py-4">
                  <p className="text-sm font-medium text-foreground m-0">
                    没有匹配的笔记
                  </p>
                  <Button
                    size="sm"
                    variant="secondary"
                    onPress={() => {
                      setSrsFilter("all");
                      selectFolder(ALL_FOLDERS_KEY);
                      setQuery("");
                    }}
                  >
                    重置筛选
                  </Button>
                </EmptyState>
              </Card.Content>
            </Card>
          ) : (
            <div className="flex flex-col gap-8">
              {groupedNotes.map((group) => (
                <section
                  key={group.folderKey}
                  aria-label={group.label}
                  className="flex flex-col gap-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      {selectedFolder === ALL_FOLDERS_KEY &&
                      data.folders.length > 1 ? (
                        <button
                          type="button"
                          onClick={() => selectFolder(group.folderKey)}
                          className="flex items-center gap-2 min-w-0 rounded-lg border-0 bg-transparent px-1 py-1 -mx-1 -my-1 text-left text-foreground hover:text-accent cursor-pointer studio-motion focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                        >
                          <Folder
                            className="size-4 text-muted shrink-0"
                            aria-hidden="true"
                          />
                          <h2 className="text-sm md:text-base font-semibold m-0 truncate">
                            {group.label}
                          </h2>
                        </button>
                      ) : (
                        <div className="flex items-center gap-2 min-w-0">
                          <Folder
                            className="size-4 text-muted shrink-0"
                            aria-hidden="true"
                          />
                          <h2 className="text-sm md:text-base font-semibold text-foreground m-0 truncate">
                            {group.label}
                          </h2>
                        </div>
                      )}

                      <Chip
                        size="sm"
                        variant="soft"
                        color="default"
                        className="shrink-0"
                      >
                        <Chip.Label className="font-mono tabular-nums">
                          {group.notes.length}
                        </Chip.Label>
                      </Chip>

                      {group.srsDueCount > 0 ? (
                        <Chip
                          size="sm"
                          variant="soft"
                          color="accent"
                          className="shrink-0"
                        >
                          <Chip.Label className="font-mono tabular-nums">
                            待复习 {group.srsDueCount}
                          </Chip.Label>
                        </Chip>
                      ) : group.srsActiveCount > 0 ? (
                        <Chip
                          size="sm"
                          variant="soft"
                          color="success"
                          className="shrink-0"
                        >
                          <Chip.Label className="font-mono tabular-nums">
                            遗忘池 {group.srsActiveCount}
                          </Chip.Label>
                        </Chip>
                      ) : null}
                    </div>

                    {selectedFolder !== ALL_FOLDERS_KEY &&
                    data.folders.length > 1 ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        onPress={() => selectFolder(ALL_FOLDERS_KEY)}
                        className="shrink-0"
                      >
                        全部目录
                      </Button>
                    ) : null}
                  </div>

                  <Separator />

                  <div className="flex flex-col gap-2">
                    {group.notes.map((note) => {
                      const visibleTags = note.tags
                        .filter((tag) => tag !== "srs")
                        .slice(0, 3);
                      return (
                        <Surface
                          key={note.path}
                          variant="default"
                          className={`rounded-2xl shadow-surface studio-motion ${
                            note.srsStatus === "due" ? "ring-1 ring-accent" : ""
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => void openNote(note.path)}
                            className="w-full min-h-14 text-left rounded-2xl border-0 bg-transparent p-4 flex flex-col xs:flex-row xs:items-center justify-between gap-2 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                          >
                            <div className="flex flex-col gap-1 min-w-0">
                              <span className="text-sm font-medium text-foreground truncate">
                                {note.title}
                              </span>
                              {visibleTags.length > 0 ? (
                                <div className="flex items-center gap-2 flex-wrap text-xs text-muted">
                                  {visibleTags.map((tag) => (
                                    <span key={tag} className="font-mono">
                                      #{tag}
                                    </span>
                                  ))}
                                </div>
                              ) : null}
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              {note.nextReviewAt ? (
                                <span className="font-mono text-xs tabular-nums text-muted">
                                  {formatShortDate(note.nextReviewAt)}
                                </span>
                              ) : (
                                <span className="font-mono text-xs tabular-nums text-muted">
                                  {formatShortDate(note.updatedAt)}
                                </span>
                              )}
                              {note.srsStatus !== "none" ? (
                                <Chip
                                  size="sm"
                                  variant="soft"
                                  color={getNoteSrsStatusChipColor(
                                    note.srsStatus,
                                  )}
                                >
                                  <Chip.Label>
                                    {getNoteSrsStatusLabel(note.srsStatus)}
                                  </Chip.Label>
                                </Chip>
                              ) : null}
                            </div>
                          </button>
                        </Surface>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
      ) : null}

      <Modal.Backdrop
        isOpen={Boolean(activeNotePath)}
        onOpenChange={(open) => {
          if (!open) closeNote();
        }}
        variant="blur"
      >
        <Modal.Container size="lg" scroll="inside">
          <Modal.Dialog>
            <Modal.CloseTrigger />
            <Modal.Header className="pe-8">
              <div className="flex flex-wrap items-center gap-2">
                <Modal.Heading className="text-base md:text-2xl font-semibold break-words">
                  {noteDetail?.note.title ?? "正在加载笔记…"}
                </Modal.Heading>
                {noteDetail ? (
                  <Chip
                    size="sm"
                    variant="soft"
                    color={getNoteSrsStatusChipColor(noteDetail.note.srsStatus)}
                  >
                    <Chip.Label>
                      {getNoteSrsStatusLabel(noteDetail.note.srsStatus)}
                    </Chip.Label>
                  </Chip>
                ) : null}
              </div>
              {noteDetail ? (
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted font-mono pt-1">
                  <span>{noteDetail.note.path}</span>
                  {noteDetail.note.retention !== null ? (
                    <span>· 保持率 {Math.round(noteDetail.note.retention * 100)}%</span>
                  ) : null}
                  {noteDetail.note.nextReviewAt ? (
                    <span>· 下次复习 {noteDetail.note.nextReviewAt}</span>
                  ) : null}
                </div>
              ) : null}
            </Modal.Header>

            <Modal.Body className="flex flex-col gap-4 pt-2">
              <div ref={modalBodyRef} className="contents">
              {detailLoading ? (
                <div className="flex flex-col gap-3 py-6">
                  <Skeleton className="h-5 w-2/3 rounded-xl" />
                  <Skeleton className="h-4 w-full rounded-xl" />
                  <Skeleton className="h-4 w-5/6 rounded-xl" />
                </div>
              ) : detailError ? (
                <Alert status="danger">
                  <Alert.Indicator />
                  <Alert.Content>
                    <Alert.Description>{detailError}</Alert.Description>
                  </Alert.Content>
                </Alert>
              ) : noteDetail ? (
                <>
                  <Surface variant="secondary" className="rounded-2xl">
                    <ScrollShadow className="max-h-96 p-4 md:p-5 select-text">
                      <div className="studio-reading-measure">
                        <RichMarkdown
                          markdown={renderedMarkdown}
                          assetBaseUrl={getNotesAssetBaseUrl(noteDetail.note.folder)}
                        />
                      </div>
                    </ScrollShadow>
                  </Surface>

                  {noteDetail.note.prompts.length > 0 ? (
                    <div className="flex flex-col gap-1">
                      <span className="text-xs font-medium text-muted">
                        主动回忆自测问题
                      </span>
                      <ul className="m-0 pl-5 list-disc text-sm text-foreground flex flex-col gap-1">
                        {noteDetail.note.prompts.map((p, idx) => (
                          <li key={idx}>{p}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  {showEnrollForm && noteDetail.note.srsStatus === "none" ? (
                    <>
                      <Separator />
                      <TextField
                        fullWidth
                        value={promptsInput}
                        onChange={setPromptsInput}
                      >
                        <Label>主动回忆自测问题（可选，每行一条）</Label>
                        <TextArea
                          variant="secondary"
                          rows={3}
                          placeholder="例如：用自己的话解释核心结论与适用边界"
                        />
                      </TextField>
                    </>
                  ) : null}
                </>
              ) : null}
              </div>
            </Modal.Body>

            <Modal.Footer className="flex-wrap">
              {noteDetail ? (
                noteDetail.note.srsStatus === "none" ? (
                  showEnrollForm ? (
                    <>
                      <Button
                        variant="secondary"
                        isDisabled={mutatingAction !== null}
                        onPress={() => setShowEnrollForm(false)}
                      >
                        取消
                      </Button>
                      <Button
                        variant="primary"
                        isPending={mutatingAction === "add"}
                        isDisabled={mutatingAction !== null}
                        onPress={() => void handleSrsMutation("add")}
                      >
                        {mutatingAction === "add" ? (
                          <Spinner size="sm" color="current" />
                        ) : (
                          <Plus className="size-4" aria-hidden="true" />
                        )}
                        <span>确认加入遗忘池</span>
                      </Button>
                    </>
                  ) : (
                    <Button
                      variant="primary"
                      onPress={() => setShowEnrollForm(true)}
                    >
                      <Plus className="size-4" aria-hidden="true" />
                      <span>加入遗忘池</span>
                    </Button>
                  )
                ) : (
                  <>
                    {noteDetail.note.srsStatus === "paused" ? (
                      <Button
                        variant="secondary"
                        isPending={mutatingAction === "resume"}
                        isDisabled={mutatingAction !== null}
                        onPress={() => void handleSrsMutation("resume")}
                      >
                        {mutatingAction === "resume" ? (
                          <Spinner size="sm" color="current" />
                        ) : (
                          <Play className="size-4" aria-hidden="true" />
                        )}
                        <span>恢复复习</span>
                      </Button>
                    ) : (
                      <Button
                        variant="secondary"
                        isPending={mutatingAction === "pause"}
                        isDisabled={mutatingAction !== null}
                        onPress={() => void handleSrsMutation("pause")}
                      >
                        {mutatingAction === "pause" ? (
                          <Spinner size="sm" color="current" />
                        ) : (
                          <Pause className="size-4" aria-hidden="true" />
                        )}
                        <span>暂停复习</span>
                      </Button>
                    )}

                    <Button
                      variant="danger-soft"
                      isPending={mutatingAction === "remove"}
                      isDisabled={mutatingAction !== null}
                      onPress={() => void handleSrsMutation("remove")}
                    >
                      {mutatingAction === "remove" ? (
                        <Spinner size="sm" color="current" />
                      ) : (
                        <Trash2 className="size-4" aria-hidden="true" />
                      )}
                      <span>移出遗忘池</span>
                    </Button>
                  </>
                )
              ) : null}

              <Button variant="ghost" onPress={closeNote}>
                关闭
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </AppShell>
  );
}
