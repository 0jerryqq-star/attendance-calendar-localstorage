import { useState, useEffect, useMemo, useRef } from "react";
import { ChevronLeft, ChevronRight, X, Download, Upload } from "lucide-react";

const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];
const WORK_START = "08:00";
const WORK_END = "17:00";
const LUNCH_START = "12:00";
const LUNCH_END = "13:00";
const STANDARD_DAY_HOURS = 8;

// 「我今天…」下拉選單的選項（除了出工，其他都是「這段時間沒上班」，算法相同）
const STATUS_LIST = [
  { value: "work", label: "出工" },
  { value: "off", label: "排休" },
  { value: "holiday", label: "公休" },
  { value: "personal", label: "事假" },
  { value: "official", label: "公假" },
  { value: "sick", label: "病假" },
  { value: "leave", label: "臨請" },
  { value: "injury", label: "工傷" },
  { value: "other", label: "其他" },
];
const REST_TYPES = STATUS_LIST.filter((s) => s.value !== "work").map((s) => s.value);
const STATUS_LABEL = Object.fromEntries(STATUS_LIST.map((s) => [s.value, s.label]));
// 之前用「其他」自己填的名稱，如果剛好是選單裡有的（例如填了「病假」），自動改成那個選項
const LABEL_TO_STATUS = Object.fromEntries(STATUS_LIST.filter((s) => s.value !== "other").map((s) => [s.label, s.value]));

function cleanSeg(g) {
  let status = STATUS_LABEL[g.status] ? g.status : "other";
  let label = status === "other" ? (g.label || "").trim() || "其他" : undefined;
  if (status === "other" && LABEL_TO_STATUS[label]) {
    status = LABEL_TO_STATUS[label];
    label = undefined;
  }
  return label ? { status, start: g.start, end: g.end, label } : { status, start: g.start, end: g.end };
}

function normalizeEntry(entry) {
  if (!entry) return entry;
  const withNote = (e) => (entry.note ? { ...e, note: String(entry.note) } : e);
  if (entry.segments && entry.segments.length) return withNote(buildEntry(entry.segments));
  // 舊資料：只有一段，轉成 segments 格式再重新計算（算法跟舊版相同）
  return withNote(buildEntry([{ status: entry.status, start: entry.start || WORK_START, end: entry.end || WORK_END, label: entry.label }]));
}
function normalizeMonth(map) {
  const out = {};
  for (const d of Object.keys(map || {})) {
    try {
      out[d] = normalizeEntry(map[d]);
    } catch (e) {
      out[d] = map[d]; // 單日資料有問題時原樣保留，不要整個月清空
    }
  }
  return out;
}

// 每個月的鎖頭（存在不同前綴，不會混進備份）
const lockKey = (k) => `atc-lock:${k}`;


function pad2(n) {
  return String(n).padStart(2, "0");
}

function monthKey(year, monthIndex0) {
  return `attendance-calendar:${year}-${pad2(monthIndex0 + 1)}`;
}

function toMinutes(t) {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

function fromMinutes(min) {
  return `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}

function overlapMin(aStart, aEnd, bStart, bEnd) {
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}

// 工作日計算：08:00-17:00 為標準班，12:00-13:00 午休不計工時，
// 正常工時滿 8 小時算 1 天；17:00 以後的工時一律算加班。
function calcWork(start, end) {
  const s = toMinutes(start);
  const e = toMinutes(end);
  if (e <= s) return { valid: false, regularHours: 0, overtimeHours: 0, dayFraction: 0 };

  const workEnd = toMinutes(WORK_END);
  const lunchStart = toMinutes(LUNCH_START);
  const lunchEnd = toMinutes(LUNCH_END);

  const regEnd = Math.min(e, workEnd);
  let regularMinutes = Math.max(0, regEnd - s);
  regularMinutes -= overlapMin(s, regEnd, lunchStart, lunchEnd);
  regularMinutes = Math.max(0, regularMinutes);

  const overtimeMinutes = Math.max(0, e - workEnd);

  const regularHours = regularMinutes / 60;
  const overtimeHours = overtimeMinutes / 60;
  const dayFraction = regularHours / STANDARD_DAY_HOURS;

  return { valid: true, regularHours, overtimeHours, dayFraction };
}

// 排休計算：排休時段與「標準工時區間（08:00-12:00、13:00-17:00）」的重疊
// 部分算排休時數，其餘標準工時區間內未重疊的時段視為當日出工。
// 預設整段 08:00-17:00 都算排休 = 整日排休。
function calcOff(start, end) {
  const s = toMinutes(start);
  const e = toMinutes(end);
  if (e <= s) return { valid: false, offHours: 0, offFraction: 0, workHours: 0, dayFraction: 0 };

  const workStart = toMinutes(WORK_START);
  const workEnd = toMinutes(WORK_END);
  const lunchStart = toMinutes(LUNCH_START);
  const lunchEnd = toMinutes(LUNCH_END);

  const amOverlap = overlapMin(s, e, workStart, lunchStart);
  const pmOverlap = overlapMin(s, e, lunchEnd, workEnd);
  const offHours = (amOverlap + pmOverlap) / 60;
  const offFraction = offHours / STANDARD_DAY_HOURS;
  const workHours = Math.max(0, STANDARD_DAY_HOURS - offHours);
  const dayFraction = workHours / STANDARD_DAY_HOURS;

  return { valid: true, offHours, offFraction, workHours, dayFraction };
}

// 計算一天（一段到五段時間）的結果。
// 只有一段而且是排休／其他：跟舊版一樣，上班時間內沒休的部分算出工。
// 有多段：照每段各自的設定算（出工那段算工時與加班，休的那段算排休／其他）。
function summarizeDay(segs) {
  const r = { valid: true, error: "", regularHours: 0, overtimeHours: 0, offHours: 0, otherHours: 0, rest: {} };
  for (const g of segs) {
    if (toMinutes(g.end) <= toMinutes(g.start)) return { ...r, valid: false, error: "結束時間需晚於開始時間" };
  }
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      if (overlapMin(toMinutes(segs[i].start), toMinutes(segs[i].end), toMinutes(segs[j].start), toMinutes(segs[j].end)) > 0) {
        return { ...r, valid: false, error: `第 ${i + 1} 段和第 ${j + 1} 段時間重疊了` };
      }
    }
  }
  if (segs.length === 1 && segs[0].status !== "work") {
    const o = calcOff(segs[0].start, segs[0].end);
    if (o.offHours <= 0) return { ...r, valid: false, error: "這段時間不在 08:00–17:00 上班時間內" };
    r.regularHours = o.workHours;
    r.rest[segs[0].status] = o.offHours;
  } else {
    for (const g of segs) {
      if (g.status === "work") {
        const w = calcWork(g.start, g.end);
        r.regularHours += w.regularHours;
        r.overtimeHours += w.overtimeHours;
      } else {
        const o = calcOff(g.start, g.end);
        if (o.offHours <= 0) return { ...r, valid: false, error: "休的那段不在 08:00–17:00 上班時間內" };
        r.rest[g.status] = (r.rest[g.status] || 0) + o.offHours;
      }
    }
  }
  // offHours = 排休；otherHours = 排休以外所有沒上班的時數（公休、事假…其他）
  r.offHours = r.rest.off || 0;
  r.otherHours = Object.keys(r.rest).reduce((sum, k) => (k === "off" ? sum : sum + r.rest[k]), 0);
  r.workDays = r.regularHours / STANDARD_DAY_HOURS;
  r.overtimeDays = r.overtimeHours / STANDARD_DAY_HOURS;
  r.offDays = r.offHours / STANDARD_DAY_HOURS;
  r.otherDays = r.otherHours / STANDARD_DAY_HOURS;
  return r;
}

// 把一段或兩段時間存成一天的資料（上層欄位保留舊格式，舊版 App 也看得懂第一段）
function buildEntry(segs) {
  const clean = segs.map(cleanSeg);
  const r = summarizeDay(clean);
  const first = clean[0];
  const entry = {
    status: first.status,
    start: first.start,
    end: first.end,
    segments: clean,
    regularHours: r.regularHours,
    overtimeHours: r.overtimeHours,
    dayFraction: r.workDays || 0,
    workHours: r.regularHours,
    offHours: r.offHours,
    offDays: r.offDays || 0,
    otherHours: r.otherHours,
    otherDays: r.otherDays || 0,
    offFraction: (r.offDays || 0) + (r.otherDays || 0),
    rest: r.rest, // 每種假別的時數：{ off: 4, sick: 4, ... }
    fullDay: clean.length === 1 && first.start === WORK_START && first.end === WORK_END,
  };
  if (first.label) entry.label = first.label;
  return entry;
}

function fmt(n, decimals = 2) {
  const factor = 10 ** decimals;
  const r = Math.round((n + Number.EPSILON) * factor) / factor;
  return String(r);
}

export default function AttendanceCalendar() {
  const today = useMemo(() => new Date(), []);
  const [year, setYear] = useState(today.getFullYear());
  const [monthIndex, setMonthIndex] = useState(today.getMonth());
  const [statusMap, setStatusMap] = useState({});
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false); // 用 state（不是 ref）追蹤「這個月的資料是否已讀取完成」
  const [activeDay, setActiveDay] = useState(null);
  const [storageError, setStorageError] = useState(false);

  // 這一天的時段（最多 5 段），例如：排休 1 小時、臨請 1 小時、出工 1 小時…
  const MAX_SEGS = 5;
  const [draftSegs, setDraftSegs] = useState([{ status: "work", start: WORK_START, end: WORK_END, label: "" }]);
  const updateSeg = (i, patch) => setDraftSegs((list) => list.map((g, k) => (k === i ? { ...g, ...patch } : g)));
  const [draftNote, setDraftNote] = useState("");
  const [saving, setSaving] = useState(false);
  const DISCLAIMER_KEY = "attendance-calendar:disclaimer-hidden";
  const [showDisclaimer, setShowDisclaimer] = useState(() => {
    try {
      return localStorage.getItem(DISCLAIMER_KEY) !== "1";
    } catch {
      return true;
    }
  });
  const [dontShowAgain, setDontShowAgain] = useState(false);
  const [showRules, setShowRules] = useState(false);
  // 一週從哪天開始：0 = 禮拜日在最前面，1 = 禮拜一在最前面。
  // 用不同的前綴存，避免被「備份資料」當成月份資料一起匯出。
  const WEEK_START_KEY = "atc-setting:week-start";
  const [weekStart, setWeekStart] = useState(() => {
    try {
      return localStorage.getItem(WEEK_START_KEY) === "1" ? 1 : 0;
    } catch {
      return 0;
    }
  });
  const changeWeekStart = (v) => {
    setWeekStart(v);
    try {
      localStorage.setItem(WEEK_START_KEY, String(v));
    } catch {}
  };

  // 每日工資（輸入後立刻自動存進手機）
  const WAGE_KEY = "atc-setting:daily-wage";
  const [dailyWage, setDailyWage] = useState(() => {
    try {
      return localStorage.getItem(WAGE_KEY) || "";
    } catch {
      return "";
    }
  });
  const updateWage = (v) => {
    setDailyWage(v);
    try {
      localStorage.setItem(WAGE_KEY, v);
    } catch {}
  };
  const handleConfirmDisclaimer = () => {
    if (dontShowAgain) {
      try {
        localStorage.setItem(DISCLAIMER_KEY, "1");
      } catch {}
    }
    setShowDisclaimer(false);
  };
  const captureRef = useRef(null);

  const key = monthKey(year, monthIndex);

  // 這個月是否鎖住（預設未上鎖）
  const [locked, setLocked] = useState(false);
  const [lockMsg, setLockMsg] = useState(false);
  const [showOtherDetail, setShowOtherDetail] = useState(false); // 按住「其他」顯示細項
  useEffect(() => {
    try {
      setLocked(localStorage.getItem(lockKey(key)) === "1");
    } catch {
      setLocked(false);
    }
    setLockMsg(false);
  }, [key]);
  const toggleLock = (e) => {
    e.stopPropagation(); // 不要觸發「回到本月」
    const next = !locked;
    setLocked(next);
    setLockMsg(false);
    try {
      if (next) localStorage.setItem(lockKey(key), "1");
      else localStorage.removeItem(lockKey(key));
    } catch {}
  };
  const onDayClick = (day) => {
    if (locked) {
      setLockMsg(true);
      clearTimeout(window.__acLockTimer);
      window.__acLockTimer = setTimeout(() => setLockMsg(false), 2500);
      return;
    }
    setActiveDay(day);
  };

  // 每次月份切換（key 改變）時，從 localStorage 讀取該月的資料
  // dataKeyRef：目前畫面上的資料「屬於哪個月」；dirtyRef：使用者是否真的改過內容。
  // 只有使用者真的編輯過才寫入，而且一律寫到資料所屬的月份，不會寫錯月、也不會因為讀取失敗而清空。
  const dataKeyRef = useRef(null);
  const dirtyRef = useRef(false);
  useEffect(() => {
    setLoading(true);
    dirtyRef.current = false;
    try {
      const raw = localStorage.getItem(key);
      const map = raw ? normalizeMonth(JSON.parse(raw)) : {};
      dataKeyRef.current = key;
      setStatusMap(map);
      setStorageError(false);
    } catch (e) {
      // 讀取失敗：畫面顯示空月份，但「不會」把空資料寫回去蓋掉原本的內容
      dataKeyRef.current = null;
      setStatusMap({});
      setStorageError(true);
    } finally {
      setLoaded(true);
      setLoading(false);
    }
  }, [key]);

  useEffect(() => {
    if (!dirtyRef.current || !dataKeyRef.current) return;
    dirtyRef.current = false;
    try {
      localStorage.setItem(dataKeyRef.current, JSON.stringify(statusMap));
      setStorageError(false);
    } catch (e) {
      setStorageError(true);
    }
  }, [statusMap]);

  useEffect(() => {
    if (activeDay == null) return;
    const entry = statusMap[activeDay];
    const segs = entry && entry.segments ? entry.segments : [];
    // 還沒排定的日子，預設「出工 08:00–17:00」，直接按完成就好
    const a = segs[0] || { status: "work", start: WORK_START, end: WORK_END };
    setDraftNote((entry && entry.note) || "");
    setDraftSegs((segs.length ? segs : [a]).map((g) => ({ status: g.status, start: g.start, end: g.end, label: g.label || "" })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDay]);

  const commitDay = (day, entry) => {
    if (!dataKeyRef.current) {
      // 這個月讀取失敗過：先不要存，避免覆蓋原本的資料
      setStorageError(true);
      setActiveDay(null);
      return;
    }
    dirtyRef.current = true;
    setStatusMap((prev) => {
      const next = { ...prev };
      if (entry === null) delete next[day];
      else next[day] = entry;
      return next;
    });
    setActiveDay(null);
  };

  const preview = useMemo(() => summarizeDay(draftSegs), [draftSegs]);

  // 按「＋ 然後…」加一段：
  // 第一次加，如果第一段是整天，自動切成「08:00–12:00」＋「13:00–17:00」；
  // 之後再加，從上一段的最後 1 小時切出來（上一段太短就接在它後面 1 小時）。
  const addSeg = () => {
    setDraftSegs((list) => {
      if (list.length >= MAX_SEGS) return list;
      const last = list[list.length - 1];
      const ls = toMinutes(last.start);
      const le = toMinutes(last.end);
      const next = list.slice(0, -1);
      if (list.length === 1 && ls < toMinutes(LUNCH_START) && le > toMinutes(LUNCH_START)) {
        next.push({ ...last, end: LUNCH_START });
        next.push({ status: "work", start: LUNCH_END, end: le > toMinutes(WORK_END) ? last.end : WORK_END, label: "" });
      } else if (le - ls > 60) {
        next.push({ ...last, end: fromMinutes(le - 60) });
        next.push({ status: "work", start: fromMinutes(le - 60), end: last.end, label: "" });
      } else {
        next.push(last);
        next.push({ status: "work", start: last.end, end: fromMinutes(Math.min(le + 60, 23 * 60 + 59)), label: "" });
      }
      return next;
    });
  };

  // 移除一段：時間還給上一段（上一段剛好接著它的話）；
  // 只剩一段而且結束在 12:00，自動接回 17:00
  const removeSeg = (i) => {
    setDraftSegs((list) => {
      if (i === 0 || list.length <= 1) return list;
      const removed = list[i];
      const next = list.filter((_, k) => k !== i);
      const prev = next[i - 1];
      if (prev.end === removed.start) next[i - 1] = { ...prev, end: removed.end };
      if (next.length === 1 && next[0].end === LUNCH_START) next[0] = { ...next[0], end: WORK_END };
      return next;
    });
  };

  const handleConfirm = () => {
    if (!preview.valid) return;
    const built = buildEntry(draftSegs);
    const note = draftNote.trim().slice(0, 100);
    if (note) built.note = note;
    commitDay(activeDay, built);
  };

  const goMonth = (delta) => {
    let m = monthIndex + delta;
    let y = year;
    if (m < 0) {
      m = 11;
      y -= 1;
    }
    if (m > 11) {
      m = 0;
      y += 1;
    }
    setYear(y);
    setMonthIndex(m);
    setActiveDay(null);
  };

  const goToday = () => {
    setYear(today.getFullYear());
    setMonthIndex(today.getMonth());
    setActiveDay(null);
  };

  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  // 這個月 1 號前面要空幾格（依照一週從禮拜日或禮拜一開始）
  const firstWeekday = (new Date(year, monthIndex, 1).getDay() - weekStart + 7) % 7;
  const daysInPrevMonth = new Date(year, monthIndex, 0).getDate();

  const cells = [];
  for (let i = 0; i < firstWeekday; i++) {
    cells.push({ key: `p${i}`, day: daysInPrevMonth - firstWeekday + 1 + i, inMonth: false });
  }
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push({ key: `c${d}`, day: d, inMonth: true });
  }
  const remainder = cells.length % 7;
  if (remainder !== 0) {
    const fill = 7 - remainder;
    for (let i = 1; i <= fill; i++) {
      cells.push({ key: `n${i}`, day: i, inMonth: false });
    }
  }

  const isToday = (day) =>
    year === today.getFullYear() && monthIndex === today.getMonth() && day === today.getDate();

  const stats = useMemo(() => {
    let workDaysSum = 0;
    let overtimeSum = 0;
    let setCount = 0;
    const restDays = Object.fromEntries(REST_TYPES.map((t) => [t, 0])); // 每種假別各幾天
    const otherByLabel = {}; // 「其他」的細項：{ 喪假: 1, ... }
    for (let d = 1; d <= daysInMonth; d++) {
      const entry = statusMap[d];
      if (!entry) continue;
      workDaysSum += entry.dayFraction || 0;
      overtimeSum += entry.overtimeHours || 0;
      setCount += 1;
      const rest = entry.rest || {};
      for (const t of Object.keys(rest)) restDays[t] = (restDays[t] || 0) + rest[t] / STANDARD_DAY_HOURS;
      if (rest.other > 0 && entry.segments) {
        const segs = entry.segments;
        for (const g of segs) {
          if (g.status !== "other") continue;
          const h = segs.length === 1 ? rest.other : calcOff(g.start, g.end).offHours;
          const name = g.label || "其他";
          otherByLabel[name] = (otherByLabel[name] || 0) + h / STANDARD_DAY_HOURS;
        }
      }
    }
    return { workDaysSum, overtimeSum, restDays, otherByLabel, unset: daysInMonth - setCount };
  }, [statusMap, daysInMonth]);

  const payDays = Number((stats.workDaysSum + stats.overtimeSum / STANDARD_DAY_HOURS).toFixed(4));
  const wageNum = Number(dailyWage) || 0;
  const expectedPay = Math.round(wageNum * payDays);

  const activeDate = activeDay ? new Date(year, monthIndex, activeDay) : null;
  const confirmDisabled = !preview.valid;
  // 小卡上每種假別分開列：排休 1 小時、病假 1 小時、公休 4 小時…（「其他」依自己填的名稱分開）
  const restRows = (() => {
    if (!preview.valid) return [];
    const rows = [];
    for (const t of REST_TYPES) {
      if (t === "other" || !(preview.rest[t] > 0)) continue;
      rows.push({ key: t, type: t, name: STATUS_LABEL[t], h: preview.rest[t] });
    }
    const byLabel = {};
    for (const g of draftSegs) {
      if (g.status !== "other") continue;
      const h = draftSegs.length === 1 ? preview.rest.other || 0 : calcOff(g.start, g.end).offHours;
      const name = (g.label || "").trim() || "其他";
      byLabel[name] = (byLabel[name] || 0) + h;
    }
    for (const [name, h] of Object.entries(byLabel)) if (h > 0) rows.push({ key: "o-" + name, type: "other", name, h });
    return rows;
  })();

  // 向瀏覽器要求「持久儲存」，降低空間不足時資料被系統清掉的機率（不保證一定成功）
  useEffect(() => {
    try {
      if (navigator.storage && navigator.storage.persist) {
        navigator.storage.persist().catch(() => {});
      }
    } catch (e) {
      // 不支援就略過
    }
    // 預先載入存圖用的套件，讓離線快取先存起來，之後沒網路也能存圖
    import("html2canvas").catch(() => {});
  }, []);

  const importRef = useRef(null);

  // 備份：把所有月份的資料匯出成一個 JSON 檔
  const handleExportBackup = async () => {
    const data = {};
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith("attendance-calendar:")) {
          data[k] = JSON.parse(localStorage.getItem(k));
        }
      }
    } catch (e) {
      alert("讀取資料失敗，無法備份");
      return;
    }
    if (Object.keys(data).length === 0) {
      alert("目前沒有可備份的資料");
      return;
    }
    const d = new Date();
    const fileName = `我愛鐵支撐-備份-${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}.json`;
    const json = JSON.stringify(data);
    // 安卓的分享選單（LINE 等）不接受 application/json，所以用 text/plain 當檔案類型，檔名仍是 .json
    const shareFile = new File([json], fileName, { type: "text/plain" });
    const download = () => {
      const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    if (navigator.share) {
      try {
        await navigator.share({ files: [shareFile], title: fileName });
        return;
      } catch (e) {
        if (e && e.name === "AbortError") return; // 使用者自己取消
        // 其他原因失敗（例如這台手機不支援分享檔案）→ 改成直接下載
      }
    }
    download();
  };

  // 還原：選擇之前備份的 JSON 檔，寫回本機儲存
  const handleImportBackup = (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result);
        const keys = Object.keys(data).filter((k) => k.startsWith("attendance-calendar:"));
        if (keys.length === 0) {
          alert("這個檔案不是有效的備份檔");
          return;
        }
        if (!window.confirm(`將還原 ${keys.length} 個月份的資料，會覆蓋目前相同月份的內容，確定嗎？`)) return;
        keys.forEach((k) => localStorage.setItem(k, JSON.stringify(data[k])));
        const current = localStorage.getItem(key);
        dirtyRef.current = false;
        dataKeyRef.current = key;
        setStatusMap(current ? normalizeMonth(JSON.parse(current)) : {});
        alert("還原完成");
      } catch (err) {
        alert("還原失敗，檔案格式不正確");
      }
    };
    reader.readAsText(file);
  };

  const handleSaveImage = async () => {
    if (!captureRef.current || saving) return;
    setSaving(true);
    try {
      // 點擊當下才載入 html2canvas，需先在專案執行：npm install html2canvas
      const mod = await import("html2canvas");
      const html2canvas = mod.default || mod;
      const canvas = await html2canvas(captureRef.current, {
        backgroundColor: "#F4EFE4", // 用紙色當底色，避免存出來背景變透明/變黑
        scale: 2, // 放大解析度，存出來的圖比較清楚
        useCORS: true,
        // 存出來的圖，上下多留一點白（只影響圖片，不影響畫面）
        onclone: (doc) => {
          const el = doc.querySelector(".ac-capture");
          if (el) el.style.padding = "36px 16px 40px";
        },
      });
      const fileName = `我愛鐵支撐-${year}-${pad2(monthIndex + 1)}.png`;

      canvas.toBlob(async (blob) => {
        if (!blob) {
          setSaving(false);
          return;
        }
        const file = new File([blob], fileName, { type: "image/png" });

        // 手機上優先用「分享」，可以直接選「儲存影像」存到相簿
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          try {
            await navigator.share({ files: [file], title: fileName });
          } catch (e) {
            // 使用者取消分享時也會進到這裡，不用特別提示錯誤
          }
        } else {
          // 不支援分享 API 的環境（例如桌機瀏覽器），退回一般下載
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = fileName;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          URL.revokeObjectURL(url);
        }
        setSaving(false);
      }, "image/png");
    } catch (e) {
      setSaving(false);
      alert("存圖失敗，請確認專案已執行過 npm install html2canvas");
    }
  };

  return (
    <div className="ac-root">
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Noto+Serif+TC:wght@500;700;900&family=Noto+Sans+TC:wght@400;500;600;700&display=swap');

        .ac-root {
          --paper: #F4EFE4;
          --paper-edge: #EAE1CB;
          --ink: #2A2724;
          --ink-soft: #8A8377;
          --rule: #D9CFB8;
          --work: #2D4159;
          --off: #A3312A;
          --holiday: #3E6E58;
          --personal: #B8742A;
          --official: #2F6F8F;
          --sick: #6B5B8A;
          --leave: #C2571A;
          --injury: #8E3B5B;
          --other: #6E6A62;
          --sun: #9A4A3C;
          --gold-wash: #E8D19B;
          font-family: 'Noto Sans TC', sans-serif;
          color: var(--ink);
          width: 100%;
          max-width: 420px;
          margin: 0 auto;
          padding: 18px 0;
          box-sizing: border-box;
        }
        .ac-root * { box-sizing: border-box; }

        .ac-ring-wrap { display:flex; justify-content:center; }
        .ac-ring { width:26px; height:26px; border-radius:50%; background:var(--rule); position:relative; margin-bottom:-13px; z-index:2; }
        .ac-ring::after { content:""; position:absolute; inset:7px; border-radius:50%; background:var(--paper); }

        .ac-card {
          position: relative;
          background: var(--paper);
          border: 1px solid var(--rule);
          border-radius: 21px;
          padding: 34px 23px 23px;
          box-shadow: 0 14px 32px -16px rgba(42,39,36,0.45);
        }

        .ac-header { display:flex; align-items:center; justify-content:center; gap:21px; }
        .ac-nav { background:none; border:1px solid var(--rule); border-radius:10px; padding:8px; color:var(--ink); cursor:pointer; display:flex; align-items:center; justify-content:center; }
        .ac-nav:hover { background: var(--paper-edge); }
        .ac-title { text-align:center; cursor:pointer; user-select:none; min-width:156px; }
        .ac-year { display:block; font-size:18px; color:var(--ink-soft); }
        .ac-month { font-family:'Noto Serif TC', serif; font-weight:900; font-size:49px; line-height:1.15; }

        .ac-month-wrap { position:relative; display:inline-block; }
        .ac-lock {
          position:absolute; left:100%; top:50%; transform:translateY(-50%); margin-left:6px;
          background:none; border:none; padding:6px; font-size:24px; line-height:1; cursor:pointer;
          opacity:.45; filter:grayscale(1); transition: opacity .15s ease;
        }
        .ac-lock.is-locked { opacity:1; filter:none; }
        .ac-hint.is-warn { color: var(--off); font-weight:700; }
        .ac-hint { text-align:center; font-size:18px; color:var(--ink-soft); margin: 5px 0 21px; }

        .ac-weekrow { display:grid; grid-template-columns: repeat(7, minmax(0, 1fr)); margin-bottom:4px; }
        .ac-weekday { text-align:center; font-size:18px; font-weight:600; color:var(--ink-soft); padding-bottom:8px; }
        .ac-weekday.is-sun { color: var(--sun); }

        .ac-grid { display:grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap:3px; }
        .ac-cell {
          position: relative;
          display:flex; flex-direction:column; align-items:center; justify-content:center; gap:3px;
          border:none; background:transparent; border-radius:10px;
          font-family:'Noto Sans TC', sans-serif; color:var(--ink); cursor:pointer;
          transition: background-color .15s ease;
          padding:8px 0; min-width:0; min-height:0; box-sizing:border-box; overflow-x:hidden;
        }
        .ac-cell:not(.is-outside):hover { background: var(--paper-edge); }
        .ac-cell.is-outside { color: var(--ink-soft); opacity:.32; cursor:default; }
        .ac-cell.is-today { background: var(--gold-wash); }
        .ac-cell.is-today:hover { background: var(--gold-wash); }

        .ac-daynum {
          font-weight:600; font-size:21px; line-height:1; display:flex; align-items:center; justify-content:center; flex-shrink:0;
          width:42px; height:42px; aspect-ratio:1; border:2px solid transparent; border-radius:50%; box-sizing:border-box;
        }
        .ac-daynum.is-ring {
          border-color: var(--off); color:var(--off); font-weight:700;
        }
        .ac-daynum.is-ring-half { border-style: dashed; }
        .ac-daynum.is-ring-holiday { border-color: var(--holiday); color: var(--holiday); }
        .ac-daynum.is-ring-personal { border-color: var(--personal); color: var(--personal); }
        .ac-daynum.is-ring-official { border-color: var(--official); color: var(--official); }
        .ac-daynum.is-ring-sick { border-color: var(--sick); color: var(--sick); }
        .ac-daynum.is-ring-leave { border-color: var(--leave); color: var(--leave); }
        .ac-daynum.is-ring-injury { border-color: var(--injury); color: var(--injury); }
        .ac-daynum.is-ring-other { border-color: var(--other); color: var(--other); }
        .ac-worklabel.is-rest-tag { font-weight:700; }
        .ac-worklabel.t-off { color: var(--off); }
        .ac-worklabel.t-holiday, .ac-preview-rest.t-holiday { color: var(--holiday); }
        .ac-worklabel.t-personal, .ac-preview-rest.t-personal { color: var(--personal); }
        .ac-worklabel.t-official, .ac-preview-rest.t-official { color: var(--official); }
        .ac-worklabel.t-sick, .ac-preview-rest.t-sick { color: var(--sick); }
        .ac-worklabel.t-leave, .ac-preview-rest.t-leave { color: var(--leave); }
        .ac-worklabel.t-injury, .ac-preview-rest.t-injury { color: var(--injury); }
        .ac-worklabel.t-other, .ac-preview-rest.t-other { color: var(--other); }
        .ac-preview-rest { margin-top:4px; }
        .ac-preview-rest.t-off { color: var(--off); }
        .ac-worklabel { font-size:14px; color:var(--ink-soft); line-height:1; white-space:nowrap; }
        .ac-worklabel.is-placeholder { visibility: hidden; }
        .ac-worklabel .ac-ot { color: var(--off); font-weight:700; margin-left:1px; }

        .ac-stats { display:grid; grid-template-columns: repeat(4, minmax(0, 1fr)); border-top:1px solid var(--rule); margin-top:16px; padding-top:12px; }
        .ac-stat { text-align:center; border-right:1px solid var(--rule); min-width:0; overflow:hidden; }
        .ac-stat:last-child { border-right:none; }
        .ac-stats.is-row2 { grid-template-columns: repeat(6, minmax(0, 1fr)); margin-top:8px; padding-top:8px; border-top:1px dashed var(--rule); }
        .ac-stats.is-row2 .ac-stat-num { height:24px; line-height:24px; }
        .ac-stats.is-row2 .ac-stat-label { font-size:15px; }
        .ac-stat { position:relative; }
        .ac-stat.is-holdable { overflow:visible; cursor:pointer; -webkit-user-select:none; user-select:none; -webkit-touch-callout:none; touch-action:none; }
        .ac-other-pop {
          position:absolute; bottom:calc(100% + 10px); left:50%; transform:translateX(-50%);
          background:var(--other); color:#fff; border-radius:12px; padding:10px 14px; min-width:140px;
          box-shadow:0 10px 24px -8px rgba(0,0,0,.45); z-index:20; pointer-events:none; animation: ac-other-pop-in .12s ease;
        }
        /* 自己的動畫，保留 translateX(-50%)，才不會一出現先偏右再跳回中間 */
        @keyframes ac-other-pop-in {
          from { opacity:0; transform:translateX(-50%) translateY(6px); }
          to { opacity:1; transform:translateX(-50%) translateY(0); }
        }
        .ac-other-pop::after {
          content:""; position:absolute; top:100%; left:50%; transform:translateX(-50%);
          border:8px solid transparent; border-top-color:var(--other);
        }
        /* 「其他」在第二行最右邊，小框改成靠右對齊，才不會超出畫面 */
        .ac-stats.is-row2 .ac-other-pop { left:auto; right:-4px; transform:none; animation: ac-other-pop-in-r .12s ease; }
        .ac-stats.is-row2 .ac-other-pop::after { left:auto; right:22px; transform:none; }
        @keyframes ac-other-pop-in-r { from { opacity:0; transform:translateY(6px); } to { opacity:1; transform:translateY(0); } }
        .ac-other-pop-row { display:flex; justify-content:space-between; gap:14px; font-size:18px; line-height:1.7; white-space:nowrap; }
        .ac-other-pop-empty { font-size:16px; white-space:nowrap; }
        .ac-stat-num { font-family:'Noto Serif TC', serif; font-weight:700; font-size:34px; line-height:32px; height:32px; display:flex; align-items:center; justify-content:center; white-space:nowrap; color:var(--ink); }
        .ac-stat-num.n-work { color: var(--work); }
        .ac-stat-sub { font-size:16px; line-height:1; margin-top:5px; color:var(--work); font-weight:700; }
        .ac-stat-num.n-off { color: var(--off); }
        .ac-stat-num.n-holiday { color: var(--holiday); }
        .ac-stat-num.n-personal { color: var(--personal); }
        .ac-stat-num.n-official { color: var(--official); }
        .ac-stat-num.n-sick { color: var(--sick); }
        .ac-stat-num.n-leave { color: var(--leave); }
        .ac-stat-num.n-injury { color: var(--injury); }
        .ac-stat-num.n-other { color: var(--other); }
        .ac-stat-num.n-unset { color: var(--ink-soft); }
        .ac-stat-label { font-size:17px; color:var(--ink-soft); margin-top:1px; line-height:1.2; white-space:nowrap; }

        .ac-overtime-line { text-align:center; font-size:18px; color:var(--ink-soft); margin-top:8px; }
        .ac-overtime-line b { color: var(--off); font-family:'Noto Serif TC', serif; }

        .ac-note { text-align:center; font-size:14px; color:var(--ink-soft); margin-top:13px; }


        .ac-backdrop {
          position: fixed; inset:0; background: rgba(42,39,36,0.45);
          display:flex; align-items:center; justify-content:center; padding:20px; z-index:50;
          animation: ac-fade .15s ease;
        }
        .ac-sheet {
          background: var(--paper); border-radius:18px; padding:29px 23px 26px; width:100%; max-width:416px;
          position:relative; box-shadow:0 22px 44px -12px rgba(0,0,0,.4);
          animation: ac-pop .15s ease;
          max-height: 86vh; overflow-y: auto;
        }
        @keyframes ac-fade { from{opacity:0} to{opacity:1} }
        @keyframes ac-pop { from{opacity:0; transform:scale(.95)} to{opacity:1; transform:scale(1)} }
        .ac-close { position:absolute; top:13px; right:13px; background:none; border:none; color:var(--ink-soft); cursor:pointer; padding:5px; display:flex; }
        .ac-sheet-date { font-family:'Noto Serif TC', serif; font-weight:700; font-size:30px; text-align:center; margin-bottom:21px; }
        .ac-sheet-weekday { font-family:'Noto Sans TC', sans-serif; font-weight:400; font-size:20px; color:var(--ink-soft); margin-left:8px; }

        .ac-seg { display:flex; border:1px solid var(--rule); border-radius:10px; overflow:hidden; margin-bottom:18px; }
        .ac-seg button { flex:1; padding:14px 5px; font-size:20px; font-weight:600; background:var(--paper); color:var(--ink-soft); cursor:pointer; border:none; border-right:1px solid var(--rule); transition: background-color .15s ease, color .15s ease; }
        .ac-seg button:last-child { border-right:none; }
        .ac-seg button.is-active.seg-none { background:var(--ink-soft); color:#fff; }
        .ac-seg button.is-active.seg-work { background:var(--work); color:#fff; }
        .ac-seg button.is-active.seg-off { background:var(--off); color:#fff; }
        .ac-seg button.is-active.seg-holiday { background:var(--holiday); color:#fff; }

        /* 工作日／排休共用同一個時間列位置，避免切換時版面跳動 */
        .ac-timerow { display:flex; align-items:flex-end; gap:10px; margin-bottom:13px; }
        .ac-timefield { flex:1; min-width:0; display:flex; flex-direction:column; gap:5px; font-size:17px; color:var(--ink-soft); }
        .ac-timefield input {
          font-family:'Noto Sans TC', sans-serif; font-size:22px; color:var(--ink);
          border:1px solid var(--rule); border-radius:10px; padding:12px 8px; background:#fff; width:100%;
        }
        .ac-timefield input:disabled { background: var(--paper-edge); color: var(--ink-soft); opacity:.7; cursor:not-allowed; }

        /* 小卡：下拉選單 */
        .ac-sheet-date { margin-bottom:18px; }
        .ac-pick-row { display:flex; align-items:center; gap:10px; margin-bottom:14px; }
        .ac-pick-label { font-size:22px; font-weight:700; white-space:nowrap; min-width:66px; }
        .ac-pick-dash { font-size:20px; color:var(--ink-soft); white-space:nowrap; }
        .ac-select {
          flex:1; min-width:0; font-family:'Noto Sans TC', sans-serif; font-size:22px; font-weight:600; color:var(--ink);
          border:1.5px solid var(--rule); border-radius:10px; padding:12px 34px 12px 12px; background-color:#fff;
          -webkit-appearance:none; appearance:none; cursor:pointer;
          background-image: linear-gradient(45deg, transparent 50%, var(--ink-soft) 50%), linear-gradient(135deg, var(--ink-soft) 50%, transparent 50%);
          background-position: calc(100% - 18px) 50%, calc(100% - 12px) 50%;
          background-size: 6px 6px, 6px 6px; background-repeat:no-repeat;
        }
        .ac-select-status { color:#fff; border-color:transparent;
          background-image: linear-gradient(45deg, transparent 50%, #fff 50%), linear-gradient(135deg, #fff 50%, transparent 50%); }
        .ac-select-status option { color: var(--ink); background:#fff; }
        .ac-select-status.st-work { background-color: var(--work); }
        .ac-select-status.st-off { background-color: var(--off); }
        .ac-select-status.st-holiday { background-color: var(--holiday); }
        .ac-select-status.st-personal { background-color: var(--personal); }
        .ac-select-status.st-official { background-color: var(--official); }
        .ac-select-status.st-sick { background-color: var(--sick); }
        .ac-select-status.st-leave { background-color: var(--leave); }
        .ac-select-status.st-injury { background-color: var(--injury); }
        .ac-select-status.st-other { background-color: var(--other); }
        .ac-other-input {
          width:100%; font-family:'Noto Sans TC', sans-serif; font-size:20px; color:var(--ink);
          border:1.5px solid var(--other); border-radius:10px; padding:12px; background:#fff; margin-bottom:14px;
        }
        .ac-time-input {
          flex:1; min-width:0; font-family:'Noto Sans TC', sans-serif; font-size:22px; font-weight:600; color:var(--ink);
          border:1.5px solid var(--rule); border-radius:10px; padding:12px 8px; background:#fff; text-align:center;
        }
        .ac-time-input::-webkit-date-and-time-value { text-align:center; }
        .ac-second { border-top:1px dashed var(--rule); padding-top:14px; margin-top:2px; }
        .ac-second-add {
          width:100%; padding:11px; border-radius:10px; border:1.5px dashed var(--rule); background:transparent;
          color:var(--ink-soft); font-size:17px; font-weight:600; cursor:pointer; margin-bottom:14px;
        }
        .ac-seg-remove {
          flex:none; width:44px; height:48px; border-radius:10px; border:1.5px solid var(--rule);
          background:#fff; color:var(--ink-soft); font-size:20px; font-weight:700; cursor:pointer;
        }
        .ac-preview-off { color: var(--off); margin-top:4px; }
        .ac-preview-other { color: var(--other); margin-top:4px; }
        .ac-clear {
          width:100%; margin-top:10px; padding:12px; border-radius:10px; border:1.5px solid var(--rule);
          background:var(--paper); color:var(--ink-soft); font-size:17px; font-weight:600; cursor:pointer;
        }

        .ac-preview { font-size:20px; text-align:center; color:var(--ink-soft); margin-bottom:8px; min-height:23px; }
        .ac-preview b { color:var(--ink); font-weight:700; }
        .ac-preview-ot { color: var(--off); margin-top:4px; }
        .ac-preview-warn { color: var(--off); }

        .ac-rule-note { font-size:17px; color:var(--ink-soft); text-align:center; margin-bottom:18px; line-height:1.5; }

        .ac-confirm {
          width:100%; padding:18px; border-radius:10px; border:none; background:var(--ink); color:#fff;
          font-size:22px; font-weight:700; cursor:pointer; transition: opacity .15s ease;
        }
        .ac-version { text-align:center; font-size:12px; color:var(--ink-soft); margin:10px 0 0; }
        .ac-confirm:disabled { opacity:.4; cursor:not-allowed; }
        .ac-note-input {
          width:100%; box-sizing:border-box; margin-top:12px; padding:14px; font-size:18px;
          border:1px solid var(--rule); border-radius:10px; background:#fff; color:var(--ink);
          font-family:'Noto Sans TC', sans-serif;
        }
        .ac-note-input::placeholder { color:var(--ink-soft); font-size:15px; }
        .ac-note-dot { position:absolute; top:4px; right:6px; width:7px; height:7px; border-radius:50%; background:var(--ink-soft); }

        button:focus-visible { outline: 2px solid var(--work); outline-offset:2px; }

        .ac-save-image {
          width:100%; margin-top:14px; padding:12px; border-radius:10px; border:1px solid var(--ink);
          background:var(--ink); color:#fff; font-family:'Noto Sans TC', sans-serif; font-size:14px; font-weight:700;
          cursor:pointer; display:flex; align-items:center; justify-content:center; gap:8px;
          transition: opacity .15s ease;
        }
        .ac-save-image:disabled { opacity:.5; cursor:not-allowed; }
        .ac-save-image:not(:disabled):hover { opacity:.9; }

        .ac-backup-row { display:flex; gap:10px; margin-top:10px; }
        .ac-backup-btn {
          flex:1; padding:14px 8px; border-radius:10px; border:1.5px solid var(--ink); background:var(--paper); color:var(--ink); -webkit-appearance:none; appearance:none;
          font-family:'Noto Sans TC', sans-serif; font-size:17px; font-weight:700; cursor:pointer;
          display:flex; align-items:center; justify-content:center; gap:8px;
        }
        .ac-backup-btn:hover { background: var(--paper-edge); }

        .ac-disclaimer-backdrop { z-index: 100; }
        .ac-disclaimer-title { font-family:'Noto Serif TC', serif; font-weight:900; font-size:28px; text-align:center; margin-bottom:16px; }
        .ac-disclaimer { max-height:88vh; overflow-y:auto; }
        .ac-card-box { border:1.5px solid var(--ink); border-radius:12px; padding:12px 10px 2px; margin-bottom:12px; background: var(--paper-edge); }
        .ac-card-title { font-family:'Noto Serif TC', serif; font-weight:900; font-size:22px; margin-bottom:8px; }
        .ac-disclaimer-list { margin:0 0 10px; padding-left:22px; font-size:16px; line-height:1.6; color:var(--ink); text-align:justify; line-break:strict; }
        .ac-disclaimer-list li { margin-bottom:10px; }
        .ac-setting-label { font-size:17px; color:var(--ink); margin-bottom:8px; }
        .ac-seg-setting { margin-bottom:10px; background:var(--paper); }
        .ac-dontshow { display:flex; align-items:center; justify-content:center; gap:12px; margin:6px 0 14px; font-size:22px; color:var(--ink); cursor:pointer; }
        .ac-dontshow input { width:28px; height:28px; accent-color: var(--work); cursor:pointer; margin:0; }
        .ac-field { display:flex; align-items:center; justify-content:space-between; gap:10px; margin-bottom:10px; font-size:18px; color:var(--ink); }
        .ac-field input { width:130px; font-size:20px; padding:10px 8px; border:1px solid var(--rule); border-radius:10px; background:#fff; color:var(--ink); text-align:right; }
        .ac-calc { font-size:18px; line-height:1.9; color:var(--ink); margin-bottom:6px; }
        .ac-calc b { font-family:'Noto Serif TC', serif; font-size:22px; }
        .ac-calc-pay { color: var(--work); }
        .ac-field-note { font-size:14px; line-height:1.5; color:var(--ink-soft); margin:0 0 10px; }
      `}</style>

      <div ref={captureRef} className="ac-capture">
      <div className="ac-ring-wrap">
        <div className="ac-ring" aria-hidden="true" />
      </div>
      <div className="ac-card">
        <div className="ac-header">
          <button className="ac-nav" onClick={() => goMonth(-1)} aria-label="上個月">
            <ChevronLeft size={29} />
          </button>
          <div className="ac-title" onClick={goToday} title="回到本月">
            <span className="ac-year">{year} 年</span>
            <span className="ac-month-wrap">
              <span className="ac-month">{monthIndex + 1} 月</span>
              {/* 鎖頭：存圖時不會出現（data-html2canvas-ignore） */}
              <button
                className={`ac-lock ${locked ? "is-locked" : ""}`}
                onClick={toggleLock}
                data-html2canvas-ignore="true"
                aria-label={locked ? "已鎖住，按一下解鎖" : "未上鎖，按一下鎖住"}
              >
                {locked ? "🔒" : "🔓"}
              </button>
            </span>
          </div>
          <button className="ac-nav" onClick={() => goMonth(1)} aria-label="下個月">
            <ChevronRight size={29} />
          </button>
        </div>
        <p className={`ac-hint ${lockMsg ? "is-warn" : ""}`}>
          {lockMsg ? "這個月已鎖住，要修改請先按 🔒 解鎖" : locked ? "這個月已鎖住" : "點日期，記錄今天的出勤"}
        </p>

        <div className="ac-weekrow">
          {WEEKDAYS.map((_, i) => {
            const d = (i + weekStart) % 7;
            return (
              <div key={d} className={`ac-weekday ${d === 0 ? "is-sun" : ""}`}>
                {WEEKDAYS[d]}
              </div>
            );
          })}
        </div>

        <div className="ac-grid">
          {cells.map((cell) => {
            const entry = cell.inMonth ? statusMap[cell.day] : undefined;
            const todayFlag = cell.inMonth && isToday(cell.day);
            const segs = entry && entry.segments ? entry.segments : [];
            const restSegs = segs.filter((g) => g.status !== "work");
            const hasOff = restSegs.some((g) => g.status === "off");
            const isRestType = restSegs.length > 0;
            // 圈圈顏色：有排休用紅色，不然用第一段假別的顏色
            const ringType = hasOff ? "off" : isRestType ? restSegs[0].status : null;
            const restDays = entry ? (entry.offDays || 0) + (entry.otherDays || 0) : 0;
            const isHalfRest = isRestType && restDays < 1;
            const hasWorkHours = entry && ((entry.regularHours || 0) > 0 || (entry.overtimeHours || 0) > 0);
            const hours = entry ? entry.regularHours || 0 : 0;
            // 整天沒上班時，日期下面顯示假別名稱（最多 3 個字）
            const restTag =
              !hasWorkHours && isRestType
                ? (() => {
                    const tagSeg = hasOff ? restSegs.find((g) => g.status === "off") : restSegs[0];
                    return (tagSeg.status === "other" ? tagSeg.label || "其他" : STATUS_LABEL[tagSeg.status]).slice(0, 3);
                  })()
                : null;
            return (
              <button
                key={cell.key}
                className={`ac-cell ${!cell.inMonth ? "is-outside" : ""} ${todayFlag ? "is-today" : ""}`}
                disabled={!cell.inMonth}
                onClick={() => cell.inMonth && onDayClick(cell.day)}
              >
                <span
                  className={`ac-daynum ${isRestType ? "is-ring" : ""} ${ringType && ringType !== "off" ? `is-ring-${ringType}` : ""} ${
                    isHalfRest ? "is-ring-half" : ""
                  }`}
                >
                  {cell.day}
                </span>
                {entry && entry.note && <span className="ac-note-dot" title={entry.note} />}
                <span
                  className={`ac-worklabel ${hasWorkHours || restTag ? "" : "is-placeholder"} ${restTag ? `is-rest-tag t-${ringType}` : ""}`}
                >
                  {restTag ? (
                    restTag
                  ) : hasWorkHours ? (
                    <>
                      {fmt(hours, 2)}h
                      {entry.overtimeHours > 0 && (
                        <span className="ac-ot">+{fmt(entry.overtimeHours, 2)}</span>
                      )}
                    </>
                  ) : (
                    "0h"
                  )}
                </span>
              </button>
            );
          })}
        </div>

        {[
          // 第一行：出工（含加班換算的天數）、排休、公休、未排定
          [
            { key: "work", label: "出工", value: stats.workDaysSum + stats.overtimeSum / STANDARD_DAY_HOURS },
            { key: "off", label: "排休", value: stats.restDays.off },
            { key: "holiday", label: "公休", value: stats.restDays.holiday },
            { key: "unset", label: "未排定", value: stats.unset },
          ],
          // 第二行：其他各種假
          ["personal", "official", "sick", "leave", "injury", "other"].map((t) => ({
            key: t,
            label: STATUS_LABEL[t],
            value: stats.restDays[t],
          })),
        ].map((row, rowIndex) => (
          <div className={`ac-stats ${rowIndex === 1 ? "is-row2" : ""}`} key={rowIndex}>
            {row.map((it) => {
              const t = loading ? "–" : fmt(it.value || 0, 4);
              // 字太長就縮小，確保排得下一行
              const size =
                rowIndex === 0
                  ? t.length <= 3 ? 34 : t.length === 4 ? 30 : t.length === 5 ? 26 : 23
                  : t.length <= 3 ? 26 : t.length === 4 ? 22 : t.length === 5 ? 19 : 17;
              return (
                <div
                  className={`ac-stat ${it.key === "other" ? "is-holdable" : ""}`}
                  key={it.key}
                  {...(it.key === "other"
                    ? {
                        onPointerDown: () => setShowOtherDetail(true),
                        onPointerUp: () => setShowOtherDetail(false),
                        onPointerLeave: () => setShowOtherDetail(false),
                        onPointerCancel: () => setShowOtherDetail(false),
                        onContextMenu: (e) => e.preventDefault(),
                      }
                    : {})}
                >
                  {it.key === "other" && showOtherDetail && (
                    <div className="ac-other-pop" data-html2canvas-ignore="true">
                      {Object.keys(stats.otherByLabel).length === 0 ? (
                        <div className="ac-other-pop-empty">這個月沒有其他</div>
                      ) : (
                        Object.entries(stats.otherByLabel)
                          .sort((x, y) => y[1] - x[1])
                          .map(([name, days]) => (
                            <div className="ac-other-pop-row" key={name}>
                              <span>{name}</span>
                              <b>{fmt(days, 4)} 天</b>
                            </div>
                          ))
                      )}
                    </div>
                  )}
                  <div className={`ac-stat-num n-${it.key}`} style={{ fontSize: size }}>
                    {t}
                  </div>
                  <div className="ac-stat-label">{it.label}</div>
                </div>
              );
            })}
          </div>
        ))}
        {!loading && stats.overtimeSum > 0 && (
          <p className="ac-overtime-line">
            本月加班共 <b>{fmt(stats.overtimeSum, 4)}</b> 小時（<b>{fmt(stats.overtimeSum / STANDARD_DAY_HOURS, 4)}</b> 天）
          </p>
        )}
        {storageError && <p className="ac-note">＊本機儲存空間無法寫入（可能是無痕模式或容量已滿），資料可能無法保留</p>}
      </div>
      </div>

      {activeDay && (
        <div className="ac-backdrop" onClick={() => setActiveDay(null)}>
          <div className="ac-sheet" onClick={(e) => e.stopPropagation()}>
            <button className="ac-close" onClick={() => setActiveDay(null)} aria-label="關閉">
              <X size={29} />
            </button>
            <div className="ac-sheet-date">
              {monthIndex + 1} 月 {activeDay} 日
              <span className="ac-sheet-weekday">星期{WEEKDAYS[activeDate.getDay()]}</span>
            </div>

            {draftSegs.map((g, i) => (
              <div className={i > 0 ? "ac-second" : ""} key={i}>
                <div className="ac-pick-row">
                  <span className="ac-pick-label">{i === 0 ? "我今天" : "然後"}</span>
                  <select
                    className={`ac-select ac-select-status st-${g.status}`}
                    value={g.status}
                    onChange={(e) => updateSeg(i, { status: e.target.value })}
                  >
                    {STATUS_LIST.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                  {i > 0 && (
                    <button className="ac-seg-remove" onClick={() => removeSeg(i)} aria-label="移除這一段">
                      ✕
                    </button>
                  )}
                </div>
                {g.status === "other" && (
                  <input
                    className="ac-other-input"
                    type="text"
                    maxLength={10}
                    placeholder="請輸入，例如：病假、事假、公休"
                    value={g.label}
                    onChange={(e) => updateSeg(i, { label: e.target.value })}
                  />
                )}
                <div className="ac-pick-row">
                  <input
                    className="ac-time-input"
                    type="time"
                    value={g.start}
                    onChange={(e) => e.target.value && updateSeg(i, { start: e.target.value })}
                  />
                  <span className="ac-pick-dash">到</span>
                  <input
                    className="ac-time-input"
                    type="time"
                    value={g.end}
                    onChange={(e) => e.target.value && updateSeg(i, { end: e.target.value })}
                  />
                </div>
              </div>
            ))}

            {draftSegs.length < MAX_SEGS && (
              <button className="ac-second-add" onClick={addSeg}>
                ＋ 然後…（加第 {draftSegs.length + 1} 段時間）
              </button>
            )}

            <div className="ac-preview">
              {!preview.valid ? (
                <span className="ac-preview-warn">{preview.error}</span>
              ) : (
                <>
                  {(preview.regularHours > 0 || (preview.offHours === 0 && preview.otherHours === 0)) && (
                    <div>
                      出工 <b>{fmt(preview.regularHours, 4)}</b> 小時（<b>{fmt(preview.workDays, 4)}</b> 天）
                    </div>
                  )}
                  {preview.overtimeHours > 0 && (
                    <div className="ac-preview-ot">
                      加班 <b>{fmt(preview.overtimeHours, 4)}</b> 小時（加班 <b>{fmt(preview.overtimeDays, 4)}</b> 天）
                    </div>
                  )}
                  {restRows.map((row) => (
                    <div className={`ac-preview-rest t-${row.type}`} key={row.key}>
                      {row.name} <b>{fmt(row.h, 4)}</b> 小時（<b>{fmt(row.h / STANDARD_DAY_HOURS, 4)}</b> 天）
                    </div>
                  ))}
                </>
              )}
            </div>
            <p className="ac-rule-note">午休 12:00–13:00 不計工時，17:00 後為加班</p>

            <button className="ac-confirm" disabled={confirmDisabled} onClick={handleConfirm}>
              完成
            </button>
            <input
              className="ac-note-input"
              type="text"
              maxLength={100}
              value={draftNote}
              onChange={(e) => setDraftNote(e.target.value)}
              placeholder="備註（選填，按上方「完成」才會儲存）"
              aria-label="備註"
              translate="no"
            />
            {statusMap[activeDay] && (
              <button className="ac-clear" onClick={() => commitDay(activeDay, null)}>
                清除這天（改回未排定）
              </button>
            )}
          </div>
        </div>
      )}

      <button className="ac-save-image" onClick={handleSaveImage} disabled={saving}>
        <Download size={16} />
        {saving ? "產生圖片中…" : "存圖"}
      </button>

      <div className="ac-version" translate="no">版本 2026-12-19</div>
      <div className="ac-backup-row">
        <button className="ac-backup-btn" onClick={handleExportBackup}>
          <Download size={16} />
          備份資料
        </button>
        <button className="ac-backup-btn" onClick={() => importRef.current && importRef.current.click()}>
          <Upload size={16} />
          還原資料
        </button>
        <button className="ac-backup-btn" onClick={() => setShowRules(true)}>
          規則設定
        </button>
        <input
          ref={importRef}
          type="file"
          accept=".json,application/json"
          style={{ display: "none" }}
          onChange={handleImportBackup}
        />
      </div>

      {(showDisclaimer || showRules) && (
        <div className="ac-backdrop ac-disclaimer-backdrop">
          <div className="ac-sheet ac-disclaimer" role="dialog" aria-modal="true" aria-label="免責聲明與出勤數規則">
            <div className="ac-disclaimer-title">{showRules && !showDisclaimer ? "規則設定" : "免責聲明與出勤數規則"}</div>
            {showRules && !showDisclaimer && (
              <div className="ac-card-box">
                <div className="ac-card-title">設定</div>
                <div className="ac-setting-label">月曆一週從哪天開始</div>
                <div className="ac-seg ac-seg-setting">
                  <button className={`seg-work ${weekStart === 0 ? "is-active" : ""}`} onClick={() => changeWeekStart(0)}>
                    禮拜日
                  </button>
                  <button className={`seg-work ${weekStart === 1 ? "is-active" : ""}`} onClick={() => changeWeekStart(1)}>
                    禮拜一
                  </button>
                </div>
              </div>
            )}
            {showRules && !showDisclaimer && (
              <div className="ac-card-box">
                <div className="ac-card-title">預計薪資</div>
                <label className="ac-field">
                  <span>每日工資（元）</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    placeholder="例如 2500"
                    value={dailyWage}
                    onChange={(e) => updateWage(e.target.value.replace(/\D/g, ""))}
                  />
                </label>
                <div className="ac-calc">
                  <div>
                    × 出工日 <b>{fmt(payDays, 4)}</b> 天
                  </div>
                  <div>
                    = 預計薪資 <b className="ac-calc-pay">{wageNum > 0 ? "$" + expectedPay.toLocaleString("en-US") : "—"}</b>
                  </div>
                </div>
                <p className="ac-field-note">備註：未扣勞健保。出工日含加班（8 小時 = 1 天），為目前看的這個月。</p>
              </div>
            )}
            <div className="ac-card-box">
              <div className="ac-card-title">免責聲明</div>
              <ol className="ac-disclaimer-list">
                <li>本 App 由棋傑二次反坎製作。</li>
                <li>App 內的天數統計僅供參考，非官方資料，一切以官方公告為準。</li>
                <li>所有個人資料皆不收集、不上傳，僅儲存在您自己的手機裡。</li>
                <li>週六、日午休時間不定，系統未做特殊設定，有加班的話記得調整結束時間，以免造成計算錯誤。</li>
                <li>
                  請養成定期「存圖」與「備份資料」的好習慣，以免網頁暫存記憶體被清空導致資料遺失；
                  因資料遺失所造成的一切損失，本人概不負責。
                </li>
              </ol>
            </div>
            <div className="ac-card-box">
              <div className="ac-card-title">出勤數規則</div>
              <ol className="ac-disclaimer-list">
                <li>公假、事假、工傷假、公休會包含在最低出勤的 22 天裡，但不計薪。</li>
                <li>每月加班時數 8 小時為 1 天。</li>
                <li>每月出工滿 25 日，且無遲到、病假、臨時請假，為全勤。</li>
              </ol>
            </div>
            {showRules && !showDisclaimer ? (
              <button className="ac-confirm" onClick={() => setShowRules(false)}>
                關閉
              </button>
            ) : (
              <>
                <label className="ac-dontshow">
                  <input
                    type="checkbox"
                    checked={dontShowAgain}
                    onChange={(e) => setDontShowAgain(e.target.checked)}
                  />
                  <span>不再顯示</span>
                </label>
                <button className="ac-confirm" onClick={handleConfirmDisclaimer}>
                  我知道了
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
