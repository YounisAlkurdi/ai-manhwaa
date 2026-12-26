import { Loader2, RotateCcw, Scissors, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { StoryboardPanel } from "../types/studio";

export interface ReslicedPanelPayload {
  id: string;
  orderIndex: number;
  imageUrl: string;
  imageUpdatedAt: string;
  stripMeta: NonNullable<StoryboardPanel["stripMeta"]>;
}

interface StripCutEditorModalProps {
  projectId: string;
  chapterId: string;
  panel: StoryboardPanel;
  siblingPanels: StoryboardPanel[];
  onClose: () => void;
  onApplied: (
    updatedPanels: ReslicedPanelPayload[],
    cutRatios: number[],
    strategy: string,
  ) => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

const MIN_EDGE = 0.08;
const MIN_GAP = 0.08;

function clampRatios(raw: number[], count: 2 | 3): number[] {
  const needed = count - 1;
  if (needed === 1) {
    const first = Number.isFinite(raw[0]) ? raw[0] : 0.5;
    return [Number(Math.min(1 - MIN_EDGE, Math.max(MIN_EDGE, first)).toFixed(4))];
  }
  const r0 = Number.isFinite(raw[0]) ? raw[0] : 1 / 3;
  const r1 = Number.isFinite(raw[1]) ? raw[1] : 2 / 3;
  const c0 = Math.min(1 - MIN_EDGE - MIN_GAP, Math.max(MIN_EDGE, r0));
  const c1 = Math.min(1 - MIN_EDGE, Math.max(c0 + MIN_GAP, r1));
  return [Number(c0.toFixed(4)), Number(c1.toFixed(4))];
}

function strategyLabelAr(strategy?: string): string {
  switch (strategy) {
    case "gutter-detected":
      return "كشف فاصل واضح";
    case "energy-valley":
      return "كشف خط فاصل ذكي";
    case "manual":
      return "قص يدوي";
    case "equal-halves-fallback":
      return "تقسيم متساوٍ (لوحتين)";
    case "equal-thirds-fallback":
      return "تقسيم متساوٍ (3 لوحات)";
    default:
      return "تلقائي";
  }
}

export function StripCutEditorModal({
  projectId,
  chapterId,
  panel,
  siblingPanels,
  onClose,
  onApplied,
  onNotify,
}: StripCutEditorModalProps) {
  const meta = panel.stripMeta;
  const stripCount: 2 | 3 = meta?.stripCount === 3 ? 3 : 2;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null);
  const [busyMode, setBusyMode] = useState<"manual" | "auto" | null>(null);
  const [ratios, setRatios] = useState<number[]>(() =>
    clampRatios(
      meta?.cutRatios?.length === stripCount - 1
        ? meta.cutRatios
        : stripCount === 3
          ? [1 / 3, 2 / 3]
          : [0.5],
      stripCount,
    ),
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busyMode) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busyMode, onClose]);

  const orderedSiblings = useMemo(() => {
    const ids = meta?.siblingPanelIds || [panel.id];
    const map = new Map(siblingPanels.map((p) => [p.id, p]));
    return ids.slice(0, stripCount).map((id, idx) => ({
      id,
      slotIndex: idx,
      orderIndex: map.get(id)?.orderIndex ?? idx + 1,
    }));
  }, [meta?.siblingPanelIds, panel.id, siblingPanels, stripCount]);

  const segments = useMemo(() => {
    const bounds = [0, ...ratios, 1];
    return orderedSiblings.map((sib, idx) => ({
      ...sib,
      start: bounds[idx],
      end: bounds[idx + 1],
    }));
  }, [orderedSiblings, ratios]);

  if (!meta?.masterStripUrl) return null;

  const updateRatioFromClientY = (idx: number, clientY: number) => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0) return;
    const rel = (clientY - rect.top) / rect.height;
    setRatios((prev) => {
      const next = [...prev];
      const lowerBound = idx === 0 ? MIN_EDGE : next[idx - 1] + MIN_GAP;
      const upperBound = idx === next.length - 1 ? 1 - MIN_EDGE : next[idx + 1] - MIN_GAP;
      next[idx] = Number(Math.min(upperBound, Math.max(lowerBound, rel)).toFixed(4));
      return next;
    });
  };

  const handlePointerDown = (idx: number, e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDraggingIdx(idx);
    updateRatioFromClientY(idx, e.clientY);
  };

  const handlePointerMove = (idx: number, e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingIdx !== idx) return;
    updateRatioFromClientY(idx, e.clientY);
  };

  const handlePointerUp = (idx: number, e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingIdx !== idx) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setDraggingIdx(null);
  };

  const submitReslice = async (mode: "manual" | "auto") => {
    setBusyMode(mode);
    try {
      const res = await fetch("/api/studio/reslice-panel-strip", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          chapterId,
          panelId: panel.id,
          autoDetect: mode === "auto",
          cutRatios: mode === "manual" ? ratios : undefined,
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        strategy?: string;
        cutRatios?: number[];
        updatedPanels?: ReslicedPanelPayload[];
      } | null;

      if (!res.ok || !json?.ok || !Array.isArray(json.updatedPanels)) {
        onNotify(json?.error || "تعذّرت إعادة قص الشريط.", true);
        return;
      }

      const appliedRatios = Array.isArray(json.cutRatios) ? json.cutRatios : ratios;
      setRatios(clampRatios(appliedRatios, stripCount));
      onApplied(json.updatedPanels, appliedRatios, json.strategy || mode);
      onNotify(
        mode === "auto"
          ? `تمت إعادة القص الذكي وحفظ ${json.updatedPanels.length} لوحات (${strategyLabelAr(json.strategy)}).`
          : `تم تطبيق القص اليدوي وحفظ ${json.updatedPanels.length} لوحات بنجاح.`,
      );
      if (mode === "manual") onClose();
    } catch {
      onNotify("تعذّر الاتصال بالخادم لإعادة القص.", true);
    } finally {
      setBusyMode(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      dir="rtl"
      onClick={() => {
        if (!busyMode) onClose();
      }}
    >
      <div
        className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-line bg-sheet shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <Scissors className="h-4 w-4 text-accent" />
            <div>
              <h3 className="text-sm font-bold text-ink">تعديل خطوط القص</h3>
              <p className="text-xs text-muted">
                اسحب الخط الأفقي لضبط حدود اللوحات دون إعادة توليد الصورة ({strategyLabelAr(meta.strategy)})
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busyMode !== null}
            onClick={onClose}
            className="rounded-md p-1.5 text-muted hover:bg-subtle hover:text-ink disabled:opacity-50 cursor-pointer"
            aria-label="إغلاق"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid flex-1 gap-4 overflow-y-auto p-5 md:grid-cols-[minmax(0,1fr)_240px]">
          <div className="flex items-center justify-center rounded-lg border border-line bg-paper p-3">
            <div
              ref={containerRef}
              className="relative inline-block max-h-[68vh] select-none overflow-hidden rounded border border-line-strong bg-black/5"
            >
              <img
                src={meta.masterStripUrl}
                alt="الشريط الأصلي"
                draggable={false}
                className="block max-h-[68vh] w-auto object-contain"
              />

              {segments.map((seg) => (
                <div
                  key={seg.id}
                  style={{
                    top: `${seg.start * 100}%`,
                    height: `${(seg.end - seg.start) * 100}%`,
                  }}
                  className="pointer-events-none absolute inset-x-0 flex items-start justify-end p-1.5"
                >
                  <span className="rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                    لوحة {seg.orderIndex}
                  </span>
                </div>
              ))}

              {ratios.map((ratio, idx) => (
                <div
                  key={`cut-${idx}`}
                  role="slider"
                  aria-label={`خط القص ${idx + 1}`}
                  aria-valuemin={Math.round(MIN_EDGE * 100)}
                  aria-valuemax={Math.round((1 - MIN_EDGE) * 100)}
                  aria-valuenow={Math.round(ratio * 100)}
                  tabIndex={0}
                  onPointerDown={(e) => handlePointerDown(idx, e)}
                  onPointerMove={(e) => handlePointerMove(idx, e)}
                  onPointerUp={(e) => handlePointerUp(idx, e)}
                  onPointerCancel={(e) => handlePointerUp(idx, e)}
                  style={{ top: `${ratio * 100}%` }}
                  className="group absolute inset-x-0 -translate-y-1/2 cursor-ns-resize touch-none py-3"
                >
                  <div className="relative h-0.5 w-full bg-accent shadow-[0_0_0_1px_rgba(255,255,255,0.9)]">
                    <span className="absolute left-2 top-1/2 -translate-y-1/2 rounded bg-accent px-1.5 py-0.5 text-[10px] font-bold text-white shadow">
                      {Math.round(ratio * 100)}%
                    </span>
                    <span className="absolute right-2 top-1/2 flex h-5 -translate-y-1/2 items-center gap-1 rounded bg-white px-2 text-[10px] font-semibold text-slate-900 shadow">
                      <Scissors className="h-3 w-3" />
                      اسحب
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-3">
            <div className="rounded-lg border border-line bg-paper p-3">
              <div className="mb-2 text-xs font-semibold text-ink">معاينة النسب الناتجة</div>
              <div className="space-y-2">
                {segments.map((seg) => {
                  const pct = Math.round((seg.end - seg.start) * 100);
                  return (
                    <div
                      key={`preview-${seg.id}`}
                      className="rounded border border-line bg-sheet p-2 text-xs"
                    >
                      <div className="flex items-center justify-between text-ink">
                        <span className="font-semibold">لوحة {seg.orderIndex}</span>
                        <span className="text-muted">{pct}%</span>
                      </div>
                      <div className="mt-1.5 h-16 overflow-hidden rounded border border-line bg-subtle">
                        <img
                          src={meta.masterStripUrl}
                          alt={`معاينة لوحة ${seg.orderIndex}`}
                          draggable={false}
                          className="h-full w-full object-cover"
                          style={{
                            objectPosition: `50% ${Math.round(((seg.start + seg.end) / 2) * 100)}%`,
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="mt-auto flex flex-col gap-2">
              <button
                type="button"
                disabled={busyMode !== null}
                onClick={() => void submitReslice("manual")}
                className="flex w-full items-center justify-center gap-1.5 rounded-md bg-accent px-3 py-2 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50 cursor-pointer"
              >
                {busyMode === "manual" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Scissors className="h-3.5 w-3.5" />
                )}
                <span>إعادة القص والحفظ</span>
              </button>

              <button
                type="button"
                disabled={busyMode !== null}
                onClick={() => void submitReslice("auto")}
                className="flex w-full items-center justify-center gap-1.5 rounded-md border border-line-strong bg-sheet px-3 py-2 text-xs font-medium text-ink hover:bg-subtle disabled:opacity-50 cursor-pointer"
              >
                {busyMode === "auto" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5" />
                )}
                <span>إرجاع للقص الذكي</span>
              </button>

              <button
                type="button"
                disabled={busyMode !== null}
                onClick={onClose}
                className="w-full rounded-md px-3 py-1.5 text-xs text-muted hover:bg-subtle hover:text-ink disabled:opacity-50 cursor-pointer"
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
