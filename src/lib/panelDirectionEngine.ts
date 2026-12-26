import type { CSSProperties } from "react";
import type {
  BubblePlacementZone,
  DialogueBubble,
  LanguageMode,
  PanelBorderStyle,
  PanelCompositionConfig,
  PanelFrameAlign,
  PanelFrameShape,
  PanelFrameWidth,
  PanelGutterBg,
  SfxGlowColor,
  StoryboardPanel,
  StudioProject,
  VisualDirectionPresetId,
} from "../types/studio";

export interface VisualDirectionPresetSpec {
  id: VisualDirectionPresetId;
  labelAr: string;
  labelEn: string;
  summaryAr: string;
  defaults: Required<
    Pick<
      PanelCompositionConfig,
      "width" | "align" | "frameShape" | "borderStyle" | "gutterBg" | "bleedBubbles"
    >
  >;
  defaultSfxGlow: SfxGlowColor;
}

export const VISUAL_DIRECTION_PRESETS: VisualDirectionPresetSpec[] = [
  {
    id: "action-sharp",
    labelAr: "أكشن حاد",
    labelEn: "Sharp Action",
    summaryAr: "حواف مائلة تتبع الضربة، فقاعات عابرة للبياض، ومؤثرات صوتية متوهجة",
    defaults: {
      width: "full",
      align: "center",
      frameShape: "slant-down",
      borderStyle: "thin-ink",
      gutterBg: "white",
      bleedBubbles: true,
    },
    defaultSfxGlow: "orange",
  },
  {
    id: "drama-noir",
    labelAr: "دراما داكنة",
    labelEn: "Dark Drama",
    summaryAr: "خلفيات سوداء للمشاهد الثقيلة، لوحات متدرجة، وفواصل واسعة للتوتر",
    defaults: {
      width: "wide",
      align: "center",
      frameShape: "flat",
      borderStyle: "thin-ink",
      gutterBg: "black",
      bleedBubbles: true,
    },
    defaultSfxGlow: "crimson",
  },
  {
    id: "light-comedy",
    labelAr: "كوميدي / يومي",
    labelEn: "Light Comedy",
    summaryAr: "تدرجات منقطة باستيل، إطارات ستيكر مائلة، وفقاعات خفيفة حيوية",
    defaults: {
      width: "wide",
      align: "center",
      frameShape: "sticker-tilt",
      borderStyle: "sticker-white",
      gutterBg: "halftone-pastel",
      bleedBubbles: true,
    },
    defaultSfxGlow: "gold",
  },
  {
    id: "romance-pastel",
    labelAr: "رومانس / باستيل",
    labelEn: "Pastel Romance",
    summaryAr: "فواصل بيضاء منقطة ناعمة، إطارات عائمة نظيفة، وفقاعات متداخلة برقة",
    defaults: {
      width: "full",
      align: "center",
      frameShape: "floating",
      borderStyle: "none",
      gutterBg: "halftone-pastel",
      bleedBubbles: true,
    },
    defaultSfxGlow: "violet",
  },
  {
    id: "thriller-editorial",
    labelAr: "إثارة وتحقيق",
    labelEn: "Thriller Editorial",
    summaryAr: "إطارات حبر دقيقة، تباين أبيض/أسود حاسم، ولقطات متدرجة صامتة",
    defaults: {
      width: "full",
      align: "center",
      frameShape: "chamfered",
      borderStyle: "thin-ink",
      gutterBg: "white",
      bleedBubbles: true,
    },
    defaultSfxGlow: "ice",
  },
  {
    id: "custom",
    labelAr: "مخصّص لكل لوحة",
    labelEn: "Custom",
    summaryAr: "يحافظ على الإطار المستقيم الافتراضي مع حرية تعديل أي لوحة يدوياً",
    defaults: {
      width: "full",
      align: "center",
      frameShape: "flat",
      borderStyle: "none",
      gutterBg: "inherit",
      bleedBubbles: true,
    },
    defaultSfxGlow: "auto",
  },
];

export function getVisualDirectionPreset(
  id?: VisualDirectionPresetId,
): VisualDirectionPresetSpec {
  return (
    VISUAL_DIRECTION_PRESETS.find((p) => p.id === id) ||
    VISUAL_DIRECTION_PRESETS[VISUAL_DIRECTION_PRESETS.length - 1]
  );
}

export interface ResolvedPanelComposition {
  width: PanelFrameWidth;
  align: PanelFrameAlign;
  frameShape: PanelFrameShape;
  borderStyle: PanelBorderStyle;
  gutterBg: PanelGutterBg;
  bleedBubbles: boolean;
  widthClass: string;
  alignClass: string;
  clipPath?: string;
  tiltDeg?: number;
  borderClass: string;
  outerWrapperStyle?: CSSProperties;
}

export function resolveEffectivePanelComposition(
  panel: StoryboardPanel,
  projectPresetId?: VisualDirectionPresetId,
): ResolvedPanelComposition {
  const preset = getVisualDirectionPreset(projectPresetId);
  const comp = panel.composition;
  const hasExplicitComp = Boolean(comp && Object.keys(comp).length > 0);

  const width: PanelFrameWidth =
    comp?.width || (hasExplicitComp || projectPresetId ? preset.defaults.width : "full");
  const align: PanelFrameAlign =
    comp?.align || (hasExplicitComp || projectPresetId ? preset.defaults.align : "center");
  const frameShape: PanelFrameShape =
    comp?.frameShape || (hasExplicitComp || projectPresetId ? preset.defaults.frameShape : "flat");
  const borderStyle: PanelBorderStyle =
    comp?.borderStyle || (hasExplicitComp || projectPresetId ? preset.defaults.borderStyle : "none");
  const gutterBg: PanelGutterBg =
    comp?.gutterBg || (hasExplicitComp || projectPresetId ? preset.defaults.gutterBg : "inherit");
  const bleedBubbles =
    typeof comp?.bleedBubbles === "boolean"
      ? comp.bleedBubbles
      : Boolean(projectPresetId && projectPresetId !== "custom")
        ? preset.defaults.bleedBubbles
        : false;

  const widthClass =
    width === "inset"
      ? "w-[54%] sm:w-[46%]"
      : width === "medium"
        ? "w-[74%] sm:w-[64%]"
        : width === "wide"
          ? "w-[90%] sm:w-[86%]"
          : "w-full";

  const alignClass =
    width === "full"
      ? "mx-auto"
      : align === "right"
        ? "ml-auto mr-0"
        : align === "left"
          ? "mr-auto ml-0"
          : "mx-auto";

  let clipPath: string | undefined;
  let tiltDeg: number | undefined;
  if (frameShape === "slant-down") {
    clipPath = "polygon(0 2%, 100% 0%, 100% 96%, 0% 100%)";
  } else if (frameShape === "slant-up") {
    clipPath = "polygon(0 0%, 100% 3%, 100% 100%, 0% 96%)";
  } else if (frameShape === "chamfered") {
    clipPath =
      "polygon(18px 0, calc(100% - 18px) 0, 100% 18px, 100% calc(100% - 18px), calc(100% - 18px) 100%, 18px 100%, 0 calc(100% - 18px), 0 18px)";
  } else if (frameShape === "sticker-tilt") {
    tiltDeg = (panel.orderIndex || 1) % 2 === 0 ? 1.6 : -1.6;
  }

  const borderClass =
    borderStyle === "thin-ink"
      ? "border border-slate-900 dark:border-slate-200/80 shadow-sm"
      : borderStyle === "double-gold"
        ? "border-2 border-amber-500/80 ring-1 ring-inset ring-amber-200/70 shadow-md"
        : borderStyle === "sticker-white"
          ? "border-[5px] border-white shadow-[0_6px_20px_rgba(15,23,42,0.18)]"
          : "";

  return {
    width,
    align,
    frameShape,
    borderStyle,
    gutterBg,
    bleedBubbles,
    widthClass,
    alignClass,
    clipPath,
    tiltDeg,
    borderClass,
  };
}

export function getGutterSectionStyle(
  gutterBg: PanelGutterBg | undefined,
  canvasTheme: "dark" | "white" | "sepia",
): { className: string; style?: CSSProperties; isDarkSurface: boolean } {
  const defaultDark = canvasTheme === "dark";
  switch (gutterBg) {
    case "black":
      return {
        className: "bg-[#07090e] text-slate-100",
        isDarkSurface: true,
      };
    case "white":
      return {
        className: "bg-white text-slate-900",
        isDarkSurface: false,
      };
    case "halftone-pastel":
      return {
        className: "bg-white text-slate-900",
        style: {
          backgroundImage:
            "radial-gradient(circle, rgba(167,139,250,0.28) 2px, transparent 2.4px), linear-gradient(180deg, rgba(243,232,255,0.45) 0%, rgba(255,255,255,1) 58%, rgba(254,226,226,0.22) 100%)",
          backgroundSize: "16px 16px, 100% 100%",
        },
        isDarkSurface: false,
      };
    case "halftone-dark":
      return {
        className: "bg-[#0b0f18] text-slate-100",
        style: {
          backgroundImage:
            "radial-gradient(circle, rgba(148,163,184,0.20) 1.5px, transparent 2px)",
          backgroundSize: "14px 14px",
        },
        isDarkSurface: true,
      };
    case "gradient-to-black":
      return {
        className: "text-slate-100",
        style: {
          background:
            "linear-gradient(180deg, #ffffff 0%, #94a3b8 32%, #07090e 82%, #07090e 100%)",
        },
        isDarkSurface: true,
      };
    case "gradient-to-white":
      return {
        className: "text-slate-900",
        style: {
          background:
            "linear-gradient(180deg, #07090e 0%, #64748b 32%, #ffffff 82%, #ffffff 100%)",
        },
        isDarkSurface: false,
      };
    case "inherit":
    default:
      return {
        className: defaultDark
          ? "bg-[#0a0d12] text-slate-100"
          : canvasTheme === "sepia"
            ? "bg-[#f7f1e3] text-[#2c2218]"
            : "bg-white text-slate-900",
        isDarkSurface: defaultDark,
      };
  }
}

export function resolveSfxGlowShadow(glow?: SfxGlowColor, fallbackColor?: string): string {
  switch (glow) {
    case "none":
      return "drop-shadow(0px 3px 4px rgba(0,0,0,0.55))";
    case "orange":
      return "drop-shadow(0 0 8px rgba(249,115,22,0.85)) drop-shadow(0 3px 6px rgba(0,0,0,0.55))";
    case "crimson":
      return "drop-shadow(0 0 9px rgba(225,29,72,0.85)) drop-shadow(0 3px 6px rgba(0,0,0,0.6))";
    case "ice":
      return "drop-shadow(0 0 9px rgba(56,189,248,0.85)) drop-shadow(0 3px 6px rgba(0,0,0,0.55))";
    case "gold":
      return "drop-shadow(0 0 8px rgba(245,158,11,0.85)) drop-shadow(0 3px 5px rgba(0,0,0,0.55))";
    case "violet":
      return "drop-shadow(0 0 9px rgba(167,139,250,0.85)) drop-shadow(0 3px 6px rgba(0,0,0,0.55))";
    case "auto":
    default:
      if (fallbackColor) {
        return `drop-shadow(0 0 7px ${fallbackColor}99) drop-shadow(0 3px 5px rgba(0,0,0,0.6))`;
      }
      return "drop-shadow(0 3px 5px rgba(0,0,0,0.6))";
  }
}

export function buildEndCardText(
  languageMode: LanguageMode | undefined,
  arText: string,
  enText: string,
): { primary: string; secondary?: string; dir: "rtl" | "ltr" } {
  if (languageMode === "en") {
    return { primary: enText, dir: "ltr" };
  }
  if (languageMode === "both") {
    return { primary: arText, secondary: enText, dir: "rtl" };
  }
  return { primary: arText, dir: "rtl" };
}

export interface DirectedPanelSuggestion {
  panelId: string;
  composition: PanelCompositionConfig;
  gutterAfter?: StoryboardPanel["gutterAfter"];
  bubbleUpdates?: Array<{
    id: string;
    placementZone?: BubblePlacementZone;
    sfxGlow?: SfxGlowColor;
  }>;
}

const ACTION_RE = /strike|slash|punch|kick|sword|run|leap|explode|blast|fight|clash|hit|ضرب|سيف|قتال|ركض|هجوم|انفجار|صراع/i;
const TRAUMA_RE = /nightmare|flashback|memory|trauma|grief|horror|silence|shadow|dark|dead|صدمة|ذكرى|كابوس|ظلام|صمت|موت|خوف|رعب|دماء/i;
const COMEDY_RE = /laugh|chibi|awkward|blush|sigh|grin|shock|confused|funny|ضحك|موقف|محرج|صدمة طريفة|تعبير|غريب|لطيف|مزاح/i;
const DETAIL_RE = /eye|eyes|hand|hands|foot|shoe|floor|puddle|close-up|detail|clock|door|عين|يد|قدم|أرض|تفصيل|ساعة|باب/i;

/**
 * Zero-cost deterministic local director that assigns cohesive per-panel framing,
 * asymmetric insets, dynamic white/black/halftone gutter transitions, edge-bleeding bubbles,
 * and glowing SFX — strictly skipping panels manually locked by the user.
 */
export function directChapterCompositionLocally(
  panels: StoryboardPanel[],
  projectPresetId: VisualDirectionPresetId = "drama-noir",
  narrativeToneMode?: StudioProject["narrativeToneMode"],
): DirectedPanelSuggestion[] {
  const effectivePreset =
    projectPresetId !== "custom"
      ? projectPresetId
      : narrativeToneMode === "noir-investigation" || narrativeToneMode === "psychological-thriller"
        ? "thriller-editorial"
        : narrativeToneMode === "dark-fantasy"
          ? "drama-noir"
          : "action-sharp";

  const preset = getVisualDirectionPreset(effectivePreset);
  const suggestions: DirectedPanelSuggestion[] = [];
  let silentStreak = 0;

  for (let i = 0; i < panels.length; i++) {
    const p = panels[i];
    if (p.composition?.directionSource === "manual") continue;

    const blob = `${p.action || ""} ${p.englishVisualPrompt || ""} ${p.colorMood || ""} ${p.lighting || ""} ${p.shotType || ""}`;
    const hasSfx = p.bubbles.some((b) => b.kind === "sfx");
    const hasDialogue = p.bubbles.some((b) => b.kind === "speech" || b.kind === "thought");
    const isSilent = p.bubbles.length === 0;
    const isSplash = p.panelFormat === "splash";
    const isAction = hasSfx || ACTION_RE.test(blob);
    const isTrauma = TRAUMA_RE.test(blob) || p.timelineMode === "flashback";
    const isComedy = COMEDY_RE.test(blob) || effectivePreset === "light-comedy";
    const isDetail = DETAIL_RE.test(blob) || (isSilent && /close|insert|macro/i.test(p.shotType || ""));

    if (isSilent) silentStreak += 1;
    else silentStreak = 0;

    let width: PanelFrameWidth = preset.defaults.width;
    let align: PanelFrameAlign = "center";
    let frameShape: PanelFrameShape = "flat";
    let borderStyle: PanelBorderStyle = preset.defaults.borderStyle;
    let gutterBg: PanelGutterBg = preset.defaults.gutterBg;
    let gutterAfter: StoryboardPanel["gutterAfter"] = p.gutterAfter || "normal";

    if (isSplash) {
      width = "full";
      align = "center";
      frameShape = isAction ? "slant-down" : "flat";
      borderStyle = "none";
      gutterAfter = "dramatic";
    } else if (isAction && p.timelineMode !== "flashback") {
      width = "full";
      align = "center";
      frameShape = i % 2 === 0 ? "slant-down" : "slant-up";
      borderStyle = "thin-ink";
      gutterBg = effectivePreset === "drama-noir" ? "black" : "white";
      gutterAfter = hasSfx ? "tight" : "normal";
    } else if (isTrauma) {
      gutterBg = "black";
      borderStyle = isDetail ? "thin-ink" : "none";
      if (isSilent && isDetail) {
        width = "inset";
        align = silentStreak % 2 === 1 ? "left" : "right";
        gutterAfter = "dramatic";
      } else {
        width = "wide";
        align = "center";
        gutterAfter = "dramatic";
      }
    } else if (isComedy && !isTrauma) {
      gutterBg = "halftone-pastel";
      frameShape = isSilent || p.bubbles.length <= 1 ? "sticker-tilt" : "floating";
      borderStyle = frameShape === "sticker-tilt" ? "sticker-white" : "none";
      width = i % 3 === 1 ? "medium" : "wide";
      align = width === "medium" ? (i % 2 === 0 ? "right" : "left") : "center";
      gutterAfter = "normal";
    } else if (isSilent && isDetail) {
      width = "inset";
      align = silentStreak % 2 === 1 ? "right" : "left";
      borderStyle = "thin-ink";
      gutterBg = effectivePreset === "drama-noir" ? "black" : "white";
      gutterAfter = "dramatic";
    } else if (hasDialogue && !isAction && i % 3 === 2) {
      width = "medium";
      align = i % 2 === 0 ? "left" : "right";
      borderStyle = "thin-ink";
      frameShape = effectivePreset === "thriller-editorial" ? "chamfered" : "flat";
      gutterBg = "white";
      gutterAfter = "normal";
    } else {
      width = preset.defaults.width;
      align = "center";
      frameShape = effectivePreset === "thriller-editorial" ? "flat" : preset.defaults.frameShape;
      borderStyle = preset.defaults.borderStyle;
      gutterBg = preset.defaults.gutterBg;
    }

    const bubbleUpdates: DirectedPanelSuggestion["bubbleUpdates"] = p.bubbles.map((b, bIdx) => {
      if (b.kind === "sfx") {
        return {
          id: b.id,
          placementZone: isAction ? "edge-bleed" : "inside",
          sfxGlow: isAction ? (hasSfx ? "orange" : "crimson") : preset.defaultSfxGlow,
        };
      }
      if (b.kind === "narration" && isTrauma && isSilent === false && p.bubbles.length === 1) {
        return { id: b.id, placementZone: "above-gutter" };
      }
      if (bIdx === 0 && width !== "full" && (b.kind === "speech" || b.kind === "thought")) {
        return { id: b.id, placementZone: "edge-bleed" };
      }
      if (bIdx === 0 && (p.bubbles.length === 1 || b.yPercent <= 18)) {
        return { id: b.id, placementZone: "above-gutter" };
      }
      return {
        id: b.id,
        placementZone: bIdx === p.bubbles.length - 1 && b.yPercent >= 78 ? "below-gutter" : "edge-bleed",
      };
    });

    suggestions.push({
      panelId: p.id,
      gutterAfter,
      composition: {
        width,
        align,
        frameShape,
        borderStyle,
        gutterBg,
        bleedBubbles: true,
        directionSource: "auto",
      },
      bubbleUpdates,
    });
  }

  return suggestions;
}

export function applyDirectedSuggestions(
  panels: StoryboardPanel[],
  suggestions: DirectedPanelSuggestion[],
  source: "auto" | "batch-ai" = "auto",
): { panels: StoryboardPanel[]; updatedCount: number } {
  const byId = new Map(suggestions.map((s) => [s.panelId, s]));
  let updatedCount = 0;
  const nextPanels = panels.map((p) => {
    if (p.composition?.directionSource === "manual") return p;
    const hit = byId.get(p.id);
    if (!hit) return p;
    updatedCount += 1;
    const bubblePatchById = new Map((hit.bubbleUpdates || []).map((bu) => [bu.id, bu]));
    const nextBubbles: DialogueBubble[] = p.bubbles.map((b) => {
      const bp = bubblePatchById.get(b.id);
      if (!bp) return b;
      return {
        ...b,
        placementZone: b.userMoved ? b.placementZone : bp.placementZone ?? b.placementZone,
        sfxGlow: bp.sfxGlow ?? b.sfxGlow,
      };
    });
    return {
      ...p,
      gutterAfter: hit.gutterAfter ?? p.gutterAfter,
      composition: {
        ...p.composition,
        ...hit.composition,
        directionSource: source,
      },
      bubbles: nextBubbles,
    };
  });
  return { panels: nextPanels, updatedCount };
}
