import {
  resolveActiveOutfitForChapter,
  resolveEnvironmentAngleForPanel,
} from "./chapterAutoBinder";
import { prioritizePanelCharacters } from "./promptCompiler";
import {
  sanitizePositivePromptToPureEnglish,
  toPureEnglishVisualText,
  transliterateArabicNameToLatin,
} from "./promptHygiene";
import type { ChapterEntry, StoryboardPanel, StudioProject } from "../types/studio";

export interface SequenceStripPromptResult {
  fullPrompt: string;
  compactPrompt: string;
  negativePrompt: string;
  panelCount: 2 | 3;
  leadCharacterIds: string[];
  environmentId: string;
  environmentAngle: "establishing" | "reverse" | "depth";
}

function summarizeStripFrameEnglish(panel: StoryboardPanel, project: StudioProject): string {
  const shot = toPureEnglishVisualText(panel.shotType, "medium shot");
  const angle = toPureEnglishVisualText(panel.cameraAngle, "eye-level angle");
  const visualRaw =
    toPureEnglishVisualText(panel.englishVisualPrompt) ||
    toPureEnglishVisualText(panel.action, "dramatic character reaction beat");
  const action = toPureEnglishVisualText(panel.action);
  const lighting = toPureEnglishVisualText(panel.lighting);
  const charNames = prioritizePanelCharacters(project, panel, 2)
    .map((c) => transliterateArabicNameToLatin(c.canonicalName))
    .filter(Boolean);

  const parts = [
    `${shot}, ${angle}`,
    charNames.length > 0 ? `featuring ${charNames.join(" and ")}` : "focused scene view",
    visualRaw,
    action && action !== visualRaw ? `beat action: ${action}` : "",
    lighting ? `lighting: ${lighting}` : "",
  ].filter(Boolean);

  return sanitizePositivePromptToPureEnglish(parts.join(", "));
}

/**
 * Picks up to 3 consecutive candidate panels starting from `startPanelId` (or first pending panels)
 * that belong to the same scene/location for coherent 1-call vertical strip generation.
 */
export function pickSequenceCandidatePanels(
  chapter: ChapterEntry,
  startPanelId?: string,
  maxCount: 2 | 3 = 3,
): StoryboardPanel[] {
  const panels = chapter.panels || [];
  if (panels.length === 0) return [];

  let startIdx = startPanelId ? panels.findIndex((p) => p.id === startPanelId) : -1;
  if (startIdx < 0) {
    startIdx = panels.findIndex((p) => !p.imageUrl);
  }
  if (startIdx < 0) startIdx = 0;

  const anchor = panels[startIdx];
  const group: StoryboardPanel[] = [anchor];
  for (let i = startIdx + 1; i < panels.length && group.length < maxCount; i++) {
    const next = panels[i];
    // Prefer panels in the same location or same scene for seamless lighting/palette strip continuity
    if (
      next.environmentId === anchor.environmentId ||
      next.sceneIndex === anchor.sceneIndex ||
      group.length === 1
    ) {
      group.push(next);
    } else {
      break;
    }
  }
  return group;
}

interface SilentBeatArchetype {
  id: string;
  shotType: string;
  cameraAngle: string;
  actionAr: string;
  englishPrompt: string;
  gutterAfter: StoryboardPanel["gutterAfter"];
}

const SILENT_BEAT_ARCHETYPES: SilentBeatArchetype[] = [
  {
    id: "eye-reaction",
    shotType: "لقطة قريبة",
    cameraAngle: "زاوية مستوى العين مائلة قليلًا",
    actionAr: "نبضة صمت بصرية: نظرة متوترة وتغيّر دقيق في تعبير العينين دون حوار.",
    englishPrompt:
      "Tight close-up silent reaction beat focusing on eyes and micro-expression, tense stillness, subtle catchlight in eyes, crisp manhwa lineart",
    gutterAfter: "tight",
  },
  {
    id: "detail-insert",
    shotType: "لقطة تفصيلية",
    cameraAngle: "زاوية علوية مائلة قريبًا",
    actionAr: "تفصيلة بصرية صامتة: حركة يد مترددة أو مقتنى بارز في نفس المكان.",
    englishPrompt:
      "Cinematic silent insert shot highlighting tense hand gesture or key foreground prop detail inside the exact same setting, shallow depth of field",
    gutterAfter: "tight",
  },
  {
    id: "atmosphere-pause",
    shotType: "لقطة متوسطة",
    cameraAngle: "زاوية ثابتة بعمق مكاني",
    actionAr: "وقفة جوية صامتة: هدوء ثقيل داخل المكان يُبرز الإضاءة وتوزيع الظلال.",
    englishPrompt:
      "Quiet atmospheric breathing beat inside the same architectural setting, strong directional lighting, soft environmental depth, no dialogue",
    gutterAfter: "normal",
  },
  {
    id: "reverse-gaze",
    shotType: "لقطة متوسطة قريبة",
    cameraAngle: "زاوية عكسية من خلف الكتف",
    actionAr: "نظرة متبادلة صامتة: زاوية عكسية تُعزّز التوتر بين الطرفين دون كلام.",
    englishPrompt:
      "Subtle over-the-shoulder reverse-angle silent beat capturing posture shift and charged silence, consistent lighting and garments",
    gutterAfter: "tight",
  },
  {
    id: "low-tension",
    shotType: "لقطة متوسطة",
    cameraAngle: "زاوية منخفضة درامية",
    actionAr: "لقطة تثبيت درامية صامتة: توازن متوتر قبل الحدث التالي.",
    englishPrompt:
      "Low-angle dramatic pause beat framing character silhouette against the exact same background architecture, moody rim light, crisp shadows",
    gutterAfter: "normal",
  },
];

function createSilentBeatPanel(
  anchorPanel: StoryboardPanel,
  archetype: SilentBeatArchetype,
  orderOffset: number,
  seedOffset: number,
): StoryboardPanel {
  const lightingEn = toPureEnglishVisualText(
    anchorPanel.lighting,
    "consistent dramatic interior lighting",
  );
  return {
    ...anchorPanel,
    id: `pan-ext-${Date.now().toString(36)}-${archetype.id}-${Math.random().toString(36).slice(2, 6)}`,
    orderIndex: anchorPanel.orderIndex + orderOffset,
    shotType: archetype.shotType,
    cameraAngle: archetype.cameraAngle,
    action: archetype.actionAr,
    priorState: anchorPanel.resultingState || anchorPanel.action,
    resultingState: "تدرّج بصري صامت يُمهّد بسلاسة للقطة التالية دون تكرار الحوار.",
    englishVisualPrompt: sanitizePositivePromptToPureEnglish(
      `${archetype.englishPrompt}, ${lightingEn}`,
    ),
    imageUrl: null,
    imageUpdatedAt: undefined,
    stripMeta: undefined,
    panelFormat: anchorPanel.panelFormat === "splash" ? "vertical" : anchorPanel.panelFormat,
    gutterAfter: archetype.gutterAfter,
    approvalStatus: "pending",
    seed: (anchorPanel.seed || 420000) + seedOffset,
    bubbles: [],
    screenOverlays: undefined,
    qualityAudit: undefined,
    gateStatus: undefined,
    recoveryStrategy: undefined,
    autoRetryCount: 0,
  };
}

/**
 * Generates 1 or 2 distinct non-repetitive silent visual reaction/detail beats immediately
 * following an anchor panel (zero duplicated dialogue bubbles).
 */
export function buildContinuationBeatsDraft(
  anchorPanel: StoryboardPanel,
  count: 1 | 2 = 2,
): StoryboardPanel[] {
  const startIdx = Math.abs(Number(anchorPanel.orderIndex || 1)) % SILENT_BEAT_ARCHETYPES.length;
  const first = createSilentBeatPanel(
    anchorPanel,
    SILENT_BEAT_ARCHETYPES[startIdx],
    1,
    17,
  );
  if (count === 1) return [first];

  const second = createSilentBeatPanel(
    anchorPanel,
    SILENT_BEAT_ARCHETYPES[(startIdx + 1) % SILENT_BEAT_ARCHETYPES.length],
    2,
    34,
  );
  return [first, second];
}

/**
 * Balances a chapter's storyboard to an exact fixed panel count for strip-mode runs
 * without duplicating dialogue bubbles or creating boring identical beats.
 * NEVER called by standard single-panel workflows.
 */
export function balancePanelsToFixedCount(
  sourcePanels: StoryboardPanel[],
  rawTargetCount: number,
): { panels: StoryboardPanel[]; addedCount: number; trimmedCount: number } {
  const targetCount = Math.min(60, Math.max(4, Math.round(rawTargetCount || 24)));
  const working = [...sourcePanels];
  if (working.length === 0) {
    return { panels: [], addedCount: 0, trimmedCount: 0 };
  }

  let addedCount = 0;
  let trimmedCount = 0;

  if (working.length < targetCount) {
    const needed = targetCount - working.length;
    const baseAnchors = working.filter((p) => !p.id.startsWith("pan-ext-"));
    const anchorPool = baseAnchors.length > 0 ? baseAnchors : working;

    // Distribute silent beats evenly across the chapter instead of dumping them in one spot
    const insertCountAfter = new Map<string, number>();
    for (let i = 0; i < needed; i++) {
      const anchor = anchorPool[Math.floor((i * anchorPool.length) / needed) % anchorPool.length];
      insertCountAfter.set(anchor.id, (insertCountAfter.get(anchor.id) || 0) + 1);
    }

    const expanded: StoryboardPanel[] = [];
    let archetypeCursor = 0;
    for (const pan of working) {
      expanded.push(pan);
      const extras = insertCountAfter.get(pan.id) || 0;
      for (let j = 0; j < extras; j++) {
        const arch = SILENT_BEAT_ARCHETYPES[archetypeCursor % SILENT_BEAT_ARCHETYPES.length];
        archetypeCursor += 1;
        expanded.push(createSilentBeatPanel(pan, arch, j + 1, 13 * (archetypeCursor + 1)));
        addedCount += 1;
      }
    }
    const reindexed = expanded.slice(0, targetCount).map((pan, idx) => ({
      ...pan,
      orderIndex: idx + 1,
    }));
    return { panels: reindexed, addedCount, trimmedCount };
  }

  if (working.length > targetCount) {
    // Gently remove silent extension beats first (zero dialogue loss), then empty-bubble non-splash panels
    const toDrop = working.length - targetCount;
    const removableIdx: number[] = [];

    for (let i = working.length - 1; i >= 0 && removableIdx.length < toDrop; i--) {
      if (working[i].id.startsWith("pan-ext-") && !working[i].imageUrl) {
        removableIdx.push(i);
      }
    }
    for (let i = working.length - 1; i >= 0 && removableIdx.length < toDrop; i--) {
      if (removableIdx.includes(i)) continue;
      const p = working[i];
      if ((p.bubbles?.length || 0) === 0 && p.panelFormat !== "splash" && !p.imageUrl) {
        removableIdx.push(i);
      }
    }
    for (let i = working.length - 1; i >= 0 && removableIdx.length < toDrop; i--) {
      if (removableIdx.includes(i)) continue;
      const p = working[i];
      if ((p.bubbles?.length || 0) === 0 && p.panelFormat !== "splash") {
        removableIdx.push(i);
      }
    }
    const dropSet = new Set(removableIdx);
    const kept = working.filter((_, idx) => !dropSet.has(idx));
    trimmedCount = dropSet.size;
    return {
      panels: kept.map((pan, idx) => ({ ...pan, orderIndex: idx + 1 })),
      addedCount,
      trimmedCount,
    };
  }

  return {
    panels: working.map((pan, idx) => ({ ...pan, orderIndex: idx + 1 })),
    addedCount,
    trimmedCount,
  };
}

/**
 * Groups consecutive pending panels into coherent 2-panel (default) or 3-panel vertical strips.
 * Only groups panels that share the same location & compatible cast (<= 2 chars combined),
 * and keeps splash panels isolated as standalone frames.
 */
export function groupCompatibleStripPanels(
  panels: StoryboardPanel[],
  stripSize: 2 | 3 = 2,
): StoryboardPanel[][] {
  const groups: StoryboardPanel[][] = [];
  let i = 0;
  while (i < panels.length) {
    const first = panels[i];
    if (first.panelFormat === "splash") {
      groups.push([first]);
      i += 1;
      continue;
    }
    const group: StoryboardPanel[] = [first];
    const castSet = new Set(first.characterIds || []);
    let j = i + 1;
    while (j < panels.length && group.length < stripSize) {
      const next = panels[j];
      if (next.panelFormat === "splash") break;
      const sameLocation =
        !first.environmentId || !next.environmentId || next.environmentId === first.environmentId;
      const nextCast = next.characterIds || [];
      const unionSize = new Set([...castSet, ...nextCast]).size;
      if (sameLocation && unionSize <= 2) {
        group.push(next);
        nextCast.forEach((cid) => castSet.add(cid));
        j += 1;
      } else {
        break;
      }
    }
    groups.push(group);
    i = j;
  }
  return groups;
}

/**
 * Compiles a 100% pure-English prompt for rendering 2 or 3 consecutive manhwa panels stacked vertically
 * inside one master image separated by crisp #FFFFFF gutters (for automatic slicing + Webtoon upscaling).
 */
export function buildThreePanelSequencePrompt(
  project: StudioProject,
  chapter: ChapterEntry,
  panels: StoryboardPanel[],
): SequenceStripPromptResult {
  const activePanels = panels.slice(0, 3);
  const panelCount: 2 | 3 = activePanels.length <= 2 ? 2 : 3;
  const anchorPanel = activePanels[0];

  const envObj =
    project.environments.find((e) => e.id === anchorPanel?.environmentId) || project.environments[0];
  const envAngle = anchorPanel
    ? resolveEnvironmentAngleForPanel(
        anchorPanel.shotType,
        anchorPanel.cameraAngle,
        anchorPanel.blockingAxis,
        anchorPanel.action,
      )
    : "establishing";

  const seenCharIds = new Set<string>();
  const leadCharIds: string[] = [];
  for (const pan of activePanels) {
    for (const c of prioritizePanelCharacters(project, pan, 2)) {
      if (!seenCharIds.has(c.id)) {
        seenCharIds.add(c.id);
        leadCharIds.push(c.id);
      }
    }
  }

  const charRosterDesc = leadCharIds
    .slice(0, 2)
    .map((cid) => project.characters.find((c) => c.id === cid))
    .filter((c): c is NonNullable<typeof c> => Boolean(c))
    .map((c) => {
      const latin = transliterateArabicNameToLatin(c.canonicalName);
      const hair = toPureEnglishVisualText(c.visualFixed.hair, "distinct styled hair");
      const eyes = toPureEnglishVisualText(c.visualFixed.faceAndEyes, "expressive anime eyes");
      const activeOutfit = resolveActiveOutfitForChapter(
        project.outfits || [],
        c.id,
        chapter.number,
      );
      const outfit = toPureEnglishVisualText(
        `${activeOutfit?.frontDesc || ""} ${activeOutfit?.materialsAndColors || ""}`.trim() ||
          c.visualFixed.palette,
        "consistent character outfit",
      );
      return `${latin} (${hair}; ${eyes}; wearing ${outfit})`;
    })
    .join(" | ");

  const envName = envObj
    ? toPureEnglishVisualText(envObj.englishDesc || envObj.name, "consistent architectural setting")
    : "consistent architectural manhwa interior";
  const styleDesc = toPureEnglishVisualText(
    `${project.styleProfile.lineworkAndTone || ""} ${project.styleProfile.colorPaletteDesc || ""}`,
    "clean Korean webtoon manhwa digital lineart and atmospheric cel shading",
  );

  const slotNames = panelCount === 2 ? ["TOP PANEL (FRAME 1)", "BOTTOM PANEL (FRAME 2)"] : [
    "TOP PANEL (FRAME 1)",
    "MIDDLE PANEL (FRAME 2)",
    "BOTTOM PANEL (FRAME 3)",
  ];

  const frameLines = activePanels.slice(0, panelCount).map((pan, idx) => {
    return `${slotNames[idx]}: ${summarizeStripFrameEnglish(pan, project)}`;
  });

  const dividerRule =
    panelCount === 2
      ? "LAYOUT (SINGLE VERTICAL 2-PANEL WEBTOON STRIP): Exactly 2 rectangular frames stacked vertically TOP-to-BOTTOM, separated by one wide solid pure white (#FFFFFF) horizontal gutter bar (~6% image height). ZERO decorative borders, ZERO thin black box frames bleeding outside edges."
      : "LAYOUT (SINGLE VERTICAL 3-PANEL WEBTOON STRIP): Exactly 3 horizontal/square-ish rectangular frames stacked strictly TOP, MIDDLE, BOTTOM, separated by two crisp wide solid pure white (#FFFFFF) horizontal dividing gutter bars (~5% image height each). ZERO overlapping frames, ZERO extra sub-panels.";

  const fullPrompt = sanitizePositivePromptToPureEnglish(
    [
      dividerRule,
      `SHARED CONTINUITY: Exact same character identity, garments, colors, and ${envName} lighting across all ${panelCount} stacked frames.`,
      charRosterDesc ? `CAST LOCK: ${charRosterDesc}.` : "",
      `LOCATION LOCK: ${envName} (${envAngle} camera view).`,
      ...frameLines,
      `ART STYLE: ${styleDesc}.`,
      "STRICT CLEAN ART ONLY: ZERO speech bubbles, ZERO text, ZERO Arabic/English/Korean typography, ZERO panel numbers, ZERO watermarks.",
    ]
      .filter(Boolean)
      .join(" "),
  );

  const compactPrompt = sanitizePositivePromptToPureEnglish(
    [
      `Vertical ${panelCount}-panel stacked webtoon strip separated by crisp pure white (#FFFFFF) horizontal gutters.`,
      charRosterDesc ? `Cast: ${charRosterDesc}.` : "",
      `Setting: ${envName}.`,
      ...frameLines,
      `Style: ${styleDesc}. NO text, NO speech bubbles, NO numbers.`,
    ]
      .filter(Boolean)
      .join(" "),
  ).slice(0, 1450);

  return {
    fullPrompt,
    compactPrompt,
    negativePrompt:
      "speech bubbles, dialogue text, captions, sound effects letters, panel numbers, arabic text, english text, korean text, overlapping frames, collage chaos, blurry faces, extra limbs, inconsistent outfit, watermark, signature",
    panelCount,
    leadCharacterIds: leadCharIds.slice(0, 2),
    environmentId: envObj?.id || "",
    environmentAngle: envAngle,
  };
}
