import { useEffect, useRef, useState } from "react";
import {
  Alert,
  Button,
  Chip,
  Disclosure,
  FieldError,
  Label,
  Spinner,
  TextArea,
  TextField,
} from "@heroui/react";
import { ChevronDown, Mic, Send, Square, Wrench } from "lucide-react";
import type { AiChatWidget as AiChatWidgetType } from "@shared/types";
import { RichMarkdown } from "@/components/RichMarkdown";

interface AiChatWidgetProps {
  widget: AiChatWidgetType;
  slug: string;
  isStreaming: boolean;
  onSendMessage: (text: string) => Promise<void>;
  onSendVoice: (audioBase64: string, mimeType: string) => Promise<void>;
  onCancelTurn: () => Promise<void>;
}

type SpeechRecognitionCtor = new () => {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      resolve(result);
    };
    reader.onerror = () => reject(new Error("无法读取录音文件"));
    reader.readAsDataURL(blob);
  });
}

export function AiChatWidget({
  widget,
  slug,
  isStreaming,
  onSendMessage,
  onSendVoice,
  onCancelTurn,
}: AiChatWidgetProps) {
  const [inputText, setInputText] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);

  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const speechRef = useRef<InstanceType<SpeechRecognitionCtor> | null>(null);

  const { messages } = widget.data;

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: "auto", block: "end" });
  }, [messages.length, messages[messages.length - 1]?.text]);

  useEffect(() => {
    return () => {
      if (recorderRef.current && recorderRef.current.state !== "inactive") {
        recorderRef.current.stop();
      }
      speechRef.current?.stop();
    };
  }, []);

  const handleSubmit = async () => {
    const trimmed = inputText.trim();
    if (!trimmed) {
      setInputError("请先输入你的想法或问题再发送。");
      return;
    }
    if (isSubmitting || isStreaming) return;
    setInputError(null);
    setIsSubmitting(true);
    try {
      setInputText("");
      await onSendMessage(trimmed);
    } catch (err) {
      setInputText(trimmed);
      setInputError(err instanceof Error ? err.message : "发送失败，请稍后重试。");
    } finally {
      setIsSubmitting(false);
    }
  };

  const toggleVoiceRecording = async () => {
    setVoiceError(null);

    if (isRecording) {
      if (recorderRef.current && recorderRef.current.state !== "inactive") {
        recorderRef.current.stop();
      }
      if (speechRef.current) {
        speechRef.current.stop();
        speechRef.current = null;
      }
      setIsRecording(false);
      return;
    }

    if (
      typeof navigator !== "undefined" &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.getUserMedia === "function" &&
      typeof MediaRecorder !== "undefined"
    ) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const preferredMime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
          ? "audio/webm;codecs=opus"
          : MediaRecorder.isTypeSupported("audio/mp4")
            ? "audio/mp4"
            : "";
        const recorder = preferredMime
          ? new MediaRecorder(stream, { mimeType: preferredMime })
          : new MediaRecorder(stream);

        chunksRef.current = [];
        recorder.ondataavailable = (evt) => {
          if (evt.data.size > 0) chunksRef.current.push(evt.data);
        };
        recorder.onstop = async () => {
          stream.getTracks().forEach((t) => t.stop());
          const mimeType = recorder.mimeType || "audio/webm";
          const blob = new Blob(chunksRef.current, { type: mimeType });
          chunksRef.current = [];
          if (blob.size === 0) return;
          try {
            const base64 = await blobToBase64(blob);
            await onSendVoice(base64, mimeType);
          } catch (err) {
            setVoiceError(
              err instanceof Error ? err.message : "语音发送失败，请重试或改为文字输入。",
            );
          }
        };

        recorderRef.current = recorder;
        recorder.start();
        setIsRecording(true);
        return;
      } catch {
        // Fall through to Web Speech API fallback
      }
    }

    const SpeechCtor =
      (
        window as unknown as {
          SpeechRecognition?: SpeechRecognitionCtor;
          webkitSpeechRecognition?: SpeechRecognitionCtor;
        }
      ).SpeechRecognition ??
      (
        window as unknown as {
          webkitSpeechRecognition?: SpeechRecognitionCtor;
        }
      ).webkitSpeechRecognition;

    if (SpeechCtor) {
      try {
        const recognition = new SpeechCtor();
        recognition.lang = "zh-CN";
        recognition.interimResults = false;
        recognition.maxAlternatives = 1;
        recognition.onresult = (evt) => {
          const transcript = evt.results[0]?.[0]?.transcript?.trim();
          if (transcript) {
            setInputText((prev) => (prev ? `${prev} ${transcript}` : transcript));
            setInputError(null);
          }
        };
        recognition.onerror = () => {
          setVoiceError("语音识别未获取到音频，请检查麦克风权限或改用文字输入。");
          setIsRecording(false);
        };
        recognition.onend = () => {
          setIsRecording(false);
        };
        speechRef.current = recognition;
        recognition.start();
        setIsRecording(true);
        return;
      } catch {
        // Fall through to readable error
      }
    }

    setVoiceError("当前浏览器无法开启麦克风录音，请改用文字输入或检查麦克风权限。");
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Messages feed */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4 flex flex-col gap-4 select-text">
        {messages.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-4 text-center py-8">
            <p className="text-sm text-[var(--muted)] m-0">
              等待教练准备讲解，或直接提问开始。
            </p>
          </div>
        ) : (
          messages.map((msg) => {
            const isUser = msg.role === "user";
            const tools = msg.toolEvents ?? [];
            const runningTool = tools.find((t) => t.status === "running");

            return (
              <div
                key={msg.id}
                className={`flex flex-col gap-2 ${isUser ? "items-end" : "items-start"}`}
              >
                {!isUser && tools.length > 0 ? (
                  <Disclosure className="w-full max-w-full">
                    <Disclosure.Heading className="m-0">
                      <Disclosure.Trigger className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-secondary)] px-2 py-2 text-xs font-normal text-[var(--muted)] hover:text-[var(--foreground)] studio-motion">
                        {runningTool ? (
                          <Spinner size="sm" color="accent" />
                        ) : (
                          <Wrench className="size-4 shrink-0" aria-hidden="true" />
                        )}
                        <span className="truncate">
                          {runningTool
                            ? runningTool.label
                            : `已完成 ${tools.length} 项白板操作`}
                        </span>
                        <Disclosure.Indicator>
                          <ChevronDown className="size-4" aria-hidden="true" />
                        </Disclosure.Indicator>
                      </Disclosure.Trigger>
                    </Disclosure.Heading>
                    <Disclosure.Content>
                      <Disclosure.Body className="mt-2 rounded-lg border border-[var(--border)] bg-[var(--surface-secondary)] p-2 flex flex-col gap-2">
                        {tools.map((tool) => (
                          <div
                            key={tool.id}
                            className="flex items-center justify-between gap-2 text-xs text-[var(--muted)]"
                          >
                            <span className="truncate">{tool.label}</span>
                            <Chip
                              size="sm"
                              variant="soft"
                              color={
                                tool.status === "completed"
                                  ? "success"
                                  : tool.status === "failed"
                                    ? "danger"
                                    : "accent"
                              }
                            >
                              <Chip.Label className="text-xs font-normal">
                                {tool.status === "completed"
                                  ? "完成"
                                  : tool.status === "failed"
                                    ? "失败"
                                    : "进行中"}
                              </Chip.Label>
                            </Chip>
                          </div>
                        ))}
                      </Disclosure.Body>
                    </Disclosure.Content>
                  </Disclosure>
                ) : null}

                <div
                  className={
                    isUser
                      ? "max-w-[85%] rounded-xl bg-[var(--surface-secondary)] border border-[var(--border)] px-4 py-2 text-sm text-[var(--foreground)]"
                      : "w-full text-sm text-[var(--foreground)]"
                  }
                >
                  {msg.text ? (
                    <RichMarkdown markdown={msg.text} slug={slug} />
                  ) : msg.streaming ? (
                    <div className="flex items-center gap-2 text-sm text-[var(--muted)]">
                      <Spinner size="sm" color="accent" />
                      <span>正在思考与整理白板...</span>
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })
        )}
        <div ref={scrollEndRef} />
      </div>

      {/* Input area with external Label and instant validation */}
      <div className="shrink-0 p-4 border-t border-[var(--separator)] bg-[var(--surface)] flex flex-col gap-2">
        {voiceError ? (
          <Alert status="danger" className="p-2">
            <Alert.Content>
              <Alert.Description className="text-xs">{voiceError}</Alert.Description>
            </Alert.Content>
          </Alert>
        ) : null}

        <TextField
          fullWidth
          isInvalid={Boolean(inputError)}
          value={inputText}
          onChange={(val) => {
            setInputText(val);
            if (inputError && val.trim()) setInputError(null);
          }}
        >
          <Label className="text-xs font-medium text-[var(--muted)] mb-2 block">
            提问或作答
          </Label>
          <div className="flex items-end gap-2">
            <TextArea
              rows={2}
              placeholder="输入问题，或按回车发送"
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleSubmit();
                }
              }}
              className="flex-1 min-w-0 text-sm resize-none"
            />
            <div className="flex items-center gap-2 shrink-0">
              <Button
                isIconOnly
                variant={isRecording ? "danger" : "secondary"}
                size="sm"
                aria-label={isRecording ? "停止语音录制" : "语音输入"}
                isDisabled={isStreaming && !isRecording}
                onPress={() => void toggleVoiceRecording()}
                className="h-12 w-12 min-w-12"
              >
                {isRecording ? (
                  <Square className="size-4" aria-hidden="true" />
                ) : (
                  <Mic className="size-4" aria-hidden="true" />
                )}
              </Button>

              {isStreaming ? (
                <Button
                  variant="danger-soft"
                  size="sm"
                  aria-label="停止当前回复"
                  onPress={() => void onCancelTurn()}
                  className="h-12 px-4 text-sm font-medium"
                >
                  <Square className="size-4" aria-hidden="true" />
                  <span>停止</span>
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size="sm"
                  aria-label="发送消息"
                  isPending={isSubmitting}
                  isDisabled={isSubmitting}
                  onPress={() => void handleSubmit()}
                  className="h-12 px-4 text-sm font-medium"
                >
                  {isSubmitting ? (
                    <Spinner size="sm" color="current" />
                  ) : (
                    <Send className="size-4" aria-hidden="true" />
                  )}
                  <span className="hidden xs:inline">发送</span>
                </Button>
              )}
            </div>
          </div>
          {inputError ? (
            <FieldError className="text-xs mt-2">{inputError}</FieldError>
          ) : null}
        </TextField>
      </div>
    </div>
  );
}
