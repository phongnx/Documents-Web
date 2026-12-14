// Khung app + "Copy cho trang Manager" (task.tohapp.com/mobile.php → Paste Excel / Sheets).
// Khung app (meta.dashboardRows, thiếu thì DEFAULT_ROWS) quyết định thứ tự dòng khi copy và tên
// dự án trên trang Manager của từng app. Chỉ đọc dữ liệu, không ghi gì vào plan / task.
// (Tab Manager + Export dashboard lên Docs đã bỏ 30/11/2026; tên file giữ nguyên.)
import {
  WORKSTREAM_STATE_META,
  type AppItem,
  type DashboardRow,
  type PlanProject,
  type PlanWorkstream,
  type TaskItem,
  type WeeklyPlan,
} from '../pmTypes';
import { parseItemLines } from './planItems';
import { msWithVersion } from './planExport';
import { FIRST_BUILD_LABEL, wsFirstBuild, wsMilestoneDate } from './planProgress';
import { normName } from './pmText';
import { fold } from './reportFormat';

/** Danh mục dự án của trang Manager (task.tohapp.com/mobile.php, đọc lại 02/12/2026: thêm
 *  Android Note Diary, Web Sincos). Ô Dự án trên trang đó chỉ nhận đúng các tên này — tên khác
 *  bị báo đỏ "Không có trong danh mục". */
export const MANAGER_PROJECTS = [
  'Android Applock',
  'Android Calc1',
  'Android Calc2',
  'Android Email',
  'Android Fingerprint',
  'Android ManyAI',
  'Android Music1',
  'Android Music2',
  'Android Note Diary',
  'Android Outlook',
  'Android Period',
  'Android QR',
  'Android Radar',
  'Android Sincos',
  'Android VPN',
  'Android WF1',
  'Android WF3',
  'iOS ManyAI',
  'iOS Sincos',
  'iOS VPN',
  'iOS Weather365',
  'Others',
  'Web Sincos',
] as const;
export const MANAGER_OTHERS = 'Others';

// Khung mặc định theo thứ tự Manager đưa: nhãn + các tên app có thể khớp (khớp tên app
// chính xác sau khi normName, lấy tên đầu tiên có app chưa archive) + tên dự án trên trang
// Manager (không có trong danh mục → Others).
const DEFAULT_ROWS: { label: string; names: string[]; mgr: string }[] = [
  { label: 'WF1', names: ['WF1'], mgr: 'Android WF1' },
  { label: 'WF3', names: ['WF3'], mgr: 'Android WF3' },
  { label: 'Radar', names: ['WF3_Radar', 'Radar'], mgr: 'Android Radar' },
  { label: 'Music 1', names: ['Music v1', 'Music1'], mgr: 'Android Music1' },
  { label: 'Music 2', names: ['Music v2', 'Music2'], mgr: 'Android Music2' },
  { label: 'Applock', names: ['AppLock2', 'AppLock'], mgr: 'Android Applock' },
  { label: 'Fingerprint', names: ['AppLock Fingerprint', 'Fingerprint'], mgr: 'Android Fingerprint' },
  { label: 'VPN', names: ['Android VPN', 'VPN'], mgr: 'Android VPN' },
  { label: 'Email', names: ['Email Client', 'Email'], mgr: 'Android Email' },
  { label: 'Outlook', names: ['Outlook, Hotmail', 'Outlook'], mgr: 'Android Outlook' },
  { label: 'Calc 1', names: ['Calc1'], mgr: 'Android Calc1' },
  { label: 'Calc 2', names: ['Calc2'], mgr: 'Android Calc2' },
  { label: 'QRCode', names: ['QRCode'], mgr: 'Android QR' },
  { label: 'Period', names: ['Period Tracker', 'Period'], mgr: 'Android Period' },
  { label: 'ManyAI', names: ['Android ManyAI', 'ManyAI'], mgr: 'Android ManyAI' },
  { label: 'Note Diary', names: ['Note Diary'], mgr: 'Android Note Diary' },
  { label: 'Android Sincos Calculator', names: ['Android SinCos Calculator'], mgr: 'Android Sincos' },
  { label: 'iOS Sincos Calculator', names: ['iOS SinCos Calculator'], mgr: 'iOS Sincos' },
  { label: 'iOS Weather365', names: ['iOS Weather365'], mgr: 'iOS Weather365' },
  { label: 'iOS ManyAI', names: ['iOS ManyAI'], mgr: 'iOS ManyAI' },
  { label: 'iOS VPN', names: ['iOS VPN'], mgr: 'iOS VPN' },
  {
    label: 'Web Sincos Calculator',
    names: ['FL CalcAI - Web', 'Web SinCos Calculator'],
    mgr: 'Web Sincos',
  },
];

/** Khung mặc định đã gán app theo tên (app archive không được gán). */
export function defaultDashboardRows(apps: AppItem[]): DashboardRow[] {
  const live = apps.filter((a) => !a.archived);
  return DEFAULT_ROWS.map(({ label, names, mgr }) => {
    const hit = names
      .map((n) => live.find((a) => normName(a.name) === normName(n)))
      .find((a): a is AppItem => !!a);
    return { label, appIds: hit ? [hit.id] : [], mgrName: mgr };
  });
}

/** Tên dự án trên trang Manager của 1 dòng khung: đã chọn (và còn trong danh mục) → dùng;
 *  chưa chọn → mặc định theo nhãn dòng (khung đã lưu trước khi có trường này); còn lại Others. */
export function mgrNameOf(row: DashboardRow): string {
  const set = new Set<string>(MANAGER_PROJECTS);
  if (row.mgrName && set.has(row.mgrName)) return row.mgrName;
  const def = DEFAULT_ROWS.find((d) => normName(d.label) === normName(row.label));
  return def?.mgr ?? MANAGER_OTHERS;
}

/** Khung đang dùng: đã cấu hình trong meta thì lấy, chưa thì khung mặc định. */
export function resolveDashboardRows(
  saved: DashboardRow[] | undefined,
  apps: AppItem[],
): DashboardRow[] {
  return saved && saved.length ? saved : defaultDashboardRows(apps);
}

/** App của 1 nhánh: task nguồn đầu tiên có app, không có thì app của dự án. */
function appOfWs(
  pr: PlanProject,
  w: PlanWorkstream,
  taskById: Map<string, TaskItem>,
): string | undefined {
  for (const id of w.sourceTaskIds ?? []) {
    const a = taskById.get(id)?.appId;
    if (a) return a;
  }
  return pr.appId || undefined;
}

// ---------- Copy cho trang Manager (Paste Excel / Sheets) ----------

/** Dòng tiêu đề — trang Manager nhận dán có hoặc không có dòng này. */
const MGR_HEADER = ['Dự án/Sản phẩm', 'Thông tin tasks', 'Ngày dự kiến Done/Release', 'Mục tiêu tasks tuần này'];

// 1 ô kiểu Excel: tab → dấu cách (tab là dấu phân cột); ô nhiều dòng bọc ngoặc kép (đã thử trên
// trang Manager 30/11/2026: nhận đúng ô nhiều dòng). Ngoặc kép trong nội dung đổi thành nháy đơn
// để không phụ thuộc cách trang xử lý "" lồng nhau.
function mgrCell(s: string): string {
  const v = (s ?? '').replace(/\r/g, '').replace(/\t/g, ' ').replace(/"/g, "'").trim();
  return v.includes('\n') ? `"${v}"` : v;
}

// Thông tin tasks: '# tên nhánh' + đầu việc giữ cấp bậc marker dạng text (cùng hệ planItems).
function mgrInfo(w: PlanWorkstream): string {
  const title = (w.title ?? '').trim();
  const lines = [title ? `# ${title}` : ''];
  for (const n of parseItemLines(w.items ?? [])) {
    if (n.kind === 'head') lines.push(/:$/.test(n.text) ? n.text : `${n.text}:`);
    else if (n.kind === 'bullet') lines.push(`- ${n.text}`);
    else if (n.kind === 'sub') lines.push(`  + ${n.text}`);
    else if (n.kind === 'arrow') lines.push(`-> ${n.text}`);
    else lines.push(`  ${n.text}`);
  }
  return lines.filter(Boolean).join('\n');
}

/** Mục tiêu mặc định của mốc Test/Fix (cùng chữ taskToWorkstream gắn cho milestone test). */
const MGR_TEST_GOAL = 'Build test & fix bugs';

// Mục tiêu tuần (chốt 30/11/2026): CHỈ mô tả ngắn của mốc, không ghi thời gian (thời gian đã ở
// cột Ngày dự kiến).
// - Có milestone → chữ milestone kèm version, giữ nguyên chữ đang lưu ("Build release v1.78",
//   "Build test & fix bugs").
// - Không milestone: Loại Release → "Build release <version task nguồn>"; Test/Fix →
//   "Build test & fix bugs"; nhánh task mới chưa Testing → "Build bản đầu tiên" (wsFirstBuild,
//   ngày ở cột Ngày dự kiến = Ngày kết thúc); loại khác theo trạng thái nhánh:
//   Testing → "Build test & fix bugs", Đang làm → "Development", Chưa làm → "Chưa bắt đầu",
//   Đã xong → "Hoàn thành", Pending → "Pending".
function mgrGoal(w: PlanWorkstream, tasks: TaskItem[], releaseKeys: Set<string>): string {
  if (w.milestone) {
    const ms = msWithVersion(w, tasks).trim();
    if (ms) return ms;
  }
  if (w.category === 'release') return `Build release ${msWithVersion(w, tasks)}`.trim();
  if (w.category === 'test') return MGR_TEST_GOAL;
  if (wsFirstBuild(w, tasks, releaseKeys)) return FIRST_BUILD_LABEL;
  switch (w.state ?? 'todo') {
    case 'testing':
      return MGR_TEST_GOAL;
    case 'doing':
      return 'Development';
    case 'done':
      return 'Hoàn thành';
    case 'blocked':
      return WORKSTREAM_STATE_META.blocked.label;
    default:
      return 'Chưa bắt đầu';
  }
}

/** 'yyyy-mm-dd' → 'dd/mm/yyyy' (định dạng ô ngày trang Manager nhận). */
function dmy(iso: string): string {
  const [y, m, d] = (iso || '').split('-');
  return y && m && d ? `${d}/${m}/${y}` : iso || '';
}

export interface ManagerPaste {
  /** Nội dung dán (TSV, có dòng tiêu đề). */
  text: string;
  /** Số dòng task (không tính tiêu đề). */
  count: number;
  /** Số dòng phải dồn về "Others" (app ngoài khung / dòng khung không có trong danh mục). */
  others: number;
}

/** Plan tuần → nội dung dán vào nút "Paste Excel / Sheets" của trang Manager: mỗi nhánh 1 dòng,
 *  4 cột Dự án · Thông tin tasks · Ngày dự kiến (dd/mm/yyyy) · Mục tiêu. Xếp theo thứ tự khung
 *  app, Others cuối. Plan chưa có nhánh → null. Chỉ đọc, không ghi gì. */
export function buildManagerPasteText(input: {
  plan: WeeklyPlan;
  tasks: TaskItem[];
  apps: AppItem[];
  rows: DashboardRow[];
  releaseKeys: Set<string>;
}): ManagerPaste | null {
  const { plan, tasks, apps, rows, releaseKeys } = input;
  const out = mgrPlanWorkstreams({ plan, tasks, apps, rows }).map((x) => mgrRowCells(plan, x, tasks, apps, releaseKeys));
  if (out.length === 0) return null;
  const others = out.filter((cells) => cells[0] === MANAGER_OTHERS).length;
  const text = [MGR_HEADER, ...out].map((cells) => cells.map(mgrCell).join('\t')).join('\n');
  return { text, count: out.length, others };
}

// 4 ô của 1 nhánh: Dự án · Thông tin tasks · Ngày dự kiến (dd/mm/yyyy) · Mục tiêu.
function mgrRowCells(
  plan: WeeklyPlan,
  { pr, w, mgrName }: { pr: PlanProject; w: PlanWorkstream; mgrName: string },
  tasks: TaskItem[],
  apps: AppItem[],
  releaseKeys: Set<string>,
): string[] {
  const iso = wsMilestoneDate(plan, pr, w, tasks, apps, releaseKeys) || plan.weekEnd;
  return [mgrName, mgrInfo(w), dmy(iso), mgrGoal(w, tasks, releaseKeys)];
}

/** 1 nhánh → 1 dòng dán vào "Paste Excel / Sheets" của trang Manager (cùng định dạng bản copy
 *  cả plan, KHÔNG có dòng tiêu đề). `w` là đúng object nhánh trong plan. Không tìm thấy → null. */
export function buildManagerWsText(input: {
  plan: WeeklyPlan;
  w: PlanWorkstream;
  tasks: TaskItem[];
  apps: AppItem[];
  rows: DashboardRow[];
  releaseKeys: Set<string>;
}): { text: string; others: boolean } | null {
  const { plan, w, tasks, apps, rows, releaseKeys } = input;
  const x = mgrPlanWorkstreams({ plan, tasks, apps, rows }).find((it) => it.w === w);
  if (!x) return null;
  const cells = mgrRowCells(plan, x, tasks, apps, releaseKeys);
  return { text: cells.map(mgrCell).join('\t'), others: x.mgrName === MANAGER_OTHERS };
}

export interface MgrPlanWs {
  pi: number;
  wi: number;
  pr: PlanProject;
  w: PlanWorkstream;
  /** Tên dự án trên trang Manager (theo Khung app; ngoài khung → Others). */
  mgrName: string;
}

/** Các nhánh của plan theo đúng thứ tự dòng khi Copy cho trang Manager (thứ tự Khung app, Others
 *  cuối, cùng dòng khung giữ thứ tự plan) kèm tên dự án Manager. Dùng chung cho copy plan và ghép
 *  TaskID — thứ tự này cũng là thứ tự trang Manager cấp TaskID khi dán plan. */
export function mgrPlanWorkstreams(input: {
  plan: WeeklyPlan;
  tasks: TaskItem[];
  apps: AppItem[];
  rows: DashboardRow[];
}): MgrPlanWs[] {
  const { plan, tasks, apps, rows } = input;
  const appById = new Map(apps.map((a) => [a.id, a]));
  const taskById = new Map(tasks.map((t) => [t.id, t]));
  // Dòng khung của app (app trùng nhiều dòng → dòng đầu) và theo tên (nhãn + tên app) cho dự án nhập tay.
  const rowOfApp = new Map<string, number>();
  const rowOfName = new Map<string, number>();
  rows.forEach((r, i) => {
    for (const id of r.appIds ?? []) if (!rowOfApp.has(id)) rowOfApp.set(id, i);
    const names = [r.label, ...(r.appIds ?? []).map((id) => appById.get(id)?.name ?? '')];
    for (const n of names) {
      const k = normName(n);
      if (k && !rowOfName.has(k)) rowOfName.set(k, i);
    }
  });

  const out: (MgrPlanWs & { order: number; seq: number })[] = [];
  (plan.projects ?? []).forEach((pr, pi) => {
    (pr.workstreams ?? []).forEach((w, wi) => {
      const appId = appOfWs(pr, w, taskById);
      const ri = (appId !== undefined ? rowOfApp.get(appId) : undefined) ?? rowOfName.get(normName(pr.name));
      const mgrName = ri !== undefined ? mgrNameOf(rows[ri]) : MANAGER_OTHERS;
      out.push({
        pi,
        wi,
        pr,
        w,
        mgrName,
        // Others xuống cuối; trong cùng dòng khung giữ thứ tự plan.
        order: mgrName === MANAGER_OTHERS ? Number.MAX_SAFE_INTEGER : (ri ?? 0),
        seq: out.length,
      });
    });
  });
  out.sort((a, b) => a.order - b.order || a.seq - b.seq);
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  return out.map(({ order, seq, ...rest }) => rest);
}

// ---------- TaskID trang Manager (Import báo cáo ngày) ----------

/** TaskID trang Manager: '<team>-<yyyymmdd>-<số>' (VD 'mobile-20261130-009'). */
export const MGR_TASKID_RE = /^[a-z0-9-]+-\d{8}-\d+$/i;

export interface MgrTemplateTask {
  /** Tên dự án trên trang Manager. */
  project: string;
  id: string;
}

// Nhãn 'Dự án/Sản phẩm' → 'duansanpham' (bỏ dấu, chữ thường, chỉ giữ chữ/số).
const labelKey = (s: string) => fold(s).replace(/[^a-z0-9]+/g, '');

// Bỏ ngoặc kép bọc ô kiểu Excel.
const unquote = (s: string) => s.trim().replace(/^"([\s\S]*)"$/, '$1').replace(/""/g, '"').trim();

/** Đọc nội dung nút "Copy mẫu" của Import báo cáo ngày (cả dạng Excel 5 cột lẫn dạng Text
 *  "Dự án/Sản phẩm: … / TaskID: …"). TaskID trùng chỉ lấy lần đầu. */
export function parseMgrTemplate(input: string): MgrTemplateTask[] {
  const out: MgrTemplateTask[] = [];
  const seen = new Set<string>();
  const push = (project: string, id: string) => {
    const k = id.toLowerCase();
    if (!MGR_TASKID_RE.test(id) || seen.has(k)) return;
    seen.add(k);
    out.push({ project: project.trim(), id });
  };
  let lastProject = '';
  for (const line of (input ?? '').replace(/^﻿/, '').replace(/\r/g, '').split('\n')) {
    if (line.includes('\t')) {
      // Dạng Excel: tìm ô là TaskID; dự án = ô ngay trước (mẫu mới) hoặc ô ngay sau (mẫu cũ).
      const cells = line.split('\t').map(unquote);
      const i = cells.findIndex((c) => MGR_TASKID_RE.test(c));
      if (i < 0) continue;
      const project = i > 0 ? cells[i - 1] : (cells[i + 1] ?? '');
      push(MGR_TASKID_RE.test(project) ? '' : project, cells[i]);
      continue;
    }
    // Dạng Text: 'Dự án/Sản phẩm: X' rồi 'TaskID: Y'. Nhãn so sau khi bỏ dấu (normName bỏ mất
    // chữ có dấu nên không dùng được ở đây).
    const m = line.match(/^\s*([^:]+):\s*(.*)$/);
    if (!m) continue;
    const label = labelKey(m[1]);
    const value = m[2].trim();
    if (['duansanpham', 'duansp', 'duan', 'sanpham', 'project'].includes(label)) lastProject = value;
    else if (['taskid', 'id'].includes(label)) push(lastProject, value);
  }
  return out;
}

/** Thứ Hai của tuần trong TaskID ('mobile-20261130-009' → '2026-11-30'); '' nếu không đọc được. */
export function mgrTaskWeek(id: string): string {
  const m = id.match(/-(\d{4})(\d{2})(\d{2})-\d+$/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
}

const taskSeq = (id: string) => Number(id.match(/-(\d+)$/)?.[1] ?? 0);

/** Tiền tố team của TaskID ('mobile' trong 'mobile-20261130-009') — lấy theo TaskID đã có,
 *  chưa có thì 'mobile'. */
export function mgrTaskIdPrefix(ids: string[]): string {
  for (const id of ids) {
    const m = id.match(/^(.+)-\d{8}-\d+$/);
    if (m) return m[1];
  }
  return 'mobile';
}

/** Chuẩn hoá TaskID gõ tay: rỗng → bỏ ghép; chỉ số ('9', '009') → '<prefix>-<thứ 2 tuần>-009';
 *  còn lại phải đúng dạng TaskID và thuộc đúng tuần của plan. `error` có giá trị = không lưu được. */
export function normalizeMgrTaskId(
  raw: string,
  weekStart: string,
  prefix: string,
): { id: string; error?: string } {
  const s = raw.trim();
  if (!s) return { id: '' };
  if (/^\d{1,4}$/.test(s))
    return { id: `${prefix}-${weekStart.replace(/-/g, '')}-${s.padStart(3, '0')}` };
  if (!MGR_TASKID_RE.test(s))
    return { id: s, error: 'Sai định dạng: nhập số (VD 9) hoặc TaskID đầy đủ' };
  const wk = mgrTaskWeek(s);
  if (wk !== weekStart) return { id: s, error: `TaskID của tuần ${wk.slice(8)}/${wk.slice(5, 7)}, không phải tuần plan` };
  return { id: s };
}

/** Gợi ý TaskID cho từng nhánh (khoá 'pi:wi'): nhánh đã ghép TaskID còn trong mẫu thì giữ; còn
 *  lại ghép theo tên dự án Manager, nhiều task cùng dự án thì lần lượt theo thứ tự nhánh ↔ số
 *  TaskID tăng dần (thứ tự trang Manager cấp khi dán plan). Nhánh không còn TaskID nào → ''. */
export function autoAssignMgrTaskIds(
  list: MgrPlanWs[],
  template: MgrTemplateTask[],
): Map<string, string> {
  const out = new Map<string, string>();
  const known = new Set(template.map((t) => t.id));
  const used = new Set<string>();
  for (const x of list) {
    const id = x.w.mgrTaskId;
    if (id && known.has(id) && !used.has(id)) {
      out.set(`${x.pi}:${x.wi}`, id);
      used.add(id);
    }
  }
  const pool = new Map<string, string[]>();
  for (const t of [...template].sort((a, b) => taskSeq(a.id) - taskSeq(b.id))) {
    if (used.has(t.id)) continue;
    const k = normName(t.project);
    if (!pool.has(k)) pool.set(k, []);
    pool.get(k)!.push(t.id);
  }
  for (const x of list) {
    const key = `${x.pi}:${x.wi}`;
    if (out.has(key)) continue;
    out.set(key, pool.get(normName(x.mgrName))?.shift() ?? '');
  }
  return out;
}

/** Dòng tiêu đề Import báo cáo ngày (mẫu 5 cột của trang Manager). */
const MGR_REPORT_HEADER = ['Dự án/Sản phẩm', 'TaskID', 'Tiến độ', 'Đầu việc', 'Vướng mắc'];
/** Giới hạn mỗi ô Đầu việc / Vướng mắc của trang Manager. */
export const MGR_REPORT_MAX = 2500;

export interface MgrReportRow {
  project: string;
  id: string;
  pct: number;
  result: string;
  blocker: string;
}

/** Nội dung dán vào Import báo cáo ngày (định dạng Excel / Google Sheets), có dòng tiêu đề. */
export function buildManagerReportText(rows: MgrReportRow[]): string {
  return [
    MGR_REPORT_HEADER,
    ...rows.map((r) => [r.project, r.id, String(r.pct), r.result, r.blocker]),
  ]
    .map((cells) => cells.map(mgrCell).join('\t'))
    .join('\n');
}
