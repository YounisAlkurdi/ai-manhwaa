import {
  autoBindPanelsToChapterBible,
  compileCharacterSheetPrompt,
  compileEnvironmentSheetPrompt,
  resolveEnvironmentAngleForPanel,
  resolveImageAdapter,
} from "./chapterAutoBinder";
import { toPureEnglishVisualText } from "./promptHygiene";
import { commitProjectToServer } from "./storeSync";
import {
  extractBibleLocallyFromProject,
  mergeExtractedBible,
  type ExtractedBiblePayload,
} from "./bibleExtractor";
import {
  computeChapterPresenceSummary,
  formatStructuredBeatsAsProse,
  normalizeStructuredDraftBeats,
} from "./draftBeatNormalizer";
import { auditChapterBubbles } from "./bubblePlacementEngine";
import { assignDynamicBubbleStylesForPanel } from "./manhwaBubbleLibrary";
import { matchMotionRuleForPanel } from "./motionLibrary";
import {
  inferGraspForText,
  shouldAttachPropImage,
  STARTER_PROP_CARDS,
} from "./precisionEngine";
import { matchBestPoseReferenceForPanel } from "./poseLibrary";
import {
  compilePanelPrompt,
  prioritizePanelCharacters,
  resolveChapterSize,
  runLocalContinuityAudit,
} from "./promptCompiler";
import { resolveChapterArcContext } from "./arcChapterCausality";
import {
  balancePanelsToFixedCount,
  buildThreePanelSequencePrompt,
  groupCompatibleStripPanels,
} from "./panelStripPrompt";
import { resolveProviderCapabilities } from "./providerCapabilities";
import {
  buildSceneAnchorsForChapter,
  classifyPanelLane,
  detectMissingSubLandmarksForChapter,
  resolveHybridPanelRoute,
  runNarrativeGateCheck,
} from "./smartAutomationRouter";
import { resolveGuardrails } from "./contentGuardrails";
import type {
  ChapterEntry,
  ChapterPlan,
  ChapterRevision,
  ContinuityIssue,
  KnowledgeWork,
  PanelQualityAudit,
  ScreenOverlaySpec,
  ScreenOverlayTemplate,
  StoryboardPanel,
  StudioProject,
  StructuredDraftBeat,
  SubLandmarkRef,
  TimelineMode,
} from "../types/studio";
import type {
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowNode,
  WorkflowNodeStatus,
  WorkflowSubStep,
} from "../types/workflow";

export interface NodeExecutionOutcome {
  output: Record<string, unknown>;
  updatedProject: StudioProject;
  activeOutputPort: string;
  status: WorkflowNodeStatus;
  subSteps: WorkflowSubStep[];
  itemCount?: number;
  durationMs: number;
  openReader?: boolean;
}

function makeChapterShell(project: StudioProject, chapterNumber: number): ChapterEntry {
  const firstEnv = project.environments[0]?.name || "الموقع الرئيسي";
  const firstChars = project.characters.slice(0, 2).map((c) => c.canonicalName);
  return {
    id: `ch-${chapterNumber}-${Date.now().toString(36)}`,
    number: chapterNumber,
    title: `الفصل ${chapterNumber}`,
    arcName: project.seasonArcs?.[0]?.name || "القوس الأول",
    status: "planning",
    standardSize: project.chapters[0]?.standardSize || "webtoon-800x1280",
    plan: {
      version: 1,
      objective: `تصعيد أحداث الفصل ${chapterNumber} وربطه بالخط الدرامي العام.`,
      arcFunction: `تمهيد وتطوير الفصل ${chapterNumber}`,
      closingHook: "نهاية مفتوحة مشوقة للفصل التالي.",
      allowedReveals: [],
      continuityRequirements: [],
      approvalStatus: "pending",
      updatedAt: new Date().toISOString(),
      scenes: [
        {
          id: `sc-${chapterNumber}-1`,
          title: "المشهد الافتتاحي",
          locationName: firstEnv,
          timeOfDay: "نهار",
          charactersInScene: firstChars,
          conflict: "تأسيس الموقف والتوتر الدرامي.",
          outcomeShift: "تحول الموقف نحو الذروة.",
        },
      ],
    },
    revisions: [],
    activeRevisionId: "",
    panels: [],
    latestSnapshot: null,
    continuityIssues: [],
    editedAfterCanon: false,
  };
}

function ensureChapter(
  project: StudioProject,
  chapterNumber: number,
): { project: StudioProject; chapter: ChapterEntry } {
  const existing = project.chapters.find((c) => c.number === chapterNumber);
  if (existing) return { project, chapter: existing };
  const created = makeChapterShell(project, chapterNumber);
  const nextChapters = [...project.chapters, created].sort((a, b) => a.number - b.number);
  return {
    project: {
      ...project,
      chapters: nextChapters,
      updatedAt: new Date().toISOString(),
    },
    chapter: created,
  };
}

function replaceChapter(project: StudioProject, nextCh: ChapterEntry): StudioProject {
  return {
    ...project,
    chapters: project.chapters.map((c) => (c.id === nextCh.id ? nextCh : c)),
    updatedAt: new Date().toISOString(),
  };
}

function getActiveDraftText(chapter: ChapterEntry): string {
  const rev =
    chapter.revisions.find((r) => r.id === chapter.activeRevisionId) ||
    chapter.revisions[chapter.revisions.length - 1];
  return rev?.text || "";
}

const STAGE3_NO_RAG_NODES = new Set([
  "storyboard_splitter",
  "panel_image_renderer",
  "gemini_web_bridge",
  "bridge_smoke_test",
  "bubble_placement_audit",
  "layer_compositor_bubbles",
]);

export function getUpstreamNodeInputs(
  workflow: WorkflowDefinition,
  nodeId: string,
): Record<string, unknown> {
  const targetNode = workflow.nodes.find((n) => n.id === nodeId);
  const blockRag = Boolean(targetNode && STAGE3_NO_RAG_NODES.has(targetNode.type));
  const incoming = workflow.edges.filter((e) => e.targetNodeId === nodeId);
  if (incoming.length === 0) return {};
  const merged: Record<string, unknown> = {};
  for (const edge of incoming) {
    const src = workflow.nodes.find((n) => n.id === edge.sourceNodeId);
    if (!src || src.lastOutput == null) continue;
    merged[src.title] = src.lastOutput;
    if (typeof src.lastOutput === "object" && !Array.isArray(src.lastOutput)) {
      Object.assign(merged, src.lastOutput as Record<string, unknown>);
    }
  }
  if (blockRag) {
    delete merged.ragSnippets;
    delete merged.hits;
    merged.enableRagForNarrative = false;
  }
  return merged;
}

function doneSteps(steps: WorkflowSubStep[] | undefined, detailMap?: Record<string, string>): WorkflowSubStep[] {
  return (steps || []).map((s) => ({
    ...s,
    status: "done",
    detail: detailMap?.[s.id] ?? s.detail,
  }));
}

class WorkflowApiError extends Error {
  status: number;
  creditExhausted: boolean;
  code?: string;
  constructor(message: string, status = 500, creditExhausted = false, code?: string) {
    super(message);
    this.name = "WorkflowApiError";
    this.status = status;
    this.creditExhausted = creditExhausted;
    this.code = code;
  }
}

class WorkflowHardStopError extends Error {
  updatedProject?: StudioProject;
  statusCode?: number;
  creditExhausted?: boolean;
  constructor(
    message: string,
    updatedProject?: StudioProject,
    statusCode?: number,
    creditExhausted = false,
  ) {
    super(message);
    this.name = "WorkflowHardStopError";
    this.updatedProject = updatedProject;
    this.statusCode = statusCode;
    this.creditExhausted = creditExhausted;
  }
}

async function postJson<T>(url: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  const data = (await res.json().catch(() => ({}))) as T & {
    error?: string;
    creditExhausted?: boolean;
    code?: string;
  };
  if (!res.ok) {
    const isCreditErr =
      Boolean(data.creditExhausted) ||
      res.status === 402 ||
      res.status === 429 ||
      /quota|credit|insufficient|rate\s*limit|رصيد|حصة/i.test(data.error || "");
    throw new WorkflowApiError(
      data.error || `فشل الطلب إلى ${url} (${res.status})`,
      res.status,
      isCreditErr,
      data.code,
    );
  }
  return data;
}

async function verifyProjectImageUrls(
  urls: Array<string | undefined | null>,
  signal?: AbortSignal,
): Promise<Set<string>> {
  const unique = Array.from(
    new Set(
      urls
        .filter((u): u is string => typeof u === "string" && u.trim().length > 0)
        .map((u) => u.trim()),
    ),
  );
  const valid = new Set<string>();
  if (unique.length === 0) return valid;

  const nonSvg = unique.filter((u) => !/^data:image\/svg\+xml/i.test(u));
  if (nonSvg.length === 0) return valid;

  try {
    const res = await postJson<{
      ok?: boolean;
      results?: Record<string, { valid?: boolean; bytes?: number; reason?: string }>;
    }>("/api/media/verify-batch", { urls: nonSvg }, signal);
    if (res?.results) {
      for (const u of nonSvg) {
        if (res.results[u]?.valid) valid.add(u);
      }
      return valid;
    }
  } catch {
    // Fallback if offline/test mock without verify-batch route
  }
  for (const u of nonSvg) {
    if (
      u.startsWith("/api/media/") ||
      /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]{64,}$/i.test(u) ||
      /^https?:\/\//i.test(u)
    ) {
      valid.add(u);
    }
  }
  return valid;
}

async function alignDraftLandmarksWithProject(params: {
  project: StudioProject;
  chapter: ChapterEntry;
  draftText: string;
  textProviderId: string;
  textModel?: string;
  signal?: AbortSignal;
}): Promise<{ project: StudioProject; alignedSubsCount: number }> {
  let { project, chapter } = params;
  const activeRev =
    chapter.revisions.find((r) => r.id === chapter.activeRevisionId) ||
    chapter.revisions[chapter.revisions.length - 1];
  const draftText = params.draftText || activeRev?.text || "";
  if (!draftText.trim() && chapter.panels.length === 0) {
    return { project, alignedSubsCount: 0 };
  }
  if (project.environments.length === 0) {
    return { project, alignedSubsCount: 0 };
  }

  let addedOrUpdatedSubs = 0;
  try {
    const res = await postJson<{
      environmentUpdates?: Array<{
        environmentId: string;
        matchedStateNoteAr?: string;
        lightingDefault?: string;
        weatherAndTime?: string;
        englishLandmarks?: string;
        englishDesc?: string;
      }>;
      detailSubLandmarks?: Array<{
        environmentId: string;
        nameAr: string;
        descriptionAr: string;
        englishDesc: string;
        matchingPanelOrderIndices?: number[];
      }>;
    }>(
      "/api/studio/align-draft-landmarks",
      {
        chapterNumber: chapter.number,
        chapterTitle: chapter.title,
        chapterPlan: chapter.plan,
        draftText,
        structuredBeats: activeRev?.structuredBeats,
        panels: chapter.panels,
        environments: project.environments,
        providerId: params.textProviderId,
        modelOverride: params.textModel,
      },
      params.signal,
    );

    const envUpdateMap = new Map(
      (res.environmentUpdates || []).map((u) => [u.environmentId, u]),
    );
    const panelToSubId = new Map<number, string>();
    const newSubsByEnv = new Map<string, SubLandmarkRef[]>();

    for (const sl of res.detailSubLandmarks || []) {
      if (!sl.environmentId || !sl.nameAr?.trim()) continue;
      const cleanName = sl.nameAr.trim();
      const subId = `sublm-${sl.environmentId}-${cleanName.replace(/\s+/g, "-").slice(0, 26)}`;
      const cleanEng = toPureEnglishVisualText(
        sl.englishDesc,
        `Isolated architectural detail study of ${toPureEnglishVisualText(sl.descriptionAr || cleanName, "scene fixture")}, ZERO people, ZERO text`,
      );
      const item: SubLandmarkRef = {
        id: subId,
        name: cleanName,
        descriptionAr: sl.descriptionAr?.trim() || cleanName,
        descriptionEn: cleanEng,
        englishDesc: cleanEng,
        parentEnvironmentId: sl.environmentId,
        referenceUrl: null,
        locked: true,
        isDetailRef: true,
        chapterNumbers: [chapter.number],
      };
      const arr = newSubsByEnv.get(sl.environmentId) || [];
      arr.push(item);
      newSubsByEnv.set(sl.environmentId, arr);
      addedOrUpdatedSubs += 1;
      for (const orderIdx of sl.matchingPanelOrderIndices || []) {
        if (!panelToSubId.has(Number(orderIdx))) {
          panelToSubId.set(Number(orderIdx), subId);
        }
      }
    }

    if (envUpdateMap.size > 0 || newSubsByEnv.size > 0) {
      project = {
        ...project,
        environments: project.environments.map((env) => {
          const upd = envUpdateMap.get(env.id);
          const incomingSubs = newSubsByEnv.get(env.id) || [];
          let nextSubs = [...(env.subLandmarks || [])];
          for (const inc of incomingSubs) {
            const idx = nextSubs.findIndex(
              (s) => s.id === inc.id || s.name.trim() === inc.name.trim(),
            );
            if (idx >= 0) {
              const existing = nextSubs[idx];
              nextSubs[idx] = {
                ...existing,
                englishDesc: inc.englishDesc || existing.englishDesc,
                descriptionEn: inc.englishDesc || existing.descriptionEn,
                descriptionAr: inc.descriptionAr || existing.descriptionAr,
                isDetailRef: true,
                chapterNumbers: Array.from(
                  new Set([...(existing.chapterNumbers || []), chapter.number]),
                ),
              };
            } else {
              nextSubs.push(inc);
            }
          }
          return {
            ...env,
            lightingDefault: upd?.lightingDefault?.trim() || env.lightingDefault,
            weatherAndTime: upd?.weatherAndTime?.trim() || env.weatherAndTime,
            englishLandmarks: upd?.englishLandmarks
              ? toPureEnglishVisualText(upd.englishLandmarks, env.englishLandmarks || "")
              : env.englishLandmarks,
            englishDesc: upd?.englishDesc
              ? toPureEnglishVisualText(upd.englishDesc, env.englishDesc || "")
              : env.englishDesc,
            stateChanges: upd?.matchedStateNoteAr?.trim()
              ? `${env.stateChanges ? `${env.stateChanges} | ` : ""}ف${chapter.number}: ${upd.matchedStateNoteAr.trim()}`
              : env.stateChanges,
            subLandmarks: nextSubs,
          };
        }),
      };
    }

    if (panelToSubId.size > 0 && chapter.panels.length > 0) {
      const nextPanels = chapter.panels.map((pan) => {
        if (pan.subLandmarkId) return pan;
        const matchedSubId = panelToSubId.get(pan.orderIndex);
        return matchedSubId ? { ...pan, subLandmarkId: matchedSubId } : pan;
      });
      chapter = { ...chapter, panels: nextPanels };
      project = replaceChapter(project, chapter);
    }
  } catch (err) {
    if (err instanceof WorkflowApiError && err.creditExhausted) {
      throw new WorkflowHardStopError(
        `توقف مسار العمل فوراً (نفاد الرصيد/الحصة ${err.status}) أثناء مطابقة معالم المسودة: ${err.message}`,
        project,
        err.status,
        true,
      );
    }
    // Non-quota errors safely fall back to local pattern extraction below
  }

  // Always ensure deterministic regex sub-landmarks are also registered and bound to panels
  const localMissing = detectMissingSubLandmarksForChapter(project, chapter);
  if (localMissing.length > 0) {
    project = {
      ...project,
      environments: project.environments.map((env) => {
        const forEnv = localMissing.filter((m) => m.envId === env.id);
        if (forEnv.length === 0) return env;
        const nextSubs = [...(env.subLandmarks || [])];
        for (const m of forEnv) {
          if (!nextSubs.some((s) => s.id === m.subLandmark.id || s.name === m.subLandmark.name)) {
            nextSubs.push(m.subLandmark);
            addedOrUpdatedSubs += 1;
          }
        }
        return { ...env, subLandmarks: nextSubs };
      }),
    };
  }

  return { project, alignedSubsCount: addedOrUpdatedSubs };
}

async function generateAndVerifyCharacterRef(params: {
  project: StudioProject;
  char: StudioProject["characters"][number];
  chapterNumber: number;
  resolvedAdapter: ReturnType<typeof resolveImageAdapter>;
  imageModel?: string;
  guardrails: ReturnType<typeof resolveGuardrails>;
  signal?: AbortSignal;
}): Promise<StudioProject> {
  const { project, char, chapterNumber, resolvedAdapter, imageModel, guardrails, signal } = params;
  const sheet = compileCharacterSheetPrompt(project, char, chapterNumber);
  try {
    const imgRes = await postJson<{
      imageUrl?: string;
      verifiedBinarySaved?: boolean;
      verifiedBytes?: number;
    }>(
      "/api/providers/image-preview",
      {
        adapter: resolvedAdapter,
        modelOverride: imageModel,
        prompt: sheet.prompt,
        compactPrompt: sheet.compactPrompt,
        negativePrompt: sheet.negativePrompt,
        size: sheet.size,
        aspectRatio: sheet.aspectRatio,
        guardrails,
        persistTarget: {
          projectId: project.id,
          kind: "character-portrait",
          entityId: char.id,
          sheetLayout: sheet.layout,
        },
      },
      signal,
    );
    const binaryValid =
      Boolean(imgRes.imageUrl) &&
      imgRes.verifiedBinarySaved !== false &&
      (imgRes.verifiedBytes == null || imgRes.verifiedBytes > 0);
    if (!binaryValid) {
      throw new WorkflowHardStopError(
        `فشل التحقق الفعلي من حفظ مرجع الشخصية «${char.canonicalName}» — توقف مسار العمل لحماية الجودة.`,
        project,
        502,
        false,
      );
    }
    return {
      ...project,
      characters: project.characters.map((c) =>
        c.id === char.id ? { ...c, portraitUrl: imgRes.imageUrl!, sheetLayout: sheet.layout } : c,
      ),
    };
  } catch (err) {
    if (err instanceof WorkflowHardStopError) throw err;
    const apiErr = err instanceof WorkflowApiError ? err : null;
    const msg = err instanceof Error ? err.message : "فشل توليد مرجع الشخصية.";
    throw new WorkflowHardStopError(
      apiErr?.creditExhausted
        ? `توقف مسار العمل فوراً (نفاد الرصيد/الحصة ${apiErr.status}) أثناء توليد مرجع «${char.canonicalName}»: ${msg}`
        : `توقف مسار العمل عند فشل مرجع «${char.canonicalName}»: ${msg}`,
      project,
      apiErr?.status,
      apiErr?.creditExhausted,
    );
  }
}

async function generateAndVerifyEnvironmentRef(params: {
  project: StudioProject;
  env: StudioProject["environments"][number];
  resolvedAdapter: ReturnType<typeof resolveImageAdapter>;
  imageModel?: string;
  guardrails: ReturnType<typeof resolveGuardrails>;
  signal?: AbortSignal;
}): Promise<{ project: StudioProject; splitAdded: number }> {
  const { project, env, resolvedAdapter, imageModel, guardrails, signal } = params;
  const envSheet = compileEnvironmentSheetPrompt(project, env);
  try {
    const imgRes = await postJson<{
      imageUrl?: string;
      verifiedBinarySaved?: boolean;
      verifiedBytes?: number;
    }>(
      "/api/providers/image-preview",
      {
        adapter: resolvedAdapter,
        modelOverride: imageModel,
        prompt: envSheet.prompt,
        compactPrompt: envSheet.compactPrompt,
        negativePrompt: envSheet.negativePrompt,
        size: envSheet.size,
        aspectRatio: envSheet.aspectRatio,
        guardrails,
        persistTarget: {
          projectId: project.id,
          kind: "environment-ref",
          entityId: env.id,
        },
      },
      signal,
    );
    const binaryValid =
      Boolean(imgRes.imageUrl) &&
      imgRes.verifiedBinarySaved !== false &&
      (imgRes.verifiedBytes == null || imgRes.verifiedBytes > 0);
    if (!binaryValid) {
      throw new WorkflowHardStopError(
        `فشل التحقق الفعلي من حفظ مرجع الموقع «${env.name}» — توقف مسار العمل.`,
        project,
        502,
        false,
      );
    }
    let nextAngles = env.referenceAngles;
    let splitAdded = 0;
    if (env.sheetMode === "multi-angle-sheet") {
      try {
        const splitRes = await postJson<{
          angles?: { establishing: string; reverse: string; depth: string; splitAt: string };
        }>(
          "/api/environments/split-angles",
          {
            referenceUrl: imgRes.imageUrl,
            projectId: project.id,
            environmentId: env.id,
          },
          signal,
        );
        if (splitRes.angles) {
          nextAngles = splitRes.angles;
          splitAdded = 1;
        }
      } catch {
        // Non-fatal split crop
      }
    }
    return {
      project: {
        ...project,
        environments: project.environments.map((e) =>
          e.id === env.id
            ? { ...e, referenceUrl: imgRes.imageUrl!, referenceAngles: nextAngles }
            : e,
        ),
      },
      splitAdded,
    };
  } catch (err) {
    if (err instanceof WorkflowHardStopError) throw err;
    const apiErr = err instanceof WorkflowApiError ? err : null;
    const msg = err instanceof Error ? err.message : "فشل توليد مرجع الموقع.";
    throw new WorkflowHardStopError(
      apiErr?.creditExhausted
        ? `توقف مسار العمل فوراً (نفاد الرصيد/الحصة ${apiErr.status}) أثناء توليد مرجع «${env.name}»: ${msg}`
        : `توقف مسار العمل عند فشل مرجع الموقع «${env.name}»: ${msg}`,
      project,
      apiErr?.status,
      apiErr?.creditExhausted,
    );
  }
}

async function generateAndVerifySubLandmarkRef(params: {
  project: StudioProject;
  env: StudioProject["environments"][number];
  subLandmark: SubLandmarkRef;
  resolvedAdapter: ReturnType<typeof resolveImageAdapter>;
  imageModel?: string;
  guardrails: ReturnType<typeof resolveGuardrails>;
  signal?: AbortSignal;
}): Promise<StudioProject> {
  const { project, env, subLandmark, resolvedAdapter, imageModel, guardrails, signal } = params;
  const cleanSubDesc = toPureEnglishVisualText(
    subLandmark.englishDesc || subLandmark.descriptionAr || subLandmark.name,
    "Architectural detail study of key scene fixture",
  );
  const cleanParentDesc = toPureEnglishVisualText(
    env.englishDesc || env.englishLandmarks || env.name,
    "dark-fantasy anime interior",
  );
  const subPrompt = `${cleanSubDesc}. Architectural detail study matching ${cleanParentDesc}, crisp manhwa cel-shaded ink linework, 2-tone cel shading, clean empty architecture, ZERO people, ZERO text, ZERO letters or signs.`;

  try {
    const imgRes = await postJson<{
      imageUrl?: string;
      verifiedBinarySaved?: boolean;
      verifiedBytes?: number;
    }>(
      "/api/providers/image-preview",
      {
        adapter: resolvedAdapter,
        modelOverride: imageModel,
        prompt: subPrompt,
        compactPrompt: subPrompt,
        negativePrompt:
          "people, person, character, silhouette of person, readable text, letters, gibberish, watermark, speech bubbles",
        size: "1536x1024",
        aspectRatio: "16:9",
        environmentReference: env.referenceUrl
          ? { id: env.id, name: env.name, url: env.referenceAngles?.establishing || env.referenceUrl }
          : null,
        guardrails,
        persistTarget: {
          projectId: project.id,
          kind: "sub-landmark-ref",
          entityId: env.id,
          subLandmarkId: subLandmark.id,
          subLandmarkMeta: {
            name: subLandmark.name,
            descriptionAr: subLandmark.descriptionAr,
            englishDesc: cleanSubDesc,
            isDetailRef: true,
          },
        },
      },
      signal,
    );
    if (
      !imgRes.imageUrl ||
      imgRes.verifiedBinarySaved === false ||
      (imgRes.verifiedBytes != null && imgRes.verifiedBytes <= 0)
    ) {
      throw new WorkflowHardStopError(
        `فشل التحقق الفعلي من حفظ المعلم الفرعي «${subLandmark.name}» — توقف مسار العمل.`,
        project,
        502,
        false,
      );
    }
    const lockedSub: SubLandmarkRef = {
      ...subLandmark,
      englishDesc: cleanSubDesc,
      descriptionEn: cleanSubDesc,
      referenceUrl: imgRes.imageUrl,
      locked: true,
      isDetailRef: true,
    };
    return {
      ...project,
      environments: project.environments.map((e) => {
        if (e.id !== env.id) return e;
        const prevSubs = e.subLandmarks || [];
        const exists = prevSubs.some((s) => s.id === lockedSub.id || s.name === lockedSub.name);
        return {
          ...e,
          subLandmarks: exists
            ? prevSubs.map((s) => (s.id === lockedSub.id || s.name === lockedSub.name ? lockedSub : s))
            : [...prevSubs, lockedSub],
        };
      }),
    };
  } catch (err) {
    if (err instanceof WorkflowHardStopError) throw err;
    const apiErr = err instanceof WorkflowApiError ? err : null;
    const msg = err instanceof Error ? err.message : "فشل توليد المعلم الفرعي.";
    throw new WorkflowHardStopError(
      apiErr?.creditExhausted
        ? `توقف مسار العمل فوراً (نفاد الرصيد/الحصة ${apiErr.status}) أثناء توليد المعلم الفرعي «${subLandmark.name}»: ${msg}`
        : `توقف مسار العمل عند فشل المعلم الفرعي «${subLandmark.name}»: ${msg}`,
      project,
      apiErr?.status,
      apiErr?.creditExhausted,
    );
  }
}

function collectAndBindChapterPropCards(
  projectInput: StudioProject,
  chapterInput: ChapterEntry,
): { project: StudioProject; chapter: ChapterEntry; usedPropIds: string[] } {
  let cards = [...(projectInput.propCards || [])];
  const existingByName = new Map(cards.map((c) => [c.name.trim().toLowerCase(), c]));
  const starterByName = new Map(STARTER_PROP_CARDS.map((c) => [c.name.trim().toLowerCase(), c]));
  const usedIds = new Set<string>();

  const registerPropByName = (rawName: string): string | null => {
    const cleanName = rawName.trim();
    if (!cleanName || cleanName.length < 2) return null;
    const key = cleanName.toLowerCase();
    const existing = existingByName.get(key) || cards.find((c) => cleanName.includes(c.name) || c.name.includes(cleanName));
    if (existing) {
      usedIds.add(existing.id);
      return existing.id;
    }
    const starter = starterByName.get(key) || STARTER_PROP_CARDS.find((s) => cleanName.includes(s.name) || s.name.includes(cleanName));
    if (starter) {
      const card = { ...starter, useRefInCloseUp: true };
      cards = [card, ...cards];
      existingByName.set(card.name.trim().toLowerCase(), card);
      usedIds.add(card.id);
      return card.id;
    }
    const enCue = toPureEnglishVisualText(cleanName, "");
    if (!enCue) return null;
    const created = {
      id: `prop-auto-${cleanName.replace(/[^a-zA-Z0-9\u0600-\u06FF]+/g, "-").slice(0, 28)}-${cards.length + 1}`,
      name: cleanName,
      canonicalDescAr: cleanName,
      canonicalDescEn: enCue,
      defaultGrasp: inferGraspForText(cleanName),
      useRefInCloseUp: true,
    };
    cards = [created, ...cards];
    existingByName.set(key, created);
    usedIds.add(created.id);
    return created.id;
  };

  for (const sc of chapterInput.plan?.scenes || []) {
    for (const reqProp of sc.requiredProps || []) {
      registerPropByName(String(reqProp || ""));
    }
  }

  const nextPanels = (chapterInput.panels || []).map((pan) => {
    const textBlob = `${pan.action || ""} ${pan.handAndPropAction || ""} ${pan.englishVisualPrompt || ""}`.toLowerCase();
    if (pan.activePropId) {
      const byId = cards.find((c) => c.id === pan.activePropId);
      if (byId) {
        usedIds.add(byId.id);
        return pan;
      }
    }
    for (const card of cards) {
      if (textBlob.includes(card.name.toLowerCase())) {
        usedIds.add(card.id);
        return { ...pan, activePropId: card.id };
      }
    }
    for (const starter of STARTER_PROP_CARDS) {
      if (textBlob.includes(starter.name.toLowerCase())) {
        const regId = registerPropByName(starter.name);
        if (regId) return { ...pan, activePropId: regId };
      }
    }
    return pan;
  });

  const updatedChapter = { ...chapterInput, panels: nextPanels };
  const updatedProject = replaceChapter(
    { ...projectInput, propCards: cards },
    updatedChapter,
  );
  return {
    project: updatedProject,
    chapter: updatedChapter,
    usedPropIds: Array.from(usedIds),
  };
}

async function generateAndVerifyPropHeroRef(params: {
  project: StudioProject;
  prop: NonNullable<StudioProject["propCards"]>[number];
  resolvedAdapter: ReturnType<typeof resolveImageAdapter>;
  imageModel?: string;
  guardrails: ReturnType<typeof resolveGuardrails>;
  signal?: AbortSignal;
}): Promise<StudioProject> {
  const { project, prop, resolvedAdapter, imageModel, guardrails, signal } = params;
  const cueEn = toPureEnglishVisualText(
    prop.canonicalDescEn || prop.canonicalDescAr || prop.name,
    "detailed key story prop object",
  );
  const propPrompt = `clean isolated object prop reference sheet on plain pure solid #FFFFFF white background, manhwa crisp tapered ink lineweight and 2-step cel shading, ${cueEn}, centered single item, clear material texture, zero hands, zero people, zero text`;

  try {
    const imgRes = await postJson<{
      imageUrl?: string;
      verifiedBinarySaved?: boolean;
      verifiedBytes?: number;
    }>(
      "/api/providers/image-preview",
      {
        adapter: resolvedAdapter,
        modelOverride: imageModel,
        prompt: propPrompt,
        compactPrompt: propPrompt,
        negativePrompt:
          "hands, fingers, person, character, text, watermark, cluttered background, multiple duplicate objects",
        size: "1024x1024",
        aspectRatio: "1:1",
        strictReferenceLock: false,
        guardrails,
        persistTarget: {
          projectId: project.id,
          kind: "prop-hero",
          entityId: prop.id,
        },
      },
      signal,
    );
    const binaryValid =
      Boolean(imgRes.imageUrl) &&
      imgRes.verifiedBinarySaved !== false &&
      (imgRes.verifiedBytes == null || imgRes.verifiedBytes > 0);
    if (!binaryValid) {
      throw new WorkflowHardStopError(
        `فشل التحقق الفعلي من حفظ مرجع المقتنى «${prop.name}» — توقف مسار العمل.`,
        project,
        502,
        false,
      );
    }
    return {
      ...project,
      propCards: (project.propCards || []).map((pr) =>
        pr.id === prop.id ? { ...pr, heroImageUrl: imgRes.imageUrl!, useRefInCloseUp: true } : pr,
      ),
    };
  } catch (err) {
    if (err instanceof WorkflowHardStopError) throw err;
    const apiErr = err instanceof WorkflowApiError ? err : null;
    const msg = err instanceof Error ? err.message : "فشل توليد مرجع المقتنى.";
    throw new WorkflowHardStopError(
      apiErr?.creditExhausted
        ? `توقف مسار العمل فوراً (نفاد الرصيد/الحصة ${apiErr.status}) أثناء توليد مقتنى «${prop.name}»: ${msg}`
        : `توقف مسار العمل عند فشل مقتنى «${prop.name}»: ${msg}`,
      project,
      apiErr?.status,
      apiErr?.creditExhausted,
    );
  }
}

export async function executeSingleWorkflowNode(params: {
  node: WorkflowNode;
  project: StudioProject;
  upstreamInput: Record<string, unknown>;
  chapterNumberOverride?: number;
  signal?: AbortSignal;
}): Promise<NodeExecutionOutcome> {
  const startedAt = Date.now();
  const { node, upstreamInput, signal, chapterNumberOverride } = params;
  let project = params.project;
  const p = node.parameters || {};
  const chapterNumber = Math.max(
    1,
    Number(
      chapterNumberOverride ??
        upstreamInput.chapterNumber ??
        p.chapterNumber ??
        project.chapters[0]?.number ??
        1,
    ),
  );
  const textProviderId = project.selectedTextProviderId || "gemini-server";
  const textModel = project.selectedTextModel || undefined;
  const imageProviderId = project.selectedImageProviderId || "gemini-image";
  const imageModel = project.selectedImageModel || undefined;

  switch (node.type) {
    case "manual_trigger": {
      const targetPanelCount = Math.min(30, Math.max(4, Number(p.targetPanelCount) || 13));
      const goalHint = String(p.goalHint || "").trim();
      const enableRag = p.enableRagForNarrative !== false;
      const ensured = ensureChapter(project, chapterNumber);
      project = {
        ...ensured.project,
        enableRagForNarrative: enableRag,
      };
      return {
        output: {
          projectId: project.id,
          projectTitle: project.title,
          chapterNumber,
          chapterTitle: ensured.chapter.title,
          targetPanelCount,
          goalHint,
          enableRagForNarrative: enableRag,
          charactersCount: project.characters.length,
          environmentsCount: project.environments.length,
        },
        updatedProject: project,
        activeOutputPort: "main",
        status: "done",
        subSteps: doneSteps(node.subSteps, {
          "load-proj": `المشروع: ${project.title}`,
          "bind-ch": `الفصل ${chapterNumber} (${targetPanelCount} لوحة)`,
        }),
        itemCount: 1,
        durationMs: Date.now() - startedAt,
      };
    }

    case "batch_trigger": {
      const batchMode = p.batchMode === "from-chapter" ? "from-chapter" : "append-next";
      const count = Math.min(12, Math.max(1, Number(p.chapterCount) || 3));
      const maxExisting = project.chapters.reduce((m, c) => Math.max(m, c.number), 0);
      const startNum =
        batchMode === "append-next"
          ? Math.max(1, maxExisting + 1)
          : Math.max(1, Number(p.startChapter) || 1);
      const chapterNumbers: number[] = [];
      for (let i = 0; i < count; i++) {
        const num = startNum + i;
        chapterNumbers.push(num);
        const ensured = ensureChapter(project, num);
        project = ensured.project;
      }
      return {
        output: {
          batchMode,
          chapterNumber: chapterNumbers[0],
          chapterNumbers,
          targetPanelCount: Math.min(30, Math.max(4, Number(p.targetPanelCount) || 13)),
        },
        updatedProject: project,
        activeOutputPort: "main",
        status: "done",
        subSteps: doneSteps(node.subSteps, {
          "queue-build": `فصول الدفعة: ${chapterNumbers.join("، ")}`,
          causality: "جاهز للتسلسل",
        }),
        itemCount: chapterNumbers.length,
        durationMs: Date.now() - startedAt,
      };
    }

    case "telegram_trigger": {
      const res = await fetch("/api/telegram/bot-info", { signal });
      const data = (await res.json().catch(() => ({}))) as {
        telegram?: {
          configured?: boolean;
          allowedChatsCount?: number;
          webhookUrl?: string;
          bot?: { username?: string } | null;
          error?: string;
        };
      };
      const tg = data.telegram;
      return {
        output: {
          configured: Boolean(tg?.configured),
          botUsername: tg?.bot?.username || "غير مهيأ",
          allowedChatsCount: tg?.allowedChatsCount || 0,
          webhookUrl: tg?.webhookUrl || "",
          chapterNumber,
          error: tg?.error,
        },
        updatedProject: project,
        activeOutputPort: "main",
        status: tg?.configured ? "done" : "warning",
        subSteps: doneSteps(node.subSteps, {
          "tg-health": tg?.configured ? `متصل (@${tg.bot?.username || "bot"})` : "البوت غير مضبوط في الأسرار",
          "tg-auth": `دردشات مصرحة: ${tg?.allowedChatsCount ?? 0}`,
        }),
        itemCount: 1,
        durationMs: Date.now() - startedAt,
      };
    }

    case "idea_season_planner": {
      const discoveryMode = p.discoveryMode === "overwrite" ? "overwrite" : "fill-empty";
      const overwriteDiscovery = discoveryMode === "overwrite";
      const preserveExistingArcs = p.preserveExistingArcs !== false;
      const syncWorldTwistToFacts = p.syncWorldTwistToFacts !== false;
      const regenerateSynopsis = Boolean(p.regenerateSynopsis);

      const prevGoal = project.discovery.protagonistGoalAndFlaw?.trim() || "";
      const prevTwist = project.discovery.worldTwist?.trim() || "";
      const hasExistingArcs = (project.seasonArcs?.length || 0) > 0;
      const needsDiscoveryFill = overwriteDiscovery || !prevGoal || !prevTwist;

      const syncWorldTwistFact = (proj: StudioProject, twistText: string): { proj: StudioProject; synced: boolean } => {
        const cleanTwist = twistText.trim();
        if (!syncWorldTwistToFacts || !cleanTwist) return { proj, synced: false };
        const norm = (s: string) => s.toLowerCase().replace(/[\s،,.;:!؟«»"']+/g, " ").trim();
        const target = norm(cleanTwist);
        const existingFacts = proj.worldFacts || [];
        const existingIdx = existingFacts.findIndex(
          (f) => f.category === "قانون العالم" && (f.sourceNote || "").includes("بطاقة الاكتشاف"),
        );
        if (existingIdx >= 0) {
          if (norm(existingFacts[existingIdx].fact) === target) return { proj, synced: false };
          const updatedFacts = existingFacts.map((f, idx) =>
            idx === existingIdx ? { ...f, fact: cleanTwist, status: "locked" as const } : f,
          );
          return { proj: { ...proj, worldFacts: updatedFacts }, synced: true };
        }
        const alreadyExists = existingFacts.some((f) => norm(f.fact) === target);
        if (alreadyExists) return { proj, synced: false };
        const newFact = {
          id: `wf-discovery-${Date.now().toString(36)}`,
          category: "قانون العالم",
          fact: cleanTwist,
          validFromChapter: 1,
          validToChapter: null,
          status: "locked" as const,
          sourceNote: "من بطاقة الاكتشاف (مخطط الفكرة والمواسم)",
        };
        return { proj: { ...proj, worldFacts: [newFact, ...existingFacts] }, synced: true };
      };

      // Fast path: keep existing season arcs and only fill/refresh the 2 core discovery fields
      if (preserveExistingArcs && !regenerateSynopsis && hasExistingArcs) {
        let nextGoal = prevGoal;
        let nextTwist = prevTwist;
        let usedAiFill = false;
        let rationale = "";

        if (needsDiscoveryFill) {
          const fillRes = await postJson<{
            data?: {
              protagonistGoalAndFlaw?: string;
              worldTwist?: string;
              rationale?: string;
            };
          }>(
            "/api/studio/autofill-discovery-core",
            {
              title: project.title,
              discovery: project.discovery,
              synopsis: project.synopsis,
              outline: project.outline,
              seasonArcs: project.seasonArcs,
              characters: project.characters,
              overwriteDiscovery,
              providerId: textProviderId,
              modelOverride: textModel,
              guardrails: resolveGuardrails(project),
            },
            signal,
          );
          usedAiFill = true;
          const aiGoal = String(fillRes.data?.protagonistGoalAndFlaw || "").trim();
          const aiTwist = String(fillRes.data?.worldTwist || "").trim();
          rationale = String(fillRes.data?.rationale || "").trim();
          if (overwriteDiscovery || !nextGoal) nextGoal = aiGoal || nextGoal;
          if (overwriteDiscovery || !nextTwist) nextTwist = aiTwist || nextTwist;
        }

        const filledLabels: string[] = [];
        if (nextGoal && (overwriteDiscovery ? usedAiFill : !prevGoal)) filledLabels.push("هدف البطل ونقطة ضعفه");
        if (nextTwist && (overwriteDiscovery ? usedAiFill : !prevTwist)) filledLabels.push("القانون المميز أو سمة العالم");

        project = {
          ...project,
          discovery: {
            ...project.discovery,
            protagonistGoalAndFlaw: nextGoal,
            worldTwist: nextTwist,
          },
          updatedAt: new Date().toISOString(),
        };
        const syncedResult = syncWorldTwistFact(project, nextTwist);
        project = syncedResult.proj;

        return {
          output: {
            protagonistGoalAndFlaw: nextGoal,
            worldTwist: nextTwist,
            discoveryAutoFilled: filledLabels,
            discoveryModeUsed: usedAiFill ? (overwriteDiscovery ? "overwrite" : "fill-empty") : "kept-existing",
            worldFactSynced: syncedResult.synced,
            rationale,
            logline: project.synopsis.logline,
            arcsCount: project.seasonArcs?.length || 0,
            outlineCount: project.outline.length,
            seasonArcs: project.seasonArcs || [],
          },
          updatedProject: project,
          activeOutputPort: "main",
          status: "done",
          subSteps: doneSteps(node.subSteps, {
            "discovery-core": filledLabels.length
              ? `تم تعبئة: ${filledLabels.join(" + ")}`
              : "الحقلان مكتملان مسبقاً",
            brief: "تم الحفاظ على الملخص الحالي",
            seasons: `الإبقاء على ${project.seasonArcs?.length || 0} أقواس حالية`,
            market: syncedResult.synced ? "تمت مزامنة قانون العالم مع Canon" : `${project.marketPlan?.season1Chapters || 24} فصل للموسم الأول`,
          }),
          itemCount: filledLabels.length || project.seasonArcs?.length || 1,
          durationMs: Date.now() - startedAt,
        };
      }

      const raw = await postJson<{
        data?: {
          suggestedTitle?: string;
          protagonistGoalAndFlaw?: string;
          worldTwist?: string;
          logline?: string;
          premise?: string;
          dramaticPromise?: string;
          emotionalCore?: string;
          distinctivePoints?: string[];
          openQuestions?: string[];
          endingNote?: string;
          outline?: StudioProject["outline"];
          arcs?: StudioProject["seasonArcs"];
          seasonArcs?: StudioProject["seasonArcs"];
          marketPlan?: StudioProject["marketPlan"];
          styleProfile?: StudioProject["styleProfile"];
        };
        synopsis?: StudioProject["synopsis"];
        outline?: StudioProject["outline"];
        seasonArcs?: StudioProject["seasonArcs"];
        marketPlan?: StudioProject["marketPlan"];
      }>(
        "/api/studio/plan-idea-and-seasons",
        {
          title: project.title,
          discovery: project.discovery,
          requestedSeasons: Number(p.requestedSeasons) || undefined,
          requestedSeason1Chapters: Number(p.requestedSeason1Chapters) || undefined,
          storyRuleFocus: String(p.storyRuleFocus || "").trim(),
          plannerPrompts: project.plannerPrompts,
          overwriteDiscovery,
          providerId: textProviderId,
          modelOverride: textModel,
          guardrails: resolveGuardrails(project),
        },
        signal,
      );
      const d = raw.data;
      const nextArcs = Array.isArray(d?.arcs)
        ? d.arcs
        : Array.isArray(d?.seasonArcs)
          ? d.seasonArcs
          : Array.isArray(raw.seasonArcs)
            ? raw.seasonArcs
            : project.seasonArcs;
      const nextOutline = Array.isArray(d?.outline) && d.outline.length > 0
        ? d.outline.map((b, i) => ({
            id: b.id || `beat-${Date.now()}-${i}`,
            stageLabel: b.stageLabel,
            summary: b.summary,
            turningPoint: b.turningPoint,
            status: b.status || ("pending" as const),
          }))
        : Array.isArray(raw.outline) && raw.outline.length > 0
          ? raw.outline
          : project.outline;
      const nextSynopsis = d?.logline || d?.premise
        ? {
            logline: d.logline || project.synopsis.logline,
            premise: d.premise || project.synopsis.premise,
            dramaticPromise: d.dramaticPromise || project.synopsis.dramaticPromise,
            emotionalCore: d.emotionalCore || project.synopsis.emotionalCore,
            distinctivePoints: Array.isArray(d.distinctivePoints) ? d.distinctivePoints : project.synopsis.distinctivePoints,
            openQuestions: Array.isArray(d.openQuestions) ? d.openQuestions : project.synopsis.openQuestions,
            endingNote: d.endingNote || project.synopsis.endingNote,
            status: "pending" as const,
          }
        : raw.synopsis || project.synopsis;
      const aiGoal = String(d?.protagonistGoalAndFlaw || "").trim();
      const aiTwist = String(d?.worldTwist || "").trim();
      const nextGoal = overwriteDiscovery || !prevGoal ? aiGoal || prevGoal : prevGoal;
      const nextTwist = overwriteDiscovery || !prevTwist ? aiTwist || prevTwist : prevTwist;
      const filledLabels: string[] = [];
      if (aiGoal && (overwriteDiscovery || !prevGoal)) filledLabels.push("هدف البطل ونقطة ضعفه");
      if (aiTwist && (overwriteDiscovery || !prevTwist)) filledLabels.push("القانون المميز أو سمة العالم");

      const nextDiscovery = {
        ...project.discovery,
        protagonistGoalAndFlaw: nextGoal,
        worldTwist: nextTwist,
      };
      project = {
        ...project,
        discovery: nextDiscovery,
        synopsis: nextSynopsis,
        outline: nextOutline,
        seasonArcs: nextArcs,
        marketPlan: d?.marketPlan || raw.marketPlan || project.marketPlan,
        styleProfile: d?.styleProfile
          ? { ...project.styleProfile, ...d.styleProfile, locked: true }
          : project.styleProfile,
        updatedAt: new Date().toISOString(),
      };
      const syncedResult = syncWorldTwistFact(project, nextTwist);
      project = syncedResult.proj;

      return {
        output: {
          protagonistGoalAndFlaw: nextGoal,
          worldTwist: nextTwist,
          discoveryAutoFilled: filledLabels,
          discoveryModeUsed: discoveryMode,
          worldFactSynced: syncedResult.synced,
          logline: project.synopsis.logline,
          arcsCount: project.seasonArcs?.length || 0,
          outlineCount: project.outline.length,
          seasonArcs: project.seasonArcs || [],
        },
        updatedProject: project,
        activeOutputPort: "main",
        status: "done",
        subSteps: doneSteps(node.subSteps, {
          "discovery-core": filledLabels.length
            ? `تم تعبئة: ${filledLabels.join(" + ")}`
            : "تم الحفاظ على القيم الحالية",
          brief: "تم تحديث الفرضية والملخص",
          seasons: `${project.seasonArcs?.length || 0} أقواس موسمية`,
          market: `${project.marketPlan?.season1Chapters || 24} فصل للموسم الأول${syncedResult.synced ? " · تمت مزامنة Canon" : ""}`,
        }),
        itemCount: project.seasonArcs?.length || 1,
        durationMs: Date.now() - startedAt,
      };
    }

    case "rag_search": {
      const ensured = ensureChapter(project, chapterNumber);
      project = ensured.project;
      const autoQuery =
        String(p.query || "").trim() ||
        String(upstreamInput.goalHint || "").trim() ||
        ensured.chapter.plan?.objective ||
        project.synopsis.logline ||
        project.title;
      const NARRATIVE_ONLY_COLS = new Set(["story", "literature", "series", "action"]);
      const cols = String(p.collections || "story,literature,action")
        .split(",")
        .map((x) => x.trim())
        .filter((c) => NARRATIVE_ONLY_COLS.has(c));
      const effectiveCols = cols.length > 0 ? cols : ["story", "literature", "action"];
      const data = await postJson<{
        results?: { workTitle?: string; collection?: string; excerpt?: string; score?: number }[];
        hits?: { workTitle?: string; collection?: string; text?: string; excerpt?: string; score?: number }[];
      }>(
        "/api/rag/search",
        {
          library: project.knowledgeLibrary || [],
          query: autoQuery,
          collections: effectiveCols,
          topKPerCollection: Number(p.topKPerCollection) || 3,
        },
        signal,
      );
      const hits: { workTitle?: string; collection?: string; text?: string; excerpt?: string; score?: number }[] =
        data.hits || data.results || [];
      const ragSnippets = hits
        .slice(0, 6)
        .map((h) => `[${h.collection || "rag"}] ${h.workTitle || ""}: ${h.excerpt || h.text || ""}`.trim());
      return {
        output: {
          query: autoQuery,
          totalHits: hits.length,
          ragSnippets,
          hits: hits.slice(0, 8),
        },
        updatedProject: project,
        activeOutputPort: "main",
        status: "done",
        subSteps: doneSteps(node.subSteps, {
          "detect-col": `${effectiveCols.join(" · ")} (للسرد فقط)`,
          retrieve: `${hits.length} مقاطع سردية`,
          "overlap-guard": "تم التحقق من عزل الصور ومنع النسخ",
        }),
        itemCount: hits.length,
        durationMs: Date.now() - startedAt,
      };
    }

    case "rag_fusion": {
      const NARRATIVE_ONLY_COLS = new Set(["story", "literature", "series", "action"]);
      const approvedWorks = (project.knowledgeLibrary || []).filter(
        (k) =>
          k.rightsStatus === "approved" &&
          k.assetType !== "image" &&
          NARRATIVE_ONLY_COLS.has(k.collection || ""),
      );
      const maxSources = Math.min(8, Math.max(1, Number(p.maxSources) || 4));
      const textSources = approvedWorks.slice(0, maxSources).map((w) => ({
        id: w.id,
        title: w.title,
        summary: w.attributionNotice || w.title,
        collection: w.collection,
      }));
      if (textSources.length === 0) {
        return {
          output: {
            skipped: true,
            reason: "لا توجد مصادر معرفة معتمدة في المكتبة للدمج بعد.",
          },
          updatedProject: project,
          activeOutputPort: "main",
          status: "warning",
          subSteps: doneSteps(node.subSteps, {
            "collect-src": "0 مصادر معتمدة",
            synthesize: "تم التجاوز لعدم وجود مصادر",
          }),
          itemCount: 0,
          durationMs: Date.now() - startedAt,
        };
      }
      const data = await postJson<{
        title?: string;
        novelRule?: string;
        visualDirective?: string;
        narrativeHook?: string;
        savedWork?: KnowledgeWork;
      }>(
        "/api/knowledge/fuse",
        {
          textSources,
          customGoal: String(p.customGoal || "استخراج قاعدة درامية وسردية لتطوير الحوار وبناء الصراع"),
          providerId: textProviderId,
        },
        signal,
      );
      if (data.savedWork) {
        project = {
          ...project,
          knowledgeLibrary: [data.savedWork, ...(project.knowledgeLibrary || [])],
          updatedAt: new Date().toISOString(),
        };
      }
      return {
        output: {
          title: data.title,
          novelRule: data.novelRule,
          visualDirective: data.visualDirective,
          narrativeHook: data.narrativeHook,
          ragSnippets: [
            ...(Array.isArray(upstreamInput.ragSnippets) ? (upstreamInput.ragSnippets as string[]) : []),
            data.novelRule ? `قاعدة مدمجة: ${data.novelRule}` : "",
          ].filter(Boolean),
        },
        updatedProject: project,
        activeOutputPort: "main",
        status: "done",
        subSteps: doneSteps(node.subSteps, {
          "collect-src": `${textSources.length} مصادر معتمدة`,
          synthesize: data.title || "تم توليد قاعدة جديدة",
        }),
        itemCount: 1,
        durationMs: Date.now() - startedAt,
      };
    }

    case "chapter_planner": {
      const ensured = ensureChapter(project, chapterNumber);
      project = ensured.project;
      const ch = ensured.chapter;
      const targetPanelCount = Math.min(30, Math.max(4, Number(p.targetPanelCount ?? upstreamInput.targetPanelCount ?? 13)));
      const goalHint = String(p.goalHint || upstreamInput.goalHint || ch.plan?.objective || "").trim();
      const prevCh = project.chapters.find((c) => c.number === chapterNumber - 1);
      const baseArcCtx = resolveChapterArcContext(project, ch);
      const arcCtx = {
        ...baseArcCtx,
        protagonistGoalAndFlaw:
          baseArcCtx.protagonistGoalAndFlaw?.trim() ||
          String(upstreamInput.protagonistGoalAndFlaw || "").trim(),
        worldTwist:
          baseArcCtx.worldTwist?.trim() ||
          String(upstreamInput.worldTwist || "").trim(),
      };
      const data = await postJson<{
        plan?: ChapterPlan;
        data?: Partial<ChapterPlan> & {
          objective?: string;
          closingHook?: string;
          arcFunction?: string;
          allowedReveals?: string[];
          continuityRequirements?: string[];
          scenes?: Array<Record<string, unknown>>;
        };
      }>(
        "/api/studio/generate-chapter-plan",
        {
          projectTitle: project.title,
          chapterNumber,
          chapterTitle: ch.title,
          goalHint,
          prevRecap: prevCh ? getActiveDraftText(prevCh).slice(0, 600) : "",
          canonFacts: (project.worldFacts || []).map((f) => f.fact),
          characters: project.characters,
          environments: project.environments,
          avoids: [],
          targetPanelCount,
          arcContext: arcCtx,
          guardrails: resolveGuardrails(project),
          enableRagForNarrative: Boolean(project.enableRagForNarrative),
          providerId: textProviderId,
          modelOverride: textModel,
        },
        signal,
      );

      const rawPlan = (data.plan || data.data || {}) as Partial<ChapterPlan>;
      const rawScenes = Array.isArray(rawPlan.scenes) && rawPlan.scenes.length > 0 ? rawPlan.scenes : [];
      const normalizedScenes = rawScenes.map((sc, idx) => ({
        id: (sc as { id?: string }).id || `sc-${chapterNumber}-${idx + 1}-${Date.now().toString(36)}`,
        title: (sc as { title?: string }).title || `مشهد ${idx + 1}`,
        locationName: (sc as { locationName?: string }).locationName || "موقع غير محدد",
        timeOfDay: (sc as { timeOfDay?: string }).timeOfDay || "ليل",
        clockTime: (sc as { clockTime?: string }).clockTime || "23:54",
        entryTransition: (sc as { entryTransition?: string }).entryTransition || "",
        requiredProps: Array.isArray((sc as { requiredProps?: unknown }).requiredProps)
          ? ((sc as { requiredProps: string[] }).requiredProps)
          : [],
        causalLink: (sc as { causalLink?: string }).causalLink || "",
        charactersInScene: Array.isArray((sc as { charactersInScene?: unknown }).charactersInScene)
          ? ((sc as { charactersInScene: string[] }).charactersInScene)
          : [],
        mentionedOffscreenCharacters: Array.isArray((sc as { mentionedOffscreenCharacters?: unknown }).mentionedOffscreenCharacters)
          ? ((sc as { mentionedOffscreenCharacters: string[] }).mentionedOffscreenCharacters)
          : [],
        conflict: (sc as { conflict?: string }).conflict || "",
        outcomeShift: (sc as { outcomeShift?: string }).outcomeShift || "",
        panelBudget: Number((sc as { panelBudget?: unknown }).panelBudget) || 4,
      }));

      const nextPlan: ChapterPlan = {
        ...ch.plan,
        objective: goalHint || rawPlan.objective || ch.plan.objective || `كشف لغز الفصل ${chapterNumber}`,
        arcFunction: rawPlan.arcFunction || ch.plan.arcFunction || "",
        closingHook: rawPlan.closingHook || ch.plan.closingHook || "",
        allowedReveals: Array.isArray(rawPlan.allowedReveals) && rawPlan.allowedReveals.length > 0
          ? rawPlan.allowedReveals
          : ch.plan.allowedReveals || [],
        continuityRequirements: Array.isArray(rawPlan.continuityRequirements) && rawPlan.continuityRequirements.length > 0
          ? rawPlan.continuityRequirements
          : ch.plan.continuityRequirements || [],
        scenes: normalizedScenes.length > 0 ? normalizedScenes : ch.plan.scenes,
        approvalStatus: p.autoApprovePlan !== false ? "approved" : "pending",
        updatedAt: new Date().toISOString(),
      };
      const nextCh: ChapterEntry = { ...ch, plan: nextPlan };
      project = replaceChapter(project, nextCh);
      return {
        output: {
          chapterNumber,
          chapterTitle: nextCh.title,
          objective: nextPlan.objective,
          closingHook: nextPlan.closingHook,
          allowedReveals: nextPlan.allowedReveals,
          continuityRequirements: nextPlan.continuityRequirements,
          planApproved: nextPlan.approvalStatus === "approved",
          scenesCount: nextPlan.scenes?.length || 0,
          plan: nextPlan,
        },
        updatedProject: project,
        activeOutputPort: "main",
        status: "done",
        subSteps: doneSteps(node.subSteps, {
          "arc-bind": `ربط الفصل ${chapterNumber}`,
          "plan-scenes": `${nextPlan.scenes?.length || 0} مشاهد مخططة`,
          approve: nextPlan.approvalStatus === "approved" ? "معتمدة تلقائياً" : "بانتظار الاعتماد",
        }),
        itemCount: nextPlan.scenes?.length || 1,
        durationMs: Date.now() - startedAt,
      };
    }

    case "chapter_drafter": {
      const ensured = ensureChapter(project, chapterNumber);
      project = ensured.project;
      const ch = ensured.chapter;
      const targetPanelCount = Math.min(30, Math.max(4, Number(p.targetPanelCount ?? upstreamInput.targetPanelCount ?? 13)));
      const ragSnippets =
        p.useRagContext !== false && Array.isArray(upstreamInput.ragSnippets)
          ? (upstreamInput.ragSnippets as string[])
          : undefined;
      const approvedPlan: ChapterPlan = {
        ...ch.plan,
        approvalStatus: "approved",
      };
      const prevCh = project.chapters.find((c) => c.number === chapterNumber - 1);
      const data = await postJson<{
        draftText?: string;
        text?: string;
        structuredBeats?: StructuredDraftBeat[];
        data?: { draftText?: string; structuredBeats?: StructuredDraftBeat[] };
      }>(
        "/api/studio/draft-chapter",
        {
          projectTitle: project.title,
          chapterNumber,
          chapterTitle: ch.title,
          plan: approvedPlan,
          planApproved: true,
          prevRecap: prevCh ? getActiveDraftText(prevCh).slice(0, 600) : "",
          canonFacts: (project.worldFacts || []).map((f) => f.fact),
          characters: project.characters,
          outfits: project.outfits,
          environments: project.environments,
          arcContext: (() => {
            const base = resolveChapterArcContext(project, ch);
            return {
              ...base,
              protagonistGoalAndFlaw:
                base.protagonistGoalAndFlaw?.trim() ||
                String(upstreamInput.protagonistGoalAndFlaw || "").trim(),
              worldTwist:
                base.worldTwist?.trim() ||
                String(upstreamInput.worldTwist || "").trim(),
            };
          })(),
          guardrails: resolveGuardrails(project),
          avoids: project.discovery.avoids || "",
          tone: String(p.tone || project.discovery.tone || "درامي مشحون"),
          discovery: project.discovery,
          synopsis: project.synopsis,
          narrativeToneMode: project.narrativeToneMode || "auto",
          targetPanelCount,
          providerId: textProviderId,
          modelOverride: textModel,
          ragSnippets,
        },
        signal,
      );
      const rawBeats = data.structuredBeats || data.data?.structuredBeats;
      const normalizedBeats = normalizeStructuredDraftBeats(
        rawBeats,
        project.characters,
        approvedPlan.scenes[0]?.locationName || project.environments[0]?.name || "",
      );
      const draftText = String(
        data.draftText ||
          data.data?.draftText ||
          data.text ||
          (normalizedBeats.length > 0 ? formatStructuredBeatsAsProse(normalizedBeats) : ""),
      ).trim();
      const nextRevNum = (ch.revisions?.length || 0) + 1;
      const newRev: ChapterRevision = {
        id: `rev-${chapterNumber}-${Date.now().toString(36)}`,
        revisionNumber: nextRevNum,
        sourceLabel: `مسودة عقدة #${nextRevNum}`,
        text: draftText,
        structuredBeats: normalizedBeats.length > 0 ? normalizedBeats : undefined,
        recapAfter: draftText.slice(0, 220),
        providerRunId: null,
        note: `مولّدة عبر مسار العقد (${normalizedBeats.length} نبضة مهيكلة)`,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        approvalStatus: "approved",
      };
      const nextCh: ChapterEntry = {
        ...ch,
        plan: approvedPlan,
        revisions: [...(ch.revisions || []), newRev],
        activeRevisionId: newRev.id,
      };
      project = replaceChapter(project, nextCh);
      return {
        output: {
          chapterNumber,
          revisionId: newRev.id,
          textLength: draftText.length,
          structuredBeatsCount: normalizedBeats.length,
          structuredBeats: normalizedBeats,
          previewText: draftText.slice(0, 1200),
          draftText,
        },
        updatedProject: project,
        activeOutputPort: "main",
        status: "done",
        subSteps: doneSteps(node.subSteps, {
          "gate-plan": "الخطة معتمدة",
          "draft-prose": `${normalizedBeats.length} نبضة · ${draftText.length} حرف`,
          "lock-terms": "تم حفظ المسودة المهيكلة",
        }),
        itemCount: normalizedBeats.length || nextRevNum,
        durationMs: Date.now() - startedAt,
      };
    }

    case "continuity_auditor": {
      const ensured = ensureChapter(project, chapterNumber);
      project = ensured.project;
      let ch = ensured.chapter;
      let draftText = String(upstreamInput.draftText || getActiveDraftText(ch) || "");
      const activeRev =
        ch.revisions.find((r) => r.id === ch.activeRevisionId) ||
        ch.revisions[ch.revisions.length - 1];
      let currentBeats = Array.isArray(upstreamInput.structuredBeats)
        ? (upstreamInput.structuredBeats as StructuredDraftBeat[])
        : activeRev?.structuredBeats || [];
      if (!draftText.trim()) {
        throw new Error("لا توجد مسودة نصية للفصل لإجراء تدقيق الاستمرارية.");
      }
      const baseAuditArc = resolveChapterArcContext(project, ch);
      const arcContext = {
        ...baseAuditArc,
        protagonistGoalAndFlaw:
          baseAuditArc.protagonistGoalAndFlaw?.trim() ||
          String(upstreamInput.protagonistGoalAndFlaw || "").trim(),
        worldTwist:
          baseAuditArc.worldTwist?.trim() ||
          String(upstreamInput.worldTwist || "").trim(),
      };
      const guardrails = resolveGuardrails(project);
      const localIssues = runLocalContinuityAudit(project, ch, draftText);
      const remote = await postJson<{ data?: { summary?: string; issues?: ContinuityIssue[] }; summary?: string; issues?: ContinuityIssue[] }>(
        "/api/studio/audit-continuity",
        {
          chapterNumber,
          textToAudit: draftText,
          chapterPlan: ch.plan,
          arcContext,
          guardrails,
          canonFacts: (project.worldFacts || []).map((f) => f.fact),
          characters: project.characters,
          outfits: project.outfits,
          avoids: project.discovery.avoids || "",
          providerId: textProviderId,
          modelOverride: textModel,
        },
        signal,
      );
      const remoteIssues = remote.data?.issues || remote.issues || [];
      const remoteSummary = remote.data?.summary || remote.summary || "";
      let combined = [...localIssues, ...remoteIssues];
      let appliedFixes: string[] = [];
      let fixedSummary = "";

      // Auto-fix detected issues inside the draft + structuredBeats so downstream nodes receive a clean draft
      if (combined.length > 0 && p.autoFix !== false) {
        try {
          const fixRes = await postJson<{
            data?: {
              draftText?: string;
              structuredBeats?: StructuredDraftBeat[];
              fixedSummary?: string;
              appliedFixes?: string[];
            };
          }>(
            "/api/studio/fix-continuity-issues",
            {
              chapterNumber,
              chapterTitle: ch.title,
              draftText,
              structuredBeats: currentBeats,
              issues: combined.map((iss) => ({
                severity: iss.severity,
                category: iss.category,
                explanation: iss.explanation,
                suggestion: iss.suggestion,
              })),
              chapterPlan: ch.plan,
              arcContext,
              guardrails,
              canonFacts: project.worldFacts,
              characters: project.characters.map((c) => ({
                id: c.id,
                canonicalName: c.canonicalName,
                aliases: Array.isArray(c.aliases) ? c.aliases : [],
                name: c.canonicalName,
                role: c.role,
                injuries: c.currentInjuries,
                visualFixed: c.visualFixed,
              })),
              outfits: project.outfits,
              environments: project.environments,
              providerId: textProviderId,
              modelOverride: textModel,
            },
            signal,
          );
          if (fixRes.data?.draftText?.trim()) {
            draftText = fixRes.data.draftText.trim();
            if (Array.isArray(fixRes.data.structuredBeats) && fixRes.data.structuredBeats.length > 0) {
              currentBeats = fixRes.data.structuredBeats;
            }
            appliedFixes = Array.isArray(fixRes.data.appliedFixes) ? fixRes.data.appliedFixes : [];
            fixedSummary = fixRes.data.fixedSummary || `تم إصلاح ${combined.length} ملاحظة تلقائيًا.`;
            const nextRevNum =
              ch.revisions.length > 0
                ? Math.max(...ch.revisions.map((r) => r.revisionNumber)) + 1
                : 1;
            const nowIso = new Date().toISOString();
            const fixedRev: ChapterRevision = {
              id: `rev-fix-${chapterNumber}-${Date.now().toString(36)}`,
              revisionNumber: nextRevNum,
              sourceLabel: `إصلاح استمرارية تلقائي (عقدة n8n) #${nextRevNum}`,
              text: draftText,
              structuredBeats: currentBeats.length > 0 ? currentBeats : undefined,
              recapAfter: activeRev?.recapAfter || draftText.slice(0, 220),
              providerRunId: null,
              note: appliedFixes.length > 0 ? `${fixedSummary} — (${appliedFixes.join(" · ")})` : fixedSummary,
              createdAt: nowIso,
              updatedAt: nowIso,
              approvalStatus: "approved",
            };
            ch = {
              ...ch,
              revisions: [...(ch.revisions || []), fixedRev],
              activeRevisionId: fixedRev.id,
            };
            // Re-run local checks against the patched draft & structuredBeats
            combined = runLocalContinuityAudit(project, ch, draftText);
          }
        } catch {
          // Keep original issues if auto-fix call fails transiently
        }
      }

      const nextCh: ChapterEntry = { ...ch, continuityIssues: combined };
      project = replaceChapter(project, nextCh);
      return {
        output: {
          chapterNumber,
          summary: fixedSummary || remoteSummary || `تم فحص الاستمرارية (${combined.length} ملاحظة).`,
          issuesCount: combined.length,
          issues: combined,
          appliedFixes,
          draftText,
          structuredBeats: currentBeats,
        },
        updatedProject: project,
        activeOutputPort: "main",
        status: combined.some((i) => i.severity === "error") ? "warning" : "done",
        subSteps: doneSteps(node.subSteps, {
          "local-audit": `${localIssues.length} فحص محلي`,
          "llm-audit": appliedFixes.length > 0 ? `تم إصلاح ${appliedFixes.length} تلقائيًا` : `${remoteIssues.length} ملاحظات درامية`,
        }),
        itemCount: appliedFixes.length || combined.length,
        durationMs: Date.now() - startedAt,
      };
    }

    case "bible_extractor": {
      const ensured = ensureChapter(project, chapterNumber);
      project = ensured.project;
      const ch = ensured.chapter;
      const draftText = String(upstreamInput.draftText || getActiveDraftText(ch) || "");
      const localExtracted = extractBibleLocallyFromProject(project, ch.id);
      let extracted: ExtractedBiblePayload;
      try {
        const remote = await postJson<{ data?: ExtractedBiblePayload; extracted?: ExtractedBiblePayload } & ExtractedBiblePayload>(
          "/api/studio/extract-bible",
          {
            projectTitle: project.title,
            styleProfile: project.styleProfile,
            discovery: project.discovery,
            synopsis: project.synopsis,
            outline: project.outline,
            seasonArcs: project.seasonArcs,
            chapterNumber,
            chapterTitle: ch.title,
            chapterPlan: ch.plan,
            allChapterPlans: project.chapters.map((c) => c.plan),
            draftText,
            existingCharacters: project.characters,
            existingEnvironments: project.environments,
            existingPropCards: (project.propCards || []).map((pr) => pr.name),
            providerId: textProviderId,
            modelOverride: textModel,
          },
          signal,
        );
        const aiPayload = remote.data || remote.extracted || remote;
        extracted = {
          ...aiPayload,
          propCards: [
            ...(aiPayload.propCards || []),
            ...(localExtracted.propCards || []),
          ],
        };
      } catch {
        extracted = localExtracted;
      }
      if (p.mergeWithExisting !== false) {
        project = mergeExtractedBible(project, extracted, chapterNumber).project;
      }
      const updatedChPreAlign = project.chapters.find((c) => c.id === ch.id) || ch;
      if (draftText.trim() || updatedChPreAlign.panels.length > 0) {
        const aligned = await alignDraftLandmarksWithProject({
          project,
          chapter: updatedChPreAlign,
          draftText,
          textProviderId,
          textModel,
          signal,
        });
        project = aligned.project;
      }
      const updatedCh = project.chapters.find((c) => c.id === ch.id) || updatedChPreAlign;
      const presence = computeChapterPresenceSummary(project, updatedCh);
      const lockedCh: ChapterEntry = {
        ...updatedCh,
        referenceLock: {
          lockedAt: new Date().toISOString(),
          draftRevisionId: updatedCh.activeRevisionId,
          presentCharacterIds: presence.presentCharacterIds,
          offscreenCharacterNames: presence.offscreenCharacterNames,
          usedEnvironmentIds: presence.usedEnvironmentIds,
          extractedPropsCount: presence.requiredPropNames.length,
        },
      };
      project = replaceChapter(project, lockedCh);
      return {
        output: {
          chapterNumber,
          charactersCount: project.characters.length,
          environmentsCount: project.environments.length,
          propCardsCount: (project.propCards || []).length,
          outfitsCount: project.outfits.length,
          presentCharacterIds: presence.presentCharacterIds,
          offscreenCharacterNames: presence.offscreenCharacterNames,
          usedEnvironmentIds: presence.usedEnvironmentIds,
          characters: project.characters.map((c) => ({
            id: c.id,
            name: c.canonicalName,
            role: c.role,
            portraitUrl: c.portraitUrl,
          })),
          environments: project.environments.map((e) => ({
            id: e.id,
            name: e.name,
            referenceUrl: e.referenceUrl,
          })),
        },
        updatedProject: project,
        activeOutputPort: "main",
        status: "done",
        subSteps: doneSteps(node.subSteps, {
          "extract-chars": `${project.characters.length} شخصية (${presence.presentCharacterIds.length} حاضر)`,
          "extract-envs": `${project.environments.length} بيئة · ${(project.propCards || []).length} مقتنى`,
          "lock-cards": `استُبعد ${presence.offscreenCharacterNames.length} مذكور خارج الكادر`,
        }),
        itemCount: project.characters.length + project.environments.length + (project.propCards || []).length,
        durationMs: Date.now() - startedAt,
      };
    }

    case "reference_generator": {
      const ensured = ensureChapter(project, chapterNumber);
      project = ensured.project;
      const ch = ensured.chapter;
      const hasDraft = ch.revisions.length > 0 && Boolean(getActiveDraftText(ch).trim());
      if (p.requireDraftLock !== false && !hasDraft) {
        return {
          output: {
            chapterNumber,
            skipped: true,
            reason: "يجب إنشاء مسودة الفصل والاتساق أولاً لتحديد الشخصيات الحاضرة والمواقع المستخدمة قبل توليد صور المراجع.",
          },
          updatedProject: project,
          activeOutputPort: "main",
          status: "warning",
          subSteps: doneSteps(node.subSteps, {
            "check-lock": "لا توجد مسودة بعد — تم الحجب الوقائي",
            "gen-char-refs": "تم التجاوز",
            "gen-env-refs": "تم التجاوز",
          }),
          itemCount: 0,
          durationMs: Date.now() - startedAt,
        };
      }

      // Align draft events & extract dynamic detail sub-landmarks BEFORE generating reference assets
      const activeDraftForAlign = getActiveDraftText(ch);
      const alignedBeforeRefs = await alignDraftLandmarksWithProject({
        project,
        chapter: ch,
        draftText: activeDraftForAlign,
        textProviderId,
        textModel,
        signal,
      });
      project = alignedBeforeRefs.project;
      const alignedCh = project.chapters.find((c) => c.id === ch.id) || ch;

      // Commit project immediately so any new subLandmarks/environments exist on server before persistImageTargetToStore runs
      await commitProjectToServer(project, "pre-ref-gen");

      const presence = computeChapterPresenceSummary(project, alignedCh);
      const targetCharIds =
        p.onlyPresentCast !== false
          ? presence.presentCharacterIds
          : project.characters.map((c) => c.id);
      const targetEnvIds = presence.usedEnvironmentIds.length > 0
        ? presence.usedEnvironmentIds
        : project.environments.slice(0, 2).map((e) => e.id);

      // Verify existing image files so broken/corrupted/missing images are detected and regenerated automatically
      const preCheckUrls: string[] = [];
      for (const cid of targetCharIds) {
        const c = project.characters.find((x) => x.id === cid);
        if (c?.portraitUrl) preCheckUrls.push(c.portraitUrl);
      }
      for (const eid of targetEnvIds) {
        const e = project.environments.find((x) => x.id === eid);
        if (e?.referenceUrl) preCheckUrls.push(e.referenceUrl);
        if (e?.referenceAngles?.establishing) preCheckUrls.push(e.referenceAngles.establishing);
        if (e?.referenceAngles?.reverse) preCheckUrls.push(e.referenceAngles.reverse);
        if (e?.referenceAngles?.depth) preCheckUrls.push(e.referenceAngles.depth);
        for (const sl of e?.subLandmarks || []) {
          if (sl.referenceUrl) preCheckUrls.push(sl.referenceUrl);
        }
      }
      for (const pr of project.propCards || []) {
        if (pr.heroImageUrl) preCheckUrls.push(pr.heroImageUrl);
      }
      const verifiedExistingUrls = await verifyProjectImageUrls(preCheckUrls, signal);

      let brokenRepairedCount = 0;
      project = {
        ...project,
        characters: project.characters.map((c) => {
          if (c.portraitUrl && !verifiedExistingUrls.has(c.portraitUrl.trim())) {
            brokenRepairedCount += 1;
            return { ...c, portraitUrl: "" };
          }
          return c;
        }),
        environments: project.environments.map((e) => {
          const brokenMain = Boolean(e.referenceUrl && !verifiedExistingUrls.has(e.referenceUrl.trim()));
          if (brokenMain) brokenRepairedCount += 1;
          const cleanAngles = e.referenceAngles
            ? {
                ...e.referenceAngles,
                establishing: verifiedExistingUrls.has((e.referenceAngles.establishing || "").trim())
                  ? e.referenceAngles.establishing
                  : "",
                reverse: verifiedExistingUrls.has((e.referenceAngles.reverse || "").trim())
                  ? e.referenceAngles.reverse
                  : "",
                depth: verifiedExistingUrls.has((e.referenceAngles.depth || "").trim())
                  ? e.referenceAngles.depth
                  : "",
              }
            : undefined;
          return {
            ...e,
            referenceUrl: brokenMain ? "" : e.referenceUrl,
            referenceAngles: brokenMain ? undefined : cleanAngles,
            subLandmarks: (e.subLandmarks || []).map((sl) =>
              sl.referenceUrl && !verifiedExistingUrls.has(sl.referenceUrl.trim())
                ? { ...sl, referenceUrl: "" }
                : sl,
            ),
          };
        }),
        propCards: (project.propCards || []).map((pr) =>
          pr.heroImageUrl && !verifiedExistingUrls.has(pr.heroImageUrl.trim())
            ? { ...pr, heroImageUrl: "" }
            : pr,
        ),
      };

      const alreadyReadyChars = targetCharIds.filter((cid) =>
        Boolean(project.characters.find((c) => c.id === cid)?.portraitUrl),
      ).length;
      const alreadyReadyEnvs = targetEnvIds.filter((eid) =>
        Boolean(project.environments.find((e) => e.id === eid)?.referenceUrl),
      ).length;

      const resolvedAdapter = resolveImageAdapter(imageProviderId);
      const guardrails = resolveGuardrails(project);
      let charRefsGen = 0;
      let envRefsGen = 0;
      let splitCount = 0;
      const queuedBridgeRefJobs: Array<{
        jobId: string;
        kind: "char" | "env";
        entityId: string;
        label: string;
      }> = [];

      if (p.generateCharacters !== false) {
        for (const cid of targetCharIds) {
          if (signal?.aborted) break;
          const char = project.characters.find((c) => c.id === cid);
          if (!char || char.portraitUrl) continue;
          if (imageProviderId === "gemini-web-bridge") {
            const sheet = compileCharacterSheetPrompt(project, char, chapterNumber);
            const enq = await postJson<{ ok?: boolean; job?: { id: string } }>(
              "/api/bridge/jobs",
              {
                projectId: project.id,
                chapterId: alignedCh.id,
                panelId: `char-${char.id}`,
                panelOrder: 0,
                prompt: sheet.prompt,
                compactPrompt: sheet.compactPrompt,
                negativePrompt: sheet.negativePrompt,
                aspectRatio: sheet.aspectRatio || "1:1",
                targetUrl: typeof p.targetUrl === "string" && p.targetUrl.trim() ? p.targetUrl.trim() : undefined,
                captureMode: typeof p.captureMode === "string" && p.captureMode.trim() ? p.captureMode.trim() : undefined,
                references: [],
              },
              signal,
            );
            if (enq.job?.id) {
              queuedBridgeRefJobs.push({
                jobId: enq.job.id,
                kind: "char",
                entityId: char.id,
                label: char.canonicalName,
              });
            }
            charRefsGen += 1;
            continue;
          }
          project = await generateAndVerifyCharacterRef({
            project,
            char,
            chapterNumber,
            resolvedAdapter,
            imageModel,
            guardrails,
            signal,
          });
          charRefsGen += 1;
        }
      }

      if (p.generateEnvironments !== false) {
        for (const eid of targetEnvIds) {
          if (signal?.aborted) break;
          const env = project.environments.find((e) => e.id === eid);
          if (!env || env.referenceUrl) continue;
          if (imageProviderId === "gemini-web-bridge") {
            const envSheet = compileEnvironmentSheetPrompt(project, env);
            const enq = await postJson<{ ok?: boolean; job?: { id: string } }>(
              "/api/bridge/jobs",
              {
                projectId: project.id,
                chapterId: alignedCh.id,
                panelId: `env-${env.id}`,
                panelOrder: 0,
                prompt: envSheet.prompt,
                compactPrompt: envSheet.compactPrompt,
                negativePrompt: envSheet.negativePrompt,
                aspectRatio: envSheet.aspectRatio || "16:9",
                targetUrl: typeof p.targetUrl === "string" && p.targetUrl.trim() ? p.targetUrl.trim() : undefined,
                captureMode: typeof p.captureMode === "string" && p.captureMode.trim() ? p.captureMode.trim() : undefined,
                references: [],
              },
              signal,
            );
            if (enq.job?.id) {
              queuedBridgeRefJobs.push({
                jobId: enq.job.id,
                kind: "env",
                entityId: env.id,
                label: env.name,
              });
            }
            envRefsGen += 1;
            continue;
          }
          const envGenRes = await generateAndVerifyEnvironmentRef({
            project,
            env,
            resolvedAdapter,
            imageModel,
            guardrails,
            signal,
          });
          project = envGenRes.project;
          splitCount += envGenRes.splitAdded;
          envRefsGen += 1;
        }
      }

      // Wait for Chrome bridge ref jobs to actually finish and persist before letting downstream panel nodes start!
      if (imageProviderId === "gemini-web-bridge" && queuedBridgeRefJobs.length > 0 && p.waitForCompletion !== false) {
        const refPollTimeoutMs = Math.min(1800, Math.max(60, Number(p.pollTimeoutSec) || 420)) * 1000;
        const refPollStart = Date.now();
        const refPollDeadline = refPollStart + refPollTimeoutMs;
        const refJobIds = new Set(queuedBridgeRefJobs.map((q) => q.jobId));
        let refQuotaPaused = false;
        let refQuotaReason = "";
        let latestRefJobs: Array<{
          id: string;
          status: string;
          resultImageUrl?: string;
          error?: string;
        }> = [];
        let refExtConnected: boolean | undefined;

        while (Date.now() < refPollDeadline && !signal?.aborted) {
          const stRes = await fetch(`/api/bridge/status?projectId=${encodeURIComponent(project.id)}`, { signal });
          if (stRes.ok) {
            const st = (await stRes.json()) as {
              extensionConnected?: boolean;
              quotaPaused?: boolean;
              quotaReason?: string;
              recentJobs?: Array<{ id: string; status: string; resultImageUrl?: string; error?: string }>;
            };
            refExtConnected = st.extensionConnected;
            if (st.quotaPaused) {
              refQuotaPaused = true;
              refQuotaReason = st.quotaReason || "نفدت حصة الحساب أثناء توليد صور المراجع.";
              break;
            }
            latestRefJobs = Array.isArray(st.recentJobs) ? st.recentJobs : [];
            const tracked = latestRefJobs.filter((j) => refJobIds.has(j.id));
            const anyProgressed = tracked.some((j) => j.status === "claimed" || j.status === "completed" || j.status === "failed");
            const allFinished =
              tracked.length >= queuedBridgeRefJobs.length &&
              tracked.every((j) => j.status === "completed" || j.status === "failed" || j.status === "cancelled");
            if (allFinished) break;
            if (Date.now() - refPollStart >= 25_000 && st.extensionConnected === false && !anyProgressed) {
              throw new WorkflowHardStopError(
                "إضافة Chrome غير متصلة حالياً لتوليد صور المراجع الناقصة. تأكد من تفعيل الإضافة أو اضغط «تصفير الطابور» ثم أعد المحاولة.",
                project,
                503,
                false,
              );
            }
          }
          await new Promise((r) => setTimeout(r, 2200));
        }

        if (refQuotaPaused) {
          throw new WorkflowHardStopError(refQuotaReason, project, 429, true);
        }

        const jobById = new Map(latestRefJobs.map((j) => [j.id, j]));
        const charUpdates = new Map<string, string>();
        const envUpdates = new Map<string, string>();
        for (const q of queuedBridgeRefJobs) {
          const j = jobById.get(q.jobId);
          if (j?.status === "completed" && j.resultImageUrl) {
            if (q.kind === "char") charUpdates.set(q.entityId, j.resultImageUrl);
            else envUpdates.set(q.entityId, j.resultImageUrl);
          }
        }
        if (charUpdates.size > 0 || envUpdates.size > 0) {
          project = {
            ...project,
            characters: project.characters.map((c) =>
              charUpdates.has(c.id) ? { ...c, portraitUrl: charUpdates.get(c.id)! } : c,
            ),
            environments: project.environments.map((e) =>
              envUpdates.has(e.id) ? { ...e, referenceUrl: envUpdates.get(e.id)! } : e,
            ),
          };
        } else if (refExtConnected === false) {
          throw new WorkflowHardStopError(
            "انتهت مهلة انتظار توليد المراجع عبر إضافة Chrome دون استلام صور صالحة.",
            project,
            504,
            false,
          );
        }
      }

      // Auto-extract & generate ALL missing scene/draft Sub-Landmarks (glass partition, iron door, desk, console...) and lock them
      let subLandmarksGen = 0;
      if (p.generateEnvironments !== false && imageProviderId !== "gemini-web-bridge") {
        const missingSubLandmarks = detectMissingSubLandmarksForChapter(project, alignedCh);
        for (const item of missingSubLandmarks) {
          if (signal?.aborted) break;
          const parentEnv = project.environments.find((e) => e.id === item.envId);
          if (!parentEnv) continue;
          const existingSub = (parentEnv.subLandmarks || []).find(
            (s) => s.id === item.subLandmark.id || s.name === item.subLandmark.name,
          );
          if (existingSub?.referenceUrl) continue;
          project = await generateAndVerifySubLandmarkRef({
            project,
            env: parentEnv,
            subLandmark: existingSub || item.subLandmark,
            resolvedAdapter,
            imageModel,
            guardrails,
            signal,
          });
          subLandmarksGen += 1;
        }
      }

      // Auto-extract & generate ALL missing scene/draft Props (hero prop refs)
      let propRefsGen = 0;
      const boundPropsState = collectAndBindChapterPropCards(
        project,
        project.chapters.find((c) => c.id === alignedCh.id) || alignedCh,
      );
      project = boundPropsState.project;
      if (imageProviderId !== "gemini-web-bridge") {
        for (const propId of boundPropsState.usedPropIds.slice(0, 6)) {
          if (signal?.aborted) break;
          const propObj = (project.propCards || []).find((pr) => pr.id === propId);
          if (!propObj || propObj.heroImageUrl) continue;
          project = await generateAndVerifyPropHeroRef({
            project,
            prop: propObj,
            resolvedAdapter,
            imageModel,
            guardrails,
            signal,
          });
          propRefsGen += 1;
        }
      }

      // Final real integrity check on all required character & environment images before passing downstream
      if (!signal?.aborted && (imageProviderId !== "gemini-web-bridge" || p.waitForCompletion !== false)) {
        const finalCheckUrls: string[] = [];
        for (const cid of targetCharIds) {
          const c = project.characters.find((x) => x.id === cid);
          if (c?.portraitUrl) finalCheckUrls.push(c.portraitUrl);
        }
        for (const eid of targetEnvIds) {
          const e = project.environments.find((x) => x.id === eid);
          if (e?.referenceUrl) finalCheckUrls.push(e.referenceUrl);
        }
        const finalValidSet = await verifyProjectImageUrls(finalCheckUrls, signal);
        const missingOrBrokenChars: string[] = [];
        const missingOrBrokenEnvs: string[] = [];

        if (p.generateCharacters !== false) {
          for (const cid of targetCharIds) {
            const c = project.characters.find((x) => x.id === cid);
            if (!c) continue;
            if (!c.portraitUrl || !finalValidSet.has(c.portraitUrl.trim())) {
              missingOrBrokenChars.push(c.canonicalName);
            }
          }
        }
        if (p.generateEnvironments !== false) {
          for (const eid of targetEnvIds) {
            const e = project.environments.find((x) => x.id === eid);
            if (!e) continue;
            if (!e.referenceUrl || !finalValidSet.has(e.referenceUrl.trim())) {
              missingOrBrokenEnvs.push(e.name);
            }
          }
        }

        if (missingOrBrokenChars.length > 0 || missingOrBrokenEnvs.length > 0) {
          const details: string[] = [];
          if (missingOrBrokenChars.length > 0) details.push(`شخصيات بلا صورة صالحة: ${missingOrBrokenChars.join("، ")}`);
          if (missingOrBrokenEnvs.length > 0) details.push(`أماكن بلا صورة صالحة: ${missingOrBrokenEnvs.join("، ")}`);
          throw new WorkflowHardStopError(
            `توقّف التحقق: بعض المراجع ما زالت فارغة أو تالفة ولم يكتمل توليدها (${details.join(" | ")}).`,
            project,
            502,
            false,
          );
        }
      }

      const freshCh = project.chapters.find((c) => c.id === alignedCh.id) || alignedCh;
      project = replaceChapter(project, {
        ...freshCh,
        referenceLock: {
          lockedAt: new Date().toISOString(),
          draftRevisionId: freshCh.activeRevisionId,
          presentCharacterIds: presence.presentCharacterIds,
          offscreenCharacterNames: presence.offscreenCharacterNames,
          usedEnvironmentIds: presence.usedEnvironmentIds,
          extractedPropsCount: Math.max(presence.requiredPropNames.length, boundPropsState.usedPropIds.length),
        },
      });

      return {
        output: {
          chapterNumber,
          source: presence.source,
          presentCharacterCount: presence.presentCharacterIds.length,
          offscreenExcluded: presence.offscreenCharacterNames,
          usedEnvironmentCount: targetEnvIds.length,
          generatedCharacterRefs: charRefsGen,
          generatedEnvironmentRefs: envRefsGen,
          generatedSubLandmarks: subLandmarksGen,
          generatedPropRefs: propRefsGen,
          repairedBrokenRefs: brokenRepairedCount,
          splitAngleSheets: splitCount,
          note: charRefsGen === 0 && envRefsGen === 0 && subLandmarksGen === 0 && propRefsGen === 0
            ? "جميع صور الشخصيات والمواقع والمعالم والمقتنيات جاهزة ومتحققة فعلياً — تم التمرير للوحات."
            : brokenRepairedCount > 0
              ? `تم اكتشاف ${brokenRepairedCount} صورة مرجعية تالفة/ناقصة وإعادة توليدها والتحقق من سلامتها بنجاح.`
              : "تم توليد والتحقق الفعلي من سلامة وصلاحية جميع مراجع الشخصيات والمواقع بنجاح.",
        },
        updatedProject: project,
        activeOutputPort: "main",
        status: "done",
        subSteps: doneSteps(node.subSteps, {
          "check-lock": `حاضرون: ${presence.presentCharacterIds.length} · تالف أُعيد توليده: ${brokenRepairedCount}`,
          "gen-char-refs": charRefsGen > 0
            ? `تم توليد والتحقق من ${charRefsGen} ورقة شخصية`
            : `كل أوراق الشخصيات متحققة وجاهزة (${alreadyReadyChars})`,
          "gen-env-refs": envRefsGen > 0
            ? `تم توليد والتحقق من ${envRefsGen} ورقة بيئة`
            : `كل أوراق المواقع متحققة وجاهزة (${alreadyReadyEnvs})`,
        }),
        itemCount: charRefsGen + envRefsGen + propRefsGen,
        durationMs: Date.now() - startedAt,
      };
    }

    case "pose_bank_generator": {
      const char =
        project.characters.find((c) => c.id === String(p.characterId || "").trim()) ||
        project.characters.find((c) => Boolean(c.portraitUrl)) ||
        project.characters[0];
      if (!char) {
        throw new Error("أضف أو استخرج شخصية واحدة على الأقل قبل توليد بنك الوضعيات.");
      }
      const ensured = ensureChapter(project, chapterNumber);
      project = ensured.project;
      const chapterContextText = [
        ensured.chapter.plan?.objective,
        ...(ensured.chapter.plan?.scenes || []).map((s) => `${s.title} ${s.conflict} ${s.locationName}`),
        ...(ensured.chapter.panels || []).map((pan) => `${pan.action} ${pan.handAndPropAction || ""}`),
      ]
        .filter(Boolean)
        .join(" ");
      const data = await postJson<{
        asset?: NonNullable<StudioProject["poseAssets"]>[number];
      }>(
        "/api/studio/generate-pose-bank",
        {
          projectId: project.id,
          characterId: char.id,
          chapterId: ensured.chapter.id,
          category: String(p.category || "auto"),
          sceneContextText: chapterContextText,
          graspType: String(p.graspType || "rest"),
          poseCount: Math.min(6, Math.max(4, Number(p.poseCount) || 4)),
          modelOverride: imageModel,
        },
        signal,
      );
      if (data.asset) {
        project = {
          ...project,
          poseAssets: [data.asset, ...(project.poseAssets || []).filter((a) => a.id !== data.asset!.id)],
          updatedAt: new Date().toISOString(),
        };
      }
      return {
        output: {
          characterName: char.canonicalName,
          assetId: data.asset?.id,
          sheetUrl: data.asset?.sheetUrl,
          itemsCount: data.asset?.poses?.length || 0,
          items: data.asset?.poses || [],
        },
        updatedProject: project,
        activeOutputPort: "main",
        status: "done",
        subSteps: doneSteps(node.subSteps, {
          "select-char": char.canonicalName,
          "gen-sheet": "تم توليد شبكة الوضعيات",
          cutouts: `${data.asset?.poses?.length || 0} شرائح مقصوصة`,
        }),
        itemCount: data.asset?.poses?.length || 0,
        durationMs: Date.now() - startedAt,
      };
    }

    case "env_angle_splitter": {
      const env =
        project.environments.find((e) => e.id === String(p.environmentId || "").trim()) ||
        project.environments.find((e) => Boolean(e.referenceUrl)) ||
        project.environments[0];
      if (!env || !env.referenceUrl) {
        return {
          output: {
            skipped: true,
            reason: "لا توجد بيئة تحتوي على صورة مرجعية لتقسيم زواياها بعد.",
          },
          updatedProject: project,
          activeOutputPort: "main",
          status: "warning",
          subSteps: doneSteps(node.subSteps, {
            "pick-env": env?.name || "بدون صورة مرجعية",
            "split-3": "تم التجاوز",
          }),
          itemCount: 0,
          durationMs: Date.now() - startedAt,
        };
      }
      const data = await postJson<{
        angles?: { establishing: string; reverse: string; depth: string; splitAt: string };
      }>(
        "/api/environments/split-angles",
        { referenceUrl: env.referenceUrl },
        signal,
      );
      if (data.angles) {
        project = {
          ...project,
          environments: project.environments.map((e) =>
            e.id === env.id ? { ...e, referenceAngles: data.angles } : e,
          ),
          updatedAt: new Date().toISOString(),
        };
      }
      return {
        output: {
          environmentName: env.name,
          angles: data.angles,
        },
        updatedProject: project,
        activeOutputPort: "main",
        status: "done",
        subSteps: doneSteps(node.subSteps, {
          "pick-env": env.name,
          "split-3": "Establishing · Reverse · Depth",
        }),
        itemCount: 3,
        durationMs: Date.now() - startedAt,
      };
    }

    case "storyboard_splitter": {
      const ensured = ensureChapter(project, chapterNumber);
      project = ensured.project;
      const ch = ensured.chapter;
      const activeRev =
        ch.revisions.find((r) => r.id === ch.activeRevisionId) ||
        ch.revisions[ch.revisions.length - 1];
      const structuredBeats =
        Array.isArray(upstreamInput.structuredBeats) && upstreamInput.structuredBeats.length > 0
          ? (upstreamInput.structuredBeats as StructuredDraftBeat[])
          : activeRev?.structuredBeats;
      const draftText = String(upstreamInput.draftText || getActiveDraftText(ch) || "");
      if (!draftText.trim() && (!structuredBeats || structuredBeats.length === 0)) {
        throw new Error("يلزم وجود مسودة نصية أو نبضات مهيكلة للفصل قبل تقسيم اللوحات.");
      }
      const targetPanelCount = Math.min(30, Math.max(4, Number(p.targetPanelCount ?? upstreamInput.targetPanelCount ?? 13)));
      const data = await postJson<{
        panels?: Array<
          StoryboardPanel & {
            handsOnlyCharacterNames?: string[];
            activePropName?: string;
            screenOverlays?: ScreenOverlaySpec[];
          }
        >;
        data?: {
          panels?: Array<
            StoryboardPanel & {
              handsOnlyCharacterNames?: string[];
              activePropName?: string;
              screenOverlays?: ScreenOverlaySpec[];
            }
          >;
        };
      }>(
        "/api/studio/generate-storyboard",
        {
          chapterNumber,
          chapterPlan: ch.plan,
          structuredBeats,
          draftText,
          propCards: project.propCards || [],
          characters: project.characters,
          outfits: project.outfits,
          environments: project.environments,
          motionRules: project.motionRules,
          styleProfile: project.styleProfile,
          providerId: textProviderId,
          modelOverride: textModel,
          targetPanelCount,
          enableRagForNarrative: false,
        },
        signal,
      );
      const ALLOWED_OV = new Set<ScreenOverlayTemplate>([
        "chat",
        "call",
        "notification",
        "document",
        "map",
        "clock",
        "cctv",
      ]);
      const rawReturned = data.panels || data.data?.panels || [];
      const rawPanels: StoryboardPanel[] = (Array.isArray(rawReturned) ? rawReturned : []).map((pan, idx) => {
        const handsIds = Array.isArray(pan.handsOnlyCharacterNames)
          ? pan.handsOnlyCharacterNames
              .map((nm) =>
                project.characters.find(
                  (c) =>
                    c.canonicalName.toLowerCase() === nm.trim().toLowerCase() ||
                    c.canonicalName.toLowerCase().includes(nm.trim().toLowerCase()),
                )?.id,
              )
              .filter((id): id is string => Boolean(id))
          : pan.handsOnlyCharacterIds;
        const matchedProp = (project.propCards || []).find((pr) =>
          pan.activePropName && pr.name.toLowerCase().includes(pan.activePropName.trim().toLowerCase()),
        );
        const timelineMode: TimelineMode =
          pan.timelineMode === "flashback" || pan.timelineMode === "future" || pan.timelineMode === "parallel"
            ? pan.timelineMode
            : "present";
        const overlays: ScreenOverlaySpec[] | undefined =
          Array.isArray(pan.screenOverlays) && pan.screenOverlays.length > 0
            ? pan.screenOverlays.slice(0, 2).map((ov, oIdx) => ({
                id: ov.id || `ov-wf-${Date.now()}-${idx}-${oIdx}`,
                template: ov.template && ALLOWED_OV.has(ov.template) ? ov.template : "chat",
                title: ov.title || undefined,
                bodyAr: ov.bodyAr || "",
                timestampText: ov.timestampText || undefined,
                xPercent: ov.xPercent ?? 56,
                yPercent: ov.yPercent ?? 12 + oIdx * 28,
                widthPercent: ov.widthPercent ?? 34,
                theme: ov.theme || "dark",
              }))
            : undefined;
        return {
          ...pan,
          id: pan.id || `pan-wf-${Date.now()}-${idx}`,
          orderIndex: pan.orderIndex || idx + 1,
          handsOnlyCharacterIds: handsIds && handsIds.length > 0 ? handsIds : undefined,
          offscreenCharacterNames: Array.isArray(pan.offscreenCharacterNames)
            ? pan.offscreenCharacterNames.filter(Boolean)
            : undefined,
          activePropId: pan.activePropId || matchedProp?.id,
          graspType: pan.graspType || (matchedProp ? inferGraspForText(pan.action || "") : undefined),
          timelineMode,
          screenOverlays: overlays,
        };
      });
      const bound = autoBindPanelsToChapterBible(project, chapterNumber, ch.plan, rawPanels);
      const promptMap = new Map<string, string>();
      const styledPanels: StoryboardPanel[] = bound.panels.map((pan) => {
        const nextBubbles =
          p.autoAssignBubbles !== false
            ? assignDynamicBubbleStylesForPanel({
                bubbles: pan.bubbles || [],
                action: pan.action,
                colorMood: pan.colorMood,
                lighting: pan.lighting,
                shotType: pan.shotType,
                timelineMode: pan.timelineMode,
                genre: project.discovery?.primaryGenre,
              })
            : pan.bubbles;
        const matchedMotion = !pan.motionRuleId
          ? matchMotionRuleForPanel(project, pan)
          : undefined;
        const persistedMotionId =
          pan.motionRuleId ||
          (matchedMotion?.id &&
          (project.motionRules || []).some((r) => r.id === matchedMotion.id)
            ? matchedMotion.id
            : undefined);
        const panelWithMotion: StoryboardPanel = {
          ...pan,
          bubbles: nextBubbles,
          motionRuleId: persistedMotionId,
        };
        const compiled = compilePanelPrompt(project, panelWithMotion, ch);
        promptMap.set(pan.id, compiled.precisionPrompt || compiled.compactImagePrompt);
        return panelWithMotion;
      });
      const nextCh: ChapterEntry = { ...ch, panels: styledPanels };
      project = replaceChapter(project, nextCh);
      return {
        output: {
          chapterNumber,
          panelsCount: styledPanels.length,
          boundCharactersCount: bound.boundCharactersCount,
          strippedGhostCount: bound.strippedGhostCount,
          panels: styledPanels.map((pan) => ({
            id: pan.id,
            orderIndex: pan.orderIndex,
            shotType: pan.shotType,
            action: pan.action,
            offscreenCharacterNames: pan.offscreenCharacterNames || [],
            bubblesCount: pan.bubbles?.length || 0,
            promptPreview: (promptMap.get(pan.id) || "").slice(0, 240),
          })),
        },
        updatedProject: project,
        activeOutputPort: "main",
        status: "done",
        subSteps: doneSteps(node.subSteps, {
          "split-beats": `${styledPanels.length} لوحة`,
          "bind-refs": `ربط ${bound.boundCharactersCount} شخصية · استُبعد ${bound.strippedGhostCount} شبح`,
          "compile-prompts": "تم تجميع البرومبت والفقاعات والشاشات",
        }),
        itemCount: styledPanels.length,
        durationMs: Date.now() - startedAt,
      };
    }

    case "narrative_gate": {
      const ensured = ensureChapter(project, chapterNumber);
      project = ensured.project;
      const ch = ensured.chapter;
      if (ch.panels.length === 0) {
        throw new Error("لا توجد لوحات في الفصل لفحص بوابة السرد.");
      }
      const anchors = buildSceneAnchorsForChapter(project, ch);
      const report = runNarrativeGateCheck(project, ch);
      if (report.status === "blocked" && p.overrideNarrativeGate) {
        report.status = "override";
        report.summaryAr = "تم تجاوز بوابة السرد يدوياً من إعدادات العقدة.";
      }
      const laneCounts = { reuse: 0, guided: 0, hero: 0 };
      const nextPanels = ch.panels.map((pan, idx) => {
        const lane = classifyPanelLane(pan, ch, idx);
        laneCounts[lane.lane] += 1;
        return {
          ...pan,
          renderLane: lane.lane,
          laneReasonAr: lane.reasonAr,
        };
      });
      const nextCh: ChapterEntry = {
        ...ch,
        sceneAnchors: anchors,
        narrativeGate: report,
        panels: nextPanels,
      };
      project = replaceChapter(project, nextCh);
      const blocked = p.enableNarrativeGate !== false && report.status === "blocked";
      return {
        output: {
          chapterNumber,
          gateStatus: report.status,
          summaryAr: report.summaryAr,
          anchorsCount: anchors.length,
          laneCounts,
          issues: report.issues,
        },
        updatedProject: project,
        activeOutputPort: blocked ? "blocked" : "pass",
        status: blocked ? "blocked" : "done",
        subSteps: doneSteps(node.subSteps, {
          "scene-anchors": `${anchors.length} مرساة مشهد`,
          "lane-classify": `Reuse:${laneCounts.reuse} · Guided:${laneCounts.guided} · Hero:${laneCounts.hero}`,
          "gate-verdict": blocked ? "محجوب: يحتاج مراجعة" : "تم التمرير بنجاح",
        }),
        itemCount: nextPanels.length,
        durationMs: Date.now() - startedAt,
      };
    }

    case "panel_image_renderer": {
      const ensured = ensureChapter(project, chapterNumber);
      project = ensured.project;
      let ch = ensured.chapter;
      if (ch.panels.length === 0) {
        throw new Error("قسم الفصل إلى لوحات أولاً قبل توليد الصور.");
      }

      const imageProviderId = String(p.imageProviderId || project.selectedImageProviderId || "gemini-image");
      const resolvedAdapter = resolveImageAdapter(imageProviderId);
      const imageModel = String(p.imageModel || project.selectedImageModel || "");
      const guardrails = resolveGuardrails(project);

      // Step A: Align draft landmarks & detail sub-landmarks if any panel lacks subLandmark bindings
      const hasDraftForPanels = Boolean(getActiveDraftText(ch).trim());
      if (hasDraftForPanels && ch.panels.some((pan) => !pan.subLandmarkId)) {
        const aligned = await alignDraftLandmarksWithProject({
          project,
          chapter: ch,
          draftText: getActiveDraftText(ch),
          textProviderId,
          textModel,
          signal,
        });
        project = aligned.project;
        ch = project.chapters.find((c) => c.id === ch.id) || ch;
      }

      const maxRender = Math.min(20, Math.max(1, Number(p.maxPanelsToRender) || 3));
      const filterMode = String(p.panelFilter || "missing-only");
      let targets = ch.panels
        .filter((pan) => {
          if (filterMode === "missing-only") return !pan.imageUrl;
          if (filterMode === "hero-only") return pan.renderLane === "hero" || pan.panelFormat === "splash";
          return true;
        })
        .slice(0, maxRender);

      // Step B: Hard Reference Gate — never draw a panel blind without required character/env/detail refs!
      if (imageProviderId !== "gemini-web-bridge" && p.enforceReferenceGate !== false) {
        const reqCharIds = new Set<string>();
        const reqEnvIds = new Set<string>();
        for (const pan of targets) {
          for (const c of prioritizePanelCharacters(project, pan)) reqCharIds.add(c.id);
          if (pan.environmentId) reqEnvIds.add(pan.environmentId);
        }
        const gateCheckUrls: string[] = [];
        for (const cid of reqCharIds) {
          const c = project.characters.find((x) => x.id === cid);
          if (c?.portraitUrl) gateCheckUrls.push(c.portraitUrl);
        }
        for (const eid of reqEnvIds) {
          const e = project.environments.find((x) => x.id === eid);
          if (e?.referenceUrl) gateCheckUrls.push(e.referenceUrl);
          for (const sl of e?.subLandmarks || []) if (sl.referenceUrl) gateCheckUrls.push(sl.referenceUrl);
        }
        for (const pr of project.propCards || []) if (pr.heroImageUrl) gateCheckUrls.push(pr.heroImageUrl);
        const gateValidUrls = await verifyProjectImageUrls(gateCheckUrls, signal);

        for (const cid of reqCharIds) {
          if (signal?.aborted) break;
          const char = project.characters.find((c) => c.id === cid);
          if (char && (!char.portraitUrl || !gateValidUrls.has(char.portraitUrl.trim()))) {
            project = await generateAndVerifyCharacterRef({
              project,
              char: { ...char, portraitUrl: "" },
              chapterNumber,
              resolvedAdapter,
              imageModel,
              guardrails,
              signal,
            });
          }
        }
        for (const eid of reqEnvIds) {
          if (signal?.aborted) break;
          const env = project.environments.find((e) => e.id === eid);
          if (env && (!env.referenceUrl || !gateValidUrls.has(env.referenceUrl.trim()))) {
            const envGenRes = await generateAndVerifyEnvironmentRef({
              project,
              env: { ...env, referenceUrl: "", referenceAngles: undefined },
              resolvedAdapter,
              imageModel,
              guardrails,
              signal,
            });
            project = envGenRes.project;
          }
        }
        ch = project.chapters.find((c) => c.id === ch.id) || ch;
        const missingSubsGate = detectMissingSubLandmarksForChapter(project, ch);
        for (const item of missingSubsGate) {
          if (signal?.aborted) break;
          const env = project.environments.find((e) => e.id === item.envId);
          if (!env) continue;
          const existingSub = (env.subLandmarks || []).find(
            (s) => s.id === item.subLandmark.id || s.name === item.subLandmark.name,
          );
          if (existingSub?.referenceUrl && gateValidUrls.has(existingSub.referenceUrl.trim())) continue;
          project = await generateAndVerifySubLandmarkRef({
            project,
            env,
            subLandmark: existingSub ? { ...existingSub, referenceUrl: "" } : item.subLandmark,
            resolvedAdapter,
            imageModel,
            guardrails,
            signal,
          });
        }
        ch = project.chapters.find((c) => c.id === ch.id) || ch;
        const propGateState = collectAndBindChapterPropCards(project, ch);
        project = propGateState.project;
        ch = propGateState.chapter;
        for (const propId of propGateState.usedPropIds.slice(0, 6)) {
          if (signal?.aborted) break;
          const propObj = (project.propCards || []).find((pr) => pr.id === propId);
          if (!propObj) continue;
          if (propObj.heroImageUrl && gateValidUrls.has(propObj.heroImageUrl.trim())) continue;
          project = await generateAndVerifyPropHeroRef({
            project,
            prop: { ...propObj, heroImageUrl: "" },
            resolvedAdapter,
            imageModel,
            guardrails,
            signal,
          });
        }
        ch = project.chapters.find((c) => c.id === ch.id) || ch;
        targets = targets.map((t) => ch.panels.find((item) => item.id === t.id) || t);
      }

      // Pre-register chapter, panels, environments, propCards, and subLandmarks on server disk BEFORE image-preview writes
      await commitProjectToServer(project, "pre-panel-render");

      let currentPanels = [...ch.panels];
      let renderedCount = 0;
      let qcPassedCount = 0;
      let qcRescuedCount = 0;
      let failedCount = 0;
      const renderedPanels: Array<{ id: string; orderIndex: number; imageUrl?: string; qcScore?: number; error?: string }> = [];

      if (imageProviderId === "gemini-web-bridge") {
        const candidateUrlsForPanels: string[] = [];
        for (const c of project.characters) if (c.portraitUrl) candidateUrlsForPanels.push(c.portraitUrl);
        for (const e of project.environments) {
          if (e.referenceUrl) candidateUrlsForPanels.push(e.referenceUrl);
          if (e.referenceAngles?.establishing) candidateUrlsForPanels.push(e.referenceAngles.establishing);
          if (e.referenceAngles?.reverse) candidateUrlsForPanels.push(e.referenceAngles.reverse);
          if (e.referenceAngles?.depth) candidateUrlsForPanels.push(e.referenceAngles.depth);
          for (const sl of e.subLandmarks || []) if (sl.referenceUrl) candidateUrlsForPanels.push(sl.referenceUrl);
        }
        for (const pr of project.propCards || []) if (pr.heroImageUrl) candidateUrlsForPanels.push(pr.heroImageUrl);
        const verifiedPanelRefSet = await verifyProjectImageUrls(candidateUrlsForPanels, signal);

        for (const pan of targets) {
          if (signal?.aborted) break;
          const compiled = compilePanelPrompt(project, pan, ch);
          // Cap to top 2 visible characters + 1 environment + 1 subLandmark/prop (max 4 verified refs for speed & character consistency)
          const prioritizedChars = prioritizePanelCharacters(project, pan).slice(0, 2);
          const references: Array<{
            name: string;
            kind: "character" | "environment" | "prop" | "subLandmark" | "pose";
            url: string;
          }> = [];
          for (const c of prioritizedChars) {
            if (c.portraitUrl && verifiedPanelRefSet.has(c.portraitUrl.trim())) {
              references.push({
                name: c.canonicalName,
                kind: "character" as const,
                url: c.portraitUrl,
              });
            }
          }
          const env = project.environments.find((e) => e.id === pan.environmentId);
          const chosenAngle = resolveEnvironmentAngleForPanel(
            pan.shotType,
            pan.cameraAngle,
            pan.blockingAxis,
            pan.action,
            pan.environmentAngle,
          );
          if (env) {
            const angleUrl = env.referenceAngles?.[chosenAngle];
            const envUrl =
              (angleUrl && verifiedPanelRefSet.has(angleUrl.trim()) ? angleUrl : "") ||
              (env.referenceUrl && verifiedPanelRefSet.has(env.referenceUrl.trim()) ? env.referenceUrl : "");
            if (envUrl) {
              references.push({
                name: `${env.name}-${chosenAngle}`,
                kind: "environment",
                url: envUrl,
              });
            }
            const subLm = pan.subLandmarkId
              ? env.subLandmarks?.find((sl) => sl.id === pan.subLandmarkId)
              : undefined;
            if (subLm?.referenceUrl && verifiedPanelRefSet.has(subLm.referenceUrl.trim()) && references.length < 4) {
              references.push({
                name: subLm.name,
                kind: "subLandmark",
                url: subLm.referenceUrl,
              });
            }
          }
          if (pan.activePropId && references.length < 4) {
            const prop = (project.propCards || []).find((pr) => pr.id === pan.activePropId);
            if (prop?.heroImageUrl && verifiedPanelRefSet.has(prop.heroImageUrl.trim())) {
              references.push({
                name: prop.name,
                kind: "prop",
                url: prop.heroImageUrl,
              });
            }
          }
          const matchedPose = matchBestPoseReferenceForPanel(project, pan, prioritizedChars[0]?.id);
          if (matchedPose?.url && verifiedPanelRefSet.has(matchedPose.url.trim()) && references.length < 4) {
            references.push({
              name: matchedPose.label || matchedPose.name,
              kind: "pose",
              url: matchedPose.url,
            });
          }
          const dialogueSummary = (pan.bubbles || [])
            .map((b) => `${b.speaker}: ${b.text}`)
            .join("\n");
          const scriptSummary = [
            `Panel #${pan.orderIndex} (${pan.shotType} · ${pan.cameraAngle})`,
            pan.action,
            pan.poseDirective ? `Pose: ${pan.poseDirective}` : "",
            dialogueSummary ? `Dialogues:\n${dialogueSummary}` : "",
          ]
            .filter(Boolean)
            .join("\n");
          await postJson(
            "/api/bridge/jobs",
            {
              projectId: project.id,
              chapterId: ch.id,
              panelId: pan.id,
              panelOrder: pan.orderIndex,
              prompt: compiled.precisionPrompt || compiled.structuredText,
              compactPrompt: compiled.compactImagePrompt,
              negativePrompt: compiled.precisionNegative || compiled.negativePrompt,
              scriptSummary,
              aspectRatio: pan.panelFormat === "wide" ? "16:9" : pan.panelFormat === "square" ? "1:1" : "2:3",
              references: references.slice(0, 4),
            },
            signal,
          );
          renderedCount += 1;
        }
        return {
          output: {
            chapterNumber,
            renderedCount,
            mode: "gemini-web-bridge",
            note: `أُرسلت ${renderedCount} لوحة إلى طابور جسر المتصفح الشامل بنجاح.`,
          },
          updatedProject: project,
          activeOutputPort: "main",
          status: "done",
          subSteps: doneSteps(node.subSteps, {
            "prep-batches": `${renderedCount} لوحة مستهدفة`,
            "render-pass": `أُرسلت ${renderedCount} لوحة إلى جسر المتصفح الشامل`,
            "check-quality": "جاهزة للتنفيذ التلقائي عبر الإضافة",
          }),
          itemCount: renderedCount,
          durationMs: Date.now() - startedAt,
        };
      }

      const inspectRenderedPanel = async (
        panState: StoryboardPanel,
        imgUrl: string,
        charRefsPayload: Array<{ id: string; name: string; url: string; sheetLayout?: string; entityType?: string }>,
        envRefPayload: { id: string; name: string; url: string; sheetMode?: string; angleKey?: string; alreadySingleAngle?: boolean } | null,
        subRefPayload: { id: string; name: string; url: string } | null,
        compiledBundle: ReturnType<typeof compilePanelPrompt>,
        retryCountValue: number,
      ): Promise<{ audit: PanelQualityAudit; recommendedRecovery: string } | null> => {
        try {
          const qcRes = await postJson<{
            ok?: boolean;
            audit?: PanelQualityAudit;
            recommendedRecovery?: string;
          }>(
            "/api/studio/inspect-panel",
            {
              panelImageUrl: imgUrl,
              projectId: project.id,
              chapterId: ch.id,
              panelId: panState.id,
              characterReferences: charRefsPayload,
              environmentReference: envRefPayload,
              subLandmarkReference: subRefPayload,
              expectedOutfitSummary: compiledBundle.outfitLockSummary || "",
              expectedLandmarks: compiledBundle.mandatoryLandmarks || [],
              physicsMode: compiledBundle.physicsMode || "grounded",
              actionText: panState.action || "",
              poseDirective: panState.poseDirective || "",
              handAndPropAction: panState.handAndPropAction || "",
              retryCount: retryCountValue,
            },
            signal,
          );
          if (qcRes.audit) {
            return {
              audit: qcRes.audit,
              recommendedRecovery: qcRes.recommendedRecovery || "none",
            };
          }
          return null;
        } catch (qcErr) {
          if (qcErr instanceof WorkflowApiError && qcErr.creditExhausted) {
            throw new WorkflowHardStopError(
              `توقف الفحص البصري فوراً عند اللوحة ${panState.orderIndex} بسبب نفاد الرصيد أو الحصة (${qcErr.status}): ${qcErr.message}`,
              replaceChapter(project, { ...ch, panels: currentPanels }),
              qcErr.status,
              true,
            );
          }
          return null;
        }
      };

      for (const pan of targets) {
        if (signal?.aborted) break;
        const routeDecision = resolveHybridPanelRoute(pan, ch, imageProviderId, {
          enableHybridRouting: p.enableHybridRouting !== false,
          economicalSplitOnly: Boolean(p.hybridEconomicalSplit),
          fallbackImageModel: imageModel,
        });
        const activeAdapter = routeDecision.adapter;
        const activeModel = routeDecision.modelOverride ?? (activeAdapter === resolvedAdapter ? imageModel : undefined);
        const activeCaps = resolveProviderCapabilities(activeAdapter, activeModel);

        const compiled = compilePanelPrompt(project, pan, ch);
        const prioritizedChars = prioritizePanelCharacters(project, pan).slice(0, Math.max(1, activeCaps.maxImageRefs));
        const characterReferences = prioritizedChars
          .filter((c) => Boolean(c.portraitUrl))
          .map((c) => ({
            id: c.id,
            name: c.canonicalName,
            url: c.portraitUrl!,
            sheetLayout: c.sheetLayout || "turnaround-4",
            entityType: c.entityType || "human",
          }));
        const env = project.environments.find((e) => e.id === pan.environmentId);
        const chosenEnvAngle = resolveEnvironmentAngleForPanel(
          pan.shotType,
          pan.cameraAngle,
          pan.blockingAxis,
          pan.action,
          pan.environmentAngle,
        );
        const angleCropUrl = env?.referenceAngles?.[chosenEnvAngle];
        const environmentReference = env?.referenceUrl
          ? {
              id: env.id,
              name: env.name,
              url: angleCropUrl || env.referenceUrl,
              sheetMode: env.sheetMode || "multi-angle-sheet",
              angleKey: chosenEnvAngle,
              alreadySingleAngle: Boolean(angleCropUrl),
            }
          : null;
        const activeSubLandmark =
          env?.subLandmarks?.find((sl) => sl.id === pan.subLandmarkId) ||
          (env?.subLandmarks || []).find((sl) =>
            `${pan.action || ""} ${pan.englishVisualPrompt || ""}`.toLowerCase().includes(sl.name.toLowerCase()),
          );
        const subLandmarkReference =
          activeSubLandmark?.referenceUrl
            ? { id: activeSubLandmark.id, name: activeSubLandmark.name, url: activeSubLandmark.referenceUrl }
            : null;
        const matchedPropCard =
          (pan.activePropId &&
            (project.propCards || []).find((pr) => pr.id === pan.activePropId)) ||
          (project.propCards || []).find((pr) =>
            `${pan.action} ${pan.handAndPropAction || ""}`
              .toLowerCase()
              .includes(pr.name.toLowerCase()),
          ) ||
          null;
        const propReference =
          matchedPropCard?.heroImageUrl && (shouldAttachPropImage(pan, matchedPropCard) || Boolean(pan.activePropId))
            ? {
                id: matchedPropCard.id,
                name: matchedPropCard.name,
                url: matchedPropCard.heroImageUrl,
              }
            : null;
        const matchedPose = matchBestPoseReferenceForPanel(project, pan, prioritizedChars[0]?.id);
        const poseReference = matchedPose
          ? { id: matchedPose.id, name: matchedPose.name, url: matchedPose.url }
          : null;
        const prevSameScenePanel = routeDecision.requiresPreviousPanelRef
          ? currentPanels
              .filter((item) => item.sceneIndex === pan.sceneIndex && item.orderIndex < pan.orderIndex && Boolean(item.imageUrl))
              .sort((a, b) => b.orderIndex - a.orderIndex)[0]
          : undefined;
        const previousPanelReference = prevSameScenePanel?.imageUrl
          ? { orderIndex: prevSameScenePanel.orderIndex, url: prevSameScenePanel.imageUrl }
          : null;

        const aspectRatio =
          pan.panelFormat === "wide"
            ? "16:9"
            : pan.panelFormat === "square"
              ? "1:1"
              : pan.panelFormat === "tall" || pan.panelFormat === "splash"
                ? "9:16"
                : "2:3";
        try {
          const imgRes = await postJson<{
            imageUrl?: string;
            model?: string;
            verifiedBinarySaved?: boolean;
            verifiedBytes?: number;
          }>(
            "/api/providers/image-preview",
            {
              adapter: activeAdapter,
              modelOverride: activeModel,
              promptMode: "precision",
              prompt: compiled.precisionPrompt || compiled.structuredText,
              compactPrompt: compiled.precisionPrompt || compiled.compactImagePrompt,
              negativePrompt: compiled.precisionNegative || compiled.negativePrompt,
              size: resolveChapterSize(ch.standardSize).openaiSize,
              aspectRatio,
              shotType: pan.shotType || "",
              cameraAngle: pan.cameraAngle || "",
              seed: pan.seed,
              strictReferenceLock: project.strictReferenceLock ?? true,
              characterReferences,
              environmentReference,
              subLandmarkReference,
              propReference,
              poseReference,
              previousPanelReference,
              guardrails,
              persistTarget: {
                projectId: project.id,
                kind: "panel-image",
                chapterId: ch.id,
                entityId: pan.id,
              },
            },
            signal,
          );
          const binaryVerified =
            Boolean(imgRes.imageUrl) &&
            imgRes.verifiedBinarySaved !== false &&
            (imgRes.verifiedBytes == null || imgRes.verifiedBytes > 0);
          if (!binaryVerified) {
            throw new WorkflowHardStopError(
              `توقف مسار العمل: اللوحة ${pan.orderIndex} لم تُحفظ كملف صورة صالح على القرص.`,
              replaceChapter(project, {
                ...ch,
                panels: currentPanels.map((item) =>
                  item.id === pan.id
                    ? { ...item, verifiedBinarySaved: false, lastRenderError: "لم تُرجع صورة صالحة على القرص" }
                    : item,
                ),
              }),
              502,
              false,
            );
          }
          renderedCount += 1;
          const now = new Date().toISOString();
          let updatedPanelState: StoryboardPanel = {
            ...pan,
            imageUrl: imgRes.imageUrl!,
            imageUpdatedAt: now,
            modelUsed: imgRes.model || activeModel || pan.modelUsed,
            gateStatus: "generated",
            verifiedBinarySaved: true,
            verifiedBytes: imgRes.verifiedBytes,
            lastRenderError: undefined,
            lastProviderStatus: 200,
            hybridProviderUsed:
              activeAdapter === "gemini-image"
                ? "gemini-image"
                : activeAdapter === "cloudflare-ai"
                  ? "cloudflare-ai"
                  : "other",
          };
          currentPanels = currentPanels.map((item) => (item.id === pan.id ? updatedPanelState : item));

          // Automated Visual QC + Corrective Auto-Redraw & Escalation
          if (p.enableVisualQc !== false) {
            const qc1 = await inspectRenderedPanel(
              updatedPanelState,
              updatedPanelState.imageUrl!,
              characterReferences,
              environmentReference,
              subLandmarkReference,
              compiled,
              updatedPanelState.autoRetryCount || 0,
            );
            if (qc1?.audit) {
              updatedPanelState = {
                ...updatedPanelState,
                qualityAudit: qc1.audit,
                retryBoostHint: qc1.audit.retryBoostHint || updatedPanelState.retryBoostHint,
              };
              currentPanels = currentPanels.map((item) => (item.id === pan.id ? updatedPanelState : item));

              const needsRescue =
                (qc1.audit.verdict === "fail" ||
                  qc1.audit.score < 70 ||
                  qc1.audit.counts?.landmarksMatch === false) &&
                (updatedPanelState.autoRetryCount || 0) < 1;

              if (needsRescue) {
                const rescueHint = toPureEnglishVisualText(
                  qc1.audit.retryBoostHint ||
                    "Enforce exact locked landmarks, clear hand-prop contact, zero extra fingers or coat swaps",
                  "Enforce exact locked landmarks and clean single character anatomy",
                );
                const rescueInputPanel: StoryboardPanel = {
                  ...updatedPanelState,
                  autoRetryCount: 1,
                  retryBoostHint: rescueHint,
                };
                let rescuedUrl: string | undefined;
                let rescuedModel: string | undefined;
                let rescuedBytes: number | undefined;
                let rescuedAdapter = activeAdapter;

                if (
                  qc1.recommendedRecovery === "split-pass" &&
                  pan.characterIds.length >= 2
                ) {
                  try {
                    const splitRes = await postJson<{ ok?: boolean; imageUrl?: string }>(
                      "/api/studio/panel-split-pass",
                      { projectId: project.id, chapterId: ch.id, panelId: pan.id },
                      signal,
                    );
                    if (splitRes.ok && splitRes.imageUrl) {
                      rescuedUrl = splitRes.imageUrl;
                      rescuedModel = "split-pass-compositor";
                    }
                  } catch (splitErr) {
                    if (splitErr instanceof WorkflowApiError && splitErr.creditExhausted) {
                      throw new WorkflowHardStopError(
                        `توقف التصحيح التلقائي فوراً عند اللوحة ${pan.orderIndex} بسبب نفاد الرصيد (${splitErr.status}): ${splitErr.message}`,
                        replaceChapter(project, { ...ch, panels: currentPanels }),
                        splitErr.status,
                        true,
                      );
                    }
                  }
                }

                if (!rescuedUrl) {
                  rescuedAdapter =
                    activeAdapter === "cloudflare-ai" ? "gemini-image" : activeAdapter;
                  const rescueModelOverride =
                    rescuedAdapter === "gemini-image" ? "gemini-3.1-flash-lite-image" : activeModel;
                  const rescueCompiled = compilePanelPrompt(project, rescueInputPanel, ch);
                  const rescueRes = await postJson<{
                    imageUrl?: string;
                    model?: string;
                    verifiedBinarySaved?: boolean;
                    verifiedBytes?: number;
                  }>(
                    "/api/providers/image-preview",
                    {
                      adapter: rescuedAdapter,
                      modelOverride: rescueModelOverride,
                      promptMode: "precision",
                      prompt: rescueCompiled.precisionPrompt || rescueCompiled.structuredText,
                      compactPrompt: rescueCompiled.precisionPrompt || rescueCompiled.compactImagePrompt,
                      negativePrompt: rescueCompiled.precisionNegative || rescueCompiled.negativePrompt,
                      size: resolveChapterSize(ch.standardSize).openaiSize,
                      aspectRatio,
                      shotType: pan.shotType || "",
                      cameraAngle: pan.cameraAngle || "",
                      seed: (pan.seed || 42) + 17,
                      strictReferenceLock: project.strictReferenceLock ?? true,
                      characterReferences,
                      environmentReference,
                      subLandmarkReference,
                      propReference,
                      poseReference,
                      previousPanelReference: null,
                      guardrails,
                      persistTarget: {
                        projectId: project.id,
                        kind: "panel-image",
                        chapterId: ch.id,
                        entityId: pan.id,
                      },
                    },
                    signal,
                  );
                  if (
                    !rescueRes.imageUrl ||
                    rescueRes.verifiedBinarySaved === false ||
                    (rescueRes.verifiedBytes != null && rescueRes.verifiedBytes <= 0)
                  ) {
                    throw new WorkflowHardStopError(
                      `فشل التصحيح التلقائي للوحة ${pan.orderIndex} في حفظ صورة صالحة على القرص.`,
                      replaceChapter(project, { ...ch, panels: currentPanels }),
                      502,
                      false,
                    );
                  }
                  rescuedUrl = rescueRes.imageUrl;
                  rescuedModel = rescueRes.model || rescueModelOverride;
                  rescuedBytes = rescueRes.verifiedBytes;
                }

                if (rescuedUrl) {
                  qcRescuedCount += 1;
                  updatedPanelState = {
                    ...rescueInputPanel,
                    imageUrl: rescuedUrl,
                    imageUpdatedAt: new Date().toISOString(),
                    modelUsed: rescuedModel || updatedPanelState.modelUsed,
                    verifiedBinarySaved: true,
                    verifiedBytes: rescuedBytes ?? updatedPanelState.verifiedBytes,
                    hybridProviderUsed:
                      rescuedAdapter === "gemini-image"
                        ? "gemini-image"
                        : rescuedAdapter === "cloudflare-ai"
                          ? "cloudflare-ai"
                          : "other",
                  };
                  const qc2 = await inspectRenderedPanel(
                    updatedPanelState,
                    rescuedUrl,
                    characterReferences,
                    environmentReference,
                    subLandmarkReference,
                    compilePanelPrompt(project, updatedPanelState, ch),
                    1,
                  );
                  if (qc2?.audit) {
                    updatedPanelState = {
                      ...updatedPanelState,
                      qualityAudit: qc2.audit,
                      gateStatus: qc2.audit.verdict === "pass" ? "accepted" : "retried",
                    };
                  } else {
                    updatedPanelState = { ...updatedPanelState, gateStatus: "retried" };
                  }
                  currentPanels = currentPanels.map((item) => (item.id === pan.id ? updatedPanelState : item));
                }
              } else if (qc1.audit.verdict === "pass") {
                qcPassedCount += 1;
                updatedPanelState = { ...updatedPanelState, gateStatus: "accepted" };
                currentPanels = currentPanels.map((item) => (item.id === pan.id ? updatedPanelState : item));
              }
            }
          }

          project = replaceChapter(project, { ...ch, panels: currentPanels });
          await commitProjectToServer(project, `panel:${pan.orderIndex}`);
          renderedPanels.push({
            id: pan.id,
            orderIndex: pan.orderIndex,
            imageUrl: updatedPanelState.imageUrl || undefined,
            qcScore: updatedPanelState.qualityAudit?.score,
          });
        } catch (err) {
          if (err instanceof WorkflowHardStopError) throw err;
          failedCount += 1;
          const apiErr = err instanceof WorkflowApiError ? err : null;
          const msg = err instanceof Error ? err.message : "فشل التوليد";
          const savedPartialPanels = currentPanels.map((item) =>
            item.id === pan.id
              ? {
                  ...item,
                  verifiedBinarySaved: false,
                  lastRenderError: msg,
                  lastProviderStatus: apiErr?.status,
                }
              : item,
          );
          const partialProject = replaceChapter(project, { ...ch, panels: savedPartialPanels });
          throw new WorkflowHardStopError(
            apiErr?.creditExhausted
              ? `توقف التوليد فوراً عند اللوحة ${pan.orderIndex} بسبب نفاد الرصيد أو الحصة (${apiErr.status}): ${msg}`
              : `توقف التوليد فوراً عند اللوحة ${pan.orderIndex}: ${msg}`,
            partialProject,
            apiErr?.status,
            apiErr?.creditExhausted,
          );
        }
      }

      const nextCh: ChapterEntry = { ...ch, panels: currentPanels };
      project = replaceChapter(project, nextCh);
      return {
        output: {
          chapterNumber,
          targetsCount: targets.length,
          renderedCount,
          qcPassedCount,
          qcRescuedCount,
          failedCount,
          renderedPanels,
        },
        updatedProject: project,
        activeOutputPort: "main",
        status: "done",
        subSteps: doneSteps(node.subSteps, {
          "select-panels": `${targets.length} لوحة (بوابة المراجع مفعّلة)`,
          "alloc-refs": `توجيه هجين: ${resolvedAdapter}`,
          "render-exec": `تم توليد ${renderedCount} صورة · تصحيح تلقائي: ${qcRescuedCount}`,
        }),
        itemCount: renderedCount,
        durationMs: Date.now() - startedAt,
      };
    }

    case "gemini_web_bridge": {
      const ensured = ensureChapter(project, chapterNumber);
      project = ensured.project;
      const ch = ensured.chapter;
      if (ch.panels.length === 0) {
        throw new Error("قسم الفصل إلى لوحات أولاً قبل إرسالها لجسر المتصفح الشامل.");
      }
      const maxPanels = Math.min(30, Math.max(1, Number(p.maxPanelsToQueue) || 6));
      const filterMode = String(p.panelFilter || "missing-only");
      const targets = ch.panels
        .filter((pan) => {
          if (filterMode === "missing-only") return !pan.imageUrl;
          if (filterMode === "hero-only") return pan.renderLane === "hero" || pan.panelFormat === "splash";
          return true;
        })
        .slice(0, maxPanels);

      if (targets.length === 0) {
        return {
          output: {
            chapterNumber,
            queuedCount: 0,
            completedCount: 0,
            note: "جميع اللوحات المستهدفة في هذا الفصل تحتوي على صور بالفعل.",
          },
          updatedProject: project,
          activeOutputPort: "main",
          status: "done",
          subSteps: doneSteps(node.subSteps, {
            "pack-refs": "0 لوحات ناقصة",
            "push-queue": "تم التخطي",
            "wait-bridge": "مكتمل مسبقًا",
          }),
          itemCount: 0,
          durationMs: Date.now() - startedAt,
        };
      }

      const targetUrl =
        typeof p.targetUrl === "string" && /^https?:\/\//i.test(p.targetUrl.trim())
          ? p.targetUrl.trim()
          : undefined;
      const captureMode =
        p.captureMode === "downloads-watch" || p.captureMode === "dom-image" || p.captureMode === "auto"
          ? p.captureMode
          : undefined;
      const autoDownloadPanelKit =
        typeof p.autoDownloadPanelKit === "boolean" ? p.autoDownloadPanelKit : undefined;
      const stripMode =
        p.stripMode === "strip-3x"
          ? "strip-3x"
          : p.stripMode === "strip-2x"
            ? "strip-2x"
            : "single";
      const isStripMode = stripMode === "strip-2x" || stripMode === "strip-3x";
      const stripGroupSize: 2 | 3 = stripMode === "strip-3x" ? 3 : 2;
      const expandSinglePanelsTo3x = Boolean(p.expandSinglePanelsTo3x);
      const fixedPanelCount = Math.min(60, Math.max(4, Number(p.fixedPanelCount) || 24));
      let targetHostLabel = "الموقع المستهدف";
      if (targetUrl) {
        try {
          targetHostLabel = new URL(targetUrl).hostname;
        } catch {}
      }

      let activeCh = ch;
      let workingTargets = targets;
      // STRICT SCOPE: Fixed-count silent-beat balancing runs ONLY in strip mode (strip-2x / strip-3x).
      // Standard single-panel 13-panel workflows are NEVER altered.
      if (isStripMode && expandSinglePanelsTo3x && activeCh.panels.length > 0 && activeCh.panels.length !== fixedPanelCount) {
        const balanced = balancePanelsToFixedCount(activeCh.panels, fixedPanelCount);
        activeCh = { ...activeCh, panels: balanced.panels };
        project = replaceChapter(project, activeCh);
        workingTargets = balanced.panels.filter((pan) => {
          if (filterMode === "missing-only") return !pan.imageUrl;
          if (filterMode === "hero-only") return pan.renderLane === "hero" || pan.panelFormat === "splash";
          return true;
        });
        await commitProjectToServer(project, "bridge-strip-balance").catch(() => {});
      }

      const queuedJobs: {
        jobId: string;
        panelId: string;
        panelIds: string[];
        orderIndex: number;
      }[] = [];

      const queueRefUrls: string[] = [];
      for (const c of project.characters) if (c.portraitUrl) queueRefUrls.push(c.portraitUrl);
      for (const e of project.environments) {
        if (e.referenceUrl) queueRefUrls.push(e.referenceUrl);
        if (e.referenceAngles?.establishing) queueRefUrls.push(e.referenceAngles.establishing);
        if (e.referenceAngles?.reverse) queueRefUrls.push(e.referenceAngles.reverse);
        if (e.referenceAngles?.depth) queueRefUrls.push(e.referenceAngles.depth);
        for (const sl of e.subLandmarks || []) if (sl.referenceUrl) queueRefUrls.push(sl.referenceUrl);
      }
      for (const pr of project.propCards || []) if (pr.heroImageUrl) queueRefUrls.push(pr.heroImageUrl);
      const verifiedQueueRefSet = await verifyProjectImageUrls(queueRefUrls, signal);

      if (isStripMode && workingTargets.length >= 2) {
        const maxStripJobs = Math.min(30, Math.max(1, Number(p.maxPanelsToQueue) || 16));
        const groups = groupCompatibleStripPanels(workingTargets, stripGroupSize).slice(0, maxStripJobs);

        for (const group of groups) {
          if (signal?.aborted) break;
          const anchor = group[0];
          const isMulti = group.length >= 2;
          const seq = isMulti ? buildThreePanelSequencePrompt(project, activeCh, group) : null;
          const compiledSingle = !seq ? compilePanelPrompt(project, anchor, activeCh) : null;

          const charIdPool = seq
            ? seq.leadCharacterIds.slice(0, 2)
            : prioritizePanelCharacters(project, anchor).slice(0, 2).map((c) => c.id);
          const references: Array<{
            name: string;
            kind: "character" | "environment" | "prop" | "subLandmark" | "pose";
            url: string;
          }> = [];
          for (const cid of charIdPool) {
            const c = project.characters.find((x) => x.id === cid);
            if (!c?.portraitUrl || !verifiedQueueRefSet.has(c.portraitUrl.trim())) continue;
            references.push({
              name: c.canonicalName,
              kind: "character",
              url: c.portraitUrl,
            });
          }
          const envId = seq?.environmentId || anchor.environmentId;
          const env = project.environments.find((e) => e.id === envId);
          const chosenAngle =
            seq?.environmentAngle ||
            resolveEnvironmentAngleForPanel(
              anchor.shotType,
              anchor.cameraAngle,
              anchor.blockingAxis,
              anchor.action,
              anchor.environmentAngle,
            );
          const rawAngleUrl = env?.referenceAngles?.[chosenAngle];
          const envRefUrl =
            (rawAngleUrl && verifiedQueueRefSet.has(rawAngleUrl.trim()) ? rawAngleUrl : "") ||
            (env?.referenceUrl && verifiedQueueRefSet.has(env.referenceUrl.trim()) ? env.referenceUrl : "");
          if (env && envRefUrl) {
            references.push({
              name: `${env.name}-${chosenAngle}`,
              kind: "environment",
              url: envRefUrl,
            });
          }
          if (env && references.length < 4) {
            const subLm = anchor.subLandmarkId
              ? env.subLandmarks?.find((sl) => sl.id === anchor.subLandmarkId)
              : undefined;
            if (subLm?.referenceUrl && verifiedQueueRefSet.has(subLm.referenceUrl.trim())) {
              references.push({ name: subLm.name, kind: "subLandmark", url: subLm.referenceUrl });
            }
          }
          if (anchor.activePropId && references.length < 4) {
            const prop = (project.propCards || []).find((pr) => pr.id === anchor.activePropId);
            if (prop?.heroImageUrl && verifiedQueueRefSet.has(prop.heroImageUrl.trim())) {
              references.push({ name: prop.name, kind: "prop", url: prop.heroImageUrl });
            }
          }
          const scriptSummary = group
            .map((gp) => {
              const dl = (gp.bubbles || []).map((b) => `${b.speaker}: ${b.text}`).join(" / ");
              return `Frame #${gp.orderIndex}: ${gp.action}${dl ? ` | ${dl}` : ""}`;
            })
            .join("\n");

          const enq = await postJson<{ ok?: boolean; job?: { id: string } }>(
            "/api/bridge/jobs",
            {
              projectId: project.id,
              chapterId: activeCh.id,
              panelId: anchor.id,
              panelOrder: anchor.orderIndex,
              prompt: seq ? seq.fullPrompt : compiledSingle?.precisionPrompt || compiledSingle?.structuredText || "",
              compactPrompt: seq ? seq.compactPrompt : compiledSingle?.compactImagePrompt,
              negativePrompt: seq ? seq.negativePrompt : compiledSingle?.precisionNegative || compiledSingle?.negativePrompt,
              scriptSummary,
              aspectRatio: isMulti ? "9:16" : "2:3",
              targetUrl,
              captureMode,
              autoDownloadPanelKit,
              stripPanelIds: isMulti ? group.map((g) => g.id) : undefined,
              stripCount: isMulti ? (group.length <= 2 ? 2 : 3) : undefined,
              references: references.slice(0, 4),
            },
            signal,
          );
          if (enq.job?.id) {
            queuedJobs.push({
              jobId: enq.job.id,
              panelId: anchor.id,
              panelIds: group.map((g) => g.id),
              orderIndex: anchor.orderIndex,
            });
          }
        }
      } else {
        for (const pan of workingTargets) {
          if (signal?.aborted) break;
          const compiled = compilePanelPrompt(project, pan, activeCh);
          const prioritizedChars = prioritizePanelCharacters(project, pan).slice(0, 2);
          const references: Array<{
            name: string;
            kind: "character" | "environment" | "prop" | "subLandmark" | "pose";
            url: string;
          }> = [];
          for (const c of prioritizedChars) {
            if (!c.portraitUrl || !verifiedQueueRefSet.has(c.portraitUrl.trim())) continue;
            references.push({
              name: c.canonicalName,
              kind: "character",
              url: c.portraitUrl,
            });
          }
          const env = project.environments.find((e) => e.id === pan.environmentId);
          const chosenAngle = resolveEnvironmentAngleForPanel(
            pan.shotType,
            pan.cameraAngle,
            pan.blockingAxis,
            pan.action,
            pan.environmentAngle,
          );
          const rawSingleAngleUrl = env?.referenceAngles?.[chosenAngle];
          const singleEnvRefUrl =
            (rawSingleAngleUrl && verifiedQueueRefSet.has(rawSingleAngleUrl.trim()) ? rawSingleAngleUrl : "") ||
            (env?.referenceUrl && verifiedQueueRefSet.has(env.referenceUrl.trim()) ? env.referenceUrl : "");
          if (env && singleEnvRefUrl) {
            references.push({
              name: `${env.name}-${chosenAngle}`,
              kind: "environment",
              url: singleEnvRefUrl,
            });
          }
          if (env && references.length < 4) {
            const subLm = pan.subLandmarkId
              ? env.subLandmarks?.find((sl) => sl.id === pan.subLandmarkId)
              : undefined;
            if (subLm?.referenceUrl && verifiedQueueRefSet.has(subLm.referenceUrl.trim())) {
              references.push({
                name: subLm.name,
                kind: "subLandmark",
                url: subLm.referenceUrl,
              });
            }
          }
          if (pan.activePropId && references.length < 4) {
            const prop = (project.propCards || []).find((pr) => pr.id === pan.activePropId);
            if (prop?.heroImageUrl && verifiedQueueRefSet.has(prop.heroImageUrl.trim())) {
              references.push({
                name: prop.name,
                kind: "prop",
                url: prop.heroImageUrl,
              });
            }
          }
          const matchedPose = matchBestPoseReferenceForPanel(project, pan, prioritizedChars[0]?.id);
          if (matchedPose?.url && verifiedQueueRefSet.has(matchedPose.url.trim()) && references.length < 4) {
            references.push({
              name: matchedPose.label || matchedPose.name,
              kind: "pose",
              url: matchedPose.url,
            });
          }
          const dialogueSummary = (pan.bubbles || [])
            .map((b) => `${b.speaker}: ${b.text}`)
            .join("\n");
          const scriptSummary = [
            `Panel #${pan.orderIndex} (${pan.shotType} · ${pan.cameraAngle})`,
            pan.action,
            pan.poseDirective ? `Pose: ${pan.poseDirective}` : "",
            dialogueSummary ? `Dialogues:\n${dialogueSummary}` : "",
          ]
            .filter(Boolean)
            .join("\n");
          const aspectRatio =
            pan.panelFormat === "wide"
              ? "16:9"
              : pan.panelFormat === "square"
                ? "1:1"
                : pan.panelFormat === "tall" || pan.panelFormat === "splash"
                  ? "9:16"
                  : "2:3";
          const enq = await postJson<{ ok?: boolean; job?: { id: string } }>(
            "/api/bridge/jobs",
            {
              projectId: project.id,
              chapterId: ch.id,
              panelId: pan.id,
              panelOrder: pan.orderIndex,
              prompt: compiled.precisionPrompt || compiled.structuredText,
              compactPrompt: compiled.compactImagePrompt,
              negativePrompt: compiled.precisionNegative || compiled.negativePrompt,
              scriptSummary,
              aspectRatio,
              targetUrl,
              captureMode,
              autoDownloadPanelKit,
              references: references.slice(0, 4),
            },
            signal,
          );
          if (enq.job?.id) {
            queuedJobs.push({
              jobId: enq.job.id,
              panelId: pan.id,
              panelIds: [pan.id],
              orderIndex: pan.orderIndex,
            });
          }
        }
      }

      const waitForCompletion = p.waitForCompletion !== false;
      if (!waitForCompletion) {
        return {
          output: {
            chapterNumber,
            targetUrl: targetUrl || "default",
            captureMode: captureMode || "auto",
            queuedCount: queuedJobs.length,
            completedCount: 0,
            queuedJobIds: queuedJobs.map((q) => q.jobId),
          },
          updatedProject: project,
          activeOutputPort: "main",
          status: "done",
          subSteps: doneSteps(node.subSteps, {
            "pack-refs": `${queuedJobs.length} لوحة بالمراجع والسكربت`,
            "push-queue": `أُرسلت ${queuedJobs.length} مهمة إلى ${targetHostLabel}`,
            "wait-bridge": "التوليد والالتقاط مستمران عبر الإضافة",
          }),
          itemCount: queuedJobs.length,
          durationMs: Date.now() - startedAt,
        };
      }

      const timeoutMs = Math.min(1800, Math.max(30, Number(p.pollTimeoutSec) || 240)) * 1000;
      const pollStartedAt = Date.now();
      const pollDeadline = pollStartedAt + timeoutMs;
      const queuedIdSet = new Set(queuedJobs.map((q) => q.jobId));
      let quotaPaused = false;
      let quotaReason = "";
      let suggestedAuthUserIndex = 0;
      let extensionConnected: boolean | undefined;
      let lastError: string | null = null;
      let recentLogs: Array<{ at: string; level: "info" | "warn" | "error"; message: string; jobId?: string }> = [];
      let disconnectedBail = false;
      let latestJobs: Array<{
        id: string;
        panelId: string;
        stripPanelIds?: string[];
        status: string;
        resultImageUrl?: string;
        slicedImageUrls?: string[];
        error?: string;
      }> = [];

      while (Date.now() < pollDeadline && !signal?.aborted) {
        const res = await fetch(`/api/bridge/status?projectId=${encodeURIComponent(project.id)}`, { signal });
        if (res.ok) {
          const st = (await res.json()) as {
            extensionConnected?: boolean;
            lastError?: string | null;
            recentLogs?: Array<{ at: string; level: "info" | "warn" | "error"; message: string; jobId?: string }>;
            quotaPaused?: boolean;
            quotaReason?: string;
            suggestedAuthUserIndex?: number;
            recentJobs?: Array<{
              id: string;
              panelId: string;
              stripPanelIds?: string[];
              status: string;
              resultImageUrl?: string;
              slicedImageUrls?: string[];
              error?: string;
            }>;
          };
          extensionConnected = st.extensionConnected;
          lastError = st.lastError || lastError;
          if (Array.isArray(st.recentLogs)) recentLogs = st.recentLogs;
          latestJobs = Array.isArray(st.recentJobs) ? st.recentJobs : [];
          if (st.quotaPaused) {
            quotaPaused = true;
            quotaReason = st.quotaReason || "نفدت حصة الحساب الحالي في الموقع.";
            suggestedAuthUserIndex = Number(st.suggestedAuthUserIndex || 0);
            break;
          }
          const tracked = latestJobs.filter((j) => queuedIdSet.has(j.id));
          const anyProgressed = tracked.some((j) => j.status === "claimed" || j.status === "completed" || j.status === "failed");
          const allFinished =
            tracked.length >= queuedJobs.length &&
            tracked.every((j) => j.status !== "pending" && j.status !== "claimed");
          if (allFinished) break;
          if (
            extensionConnected === false &&
            !anyProgressed &&
            Date.now() - pollStartedAt > 40_000
          ) {
            disconnectedBail = true;
            lastError =
              lastError ||
              `لم ترسل إضافة Chrome (v2.1.0) أي نبضة اتصال خلال 40 ثانية. تأكد من تحميل الإضافة وتفعيل الاستماع وفتح تبويب ${targetHostLabel}.`;
            break;
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 2500));
      }

      // Apply any completed images (including auto-sliced 2/3-panel strips) directly into activeCh panels
      const completedByPanel = new Map<string, string>();
      let failedCount = 0;
      const renderedPanels: { id: string; orderIndex: number; imageUrl?: string; error?: string }[] = [];
      for (const q of queuedJobs) {
        const job = latestJobs.find((j) => j.id === q.jobId);
        if (job?.status === "completed") {
          const slicedUrls = Array.isArray(job.slicedImageUrls) ? job.slicedImageUrls : [];
          const stripIds =
            Array.isArray(job.stripPanelIds) && job.stripPanelIds.length >= 2
              ? job.stripPanelIds
              : q.panelIds;
          if (slicedUrls.length >= 2 && stripIds.length >= 2) {
            for (let i = 0; i < stripIds.length && i < slicedUrls.length; i++) {
              const pid = stripIds[i];
              const purl = slicedUrls[i];
              if (!pid || !purl) continue;
              completedByPanel.set(pid, purl);
              const matchedPan = activeCh.panels.find((p) => p.id === pid);
              renderedPanels.push({
                id: pid,
                orderIndex: matchedPan?.orderIndex ?? q.orderIndex + i,
                imageUrl: purl,
              });
            }
          } else if (job.resultImageUrl) {
            completedByPanel.set(q.panelId, job.resultImageUrl);
            renderedPanels.push({ id: q.panelId, orderIndex: q.orderIndex, imageUrl: job.resultImageUrl });
          }
        } else if (job?.status === "failed") {
          failedCount += 1;
          lastError = lastError || job.error || "فشل توليد إحدى اللوحات عبر إضافة Chrome.";
          renderedPanels.push({ id: q.panelId, orderIndex: q.orderIndex, error: job.error || "فشل التوليد" });
        }
      }

      if (completedByPanel.size > 0) {
        const nowIso = new Date().toISOString();
        const nextPanels = activeCh.panels.map((pan) => {
          const url = completedByPanel.get(pan.id);
          if (!url) return pan;
          return {
            ...pan,
            imageUrl: url,
            imageUpdatedAt: nowIso,
            modelUsed: isStripMode ? `universal-web-bridge-${stripMode}` : "universal-web-bridge",
            gateStatus: "generated" as const,
          };
        });
        project = replaceChapter(project, { ...activeCh, panels: nextPanels });
      }

      if (quotaPaused) {
        return {
          output: {
            chapterNumber,
            quotaPaused: true,
            quotaReason,
            suggestedAuthUserIndex,
            extensionConnected,
            lastError,
            recentLogs: recentLogs.slice(0, 10),
            queuedCount: queuedJobs.length,
            completedCount: completedByPanel.size,
            failedCount,
            renderedPanels,
          },
          updatedProject: project,
          activeOutputPort: "blocked",
          status: "blocked",
          subSteps: doneSteps(node.subSteps, {
            "pack-refs": `${queuedJobs.length} لوحة بالمراجع والسكربت`,
            "push-queue": `مُرسل إلى ${targetHostLabel}`,
            "wait-bridge": `توقف: انتهت الحصة (${completedByPanel.size}/${queuedJobs.length})`,
          }),
          itemCount: completedByPanel.size,
          durationMs: Date.now() - startedAt,
        };
      }

      return {
        output: {
          chapterNumber,
          stripMode,
          targetUrl: targetUrl || "default",
          captureMode: captureMode || "auto",
          queuedCount: queuedJobs.length,
          completedCount: completedByPanel.size,
          totalPanelsInChapter: activeCh.panels.length,
          failedCount,
          extensionConnected,
          lastError,
          recentLogs: recentLogs.slice(0, 10),
          renderedPanels,
        },
        updatedProject: project,
        activeOutputPort: "main",
        status: completedByPanel.size === 0 || failedCount > 0 || disconnectedBail ? "warning" : "done",
        subSteps: doneSteps(node.subSteps, {
          "pack-refs": isStripMode
            ? `${queuedJobs.length} شريط (×${stripGroupSize} ← ${activeCh.panels.length} لوحة ثابتة)`
            : `${queuedJobs.length} لوحة بالمراجع والسكربت`,
          "push-queue": disconnectedBail ? "بانتظار اتصال الإضافة" : `تم التنفيذ عبر ${targetHostLabel}`,
          "wait-bridge": disconnectedBail
            ? "الإضافة غير متصلة — راجع السجل"
            : isStripMode
              ? `قُصّت واستُلمت ${completedByPanel.size} لوحة من ${queuedJobs.length} شريط${failedCount > 0 ? ` · فشل ${failedCount}` : ""}`
              : `استُلمت ${completedByPanel.size}/${queuedJobs.length} صورة${failedCount > 0 ? ` · فشل ${failedCount}` : ""}`,
        }),
        itemCount: completedByPanel.size,
        durationMs: Date.now() - startedAt,
      };
    }

    case "bridge_smoke_test": {
      const targetUrl =
        typeof p.targetUrl === "string" && /^https?:\/\//i.test(p.targetUrl.trim())
          ? p.targetUrl.trim()
          : "https://gemini.google.com/image";
      const testPrompt =
        typeof p.testPrompt === "string" && p.testPrompt.trim()
          ? p.testPrompt.trim()
          : "Place the attached anime traveler character (short dark navy hair, dark teal jacket with gold trim) standing on a vibrant sunset rooftop overlooking a calm coastal city, crisp manhwa lineart, NO text, NO speech bubbles";
      const includeDefaultTestRef = p.includeDefaultTestRef !== false;
      const defaultTestRefUrl = "/assets/bridge-test-ref.jpg";
      const testReferences = includeDefaultTestRef
        ? [{ name: "Default Test Character", kind: "character" as const, url: defaultTestRefUrl }]
        : [];
      const aspectRatio = typeof p.aspectRatio === "string" ? p.aspectRatio : "2:3";
      const captureMode =
        p.captureMode === "downloads-watch" || p.captureMode === "dom-image" || p.captureMode === "auto"
          ? p.captureMode
          : "auto";
      let targetHostLabel = targetUrl;
      try {
        targetHostLabel = new URL(targetUrl).hostname;
      } catch {}

      const testPanelId = `test-${Date.now().toString(36)}`;
      const enq = await postJson<{ ok?: boolean; job?: { id: string } }>(
        "/api/bridge/jobs",
        {
          projectId: project.id,
          chapterId: project.chapters[0]?.id || "test-chapter",
          panelId: testPanelId,
          panelOrder: 1,
          prompt: testPrompt,
          compactPrompt: testPrompt,
          scriptSummary: includeDefaultTestRef
            ? "Bridge Macro Smoke Test (Default character reference attached)"
            : "Bridge Macro Smoke Test (No folder / No refs)",
          aspectRatio,
          targetUrl,
          captureMode,
          autoDownloadPanelKit: false,
          references: testReferences,
        },
        signal,
      );
      const jobId = enq.job?.id;
      if (!jobId) {
        throw new Error("تعذّر إنشاء مهمة اختبار في طابور جسر المتصفح.");
      }

      const timeoutMs = Math.min(300, Math.max(30, Number(p.pollTimeoutSec) || 120)) * 1000;
      const pollStartedAt = Date.now();
      const pollDeadline = pollStartedAt + timeoutMs;
      let extensionConnected: boolean | undefined;
      let lastError: string | null = null;
      let quotaPaused = false;
      let quotaReason = "";
      let suggestedAuthUserIndex = 0;
      let recentLogs: Array<{ at: string; level: "info" | "warn" | "error"; message: string; jobId?: string }> = [];
      let finalJob: { id: string; status: string; resultImageUrl?: string; error?: string } | undefined;
      let disconnectedBail = false;

      while (Date.now() < pollDeadline && !signal?.aborted) {
        const res = await fetch(`/api/bridge/status?projectId=${encodeURIComponent(project.id)}`, { signal });
        if (res.ok) {
          const st = (await res.json()) as {
            extensionConnected?: boolean;
            lastError?: string | null;
            quotaPaused?: boolean;
            quotaReason?: string;
            suggestedAuthUserIndex?: number;
            recentLogs?: Array<{ at: string; level: "info" | "warn" | "error"; message: string; jobId?: string }>;
            recentJobs?: Array<{ id: string; status: string; resultImageUrl?: string; error?: string }>;
          };
          extensionConnected = st.extensionConnected;
          lastError = st.lastError || lastError;
          if (Array.isArray(st.recentLogs)) recentLogs = st.recentLogs;
          if (st.quotaPaused) {
            quotaPaused = true;
            quotaReason = st.quotaReason || "نفدت حصة الحساب الحالي في الموقع.";
            suggestedAuthUserIndex = Number(st.suggestedAuthUserIndex || 0);
            break;
          }
          finalJob = (st.recentJobs || []).find((j) => j.id === jobId);
          if (finalJob && finalJob.status !== "pending" && finalJob.status !== "claimed") {
            break;
          }
          const progressed = finalJob && finalJob.status === "claimed";
          if (extensionConnected === false && !progressed && Date.now() - pollStartedAt > 40_000) {
            disconnectedBail = true;
            lastError =
              lastError ||
              `لم تتصل إضافة Chrome خلال 40 ثانية. تأكد من تفعيل الاستماع داخل الإضافة وفتح تبويب ${targetHostLabel}.`;
            break;
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }

      if (quotaPaused) {
        return {
          output: {
            targetUrl,
            testPrompt,
            quotaPaused: true,
            quotaReason,
            suggestedAuthUserIndex,
            extensionConnected,
            lastError,
            recentLogs: recentLogs.slice(0, 10),
          },
          updatedProject: project,
          activeOutputPort: "blocked",
          status: "blocked",
          subSteps: doneSteps(node.subSteps, {
            "send-test": `أُرسلت إلى ${targetHostLabel}`,
            "wait-result": "توقفت: نفدت حصة الحساب",
            "verify-image": "لم تصل صورة",
          }),
          itemCount: 0,
          durationMs: Date.now() - startedAt,
        };
      }

      const okImage = finalJob?.status === "completed" && Boolean(finalJob.resultImageUrl);
      const errText =
        finalJob?.status === "failed"
          ? finalJob.error || "فشل تنفيذ مهمة الاختبار داخل المتصفح."
          : lastError;

      return {
        output: {
          targetUrl,
          testPrompt,
          captureMode,
          jobId,
          extensionConnected,
          lastError: okImage ? null : errText,
          recentLogs: recentLogs.slice(0, 10),
          imageUrl: okImage ? finalJob?.resultImageUrl : undefined,
          renderedPanels: [
            {
              id: testPanelId,
              orderIndex: 1,
              imageUrl: okImage ? finalJob?.resultImageUrl : undefined,
              error: okImage ? undefined : errText || "انتهت المهلة دون استلام صورة.",
            },
          ],
          note: okImage
            ? `نجح الاختبار! فُتح ${targetHostLabel}، أُرسل النص، وعادت الصورة بنجاح.`
            : errText ||
              `انتهت المهلة دون استلام صورة من ${targetHostLabel} (حالة المهمة: ${finalJob?.status || "unknown"}).`,
        },
        updatedProject: project,
        activeOutputPort: "main",
        status: okImage ? "done" : disconnectedBail || !okImage ? "warning" : "done",
        subSteps: doneSteps(node.subSteps, {
          "send-test": `أُرسلت إلى ${targetHostLabel}`,
          "wait-result": okImage
            ? "تم استلام النتيجة بنجاح"
            : disconnectedBail
              ? "الإضافة غير متصلة"
              : "انتهت المهلة أو فشل الالتقاط",
          "verify-image": okImage ? "صورة الاختبار جاهزة بالأسفل" : "راجع السجل للتفاصيل",
        }),
        itemCount: okImage ? 1 : 0,
        durationMs: Date.now() - startedAt,
      };
    }

    case "vision_qc_gate": {
      const ensured = ensureChapter(project, chapterNumber);
      project = ensured.project;
      const ch = ensured.chapter;
      const rendered = ch.panels
        .filter((pan) => Boolean(pan.imageUrl))
        .slice(0, Math.min(15, Math.max(1, Number(p.maxPanelsToInspect) || 3)));
      if (rendered.length === 0) {
        return {
          output: {
            chapterNumber,
            inspectedCount: 0,
            reviewCount: 0,
            note: "لا توجد صور مولدة بعد للفحص البصري.",
          },
          updatedProject: project,
          activeOutputPort: "pass",
          status: "warning",
          subSteps: doneSteps(node.subSteps, {
            "inspect-vision": "0 صور مولدة",
            "surface-detect": "تم التجاوز",
            "gate-route": "تمرير مبدئي",
          }),
          itemCount: 0,
          durationMs: Date.now() - startedAt,
        };
      }
      let reviewCount = 0;
      let currentPanels = [...ch.panels];
      const reports: { panelId: string; orderIndex: number; verdict: string; summary?: string }[] = [];
      for (const pan of rendered) {
        if (signal?.aborted) break;
        const qc = await postJson<{
          qualityAudit?: StoryboardPanel["qualityAudit"];
        }>(
          "/api/studio/inspect-panel",
          {
            projectId: project.id,
            chapterId: ch.id,
            panelId: pan.id,
            imageUrl: pan.imageUrl,
            panel: pan,
            characters: project.characters,
          },
          signal,
        );
        if (qc.qualityAudit) {
          if (qc.qualityAudit.verdict !== "pass") reviewCount += 1;
          currentPanels = currentPanels.map((item) =>
            item.id === pan.id ? { ...item, qualityAudit: qc.qualityAudit } : item,
          );
          reports.push({
            panelId: pan.id,
            orderIndex: pan.orderIndex,
            verdict: qc.qualityAudit.verdict,
            summary: qc.qualityAudit.summaryAr,
          });
        }
      }
      project = replaceChapter(project, { ...ch, panels: currentPanels });
      return {
        output: {
          chapterNumber,
          inspectedCount: reports.length,
          reviewCount,
          reports,
        },
        updatedProject: project,
        activeOutputPort: reviewCount > 0 ? "review" : "pass",
        status: reviewCount > 0 ? "warning" : "done",
        subSteps: doneSteps(node.subSteps, {
          "inspect-vision": `تم فحص ${reports.length} لوحة`,
          "surface-detect": p.detectSurfaces ? "كشف الشاشات مفعّل" : "متخطى",
          "gate-route": reviewCount > 0 ? `${reviewCount} تحتاج مراجعة` : "جميع اللوحات سليمة",
        }),
        itemCount: reports.length,
        durationMs: Date.now() - startedAt,
      };
    }

    case "bubble_placement_audit": {
      const ensured = ensureChapter(project, chapterNumber);
      project = ensured.project;
      const ch = ensured.chapter;
      if (ch.panels.length === 0) {
        return {
          output: {
            chapterNumber,
            totalPanelsChecked: 0,
            totalAdjustedBubbles: 0,
            multiCharacterPanels: 0,
            mode: String(p.auditMode || "local"),
            warnings: ["لا توجد لوحات في هذا الفصل لتدقيق الفقاعات."],
          },
          updatedProject: project,
          activeOutputPort: "main",
          status: "warning",
          subSteps: doneSteps(node.subSteps, {
            "scan-faces": "0 لوحات متاحة",
            "place-tails": "تم التجاوز",
            "optional-batch": "لم يُطلب",
          }),
          itemCount: 0,
          durationMs: Date.now() - startedAt,
        };
      }

      const rawMode = String(p.auditMode || "local");
      const mode: "local" | "batch-ai" | "hybrid" =
        rawMode === "batch-ai" || rawMode === "hybrid" ? rawMode : "local";
      const respectUserMoved = p.respectUserMoved !== false;
      const charNamesById = new Map<string, string>(
        project.characters.map((c) => [c.id, c.canonicalName]),
      );
      const charProfiles = project.characters.map((c) => ({
        id: c.id,
        name: c.canonicalName,
        portraitUrl: c.portraitUrl || undefined,
        visualHint: `${c.visualFixed?.hair || ""} ${c.visualFixed?.palette || ""}`.trim(),
      }));

      const auditRes = await auditChapterBubbles({
        panels: ch.panels,
        mode,
        characterNamesById: charNamesById,
        characterProfiles: charProfiles,
        respectUserMoved,
        signal,
      });

      const byId = new Map(auditRes.panelResults.map((r) => [r.panelId, r]));
      const auditedAt = new Date().toISOString();
      const nextPanels: StoryboardPanel[] = ch.panels.map((pan) => {
        const res = byId.get(pan.id);
        if (!res) return pan;
        return {
          ...pan,
          bubbles: res.bubbles,
          screenOverlays: res.screenOverlays ?? pan.screenOverlays,
          bubbleAuditSummary: {
            mode: res.mode,
            checkedAt: auditedAt,
            adjustedCount: res.adjustedBubblesCount,
            characterCount: res.characterCountEstimate,
            warnings: res.warnings,
          },
        };
      });

      project = replaceChapter(project, { ...ch, panels: nextPanels });
      const usedBatchAi = auditRes.panelResults.some((r) => r.mode === "batch-ai");

      return {
        output: {
          chapterNumber,
          mode,
          usedBatchAi,
          totalPanelsChecked: auditRes.totalPanelsChecked,
          totalAdjustedBubbles: auditRes.totalAdjustedBubbles,
          multiCharacterPanels: auditRes.multiCharacterPanels,
          warnings: auditRes.warnings,
        },
        updatedProject: project,
        activeOutputPort: "main",
        status: auditRes.warnings.length > 0 ? "warning" : "done",
        subSteps: doneSteps(node.subSteps, {
          "scan-faces": `فحص ${auditRes.totalPanelsChecked} لوحة · ${auditRes.multiCharacterPanels} متعددة الشخصيات`,
          "place-tails": `ضبط ${auditRes.totalAdjustedBubbles} فقاعة/ذيل`,
          "optional-batch": usedBatchAi ? "تم تدقيق دُفعي واحد للفصل" : "مجاني 100% (0 استدعاءات LLM)",
        }),
        itemCount: auditRes.totalAdjustedBubbles || auditRes.totalPanelsChecked,
        durationMs: Date.now() - startedAt,
      };
    }

    case "layer_compositor_bubbles": {
      const ensured = ensureChapter(project, chapterNumber);
      project = ensured.project;
      const ch = ensured.chapter;
      let bubblesTotal = 0;
      const nextPanels = ch.panels.map((pan) => {
        const nextBubbles =
          p.applyMoodStyles !== false
            ? assignDynamicBubbleStylesForPanel({
                bubbles: pan.bubbles || [],
                action: pan.action,
                colorMood: pan.colorMood,
                lighting: pan.lighting,
                shotType: pan.shotType,
                timelineMode: pan.timelineMode,
                genre: project.discovery?.primaryGenre,
                forceReassign: true,
              })
            : pan.bubbles || [];
        bubblesTotal += nextBubbles.length;
        return { ...pan, bubbles: nextBubbles };
      });
      const grain = Math.min(1, Math.max(0, Number(p.paperGrainOpacity ?? 0.12)));
      project = {
        ...replaceChapter(project, { ...ch, panels: nextPanels }),
        paperGrainGlobal: grain,
      };
      return {
        output: {
          chapterNumber,
          panelsStyled: nextPanels.length,
          bubblesTotal,
          paperGrainOpacity: grain,
        },
        updatedProject: project,
        activeOutputPort: "main",
        status: "done",
        subSteps: doneSteps(node.subSteps, {
          "mood-map": `${bubblesTotal} فقاعة مهيأة`,
          "layer-sync": `تخشين الورق ${Math.round(grain * 100)}%`,
        }),
        itemCount: nextPanels.length,
        durationMs: Date.now() - startedAt,
      };
    }

    case "reader_export": {
      const ensured = ensureChapter(project, chapterNumber);
      project = ensured.project;
      const ch = ensured.chapter;
      const renderedCount = ch.panels.filter((pan) => Boolean(pan.imageUrl)).length;
      return {
        output: {
          chapterNumber,
          chapterTitle: ch.title,
          totalPanels: ch.panels.length,
          renderedImages: renderedCount,
          exportFormat: String(p.exportFormat || "webtoon-strip"),
          panels: ch.panels.map((pan) => ({
            id: pan.id,
            orderIndex: pan.orderIndex,
            imageUrl: pan.imageUrl,
            bubblesCount: pan.bubbles?.length || 0,
          })),
        },
        updatedProject: project,
        activeOutputPort: "main",
        status: "done",
        openReader: p.openReaderOnComplete !== false,
        subSteps: doneSteps(node.subSteps, {
          "sync-reader": `${renderedCount}/${ch.panels.length} لوحة جاهزة بالقارئ`,
          "pack-ready": `صيغة: ${String(p.exportFormat || "webtoon-strip")}`,
        }),
        itemCount: ch.panels.length,
        durationMs: Date.now() - startedAt,
      };
    }
  }
}

export function sanitizeStuckRunningNodes(workflow: WorkflowDefinition): {
  workflow: WorkflowDefinition;
  recoveredCount: number;
} {
  let recoveredCount = 0;
  const nodes = workflow.nodes.map((n) => {
    if (n.status !== "running") return n;
    recoveredCount += 1;
    return {
      ...n,
      status: "error" as const,
      error: "توقف التنفيذ بسبب إعادة تحميل الصفحة أو إعادة تشغيل الخادم — يمكنك الاستئناف من هذه العقدة.",
      subSteps: (n.subSteps || []).map((s) =>
        s.status === "running"
          ? { ...s, status: "failed" as const, detail: "توقف بسبب إعادة التحميل/إعادة التشغيل" }
          : s,
      ),
    };
  });
  return recoveredCount > 0 ? { workflow: { ...workflow, nodes }, recoveredCount } : { workflow, recoveredCount: 0 };
}

export async function executeWorkflowDAG(params: {
  workflow: WorkflowDefinition;
  project: StudioProject;
  startNodeId?: string;
  onlySingleNode?: boolean;
  resetAll?: boolean;
  onProgress: (nextWorkflow: WorkflowDefinition, nextProject: StudioProject) => void;
  onOpenReader?: () => void;
  signal?: AbortSignal;
}): Promise<{ workflow: WorkflowDefinition; project: StudioProject }> {
  let currentWorkflow: WorkflowDefinition = {
    ...params.workflow,
    nodes: params.workflow.nodes.map((n) => {
      if (params.onlySingleNode && n.id !== params.startNodeId) return n;
      if (params.startNodeId) {
        if (n.id === params.startNodeId) {
          return { ...n, status: n.disabled ? "skipped" : "idle", error: undefined };
        }
        return n;
      }
      if (params.resetAll) {
        return {
          ...n,
          status: n.disabled ? "skipped" : "idle",
          error: undefined,
          lastOutput: undefined,
          subSteps: (n.subSteps || []).map((s) => ({ ...s, status: "pending", detail: undefined })),
        };
      }
      // Default: Resume from last successful node (always preserve "done" nodes across reload/restart)
      if (n.status === "done" || (n.status === "skipped" && n.disabled)) {
        return n;
      }
      return {
        ...n,
        status: n.disabled ? "skipped" : "idle",
        error: undefined,
      };
    }),
  };
  let currentProject = params.project;
  params.onProgress(currentWorkflow, currentProject);

  // Build reachable node list from startNodeId (or triggers)
  const visited = new Set<string>();
  const queue: string[] = [];

  if (params.startNodeId) {
    queue.push(params.startNodeId);
  } else if (params.resetAll) {
    const incomingCount = new Map<string, number>();
    for (const n of currentWorkflow.nodes) incomingCount.set(n.id, 0);
    for (const e of currentWorkflow.edges) {
      incomingCount.set(e.targetNodeId, (incomingCount.get(e.targetNodeId) || 0) + 1);
    }
    const roots = currentWorkflow.nodes.filter((n) => (incomingCount.get(n.id) || 0) === 0);
    if (roots.length > 0) {
      roots.forEach((r) => queue.push(r.id));
    } else if (currentWorkflow.nodes[0]) {
      queue.push(currentWorkflow.nodes[0].id);
    }
  } else {
    // Resume mode queue: Find nodes not yet done whose parents are done/skipped
    const readyToResume = currentWorkflow.nodes.filter((n) => {
      if (n.status === "done" || n.status === "skipped") return false;
      const parents = currentWorkflow.edges
        .filter((e) => e.targetNodeId === n.id)
        .map((e) => currentWorkflow.nodes.find((nd) => nd.id === e.sourceNodeId))
        .filter(Boolean);
      const allParentsDone = parents.every((p) => p?.status === "done" || p?.status === "skipped");
      return allParentsDone || parents.length === 0;
    });

    if (readyToResume.length > 0) {
      readyToResume.forEach((r) => queue.push(r.id));
    } else {
      const incomingCount = new Map<string, number>();
      for (const n of currentWorkflow.nodes) incomingCount.set(n.id, 0);
      for (const e of currentWorkflow.edges) {
        incomingCount.set(e.targetNodeId, (incomingCount.get(e.targetNodeId) || 0) + 1);
      }
      const roots = currentWorkflow.nodes.filter((n) => (incomingCount.get(n.id) || 0) === 0);
      roots.forEach((r) => queue.push(r.id));
    }
  }

  // BFS-style topological wave ensuring upstream dependencies in reachable subgraph complete first
  const reachable = new Set<string>();
  const discover = [...queue];
  while (discover.length > 0) {
    const id = discover.shift()!;
    if (reachable.has(id)) continue;
    reachable.add(id);
    if (!params.onlySingleNode) {
      for (const e of currentWorkflow.edges) {
        if (e.sourceNodeId === id && !reachable.has(e.targetNodeId)) {
          discover.push(e.targetNodeId);
        }
      }
    }
  }

  // Detect sequential multi-chapter batch mode (batch_trigger root with > 1 chapters when running full DAG)
  const batchRoot = !params.onlySingleNode && !params.startNodeId
    ? currentWorkflow.nodes.find((n) => n.type === "batch_trigger" && !n.disabled && reachable.has(n.id))
    : undefined;

  const runSinglePass = async (opts: {
    waveQueue: string[];
    waveReachable: Set<string>;
    chapterNumberOverride?: number;
  }): Promise<{ stoppedReason?: "aborted" | "blocked" | "error" }> => {
    const visited = new Set<string>();
    const readyQueue = [...opts.waveQueue];
    let stoppedReason: "aborted" | "blocked" | "error" | undefined;

    while (readyQueue.length > 0) {
      if (params.signal?.aborted) {
        stoppedReason = "aborted";
        break;
      }
      const nodeId = readyQueue.shift()!;
      if (visited.has(nodeId)) continue;

      if (!params.onlySingleNode) {
        const pendingParent = currentWorkflow.edges.some((e) => {
          if (e.targetNodeId !== nodeId) return false;
          if (!opts.waveReachable.has(e.sourceNodeId)) return false;
          if (visited.has(e.sourceNodeId)) return false;
          const parentNode = currentWorkflow.nodes.find((n) => n.id === e.sourceNodeId);
          if (parentNode?.status === "done" || parentNode?.status === "skipped") return false;
          return true;
        });
        if (pendingParent) {
          readyQueue.push(nodeId);
          if (readyQueue.every((id) => visited.has(id))) break;
          const allRemainingPending = readyQueue.every((candId) =>
            currentWorkflow.edges.some((e) => {
              if (e.targetNodeId !== candId) return false;
              if (!opts.waveReachable.has(e.sourceNodeId)) return false;
              if (visited.has(e.sourceNodeId)) return false;
              const parentNode = currentWorkflow.nodes.find((n) => n.id === e.sourceNodeId);
              if (parentNode?.status === "done" || parentNode?.status === "skipped") return false;
              return true;
            }),
          );
          if (!allRemainingPending) continue;
        }
      }

      visited.add(nodeId);
      const node = currentWorkflow.nodes.find((n) => n.id === nodeId);
      if (!node) continue;

      const upstreamInput = getUpstreamNodeInputs(currentWorkflow, nodeId);

      if (node.disabled) {
        currentWorkflow = {
          ...currentWorkflow,
          nodes: currentWorkflow.nodes.map((n) =>
            n.id === nodeId
              ? {
                  ...n,
                  status: "skipped",
                  lastInput: upstreamInput,
                  lastOutput: upstreamInput,
                }
              : n,
          ),
        };
        params.onProgress(currentWorkflow, currentProject);
        if (!params.onlySingleNode) {
          for (const e of currentWorkflow.edges) {
            if (e.sourceNodeId === nodeId && !visited.has(e.targetNodeId)) {
              readyQueue.push(e.targetNodeId);
            }
          }
        }
        continue;
      }

      currentWorkflow = {
        ...currentWorkflow,
        nodes: currentWorkflow.nodes.map((n) =>
          n.id === nodeId
            ? {
                ...n,
                status: "running",
                lastInput: upstreamInput,
                error: undefined,
                subSteps: (n.subSteps || []).map((s, idx) => ({
                  ...s,
                  status: idx === 0 ? "running" : "pending",
                })),
              }
            : n,
        ),
      };
      params.onProgress(currentWorkflow, currentProject);

      try {
        const outcome = await executeSingleWorkflowNode({
          node,
          project: currentProject,
          upstreamInput,
          chapterNumberOverride: opts.chapterNumberOverride,
          signal: params.signal,
        });
        currentProject = outcome.updatedProject;
        currentWorkflow = {
          ...currentWorkflow,
          lastRunAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          nodes: currentWorkflow.nodes.map((n) =>
            n.id === nodeId
              ? {
                  ...n,
                  status: outcome.status,
                  lastInput: upstreamInput,
                  lastOutput: outcome.output,
                  subSteps: outcome.subSteps,
                  itemCount: outcome.itemCount,
                  durationMs: outcome.durationMs,
                  lastRunAt: new Date().toISOString(),
                }
              : n,
          ),
        };
        params.onProgress(currentWorkflow, currentProject);
        await commitProjectToServer(currentProject, `node:${node.type}`);
        if (outcome.openReader && params.onOpenReader) {
          params.onOpenReader();
        }
        if (outcome.status === "blocked") {
          stoppedReason = "blocked";
        }
        if (!params.onlySingleNode) {
          const nextEdges = currentWorkflow.edges.filter(
            (e) =>
              e.sourceNodeId === nodeId &&
              (e.sourcePort === outcome.activeOutputPort ||
                (outcome.activeOutputPort === "main" && !e.sourcePort)),
          );
          for (const e of nextEdges) {
            if (!visited.has(e.targetNodeId)) {
              readyQueue.push(e.targetNodeId);
            }
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "فشل تنفيذ العقدة.";
        if (err instanceof WorkflowHardStopError && err.updatedProject) {
          currentProject = err.updatedProject;
        }
        await commitProjectToServer(currentProject, `node-error:${node.type}`);
        stoppedReason = "error";
        currentWorkflow = {
          ...currentWorkflow,
          nodes: currentWorkflow.nodes.map((n) =>
            n.id === nodeId
              ? {
                  ...n,
                  status: "error",
                  error: msg,
                  subSteps: (n.subSteps || []).map((s) =>
                    s.status === "running" ? { ...s, status: "failed", detail: msg } : s,
                  ),
                }
              : n,
          ),
        };
        params.onProgress(currentWorkflow, currentProject);
        break;
      }
    }

    return { stoppedReason };
  };

  if (batchRoot) {
    // 1. Run batch_trigger once to establish the sequential queue of chapters
    await runSinglePass({
      waveQueue: [batchRoot.id],
      waveReachable: new Set([batchRoot.id]),
    });
    const updatedTrigger = currentWorkflow.nodes.find((n) => n.id === batchRoot.id);
    const batchOut = (updatedTrigger?.lastOutput || {}) as Record<string, unknown>;
    const chapterNumbers = Array.isArray(batchOut.chapterNumbers)
      ? (batchOut.chapterNumbers as number[])
      : [];

    if (chapterNumbers.length > 0 && !params.signal?.aborted) {
      const downstreamRoots = currentWorkflow.edges
        .filter((e) => e.sourceNodeId === batchRoot.id)
        .map((e) => e.targetNodeId);
      const downstreamReachable = new Set<string>();
      const disc = [...downstreamRoots];
      while (disc.length > 0) {
        const id = disc.shift()!;
        if (downstreamReachable.has(id)) continue;
        downstreamReachable.add(id);
        for (const e of currentWorkflow.edges) {
          if (e.sourceNodeId === id && !downstreamReachable.has(e.targetNodeId)) {
            disc.push(e.targetNodeId);
          }
        }
      }

      const prevQueue = (batchOut.chapterQueue || {}) as {
        completedChapters?: number[];
        currentChapter?: number | null;
      };
      const priorCompleted = !params.resetAll && Array.isArray(prevQueue.completedChapters)
        ? prevQueue.completedChapters.filter((ch) => chapterNumbers.includes(ch))
        : [];
      const completedChapters: number[] = [...priorCompleted];
      const completedSet = new Set(completedChapters);
      const resumeCurrentCh = !params.resetAll ? prevQueue.currentChapter : null;
      const failedChapters: number[] = [];
      for (let idx = 0; idx < chapterNumbers.length; idx++) {
        if (params.signal?.aborted) break;
        const chNum = chapterNumbers[idx];
        if (completedSet.has(chNum)) continue;
        const pendingChapters = chapterNumbers.slice(idx + 1).filter((ch) => !completedSet.has(ch));
        const isResumingSameChapter =
          !params.resetAll && resumeCurrentCh === chNum;
        // Only reset downstream nodes when advancing to a NEW chapter (preserve done nodes when resuming same chapter!)
        currentWorkflow = {
          ...currentWorkflow,
          nodes: currentWorkflow.nodes.map((n) => {
            if (n.id === batchRoot.id) {
              return {
                ...n,
                lastOutput: {
                  ...batchOut,
                  chapterNumber: chNum,
                  chapterQueue: {
                    total: chapterNumbers.length,
                    currentChapter: chNum,
                    completedChapters: [...completedChapters],
                    pendingChapters,
                    failedChapters: [...failedChapters],
                  },
                },
              };
            }
            if (downstreamReachable.has(n.id)) {
              if (isResumingSameChapter && n.status === "done") return n;
              return {
                ...n,
                status: n.disabled ? "skipped" : "idle",
                error: undefined,
                subSteps: (n.subSteps || []).map((s) => ({ ...s, status: "pending", detail: undefined })),
              };
            }
            return n;
          }),
        };
        params.onProgress(currentWorkflow, currentProject);

        const passRes = await runSinglePass({
          waveQueue: downstreamRoots,
          waveReachable: downstreamReachable,
          chapterNumberOverride: chNum,
        });
        if (passRes.stoppedReason === "error" || passRes.stoppedReason === "blocked" || passRes.stoppedReason === "aborted") {
          failedChapters.push(chNum);
          currentWorkflow = {
            ...currentWorkflow,
            nodes: currentWorkflow.nodes.map((n) =>
              n.id === batchRoot.id
                ? {
                    ...n,
                    status: passRes.stoppedReason === "blocked" ? "blocked" : "warning",
                    lastOutput: {
                      ...batchOut,
                      chapterQueue: {
                        total: chapterNumbers.length,
                        currentChapter: null,
                        completedChapters: [...completedChapters],
                        pendingChapters,
                        failedChapters: [...failedChapters],
                      },
                    },
                  }
                : n,
            ),
          };
          params.onProgress(currentWorkflow, currentProject);
          break;
        }
        completedChapters.push(chNum);
      }

      if (completedChapters.length === chapterNumbers.length) {
        currentWorkflow = {
          ...currentWorkflow,
          nodes: currentWorkflow.nodes.map((n) =>
            n.id === batchRoot.id
              ? {
                  ...n,
                  status: "done",
                  lastOutput: {
                    ...batchOut,
                    chapterQueue: {
                      total: chapterNumbers.length,
                      currentChapter: null,
                      completedChapters,
                      pendingChapters: [],
                      failedChapters,
                    },
                  },
                }
              : n,
          ),
        };
        params.onProgress(currentWorkflow, currentProject);
      }
      return { workflow: currentWorkflow, project: currentProject };
    }
  }

  await runSinglePass({
    waveQueue: queue,
    waveReachable: reachable,
  });

  return { workflow: currentWorkflow, project: currentProject };
}

function getFallbackReferenceDataUrl(name: string, kind: "character" | "environment" | "prop"): string {
  const bg = kind === "character" ? "#1e1b4b" : kind === "environment" ? "#064e3b" : "#78350f";
  const fg = kind === "character" ? "#818cf8" : kind === "environment" ? "#34d399" : "#fbbf24";
  const label = kind === "character" ? "شخصية" : kind === "environment" ? "مكان" : "عنصر";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
    <rect width="512" height="512" fill="${bg}" />
    <circle cx="256" cy="200" r="90" fill="${fg}" opacity="0.2" />
    <text x="256" y="220" font-family="sans-serif" font-size="72" fill="${fg}" font-weight="bold" text-anchor="middle">${(name || "Sifr").slice(0, 2).toUpperCase()}</text>
    <text x="256" y="340" font-family="sans-serif" font-size="32" fill="#ffffff" text-anchor="middle">${name || "مرجع"}</text>
    <text x="256" y="390" font-family="sans-serif" font-size="20" fill="${fg}" text-anchor="middle">${label} — استوديو سِفر</text>
  </svg>`;
  return `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`;
}

