import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { crispUpscaleForWebtoon, splitVerticalThreePanelStrip } from "../../server/panelPostProcessor";
import {
  balancePanelsToFixedCount,
  buildContinuationBeatsDraft,
  buildThreePanelSequencePrompt,
  groupCompatibleStripPanels,
  pickSequenceCandidatePanels,
} from "./panelStripPrompt";
import { containsArabicScript } from "./promptHygiene";
import { createSeedProject } from "../data/seedProject";

test("splitVerticalThreePanelStrip slices a 3-tier white-gutter strip into 3 crisp 800px frames", async () => {
  const width = 480;
  const height = 900;
  const channels = 3;
  const raw = Buffer.alloc(width * height * channels);

  // Paint 3 colored panels separated by solid pure white (#FFFFFF) gutters around y=285..315 and y=585..615
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * channels;
      const inGutter = (y >= 285 && y <= 315) || (y >= 585 && y <= 615);
      if (inGutter) {
        raw[idx] = 255;
        raw[idx + 1] = 255;
        raw[idx + 2] = 255;
      } else if (y < 285) {
        raw[idx] = 35;
        raw[idx + 1] = 75;
        raw[idx + 2] = 140;
      } else if (y < 585) {
        raw[idx] = 140;
        raw[idx + 1] = 55;
        raw[idx + 2] = 45;
      } else {
        raw[idx] = 40;
        raw[idx + 1] = 125;
        raw[idx + 2] = 75;
      }
    }
  }

  const syntheticStrip = await sharp(raw, { raw: { width, height, channels } }).png().toBuffer();
  const res = await splitVerticalThreePanelStrip(syntheticStrip, 3, 800);

  assert.equal(res.strategy, "gutter-detected");
  assert.equal(res.frames.length, 3);
  assert.equal(res.dimensions.length, 3);
  assert.equal(res.cutRatios.length, 2);
  for (const dim of res.dimensions) {
    assert.equal(dim.width, 800);
    assert.ok(dim.height > 300, "Upscaled slice height should scale proportionally to 800px width");
  }

  // Verify crispUpscaleForWebtoon produces valid sharp output with Naver tone finish
  const up = await crispUpscaleForWebtoon(res.frames[0], {
    targetWidth: 800,
    inkFinish: "naver-cool",
    format: "jpeg",
  });
  const meta = await sharp(up.buffer).metadata();
  assert.equal(meta.width, 800);
  assert.equal(up.mimeType, "image/jpeg");
});

test("splitVerticalThreePanelStrip detects 2-panel gray gutter via energy-valley and supports manual cuts", async () => {
  const width = 480;
  const height = 800;
  const channels = 3;
  const raw = Buffer.alloc(width * height * channels);

  // Textured top & bottom panels with a flat mid-gray gutter around y=420..448 (54% down)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * channels;
      const inGrayGutter = y >= 420 && y <= 448;
      if (inGrayGutter) {
        raw[idx] = 152;
        raw[idx + 1] = 156;
        raw[idx + 2] = 162;
      } else {
        const stripe = (x * 7 + y * 5) % 90;
        raw[idx] = y < 420 ? 60 + stripe : 145 + (stripe >> 1);
        raw[idx + 1] = y < 420 ? 110 + (stripe >> 1) : 65 + stripe;
        raw[idx + 2] = y < 420 ? 160 : 85;
      }
    }
  }

  const synthetic2x = await sharp(raw, { raw: { width, height, channels } }).png().toBuffer();
  const autoRes = await splitVerticalThreePanelStrip(synthetic2x, 2, 800);
  assert.equal(autoRes.frames.length, 2);
  assert.equal(autoRes.cutRatios.length, 1);
  assert.equal(autoRes.strategy, "energy-valley");
  assert.ok(autoRes.cutRatios[0] > 0.5 && autoRes.cutRatios[0] < 0.58, `Expected cut ratio near 0.54, got ${autoRes.cutRatios[0]}`);

  const manualRes = await splitVerticalThreePanelStrip(synthetic2x, 2, 800, [0.4]);
  assert.equal(manualRes.strategy, "manual");
  assert.equal(manualRes.frames.length, 2);
  assert.deepEqual(manualRes.cutRatios, [0.4]);
});

test("balancePanelsToFixedCount hits exact target with varied silent beats and zero duplicate bubbles", () => {
  const proj = createSeedProject();
  const ch = proj.chapters[0];
  const base = ch.panels[0];

  const make13 = Array.from({ length: 13 }, (_, idx) => ({
    ...base,
    id: `p-${idx + 1}`,
    orderIndex: idx + 1,
    imageUrl: null,
    bubbles: idx % 2 === 0 ? [{ ...base.bubbles[0], id: `b-${idx + 1}`, text: `سطر حوار ${idx + 1}` }] : [],
  }));

  const from13 = balancePanelsToFixedCount(make13, 24);
  assert.equal(from13.panels.length, 24);
  assert.equal(from13.addedCount, 11);
  const insertedFrom13 = from13.panels.filter((p) => p.id.startsWith("pan-ext-"));
  assert.equal(insertedFrom13.length, 11);
  for (const p of insertedFrom13) {
    assert.equal(p.bubbles.length, 0);
    assert.equal(containsArabicScript(p.englishVisualPrompt), false);
  }
  const uniquePrompts = new Set(insertedFrom13.map((p) => p.englishVisualPrompt));
  assert.ok(uniquePrompts.size >= 4, "Inserted silent beats should vary visual archetypes");

  const make17 = Array.from({ length: 17 }, (_, idx) => ({
    ...base,
    id: `q-${idx + 1}`,
    orderIndex: idx + 1,
    imageUrl: null,
    bubbles: [{ ...base.bubbles[0], id: `qb-${idx + 1}`, text: `حوار مستقل ${idx + 1}` }],
  }));
  const from17 = balancePanelsToFixedCount(make17, 24);
  assert.equal(from17.panels.length, 24);
  assert.equal(from17.addedCount, 7);
});

test("groupCompatibleStripPanels isolates splash panels and checks location/cast compatibility", () => {
  const proj = createSeedProject();
  const base = proj.chapters[0].panels[0];
  const panels = [
    { ...base, id: "g-1", environmentId: "env-a", characterIds: ["c1"], panelFormat: "portrait" as const },
    { ...base, id: "g-2", environmentId: "env-a", characterIds: ["c1", "c2"], panelFormat: "portrait" as const },
    { ...base, id: "g-3", environmentId: "env-a", characterIds: ["c3"], panelFormat: "portrait" as const },
    { ...base, id: "g-4", environmentId: "env-a", characterIds: ["c3"], panelFormat: "splash" as const },
    { ...base, id: "g-5", environmentId: "env-b", characterIds: ["c3"], panelFormat: "portrait" as const },
    { ...base, id: "g-6", environmentId: "env-b", characterIds: ["c3"], panelFormat: "portrait" as const },
  ];
  const groups = groupCompatibleStripPanels(panels, 2);
  assert.deepEqual(
    groups.map((g) => g.map((p) => p.id)),
    [["g-1", "g-2"], ["g-3"], ["g-4"], ["g-5", "g-6"]],
  );
});

test("buildThreePanelSequencePrompt compiles 100% pure English and buildContinuationBeatsDraft adds 2 reaction beats", () => {
  const proj = createSeedProject();
  const ch = proj.chapters[0];
  const anchor = ch.panels[0];

  const added = buildContinuationBeatsDraft(anchor, 2);
  assert.equal(added.length, 2);
  assert.equal(added[0].environmentId, anchor.environmentId);
  assert.equal(added[0].imageUrl, null);
  assert.equal(containsArabicScript(added[0].englishVisualPrompt), false);

  const testCh = {
    ...ch,
    panels: [anchor, ...added],
  };
  const picked = pickSequenceCandidatePanels(testCh, anchor.id, 3);
  assert.equal(picked.length, 3);

  const compiled = buildThreePanelSequencePrompt(proj, testCh, picked);
  assert.equal(compiled.panelCount, 3);
  assert.equal(containsArabicScript(compiled.fullPrompt), false);
  assert.equal(containsArabicScript(compiled.compactPrompt), false);
  assert.ok(compiled.fullPrompt.includes("TOP PANEL (FRAME 1)"));
  assert.ok(compiled.fullPrompt.includes("MIDDLE PANEL (FRAME 2)"));
  assert.ok(compiled.fullPrompt.includes("BOTTOM PANEL (FRAME 3)"));
});
