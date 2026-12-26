import { normalizeArabicEntityKey } from "./bibleExtractor";
import { extractOffscreenMentionedCharacters, stripOffscreenMentionClauses } from "./chapterAutoBinder";
import type {
  ChapterEntry,
  CharacterEntry,
  DialogueBubble,
  EnvironmentAngleChoice,
  GraspArchetype,
  PropCard,
  ScreenOverlaySpec,
  StoryboardPanel,
  StructuredDraftBeat,
  StructuredDraftDialogueLine,
  StudioProject,
} from "../types/studio";

const ALLOWED_ANGLES = new Set<EnvironmentAngleChoice>(["auto", "establishing", "reverse", "depth"]);
const ALLOWED_GRASPS = new Set<GraspArchetype>(["pinch", "palm-cradle", "power-grip", "flat-brace", "paper-edge", "rest"]);
const ALLOWED_OVERLAY_KINDS = new Set<NonNullable<StructuredDraftBeat["screenOrDocumentContent"]>["kind"]>([
  "chat",
  "call",
  "notification",
  "document",
  "map",
  "clock",
  "cctv",
]);

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function strArr(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((item) => str(item)).filter(Boolean);
}

function matchCharByName(characters: CharacterEntry[], name: string): CharacterEntry | undefined {
  const key = normalizeArabicEntityKey(name);
  if (!key) return undefined;
  const exact = characters.find(
    (c) =>
      normalizeArabicEntityKey(c.canonicalName) === key ||
      (Array.isArray(c.aliases) ? c.aliases : []).some((a) => normalizeArabicEntityKey(a) === key),
  );
  if (exact) return exact;
  const first = key.split(" ")[0];
  if (first.length >= 2) {
    const partial = characters.filter(
      (c) => normalizeArabicEntityKey(c.canonicalName).split(" ")[0] === first,
    );
    if (partial.length === 1) return partial[0];
  }
  return undefined;
}

function samePersonName(a: string, b: string): boolean {
  const ka = normalizeArabicEntityKey(a);
  const kb = normalizeArabicEntityKey(b);
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  const fa = ka.split(" ")[0];
  const fb = kb.split(" ")[0];
  return fa.length >= 2 && fa === fb;
}

export function inferGraspFromPropText(text: string): GraspArchetype {
  const t = text.toLowerCase();
  if (/هاتف|جوال|موبايل|phone|device|كأس|كوب|فانوس|lantern|cup/.test(t)) return "palm-cradle";
  if (/تذكرة|ورقة|ملف|رسالة|دفتر|مذكرة|خريطة|ticket|paper|file|note|folder|document/.test(t)) return "paper-edge";
  if (/سيف|عصا|مصباح|مفتاح|مفك|سلاح|sword|knife|flashlight|weapon|hammer/.test(t)) return "power-grip";
  if (/ساعة|خاتم|عملة|زر|دبوس|مسمار|watch|ring|coin|pin|pinch/.test(t)) return "pinch";
  if (/جدار|باب|طاولة|حقيبة|door|table|wall|brace/.test(t)) return "flat-brace";
  return "rest";
}

/**
 * Normalizes structured draft beats returned by ANY LLM model so Draft -> Storyboard
 * extraction stays deterministic and never promotes offscreen message senders into cast.
 */
export function normalizeStructuredDraftBeats(
  rawBeats: unknown,
  characters: CharacterEntry[] = [],
  fallbackLocation = "",
): StructuredDraftBeat[] {
  if (!Array.isArray(rawBeats)) return [];

  return rawBeats
    .map((item, idx): StructuredDraftBeat | null => {
      if (!item || typeof item !== "object") return null;
      const b = item as Record<string, unknown>;

      const foreground = str(b.foreground);
      const midground = str(b.midground);
      const background = str(b.background);
      const activeHandAndProp = str(b.activeHandAndProp);
      const combinedVisual = `${foreground} ${midground} ${background} ${activeHandAndProp}`;

      const rawScreen = b.screenOrDocumentContent && typeof b.screenOrDocumentContent === "object"
        ? (b.screenOrDocumentContent as Record<string, unknown>)
        : null;
      const screenKindRaw = rawScreen ? str(rawScreen.kind) : "";
      const screenBody = rawScreen ? str(rawScreen.bodyAr) : "";
      const screenSender = rawScreen ? str(rawScreen.sender) : "";
      const screenOrDocumentContent: StructuredDraftBeat["screenOrDocumentContent"] =
        rawScreen && screenBody
          ? {
              kind: ALLOWED_OVERLAY_KINDS.has(screenKindRaw as NonNullable<StructuredDraftBeat["screenOrDocumentContent"]>["kind"])
                ? (screenKindRaw as NonNullable<StructuredDraftBeat["screenOrDocumentContent"]>["kind"])
                : "chat",
              sender: screenSender || undefined,
              title: str(rawScreen.title) || undefined,
              bodyAr: screenBody,
              attachmentNote: str(rawScreen.attachmentNote) || undefined,
              timestampText: str(rawScreen.timestampText) || undefined,
            }
          : null;

      // Collect offscreen/mentioned characters from explicit list, screen sender, and offscreen text clauses
      const offscreenSet = new Set<string>(strArr(b.mentionedOffscreenCharacters));
      if (screenSender) offscreenSet.add(screenSender);
      for (const detected of extractOffscreenMentionedCharacters(
        characters,
        `${combinedVisual} ${screenBody} ${screenOrDocumentContent?.attachmentNote || ""}`,
      )) {
        offscreenSet.add(detected);
      }

      const handsOnlyCharacters = strArr(b.handsOnlyCharacters);
      const rawVisible = strArr(b.visibleCharacters);
      const offscreenArr = Array.from(offscreenSet);

      // Remove any character from visibleCharacters if they are marked offscreen AND not physically described outside offscreen clauses
      const safeVisualNorm = normalizeArabicEntityKey(stripOffscreenMentionClauses(combinedVisual));
      const visibleCharacters = rawVisible.filter((name) => {
        const isHandsOnly = handsOnlyCharacters.some((h) => samePersonName(h, name));
        if (isHandsOnly) return true;
        const isOffscreen = offscreenArr.some((o) => samePersonName(o, name));
        if (!isOffscreen) return true;
        const matched = matchCharByName(characters, name);
        const key = normalizeArabicEntityKey(matched?.canonicalName || name);
        const firstTok = key.split(" ")[0];
        return Boolean(firstTok && safeVisualNorm.includes(firstTok));
      });

      // Ensure dialogue lines flag offscreen/phone speakers cleanly
      const dialogueLines: StructuredDraftDialogueLine[] = Array.isArray(b.dialogueLines)
        ? b.dialogueLines
            .map((dl): StructuredDraftDialogueLine | null => {
              if (!dl || typeof dl !== "object") return null;
              const d = dl as Record<string, unknown>;
              const text = str(d.text);
              if (!text) return null;
              const kindRaw = str(d.kind);
              const kind: StructuredDraftDialogueLine["kind"] =
                kindRaw === "thought" || kindRaw === "narration" || kindRaw === "sfx"
                  ? kindRaw
                  : "speech";
              const speaker = str(d.speaker);
              const isOff =
                Boolean(d.isOffscreenOrPhone) ||
                /هاتف|اتصال|رسالة|خارج|offscreen|phone/i.test(speaker) ||
                (speaker && offscreenArr.some((o) => samePersonName(o, speaker)));
              return { kind, speaker, text, isOffscreenOrPhone: Boolean(isOff) };
            })
            .filter((x): x is StructuredDraftDialogueLine => Boolean(x))
        : [];

      const envAngleRaw = str(b.environmentAngle) as EnvironmentAngleChoice;
      const graspRaw = str(b.graspType) as GraspArchetype;
      const propName = str(b.activePropName);

      return {
        beatIndex: typeof b.beatIndex === "number" && b.beatIndex > 0 ? Math.round(b.beatIndex) : idx + 1,
        sceneIndex: typeof b.sceneIndex === "number" && b.sceneIndex > 0 ? Math.round(b.sceneIndex) : 1,
        locationName: str(b.locationName) || fallbackLocation || "الموقع الرئيسي",
        environmentAngle: ALLOWED_ANGLES.has(envAngleRaw) ? envAngleRaw : "auto",
        shotType: str(b.shotType) || "لقطة متوسطة (MS)",
        cameraAngle: str(b.cameraAngle) || "مستوى العين",
        blockingAxis: str(b.blockingAxis) || undefined,
        visibleCharacters,
        handsOnlyCharacters: handsOnlyCharacters.length > 0 ? handsOnlyCharacters : undefined,
        mentionedOffscreenCharacters: offscreenArr.length > 0 ? offscreenArr : undefined,
        foreground,
        midground,
        background,
        activeHandAndProp,
        activePropName: propName || undefined,
        graspType: ALLOWED_GRASPS.has(graspRaw)
          ? graspRaw
          : propName || activeHandAndProp
            ? inferGraspFromPropText(`${propName} ${activeHandAndProp}`)
            : undefined,
        screenOrDocumentContent,
        lightingMood: str(b.lightingMood) || "إضاءة درامية متوازنة",
        continuityIn: str(b.continuityIn) || undefined,
        continuityOut: str(b.continuityOut) || undefined,
        dialogueLines,
      };
    })
    .filter((x): x is StructuredDraftBeat => Boolean(x));
}

/**
 * Formats structured beats into clean, unambiguous Arabic prose lines so writers
 * can read & review every panel's cast separation before generating storyboard panels.
 */
export function formatStructuredBeatsAsProse(beats: StructuredDraftBeat[]): string {
  if (!beats.length) return "";
  return beats
    .map((b) => {
      const castLine = [
        b.visibleCharacters.length > 0 ? `الحاضرون: ${b.visibleCharacters.join("، ")}` : "الحاضرون: لا يوجد",
        b.handsOnlyCharacters?.length ? `أيدي فقط: ${b.handsOnlyCharacters.join("، ")}` : "",
        b.mentionedOffscreenCharacters?.length
          ? `مذكورون خارج الكادر (لا يُرسمون): ${b.mentionedOffscreenCharacters.join("، ")}`
          : "",
      ]
        .filter(Boolean)
        .join(" | ");
      const screenLine = b.screenOrDocumentContent
        ? `الشاشة/الوثيقة: [${b.screenOrDocumentContent.kind}]${b.screenOrDocumentContent.sender ? ` من «${b.screenOrDocumentContent.sender}»` : ""} — ${b.screenOrDocumentContent.bodyAr}${b.screenOrDocumentContent.attachmentNote ? ` (مرفق: ${b.screenOrDocumentContent.attachmentNote})` : ""}`
        : "";
      const dlgLines = b.dialogueLines.map((d) => {
        const tag = d.kind === "thought" ? "تفكير" : d.kind === "narration" ? "سرد" : d.kind === "sfx" ? "مؤثر" : d.speaker || "حوار";
        return `${tag}${d.isOffscreenOrPhone ? " (خارج الكادر/هاتف)" : ""}: «${d.text}»`;
      });
      return [
        `[لوحة ${b.beatIndex} · مشهد ${b.sceneIndex}] المكان: ${b.locationName} (${b.shotType} — ${b.cameraAngle})`,
        castLine,
        b.foreground ? `المقدمة: ${b.foreground}` : "",
        b.midground ? `الوسط: ${b.midground}` : "",
        b.background ? `الخلفية: ${b.background}` : "",
        b.activePropName ? `الغرض المحوري: ${b.activePropName}` : "",
        b.activeHandAndProp ? `الأيدي/المقتنى: ${b.activeHandAndProp}` : "",
        screenLine,
        ...dlgLines,
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n\n---\n\n");
}

/**
 * Computes exact chapter-level reference requirements from the structured draft (or plan fallback),
 * strictly separating physically present characters from offscreen/mentioned names.
 */
export function computeChapterPresenceSummary(
  project: StudioProject,
  chapter: ChapterEntry,
): {
  presentCharacterIds: string[];
  presentCharacterNames: string[];
  offscreenCharacterNames: string[];
  usedEnvironmentIds: string[];
  requiredPropNames: string[];
  source: "structured-draft" | "storyboard" | "plan";
} {
  const activeRev =
    chapter.revisions.find((r) => r.id === chapter.activeRevisionId) ||
    chapter.revisions[chapter.revisions.length - 1];
  const beats = activeRev?.structuredBeats || [];

  const presentIds = new Set<string>();
  const presentNames = new Set<string>();
  const offscreenNames = new Set<string>();
  const envIds = new Set<string>();
  const propNames = new Set<string>();

  for (const sc of chapter.plan.scenes || []) {
    for (const p of sc.requiredProps || []) {
      if (p.trim()) propNames.add(p.trim());
    }
    for (const off of sc.mentionedOffscreenCharacters || []) {
      if (off.trim()) offscreenNames.add(off.trim());
    }
  }

  let source: "structured-draft" | "storyboard" | "plan" = "plan";

  if (beats.length > 0) {
    source = "structured-draft";
    for (const b of beats) {
      for (const name of [...b.visibleCharacters, ...(b.handsOnlyCharacters || [])]) {
        presentNames.add(name);
        const match = matchCharByName(project.characters, name);
        if (match) presentIds.add(match.id);
      }
      for (const off of b.mentionedOffscreenCharacters || []) {
        offscreenNames.add(off);
      }
      if (b.activePropName?.trim()) propNames.add(b.activePropName.trim());
      if (b.locationName?.trim()) {
        const nk = normalizeArabicEntityKey(b.locationName);
        const envMatch = project.environments.find((e) => {
          const ek = normalizeArabicEntityKey(e.name);
          return ek === nk || (ek.length >= 4 && nk.includes(ek)) || (nk.length >= 4 && ek.includes(nk));
        });
        if (envMatch) envIds.add(envMatch.id);
      }
    }
  } else if (chapter.panels.length > 0) {
    source = "storyboard";
    for (const pan of chapter.panels) {
      for (const cid of pan.characterIds) {
        presentIds.add(cid);
        const ch = project.characters.find((c) => c.id === cid);
        if (ch) presentNames.add(ch.canonicalName);
      }
      for (const off of pan.offscreenCharacterNames || []) {
        offscreenNames.add(off);
      }
      if (pan.environmentId) envIds.add(pan.environmentId);
    }
  } else {
    for (const sc of chapter.plan.scenes || []) {
      for (const name of sc.charactersInScene || []) {
        if (Array.from(offscreenNames).some((o) => samePersonName(o, name))) continue;
        presentNames.add(name);
        const match = matchCharByName(project.characters, name);
        if (match) presentIds.add(match.id);
      }
      if (sc.locationName?.trim()) {
        const nk = normalizeArabicEntityKey(sc.locationName);
        const envMatch = project.environments.find((e) => {
          const ek = normalizeArabicEntityKey(e.name);
          return ek === nk || (ek.length >= 4 && nk.includes(ek)) || (nk.length >= 4 && ek.includes(nk));
        });
        if (envMatch) envIds.add(envMatch.id);
      }
    }
  }

  // Ensure a character physically present in at least one beat is not reported ONLY as offscreen
  const finalOffscreen = Array.from(offscreenNames).filter(
    (off) => !Array.from(presentNames).some((pn) => samePersonName(pn, off)),
  );

  return {
    presentCharacterIds: Array.from(presentIds),
    presentCharacterNames: Array.from(presentNames),
    offscreenCharacterNames: finalOffscreen,
    usedEnvironmentIds: Array.from(envIds),
    requiredPropNames: Array.from(propNames),
    source,
  };
}

/**
 * Builds deterministic StoryboardPanels directly from structuredBeats (zero guessing/hallucination).
 * Offscreen message senders are preserved ONLY in offscreenCharacterNames & screenOverlays.
 */
export function buildStoryboardPanelsFromStructuredBeats(
  project: StudioProject,
  chapter: ChapterEntry,
  beats: StructuredDraftBeat[],
  propCards: PropCard[] = project.propCards || [],
): StoryboardPanel[] {
  return beats.map((b, idx): StoryboardPanel => {
    const visibleIds = new Set<string>();
    const handsOnlyIds = new Set<string>();

    for (const name of b.visibleCharacters) {
      const ch = matchCharByName(project.characters, name);
      if (ch) visibleIds.add(ch.id);
    }
    for (const name of b.handsOnlyCharacters || []) {
      const ch = matchCharByName(project.characters, name);
      if (ch) {
        visibleIds.add(ch.id);
        handsOnlyIds.add(ch.id);
      }
    }

    const nk = normalizeArabicEntityKey(b.locationName);
    const matchedEnv = project.environments.find((e) => {
      const ek = normalizeArabicEntityKey(e.name);
      return ek === nk || (ek.length >= 4 && nk.includes(ek)) || (nk.length >= 4 && ek.includes(nk));
    });

    const actionParts = [
      b.foreground ? `المقدمة: ${b.foreground}` : "",
      b.midground ? `الوسط: ${b.midground}` : "",
      b.background ? `الخلفية: ${b.background}` : "",
    ].filter(Boolean);
    const actionText = actionParts.join(" ") || b.activeHandAndProp || `نبضة ${b.beatIndex}`;

    const matchedProp = propCards.find((pr) => {
      const pk = normalizeArabicEntityKey(pr.name);
      if (!pk) return false;
      if (b.activePropName && normalizeArabicEntityKey(b.activePropName).includes(pk)) return true;
      return normalizeArabicEntityKey(`${b.activeHandAndProp} ${b.midground}`).includes(pk);
    });

    const screenOverlays: ScreenOverlaySpec[] | undefined = b.screenOrDocumentContent
      ? [
          {
            id: `ov-beat-${Date.now()}-${idx}`,
            template: b.screenOrDocumentContent.kind,
            title:
              b.screenOrDocumentContent.title ||
              (b.screenOrDocumentContent.sender
                ? `رسالة من ${b.screenOrDocumentContent.sender}`
                : undefined),
            bodyAr: [
              b.screenOrDocumentContent.bodyAr,
              b.screenOrDocumentContent.attachmentNote
                ? `مرفق: ${b.screenOrDocumentContent.attachmentNote}`
                : "",
            ]
              .filter(Boolean)
              .join(" — "),
            timestampText: b.screenOrDocumentContent.timestampText,
            xPercent: 54,
            yPercent: 14,
            widthPercent: 38,
            theme: "dark",
          },
        ]
      : undefined;

    const bubbles: DialogueBubble[] = b.dialogueLines.slice(0, 3).map((d, bi) => ({
      id: `bub-beat-${Date.now()}-${idx}-${bi}`,
      kind: d.kind,
      speaker: d.speaker || "",
      text: d.text,
      xPercent: 8 + (bi % 2) * 34,
      yPercent: 6 + bi * 16,
      widthPercent: 44,
      tail: d.isOffscreenOrPhone ? "none" : bi % 2 === 0 ? "left" : "right",
      fontSize: "md",
      showSpeaker: d.kind === "speech",
    }));

    const presentNamesText = b.visibleCharacters.join(", ") || "hands/object focus only";
    const envNameEn = matchedEnv?.englishDesc || matchedEnv?.name || b.locationName;

    return {
      id: `pan-beat-${Date.now()}-${idx}`,
      sceneIndex: b.sceneIndex || 1,
      orderIndex: idx + 1,
      shotType: b.shotType,
      cameraAngle: b.cameraAngle,
      blockingAxis: b.blockingAxis || "left-to-right",
      action: actionText,
      priorState: b.continuityIn || (idx > 0 ? beats[idx - 1].continuityOut || "" : "بداية المشهد"),
      resultingState: b.continuityOut || actionText.slice(0, 120),
      lighting: b.lightingMood,
      colorMood: b.lightingMood,
      environmentId: matchedEnv?.id || project.environments[0]?.id || "",
      characterIds: Array.from(visibleIds),
      handsOnlyCharacterIds: handsOnlyIds.size > 0 ? Array.from(handsOnlyIds) : undefined,
      offscreenCharacterNames: b.mentionedOffscreenCharacters,
      outfitNotes: "",
      exclusions: [
        "baked text, speech bubbles, watermark",
        ...(b.mentionedOffscreenCharacters || []).map((n) => `do not draw ${n}`),
      ].join(", "),
      englishVisualPrompt: `${b.shotType}, ${b.cameraAngle}, visible subject(s): ${presentNamesText}. ${b.activeHandAndProp ? `Action/Hands: ${b.activeHandAndProp}.` : ""} Environment: ${envNameEn}. Lighting: ${b.lightingMood}. dark-fantasy anime cel-shaded illustration, clean uncluttered upper frame.`,
      environmentAngle: b.environmentAngle || "auto",
      poseDirective: b.activeHandAndProp || undefined,
      handAndPropAction: b.activeHandAndProp || undefined,
      activePropId: matchedProp?.id,
      graspType: b.graspType || matchedProp?.defaultGrasp,
      screenOverlays,
      imageUrl: null,
      panelFormat: "vertical",
      gutterAfter: "normal",
      seed: 420000 + idx * 17,
      modelUsed: "structured-draft-direct",
      workflowVersion: "structured-beat-v1",
      approvalStatus: "pending",
      bubbles,
    };
  });
}
