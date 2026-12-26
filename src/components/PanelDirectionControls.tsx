import { Loader2, RotateCcw, Sparkles, Wand2 } from "lucide-react";
import { useState } from "react";
import {
  applyDirectedSuggestions,
  directChapterCompositionLocally,
  VISUAL_DIRECTION_PRESETS,
  type DirectedPanelSuggestion,
} from "../lib/panelDirectionEngine";
import type {
  ChapterEndCardsConfig,
  ChapterEntry,
  PanelBorderStyle,
  PanelCompositionConfig,
  PanelFrameAlign,
  PanelFrameShape,
  PanelFrameWidth,
  PanelGutterBg,
  StoryboardPanel,
  StudioProject,
  VisualDirectionPresetId,
} from "../types/studio";

interface PanelDirectionControlsProps {
  project: StudioProject;
  chapter: ChapterEntry;
  panel: StoryboardPanel;
  onUpdateProject: (updater: (prev: StudioProject) => StudioProject) => void;
  onUpdateChapter: (updater: (prev: ChapterEntry) => ChapterEntry) => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function PanelDirectionControls({
  project,
  chapter,
  panel,
  onUpdateProject,
  onUpdateChapter,
  onNotify,
}: PanelDirectionControlsProps) {
  const [aiBusy, setAiBusy] = useState(false);

  const comp = panel.composition || {};
  const isManual = comp.directionSource === "manual";
  const currentPreset = project.visualDirectionPreset || "custom";

  const updatePanelComp = (patch: Partial<PanelCompositionConfig>) => {
    onUpdateChapter((ch) => ({
      ...ch,
      panels: ch.panels.map((p) =>
        p.id === panel.id
          ? {
              ...p,
              composition: {
                ...p.composition,
                ...patch,
                directionSource: "manual",
              },
            }
          : p,
      ),
    }));
  };

  const resetPanelToAuto = () => {
    onUpdateChapter((ch) => ({
      ...ch,
      panels: ch.panels.map((p) =>
        p.id === panel.id
          ? {
              ...p,
              composition: {
                ...p.composition,
                directionSource: "auto",
              },
            }
          : p,
      ),
    }));
    onNotify("تم فك القفل اليدوي لهذه اللوحة لإدخالها في التوجيه الذكي القادم.");
  };

  const handleLocalDirect = () => {
    const suggestions = directChapterCompositionLocally(
      chapter.panels,
      currentPreset,
      project.narrativeToneMode,
    );
    const applied = applyDirectedSuggestions(chapter.panels, suggestions, "auto");
    onUpdateChapter((ch) => ({ ...ch, panels: applied.panels }));
    onNotify(`تم توزيع الإخراج محلياً على ${applied.updatedCount} لوحة (دون استهلاك أي طلب).`);
  };

  const handleAiDirect = async () => {
    setAiBusy(true);
    try {
      const panelsMeta = chapter.panels.map((p) => ({
        id: p.id,
        orderIndex: p.orderIndex,
        panelFormat: p.panelFormat,
        shotType: p.shotType,
        action: p.action,
        colorMood: p.colorMood,
        lighting: p.lighting,
        timelineMode: p.timelineMode,
        directionSource: p.composition?.directionSource || "auto",
        bubbles: p.bubbles.map((b) => ({
          id: b.id,
          kind: b.kind,
          text: (b.text || "").slice(0, 80),
          yPercent: b.yPercent,
        })),
      }));

      const res = await fetch("/api/studio/direct-chapter-composition", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          panels: panelsMeta,
          visualDirectionPreset: currentPreset,
          narrativeToneMode: project.narrativeToneMode || "auto",
          activeLanguageMode: project.activeLanguageMode || "ar",
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        directions?: DirectedPanelSuggestion[];
      } | null;

      if (!res.ok || !json?.ok || !Array.isArray(json.directions)) {
        onNotify(json?.error || "تعذّر تشغيل الإخراج الذكي للفصل.", true);
        return;
      }

      const applied = applyDirectedSuggestions(chapter.panels, json.directions, "batch-ai");
      onUpdateChapter((ch) => ({ ...ch, panels: applied.panels }));
      onNotify(`تم تنفيذ الإخراج الذكي للفصل على ${applied.updatedCount} لوحة مع احترام اللوحات اليدوية.`);
    } catch {
      onNotify("تعذّر الاتصال بالخادم لتشغيل الإخراج الذكي.", true);
    } finally {
      setAiBusy(false);
    }
  };

  const updateEndCards = (patch: Partial<ChapterEndCardsConfig>) => {
    onUpdateChapter((ch) => ({
      ...ch,
      endCards: {
        previewCard: {
          enabled: false,
          ...ch.endCards?.previewCard,
          ...patch.previewCard,
        },
        progressCard: {
          enabled: false,
          showCharacters: true,
          ...ch.endCards?.progressCard,
          ...patch.progressCard,
        },
      },
    }));
  };

  const previewCard = chapter.endCards?.previewCard;
  const progressCard = chapter.endCards?.progressCard;

  return (
    <div className="space-y-3 rounded-lg border border-line bg-paper p-3 text-xs" dir="rtl">
      {/* Row 1: Work Visual Identity + Chapter Auto-Direct */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-line">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="font-semibold text-ink whitespace-nowrap">هوية العمل الإخراجية:</span>
          <select
            value={currentPreset}
            onChange={(e) => {
              const next = e.target.value as VisualDirectionPresetId;
              onUpdateProject((prev) => ({ ...prev, visualDirectionPreset: next }));
            }}
            className="px-2 py-1 bg-sheet border border-line rounded text-ink"
          >
            {VISUAL_DIRECTION_PRESETS.map((pr) => (
              <option key={pr.id} value={pr.id}>
                {pr.labelAr}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={aiBusy}
            onClick={handleLocalDirect}
            className="flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium border border-line-strong bg-sheet text-ink rounded-md hover:bg-subtle disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            <Wand2 className="w-3.5 h-3.5 text-muted" />
            <span>توزيع محلي مجاني</span>
          </button>
          <button
            type="button"
            disabled={aiBusy}
            onClick={() => void handleAiDirect()}
            className="flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold bg-accent text-white rounded-md hover:bg-accent-hover disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            {aiBusy ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5" />
            )}
            <span>إخراج ذكي للفصل</span>
          </button>
        </div>
      </div>

      {/* Row 2: Per-Panel Composition Controls */}
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-ink">
          تركيب اللوحة {panel.orderIndex}
          <span className="mr-1.5 text-[11px] font-normal text-muted">
            {isManual
              ? "· تعديل يدوي (مقفل)"
              : comp.directionSource === "batch-ai"
                ? "· موجّه بالذكاء"
                : "· تلقائي"}
          </span>
        </span>
        {isManual && (
          <button
            type="button"
            onClick={resetPanelToAuto}
            className="flex items-center gap-1 text-[11px] text-accent hover:underline cursor-pointer whitespace-nowrap"
          >
            <RotateCcw className="w-3 h-3" />
            <span>إرجاع للتلقائي</span>
          </button>
        )}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
        <label className="block">
          <span className="text-[11px] text-muted">العرض</span>
          <select
            value={comp.width || "full"}
            onChange={(e) => updatePanelComp({ width: e.target.value as PanelFrameWidth })}
            className="w-full mt-1 px-2 py-1 bg-sheet border border-line rounded text-ink"
          >
            <option value="full">كامل 100%</option>
            <option value="wide">واسع 86%</option>
            <option value="medium">متوسط 64%</option>
            <option value="inset">صغير 46%</option>
          </select>
        </label>

        <label className="block">
          <span className="text-[11px] text-muted">المحاذاة</span>
          <select
            value={comp.align || "center"}
            onChange={(e) => updatePanelComp({ align: e.target.value as PanelFrameAlign })}
            className="w-full mt-1 px-2 py-1 bg-sheet border border-line rounded text-ink"
          >
            <option value="center">وسط</option>
            <option value="right">يمين</option>
            <option value="left">يسار</option>
          </select>
        </label>

        <label className="block">
          <span className="text-[11px] text-muted">شكل الحافة</span>
          <select
            value={comp.frameShape || "flat"}
            onChange={(e) => updatePanelComp({ frameShape: e.target.value as PanelFrameShape })}
            className="w-full mt-1 px-2 py-1 bg-sheet border border-line rounded text-ink"
          >
            <option value="flat">مستقيم</option>
            <option value="slant-down">مائل لأسفل</option>
            <option value="slant-up">مائل لأعلى</option>
            <option value="chamfered">مشطوف الزوايا</option>
            <option value="sticker-tilt">ستيكر مائل</option>
            <option value="floating">عائم ناعم</option>
          </select>
        </label>

        <label className="block">
          <span className="text-[11px] text-muted">الإطار</span>
          <select
            value={comp.borderStyle || "none"}
            onChange={(e) => updatePanelComp({ borderStyle: e.target.value as PanelBorderStyle })}
            className="w-full mt-1 px-2 py-1 bg-sheet border border-line rounded text-ink"
          >
            <option value="none">بدون إطار</option>
            <option value="thin-ink">حبر رفيع</option>
            <option value="double-gold">مزدوج ذهبي</option>
            <option value="sticker-white">حدّ ستيكر أبيض</option>
          </select>
        </label>

        <label className="block">
          <span className="text-[11px] text-muted">خلفية الفاصل</span>
          <select
            value={comp.gutterBg || "inherit"}
            onChange={(e) => updatePanelComp({ gutterBg: e.target.value as PanelGutterBg })}
            className="w-full mt-1 px-2 py-1 bg-sheet border border-line rounded text-ink"
          >
            <option value="inherit">حسب القارئ</option>
            <option value="white">أبيض صافي</option>
            <option value="black">أسود درامي</option>
            <option value="halftone-pastel">منقّط باستيل</option>
            <option value="halftone-dark">منقّط داكن</option>
            <option value="gradient-to-black">تدرّج للأسود</option>
            <option value="gradient-to-white">تدرّج للأبيض</option>
          </select>
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-4 pt-1">
        <label className="inline-flex items-center gap-1.5 text-[11px] text-ink cursor-pointer">
          <input
            type="checkbox"
            checked={comp.bleedBubbles !== false}
            onChange={(e) => updatePanelComp({ bleedBubbles: e.target.checked })}
            className="accent-accent"
          />
          <span>السماح بخروج الفقاعات وSFX خارج الإطار</span>
        </label>
        <label className="inline-flex items-center gap-1.5 text-[11px] text-ink cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(comp.echoPreviousPanel)}
            onChange={(e) => {
              const checked = e.target.checked;
              onUpdateChapter((ch) => ({
                ...ch,
                panels: ch.panels.map((p) =>
                  p.id === panel.id
                    ? {
                        ...p,
                        inheritPreviousPanelRef: checked,
                        composition: {
                          ...p.composition,
                          echoPreviousPanel: checked,
                          directionSource: "manual",
                        },
                      }
                    : p,
                ),
              }));
            }}
            className="accent-accent"
          />
          <span>تطوّر نفس اللقطة السابقة (Frame Echo)</span>
        </label>
      </div>

      {/* Row 3: Optional End-of-Chapter Signature Cards */}
      <div className="pt-2.5 border-t border-line space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-ink">بطاقتا ختام الفصل (اختياريتان وتحترمان لغة العمل):</span>
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-1.5 text-[11px] text-ink cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(previewCard?.enabled)}
                onChange={(e) =>
                  updateEndCards({
                    previewCard: {
                      ...previewCard,
                      enabled: e.target.checked,
                    },
                  })
                }
                className="accent-accent"
              />
              <span>معاينة الحلقة القادمة</span>
            </label>
            <label className="inline-flex items-center gap-1.5 text-[11px] text-ink cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(progressCard?.enabled)}
                onChange={(e) =>
                  updateEndCards({
                    progressCard: {
                      ...progressCard,
                      enabled: e.target.checked,
                    },
                  })
                }
                className="accent-accent"
              />
              <span>لوحة تقدّم الشخصيات والآرك</span>
            </label>
          </div>
        </div>

        {previewCard?.enabled && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
            <label className="block">
              <span className="text-[11px] text-muted">لقطة المعاينة</span>
              <select
                value={previewCard.panelId || ""}
                onChange={(e) =>
                  updateEndCards({
                    previewCard: {
                      ...previewCard,
                      enabled: true,
                      panelId: e.target.value || undefined,
                    },
                  })
                }
                className="w-full mt-1 px-2 py-1 bg-sheet border border-line rounded text-ink"
              >
                <option value="">تلقائي (آخر لوحة في الفصل)</option>
                {chapter.panels.map((p) => (
                  <option key={p.id} value={p.id}>
                    لوحة {p.orderIndex} — {p.action.slice(0, 32)}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="text-[11px] text-muted">
                {project.activeLanguageMode === "en" ? "عنوان تشويقي (إنجليزي)" : "عنوان تشويقي"}
              </span>
              <input
                type="text"
                value={
                  project.activeLanguageMode === "en"
                    ? previewCard.titleEn || ""
                    : previewCard.titleAr || ""
                }
                placeholder={
                  project.activeLanguageMode === "en"
                    ? "Coming up next..."
                    : "ما القادم في الفصل التالي؟"
                }
                onChange={(e) =>
                  updateEndCards({
                    previewCard: {
                      ...previewCard,
                      enabled: true,
                      ...(project.activeLanguageMode === "en"
                        ? { titleEn: e.target.value }
                        : { titleAr: e.target.value }),
                    },
                  })
                }
                className="w-full mt-1 px-2 py-1 bg-sheet border border-line rounded text-ink"
              />
            </label>
          </div>
        )}
      </div>
    </div>
  );
}
