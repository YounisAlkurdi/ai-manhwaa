import crypto from "crypto";
import fs from "fs";
import path from "path";

export type BridgeJobStatus = "pending" | "claimed" | "completed" | "failed" | "cancelled";

export interface BridgeReferenceImage {
  name: string;
  kind: "character" | "environment" | "prop" | "subLandmark" | "pose" | "style";
  url: string;
}

export interface BridgeLogEntry {
  at: string;
  level: "info" | "warn" | "error";
  message: string;
  jobId?: string;
}

export type BridgeCaptureMode = "auto" | "downloads-watch" | "dom-image";

export interface SiteMacroProfile {
  targetUrl?: string;
  editorSelectors: string[];
  sendSelectors: string[];
  uploadButtonSelectors: string[];
  downloadMenuSelectors?: string[];
  downloadButtonSelectors: string[];
  updatedAt: string;
}

export interface GeminiBridgeJob {
  id: string;
  projectId: string;
  chapterId: string;
  panelId: string;
  panelOrder: number;
  prompt: string;
  compactPrompt?: string;
  negativePrompt?: string;
  scriptSummary?: string;
  aspectRatio?: string;
  targetUrl?: string;
  captureMode?: BridgeCaptureMode;
  autoDownloadPanelKit?: boolean;
  references: BridgeReferenceImage[];
  status: BridgeJobStatus;
  attempts?: number;
  createdAt: string;
  updatedAt: string;
  claimedAt?: string;
  completedAt?: string;
  claimedByLabel?: string;
  stripPanelIds?: string[];
  stripCount?: 2 | 3;
  resultImageUrl?: string;
  slicedImageUrls?: string[];
  error?: string;
}

export interface BridgeSelectorsConfig {
  version: number;
  updatedAt: string;
  source: "default" | "calibrated" | "remote";
  targetUrl: string;
  captureMode: BridgeCaptureMode;
  autoDownloadPanelKit: boolean;
  editorSelectors: string[];
  sendSelectors: string[];
  uploadButtonSelectors: string[];
  downloadMenuSelectors: string[];
  downloadButtonSelectors: string[];
  fileInputSelectors: string[];
  quotaPatterns: string[];
  siteMacros?: Record<string, SiteMacroProfile>;
}

export const DEFAULT_BRIDGE_SELECTORS: BridgeSelectorsConfig = {
  version: 2,
  updatedAt: "",
  source: "default",
  targetUrl: "https://gemini.google.com/image",
  captureMode: "auto",
  autoDownloadPanelKit: false,
  editorSelectors: [
    'div[contenteditable="true"][aria-label*="Describe your image" i]',
    'div[contenteditable="true"][data-placeholder*="Describe your image" i]',
    'div[contenteditable="true"][aria-label*="صف صورتك"]',
    'textarea[placeholder*="Describe your image" i]',
    'rich-textarea div[contenteditable="true"]',
    'div[contenteditable="true"][role="textbox"]',
    'div[contenteditable="true"]',
    "textarea",
  ],
  sendSelectors: [
    'button[aria-label*="Send" i]:not([disabled])',
    'button[aria-label*="إرسال"]:not([disabled])',
    'button[aria-label*="Submit" i]:not([disabled])',
    'button[aria-label*="Generate" i]:not([disabled])',
    'button[aria-label*="Create" i]:not([disabled])',
    'button[aria-label*="إنشاء"]:not([disabled])',
    "button.send-button:not([disabled])",
    'button[mattooltip*="Send" i]:not([disabled])',
  ],
  uploadButtonSelectors: [
    'button[aria-label*="Upload" i]',
    'button[aria-label*="Add image" i]',
    'button[aria-label*="Add file" i]',
    'button[aria-label*="إضافة"]',
    'button[aria-label*="تحميل"]',
    'button[aria-label*="رفع"]',
  ],
  downloadMenuSelectors: [
    'button[aria-label*="More options" i]',
    'button[aria-label*="More actions" i]',
    'button[aria-label*="Show more" i]',
    'button[aria-label*="المزيد"]',
    'button[aria-label*="خيارات"]',
    'button[aria-haspopup="menu"]',
  ],
  downloadButtonSelectors: [
    'button[aria-label*="Download" i]',
    'a[download]',
    'button[mattooltip*="Download" i]',
    'button[aria-label*="تنزيل"]',
    'button[aria-label*="حفظ"]',
  ],
  fileInputSelectors: [
    'input[type="file"][accept*="image"]',
    'input[type="file"]',
  ],
  quotaPatterns: [
    "reached your image generation limit",
    "limit for generating images",
    "try again later",
    "quota exceeded",
    "upgrade to.*advanced",
    "وصلت إلى الحد",
    "تجاوزت الحد",
    "انتهت الحصة",
  ],
  siteMacros: {},
};

export interface GeminiBridgePersistedState {
  pairingToken: string;
  pairingTokenCreatedAt: string;
  quotaPaused: boolean;
  quotaPausedAt?: string;
  quotaReason?: string;
  suggestedAuthUserIndex: number;
  lastExtensionHeartbeatAt?: string;
  lastExtensionLabel?: string;
  lastError?: string;
  logs?: BridgeLogEntry[];
  selectors?: BridgeSelectorsConfig;
  jobs: GeminiBridgeJob[];
}

export class GeminiBridgeService {
  private readonly statePath: string;
  private state: GeminiBridgePersistedState;

  constructor(dataDir: string) {
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    this.statePath = path.resolve(dataDir, "gemini-bridge-state.json");
    this.state = this.loadFromDisk();
  }

  private createFreshToken(): string {
    return `sifr_br_${crypto.randomBytes(20).toString("hex")}`;
  }

  private loadFromDisk(): GeminiBridgePersistedState {
    if (fs.existsSync(this.statePath)) {
      try {
        const raw = fs.readFileSync(this.statePath, "utf-8");
        const parsed = JSON.parse(raw) as Partial<GeminiBridgePersistedState>;
        if (typeof parsed.pairingToken === "string" && parsed.pairingToken.length >= 20) {
          return {
            pairingToken: parsed.pairingToken,
            pairingTokenCreatedAt: parsed.pairingTokenCreatedAt || new Date().toISOString(),
            quotaPaused: Boolean(parsed.quotaPaused),
            quotaPausedAt: parsed.quotaPausedAt,
            quotaReason: parsed.quotaReason,
            suggestedAuthUserIndex: Number(parsed.suggestedAuthUserIndex || 0),
            lastExtensionHeartbeatAt: parsed.lastExtensionHeartbeatAt,
            lastExtensionLabel: parsed.lastExtensionLabel,
            lastError: parsed.lastError,
            logs: Array.isArray(parsed.logs) ? parsed.logs.slice(-40) : [],
            selectors:
              parsed.selectors && Array.isArray(parsed.selectors.editorSelectors)
                ? parsed.selectors
                : undefined,
            jobs: Array.isArray(parsed.jobs) ? parsed.jobs.slice(-80) : [],
          };
        }
      } catch {
        // fallback to fresh state
      }
    }
    const fresh: GeminiBridgePersistedState = {
      pairingToken: this.createFreshToken(),
      pairingTokenCreatedAt: new Date().toISOString(),
      quotaPaused: false,
      suggestedAuthUserIndex: 0,
      logs: [],
      jobs: [],
    };
    this.saveToDisk(fresh);
    return fresh;
  }

  private saveToDisk(nextState?: GeminiBridgePersistedState): void {
    if (nextState) this.state = nextState;
    const trimmed: GeminiBridgePersistedState = {
      ...this.state,
      logs: (this.state.logs || []).slice(-40),
      jobs: this.state.jobs.slice(-80),
    };
    const tmp = `${this.statePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(trimmed, null, 2), "utf-8");
    fs.renameSync(tmp, this.statePath);
  }

  recordLog(level: BridgeLogEntry["level"], message: string, jobId?: string): void {
    const entry: BridgeLogEntry = {
      at: new Date().toISOString(),
      level,
      message: message.slice(0, 260),
      jobId,
    };
    this.state.logs = [...(this.state.logs || []).slice(-39), entry];
    if (level === "error") {
      this.state.lastError = entry.message;
    }
  }

  verifyToken(candidate: string | undefined | null): boolean {
    const clean = (candidate || "").trim();
    if (!clean || !this.state.pairingToken) return false;
    const a = Buffer.from(clean, "utf-8");
    const b = Buffer.from(this.state.pairingToken, "utf-8");
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  getPairingToken(): string {
    return this.state.pairingToken;
  }

  rotatePairingToken(): string {
    this.state.pairingToken = this.createFreshToken();
    this.state.pairingTokenCreatedAt = new Date().toISOString();
    this.saveToDisk();
    return this.state.pairingToken;
  }

  recordHeartbeat(label?: string): void {
    this.state.lastExtensionHeartbeatAt = new Date().toISOString();
    if (label && label.trim()) {
      this.state.lastExtensionLabel = label.trim().slice(0, 64);
    }
    this.saveToDisk();
  }

  getStatusSummary(projectId?: string) {
    const jobs = projectId
      ? this.state.jobs.filter((j) => j.projectId === projectId)
      : this.state.jobs;
    const now = Date.now();
    const hbMs = this.state.lastExtensionHeartbeatAt
      ? Date.parse(this.state.lastExtensionHeartbeatAt)
      : 0;
    const extensionConnected = hbMs > 0 && now - hbMs < 45_000;
    return {
      pairingToken: this.state.pairingToken,
      pairingTokenCreatedAt: this.state.pairingTokenCreatedAt,
      extensionConnected,
      lastExtensionHeartbeatAt: this.state.lastExtensionHeartbeatAt || null,
      lastExtensionLabel: this.state.lastExtensionLabel || null,
      quotaPaused: this.state.quotaPaused,
      quotaPausedAt: this.state.quotaPausedAt || null,
      quotaReason: this.state.quotaReason || null,
      lastError: this.state.lastError || null,
      suggestedAuthUserIndex: this.state.suggestedAuthUserIndex,
      counts: {
        pending: jobs.filter((j) => j.status === "pending").length,
        claimed: jobs.filter((j) => j.status === "claimed").length,
        completed: jobs.filter((j) => j.status === "completed").length,
        failed: jobs.filter((j) => j.status === "failed").length,
      },
      recentJobs: jobs.filter((j) => j.status !== "cancelled").slice(-60).reverse(),
      recentLogs: (this.state.logs || []).slice(-18).reverse(),
      selectors: this.getSelectorsConfig(),
    };
  }

  getSelectorsConfig(): BridgeSelectorsConfig {
    if (this.state.selectors && Array.isArray(this.state.selectors.editorSelectors)) {
      return {
        ...DEFAULT_BRIDGE_SELECTORS,
        ...this.state.selectors,
        targetUrl: this.state.selectors.targetUrl || DEFAULT_BRIDGE_SELECTORS.targetUrl,
        captureMode: this.state.selectors.captureMode || DEFAULT_BRIDGE_SELECTORS.captureMode,
        autoDownloadPanelKit: Boolean(this.state.selectors.autoDownloadPanelKit),
        downloadMenuSelectors:
          Array.isArray(this.state.selectors.downloadMenuSelectors) &&
          this.state.selectors.downloadMenuSelectors.length > 0
            ? this.state.selectors.downloadMenuSelectors
            : DEFAULT_BRIDGE_SELECTORS.downloadMenuSelectors,
        downloadButtonSelectors:
          Array.isArray(this.state.selectors.downloadButtonSelectors) &&
          this.state.selectors.downloadButtonSelectors.length > 0
            ? this.state.selectors.downloadButtonSelectors
            : DEFAULT_BRIDGE_SELECTORS.downloadButtonSelectors,
        siteMacros: this.state.selectors.siteMacros || {},
      };
    }
    return {
      ...DEFAULT_BRIDGE_SELECTORS,
      updatedAt: this.state.pairingTokenCreatedAt,
    };
  }

  updateSelectorsConfig(
    patch: Partial<{
      source: "default" | "calibrated" | "remote";
      targetUrl: string;
      siteHost: string;
      captureMode: BridgeCaptureMode;
      autoDownloadPanelKit: boolean;
      editorSelectors: string[];
      sendSelectors: string[];
      uploadButtonSelectors: string[];
      downloadMenuSelectors: string[];
      downloadButtonSelectors: string[];
      fileInputSelectors: string[];
      quotaPatterns: string[];
    }>,
  ): BridgeSelectorsConfig {
    const cur = this.getSelectorsConfig();
    const cleanList = (arr: unknown, fallback: string[]): string[] => {
      if (!Array.isArray(arr)) return fallback;
      const filtered = arr
        .filter((x): x is string => typeof x === "string")
        .map((x) => x.trim())
        .filter((x) => x.length > 0 && x.length <= 320);
      return filtered.length > 0 ? Array.from(new Set(filtered)).slice(0, 16) : fallback;
    };

    const nextTargetUrl =
      typeof patch.targetUrl === "string" && /^https?:\/\//i.test(patch.targetUrl.trim())
        ? patch.targetUrl.trim()
        : cur.targetUrl || DEFAULT_BRIDGE_SELECTORS.targetUrl;

    const nextCaptureMode: BridgeCaptureMode =
      patch.captureMode === "downloads-watch" ||
      patch.captureMode === "dom-image" ||
      patch.captureMode === "auto"
        ? patch.captureMode
        : cur.captureMode || "auto";

    const nextAutoKit =
      typeof patch.autoDownloadPanelKit === "boolean"
        ? patch.autoDownloadPanelKit
        : Boolean(cur.autoDownloadPanelKit);

    const nextEditor = cleanList(patch.editorSelectors, cur.editorSelectors);
    const nextSend = cleanList(patch.sendSelectors, cur.sendSelectors);
    const nextUpload = cleanList(patch.uploadButtonSelectors, cur.uploadButtonSelectors);
    const nextDownloadMenu = cleanList(
      patch.downloadMenuSelectors,
      cur.downloadMenuSelectors || DEFAULT_BRIDGE_SELECTORS.downloadMenuSelectors,
    );
    const nextDownload = cleanList(
      patch.downloadButtonSelectors,
      cur.downloadButtonSelectors || DEFAULT_BRIDGE_SELECTORS.downloadButtonSelectors,
    );

    const nextMacros: Record<string, SiteMacroProfile> = { ...(cur.siteMacros || {}) };
    let hostKey = typeof patch.siteHost === "string" ? patch.siteHost.trim().toLowerCase() : "";
    if (!hostKey && /^https?:\/\//i.test(nextTargetUrl)) {
      try {
        hostKey = new URL(nextTargetUrl).hostname.toLowerCase();
      } catch {}
    }
    if (
      hostKey &&
      (patch.editorSelectors ||
        patch.sendSelectors ||
        patch.uploadButtonSelectors ||
        patch.downloadMenuSelectors ||
        patch.downloadButtonSelectors)
    ) {
      const prevMacro = nextMacros[hostKey];
      nextMacros[hostKey] = {
        targetUrl: nextTargetUrl,
        editorSelectors: patch.editorSelectors ? nextEditor : prevMacro?.editorSelectors || nextEditor,
        sendSelectors: patch.sendSelectors ? nextSend : prevMacro?.sendSelectors || nextSend,
        uploadButtonSelectors: patch.uploadButtonSelectors
          ? nextUpload
          : prevMacro?.uploadButtonSelectors || nextUpload,
        downloadMenuSelectors: patch.downloadMenuSelectors
          ? nextDownloadMenu
          : prevMacro?.downloadMenuSelectors || nextDownloadMenu,
        downloadButtonSelectors: patch.downloadButtonSelectors
          ? nextDownload
          : prevMacro?.downloadButtonSelectors || nextDownload,
        updatedAt: new Date().toISOString(),
      };
    }

    const next: BridgeSelectorsConfig = {
      version: (cur.version || 1) + 1,
      updatedAt: new Date().toISOString(),
      source:
        patch.source === "calibrated" || patch.source === "remote" || patch.source === "default"
          ? patch.source
          : cur.source === "calibrated"
            ? "calibrated"
            : "calibrated",
      targetUrl: nextTargetUrl,
      captureMode: nextCaptureMode,
      autoDownloadPanelKit: nextAutoKit,
      editorSelectors: nextEditor,
      sendSelectors: nextSend,
      uploadButtonSelectors: nextUpload,
      downloadMenuSelectors: nextDownloadMenu,
      downloadButtonSelectors: nextDownload,
      fileInputSelectors: cleanList(patch.fileInputSelectors, cur.fileInputSelectors),
      quotaPatterns: cleanList(patch.quotaPatterns, cur.quotaPatterns),
      siteMacros: nextMacros,
    };
    this.state.selectors = next;
    this.recordLog(
      "info",
      `تم تحديث إعدادات وماكرو الجسر (${hostKey || "عام"} · v${next.version}).`,
    );
    this.saveToDisk();
    return next;
  }

  resetSelectorsConfig(): BridgeSelectorsConfig {
    this.state.selectors = undefined;
    this.recordLog("info", "تمت استعادة المحددات الافتراضية لجسر المتصفح الشامل.");
    this.saveToDisk();
    return this.getSelectorsConfig();
  }

  enqueueJob(input: {
    projectId: string;
    chapterId: string;
    panelId: string;
    panelOrder: number;
    prompt: string;
    compactPrompt?: string;
    negativePrompt?: string;
    scriptSummary?: string;
    aspectRatio?: string;
    targetUrl?: string;
    captureMode?: BridgeCaptureMode;
    autoDownloadPanelKit?: boolean;
    stripPanelIds?: string[];
    stripCount?: 2 | 3;
    references?: BridgeReferenceImage[];
  }): GeminiBridgeJob {
    // Cancel duplicate pending/claimed job for same panelId so latest prompt wins cleanly
    const nowIso = new Date().toISOString();
    const cfg = this.getSelectorsConfig();
    for (const j of this.state.jobs) {
      if (
        j.panelId === input.panelId &&
        (j.status === "pending" || j.status === "claimed")
      ) {
        j.status = "cancelled";
        j.updatedAt = nowIso;
      }
    }
    const resolvedTargetUrl =
      typeof input.targetUrl === "string" && /^https?:\/\//i.test(input.targetUrl.trim())
        ? input.targetUrl.trim()
        : cfg.targetUrl || DEFAULT_BRIDGE_SELECTORS.targetUrl;
    const cleanStripIds =
      Array.isArray(input.stripPanelIds) && input.stripPanelIds.length >= 2
        ? input.stripPanelIds.slice(0, 3).map((id) => String(id).trim()).filter(Boolean)
        : undefined;
    const cleanStripCount: 2 | 3 | undefined =
      cleanStripIds && cleanStripIds.length >= 2
        ? (cleanStripIds.length <= 2 ? 2 : 3)
        : undefined;
    const job: GeminiBridgeJob = {
      id: `gweb-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`,
      projectId: input.projectId,
      chapterId: input.chapterId,
      panelId: input.panelId,
      panelOrder: Number(input.panelOrder) || 1,
      prompt: input.prompt,
      compactPrompt: input.compactPrompt,
      negativePrompt: input.negativePrompt,
      scriptSummary: input.scriptSummary,
      aspectRatio: input.aspectRatio || (cleanStripIds ? "9:16" : "2:3"),
      targetUrl: resolvedTargetUrl,
      captureMode: input.captureMode || cfg.captureMode || "auto",
      autoDownloadPanelKit:
        typeof input.autoDownloadPanelKit === "boolean"
          ? input.autoDownloadPanelKit
          : cfg.autoDownloadPanelKit,
      stripPanelIds: cleanStripIds,
      stripCount: cleanStripCount,
      references: Array.isArray(input.references) ? input.references.slice(0, 6) : [],
      status: "pending",
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.state.jobs.push(job);
    this.saveToDisk();
    return job;
  }

  claimNextJob(workerLabel?: string): {
    paused: boolean;
    quotaReason?: string;
    suggestedAuthUserIndex: number;
    job: GeminiBridgeJob | null;
  } {
    this.recordHeartbeat(workerLabel);
    if (this.state.quotaPaused) {
      return {
        paused: true,
        quotaReason: this.state.quotaReason || "انتهت حصة الحساب الحالي في الموقع المستهدف.",
        suggestedAuthUserIndex: this.state.suggestedAuthUserIndex,
        job: null,
      };
    }
    // Re-release stale claimed jobs older than 4 minutes so slow AI image sites never trigger duplicate uploads
    const now = Date.now();
    for (const j of this.state.jobs) {
      if (j.status === "claimed" && j.claimedAt && now - Date.parse(j.claimedAt) > 240_000) {
        j.status = "pending";
        j.claimedAt = undefined;
        j.updatedAt = new Date().toISOString();
        this.recordLog("warn", `أُعيدت اللوحة #${j.panelOrder} للطابور تلقائياً بعد توقف الاستجابة (مهلة 4 دقائق).`, j.id);
      }
    }
    const next = this.state.jobs.find((j) => j.status === "pending") || null;
    if (next) {
      const nowIso = new Date().toISOString();
      next.status = "claimed";
      next.attempts = (next.attempts || 0) + 1;
      next.claimedAt = nowIso;
      next.updatedAt = nowIso;
      if (workerLabel) next.claimedByLabel = workerLabel.slice(0, 64);
      this.recordLog("info", `استلمت الإضافة اللوحة #${next.panelOrder} (محاولة ${next.attempts}).`, next.id);
      this.saveToDisk();
    }
    return {
      paused: false,
      suggestedAuthUserIndex: this.state.suggestedAuthUserIndex,
      job: next,
    };
  }

  getJobById(jobId: string): GeminiBridgeJob | undefined {
    return this.state.jobs.find((j) => j.id === jobId);
  }

  completeJob(
    jobId: string,
    resultImageUrl: string,
    slicedImageUrls?: string[],
  ): GeminiBridgeJob | null {
    const job = this.state.jobs.find((j) => j.id === jobId);
    if (!job) return null;
    const nowIso = new Date().toISOString();
    job.status = "completed";
    job.resultImageUrl = resultImageUrl;
    if (Array.isArray(slicedImageUrls) && slicedImageUrls.length > 0) {
      job.slicedImageUrls = slicedImageUrls;
      this.recordLog(
        "info",
        `تم تقطيع شريط اللوحة #${job.panelOrder} تلقائياً إلى ${slicedImageUrls.length} لوحات منفصلة.`,
        job.id,
      );
    }
    job.completedAt = nowIso;
    job.updatedAt = nowIso;
    job.error = undefined;
    this.saveToDisk();
    return job;
  }

  markQuotaHit(jobId?: string, reason?: string): void {
    const nowIso = new Date().toISOString();
    if (jobId) {
      const job = this.state.jobs.find((j) => j.id === jobId);
      if (job && job.status === "claimed") {
        job.status = "pending";
        job.claimedAt = undefined;
        job.updatedAt = nowIso;
      }
    }
    this.state.quotaPaused = true;
    this.state.quotaPausedAt = nowIso;
    this.state.quotaReason =
      (reason || "").trim().slice(0, 240) ||
      "تم بلوغ الحد الأقصى لتوليد الصور على الحساب الحالي في الموقع المستهدف.";
    this.state.suggestedAuthUserIndex = (this.state.suggestedAuthUserIndex + 1) % 6;
    this.saveToDisk();
  }

  failJob(jobId: string, errorMsg: string): GeminiBridgeJob | null {
    const job = this.state.jobs.find((j) => j.id === jobId);
    if (!job) return null;
    const cleanErr = (errorMsg || "خطأ غير معروف في الإضافة").slice(0, 300);
    job.status = "failed";
    job.error = cleanErr;
    job.updatedAt = new Date().toISOString();
    this.recordLog("error", `فشلت اللوحة #${job.panelOrder}: ${cleanErr}`, job.id);
    this.saveToDisk();
    return job;
  }

  retryFailedJobs(projectId?: string): number {
    const nowIso = new Date().toISOString();
    let count = 0;
    for (const j of this.state.jobs) {
      if (projectId && j.projectId !== projectId) continue;
      if (j.status === "failed" || j.status === "claimed") {
        j.status = "pending";
        j.claimedAt = undefined;
        j.error = undefined;
        j.updatedAt = nowIso;
        count += 1;
      }
    }
    if (count > 0) {
      this.state.lastError = undefined;
      this.recordLog("info", `أُعيد جدولة ${count} مهمة متوقفة/فاشلة.`);
      this.saveToDisk();
    }
    return count;
  }

  resumeQueue(nextAuthUserIndex?: number): void {
    this.state.quotaPaused = false;
    this.state.quotaPausedAt = undefined;
    this.state.quotaReason = undefined;
    if (typeof nextAuthUserIndex === "number" && Number.isFinite(nextAuthUserIndex)) {
      this.state.suggestedAuthUserIndex = Math.max(0, Math.floor(nextAuthUserIndex));
    }
    for (const j of this.state.jobs) {
      if (j.status === "claimed") {
        j.status = "pending";
        j.claimedAt = undefined;
      }
    }
    this.recordLog("info", "تم استئناف طابور جسر المتصفح الشامل.");
    this.saveToDisk();
  }

  clearFinishedJobs(): void {
    this.state.jobs = this.state.jobs.filter(
      (j) => j.status === "pending" || j.status === "claimed",
    );
    this.state.lastError = undefined;
    this.saveToDisk();
  }

  cancelPendingJobs(projectId?: string): number {
    const nowIso = new Date().toISOString();
    let count = 0;
    for (const j of this.state.jobs) {
      if (projectId && j.projectId !== projectId) continue;
      if (j.status === "pending") {
        j.status = "cancelled";
        j.updatedAt = nowIso;
        count += 1;
      }
    }
    if (count > 0) {
      this.recordLog(
        "warn",
        `تم إيقاف المسار وإلغاء ${count} مهمة منتظرة في الطابور (أي صورة قيد التوليد حالياً ستُحفظ بلوحتها عند اكتمالها).`,
      );
      this.saveToDisk();
    }
    return count;
  }

  resetAllJobs(projectId?: string): number {
    const nowIso = new Date().toISOString();
    let cancelledActive = 0;
    const nextJobs: GeminiBridgeJob[] = [];
    for (const j of this.state.jobs) {
      const matchesProject = !projectId || j.projectId === projectId;
      if (!matchesProject) {
        nextJobs.push(j);
        continue;
      }
      if (j.status === "pending" || j.status === "claimed") {
        // Keep short-lived cancelled tombstone so late /complete uploads return 409 instead of writing to panels
        j.status = "cancelled";
        j.claimedAt = undefined;
        j.updatedAt = nowIso;
        cancelledActive += 1;
        nextJobs.push(j);
      } else if (j.status === "cancelled") {
        // Retain recent cancelled tombstones (<15 min) only
        if (Date.now() - Date.parse(j.updatedAt) < 900_000) {
          nextJobs.push(j);
        }
      }
    }
    this.state.jobs = nextJobs.slice(-80);
    this.state.quotaPaused = false;
    this.state.quotaPausedAt = undefined;
    this.state.quotaReason = undefined;
    this.state.lastError = undefined;
    this.state.logs = [];
    this.saveToDisk();
    return cancelledActive;
  }
}
