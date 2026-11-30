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

/** Danh mục dự án của trang Manager (task.tohapp.com/mobile.php, đọc 30/11/2026). Ô Dự án
 *  trên trang đó chỉ nhận đúng các tên này — tên khác bị báo đỏ "Không có trong danh mục". */
export const MANAGER_PROJECTS = [
  'Android Applock',
  'Android Calc1',
  'Android Calc2',
  'Android Email',
  'Android Fingerprint',
  'Android ManyAI',
  'Android Music1',
  'Android Music2',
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
  { label: 'Note Diary', names: ['Note Diary'], mgr: MANAGER_OTHERS },
  { label: 'Android Sincos Calculator', names: ['Android SinCos Calculator'], mgr: 'Android Sincos' },
  { label: 'iOS Sincos Calculator', names: ['iOS SinCos Calculator'], mgr: 'iOS Sincos' },
  { label: 'iOS Weather365', names: ['iOS Weather365'], mgr: 'iOS Weather365' },
  { label: 'iOS ManyAI', names: ['iOS ManyAI'], mgr: 'iOS ManyAI' },
  { label: 'iOS VPN', names: ['iOS VPN'], mgr: 'iOS VPN' },
  {
    label: 'Web Sincos Calculator',
    names: ['FL CalcAI - Web', 'Web SinCos Calculator'],
    mgr: MANAGER_OTHERS,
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

  const out: { order: number; seq: number; cells: string[] }[] = [];
  let others = 0;
  (plan.projects ?? []).forEach((pr) => {
    for (const w of pr.workstreams ?? []) {
      const appId = appOfWs(pr, w, taskById);
      const ri = (appId !== undefined ? rowOfApp.get(appId) : undefined) ?? rowOfName.get(normName(pr.name));
      const name = ri !== undefined ? mgrNameOf(rows[ri]) : MANAGER_OTHERS;
      if (name === MANAGER_OTHERS) others++;
      const iso = wsMilestoneDate(plan, pr, w, tasks, apps, releaseKeys) || plan.weekEnd;
      const goal = mgrGoal(w, tasks, releaseKeys);
      out.push({
        // Others xuống cuối; trong cùng dòng khung giữ thứ tự plan.
        order: name === MANAGER_OTHERS ? Number.MAX_SAFE_INTEGER : (ri ?? 0),
        seq: out.length,
        cells: [name, mgrInfo(w), dmy(iso), goal],
      });
    }
  });
  if (out.length === 0) return null;
  out.sort((a, b) => a.order - b.order || a.seq - b.seq);
  const text = [MGR_HEADER, ...out.map((r) => r.cells)]
    .map((cells) => cells.map(mgrCell).join('\t'))
    .join('\n');
  return { text, count: out.length, others };
}
