import JSZip from "jszip";

export async function buildGeminiBridgeExtensionZip(options: {
  studioOrigin: string;
  pairingToken: string;
}): Promise<Buffer> {
  const zip = new JSZip();
  const originClean = (options.studioOrigin || "http://localhost:3000").replace(/\/+$/, "");

  const manifest = {
    manifest_version: 3,
    name: "Sifr Universal Web Bridge (5-Click Macro)",
    version: "2.3.1",
    description:
      "يربط استوديو سِفر للمانهوا بأي موقع توليد صور (Gemini و Whisk و Grok وغيرها) عبر ماكرو معايرة من 5 نقرات (بما فيها زر ... ثم Download) ومراقبة مجلد التنزيلات تلقائياً.",
    permissions: ["storage", "tabs", "scripting", "alarms", "downloads"],
    host_permissions: [
      "https://*/*",
      "http://*/*",
      `${originClean}/*`,
    ],
    background: {
      service_worker: "background.js",
    },
    action: {
      default_popup: "popup.html",
      default_title: "جسر سِفر الشامل",
    },
    content_scripts: [
      {
        matches: ["https://gemini.google.com/*", "https://labs.google/*"],
        js: ["content-gemini.js"],
        run_at: "document_idle",
      },
    ],
  };

  const popupHtml = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8" />
  <title>جسر سِفر الشامل</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; width: 372px; margin: 0; padding: 14px; background: #0e0f12; color: #f4f1ea; }
    h1 { font-size: 14px; margin: 0 0 8px; color: #f59e0b; display: flex; justify-content: space-between; align-items: center; }
    .ver { font-size: 10px; color: #a1a1aa; font-weight: 500; }
    label { display: block; font-size: 11px; color: #a1a1aa; margin: 8px 0 4px; }
    input, select { width: 100%; box-sizing: border-box; padding: 7px 9px; border-radius: 6px; border: 1px solid #27272a; background: #18181b; color: #f4f1ea; font-size: 12px; }
    .presets { display: flex; gap: 5px; margin-top: 5px; flex-wrap: wrap; }
    .preset-btn { flex: 0 0 auto; padding: 4px 8px; font-size: 10.5px; border-radius: 5px; background: #27272a; color: #e4e4e7; border: 1px solid #3f3f46; cursor: pointer; }
    .preset-btn:hover { background: #3f3f46; }
    .check-row { display: flex; align-items: center; gap: 7px; margin-top: 8px; font-size: 11.5px; color: #e4e4e7; }
    .check-row input { width: auto; }
    .row { display: flex; gap: 7px; margin-top: 8px; }
    button { flex: 1; padding: 8px 9px; border-radius: 6px; border: 0; cursor: pointer; font-weight: 600; font-size: 11.5px; }
    .primary { background: #f59e0b; color: #0e0f12; }
    .secondary { background: #27272a; color: #f4f1ea; }
    .accent { background: #0284c7; color: #ffffff; }
    .emerald { background: #059669; color: #ffffff; }
    .danger { background: #991b1b; color: #ffffff; }
    .status { margin-top: 10px; padding: 9px; border-radius: 8px; background: #18181b; border: 1px solid #27272a; font-size: 11px; line-height: 1.6; }
  </style>
</head>
<body>
  <h1><span>جسر سِفر الشامل (أي موقع AI)</span><span class="ver">v2.3.1</span></h1>
  <label>رابط الاستوديو</label>
  <input id="studioUrl" type="url" placeholder="https://..." />
  <label>رمز الإقران (Pairing Token)</label>
  <input id="pairingToken" type="password" placeholder="sifr_br_..." />
  <label>الموقع المستهدف لالتقاط الماكرو</label>
  <input id="targetUrl" type="url" placeholder="https://gemini.google.com/image" />
  <div class="presets">
    <button type="button" class="preset-btn" data-url="https://gemini.google.com/image">Gemini Image</button>
    <button type="button" class="preset-btn" data-url="https://labs.google/fx/tools/whisk">Google Whisk</button>
    <button type="button" class="preset-btn" data-url="https://labs.google/fx/tools/flow">Google Flow</button>
    <button type="button" class="preset-btn" data-url="https://grok.com/imagine">Grok Imagine</button>
  </div>
  <label>وضع التقاط النتيجة</label>
  <select id="captureMode">
    <option value="auto">تلقائي (مراقب التنزيلات + الصفحة)</option>
    <option value="downloads-watch">مراقب التنزيلات فقط (الضغط على زر Download)</option>
    <option value="dom-image">التقاط الصورة من الصفحة مباشرة (DOM)</option>
  </select>
  <label class="check-row">
    <input id="autoDownloadKit" type="checkbox" />
    <span>تنزيل حقيبة مراجع اللوحة والسكربت تلقائياً (Sifr-Panels/)</span>
  </label>
  <label>اسم هذا الملف الشخصي</label>
  <input id="workerLabel" type="text" placeholder="حساب المتصفح الرئيسي" />
  <div class="row">
    <button id="saveBtn" class="secondary">حفظ الإعدادات</button>
    <button id="toggleBtn" class="primary">تفعيل الاستماع</button>
  </div>
  <div class="row">
    <button id="calibrateBtn" class="accent">معايرة الموقع المفتوح (5 نقرات)</button>
  </div>
  <div class="row">
    <button id="captureDlBtn" class="emerald">التقاط آخر تنزيل</button>
    <button id="captureBtn" class="secondary">التقاط من الصفحة</button>
  </div>
  <div class="row">
    <button id="openTargetBtn" class="secondary">فتح الموقع المستهدف</button>
    <button id="switchAcctBtn" class="secondary">تبديل حساب جمناي</button>
  </div>
  <div class="row">
    <button id="resetBridgeBtn" class="danger">تصفير الطابور والمهام</button>
  </div>
  <div id="statusBox" class="status">جارٍ فحص الحالة...</div>
  <script src="popup.js"></script>
</body>
</html>`;

  const popupJs = `const DEFAULT_URL = ${JSON.stringify(originClean)};
const DEFAULT_TOKEN = ${JSON.stringify(options.pairingToken)};

const studioUrlInput = document.getElementById("studioUrl");
const tokenInput = document.getElementById("pairingToken");
const targetUrlInput = document.getElementById("targetUrl");
const captureModeSelect = document.getElementById("captureMode");
const autoDownloadKitInput = document.getElementById("autoDownloadKit");
const labelInput = document.getElementById("workerLabel");
const saveBtn = document.getElementById("saveBtn");
const toggleBtn = document.getElementById("toggleBtn");
const calibrateBtn = document.getElementById("calibrateBtn");
const captureDlBtn = document.getElementById("captureDlBtn");
const captureBtn = document.getElementById("captureBtn");
const switchAcctBtn = document.getElementById("switchAcctBtn");
const openTargetBtn = document.getElementById("openTargetBtn");
const resetBridgeBtn = document.getElementById("resetBridgeBtn");
const statusBox = document.getElementById("statusBox");

function setStatusText(msg) {
  statusBox.textContent = msg;
}

async function callViaBackground(type, payload = {}) {
  return await chrome.runtime.sendMessage({ type, ...payload });
}

document.querySelectorAll(".preset-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    targetUrlInput.value = btn.getAttribute("data-url") || "https://gemini.google.com/image";
  });
});

async function loadConfig() {
  const data = await chrome.storage.local.get([
    "studioUrl",
    "pairingToken",
    "workerLabel",
    "enabled",
    "targetUrl",
    "captureMode",
    "autoDownloadPanelKit",
  ]);
  studioUrlInput.value = data.studioUrl || DEFAULT_URL;
  tokenInput.value = data.pairingToken || DEFAULT_TOKEN;
  targetUrlInput.value = data.targetUrl || "https://gemini.google.com/image";
  captureModeSelect.value = data.captureMode || "auto";
  autoDownloadKitInput.checked = Boolean(data.autoDownloadPanelKit);
  labelInput.value = data.workerLabel || "حساب المتصفح الرئيسي";
  toggleBtn.textContent = data.enabled !== false ? "إيقاف الاستماع" : "تفعيل الاستماع";
  refreshServerStatus();
}

async function persistPopupFields(extra = {}) {
  const studioUrl = studioUrlInput.value.trim().replace(/\\/+$/, "");
  const targetUrl = targetUrlInput.value.trim() || "https://gemini.google.com/image";
  const captureMode = captureModeSelect.value || "auto";
  const autoDownloadPanelKit = Boolean(autoDownloadKitInput.checked);
  await chrome.storage.local.set({
    studioUrl,
    pairingToken: tokenInput.value.trim(),
    workerLabel: labelInput.value.trim() || "حساب المتصفح",
    targetUrl,
    captureMode,
    autoDownloadPanelKit,
    ...extra,
  });
  await callViaBackground("SIFR_SAVE_SELECTORS", {
    selectors: {
      targetUrl,
      captureMode,
      autoDownloadPanelKit,
    },
  });
}

async function refreshServerStatus() {
  const studioUrl = studioUrlInput.value.trim().replace(/\\/+$/, "");
  const token = tokenInput.value.trim();
  if (!studioUrl || !token) {
    setStatusText("أدخل رابط الاستوديو ورمز الإقران.");
    return;
  }
  const res = await callViaBackground("SIFR_GET_STATUS");
  if (!res || !res.ok) {
    setStatusText("تعذر الاتصال بالاستوديو: " + (res?.error || "تأكد أن الاستوديو مفتوح ورمز الإقران صحيح."));
    return;
  }
  const st = res.data;
  if (st.selectors) {
    if (!targetUrlInput.value.trim() && st.selectors.targetUrl) targetUrlInput.value = st.selectors.targetUrl;
  }
  const macroHosts = st.selectors?.siteMacros ? Object.keys(st.selectors.siteMacros) : [];
  const macroSummary = macroHosts.length > 0 ? (" | مواقع معايرة: " + macroHosts.join("، ")) : "";
  const selInfo = st.selectors ? (" | v" + st.selectors.version + macroSummary) : "";
  const pollLine = res.lastPollError ? ("\\nتنبيه الاتصال: " + res.lastPollError) : "";
  const stateLine = st.quotaPaused
    ? "متوقف مؤقتاً بسبب الحصة (" + (st.quotaReason || "بدّل الحساب") + ")" + pollLine
    : "جاهز — انتظار: " + (st.counts?.pending || 0) + " | قيد التوليد: " + (st.counts?.claimed || 0) + " | مكتمل: " + (st.counts?.completed || 0) + selInfo + pollLine;
  setStatusText(stateLine);
}

saveBtn.addEventListener("click", async () => {
  await persistPopupFields();
  await refreshServerStatus();
});

toggleBtn.addEventListener("click", async () => {
  const cur = await chrome.storage.local.get(["enabled"]);
  const next = cur.enabled === false;
  await persistPopupFields({ enabled: next });
  toggleBtn.textContent = next ? "إيقاف الاستماع" : "تفعيل الاستماع";
  chrome.runtime.sendMessage({ type: "SIFR_POLL_NOW" });
});

calibrateBtn.addEventListener("click", async () => {
  const res = await callViaBackground("SIFR_START_CALIBRATION");
  if (res?.ok) {
    setStatusText("انقر بالترتيب على: 1) زر الرفع (+)، 2) مربع الكتابة، 3) زر الإرسال، 4) زر القائمة (...)، 5) زر التنزيل Download.");
    window.close();
  } else {
    setStatusText(res?.error || "افتح تبويب موقع التوليد أولاً ثم أعد الضغط.");
  }
});

captureDlBtn.addEventListener("click", async () => {
  setStatusText("جارٍ قراءة آخر صورة مكتملة من مجلد التنزيلات...");
  const res = await callViaBackground("SIFR_CAPTURE_LATEST_DOWNLOAD");
  if (res?.ok) {
    setStatusText("تم إرسال آخر صورة منزّلة للاستوديو بنجاح!");
  } else {
    setStatusText(res?.error || "تعذّر التقاط آخر صورة منزّلة.");
  }
});

captureBtn.addEventListener("click", async () => {
  const res = await callViaBackground("SIFR_TRIGGER_CAPTURE");
  if (res?.ok) {
    setStatusText("تم إرسال أمر التقاط أحدث صورة ظاهرة في التبويب المفتوح.");
  } else {
    setStatusText(res?.error || "افتح تبويب موقع التوليد أولاً.");
  }
});

switchAcctBtn.addEventListener("click", async () => {
  const res = await callViaBackground("SIFR_RESUME_QUEUE");
  const nextIdx = typeof res?.suggestedAuthUserIndex === "number" ? res.suggestedAuthUserIndex : 1;
  await chrome.tabs.create({ url: "https://gemini.google.com/image?authuser=" + nextIdx });
  chrome.runtime.sendMessage({ type: "SIFR_POLL_NOW" });
  await refreshServerStatus();
});

openTargetBtn.addEventListener("click", async () => {
  const url = targetUrlInput.value.trim() || "https://gemini.google.com/image";
  await chrome.tabs.create({ url });
});

resetBridgeBtn.addEventListener("click", async () => {
  setStatusText("جارٍ تصفير الطابور وإلغاء المهام النشطة...");
  const res = await callViaBackground("SIFR_RESET_BRIDGE");
  if (res?.ok) {
    setStatusText("تم تصفير الطابور وإعادة ضبط الملحق بالكامل.");
    await refreshServerStatus();
  } else {
    setStatusText("تم تصفير الملحق محلياً" + (res?.error ? " (" + res.error + ")" : "."));
  }
});

loadConfig();`;

  const backgroundJs = `const DEFAULT_URL = ${JSON.stringify(originClean)};
const DEFAULT_TOKEN = ${JSON.stringify(options.pairingToken)};
let busyPolling = false;
let lastActiveJobId = null;
let lastJobStartedAt = 0;
let lastCaptureMode = "auto";
const completedJobIds = new Set();
const abortedJobIds = new Set();
const exportedDownloadIds = new Set();
let jobsOnCurrentTabCount = 0;
let forceFreshNextTab = false;

let keepAliveTimer = null;

function ensureFastPollLoop() {
  if (!keepAliveTimer) {
    keepAliveTimer = setInterval(() => {
      if (busyPolling) {
        void sendBridgeHeartbeat("", "info", lastActiveJobId);
      } else {
        void pollNextJob();
      }
    }, 3500);
  }
}

async function persistActiveJobState(jobId, captureMode) {
  lastActiveJobId = jobId || null;
  lastJobStartedAt = jobId ? Date.now() : 0;
  if (captureMode) lastCaptureMode = captureMode;
  await chrome.storage.local.set({
    activeJobId: lastActiveJobId,
    activeJobStartedAt: lastJobStartedAt,
    activeJobCaptureMode: lastCaptureMode,
  }).catch(() => {});
}

async function restoreActiveJobState() {
  if (lastActiveJobId) return;
  const st = await chrome.storage.local.get(["activeJobId", "activeJobStartedAt", "activeJobCaptureMode"]);
  if (st.activeJobId && !completedJobIds.has(st.activeJobId)) {
    const age = Date.now() - Number(st.activeJobStartedAt || 0);
    if (age >= 0 && age < 360_000) {
      lastActiveJobId = st.activeJobId;
      lastJobStartedAt = Number(st.activeJobStartedAt || Date.now());
      lastCaptureMode = st.activeJobCaptureMode || "auto";
    }
  }
}

async function abortContentScriptsInTabs() {
  try {
    const allTabs = await chrome.tabs.query({});
    for (const t of allTabs) {
      if (t?.id && t.url && /^https?:\\/\\//i.test(t.url)) {
        void chrome.tabs.sendMessage(t.id, { type: "SIFR_ABORT_ACTIVE_JOB" }).catch(() => {});
      }
    }
  } catch {}
}

async function sendBridgeHeartbeat(message = "", level = "info", jobId = null) {
  const cfg = await getCfg();
  if (!cfg.enabled || !cfg.studioUrl || !cfg.token) return;
  try {
    const res = await callStudioApi(cfg.studioUrl, "/api/bridge/heartbeat", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bridge-Token": cfg.token },
      body: {
        worker: cfg.workerLabel,
        message: message || undefined,
        level,
        jobId: jobId || undefined,
      },
    });
    if (res?.jobCancelled && jobId && lastActiveJobId === jobId) {
      abortedJobIds.add(jobId);
      await persistActiveJobState(null, null);
      await abortContentScriptsInTabs();
    }
  } catch {}
}

async function resetBridgeAll() {
  if (lastActiveJobId) {
    abortedJobIds.add(lastActiveJobId);
  }
  completedJobIds.clear();
  busyPolling = false;
  jobsOnCurrentTabCount = 0;
  forceFreshNextTab = false;
  await persistActiveJobState(null, null);
  await chrome.storage.local.remove(["lastPollError", "lastPollAt", "lastPollOk"]).catch(() => {});
  await abortContentScriptsInTabs();
  const cfg = await getCfg();
  try {
    const data = await callStudioApi(cfg.studioUrl, "/api/bridge/clear", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bridge-Token": cfg.token },
      body: { fullReset: true },
    });
    return { ok: true, ...data };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

async function syncDefaultsIfPackageUpdated() {
  const existing = await chrome.storage.local.get([
    "studioUrl",
    "pairingToken",
    "installedDefaultUrl",
    "installedDefaultToken",
    "enabled",
  ]);
  const patch = {};
  if (!existing.studioUrl || existing.installedDefaultUrl !== DEFAULT_URL) {
    patch.studioUrl = DEFAULT_URL;
    patch.installedDefaultUrl = DEFAULT_URL;
  }
  if (!existing.pairingToken || existing.installedDefaultToken !== DEFAULT_TOKEN) {
    patch.pairingToken = DEFAULT_TOKEN;
    patch.installedDefaultToken = DEFAULT_TOKEN;
  }
  if (typeof existing.enabled !== "boolean") {
    patch.enabled = true;
  }
  if (Object.keys(patch).length > 0) {
    await chrome.storage.local.set(patch);
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  await syncDefaultsIfPackageUpdated();
  chrome.alarms.create("sifrBridgePoll", { delayInMinutes: 0.1, periodInMinutes: 0.5 });
  ensureFastPollLoop();
  void syncRemoteSelectors();
  void pollNextJob();
});

chrome.runtime.onStartup.addListener(async () => {
  await syncDefaultsIfPackageUpdated();
  chrome.alarms.create("sifrBridgePoll", { delayInMinutes: 0.1, periodInMinutes: 0.5 });
  ensureFastPollLoop();
  void pollNextJob();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "sifrBridgePoll") {
    ensureFastPollLoop();
    void pollNextJob();
  }
});

ensureFastPollLoop();
void syncDefaultsIfPackageUpdated().then(() => pollNextJob());

chrome.downloads.onChanged.addListener((delta) => {
  if (delta?.state?.current === "complete") {
    if (exportedDownloadIds.has(delta.id)) return;
    void handleCompletedDownload(delta.id);
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "SIFR_POLL_NOW") {
    void pollNextJob().then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg?.type === "SIFR_GET_STATUS") {
    void getStudioStatus().then((res) => sendResponse(res));
    return true;
  }
  if (msg?.type === "SIFR_RESUME_QUEUE") {
    void resumeStudioQueue().then((res) => sendResponse(res));
    return true;
  }
  if (msg?.type === "SIFR_SAVE_SELECTORS") {
    void pushCalibratedSelectors(msg.selectors || {}).then((res) => sendResponse(res));
    return true;
  }
  if (msg?.type === "SIFR_SYNC_SELECTORS") {
    void syncRemoteSelectors().then((res) => sendResponse(res));
    return true;
  }
  if (msg?.type === "SIFR_START_CALIBRATION") {
    void sendToActiveOrTargetTab({ type: "SIFR_ENTER_CALIBRATION" }, true).then((res) => sendResponse(res));
    return true;
  }
  if (msg?.type === "SIFR_TRIGGER_CAPTURE") {
    void sendToActiveOrTargetTab({ type: "SIFR_CAPTURE_LATEST_IMAGE", jobId: lastActiveJobId }, true).then((res) => sendResponse(res));
    return true;
  }
  if (msg?.type === "SIFR_CAPTURE_LATEST_DOWNLOAD") {
    void captureLatestImageDownload(msg.jobId || lastActiveJobId).then((res) => sendResponse(res));
    return true;
  }
  if (msg?.type === "SIFR_RESET_BRIDGE") {
    void resetBridgeAll().then((res) => sendResponse(res));
    return true;
  }
  if (msg?.type === "SIFR_CHECK_JOB_DONE") {
    const jid = msg.jobId || lastActiveJobId;
    sendResponse({
      ok: true,
      done: Boolean(jid && completedJobIds.has(jid)),
      aborted: Boolean(jid && abortedJobIds.has(jid)),
    });
    return false;
  }
  if (msg?.type === "SIFR_JOB_LOG") {
    void sendBridgeHeartbeat(String(msg.message || ""), msg.level || "info", msg.jobId || lastActiveJobId)
      .then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg?.type === "SIFR_FETCH_IMAGE_DATAURL" && msg.url) {
    void fetchExternalImageAsDataUrl(String(msg.url)).then((res) => sendResponse(res));
    return true;
  }
  if (msg?.type === "SIFR_JOB_RESULT") {
    void submitJobResult(msg).then((res) => sendResponse(res));
    return true;
  }
  if (msg?.type === "SIFR_JOB_FAIL") {
    void reportJobFail(msg).then((res) => sendResponse(res));
    return true;
  }
  if (msg?.type === "SIFR_QUOTA_HIT") {
    void reportQuotaHit(msg).then((res) => sendResponse(res));
    return true;
  }
  return false;
});

async function fetchExternalImageAsDataUrl(imageUrl) {
  if (!imageUrl || (!/^https?:\\/\\//i.test(imageUrl) && !/^data:image\\//i.test(imageUrl))) {
    return { ok: false, error: "Invalid external image URL" };
  }
  if (/^data:image\\//i.test(imageUrl)) {
    return { ok: true, dataUrl: imageUrl };
  }
  let lastErr = null;
  for (const credentials of ["include", "omit"]) {
    try {
      const resp = await fetch(imageUrl, { credentials, redirect: "follow" });
      if (!resp.ok) {
        lastErr = "HTTP " + resp.status;
        continue;
      }
      const ct = (resp.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (!ct.startsWith("image/")) {
        lastErr = "Non-image content-type: " + (ct || "empty");
        continue;
      }
      const buf = await resp.arrayBuffer();
      if (!buf || buf.byteLength < 500) {
        lastErr = "Image payload too small";
        continue;
      }
      return { ok: true, dataUrl: "data:" + ct + ";base64," + arrayBufferToBase64(buf) };
    } catch (err) {
      lastErr = String(err?.message || err);
    }
  }
  return { ok: false, error: lastErr || "Background image fetch failed" };
}

async function getCfg() {
  const cfg = await chrome.storage.local.get([
    "studioUrl",
    "pairingToken",
    "workerLabel",
    "enabled",
    "cachedSelectors",
    "targetUrl",
    "captureMode",
    "autoDownloadPanelKit",
  ]);
  return {
    studioUrl: (cfg.studioUrl || DEFAULT_URL).replace(/\\/+$/, ""),
    token: cfg.pairingToken || DEFAULT_TOKEN,
    workerLabel: cfg.workerLabel || "Chrome Universal Bridge",
    enabled: cfg.enabled !== false,
    cachedSelectors: cfg.cachedSelectors || null,
    targetUrl: cfg.targetUrl || cfg.cachedSelectors?.targetUrl || "https://gemini.google.com/image",
    captureMode: cfg.captureMode || cfg.cachedSelectors?.captureMode || "auto",
    autoDownloadPanelKit:
      typeof cfg.autoDownloadPanelKit === "boolean"
        ? cfg.autoDownloadPanelKit
        : Boolean(cfg.cachedSelectors?.autoDownloadPanelKit),
  };
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, Array.from(chunk));
  }
  return btoa(binary);
}

function isImageDownloadItem(item) {
  if (!item) return false;
  const fname = (item.filename || "").toLowerCase();
  if (fname.includes("sifr-panels")) return false;
  const mime = (item.mime || "").toLowerCase();
  if (mime.startsWith("image/")) return true;
  return /\\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(fname);
}

function inferImageMime(item, fetchedMime) {
  if (fetchedMime && fetchedMime.startsWith("image/")) return fetchedMime;
  if (item?.mime && item.mime.startsWith("image/")) return item.mime;
  const fname = (item?.filename || "").toLowerCase();
  if (fname.endsWith(".jpg") || fname.endsWith(".jpeg")) return "image/jpeg";
  if (fname.endsWith(".webp")) return "image/webp";
  return "image/png";
}

async function downloadItemToDataUrl(item) {
  const candidates = [];
  if (item.url && /^https?:\\/\\//i.test(item.url)) candidates.push(item.url);
  if (item.finalUrl && /^https?:\\/\\//i.test(item.finalUrl) && item.finalUrl !== item.url) {
    candidates.push(item.finalUrl);
  }
  if (item.url && /^data:image\\//i.test(item.url)) {
    return item.url;
  }
  if (item.filename) {
    const normalized = item.filename.replace(/\\\\/g, "/");
    candidates.push(normalized.startsWith("/") ? "file://" + normalized : "file:///" + normalized);
  }

  let lastErr = null;
  for (const url of candidates) {
    try {
      const resp = await fetch(url);
      if (!resp.ok) continue;
      const buf = await resp.arrayBuffer();
      if (!buf || buf.byteLength < 500) continue;
      const mime = inferImageMime(item, resp.headers.get("content-type"));
      return "data:" + mime + ";base64," + arrayBufferToBase64(buf);
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(
    "تعذر قراءة الملف المنزل محلياً (" +
      String(lastErr?.message || lastErr || "file access denied") +
      "). فعّل «Allow access to file URLs» في إعدادات الإضافة أو التقط الصورة يدوياً."
  );
}

async function handleCompletedDownload(downloadId) {
  try {
    await restoreActiveJobState();
    if (!lastActiveJobId || completedJobIds.has(lastActiveJobId)) return;
    if (lastCaptureMode === "dom-image") return;
    if (Date.now() - lastJobStartedAt > 360_000) return;

    const items = await chrome.downloads.search({ id: downloadId });
    const item = items?.[0];
    if (!isImageDownloadItem(item)) return;
    const dlStartedMs = item.startTime ? Date.parse(item.startTime) : 0;
    if (dlStartedMs > 0 && lastJobStartedAt > 0 && dlStartedMs < lastJobStartedAt - 2000) {
      return;
    }

    await sendBridgeHeartbeat("تم رصد تنزيل صورة مكتملة — جارٍ رفعها للاستوديو...", "info", lastActiveJobId);
    const dataUrl = await downloadItemToDataUrl(item);
    await submitJobResult({ jobId: lastActiveJobId, imageDataUrl: dataUrl });
  } catch (err) {
    console.warn("Sifr downloads watcher warning:", err);
    void sendBridgeHeartbeat("تعذّر قراءة الصورة المنزّلة: " + String(err?.message || err), "warn", lastActiveJobId);
  }
}

async function captureLatestImageDownload(explicitJobId) {
  const targetJobId = explicitJobId || lastActiveJobId;
  if (!targetJobId) {
    return { ok: false, error: "لا توجد مهمة نشطة لربط الصورة بها." };
  }
  try {
    const items = await chrome.downloads.search({ limit: 20, orderBy: ["-startTime"] });
    const candidate = items.find(
      (it) =>
        it.state === "complete" &&
        !exportedDownloadIds.has(it.id) &&
        isImageDownloadItem(it),
    );
    if (!candidate) {
      return { ok: false, error: "لم يتم العثور على صورة مكتملة حديثاً في مجلد التنزيلات." };
    }
    const dataUrl = await downloadItemToDataUrl(candidate);
    return await submitJobResult({ jobId: targetJobId, imageDataUrl: dataUrl });
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

async function safeStartDownload(options) {
  return await new Promise((resolve) => {
    chrome.downloads.download(options, (downloadId) => {
      if (typeof downloadId === "number") {
        exportedDownloadIds.add(downloadId);
        resolve(downloadId);
      } else {
        resolve(null);
      }
    });
  });
}

async function downloadPanelKitToFolder(job, hydratedRefs) {
  const folder = "Sifr-Panels/ch-p" + String(job.panelOrder || 1).padStart(2, "0") + "-" + String(job.id || "").slice(-4);
  const promptBody =
    (job.prompt || job.compactPrompt || "") +
    (job.negativePrompt ? "\\n\\nNEGATIVE PROMPT:\\n" + job.negativePrompt : "");
  await safeStartDownload({
    url: "data:text/plain;charset=utf-8," + encodeURIComponent(promptBody),
    filename: folder + "/00-prompt.txt",
    conflictAction: "overwrite",
    saveAs: false,
  });
  const scriptBody =
    "Panel #" +
    (job.panelOrder || 1) +
    "\\nAspect Ratio: " +
    (job.aspectRatio || "2:3") +
    "\\nTarget URL: " +
    (job.targetUrl || "") +
    "\\n\\nScene Action & Dialogue:\\n" +
    (job.scriptSummary || "N/A");
  await safeStartDownload({
    url: "data:text/plain;charset=utf-8," + encodeURIComponent(scriptBody),
    filename: folder + "/00-script.txt",
    conflictAction: "overwrite",
    saveAs: false,
  });
  for (let i = 0; i < hydratedRefs.length; i++) {
    const ref = hydratedRefs[i];
    const ext = (ref.mime || "").includes("png") ? "png" : (ref.mime || "").includes("webp") ? "webp" : "jpg";
    const safeKind = String(ref.kind || "ref").replace(/[^a-z0-9_-]/gi, "_");
    await safeStartDownload({
      url: "data:" + (ref.mime || "image/png") + ";base64," + ref.base64,
      filename: folder + "/ref-" + (i + 1) + "-" + safeKind + "." + ext,
      conflictAction: "overwrite",
      saveAs: false,
    });
  }
}

async function getCandidateStudioTabs(studioUrl) {
  const candidates = [];
  const seen = new Set();
  const pushUnique = (t) => {
    if (t && t.id && !seen.has(t.id)) {
      seen.add(t.id);
      candidates.push(t);
    }
  };
  try {
    const exact = await chrome.tabs.query({ url: studioUrl + "/*" });
    exact.forEach(pushUnique);
  } catch {}
  try {
    const allTabs = await chrome.tabs.query({});
    const targetHost = getHostnameSafe(studioUrl);
    if (targetHost) {
      allTabs
        .filter((t) => getHostnameSafe(t.url || "") === targetHost)
        .forEach(pushUnique);
    }
    allTabs
      .filter((t) => t.url && /^https:\\/\\/ais-(dev|pre)-[^/]+\\.run\\.app/i.test(t.url))
      .forEach(pushUnique);
    allTabs
      .filter((t) => t.url && /^https:\\/\\/aistudio\\.google\\.com\\//i.test(t.url))
      .forEach(pushUnique);
  } catch {}
  return candidates;
}

async function findStudioTab(studioUrl) {
  const tabs = await getCandidateStudioTabs(studioUrl);
  return tabs[0] || null;
}

async function callStudioApi(studioUrl, endpoint, options = {}) {
  const fullUrl = studioUrl + endpoint;
  let directErrMsg = "";
  try {
    const res = await fetch(fullUrl, {
      method: options.method || "GET",
      headers: options.headers || {},
      body: options.body ? JSON.stringify(options.body) : undefined,
      credentials: "omit",
    });
    const text = await res.text();
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    let data = null;
    if (ct.includes("application/json") || text.trim().startsWith("{") || text.trim().startsWith("[")) {
      try { data = JSON.parse(text); } catch { data = null; }
    }
    if (res.ok && data !== null) return data;
    if (res.status === 401 || res.status === 400 || res.status === 404) {
      throw new Error((data && data.error) || ("HTTP " + res.status));
    }
    directErrMsg =
      data === null
        ? "استجابة غير JSON من خادم الاستوديو (غالباً صفحة تسجيل دخول AI Studio)"
        : ("HTTP " + res.status);
  } catch (directErr) {
    directErrMsg = String(directErr?.message || directErr || directErrMsg || "تعذّر الاتصال المباشر");
  }

  const tabs = await getCandidateStudioTabs(studioUrl);
  if (!tabs.length) {
    throw new Error(directErrMsg + " — افتح تبويب الاستوديو (أو رابط المعاينة المستقل) في المتصفح نفسه.");
  }
  let lastErr = directErrMsg;
  for (const tab of tabs) {
    const isAiStudioWrapper = Boolean(tab.url && /^https:\\/\\/aistudio\\.google\\.com\\//i.test(tab.url));
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: isAiStudioWrapper },
        func: async (expectedOrigin, pathAndQuery, method, headers, bodyData, allowIframeMatch) => {
          try {
            const curOrigin = location.origin || "";
            const isPreviewFrame = /^https:\\/\\/ais-(dev|pre)-[^/]+\\.run\\.app/i.test(curOrigin);
            if (allowIframeMatch && curOrigin !== expectedOrigin && !isPreviewFrame) {
              return { skip: true };
            }
            const finalUrl =
              curOrigin === expectedOrigin || isPreviewFrame
                ? curOrigin + pathAndQuery
                : expectedOrigin + pathAndQuery;
            const res = await fetch(finalUrl, {
              method: method || "GET",
              headers: headers || {},
              body: bodyData !== null && bodyData !== undefined ? JSON.stringify(bodyData) : undefined,
              credentials: "include",
            });
            const text = await res.text();
            let data = null;
            try { data = JSON.parse(text); } catch { data = null; }
            if (res.ok && data !== null) {
              return { ok: true, status: res.status, data };
            }
            return {
              ok: false,
              status: res.status,
              error: (data && data.error) || ("HTTP " + res.status),
            };
          } catch (err) {
            return { ok: false, error: String(err) };
          }
        },
        args: [
          String(studioUrl),
          String(endpoint),
          String(options.method || "GET"),
          options.headers || {},
          options.body === undefined ? null : JSON.parse(JSON.stringify(options.body)),
          isAiStudioWrapper,
        ],
      });
      const hit = (results || []).find((r) => r && r.result && !r.result.skip);
      const resObj = hit ? hit.result : null;
      if (resObj && resObj.ok) return resObj.data;
      if (resObj && resObj.error) {
        lastErr = resObj.error;
        if (resObj.status === 401 || resObj.status === 400 || resObj.status === 404) {
          throw new Error(resObj.error);
        }
      }
    } catch (tabErr) {
      lastErr = String(tabErr?.message || tabErr || lastErr);
      if (/^HTTP (400|401|404)/.test(lastErr) || /token|unauthorized|مفتاح/i.test(lastErr)) {
        throw new Error(lastErr);
      }
    }
  }
  throw new Error(lastErr || "Scripting API call failed — افتح رابط المعاينة المستقل في تبويب منفصل.");
}

async function getStudioStatus() {
  const cfg = await getCfg();
  const meta = await chrome.storage.local.get(["lastPollError", "lastPollAt"]);
  try {
    const data = await callStudioApi(cfg.studioUrl, "/api/bridge/status", {
      headers: { "X-Bridge-Token": cfg.token },
    });
    if (data?.selectors) {
      await chrome.storage.local.set({ cachedSelectors: data.selectors });
    }
    return { ok: true, data, lastPollError: meta.lastPollError || "", lastPollAt: meta.lastPollAt || "" };
  } catch (err) {
    return { ok: false, error: String(err?.message || err), lastPollError: meta.lastPollError || "" };
  }
}

async function resumeStudioQueue() {
  const cfg = await getCfg();
  try {
    const data = await callStudioApi(cfg.studioUrl, "/api/bridge/resume", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bridge-Token": cfg.token },
      body: {},
    });
    return { ok: true, ...data };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

async function syncRemoteSelectors() {
  const cfg = await getCfg();
  try {
    const data = await callStudioApi(cfg.studioUrl, "/api/bridge/selectors", {
      headers: { "X-Bridge-Token": cfg.token },
    });
    if (data?.selectors) {
      await chrome.storage.local.set({ cachedSelectors: data.selectors });
      return { ok: true, selectors: data.selectors };
    }
  } catch {}
  return { ok: false, selectors: cfg.cachedSelectors };
}

async function pushCalibratedSelectors(patch) {
  const cfg = await getCfg();
  const merged = {
    source: "calibrated",
    siteHost: patch.siteHost || undefined,
    targetUrl: patch.targetUrl || undefined,
    captureMode: patch.captureMode || undefined,
    autoDownloadPanelKit:
      typeof patch.autoDownloadPanelKit === "boolean" ? patch.autoDownloadPanelKit : undefined,
    editorSelectors: patch.editorSelectors || undefined,
    sendSelectors: patch.sendSelectors || undefined,
    uploadButtonSelectors: patch.uploadButtonSelectors || undefined,
    downloadMenuSelectors: patch.downloadMenuSelectors || undefined,
    downloadButtonSelectors: patch.downloadButtonSelectors || undefined,
  };
  await chrome.storage.local.set({ cachedSelectors: { ...(cfg.cachedSelectors || {}), ...merged } });
  try {
    const data = await callStudioApi(cfg.studioUrl, "/api/bridge/selectors", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bridge-Token": cfg.token },
      body: merged,
    });
    if (data?.selectors) {
      await chrome.storage.local.set({ cachedSelectors: data.selectors });
      return { ok: true, selectors: data.selectors };
    }
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
  return { ok: true };
}

function getHostnameSafe(urlStr) {
  try {
    return new URL(urlStr).hostname.toLowerCase();
  } catch {
    return "";
  }
}

async function sendToActiveOrTargetTab(message, preferCurrentActive = true) {
  let targetTab = null;
  if (preferCurrentActive) {
    const activeTabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (activeTabs[0]?.url && /^https?:\\/\\//i.test(activeTabs[0].url)) {
      targetTab = activeTabs[0];
    }
  }
  if (!targetTab) {
    const cfg = await getCfg();
    const host = getHostnameSafe(cfg.targetUrl);
    const tabs = host
      ? await chrome.tabs.query({ url: "*://" + host + "/*" })
      : await chrome.tabs.query({ url: "https://gemini.google.com/*" });
    targetTab = tabs[0] || null;
  }
  if (!targetTab) {
    return { ok: false, error: "لا يوجد تبويب موقع توليد مفتوح حالياً." };
  }
  await chrome.tabs.update(targetTab.id, { active: true });
  try {
    return await chrome.tabs.sendMessage(targetTab.id, message);
  } catch {
    await chrome.scripting.executeScript({ target: { tabId: targetTab.id }, files: ["content-gemini.js"] });
    await new Promise((r) => setTimeout(r, 700));
    return await chrome.tabs.sendMessage(targetTab.id, message);
  }
}

async function waitForTabComplete(tabId, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab?.status === "complete") break;
    } catch {
      break;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function resolveOrOpenTargetTab(targetUrl, forceFreshTab = false) {
  const effectiveUrl = /^https?:\\/\\//i.test(targetUrl || "") ? targetUrl : "https://gemini.google.com/image";
  const host = getHostnameSafe(effectiveUrl);
  const queryPattern = host ? "*://" + host + "/*" : "https://gemini.google.com/*";
  const tabs = await chrome.tabs.query({ url: queryPattern });
  let targetTab =
    tabs.find((t) => t.url && t.url.startsWith(effectiveUrl.split("?")[0])) ||
    tabs.find((t) => t.url && (t.url.includes("/image") || t.url.includes("/app"))) ||
    tabs[0];

  const shouldResetChat = Boolean(forceFreshTab || forceFreshNextTab || jobsOnCurrentTabCount >= 3);

  if (!targetTab) {
    targetTab = await chrome.tabs.create({ url: effectiveUrl, active: true });
    jobsOnCurrentTabCount = 0;
    forceFreshNextTab = false;
    await waitForTabComplete(targetTab.id, 18000);
    await new Promise((r) => setTimeout(r, 1800));
  } else if (shouldResetChat) {
    // Open a clean fresh chat periodically or after errors so DOM stays fast and never collides with old outputs
    targetTab = await chrome.tabs.update(targetTab.id, { url: effectiveUrl, active: true });
    jobsOnCurrentTabCount = 0;
    forceFreshNextTab = false;
    await waitForTabComplete(targetTab.id, 15000);
    await new Promise((r) => setTimeout(r, 1100));
  } else {
    await chrome.tabs.update(targetTab.id, { active: true });
    await waitForTabComplete(targetTab.id, 6000);
    await new Promise((r) => setTimeout(r, 450));
  }
  return targetTab;
}

async function fetchRefAsBase64(studioUrl, url) {
  const full = url.startsWith("http") || url.startsWith("data:") ? url : studioUrl + url;
  if (full.startsWith("data:")) {
    const comma = full.indexOf(",");
    const mime = full.slice(5, comma).split(";")[0] || "image/png";
    return { mime, base64: full.slice(comma + 1) };
  }
  let tabs = await getCandidateStudioTabs(studioUrl);
  if (!tabs.length) {
    const created = await chrome.tabs.create({ url: studioUrl, active: false });
    tabs = [created];
  }
  const isRelative = !url.startsWith("http") && !url.startsWith("data:");
  for (const tab of tabs) {
    const isAiStudioWrapper = Boolean(tab.url && /^https:\\/\\/aistudio\\.google\\.com\\//i.test(tab.url));
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: isAiStudioWrapper },
        func: async (expectedOrigin, rawUrl, isRel, fallbackFull, allowIframeMatch) => {
          const curOrigin = location.origin || "";
          const isPreviewFrame = /^https:\\/\\/ais-(dev|pre)-[^/]+\\.run\\.app/i.test(curOrigin);
          if (allowIframeMatch && curOrigin !== expectedOrigin && !isPreviewFrame) {
            return { skip: true };
          }
          const fetchUrl = isRel && (curOrigin === expectedOrigin || isPreviewFrame)
            ? curOrigin + rawUrl
            : fallbackFull;
          const r = await fetch(fetchUrl, { credentials: "include" });
          if (!r.ok) return { ok: false, error: "HTTP " + r.status + " fetching ref" };
          const blob = await r.blob();
          const buf = await blob.arrayBuffer();
          const bytes = new Uint8Array(buf);
          let bin = "";
          for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
          return { ok: true, type: blob.type || "image/png", b64: btoa(bin) };
        },
        args: [String(studioUrl), String(url), isRelative, String(full), isAiStudioWrapper],
      });
      const hit = (results || []).find((r) => r && r.result && !r.result.skip);
      const fetched = hit ? hit.result : null;
      if (fetched && fetched.ok && fetched.b64) {
        return { mime: fetched.type, base64: fetched.b64 };
      }
    } catch {}
  }
  throw new Error("Failed fetching ref image");
}

async function reportJobFail(msg) {
  const cfg = await getCfg();
  const targetJobId = msg.jobId || lastActiveJobId || "none";
  forceFreshNextTab = true;
  if (lastActiveJobId && targetJobId === lastActiveJobId) {
    await persistActiveJobState(null, null);
  }
  try {
    await callStudioApi(cfg.studioUrl, "/api/bridge/jobs/" + encodeURIComponent(targetJobId) + "/fail", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bridge-Token": cfg.token },
      body: { error: msg.error || "فشل غير معروف في صفحة التوليد" }
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

async function pollNextJob() {
  if (busyPolling) return;
  const cfg = await getCfg();
  if (!cfg.enabled || !cfg.studioUrl || !cfg.token) return;
  await restoreActiveJobState();
  if (lastActiveJobId && !completedJobIds.has(lastActiveJobId)) {
    const activeAge = Date.now() - Number(lastJobStartedAt || 0);
    if (activeAge >= 0 && activeAge < 220_000) {
      await sendBridgeHeartbeat("", "info", lastActiveJobId);
      return;
    }
    await persistActiveJobState(null, null);
  }
  busyPolling = true;
  let claimedJobId = null;
  try {
    const data = await callStudioApi(cfg.studioUrl, "/api/bridge/jobs/next?worker=" + encodeURIComponent(cfg.workerLabel), {
      headers: { "X-Bridge-Token": cfg.token }
    });
    await chrome.storage.local.set({ lastPollAt: new Date().toISOString(), lastPollOk: true, lastPollError: "" });
    if (data.paused || !data.job) return;
    if (abortedJobIds.has(data.job.id)) return;
    claimedJobId = data.job.id;
    await persistActiveJobState(claimedJobId, data.job.captureMode || cfg.captureMode || "auto");

    const selRes = await syncRemoteSelectors();
    const activeSelectors = selRes?.selectors || cfg.cachedSelectors || null;
    const effectiveTargetUrl =
      data.job.targetUrl || activeSelectors?.targetUrl || cfg.targetUrl || "https://gemini.google.com/image";

    await sendBridgeHeartbeat("فتح تبويب الموقع المستهدف: " + effectiveTargetUrl, "info", claimedJobId);
    const targetTab = await resolveOrOpenTargetTab(effectiveTargetUrl, false);
    jobsOnCurrentTabCount += 1;

    const rawRefs = (data.job.references || []).slice(0, 4);
    const refResults = await Promise.all(
      rawRefs.map(async (ref) => {
        try {
          const b64 = await fetchRefAsBase64(cfg.studioUrl, ref.url);
          return { name: ref.name, kind: ref.kind, ...b64 };
        } catch (refErr) {
          console.warn("Ref fetch skipped:", ref.name, refErr);
          return null;
        }
      }),
    );
    const hydratedRefs = refResults.filter(Boolean);

    const shouldDownloadKit =
      typeof data.job.autoDownloadPanelKit === "boolean"
        ? data.job.autoDownloadPanelKit
        : Boolean(activeSelectors?.autoDownloadPanelKit || cfg.autoDownloadPanelKit);
    if (shouldDownloadKit) {
      void downloadPanelKitToFolder(data.job, hydratedRefs).catch((e) =>
        console.warn("Panel kit download warning:", e),
      );
    }

    let resp;
    const payload = {
      type: "SIFR_EXECUTE_GEMINI_JOB",
      job: { ...data.job, targetUrl: effectiveTargetUrl, captureMode: lastCaptureMode },
      hydratedRefs,
      selectors: activeSelectors,
    };
    try {
      resp = await chrome.tabs.sendMessage(targetTab.id, payload);
    } catch {
      await chrome.scripting.executeScript({ target: { tabId: targetTab.id }, files: ["content-gemini.js"] });
      await new Promise((r) => setTimeout(r, 800));
      resp = await chrome.tabs.sendMessage(targetTab.id, payload);
    }
    if (resp && resp.ok === false && !completedJobIds.has(claimedJobId)) {
      await reportJobFail({ jobId: claimedJobId, error: resp.error || "تعذّر إكمال المهمة تلقائياً في تبويب الموقع" });
    }
  } catch (err) {
    await chrome.storage.local.set({
      lastPollAt: new Date().toISOString(),
      lastPollOk: false,
      lastPollError: String(err?.message || err),
    }).catch(() => {});
    if (claimedJobId && !completedJobIds.has(claimedJobId)) {
      await reportJobFail({ jobId: claimedJobId, error: String(err?.message || err) });
    }
  } finally {
    busyPolling = false;
  }
}

async function submitJobResult(msg) {
  await restoreActiveJobState();
  const cfg = await getCfg();
  const targetJobId = msg.jobId || lastActiveJobId;
  if (!targetJobId) return { ok: false, error: "لا توجد مهمة نشطة حالياً لإرفاق الصورة بها." };
  if (abortedJobIds.has(targetJobId)) {
    return { ok: false, aborted: true, error: "تم تصفير هذه المهمة." };
  }
  if (completedJobIds.has(targetJobId)) return { ok: true, alreadyCompleted: true };
  try {
    await callStudioApi(cfg.studioUrl, "/api/bridge/jobs/" + encodeURIComponent(targetJobId) + "/complete", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bridge-Token": cfg.token },
      body: { imageDataUrl: msg.imageDataUrl, imageUrl: msg.imageUrl }
    });
    completedJobIds.add(targetJobId);
    if (lastActiveJobId === targetJobId) {
      await persistActiveJobState(null, null);
    }
    setTimeout(() => { void pollNextJob(); }, 350);
    return { ok: true };
  } catch (err) {
    const errMsg = String(err?.message || err);
    if (/409|إلغاء|تصفير/i.test(errMsg)) {
      abortedJobIds.add(targetJobId);
      if (lastActiveJobId === targetJobId) {
        await persistActiveJobState(null, null);
      }
      return { ok: false, aborted: true, error: errMsg };
    }
    await reportJobFail({ jobId: targetJobId, error: "فشل رفع الصورة المولّدة للاستوديو: " + errMsg });
    return { ok: false, error: errMsg };
  }
}

async function reportQuotaHit(msg) {
  const cfg = await getCfg();
  if (lastActiveJobId) {
    await persistActiveJobState(null, null);
  }
  try {
    await callStudioApi(cfg.studioUrl, "/api/bridge/jobs/" + encodeURIComponent(msg.jobId || "none") + "/quota-hit", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bridge-Token": cfg.token },
      body: { reason: msg.reason || "انتهت حصة توليد الصور على الحساب الحالي" }
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}`;

  const contentGeminiJs = `if (!window.__SIFR_BRIDGE_LOADED__) {
window.__SIFR_BRIDGE_LOADED__ = true;

const DEFAULT_SELECTORS = {
  editorSelectors: [
    'div[contenteditable="true"][aria-label*="Describe your image" i]',
    'div[contenteditable="true"][data-placeholder*="Describe your image" i]',
    'div[contenteditable="true"][aria-label*="صف صورتك"]',
    'textarea[placeholder*="Describe your image" i]',
    'rich-textarea div[contenteditable="true"]',
    'div[contenteditable="true"][role="textbox"]',
    'div[contenteditable="true"]',
    'textarea'
  ],
  sendSelectors: [
    'button[aria-label*="Send" i]:not([disabled])',
    'button[aria-label*="إرسال"]:not([disabled])',
    'button[aria-label*="Submit" i]:not([disabled])',
    'button[aria-label*="Generate" i]:not([disabled])',
    'button[aria-label*="Create" i]:not([disabled])',
    'button[aria-label*="إنشاء"]:not([disabled])',
    'button.send-button:not([disabled])',
    'button[mattooltip*="Send" i]:not([disabled])'
  ],
  uploadButtonSelectors: [
    'button[aria-label*="Upload" i]',
    'button[aria-label*="Add image" i]',
    'button[aria-label*="Add file" i]',
    'button[aria-label*="إضافة"]',
    'button[aria-label*="تحميل"]',
    'button[aria-label*="رفع"]'
  ],
  downloadMenuSelectors: [
    'button[aria-label*="More options" i]',
    'button[aria-label*="More actions" i]',
    'button[aria-label*="Show more" i]',
    'button[aria-label*="المزيد"]',
    'button[aria-label*="خيارات"]',
    'button[aria-haspopup="menu"]'
  ],
  downloadButtonSelectors: [
    'button[aria-label*="Download" i]',
    'a[download]',
    'button[mattooltip*="Download" i]',
    'button[aria-label*="تنزيل"]',
    'button[aria-label*="حفظ"]'
  ],
  fileInputSelectors: [
    'input[type="file"][accept*="image"]',
    'input[type="file"]'
  ],
  quotaPatterns: [
    "reached your image generation limit",
    "limit for generating images",
    "try again later",
    "quota exceeded",
    "upgrade to.*advanced",
    "وصلت إلى الحد",
    "تجاوزت الحد",
    "انتهت الحصة"
  ]
};

let lastPromptText = "";
let lastJobId = null;
let activeJobRunNonce = 0;
const abortedContentJobs = new Set();

function isRunAborted(jobId, runNonce) {
  return runNonce !== activeJobRunNonce || Boolean(jobId && abortedContentJobs.has(jobId));
}

function mergeSelectors(remote) {
  if (!remote || typeof remote !== "object") return DEFAULT_SELECTORS;
  const host = (location.hostname || "").toLowerCase();
  const hostProfile = remote.siteMacros && host ? remote.siteMacros[host] : null;
  const pick = (key) => {
    const h = hostProfile && Array.isArray(hostProfile[key]) ? hostProfile[key].filter(Boolean) : [];
    const r = Array.isArray(remote[key]) ? remote[key].filter(Boolean) : [];
    const d = DEFAULT_SELECTORS[key] || [];
    return Array.from(new Set([...h, ...r, ...d]));
  };
  return {
    editorSelectors: pick("editorSelectors"),
    sendSelectors: pick("sendSelectors"),
    uploadButtonSelectors: pick("uploadButtonSelectors"),
    downloadMenuSelectors: pick("downloadMenuSelectors"),
    downloadButtonSelectors: pick("downloadButtonSelectors"),
    fileInputSelectors: pick("fileInputSelectors"),
    quotaPatterns: pick("quotaPatterns"),
  };
}

function queryAllDeep(selector, root = document, acc = []) {
  try {
    root.querySelectorAll(selector).forEach((el) => acc.push(el));
  } catch {}
  let nodes = [];
  try { nodes = root.querySelectorAll("*"); } catch {}
  for (const el of nodes) {
    if (el.shadowRoot) {
      queryAllDeep(selector, el.shadowRoot, acc);
    }
  }
  return acc;
}

function isVisible(el) {
  if (!el) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== "hidden";
}

function findFirstDeep(selectors, requireVisible = true) {
  for (const sel of selectors) {
    const hits = queryAllDeep(sel);
    for (const el of hits) {
      if (!requireVisible || isVisible(el)) return el;
    }
  }
  return null;
}

function findLastVisibleDeep(selectors) {
  for (const sel of selectors) {
    const hits = queryAllDeep(sel).filter((el) => isVisible(el));
    if (hits.length > 0) return hits[hits.length - 1];
  }
  return null;
}

function checkQuotaBanner(sel) {
  const text = document.body?.innerText || "";
  for (const pat of sel.quotaPatterns) {
    try {
      if (new RegExp(pat, "i").test(text)) return text.slice(0, 200);
    } catch {}
  }
  return null;
}

function base64ToFile(base64, mime, filename) {
  const bin = atob(base64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new File([arr], filename, { type: mime });
}

const COMPOSER_AREA_SELECTOR =
  "form, rich-textarea, input-area-v2, user-query, .input-area, .attachment-preview, .uploader-file-preview, [data-testid*='attachment' i], [data-test-id*='attachment' i], #sifr-bridge-hud";

function collectAllImageSrcs() {
  return queryAllDeep("img")
    .map((img) => img.currentSrc || img.src || "")
    .filter(Boolean);
}

function countAttachmentPreviews() {
  let count = 0;
  const seen = new Set();
  for (const img of queryAllDeep("img")) {
    const src = img.currentSrc || img.src || "";
    if (!src || seen.has(img)) continue;
    const inComposer = Boolean(img.closest(COMPOSER_AREA_SELECTOR));
    const w = img.naturalWidth || img.width || 0;
    const h = img.naturalHeight || img.height || 0;
    if (inComposer && w >= 24 && h >= 24) {
      seen.add(img);
      count += 1;
    }
  }
  const chips = queryAllDeep(
    ".attachment-preview, .uploader-file-preview, [data-testid*='attachment' i], [data-test-id*='attachment' i], button[aria-label*='Remove image' i], button[aria-label*='Remove file' i], button[aria-label*='إزالة'], button[aria-label*='حذف المرفق']"
  );
  for (const el of chips) {
    if (isVisible(el)) count += 1;
  }
  return count;
}

function hasActiveUploadProgress() {
  const spinners = queryAllDeep(
    '[role="progressbar"], mat-progress-bar, mat-spinner, [aria-busy="true"], .upload-progress, .loading-spinner'
  );
  return spinners.some((el) => isVisible(el) && Boolean(el.closest(COMPOSER_AREA_SELECTOR)));
}

function hasActiveGenerationIndicator() {
  const stopBtns = queryAllDeep(
    'button[aria-label*="Stop" i], button[aria-label*="إيقاف"], button[mattooltip*="Stop" i], button[data-testid*="stop" i]'
  );
  return stopBtns.some((el) => isVisible(el) && !el.disabled);
}

function collectVisibleGeneratedImages(excludeInputArea = true) {
  return queryAllDeep("img")
    .filter((img) => {
      const src = img.currentSrc || img.src || "";
      if (!src) return false;
      if (excludeInputArea && img.closest(COMPOSER_AREA_SELECTOR)) {
        return false;
      }
      const w = img.naturalWidth || img.width || 0;
      const h = img.naturalHeight || img.height || 0;
      if (w < 256 || h < 256) return false;
      return src.startsWith("https://") || src.startsWith("http://") || src.startsWith("blob:") || src.startsWith("data:image/");
    })
    .map((img) => ({
      src: img.currentSrc || img.src,
      y: img.getBoundingClientRect().top,
      w: img.naturalWidth || img.width || 0,
      h: img.naturalHeight || img.height || 0,
      complete: Boolean(img.complete && img.naturalWidth >= 256),
      el: img,
    }));
}

async function waitForEditorReady(sel, timeoutMs = 18000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ed = findFirstDeep(sel.editorSelectors, true);
    if (ed) return ed;
    await new Promise((r) => setTimeout(r, 600));
  }
  return null;
}

async function imageSrcToDataUrl(src, imgEl) {
  if (src.startsWith("data:image/")) return src;
  // 1) Try same-origin / blob fetch inside page first
  try {
    const resp = await fetch(src, { credentials: "include" });
    if (resp.ok) {
      const blob = await resp.blob();
      if (blob && blob.size >= 500) {
        return await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(String(reader.result));
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });
      }
    }
  } catch {}
  // 2) Bypass cross-origin CDN CORS via background service worker host_permissions
  if (/^https?:\\/\\//i.test(src)) {
    const bgRes = await chrome.runtime
      .sendMessage({ type: "SIFR_FETCH_IMAGE_DATAURL", url: src })
      .catch(() => null);
    if (bgRes?.ok && bgRes.dataUrl) {
      return bgRes.dataUrl;
    }
  }
  // 3) Canvas extraction fallback for already-decoded CORS-clean images
  if (imgEl && imgEl.naturalWidth >= 256 && imgEl.naturalHeight >= 256) {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = imgEl.naturalWidth;
      canvas.height = imgEl.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(imgEl, 0, 0);
        const out = canvas.toDataURL("image/png");
        if (out && out.startsWith("data:image/") && out.length > 1000) {
          return out;
        }
      }
    } catch {}
  }
  throw new Error("CORS/Fetch blocked for generated image — falling back to download button.");
}

function buildResilientSelector(el) {
  if (!el || el === document.body) return "body";
  const tag = el.tagName.toLowerCase();
  const aria = el.getAttribute("aria-label");
  if (aria && aria.length <= 60) {
    return tag + '[aria-label="' + aria.replace(/"/g, '\\"') + '"]';
  }
  const placeholder = el.getAttribute("data-placeholder") || el.getAttribute("placeholder");
  if (placeholder && placeholder.length <= 60) {
    const attr = el.getAttribute("data-placeholder") ? "data-placeholder" : "placeholder";
    return tag + '[' + attr + '="' + placeholder.replace(/"/g, '\\"') + '"]';
  }
  if (el.id && /^[a-zA-Z][\\w-]*$/.test(el.id)) {
    return "#" + el.id;
  }
  const role = el.getAttribute("role");
  if (el.isContentEditable && role) {
    return tag + '[contenteditable="true"][role="' + role + '"]';
  }
  if (el.isContentEditable) {
    return tag + '[contenteditable="true"]';
  }
  const parts = [];
  let cur = el;
  while (cur && cur.nodeType === 1 && parts.length < 4 && cur !== document.body) {
    let seg = cur.tagName.toLowerCase();
    const cls = Array.from(cur.classList || []).filter((c) => c && !/\\d{4,}/.test(c)).slice(0, 2);
    if (cls.length) seg += "." + cls.join(".");
    parts.unshift(seg);
    cur = cur.parentElement;
  }
  return parts.join(" > ");
}

function insertTextIntoEditor(editor, text) {
  editor.focus();
  if (editor.tagName === "TEXTAREA" || editor.tagName === "INPUT") {
    const proto = editor.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(editor, text);
    else editor.value = text;
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    editor.dispatchEvent(new Event("change", { bubbles: true }));
    return;
  }
  try {
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(editor);
    sel.removeAllRanges();
    sel.addRange(range);
    const ok = document.execCommand("insertText", false, text);
    if (ok && (editor.textContent || "").trim().length > 0) {
      editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
      return;
    }
  } catch {}
  editor.textContent = text;
  editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
}

function closeOpenPopupMenu() {
  try {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true }));
    document.dispatchEvent(new KeyboardEvent("keyup", { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true }));
  } catch {}
}

async function waitForAttachmentsToSettle(beforePreviews, expectedCount, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  let sawIncrease = false;
  let idleAfterSeen = 0;

  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 350));
    const curPreviews = countAttachmentPreviews();
    const uploading = hasActiveUploadProgress();
    if (curPreviews > beforePreviews) {
      sawIncrease = true;
    }
    if (sawIncrease && !uploading) {
      idleAfterSeen += 1;
      if (idleAfterSeen >= 2) {
        updateLiveBanner("1/5: اكتمل رفع " + expectedCount + " صور مرجعية بنجاح", "#22c55e");
        await new Promise((r) => setTimeout(r, 450));
        return true;
      }
    } else if (sawIncrease && uploading) {
      idleAfterSeen = 0;
      updateLiveBanner("1/5: بانتظار اكتمال رفع الصور المرجعية (" + expectedCount + ")...", "#f59e0b");
    }
  }
  if (sawIncrease) {
    await new Promise((r) => setTimeout(r, 600));
  }
  return sawIncrease;
}

async function attachFilesToEditor(editor, files, sel) {
  if (!files || files.length === 0) return;
  const dt = new DataTransfer();
  files.forEach((f) => dt.items.add(f));
  const beforePreviews = countAttachmentPreviews();

  // 1) Try injecting directly into an existing hidden <input type="file"> (zero dialogs, zero duplicate uploads)
  const imgInput = findFirstDeep(sel.fileInputSelectors, false);
  if (imgInput) {
    try {
      imgInput.files = dt.files;
      imgInput.dispatchEvent(new Event("change", { bubbles: true }));
      imgInput.dispatchEvent(new Event("input", { bubbles: true }));
      updateLiveBanner("1/5: جارٍ رفع " + files.length + " صور مرجعية والانتظار لاكتمالها...", "#0284c7");
      const ok = await waitForAttachmentsToSettle(beforePreviews, files.length, 6500);
      if (!ok) {
        // Avoid re-uploading the same images a 2nd/3rd time on sites whose preview DOM differs from Gemini
        await new Promise((r) => setTimeout(r, 900));
      }
      return;
    } catch {}
  }

  // 2) Click '+' only to reveal a lazily-mounted <input type="file"> (never pressing Escape before upload settles)
  const uploadBtn = findFirstDeep(sel.uploadButtonSelectors, true);
  if (uploadBtn) {
    try {
      await highlightAndClick(uploadBtn, "نقرة 1/5: فتح قائمة (+)", "#38bdf8", true);
      await new Promise((r) => setTimeout(r, 600));
      const laterInput = findFirstDeep(sel.fileInputSelectors, false);
      if (laterInput) {
        laterInput.files = dt.files;
        laterInput.dispatchEvent(new Event("change", { bubbles: true }));
        laterInput.dispatchEvent(new Event("input", { bubbles: true }));
        updateLiveBanner("1/5: جارٍ رفع " + files.length + " صور مرجعية والانتظار لاكتمالها...", "#0284c7");
        await waitForAttachmentsToSettle(beforePreviews, files.length, 11000);
        // Only dismiss popup menu AFTER files have had plenty of time to attach
        closeOpenPopupMenu();
        await new Promise((r) => setTimeout(r, 300));
        return;
      }
      // Close the '+' menu gently only when no file input was revealed
      closeOpenPopupMenu();
      await new Promise((r) => setTimeout(r, 300));
    } catch {}
  }

  // 3) Fallback: paste images directly into the editor (wait patiently for thumbnails + upload progress)
  updateLiveBanner("1/5: جارٍ لصق " + files.length + " صور مرجعية والانتظار...", "#38bdf8");
  editor.focus();
  await new Promise((r) => setTimeout(r, 350));
  try {
    editor.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt }));
  } catch {}
  const pasteOk = await waitForAttachmentsToSettle(beforePreviews, files.length, 12000);
  if (pasteOk) return;

  // 4) Extra fallback: synthetic drag-and-drop onto editor ONLY if paste truly produced no previews
  if (countAttachmentPreviews() <= beforePreviews) {
    updateLiveBanner("1/5: محاولة إرفاق الصور بالسحب والإفلات والانتظار...", "#38bdf8");
    try {
      editor.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dt }));
      editor.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }));
      editor.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
      await waitForAttachmentsToSettle(beforePreviews, files.length, 10000);
    } catch {}
  }
}

function showAssistantHud(message, jobId, promptText) {
  const existing = document.getElementById("sifr-bridge-hud");
  if (existing) existing.remove();

  const hud = document.createElement("div");
  hud.id = "sifr-bridge-hud";
  hud.dir = "rtl";
  hud.style.cssText =
    "position:fixed;bottom:18px;left:18px;z-index:2147483647;background:#0f172a;color:#f8fafc;border:1px solid #f59e0b;border-radius:12px;padding:10px 12px;font-family:system-ui,sans-serif;font-size:12px;box-shadow:0 12px 32px rgba(0,0,0,.45);max-width:360px;display:flex;flex-direction:column;gap:8px;";

  const title = document.createElement("div");
  title.style.cssText = "font-weight:700;color:#fbbf24;display:flex;justify-content:space-between;align-items:center;";
  title.textContent = "جسر سِفر الشامل — المساعد السريع";
  const closeBtn = document.createElement("button");
  closeBtn.textContent = "×";
  closeBtn.style.cssText = "background:transparent;color:#94a3b8;border:0;font-size:16px;cursor:pointer;";
  closeBtn.onclick = () => hud.remove();
  title.appendChild(closeBtn);

  const info = document.createElement("div");
  info.style.cssText = "font-size:11px;line-height:1.5;color:#e2e8f0;";
  info.textContent = message;

  const row = document.createElement("div");
  row.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;";

  const mkBtn = (label, bg, onClick) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.style.cssText = "background:" + bg + ";color:#fff;border:0;border-radius:6px;padding:6px 9px;font-size:11px;font-weight:600;cursor:pointer;";
    b.onclick = onClick;
    return b;
  };

  if (promptText) {
    row.appendChild(mkBtn("نسخ البرومبت", "#334155", async () => {
      await navigator.clipboard.writeText(promptText).catch(() => {});
      info.textContent = "تم نسخ البرومبت — الصقه واضغط إرسال.";
    }));
  }

  row.appendChild(mkBtn("معايرة (5 نقرات)", "#0284c7", () => {
    hud.remove();
    startCalibrationMode();
  }));

  row.appendChild(mkBtn("التقاط من الصفحة", "#059669", async () => {
    info.textContent = "جارٍ التقاط أحدث صورة وإرسالها للاستوديو...";
    try {
      await captureAndSendLatestImage(jobId);
      info.textContent = "تم إرسال الصورة للاستوديو بنجاح!";
      setTimeout(() => hud.remove(), 2000);
    } catch (e) {
      info.textContent = String(e?.message || e);
    }
  }));

  row.appendChild(mkBtn("التقاط آخر تنزيل", "#d97706", async () => {
    info.textContent = "جارٍ سحب آخر صورة منزّلة وإرسالها للاستوديو...";
    const res = await chrome.runtime.sendMessage({ type: "SIFR_CAPTURE_LATEST_DOWNLOAD", jobId: jobId || lastJobId });
    if (res?.ok) {
      info.textContent = "تم رفع الصورة المنزّلة للاستوديو بنجاح!";
      setTimeout(() => hud.remove(), 2000);
    } else {
      info.textContent = res?.error || "تعذّر سحب الصورة من التنزيلات.";
    }
  }));

  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = "image/*";
  fileInput.style.display = "none";
  fileInput.onchange = async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    info.textContent = "جارٍ رفع الصورة المختارة للاستوديو...";
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    const res = await chrome.runtime.sendMessage({
      type: "SIFR_JOB_RESULT",
      jobId: jobId || lastJobId,
      imageDataUrl: dataUrl,
    });
    if (res?.ok) {
      info.textContent = "تم رفع الصورة يدوياً للاستوديو!";
      setTimeout(() => hud.remove(), 2000);
    } else {
      info.textContent = res?.error || "تعذّر رفع الملف.";
    }
  };
  hud.appendChild(fileInput);
  row.appendChild(mkBtn("اختيار ملف صورة", "#475569", () => fileInput.click()));

  hud.appendChild(title);
  hud.appendChild(info);
  hud.appendChild(row);
  document.body.appendChild(hud);
}

async function captureAndSendLatestImage(jobId) {
  const imgs = collectVisibleGeneratedImages(true).sort((a, b) => b.y - a.y);
  if (imgs.length === 0) {
    throw new Error("لم يتم العثور على صورة مولّدة واضحة في الصفحة.");
  }
  const dataUrl = await imageSrcToDataUrl(imgs[0].src, imgs[0].el);
  const res = await chrome.runtime.sendMessage({
    type: "SIFR_JOB_RESULT",
    jobId: jobId || lastJobId,
    imageDataUrl: dataUrl,
  });
  if (res && res.ok === false) {
    throw new Error(res.error || "تعذّر رفع الصورة للاستوديو.");
  }
}

function startCalibrationMode() {
  const existing = document.getElementById("sifr-cal-banner");
  if (existing) existing.remove();

  const steps = [
    { key: "uploadButtonSelectors", label: "الخطوة 1/5: انقر على زر رفع المراجع (+) (أو تخطّي)" },
    { key: "editorSelectors", label: "الخطوة 2/5: انقر على مربع كتابة البرومبت" },
    { key: "sendSelectors", label: "الخطوة 3/5: انقر على زر الإرسال / التوليد (أو تخطّي)" },
    { key: "downloadMenuSelectors", label: "الخطوة 4/5: انقر على زر القائمة (...) لفتح خيار التنزيل (أو تخطّي)" },
    { key: "downloadButtonSelectors", label: "الخطوة 5/5: انقر على زر التنزيل Download (أو تخطّي)" },
  ];
  let idx = 0;
  let ignoreSyntheticClick = false;
  const captured = {};

  const banner = document.createElement("div");
  banner.id = "sifr-cal-banner";
  banner.dir = "rtl";
  banner.style.cssText =
    "position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:2147483647;background:#0f172a;color:#f8fafc;border:2px solid #0284c7;border-radius:12px;padding:10px 14px;font-family:system-ui,sans-serif;font-size:12.5px;display:flex;align-items:center;gap:10px;box-shadow:0 12px 32px rgba(0,0,0,.5);";

  const txt = document.createElement("span");
  txt.textContent = steps[0].label;

  const skipBtn = document.createElement("button");
  skipBtn.textContent = "تخطّي";
  skipBtn.style.cssText = "background:#334155;color:#fff;border:0;border-radius:6px;padding:5px 9px;font-size:11px;cursor:pointer;";

  const cancelBtn = document.createElement("button");
  cancelBtn.textContent = "إلغاء";
  cancelBtn.style.cssText = "background:#991b1b;color:#fff;border:0;border-radius:6px;padding:5px 9px;font-size:11px;cursor:pointer;";

  const finish = async () => {
    document.removeEventListener("click", onClick, true);
    banner.remove();
    if (Object.keys(captured).length > 0) {
      await chrome.runtime.sendMessage({
        type: "SIFR_SAVE_SELECTORS",
        selectors: {
          ...captured,
          siteHost: (location.hostname || "").toLowerCase(),
          targetUrl: location.href,
        },
      });
      showAssistantHud("تم حفظ ماكرو (" + location.hostname + ") ذو الـ 5 نقرات في الاستوديو بنجاح!", lastJobId, lastPromptText);
    }
  };

  const advance = () => {
    idx += 1;
    if (idx >= steps.length) void finish();
    else txt.textContent = steps[idx].label;
  };

  const onClick = (ev) => {
    if (ignoreSyntheticClick) return;
    if (banner.contains(ev.target)) return;
    ev.preventDefault();
    ev.stopPropagation();
    const step = steps[idx];
    const targetEl = ev.target;
    const selStr = buildResilientSelector(targetEl);
    captured[step.key] = [selStr];
    targetEl.style.outline = "3px solid #22c55e";
    setTimeout(() => { targetEl.style.outline = ""; }, 700);
    advance();
    if (step.key === "downloadMenuSelectors") {
      setTimeout(() => {
        ignoreSyntheticClick = true;
        try { targetEl.click(); } catch {}
        setTimeout(() => { ignoreSyntheticClick = false; }, 120);
      }, 150);
    }
  };

  skipBtn.onclick = () => advance();
  cancelBtn.onclick = () => {
    document.removeEventListener("click", onClick, true);
    banner.remove();
  };

  banner.appendChild(txt);
  banner.appendChild(skipBtn);
  banner.appendChild(cancelBtn);
  document.body.appendChild(banner);
  document.addEventListener("click", onClick, true);
}

function reportStepLog(message, level = "info", jobId = null) {
  try {
    void chrome.runtime.sendMessage({
      type: "SIFR_JOB_LOG",
      jobId: jobId || lastJobId,
      level,
      message,
    }).catch(() => {});
  } catch {}
}

function updateLiveBanner(text, color = "#0284c7", autoHideMs = 0) {
  if (text && lastJobId) {
    if (text !== updateLiveBanner.__lastSentText) {
      updateLiveBanner.__lastSentText = text;
      reportStepLog(text, color === "#ef4444" ? "error" : color === "#f59e0b" ? "warn" : "info", lastJobId);
    }
  }
  let banner = document.getElementById("sifr-live-banner");
  if (!banner) {
    banner = document.createElement("div");
    banner.id = "sifr-live-banner";
    banner.dir = "rtl";
    banner.style.cssText =
      "position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:2147483646;background:#0f172a;color:#f8fafc;border-radius:999px;padding:8px 16px;font-family:system-ui,sans-serif;font-size:12.5px;font-weight:600;display:flex;align-items:center;gap:8px;box-shadow:0 10px 28px rgba(0,0,0,.45);pointer-events:none;transition:border-color .2s ease;";
    const dot = document.createElement("span");
    dot.id = "sifr-live-dot";
    dot.style.cssText = "width:9px;height:9px;border-radius:50%;display:inline-block;flex-shrink:0;";
    const lbl = document.createElement("span");
    lbl.id = "sifr-live-text";
    banner.appendChild(dot);
    banner.appendChild(lbl);
    document.body.appendChild(banner);
  }
  banner.style.border = "2px solid " + color;
  const dot = banner.querySelector("#sifr-live-dot");
  if (dot) dot.style.background = color;
  const lbl = banner.querySelector("#sifr-live-text");
  if (lbl) lbl.textContent = text;
  if (autoHideMs > 0) {
    setTimeout(() => {
      const cur = document.getElementById("sifr-live-banner");
      if (cur && lbl && lbl.textContent === text) cur.remove();
    }, autoHideMs);
  }
}

async function highlightAndClick(el, label, color = "#22c55e", clickIt = true) {
  if (!el) return;
  updateLiveBanner(label, color);
  try {
    el.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
  } catch {}
  const prevOutline = el.style.outline;
  const prevOutlineOffset = el.style.outlineOffset;
  const prevBoxShadow = el.style.boxShadow;
  el.style.outline = "3px solid " + color;
  el.style.outlineOffset = "3px";
  el.style.boxShadow = "0 0 0 6px rgba(34,197,94,0.28)";

  let tag = null;
  try {
    const r = el.getBoundingClientRect();
    tag = document.createElement("div");
    tag.dir = "rtl";
    tag.textContent = label;
    tag.style.cssText =
      "position:fixed;z-index:2147483647;background:" + color + ";color:#0f172a;font-family:system-ui,sans-serif;font-size:11.5px;font-weight:700;padding:3px 9px;border-radius:6px;pointer-events:none;box-shadow:0 4px 14px rgba(0,0,0,.35);";
    tag.style.top = Math.max(8, r.top - 28) + "px";
    tag.style.left = Math.min(window.innerWidth - 180, Math.max(8, r.left)) + "px";
    document.body.appendChild(tag);
  } catch {}

  await new Promise((r) => setTimeout(r, 380));
  if (clickIt) {
    try { el.click(); } catch {}
  }
  setTimeout(() => {
    try {
      el.style.outline = prevOutline;
      el.style.outlineOffset = prevOutlineOffset;
      el.style.boxShadow = prevBoxShadow;
      if (tag) tag.remove();
    } catch {}
  }, 1300);
}

async function runJobInGeminiDom(job, hydratedRefs, remoteSelectors) {
  const sel = mergeSelectors(remoteSelectors);
  const runNonce = ++activeJobRunNonce;
  lastJobId = job.id;
  const captureMode = job.captureMode || "auto";

  updateLiveBanner("جسر سِفر: جارٍ البحث عن مربع الكتابة في " + location.hostname + "...", "#0284c7");

  const isStripJob = Number(job.stripCount) >= 2 || (Array.isArray(job.stripPanelIds) && job.stripPanelIds.length >= 2);
  const stripLabelCount = Number(job.stripCount) >= 2 ? Number(job.stripCount) : (Array.isArray(job.stripPanelIds) ? job.stripPanelIds.length : 1);
  const promptText = isStripJob
    ? "Generate a single seamless vertical stacked " +
      stripLabelCount +
      "-panel manhwa webtoon strip (NO text, NO speech bubbles, aspect ratio " +
      (job.aspectRatio || "9:16") +
      ") matching the attached character & background reference sheets strictly:\\n\\n" +
      (job.prompt || job.compactPrompt || "")
    : "Generate a crisp anime/manhwa webtoon illustration panel matching the attached character & background reference sheets strictly (NO text, NO speech bubbles, aspect ratio " +
      (job.aspectRatio || "2:3") +
      "):\\n\\n" +
      (job.prompt || job.compactPrompt || "");
  lastPromptText = promptText;

  const quotaBefore = checkQuotaBanner(sel);
  if (quotaBefore) {
    updateLiveBanner("توقف: نفدت حصة الحساب في الموقع.", "#f59e0b", 6000);
    await chrome.runtime.sendMessage({ type: "SIFR_QUOTA_HIT", jobId: job.id, reason: quotaBefore });
    return;
  }

  const editor = await waitForEditorReady(sel, 18000);
  if (!editor) {
    updateLiveBanner("لم يتم العثور على مربع الكتابة — استخدم زر المعايرة.", "#ef4444", 5000);
    showAssistantHud(
      "لم يتم العثور على مربع الكتابة في " + location.hostname + ". اضغط «معايرة (5 نقرات)» أو انسخ البرومبت يدوياً.",
      job.id,
      promptText,
    );
    throw new Error("تعذّر العثور على مربع الكتابة — استخدم زر معايرة (5 نقرات) في صفحة الموقع.");
  }

  await highlightAndClick(editor, "نقرة 2/5: مربع الكتابة", "#38bdf8", true);
  editor.focus();
  await new Promise((r) => setTimeout(r, 220));

  const realRefs = Array.isArray(hydratedRefs)
    ? hydratedRefs.filter((ref) => {
        const mime = String(ref?.mime || "").toLowerCase();
        return Boolean(ref?.base64) && mime.startsWith("image/") && !mime.includes("svg");
      })
    : [];
  if (realRefs.length > 0) {
    updateLiveBanner("1/5: جارٍ إرفاق " + realRefs.length + " صور مرجعية...", "#0284c7");
    const files = realRefs.map((ref, idx) => {
      const mime = String(ref.mime || "image/png").toLowerCase();
      const ext = mime.includes("png") ? "png" : mime.includes("webp") ? "webp" : "jpg";
      return base64ToFile(ref.base64, mime, "ref-" + (idx + 1) + "." + ext);
    });
    await attachFilesToEditor(editor, files, sel);
    await new Promise((r) => setTimeout(r, 450));
  }

  updateLiveBanner("2/5: جارٍ لصق النص داخل المربع...", "#0284c7");
  editor.focus();
  await new Promise((r) => setTimeout(r, 150));
  insertTextIntoEditor(editor, promptText);
  await new Promise((r) => setTimeout(r, 350));

  // Snapshot ALL existing images (including attached reference thumbnails) so we never grab our own upload
  const beforeSrcs = new Set(collectAllImageSrcs());
  const beforeMenuBtns = new Set(
    (sel.downloadMenuSelectors || []).flatMap((s) => queryAllDeep(s).filter((el) => isVisible(el)))
  );
  const beforeDownloadBtns = new Set(
    sel.downloadButtonSelectors.flatMap((s) => queryAllDeep(s).filter((el) => isVisible(el)))
  );

  // Wait cleanly for upload spinners to clear and for the Send button to become enabled
  updateLiveBanner("3/5: بانتظار جاهزية زر الإرسال...", "#0284c7");
  let sendBtn = null;
  let sawDisabledSendBtn = false;
  const sendWaitDeadline = Date.now() + 22000;
  while (Date.now() < sendWaitDeadline) {
    if (isRunAborted(job.id, runNonce)) return;
    const candidate = findFirstDeep(sel.sendSelectors, true);
    const uploading = hasActiveUploadProgress();
    if (candidate) {
      const isDisabled = Boolean(candidate.disabled || candidate.getAttribute("aria-disabled") === "true");
      if (isDisabled) sawDisabledSendBtn = true;
      if (!isDisabled && !uploading) {
        sendBtn = candidate;
        break;
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  if (sendBtn && !sendBtn.disabled && sendBtn.getAttribute("aria-disabled") !== "true") {
    await highlightAndClick(sendBtn, "نقرة 3/5: زر الإرسال", "#22c55e", true);
  } else if (!sawDisabledSendBtn) {
    updateLiveBanner("3/5: إرسال النص بزر Enter...", "#22c55e");
    editor.focus();
    editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    editor.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true }));
  } else {
    showAssistantHud(
      "زر الإرسال لا يزال غير مفعّل (غالباً ما زالت الصور المرجعية قيد الرفع). انتظر ثواني واضغط إرسال يدوياً.",
      job.id,
      promptText,
    );
    throw new Error("توقف آمن: لم يتفعّل زر الإرسال خلال 22 ثانية (غالباً المراجع لا تزال قيد الرفع).");
  }

  // Wait briefly right after send so the prompt bubble & any echoed user reference images enter the DOM and get excluded
  await new Promise((r) => setTimeout(r, 1800));
  updateLiveBanner("جسر سِفر: بانتظار اكتمال توليد الصورة الجديدة...", "#f59e0b");

  let clickedDownload = false;
  let lastSeenFreshSrc = null;
  let freshStableSince = 0;
  const deadline = Date.now() + 150_000;
  while (Date.now() < deadline) {
    if (isRunAborted(job.id, runNonce)) return;
    await new Promise((r) => setTimeout(r, 1000));
    if (isRunAborted(job.id, runNonce)) return;

    const checkDone = await chrome.runtime.sendMessage({ type: "SIFR_CHECK_JOB_DONE", jobId: job.id }).catch(() => null);
    if (checkDone?.aborted) {
      const b = document.getElementById("sifr-live-banner");
      if (b) b.remove();
      return;
    }
    if (checkDone?.done) {
      updateLiveBanner("تم التقاط الصورة وإرسالها إلى الاستوديو!", "#10b981", 3500);
      return;
    }

    const quotaNow = checkQuotaBanner(sel);
    if (quotaNow) {
      updateLiveBanner("توقف: نفدت حصة الحساب في الموقع.", "#f59e0b", 6000);
      await chrome.runtime.sendMessage({ type: "SIFR_QUOTA_HIT", jobId: job.id, reason: quotaNow });
      return;
    }

    const stillGenerating = hasActiveGenerationIndicator();
    const afterImgs = collectVisibleGeneratedImages(true);
    const fresh = afterImgs.find((x) => !beforeSrcs.has(x.src) && x.complete);

    if (fresh) {
      if (fresh.src !== lastSeenFreshSrc) {
        lastSeenFreshSrc = fresh.src;
        freshStableSince = Date.now();
        updateLiveBanner("تم اكتشاف صورة جديدة — بانتظار اكتمال الدقة...", "#f59e0b");
        continue;
      }
      const stableMs = Date.now() - freshStableSince;
      if (stillGenerating && stableMs < 18_000) {
        updateLiveBanner("بانتظار انتهاء الموقع من رسم التفاصيل الأخيرة...", "#f59e0b");
        continue;
      }
      if (stableMs < 1200) {
        continue;
      }
    }

    if (fresh && captureMode !== "downloads-watch") {
      try {
        updateLiveBanner("تم اكتشاف الصورة المكتملة! جارٍ إرسالها للاستوديو...", "#10b981");
        const dataUrl = await imageSrcToDataUrl(fresh.src, fresh.el);
        const sendRes = await chrome.runtime.sendMessage({
          type: "SIFR_JOB_RESULT",
          jobId: job.id,
          imageDataUrl: dataUrl,
        });
        if (!sendRes || sendRes.ok === false) {
          throw new Error(sendRes?.error || "فشل حفظ الصورة في الاستوديو.");
        }
        updateLiveBanner("تم إرسال الصورة إلى الاستوديو بنجاح!", "#10b981", 3500);
        return;
      } catch (domErr) {
        console.warn("DOM image fetch blocked, trying calibrated download button:", domErr);
      }
    }

    if ((captureMode === "downloads-watch" || fresh) && !clickedDownload) {
      if (fresh && fresh.el) {
        try {
          fresh.el.scrollIntoView({ behavior: "smooth", block: "center" });
          fresh.el.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
          fresh.el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        } catch {}
        await new Promise((r) => setTimeout(r, 450));
      }
      const currentDlBtns = sel.downloadButtonSelectors.flatMap((s) => queryAllDeep(s).filter((el) => isVisible(el)));
      let targetDlBtn = currentDlBtns.find((b) => !beforeDownloadBtns.has(b)) || (fresh ? findLastVisibleDeep(sel.downloadButtonSelectors) : null);

      if (!targetDlBtn && Array.isArray(sel.downloadMenuSelectors) && sel.downloadMenuSelectors.length > 0) {
        const currentMenuBtns = sel.downloadMenuSelectors.flatMap((s) => queryAllDeep(s).filter((el) => isVisible(el)));
        const menuBtn =
          currentMenuBtns.find((b) => !beforeMenuBtns.has(b)) ||
          (fresh ? findLastVisibleDeep(sel.downloadMenuSelectors) : null);
        if (menuBtn) {
          await highlightAndClick(menuBtn, "نقرة 4/5: فتح القائمة (...)", "#f59e0b", true);
          await new Promise((r) => setTimeout(r, 650));
          const afterMenuDlBtns = sel.downloadButtonSelectors.flatMap((s) => queryAllDeep(s).filter((el) => isVisible(el)));
          targetDlBtn = afterMenuDlBtns.find((b) => !beforeDownloadBtns.has(b)) || findLastVisibleDeep(sel.downloadButtonSelectors);
        }
      }

      if (targetDlBtn) {
        clickedDownload = true;
        await highlightAndClick(targetDlBtn, "نقرة 5/5: زر التنزيل Download", "#10b981", true);
        updateLiveBanner("جارٍ انتظار اكتمال التنزيل والتقاط الملف من جهازك...", "#0284c7");
        await new Promise((r) => setTimeout(r, 5000));
        const doneAfterDl = await chrome.runtime.sendMessage({ type: "SIFR_CHECK_JOB_DONE", jobId: job.id }).catch(() => null);
        if (doneAfterDl?.done) {
          updateLiveBanner("تم التقاط التنزيل وإرساله للاستوديو!", "#10b981", 3500);
          return;
        }
      }
    }
  }

  updateLiveBanner("انتهت المهلة — استخدم الشريط المساعد بالأسفل.", "#f59e0b", 5000);
  showAssistantHud(
    "انتهت المهلة. إذا اكتملت الصورة أو نزّلتها على جهازك، اضغط «التقاط آخر تنزيل» أو «اختيار ملف صورة».",
    job.id,
    promptText,
  );
  throw new Error("انتهت مهلة انتظار الصورة — استخدم «التقاط آخر تنزيل» أو «التقاط من الصفحة» في الشريط المساعد.");
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "SIFR_EXECUTE_GEMINI_JOB" && msg.job) {
    const jobId = msg.job.id;
    // Acknowledge immediately so MV3 service worker never sleeps mid-job and drops the channel
    sendResponse({ ok: true, started: true });
    void runJobInGeminiDom(msg.job, msg.hydratedRefs || [], msg.selectors || null)
      .catch((err) => {
        void chrome.runtime.sendMessage({
          type: "SIFR_JOB_FAIL",
          jobId,
          error: String(err?.message || err),
        }).catch(() => {});
      });
    return false;
  }
  if (msg?.type === "SIFR_ABORT_ACTIVE_JOB") {
    activeJobRunNonce += 1;
    if (lastJobId) abortedContentJobs.add(lastJobId);
    const live = document.getElementById("sifr-live-banner");
    if (live) live.remove();
    const hud = document.getElementById("sifr-bridge-hud");
    if (hud) hud.remove();
    sendResponse({ ok: true });
    return false;
  }
  if (msg?.type === "SIFR_ENTER_CALIBRATION") {
    startCalibrationMode();
    sendResponse({ ok: true });
    return false;
  }
  if (msg?.type === "SIFR_CAPTURE_LATEST_IMAGE") {
    void captureAndSendLatestImage(msg.jobId || lastJobId)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
    return true;
  }
  return false;
});
}`;

  const readmeAr = `تعليمات تثبيت إضافة «جسر سِفر الشامل v2.1.0 (5 نقرات + مراقب التنزيلات)»:
1. فك الضغط عن هذا المجلد على جهازك.
2. افتح Chrome واكتب: chrome://extensions ← فعّل وضع المطور ← Load unpacked ← اختر المجلد.
3. مهم لالتقاط الملفات المنزّلة تلقائياً: افتح تفاصيل الإضافة (Details) وفعّل خيار «Allow access to file URLs» (السماح بالوصول إلى عناوين URL للملفات).
4. افتح أي موقع توليد صور (Gemini أو Whisk أو Flow أو Grok أو غيره)، ثم اضغط أيقونة الإضافة ← «معايرة الموقع المفتوح (5 نقرات)» وحدد:
   (1) زر رفع المراجع (+)  (2) مربع البرومبت  (3) زر الإرسال  (4) زر القائمة (...) لفتح خيار التنزيل (أو تخطّي)  (5) زر التنزيل Download.
5. فعّل خيار «تنزيل حقيبة مراجع اللوحة» ليتم حفظ البرومبت والسكربت والصور المرجعية تلقائياً في Downloads/Sifr-Panels/.`;

  zip.file("manifest.json", JSON.stringify(manifest, null, 2));
  zip.file("popup.html", popupHtml);
  zip.file("popup.js", popupJs);
  zip.file("background.js", backgroundJs);
  zip.file("content-gemini.js", contentGeminiJs);
  zip.file("README-AR.txt", readmeAr);

  return await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
