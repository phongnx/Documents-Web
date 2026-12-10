// Model cho tính năng "KPI member log": leader tạo trang log riêng cho từng member
// (share link, member edit ẩn danh), chấm điểm KPI theo từng dòng task.
// Dữ liệu sheet tại shared/kpi/{token}; danh sách member tại users/{uid}/pm/members.
import { addDays } from './lib/pmDates';
import { DONE_STATUS } from './pmTypes';
import type { KpiEstRef } from './estTypes';

/** 1 dòng log của member — shared/kpi/{token}/entries/{entryId}.
 *  Duration KHÔNG lưu — luôn tính từ start/end (một nguồn sự thật). */
export interface KpiEntry {
  id: string;
  /** ISO 'yyyy-mm-dd' (bắt buộc — rule validate). */
  date: string;
  /** 'HH:MM' 24h. */
  start?: string;
  end?: string;
  /** Giai đoạn (nhãn từ meta.categories — snapshot của kpiRules). */
  category?: string;
  project?: string;
  /** Id app của project (từ meta.projectIds) — giữ liên kết khi leader đổi tên app.
   *  Log cũ chỉ có tên. */
  appId?: string;
  feature?: string;
  /** Mô tả task. */
  task?: string;
  note?: string;
  /** Điểm TỰ CHẤM của member (mặc định 0 khi log) — hết sửa được khi leader đã chấm (scores tồn tại). */
  selfDelta?: number;
  /** Link về sub task estimate (pick từ bảng estimate) — giờ của dòng này được cộng
   *  vào actual của sub task đó (shared/est/{estId}/logs). */
  estRef?: KpiEstRef;
  /** Mốc release/milestone mà task thuộc về. */
  rel?: KpiEntryRel;
  createdAt: string;
  updatedAt: string;
}

/** Mốc của 1 dòng log. label/date là bản denormalized để hiển thị (task bị xóa vẫn đọc
 *  được); taskId/appId/version là liên kết thật về page Task — bảng tổng kết gom theo
 *  đây nên leader đổi tên app/version không làm tách nhóm. Log cũ chỉ có label. */
export interface KpiEntryRel {
  /** VD "AppLock2 v1.118"; việc ngoài release = NO_MILESTONE. */
  label: string;
  date?: string;
  /** Task đại diện của mốc (task Release cùng version nếu có). */
  taskId?: string;
  appId?: string;
  version?: string;
}

/** 1 lựa chọn ở ô Mốc: các task cùng app + version gộp 1 mốc; task không có version là
 *  1 mốc riêng. */
export interface KpiMilestoneOption {
  /** Khóa gom: 'v:{appId}|{version chuẩn hóa}' hoặc 't:{taskId}'. */
  key: string;
  label: string;
  date?: string;
  taskId: string;
  appId: string;
  version?: string;
}

/** Task đã xong vẫn chọn được tới ngày plan (hoặc ngày kết thúc) + số ngày này —
 *  để log việc chốt/hậu release. Task chưa xong luôn chọn được. */
export const MILESTONE_DONE_GRACE_DAYS = 2;

/** Khóa version để so khớp: thường hóa + bỏ khoảng trắng ('V1.50 ' ≡ 'v1.50'). */
export const versionKey = (v?: string): string => (v ?? '').toLowerCase().replace(/\s+/g, '');

/** Khóa gom mốc của 1 task: cùng app + version là 1 mốc; không có version → theo task. */
export const milestoneKeyOf = (t: { id: string; appId: string; version?: string }): string =>
  versionKey(t.version) ? `v:${t.appId}|${versionKey(t.version)}` : `t:${t.id}`;

/** Nhãn mốc: 'App v1.50'; task không có version → 'App – tiêu đề task'. */
export function milestoneLabelOf(t: { appName: string; title: string; version?: string }): string {
  if (t.version?.trim()) return `${t.appName} ${t.version.trim()}`;
  const title = t.title.trim();
  return `${t.appName} – ${title.length > 60 ? `${title.slice(0, 59).trimEnd()}…` : title}`;
}

/**
 * Danh sách mốc chọn được cho 1 app (ô Mốc của dòng log): task chưa xong (bất kể ngày
 * plan — ngày plan hay bị cũ khi release trễ) + task đã xong trong vòng
 * MILESTONE_DONE_GRACE_DAYS ngày sau ngày plan/kết thúc. Sắp theo ngày tăng dần.
 */
export function milestoneOptionsOf(
  tasks: KpiTaskSnap[],
  appId: string,
  today: string,
): KpiMilestoneOption[] {
  const open = (t: KpiTaskSnap): boolean => {
    if (t.status !== DONE_STATUS) return true;
    const d = t.planDate || t.endDate;
    return !!d && addDays(d, MILESTONE_DONE_GRACE_DAYS) >= today;
  };
  const groups = new Map<string, KpiTaskSnap[]>();
  for (const t of tasks.filter((x) => x.appId === appId).sort((a, b) => a.order - b.order)) {
    const k = milestoneKeyOf(t);
    const g = groups.get(k);
    if (g) g.push(t);
    else groups.set(k, [t]);
  }
  const out: KpiMilestoneOption[] = [];
  for (const [key, g] of groups) {
    // Mốc còn mở khi còn ít nhất 1 task của nó chưa xong / mới xong.
    if (!g.some(open)) continue;
    // Đại diện: task Release của version đó (nếu có), không thì task đầu theo thứ tự.
    const rep = g.find((t) => /release/i.test(t.type ?? '')) ?? g[0];
    const date = rep.planDate || g.map((t) => t.planDate ?? '').sort().pop() || undefined;
    out.push({
      key,
      label: milestoneLabelOf(rep),
      ...(date ? { date } : {}),
      taskId: rep.id,
      appId: rep.appId,
      ...(rep.version?.trim() ? { version: rep.version.trim() } : {}),
    });
  }
  return out.sort(
    (a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999') || a.label.localeCompare(b.label),
  );
}

/** Class màu cho điểm KPI THÁNG: đúng mốc 100 = xanh dương (đạt chuẩn, không hơn
 *  không kém), trên 100 = xanh lá, dưới 100 = đỏ. Dùng chung ở mọi chỗ hiện điểm
 *  tháng để 4 nơi không lệch luật nhau. */
export function kpiScoreClass(score: number): 'pos' | 'base' | 'neg' {
  if (score > KPI_MONTH_BASE) return 'pos';
  if (score < KPI_MONTH_BASE) return 'neg';
  return 'base';
}

/** Nhãn mốc cho việc KHÔNG thuộc release nào (họp, nghiên cứu chung, hỗ trợ…).
 *  Member buộc phải chọn mốc khi log, nên cần một lựa chọn tường minh thay vì bỏ
 *  trống — bảng tổng kết gom các dòng này thành nhóm riêng có tên rõ ràng. */
export const NO_MILESTONE = 'Không thuộc mốc';

/** Điểm leader chấm cho 1 dòng — shared/kpi/{token}/scores/{entryId}. Chỉ owner ghi. */
export interface KpiScore {
  delta: number;
  reason?: string;
  /** key nhóm quy chế đã dùng để chấm nhanh (tùy chọn, để thống kê sau này). */
  ruleKey?: string;
  scoredAt: string;
}

/** 1 task thuộc mốc release (snapshot để member xem chi tiết trong dialog). */
export interface KpiReleaseTask {
  title: string;
  /** Chuỗi trạng thái chuẩn của leader ('Đang thực hiện'…) — tô màu qua statusMeta. */
  status: string;
  /** Loại task (Release/Feature/Bugfix…). */
  type?: string;
  /** Các dòng mô tả chi tiết (từ description, đã cắt bớt nếu quá dài). */
  items?: string[];
}

/** 1 mốc release sắp tới của app được gán cho member (snapshot từ task.planDate của leader). */
export interface KpiRelease {
  /** Tên app. */
  app: string;
  version?: string;
  /** ISO 'yyyy-mm-dd' (task.planDate). */
  date: string;
  /** Các task cùng app + cùng version với mốc (snapshot — sheet cũ có thể thiếu). */
  tasks?: KpiReleaseTask[];
}

/** Snapshot gọn 1 task của leader cho trang Estimate của member —
 *  shared/kpi/{token}/tasks/{taskId}. Member ẩn danh không đọc được users/…/tasks nên
 *  leader đẩy xuống (node RIÊNG, không nằm trong meta: meta tải mỗi lần mở trang KPI,
 *  còn danh sách task chỉ tải khi vào trang Estimate). Không kèm mô tả để payload gọn. */
export interface KpiTaskSnap {
  id: string;
  appId: string;
  appName: string;
  title: string;
  type?: string;
  status: string;
  version?: string;
  startDate?: string;
  endDate?: string;
  planDate?: string;
  order: number;
}

/** Dựng snapshot từ 1 task (loại field rỗng — RTDB không nhận undefined). */
export function taskSnapOf(
  t: {
    id: string;
    appId?: string;
    title: string;
    type?: string;
    status: string;
    version?: string;
    startDate?: string;
    endDate?: string;
    planDate?: string;
    order: number;
  },
  appName: string,
): KpiTaskSnap {
  return {
    id: t.id,
    appId: t.appId ?? '',
    appName,
    title: t.title,
    status: t.status,
    order: t.order,
    ...(t.type ? { type: t.type } : {}),
    ...(t.version ? { version: t.version } : {}),
    ...(t.startDate ? { startDate: t.startDate } : {}),
    ...(t.endDate ? { endDate: t.endDate } : {}),
    ...(t.planDate ? { planDate: t.planDate } : {}),
  };
}

/** Meta của sheet — shared/kpi/{token}/meta. Chỉ owner ghi; ownerId bất biến (rule validate). */
export interface KpiSheetMeta {
  ownerId: string;
  memberName: string;
  /** Id member (bản ghi riêng của leader) — match assignee bên bảng estimate. */
  memberId?: string;
  /** Snapshot nhãn giai đoạn từ kpiRules (member ẩn danh không đọc được users/…/meta). */
  categories?: string[];
  /** Danh sách tên project cho ô Project: đã gán → chỉ các project gán; chưa gán → gợi ý tất cả app. */
  projectNames?: string[];
  /** Id app tương ứng từng phần tử projectNames (cùng thứ tự) — dòng log lưu appId. */
  projectIds?: string[];
  /** true = member CHỈ được chọn project trong projectNames (đã gán); false/thiếu = nhập tự do. */
  strictProjects?: boolean;
  /** Snapshot quy chế chấm điểm (member xem preview — thiếu thì fallback DEFAULT_KPI_RULES). */
  rules?: KpiRuleGroup[];
  /** Snapshot các mốc release SẮP TỚI của app được gán (member xem lịch ở header). */
  releases?: KpiRelease[];
  /** Các bảng estimate member này tham gia (leader sync khi gán participants).
   *  taskId = task được estimate (thiếu = bảng cũ theo phase/release). */
  estimates?: { id: string; title: string; taskId?: string }[];
  /** true = khóa ghi (member nghỉ/lộ link) — rule chặn member ghi entries. */
  locked?: boolean;
  createdAt: string;
}

/** 1 đợt nghỉ phép — shared/kpi/{token}/leaves/{leaveId}. CHỈ leader ghi (quyền owner),
 *  member đọc để hiển thị + validate giờ log. Min nửa ngày, max 3 ngày (rule validate). */
export interface KpiLeave {
  id: string;
  /** Ngày bắt đầu nghỉ 'yyyy-mm-dd'. */
  startDate: string;
  /** Số ngày nghỉ: 0.5 → 3, bước 0.5. */
  days: number;
  /** Phần lẻ nửa ngày (khi days lẻ .5) rơi vào buổi nào của ngày cuối; mặc định 'am'. */
  half?: 'am' | 'pm';
  note?: string;
  createdAt: string;
}

/** Plan chung cho 1 tuần — shared/kpi/{token}/weekPlans/{thứ-2-của-tuần}.
 *  Member ghi được (rule chặn khi sheet khóa); text tự do, mỗi dòng 1 đầu việc. */
export interface KpiWeekPlan {
  text: string;
  updatedAt: string;
}

// ---------- Báo cáo cuối ngày (hiện trạng task theo mốc) ----------

/** 1 đầu việc trong báo cáo cuối ngày — shared/kpi/{token}/dayReports/{date}/items/{key}.
 *  key = taskId (dòng "cả mốc" = task trên page Task) hoặc id sinh mới (đầu việc member thêm /
 *  lấy từ mô tả task). Danh sách đầu việc của mốc tự mang sang ngày sau (từ lần báo cáo trước). */
export interface KpiDayReportItem {
  /** Task trên page Task khi báo cáo chung cả mốc; thiếu = đầu việc. */
  taskId?: string;
  /** Tên đầu việc / task (snapshot — task bị xoá / đổi tên vẫn đọc được). */
  title: string;
  /** Mốc: nhãn hiển thị + khoá gom (relKeyOf) để khớp với dòng log trong ngày. */
  relLabel: string;
  relKey: string;
  /** true = có trong danh sách nhưng KHÔNG báo cáo ngày này (giữ để mang sang ngày sau). */
  off?: boolean;
  /** Giai đoạn đang làm (nhãn từ meta.categories) — bắt buộc khi không `off`. */
  phase?: string;
  /** Tổng tiến độ của giai đoạn đó, số nguyên 0–100 (luỹ kế) — bắt buộc khi không `off`. */
  pct?: number;
  /** Bản build hiện tại (VD 'v0.006'). */
  build?: string;
  /** Số bug còn mở. */
  bugsOpen?: number;
  note?: string;
  order: number;
}

/** Báo cáo cuối ngày của member — shared/kpi/{token}/dayReports/{yyyy-mm-dd}. Member ghi
 *  (sheet khoá thì rule chặn); hạn sửa (hết ngày làm việc kế tiếp) chặn ở giao diện. */
export interface KpiDayReport {
  items: Record<string, KpiDayReportItem>;
  updatedAt: string;
}

/** Khoá gom mốc của dòng log: app + version ('v:…') → task ('t:…') → nhãn (log cũ). Cùng
 *  khuôn milestoneKeyOf để so được với snapshot task. null = không thuộc mốc / chưa chọn. */
export function relKeyOf(rel?: KpiEntryRel): string | null {
  if (!rel?.label || rel.label === NO_MILESTONE) return null;
  if (rel.appId && versionKey(rel.version)) return `v:${rel.appId}|${versionKey(rel.version)}`;
  if (rel.taskId) return `t:${rel.taskId}`;
  return `l:${rel.label.trim().toLowerCase()}`;
}

/** Các task trên page Task thuộc 1 mốc (cùng app + version; mốc không version = đúng task đó). */
export function tasksOfRel(tasks: KpiTaskSnap[], relKey: string): KpiTaskSnap[] {
  return tasks
    .filter((t) => milestoneKeyOf(t) === relKey)
    .sort((a, b) => a.order - b.order);
}

export interface KpiRelNeed {
  key: string;
  label: string;
}

/** relKey của nhóm "Không thuộc mốc" trong báo cáo cuối ngày (gom cả dòng log cũ chưa chọn
 *  mốc). Không trùng khuôn 'v:' / 't:' / 'l:' của mốc thật. */
export const NO_REL_KEY = 'none';

/** Khoá nhóm của dòng log trong báo cáo cuối ngày: mốc thật, không thì nhóm "Không thuộc mốc". */
export const reportRelKeyOf = (rel?: KpiEntryRel): string => relKeyOf(rel) ?? NO_REL_KEY;

/** Các mốc cần báo cáo của 1 ngày = mốc của các dòng log trong ngày, theo thứ tự xuất hiện;
 *  dòng "Không thuộc mốc" / chưa chọn mốc gom thành 1 nhóm, xếp cuối. */
export function relsNeedingReport(dayEntries: KpiEntry[]): KpiRelNeed[] {
  const out: KpiRelNeed[] = [];
  let noRel = false;
  for (const e of dayEntries) {
    const key = relKeyOf(e.rel);
    if (!key) noRel = true;
    else if (!out.some((x) => x.key === key)) out.push({ key, label: e.rel!.label });
  }
  if (noRel) out.push({ key: NO_REL_KEY, label: NO_MILESTONE });
  return out;
}

/** Đầu việc gợi ý cho nhóm "Không thuộc mốc": mỗi dòng log không mốc trong ngày → 'Dự án –
 *  dòng đầu mô tả task' (gộp dòng trùng, so không phân biệt hoa thường). */
export function noRelItemsOfDay(dayEntries: KpiEntry[]): string[] {
  const out: string[] = [];
  for (const e of dayEntries) {
    if (relKeyOf(e.rel)) continue;
    const task = (e.task ?? '').split('\n')[0].trim();
    const project = (e.project ?? '').trim();
    let t = project && task ? `${project} – ${task}` : task || project;
    if (t.length > 120) t = `${t.slice(0, 119).trimEnd()}…`;
    if (t && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out;
}

export type DayReportState = 'none' | 'done' | 'pending' | 'missing';

/** Ngày đầu tiên áp dụng báo cáo cuối ngày — ngày trước mốc này không cần báo cáo. */
export const DAY_REPORT_START = '2026-12-04';

/** Trạng thái báo cáo cuối ngày: không cần (none) / đủ (done) / hôm nay chưa đủ (pending) /
 *  ngày đã qua còn thiếu mốc (missing). Ngày tương lai (plan) không cần báo cáo. */
export function dayReportStatus(
  date: string,
  dayEntries: KpiEntry[],
  report: KpiDayReport | undefined,
  today: string,
): { state: DayReportState; missing: KpiRelNeed[] } {
  if (date > today || date < DAY_REPORT_START) return { state: 'none', missing: [] };
  const need = relsNeedingReport(dayEntries);
  if (need.length === 0) return { state: 'none', missing: [] };
  const have = new Set(
    Object.values(report?.items ?? {})
      .filter((it) => !it.off)
      .map((it) => it.relKey),
  );
  const missing = need.filter((n) => !have.has(n.key));
  if (missing.length === 0) return { state: 'done', missing };
  return { state: date === today ? 'pending' : 'missing', missing };
}

/** Các ngày ĐÃ QUA trong danh sách log còn thiếu báo cáo (mới nhất trước). */
export function missingReportDays(
  entries: KpiEntry[],
  reports: Record<string, KpiDayReport>,
  today: string,
): string[] {
  const byDay = groupEntriesByDay(entries);
  return [...byDay.keys()]
    .filter((d) => dayReportStatus(d, byDay.get(d)!, reports[d], today).state === 'missing')
    .sort((a, b) => b.localeCompare(a));
}

/** Member còn sửa được báo cáo của ngày `date` không: tới hết ngày làm việc kế tiếp (T6 →
 *  hết T2). Không báo cáo trước cho ngày tương lai. */
export function canEditDayReport(date: string, today: string): boolean {
  if (date > today) return false;
  let d = addDays(date, 1);
  while ([0, 6].includes(new Date(`${d}T00:00:00`).getDay())) d = addDays(d, 1);
  return today <= d;
}

/** Lần báo cáo gần nhất TRƯỚC ngày `date` CÓ GIÁ TRỊ của đầu việc này (bỏ lần `off`) — để
 *  gợi ý % / điền sẵn các ô khác. */
export function prevReportItem(
  reports: Record<string, KpiDayReport>,
  date: string,
  key: string,
): KpiDayReportItem | undefined {
  const days = Object.keys(reports)
    .filter((d) => d < date)
    .sort((a, b) => b.localeCompare(a));
  for (const d of days) {
    const it = reports[d]?.items?.[key];
    if (it && !it.off) return it;
  }
  return undefined;
}

/** Danh sách đầu việc của mốc ở lần báo cáo gần nhất TRƯỚC ngày `date` (kể cả mục `off`) —
 *  mang sang ngày mới. [] nếu chưa từng báo cáo mốc này. */
export function prevRelItems(
  reports: Record<string, KpiDayReport>,
  date: string,
  relKey: string,
): [string, KpiDayReportItem][] {
  const days = Object.keys(reports)
    .filter((d) => d < date)
    .sort((a, b) => b.localeCompare(a));
  for (const d of days) {
    const list = Object.entries(reports[d]?.items ?? {}).filter(([, it]) => it.relKey === relKey);
    if (list.length) return list.sort((a, b) => a[1].order - b[1].order);
  }
  return [];
}

/** Đầu việc gợi ý từ mô tả task trên page Task: các dòng '- …' cấp 1 (bỏ marker, bỏ dòng chỉ
 *  là link) trong mô tả các task của mốc (snapshot meta.releases — chỉ có cho mốc SẮP TỚI). */
export function descItemsOfRel(
  releases: KpiRelease[],
  tasks: KpiTaskSnap[],
  relKey: string,
): string[] {
  const snap = tasksOfRel(tasks, relKey);
  if (snap.length === 0) return [];
  const appName = snap[0].appName;
  const ver = versionKey(snap[0].version);
  const titles = new Set(snap.map((t) => t.title));
  const out: string[] = [];
  for (const r of releases) {
    if (r.app !== appName) continue;
    if (ver ? versionKey(r.version) !== ver : versionKey(r.version) !== '') continue;
    for (const t of r.tasks ?? []) {
      if (!ver && !titles.has(t.title)) continue;
      for (const line of t.items ?? []) {
        const m = /^-\s+(.+)$/.exec(line);
        const text = m?.[1].trim();
        if (!text || /^https?:\/\/\S+$/.test(text) || out.includes(text)) continue;
        out.push(text);
      }
    }
  }
  return out;
}

export interface KpiStatusTask extends KpiDayReportItem {
  /** Ngày báo cáo gần nhất của task. */
  date: string;
}
export interface KpiStatusRel {
  relKey: string;
  relLabel: string;
  /** Ngày cập nhật mới nhất của mốc. */
  date: string;
  tasks: KpiStatusTask[];
}

/** Hiện trạng mới nhất: mỗi task lấy bản báo cáo gần nhất, gom theo mốc; mốc cập nhật gần
 *  nhất lên trước, task theo order. */
export function latestStatus(reports: Record<string, KpiDayReport>): KpiStatusRel[] {
  const latest = new Map<string, KpiStatusTask>();
  for (const d of Object.keys(reports).sort()) {
    for (const [k, it] of Object.entries(reports[d]?.items ?? {}))
      if (!it.off && typeof it.pct === 'number') latest.set(`${it.relKey}|${k}`, { ...it, date: d });
  }
  const rels = new Map<string, KpiStatusRel>();
  for (const t of latest.values()) {
    const r = rels.get(t.relKey);
    if (r) {
      r.tasks.push(t);
      if (t.date > r.date) {
        r.date = t.date;
        r.relLabel = t.relLabel;
      }
    } else rels.set(t.relKey, { relKey: t.relKey, relLabel: t.relLabel, date: t.date, tasks: [t] });
  }
  const out = [...rels.values()];
  for (const r of out) r.tasks.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
  return out.sort((a, b) => b.date.localeCompare(a.date) || a.relLabel.localeCompare(b.relLabel));
}

/** Text hiện trạng để leader copy gửi tiếp (dạng "Mốc:\n- Task: Giai đoạn 90% · build … · N bug
 *  mở. Ghi chú (dd/mm)"). */
export function statusText(rels: KpiStatusRel[], memberName?: string): string {
  const dmOf = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
  const lines: string[] = [];
  if (memberName) lines.push(`Hiện trạng task · ${memberName}`, '');
  for (const r of rels) {
    lines.push(`${r.relLabel}:`);
    for (const t of r.tasks) {
      const parts = [`${t.phase ?? ''} ${t.pct ?? 0}%`.trim()];
      if (t.build) parts.push(`build ${t.build}`);
      if (typeof t.bugsOpen === 'number') parts.push(`${t.bugsOpen} bug mở`);
      const note = t.note?.trim() ? ` ${t.note.trim().replace(/\s*\n\s*/g, '; ')}` : '';
      // Bỏ dấu câu cuối tên đầu việc để không thành 'lock.:'.
      lines.push(`- ${t.title.replace(/[.;:,\s]+$/, '')}: ${parts.join(' · ')}.${note} (${dmOf(t.date)})`);
    }
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

/** Phần nghỉ của 1 ngày: cả ngày / buổi sáng / buổi chiều. */
export type LeavePortion = 'full' | 'am' | 'pm';

/** Mốc chia buổi sáng/chiều (phút từ 0h) — 12:00. */
export const LEAVE_NOON_MIN = 12 * 60;

export const LEAVE_DAY_OPTIONS = [0.5, 1, 1.5, 2, 2.5, 3];

export function leaveLabel(p: LeavePortion): string {
  return p === 'full' ? 'cả ngày' : p === 'am' ? 'buổi sáng' : 'buổi chiều';
}

/** Expand các đợt nghỉ thành map ngày → phần nghỉ (theo ngày lịch, kể cả T7/CN).
 *  Cùng ngày dính cả sáng lẫn chiều (2 đợt khác nhau) → gộp thành 'full'. */
export function leavePortionsOf(leaves: KpiLeave[]): Map<string, LeavePortion> {
  const map = new Map<string, LeavePortion>();
  const put = (date: string, p: LeavePortion) => {
    const cur = map.get(date);
    map.set(date, !cur || cur === p ? p : 'full');
  };
  for (const l of leaves) {
    const fullDays = Math.floor(l.days);
    const hasHalf = l.days % 1 !== 0;
    let d = l.startDate;
    for (let i = 0; i < fullDays; i++) {
      put(d, 'full');
      d = addDays(d, 1);
    }
    if (hasHalf) put(d, l.half === 'pm' ? 'pm' : 'am');
  }
  return map;
}

/** Khoảng giờ [startMin, endMin) có đè lên thời gian nghỉ không.
 *  Nghỉ sáng chặn phần trước 12:00, nghỉ chiều chặn từ 12:00 trở đi. */
export function overlapsLeave(
  portion: LeavePortion,
  startMin: number,
  endMin: number,
): boolean {
  if (portion === 'full') return true;
  if (portion === 'am') return startMin < LEAVE_NOON_MIN;
  return endMin > LEAVE_NOON_MIN;
}

/** Bản ghi member của leader — users/{uid}/pm/members/{memberId}. */
export interface KpiMember {
  id: string;
  name: string;
  /** Token capability của link share (uuid — đổi được khi lộ). */
  token: string;
  active: boolean;
  /** App id các project được gán; rỗng/thiếu = chưa gán (member nhập project tự do). */
  projectIds?: string[];
  order: number;
  createdAt: string;
}

/** 1 mức điểm trong quy chế. */
export interface KpiRuleLevel {
  label: string;
  delta: number;
}
/** 1 giai đoạn trong quy chế — users/{uid}/pm/meta/kpiRules: KpiRuleGroup[]. */
export interface KpiRuleGroup {
  key: string;
  label: string;
  levels: KpiRuleLevel[];
}

/** Điểm gốc mỗi tháng theo quy chế (tháng = 100 + Σ delta). */
export const KPI_MONTH_BASE = 100;

/** Quy chế mặc định — gốc từ file "TTPM Android KPI.xlsx", chỉnh lại 11/2026 cho bối cảnh
 *  dev dùng AI hỗ trợ code: bỏ các mức chấm theo giờ thực tế so với estimate (est do member
 *  tự điền, AI làm thời gian dao động mạnh → tỉ lệ đo độ may/độ trung thực khi log, không đo
 *  hiệu quả), chuyển sang chất lượng bàn giao + kiểm chứng. Giữ nguyên key/label 5 nhóm vì
 *  meta.categories của sheet lấy theo label (đổi tên làm dòng log cũ lệch nhóm). */
export const DEFAULT_KPI_RULES: KpiRuleGroup[] = [
  {
    key: 'research',
    label: 'Nghiên cứu',
    levels: [
      { label: 'Có kiểm chứng (demo chạy thật/đo số liệu), áp dụng được', delta: 1 },
      { label: 'Đạt yêu cầu (nguồn + demo)', delta: 0 },
      { label: 'Chỉ chép kết quả AI, chưa kiểm chứng / có thông tin sai', delta: -0.5 },
      { label: 'Không dùng được', delta: -1 },
    ],
  },
  {
    key: 'dev',
    label: 'Phát triển',
    levels: [
      { label: 'Đề xuất tối ưu lớn/refactor thành công', delta: 2 },
      { label: 'Bàn giao sạch: QA pass lần đầu, kèm test/tài liệu', delta: 1 },
      { label: 'Đạt yêu cầu, đúng ngày đã cam kết', delta: 0 },
      { label: 'Trễ ngày cam kết mà không báo trước', delta: -0.5 },
      { label: 'Phải sửa lại sau review (lỗi logic, thiếu edge case, code AI chưa tự review)', delta: -0.5 },
      { label: 'Không chạy đúng / phải làm lại', delta: -1 },
    ],
  },
  {
    key: 'fixbug',
    label: 'Fix bugs',
    levels: [
      { label: 'Fix tận gốc, có test chặn tái phát', delta: 1 },
      { label: 'Fix đúng, commit đầy đủ', delta: 0 },
      { label: 'Bug bị reopen', delta: -0.5 },
      { label: 'Fix gây lỗi mới (regression)', delta: -1 },
    ],
  },
  {
    key: 'release',
    label: 'Release',
    levels: [
      { label: 'Vượt tiến độ ≥ 4 ngày', delta: 15 },
      { label: 'Vượt tiến độ ≥ 2 ngày', delta: 10 },
      { label: 'Đúng tiến độ', delta: 3 },
      { label: 'Chậm 1 ngày', delta: 0 },
      { label: 'Chậm ≥ 2 ngày', delta: -5 },
      { label: 'Chậm ≥ 4 ngày', delta: -10 },
    ],
  },
  {
    key: 'other',
    label: 'Khác',
    levels: [
      { label: 'Đóng góp tốt (report/log đầy đủ)', delta: 1 },
      { label: 'Chia sẻ cách dùng AI hiệu quả cho team', delta: 1 },
      { label: 'Bình thường', delta: 0 },
      { label: 'Không report', delta: -1 },
      { label: 'Code AI gây rủi ro bảo mật/bản quyền', delta: -2 },
    ],
  },
];

// ---------- Pure helpers (không side-effect) ----------

/** 'HH:MM' → số phút từ 0h; null nếu không parse được. */
export function parseHm(s: string | undefined): number | null {
  if (!s) return null;
  const m = /^(\d{2}):(\d{2})$/.exec(s);
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
}

/** Giờ nghỉ trưa (phút từ 0h): 11:45 → 13:15 — task vắt qua sẽ bị trừ phần giao. */
export const LUNCH_START_MIN = 11 * 60 + 45;
export const LUNCH_END_MIN = 13 * 60 + 15;

/** Số phút của 1 dòng; null nếu thiếu giờ hoặc end < start (không hỗ trợ ca qua đêm).
 *  Tự trừ phần giao với giờ nghỉ trưa 11:45–13:15 (VD 08:00–15:00 = 7h − 1h30 = 5h30). */
export function durationMin(e: Pick<KpiEntry, 'start' | 'end'>): number | null {
  const a = parseHm(e.start);
  const b = parseHm(e.end);
  if (a === null || b === null || b < a) return null;
  const lunch = Math.max(
    0,
    Math.min(b, LUNCH_END_MIN) - Math.max(a, LUNCH_START_MIN),
  );
  return b - a - lunch;
}

/** Phút → ' 7h30' gọn (0 phút lẻ thì bỏ, VD '8h'). */
export function fmtHours(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m === 0 ? `${h}h` : `${h}h${String(m).padStart(2, '0')}`;
}

/** 'yyyy-mm-dd' → 'yyyy-mm' (key tháng). */
export function monthKeyOf(dateIso: string): string {
  return dateIso.slice(0, 7);
}

/** Format delta hiển thị: +1 / −0.2 / 0 (bỏ số 0 thừa). */
export function fmtDelta(d: number): string {
  const s = Number(d.toFixed(2)).toString();
  return d > 0 ? `+${s}` : s;
}

/** Nhóm entries theo ngày: Map(date → entries), ngày mới nhất trước, trong ngày theo start tăng dần. */
export function groupEntriesByDay(entries: KpiEntry[]): Map<string, KpiEntry[]> {
  const byDay = new Map<string, KpiEntry[]>();
  const sorted = [...entries].sort(
    (a, b) =>
      b.date.localeCompare(a.date) ||
      (parseHm(a.start) ?? 24 * 60) - (parseHm(b.start) ?? 24 * 60) ||
      a.createdAt.localeCompare(b.createdAt),
  );
  for (const e of sorted) {
    const list = byDay.get(e.date);
    if (list) list.push(e);
    else byDay.set(e.date, [e]);
  }
  return byDay;
}

export interface KpiTotal {
  minutes: number;
  delta: number;
  scoredCount: number;
}

/** Tổng giờ + tổng điểm của 1 danh sách dòng (bỏ qua dòng giờ lỗi khi cộng phút).
 *  Điểm hiệu dụng mỗi dòng: điểm leader chấm nếu có, fallback điểm TỰ CHẤM của member;
 *  `scoredCount` chỉ đếm dòng đã được leader chấm. */
export function totalOf(
  entries: KpiEntry[],
  scores: Record<string, KpiScore>,
): KpiTotal {
  let minutes = 0;
  let delta = 0;
  let scoredCount = 0;
  for (const e of entries) {
    const d = durationMin(e);
    if (d !== null) minutes += d;
    const s = scores[e.id];
    if (s) {
      delta += s.delta;
      scoredCount += 1;
    } else if (typeof e.selfDelta === 'number') {
      delta += e.selfDelta;
    }
  }
  // Tránh sai số float khi cộng nhiều 0.1/0.2.
  return { minutes, delta: Number(delta.toFixed(2)), scoredCount };
}

/** Lọc entries theo tháng 'yyyy-mm'. */
export function entriesOfMonth(entries: KpiEntry[], monthKey: string): KpiEntry[] {
  return entries.filter((e) => monthKeyOf(e.date) === monthKey);
}

// ---------- Tổng kết KPI tháng (bảng tổng hợp tất cả member) ----------

/** 1 dòng "đầu mục lớn" của member trong bảng tổng kết (nhóm theo project + category). */
export interface KpiSummaryRow {
  id: string;
  /** Giai đoạn (Phát triển/Fix bugs/…). */
  category?: string;
  /** Tên app/project. */
  app?: string;
  /** Mốc release/milestone các task trong đoạn thuộc về (auto từ entry.rel, sửa tay được). */
  milestone?: string;
  /** Text nhiều dòng theo marker '# heading' / '- item' (như cột Tasks của file Excel). */
  tasks?: string;
  /** ISO 'yyyy-mm-dd'. */
  start?: string;
  end?: string;
  /** Số ngày làm việc (auto = T2–T6 của RIÊNG các khoảng có log, sửa tay được). */
  days?: number;
  /** Các khoảng ngày có log khi đầu mục gộp nhiều đợt rời nhau —
   *  '12/08–14/08 · 18/08 · 25/08–28/08'. Chỉ 1 khoảng thì bỏ trống (Start/End đã đủ). */
  spans?: string;
  /** Tiến độ/Kết quả — leader điền tay. */
  progress?: string;
  /** Điểm ± của nhóm (auto = Σ điểm các dòng log, sửa tay được — lưu dạng text). */
  kpi?: string;
  /** Lý do cộng/trừ điểm — auto từ reason các dòng log có điểm ≠ 0 (mỗi dòng 1 lý do). */
  kpiNote?: string;
  order: number;
}

/** Khối 1 member trong bảng tổng kết. */
export interface KpiSummaryMember {
  memberId: string;
  /** Snapshot tên (member xóa sau này không vỡ bảng). */
  name: string;
  /** KPI tháng = 100 + Σ điểm (auto, sửa tay được). */
  kpiScore: number;
  /** Nghỉ phép riêng trong tháng (auto từ leaves, sửa tay được). */
  leaveNote?: string;
  rows: KpiSummaryRow[];
  order: number;
}

/** Bảng tổng kết KPI 1 tháng — shared/kpisum/{id} (owner ghi, ai có link đọc). */
export interface KpiSummaryMeta {
  ownerId: string;
  /** 'yyyy-mm'. */
  monthKey: string;
  /** Nghỉ lễ chung của tháng (điền tay, áp cho mọi member). */
  commonHolidays?: string;
  createdAt: string;
  updatedAt: string;
}

export interface KpiSummary {
  meta: KpiSummaryMeta;
  members: KpiSummaryMember[];
}

/** Index riêng tư — users/{uid}/pm/kpiSummaries/{monthKey}. */
export interface KpiSummaryIndexItem {
  id: string;
  updatedAt: string;
}

// ---------- Rà soát bug reopen ----------

/** Điểm trừ khi xác nhận bug reopen (mức "Bug bị reopen" nhóm Fix bugs của quy chế). */
export const REOPEN_DELTA = -0.2;

/** 1 ticket nghi reopen: cùng ticket log ≥2 lần trên ≥2 ngày khác nhau trong tháng. */
export interface ReopenSuspect {
  /** Key gom nhóm (estRef.taskId hoặc project + task text normalize). */
  key: string;
  task: string;
  project?: string;
  /** Các dòng của ticket, cũ → mới. */
  entries: KpiEntry[];
  /** Dòng MỚI NHẤT (lần reopen) — nơi fill −0.2 nếu leader xác nhận. */
  latest: KpiEntry;
}

/**
 * Quét ticket fix-bugs nghi bị reopen trong 1 tháng:
 * - Chỉ dòng có category chứa "fix"/"bug".
 * - Gom theo estRef.taskId (nếu có) hoặc project + task text (lowercase, gộp space).
 * - Nghi vấn = ≥2 dòng trên ≥2 NGÀY khác nhau (2 dòng cùng ngày = làm tiếp, không tính).
 * - "Chưa chốt": dòng mới nhất chưa có điểm leader và chưa bị bỏ qua (dismissed).
 */
export function findReopenSuspects(
  entries: KpiEntry[],
  scores: Record<string, KpiScore>,
  dismissed: Record<string, boolean>,
  monthKey: string,
): ReopenSuspect[] {
  const norm = (s?: string) => (s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  const groups = new Map<string, KpiEntry[]>();
  for (const e of entriesOfMonth(entries, monthKey)) {
    const cat = norm(e.category);
    if (!cat.includes('fix') && !cat.includes('bug')) continue;
    if (!norm(e.task) && !e.estRef) continue; // không có gì để nhận diện ticket
    const key = e.estRef?.taskId ?? `${norm(e.project)}|${norm(e.task)}`;
    const list = groups.get(key);
    if (list) list.push(e);
    else groups.set(key, [e]);
  }
  const out: ReopenSuspect[] = [];
  for (const [key, list] of groups) {
    if (list.length < 2) continue;
    if (new Set(list.map((e) => e.date)).size < 2) continue;
    const sorted = [...list].sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        (parseHm(a.start) ?? 0) - (parseHm(b.start) ?? 0) ||
        a.createdAt.localeCompare(b.createdAt),
    );
    const latest = sorted[sorted.length - 1];
    if (scores[latest.id] || dismissed[latest.id]) continue; // đã chốt / đã bỏ qua
    out.push({
      key,
      task: latest.task ?? sorted[0].task ?? '',
      project: latest.project,
      entries: sorted,
      latest,
    });
  }
  // Lần reopen mới nhất lên đầu.
  return out.sort((a, b) => b.latest.date.localeCompare(a.latest.date));
}
