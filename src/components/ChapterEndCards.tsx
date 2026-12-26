import { buildEndCardText } from "../lib/panelDirectionEngine";
import type { ChapterEntry, LanguageMode, StudioProject } from "../types/studio";
import { SafeImage } from "./SafeImage";

interface ChapterEndCardsProps {
  project: StudioProject;
  chapter: ChapterEntry;
  languageMode?: LanguageMode;
  canvasTheme?: "dark" | "white" | "sepia";
}

export function ChapterEndCards({
  project,
  chapter,
  languageMode = "ar",
  canvasTheme = "dark",
}: ChapterEndCardsProps) {
  const preview = chapter.endCards?.previewCard;
  const progress = chapter.endCards?.progressCard;
  if (!preview?.enabled && !progress?.enabled) return null;

  const isDark = canvasTheme === "dark";
  const teaserPanel = preview?.panelId
    ? chapter.panels.find((p) => p.id === preview.panelId)
    : chapter.panels[chapter.panels.length - 1];
  const teaserImage = preview?.imageUrl || teaserPanel?.imageUrl || chapter.coverImageUrl || null;

  const previewBadge = buildEndCardText(
    languageMode,
    preview?.badgeAr || "معاينة الحلقة القادمة",
    preview?.badgeEn || "Next Episode Preview",
  );
  const nextChapter = project.chapters.find((c) => c.number === chapter.number + 1);
  const previewTitle = buildEndCardText(
    languageMode,
    preview?.titleAr || nextChapter?.title || "ما القادم في الفصل التالي؟",
    preview?.titleEn || nextChapter?.title || "Coming up next...",
  );

  const progressHeading = buildEndCardText(
    languageMode,
    progress?.titleAr || `رحلة «${project.title}»`,
    progress?.titleEn || `${project.title} — Arc Progress`,
  );
  const completedLabel = buildEndCardText(
    languageMode,
    progress?.completedLabelAr || "مكتمل",
    progress?.completedLabelEn || "COMPLETED",
  );
  const ongoingLabel = buildEndCardText(languageMode, "جارٍ الآن...", "ONGOING...");
  const upcomingLabel = buildEndCardText(languageMode, "يتبع...", "To be continued...");

  const chaptersList = project.chapters.slice().sort((a, b) => a.number - b.number);
  const activeCast = (progress?.showCharacters !== false ? project.characters : []).slice(0, 8);
  const completedChapters = chaptersList.filter((c) => c.number < chapter.number);
  const hasUpcoming = chaptersList.some((c) => c.number > chapter.number) || (project.seasonArcs?.length || 0) > 1;

  return (
    <div className="space-y-8 pt-6 pb-2">
      {/* 1. Next Episode Preview Card (chamfered double-border teaser frame) */}
      {preview?.enabled && (
        <section
          dir={previewBadge.dir}
          className={`px-4 py-8 rounded-lg ${isDark ? "bg-[#05070b]" : "bg-[#0b0e15]"} text-slate-100`}
        >
          <div className="max-w-[520px] mx-auto space-y-5">
            <div className="flex justify-start">
              <div
                className="px-4 py-1.5 text-sm font-bold tracking-tight bg-[#f5dec9] text-[#1c130d] border border-[#9a7652] shadow-md"
                style={{
                  clipPath:
                    "polygon(8px 0, calc(100% - 8px) 0, 100% 8px, 100% calc(100% - 8px), calc(100% - 8px) 100%, 8px 100%, 0 calc(100% - 8px), 0 8px)",
                }}
              >
                <span>{previewBadge.primary}</span>
                {previewBadge.secondary && (
                  <span dir="ltr" className="block text-[10px] font-semibold opacity-75">
                    {previewBadge.secondary}
                  </span>
                )}
              </div>
            </div>

            <div
              className="relative p-1 bg-gradient-to-br from-amber-300/80 via-amber-500/40 to-amber-200/70 shadow-2xl"
              style={{
                clipPath:
                  "polygon(22px 0, calc(100% - 22px) 0, 100% 22px, 100% calc(100% - 22px), calc(100% - 22px) 100%, 22px 100%, 0 calc(100% - 22px), 0 22px)",
              }}
            >
              <div
                className="relative aspect-[16/9] w-full overflow-hidden bg-slate-900"
                style={{
                  clipPath:
                    "polygon(20px 0, calc(100% - 20px) 0, 100% 20px, 100% calc(100% - 20px), calc(100% - 20px) 100%, 20px 100%, 0 calc(100% - 20px), 0 20px)",
                }}
              >
                <SafeImage
                  src={teaserImage}
                  alt={previewBadge.primary}
                  className="w-full h-full object-cover object-top"
                  fallbackTitle={previewBadge.primary}
                  fallbackSubtitle={previewTitle.primary}
                />
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/35 to-transparent px-5 pt-8 pb-3">
                  <p className="text-sm font-bold text-white text-balance">{previewTitle.primary}</p>
                  {previewTitle.secondary && (
                    <p dir="ltr" className="text-[11px] text-amber-200/85">
                      {previewTitle.secondary}
                    </p>
                  )}
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* 2. Dynamic Arc & Character Progress Card (Studio Signature End-Card) */}
      {progress?.enabled && (
        <section
          dir={progressHeading.dir}
          className={`px-4 py-8 rounded-lg ${isDark ? "bg-[#0d111a] text-slate-100 border border-slate-800" : "bg-[#f8f7f3] text-slate-900 border border-slate-200"}`}
        >
          <div className="max-w-[520px] mx-auto space-y-5 text-center">
            <div>
              <h4 className="font-display text-lg font-bold text-balance">{progressHeading.primary}</h4>
              {progressHeading.secondary && (
                <p dir="ltr" className="text-xs opacity-65 mt-0.5">
                  {progressHeading.secondary}
                </p>
              )}
            </div>

            <div
              className="relative px-5 py-6 bg-gradient-to-b from-[#44453a] via-[#34362e] to-[#242620] text-slate-100 border border-[#8e8873]/70 shadow-lg"
              style={{
                clipPath:
                  "polygon(22px 0, calc(100% - 22px) 0, 100% 22px, 100% calc(100% - 22px), calc(100% - 22px) 100%, 22px 100%, 0 calc(100% - 22px), 0 22px)",
              }}
            >
              <div className="inline-block px-4 py-1 -mt-2 mb-4 text-[11px] font-bold tracking-wide bg-[#8a836e] text-white rounded-sm tabular-nums">
                {completedLabel.primary} · {completedChapters.length}/{chaptersList.length}
                {completedLabel.secondary && (
                  <span dir="ltr" className="mr-1 opacity-80">
                    ({completedLabel.secondary})
                  </span>
                )}
              </div>

              {activeCast.length > 0 ? (
                <div className="grid grid-cols-4 gap-3 items-end">
                  {activeCast.map((char, idx) => {
                    const isUnlocked = idx < Math.max(1, chapter.number + 1);
                    const ringColors = [
                      "ring-amber-400/80",
                      "ring-sky-400/80",
                      "ring-rose-400/80",
                      "ring-emerald-400/80",
                      "ring-violet-400/80",
                      "ring-cyan-400/80",
                    ];
                    const ringCls = isUnlocked ? ringColors[idx % ringColors.length] : "ring-slate-500/40";
                    return (
                      <div key={char.id} className="flex flex-col items-center gap-1.5">
                        <div
                          className={`w-14 h-14 rounded-lg overflow-hidden ring-2 ${ringCls} bg-slate-900/70 flex items-center justify-center`}
                        >
                          {isUnlocked && char.portraitUrl ? (
                            <SafeImage
                              src={char.portraitUrl}
                              alt={char.canonicalName}
                              className="w-full h-full object-cover object-top"
                              fallbackTitle={char.canonicalName}
                            />
                          ) : (
                            <span className="text-lg font-bold text-slate-300/80">
                              {isUnlocked ? char.canonicalName.slice(0, 1) : "?"}
                            </span>
                          )}
                        </div>
                        <span className="text-[10px] font-medium truncate max-w-[72px] text-slate-100/90">
                          {isUnlocked ? char.canonicalName : "؟؟؟"}
                        </span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="flex flex-wrap justify-center gap-2">
                  {chaptersList.slice(0, 8).map((c) => (
                    <span
                      key={c.id}
                      className={`px-2.5 py-1 text-xs rounded tabular-nums ${
                        c.number < chapter.number
                          ? "bg-amber-400/20 text-amber-200 border border-amber-300/40"
                          : c.number === chapter.number
                            ? "bg-white text-slate-900 font-bold"
                            : "bg-slate-900/50 text-slate-400 border border-slate-600/40"
                      }`}
                    >
                      {c.number}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-left">
              <div
                dir={ongoingLabel.dir}
                className="p-3.5 rounded-sm bg-gradient-to-br from-[#2d2e29] to-[#8f8974] text-white border border-amber-200/40"
              >
                <div className="text-[10px] font-mono opacity-80 tabular-nums">
                  {ongoingLabel.primary} · Ch {chapter.number}
                </div>
                <div className="text-xs font-bold mt-1 truncate">{chapter.arcName || chapter.title}</div>
              </div>
              {hasUpcoming && (
                <div
                  dir={upcomingLabel.dir}
                  className="p-3.5 rounded-sm bg-gradient-to-br from-[#1f2124] to-[#686a6b] text-slate-100 border border-slate-400/35 flex items-center justify-between gap-2"
                >
                  <div>
                    <div className="text-[10px] font-mono opacity-80">{upcomingLabel.primary}</div>
                    <div className="text-xs font-semibold mt-1">
                      {languageMode === "en" ? "Next Arc Sealed" : "المرحلة القادمة..."}
                    </div>
                  </div>
                  <div className="w-8 h-8 rounded-full bg-white/90 text-slate-900 flex items-center justify-center text-sm font-bold shrink-0">
                    ?
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
