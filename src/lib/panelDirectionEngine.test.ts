import test from "node:test";
import assert from "node:assert/strict";
import { createSeedProject } from "../data/seedProject";
import {
  applyDirectedSuggestions,
  buildEndCardText,
  directChapterCompositionLocally,
  resolveEffectivePanelComposition,
} from "./panelDirectionEngine";

test("directChapterCompositionLocally adapts frames by mood and preserves manual locks", () => {
  const proj = createSeedProject();
  const base = proj.chapters[0].panels[0];

  const panels = [
    {
      ...base,
      id: "d-1",
      orderIndex: 1,
      action: "Sword strike clash sparks",
      englishVisualPrompt: "Dramatic sword strike slash impact",
      bubbles: [
        { ...base.bubbles[0], id: "b-1", kind: "sfx" as const, text: "كراااك!", yPercent: 40 },
      ],
    },
    {
      ...base,
      id: "d-2",
      orderIndex: 2,
      shotType: "extreme close-up",
      action: "Silent bloody eye close-up flashback memory",
      englishVisualPrompt: "Close-up of trembling eyes in dark trauma shadow",
      bubbles: [],
    },
    {
      ...base,
      id: "d-3",
      orderIndex: 3,
      action: "Manually locked frame",
      composition: {
        width: "medium" as const,
        align: "left" as const,
        frameShape: "chamfered" as const,
        borderStyle: "double-gold" as const,
        gutterBg: "white" as const,
        bleedBubbles: false,
        directionSource: "manual" as const,
      },
      bubbles: [],
    },
  ];

  const suggestions = directChapterCompositionLocally(panels, "drama-noir");
  assert.ok(suggestions.find((s) => s.panelId === "d-1"));
  assert.ok(suggestions.find((s) => s.panelId === "d-2"));
  assert.equal(suggestions.find((s) => s.panelId === "d-3"), undefined);

  const actionDir = suggestions.find((s) => s.panelId === "d-1")!;
  assert.ok(actionDir.composition.frameShape === "slant-down" || actionDir.composition.frameShape === "slant-up");
  assert.equal(actionDir.bubbleUpdates?.[0]?.sfxGlow, "orange");

  const traumaDir = suggestions.find((s) => s.panelId === "d-2")!;
  assert.equal(traumaDir.composition.gutterBg, "black");
  assert.equal(traumaDir.composition.width, "inset");

  const applied = applyDirectedSuggestions(panels, suggestions, "batch-ai");
  assert.equal(applied.updatedCount, 2);
  assert.equal(applied.panels[2].composition?.frameShape, "chamfered");
  assert.equal(applied.panels[2].composition?.directionSource, "manual");
});

test("resolveEffectivePanelComposition respects work preset defaults and per-panel overrides", () => {
  const proj = createSeedProject();
  const base = { ...proj.chapters[0].panels[0], composition: undefined };

  const comedy = resolveEffectivePanelComposition(base, "light-comedy");
  assert.equal(comedy.frameShape, "sticker-tilt");
  assert.equal(comedy.gutterBg, "halftone-pastel");
  assert.equal(comedy.bleedBubbles, true);

  const overridden = resolveEffectivePanelComposition(
    { ...base, composition: { frameShape: "flat", gutterBg: "black", width: "inset", align: "right" } },
    "light-comedy",
  );
  assert.equal(overridden.frameShape, "flat");
  assert.equal(overridden.gutterBg, "black");
  assert.equal(overridden.width, "inset");
  assert.equal(overridden.align, "right");
});

test("buildEndCardText respects ar, en, and both language modes", () => {
  assert.deepEqual(buildEndCardText("ar", "معاينة", "Preview"), {
    primary: "معاينة",
    dir: "rtl",
  });
  assert.deepEqual(buildEndCardText("en", "معاينة", "Preview"), {
    primary: "Preview",
    dir: "ltr",
  });
  assert.deepEqual(buildEndCardText("both", "معاينة", "Preview"), {
    primary: "معاينة",
    secondary: "Preview",
    dir: "rtl",
  });
});
