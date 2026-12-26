import sharp from "sharp";

export interface StripBoundsRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SplitThreePanelStripResult {
  frames: Buffer[];
  mimeType: "image/png";
  strategy:
    | "gutter-detected"
    | "energy-valley"
    | "equal-halves-fallback"
    | "equal-thirds-fallback"
    | "manual";
  bounds: StripBoundsRect[];
  cutRatios: number[]; // normalized vertical cut positions in (0..1), length = expectedCount - 1
  dimensions: Array<{ width: number; height: number }>;
}

export type WebtoonInkFinish = "native" | "naver-cool" | "dramatic-ink";

export interface CrispUpscaleResult {
  buffer: Buffer;
  mimeType: "image/jpeg" | "image/png";
  width: number;
  height: number;
}

function isFlatDividerPixel(r: number, g: number, b: number): boolean {
  const isWhite = r >= 225 && g >= 225 && b >= 225;
  const isPureBlack = r <= 18 && g <= 18 && b <= 18;
  return isWhite || isPureBlack;
}

function findFlatHorizontalBandCenter(
  rowFlatRatio: number[],
  startRow: number,
  endRow: number,
  threshold: number,
): number | null {
  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;

  for (let y = Math.max(0, startRow); y < Math.min(rowFlatRatio.length, endRow); y++) {
    if (rowFlatRatio[y] >= threshold) {
      if (curStart < 0) curStart = y;
      curLen += 1;
      if (curLen > bestLen) {
        bestLen = curLen;
        bestStart = curStart;
      }
    } else {
      curStart = -1;
      curLen = 0;
    }
  }
  if (bestStart >= 0 && bestLen >= 1) {
    return Math.round(bestStart + bestLen / 2);
  }
  return null;
}

/**
 * Finds the cleanest low-contrast, low-edge horizontal seam inside [startRow, endRow)
 * (detects gray, cream, gradient, or thin-bordered comic gutters where pure white/black checks fail).
 */
function findLowestEnergyHorizontalSeam(
  rowEnergy: number[],
  startRow: number,
  endRow: number,
): { row: number; confidence: number } | null {
  const lo = Math.max(2, startRow);
  const hi = Math.min(rowEnergy.length - 3, endRow);
  if (hi <= lo) return null;

  let globalSum = 0;
  for (let y = 0; y < rowEnergy.length; y++) globalSum += rowEnergy[y];
  const globalMean = globalSum / Math.max(1, rowEnergy.length);
  if (globalMean <= 0.001) return null;

  // Smooth with a small vertical kernel (radius=2) so single blank lines inside art don't fool us
  let bestRow = -1;
  let bestScore = Infinity;
  for (let y = lo; y < hi; y++) {
    const bandAvg =
      (rowEnergy[y - 2] + rowEnergy[y - 1] + rowEnergy[y] + rowEnergy[y + 1] + rowEnergy[y + 2]) / 5;
    if (bandAvg < bestScore) {
      bestScore = bandAvg;
      bestRow = y;
    }
  }
  if (bestRow < 0) return null;
  const confidence = Math.max(0, Math.min(1, 1 - bestScore / globalMean));
  if (confidence < 0.42) return null;
  return { row: bestRow, confidence };
}

function trimUniformFrameEdges(
  px: Buffer,
  probeW: number,
  probeH: number,
  ch: number,
  rect: StripBoundsRect,
  fullW: number,
  fullH: number,
  isManualCut = false,
): StripBoundsRect {
  const sx = Math.max(0, Math.floor((rect.left / fullW) * probeW));
  const ex = Math.min(probeW, Math.ceil(((rect.left + rect.width) / fullW) * probeW));
  const sy = Math.max(0, Math.floor((rect.top / fullH) * probeH));
  const ey = Math.min(probeH, Math.ceil(((rect.top + rect.height) / fullH) * probeH));
  const rw = Math.max(1, ex - sx);
  const rh = Math.max(1, ey - sy);

  const maxTrimX = Math.max(1, Math.floor(rw * 0.07));
  const maxTrimY = isManualCut ? Math.max(1, Math.floor(rh * 0.04)) : Math.max(1, Math.floor(rh * 0.1));

  const rowBorderRatio = (y: number) => {
    let flat = 0;
    for (let x = sx; x < ex; x++) {
      const i = (y * probeW + x) * ch;
      if (isFlatDividerPixel(px[i], px[i + 1], px[i + 2])) flat += 1;
    }
    return flat / rw;
  };
  const colBorderRatio = (x: number) => {
    let flat = 0;
    for (let y = sy; y < ey; y++) {
      const i = (y * probeW + x) * ch;
      if (isFlatDividerPixel(px[i], px[i + 1], px[i + 2])) flat += 1;
    }
    return flat / rh;
  };

  let tTop = sy;
  while (tTop < sy + maxTrimY && tTop < ey - 6 && rowBorderRatio(tTop) >= 0.84) tTop += 1;
  let tBot = ey - 1;
  while (tBot > ey - 1 - maxTrimY && tBot > tTop + 6 && rowBorderRatio(tBot) >= 0.84) tBot -= 1;
  let tLeft = sx;
  while (tLeft < sx + maxTrimX && tLeft < ex - 6 && colBorderRatio(tLeft) >= 0.84) tLeft += 1;
  let tRight = ex - 1;
  while (tRight > ex - 1 - maxTrimX && tRight > tLeft + 6 && colBorderRatio(tRight) >= 0.84) tRight -= 1;

  const insetX = isManualCut ? 0 : Math.max(0, Math.round(fullW * 0.004));
  const insetY = isManualCut ? 0 : Math.max(0, Math.round(fullH * 0.003));

  const left = Math.max(0, Math.min(fullW - 24, Math.round((tLeft / probeW) * fullW) + insetX));
  const top = Math.max(0, Math.min(fullH - 24, Math.round((tTop / probeH) * fullH) + insetY));
  const right = Math.max(left + 24, Math.min(fullW, Math.round(((tRight + 1) / probeW) * fullW) - insetX));
  const bottom = Math.max(top + 24, Math.min(fullH, Math.round(((tBot + 1) / probeH) * fullH) - insetY));

  return {
    left,
    top,
    width: Math.max(24, right - left),
    height: Math.max(24, bottom - top),
  };
}

/**
 * Upscales and sharpens a Webtoon/Manhwa panel cleanly using Lanczos3 resampling + tuned studio unsharp mask.
 */
export async function crispUpscaleForWebtoon(
  inputBuffer: Buffer,
  opts?: {
    targetWidth?: number;
    inkFinish?: WebtoonInkFinish;
    format?: "jpeg" | "png";
    quality?: number;
  },
): Promise<CrispUpscaleResult> {
  const meta = await sharp(inputBuffer).metadata();
  const srcW = meta.width || 800;
  const srcH = meta.height || 1200;

  const requestedW = Math.round(Number(opts?.targetWidth) || 800);
  const outW = Math.min(1600, Math.max(640, requestedW));
  const outH = Math.max(64, Math.round((srcH / Math.max(1, srcW)) * outW));

  let pipeline = sharp(inputBuffer).resize(outW, outH, {
    kernel: sharp.kernel.lanczos3,
    fit: "fill",
    fastShrinkOnLoad: false,
  });

  // Clean linework sharpening without halo overshoot
  pipeline = pipeline.sharpen({ sigma: 0.85, m1: 0.45, m2: 1.35 });

  const inkFinish = opts?.inkFinish || "native";
  if (inkFinish === "naver-cool") {
    pipeline = pipeline.modulate({ saturation: 1.06, brightness: 1.02 }).linear(1.04, -4);
  } else if (inkFinish === "dramatic-ink") {
    pipeline = pipeline.modulate({ saturation: 0.94, brightness: 1.0 }).linear(1.12, -10);
  }

  const fmt = opts?.format || "jpeg";
  if (fmt === "png") {
    const buffer = await pipeline.png({ compressionLevel: 8 }).toBuffer();
    return { buffer, mimeType: "image/png", width: outW, height: outH };
  }
  const buffer = await pipeline
    .jpeg({ quality: Math.min(98, Math.max(75, Number(opts?.quality) || 92)), chromaSubsampling: "4:4:4" })
    .toBuffer();
  return { buffer, mimeType: "image/jpeg", width: outW, height: outH };
}

/**
 * Slices a vertical 2-panel or 3-panel stacked Webtoon strip into standalone clean frames,
 * detects white/dark gutters OR low-energy/low-variance seams (gray/cream/thin-lined dividers),
 * supports manual override via `customCutRatios`, and applies Lanczos3 Webtoon crisp upscaling.
 */
export async function splitVerticalThreePanelStrip(
  inputBuffer: Buffer,
  expectedCount: 2 | 3 = 2,
  targetWidth = 800,
  customCutRatios?: number[],
): Promise<SplitThreePanelStripResult> {
  const meta = await sharp(inputBuffer).metadata();
  const fullW = meta.width || 0;
  const fullH = meta.height || 0;
  if (fullW < 60 || fullH < 90) {
    throw new Error("أبعاد شريط اللوحات المتتالية صغيرة جدًا ولا يمكن قصّها.");
  }

  const probeW = Math.min(320, fullW);
  const probeH = Math.max(120, Math.round((fullH / fullW) * probeW));
  const { data: px, info } = await sharp(inputBuffer)
    .resize(probeW, probeH, { fit: "fill" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const ch = info.channels;

  // Compute flat divider ratio + row edge/color-variance energy across central 86% of width
  const sx = Math.floor(probeW * 0.07);
  const ex = Math.ceil(probeW * 0.93);
  const spanW = Math.max(1, ex - sx);
  const rowFlatRatio = new Array<number>(probeH).fill(0);
  const rowEnergy = new Array<number>(probeH).fill(0);

  for (let y = 0; y < probeH; y++) {
    let flat = 0;
    let sumLum = 0;
    let sumLumSq = 0;
    let horizGrad = 0;
    let prevLum = 0;
    for (let x = sx; x < ex; x++) {
      const i = (y * probeW + x) * ch;
      const r = px[i];
      const g = px[i + 1];
      const b = px[i + 2];
      if (isFlatDividerPixel(r, g, b)) flat += 1;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      sumLum += lum;
      sumLumSq += lum * lum;
      if (x > sx) horizGrad += Math.abs(lum - prevLum);
      prevLum = lum;
    }
    rowFlatRatio[y] = flat / spanW;
    const meanLum = sumLum / spanW;
    const stdDev = Math.sqrt(Math.max(0, sumLumSq / spanW - meanLum * meanLum));
    const avgGrad = horizGrad / Math.max(1, spanW - 1);
    rowEnergy[y] = stdDev * 0.55 + avgGrad * 0.45;
  }

  let strategy: SplitThreePanelStripResult["strategy"] =
    expectedCount === 2 ? "equal-halves-fallback" : "equal-thirds-fallback";
  const rawRects: StripBoundsRect[] = [];
  let cutRatios: number[] = [];

  const hasValidManual =
    Array.isArray(customCutRatios) &&
    customCutRatios.length === expectedCount - 1 &&
    customCutRatios.every((v) => typeof v === "number" && Number.isFinite(v) && v > 0.08 && v < 0.92);

  if (hasValidManual && customCutRatios) {
    const sorted = [...customCutRatios].sort((a, b) => a - b);
    const minGapOk = sorted.every((v, idx) => (idx === 0 ? v >= 0.08 : v - sorted[idx - 1] >= 0.08));
    if (minGapOk) {
      strategy = "manual";
      cutRatios = sorted.map((v) => Number(v.toFixed(4)));
      if (expectedCount === 2) {
        const y1 = Math.max(24, Math.min(fullH - 24, Math.round(cutRatios[0] * fullH)));
        rawRects.push(
          { left: 0, top: 0, width: fullW, height: y1 },
          { left: 0, top: y1, width: fullW, height: fullH - y1 },
        );
      } else {
        const y1 = Math.max(24, Math.min(fullH - 48, Math.round(cutRatios[0] * fullH)));
        const y2 = Math.max(y1 + 24, Math.min(fullH - 24, Math.round(cutRatios[1] * fullH)));
        rawRects.push(
          { left: 0, top: 0, width: fullW, height: y1 },
          { left: 0, top: y1, width: fullW, height: y2 - y1 },
          { left: 0, top: y2, width: fullW, height: fullH - y2 },
        );
      }
    }
  }

  if (rawRects.length === 0) {
    if (expectedCount === 2) {
      const g1 = findFlatHorizontalBandCenter(
        rowFlatRatio,
        Math.floor(probeH * 0.25),
        Math.floor(probeH * 0.75),
        0.78,
      );
      if (g1 !== null) {
        strategy = "gutter-detected";
        const y1 = Math.round((g1 / probeH) * fullH);
        cutRatios = [Number((y1 / fullH).toFixed(4))];
        rawRects.push(
          { left: 0, top: 0, width: fullW, height: y1 },
          { left: 0, top: y1, width: fullW, height: fullH - y1 },
        );
      } else {
        const seam = findLowestEnergyHorizontalSeam(
          rowEnergy,
          Math.floor(probeH * 0.28),
          Math.floor(probeH * 0.72),
        );
        const y1 = seam !== null ? Math.round((seam.row / probeH) * fullH) : Math.round(fullH * 0.5);
        strategy = seam !== null ? "energy-valley" : "equal-halves-fallback";
        cutRatios = [Number((y1 / fullH).toFixed(4))];
        rawRects.push(
          { left: 0, top: 0, width: fullW, height: y1 },
          { left: 0, top: y1, width: fullW, height: fullH - y1 },
        );
      }
    } else {
      const g1 = findFlatHorizontalBandCenter(
        rowFlatRatio,
        Math.floor(probeH * 0.18),
        Math.floor(probeH * 0.46),
        0.78,
      );
      const g2 = findFlatHorizontalBandCenter(
        rowFlatRatio,
        Math.floor(probeH * 0.54),
        Math.floor(probeH * 0.82),
        0.78,
      );
      if (g1 !== null && g2 !== null && g2 - g1 >= probeH * 0.16) {
        const y1 = Math.round((g1 / probeH) * fullH);
        const y2 = Math.round((g2 / probeH) * fullH);
        strategy = "gutter-detected";
        cutRatios = [Number((y1 / fullH).toFixed(4)), Number((y2 / fullH).toFixed(4))];
        rawRects.push(
          { left: 0, top: 0, width: fullW, height: y1 },
          { left: 0, top: y1, width: fullW, height: y2 - y1 },
          { left: 0, top: y2, width: fullW, height: fullH - y2 },
        );
      } else {
        const s1 = findLowestEnergyHorizontalSeam(
          rowEnergy,
          Math.floor(probeH * 0.2),
          Math.floor(probeH * 0.45),
        );
        const s2 = findLowestEnergyHorizontalSeam(
          rowEnergy,
          Math.floor(probeH * 0.55),
          Math.floor(probeH * 0.8),
        );
        if (s1 !== null && s2 !== null && s2.row - s1.row >= probeH * 0.16) {
          const y1 = Math.round((s1.row / probeH) * fullH);
          const y2 = Math.round((s2.row / probeH) * fullH);
          strategy = "energy-valley";
          cutRatios = [Number((y1 / fullH).toFixed(4)), Number((y2 / fullH).toFixed(4))];
          rawRects.push(
            { left: 0, top: 0, width: fullW, height: y1 },
            { left: 0, top: y1, width: fullW, height: y2 - y1 },
            { left: 0, top: y2, width: fullW, height: fullH - y2 },
          );
        } else {
          const y1 = Math.round(fullH / 3);
          const y2 = Math.round((fullH * 2) / 3);
          cutRatios = [Number((y1 / fullH).toFixed(4)), Number((y2 / fullH).toFixed(4))];
          rawRects.push(
            { left: 0, top: 0, width: fullW, height: y1 },
            { left: 0, top: y1, width: fullW, height: y2 - y1 },
            { left: 0, top: y2, width: fullW, height: fullH - y2 },
          );
        }
      }
    }
  }

  const trimmedBounds = rawRects.map((rect) =>
    trimUniformFrameEdges(px, probeW, probeH, ch, rect, fullW, fullH, strategy === "manual"),
  );

  const frames: Buffer[] = [];
  const dimensions: Array<{ width: number; height: number }> = [];
  for (const b of trimmedBounds) {
    const extracted = await sharp(inputBuffer).extract(b).png().toBuffer();
    const crisp = await crispUpscaleForWebtoon(extracted, {
      targetWidth,
      format: "png",
      inkFinish: "native",
    });
    frames.push(crisp.buffer);
    dimensions.push({ width: crisp.width, height: crisp.height });
  }

  return {
    frames,
    mimeType: "image/png",
    strategy,
    bounds: trimmedBounds,
    cutRatios,
    dimensions,
  };
}
