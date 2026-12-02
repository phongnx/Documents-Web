import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ref, onValue, set, update, get } from 'firebase/database';
import { v4 as uuidv4 } from 'uuid';
import { db } from '../lib/firebase';
import { useAuth } from '../auth/useAuth';
import { computeSplit, keyOfTask } from '../lib/flavorSplit';
import {
  DEFAULT_KPI_RULES,
  taskSnapOf,
  type KpiMember,
  type KpiRelease,
  type KpiReleaseTask,
  type KpiRuleGroup,
  type KpiSheetMeta,
  type KpiTaskSnap,
  type KpiSummary,
  type KpiSummaryIndexItem,
  type KpiSummaryMember,
  type KpiSummaryMeta,
} from '../kpiTypes';
import {
  aggregateKpiSummaryMembers,
  normalizeSummaryMembers,
} from '../lib/kpiSummary';
import {
  DEFAULT_MILESTONE_TYPES,
  DEFAULT_PLAN_CATEGORIES,
  DEFAULT_STATUSES,
  DEFAULT_TASK_TYPES,
  DONE_STATUS,
  isPresetMilestoneType,
  msKeyFromLabel,
  releaseKeysOf,
  sortTimeline,
  taskStatusToWsState,
  WORKSTREAM_STATE_META,
  type AppItem,
  type DailyReport,
  type DashboardRow,
  type PmImportPayload,
  type PmMeta,
  type TaskItem,
  type WeeklyPlan,
  type WorkstreamState,
} from '../pmTypes';
import {
  type EstimateMeta,
  type EstIndexItem,
  type EstParticipant,
  type EstState,
} from '../estTypes';
import { isoLocal, weekdayVN } from '../lib/pmDates';
import { normName } from '../lib/pmText';
import { cleanProgress } from '../lib/reportFormat';
import { dedupTimeline, timelineRowHasVersion, tokensOf } from '../lib/planProgress';
import { taskLines } from '../lib/planAutofill';

// Danh sách task thuộc 1 mốc release (snapshot cho dialog chi tiết ở trang member):
// task cùng app + cùng version với task nguồn (gồm cả task đã done — để member thấy
// tiến độ tổng thể); mốc không có version → chỉ có task nguồn. Cap 15 task/mốc,
// 40 dòng mô tả/task để payload snapshot gọn.
// Cap dòng đặt ở 40 vì đo data thật: task dài nhất 27 dòng, p99 = 19 → thực tế không
// cắt dòng nào, cap chỉ còn là trần chặn payload phình (member tải meta mỗi lần mở
// trang share). Cap cũ là 10 → cắt oan ~5% task, member không có cách nào xem tiếp
// (họ chỉ đọc được snapshot này, không đọc được task gốc của leader).
const REL_TASK_CAP = 15;
const REL_ITEM_CAP = 40;
function releaseTasksOf(source: TaskItem, tasks: TaskItem[]): KpiReleaseTask[] {
  const matched = source.version
    ? tasks
        .filter(
          (t) =>
            t.appId === source.appId &&
            !!t.version &&
            normName(t.version) === normName(source.version!),
        )
        .sort((a, b) => a.order - b.order)
    : [source];
  const out: KpiReleaseTask[] = matched.slice(0, REL_TASK_CAP).map((t) => {
    const lines = t.description?.trim() ? taskLines(t) : [];
    // Marker phải nói rõ còn bao nhiêu dòng: dấu '…' trơ trọi khiến member tưởng
    // trang bị lỗi hiển thị chứ không phải nội dung bị cắt có chủ đích.
    const items =
      lines.length > REL_ITEM_CAP
        ? [
            ...lines.slice(0, REL_ITEM_CAP),
            `… còn ${lines.length - REL_ITEM_CAP} dòng nữa (hỏi leader để xem đầy đủ)`,
          ]
        : lines;
    return {
      title: t.title,
      status: t.status,
      ...(t.type ? { type: t.type } : {}),
      ...(items.length ? { items } : {}),
    };
  });
  // Bị cắt bớt → thêm dòng đánh dấu (dialog ẩn badge khi status rỗng).
  if (matched.length > REL_TASK_CAP)
    out.push({ title: `… còn ${matched.length - REL_TASK_CAP} task khác`, status: '' });
  return out;
}

// Mốc release SẮP TỚI của các app được gán cho member KPI: task có planDate từ hôm
// nay trở đi, chưa done, thuộc app được gán; sort ngày tăng dần, cap 10 mốc.
function upcomingReleases(assigned: AppItem[], tasks: TaskItem[]): KpiRelease[] {
  const today = isoLocal(new Date());
  return tasks
    .filter(
      (t) =>
        !!t.appId &&
        !!t.planDate &&
        t.planDate >= today &&
        t.status !== DONE_STATUS &&
        assigned.some((a) => a.id === t.appId),
    )
    .sort((a, b) => a.planDate!.localeCompare(b.planDate!))
    .slice(0, 10)
    .map((t) => {
      const relTasks = releaseTasksOf(t, tasks);
      return {
        app: assigned.find((a) => a.id === t.appId)!.name,
        ...(t.version ? { version: t.version } : {}),
        date: t.planDate!,
        ...(relTasks.length ? { tasks: relTasks } : {}),
      };
    });
}

// Snapshot TOÀN BỘ task của các app được gán (kể cả đã xong — trang Estimate của member
// lọc mặc định "chưa xong" nhưng vẫn xem lại được task cũ). Trả null khi rỗng để RTDB
// xóa node. Đo data thật: 2–23 KB/member (leader gán đủ 24 app thì ~69 KB).
function memberTaskSnaps(
  assigned: AppItem[],
  tasks: TaskItem[],
): Record<string, KpiTaskSnap> | null {
  const out: Record<string, KpiTaskSnap> = {};
  for (const t of tasks) {
    const app = t.appId ? assigned.find((a) => a.id === t.appId) : undefined;
    if (app) out[t.id] = taskSnapOf(t, app.name);
  }
  return Object.keys(out).length ? out : null;
}

// Thay version cũ bằng version mới trong 1 chuỗi (không phân biệt hoa thường);
// không thấy version cũ → thay token vX.Y đầu tiên; không có token nào → nối cuối.
function replaceVersion(text: string, oldV: string, newV: string): string {
  if (!newV) return text;
  if (oldV) {
    const i = text.toLowerCase().indexOf(oldV.toLowerCase());
    if (i >= 0) return text.slice(0, i) + newV + text.slice(i + oldV.length);
  }
  const m = text.match(/v[0-9][\w.]*/i);
  if (m && m.index !== undefined)
    return text.slice(0, m.index) + newV + text.slice(m.index + m[0].length);
  return `${text} ${newV}`.trim();
}

// Meta mặc định (dùng chung cho init state, reset khi đăng xuất, fallback import).
function defaultMeta(): PmMeta {
  return {
    taskTypes: DEFAULT_TASK_TYPES,
    statuses: DEFAULT_STATUSES,
    milestoneTypes: DEFAULT_MILESTONE_TYPES,
    planCategories: DEFAULT_PLAN_CATEGORIES,
    kpiRules: DEFAULT_KPI_RULES,
  };
}

// Chuẩn hóa task: chỉ giữ field optional khi có giá trị (loại undefined trước khi set/ghi RTDB).
function normalizeTask(t: TaskItem): TaskItem {
  return {
    id: t.id,
    title: t.title ?? '',
    type: t.type,
    status: t.status,
    order: t.order,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    ...(t.appId ? { appId: t.appId } : {}),
    ...(t.version ? { version: t.version } : {}),
    ...(t.description ? { description: t.description } : {}),
    ...(t.startDate ? { startDate: t.startDate } : {}),
    ...(t.endDate ? { endDate: t.endDate } : {}),
    ...(t.planDate ? { planDate: t.planDate } : {}),
    ...(t.milestone ? { milestone: t.milestone } : {}),
    ...(t.assignee ? { assignee: t.assignee } : {}),
    ...(t.flavor ? { flavor: t.flavor } : {}),
  };
}

// Các trường cho phép sửa/tạo task (bỏ id/order/createdAt/updatedAt do context quản lý).
type TaskInput = Partial<
  Omit<TaskItem, 'id' | 'order' | 'createdAt' | 'updatedAt'>
> & { title: string };
type TaskUpdates = Partial<Omit<TaskItem, 'id' | 'createdAt'>>;

// Trường được phép truyền khi tạo plan (id/order/createdAt/updatedAt do context điền).
type PlanInput = Omit<WeeklyPlan, 'id' | 'order' | 'createdAt' | 'updatedAt'>;

// Trường được phép truyền khi tạo báo cáo ngày.
type ReportInput = Omit<DailyReport, 'id' | 'order' | 'createdAt' | 'updatedAt'>;

interface PmState {
  apps: AppItem[];
  tasks: TaskItem[];
  meta: PmMeta;
  plans: WeeklyPlan[];
  loading: boolean;
  addApp: (name?: string, platform?: string) => AppItem | null;
  updateApp: (id: string, updates: Partial<Omit<AppItem, 'id'>>) => void;
  /** Xóa app + tất cả task thuộc app đó. */
  deleteApp: (id: string) => void;
  /** Tách app thành nhiều app theo `flavor`. Trả list flavor đã tách. */
  splitAppByFlavor: (id: string) => string[];
  /** Bỏ group cho các app (đưa về app độc lập theo platform). */
  ungroupApps: (ids: string[]) => void;
  addTask: (data: TaskInput) => TaskItem | null;
  updateTask: (id: string, updates: TaskUpdates) => void;
  deleteTask: (id: string) => void;
  deleteTasks: (ids: string[]) => void;
  /** Gán nhiều task vào 1 app (appId rỗng = bỏ gán). */
  assignTasksToApp: (taskIds: string[], appId: string) => void;
  addTaskType: (name: string) => void;
  /** Đổi tên loại task + cascade các task đang dùng. */
  updateTaskType: (oldName: string, newName: string) => void;
  /** Xóa loại task; trả về số task đang dùng (>0 = bị chặn, chưa xóa). */
  deleteTaskType: (name: string) => number;
  addMilestoneType: (label: string, isRelease: boolean) => void;
  updateMilestoneType: (
    key: string,
    patch: { label?: string; isRelease?: boolean },
  ) => void;
  deleteMilestoneType: (key: string) => void;
  addPlanCategory: (name: string) => void;
  /** Đổi tên loại nhánh (chỉ loại tự thêm) + cascade category trong mọi plan. */
  updatePlanCategory: (oldName: string, newName: string) => void;
  deletePlanCategory: (name: string) => void;
  /** Ghi đè toàn bộ users/{uid}/pm bằng payload (dùng cho import). */
  importData: (payload: PmImportPayload) => Promise<void>;
  addPlan: (data: PlanInput) => WeeklyPlan | null;
  /** Ghi đè toàn bộ plan (trình sửa lưu cả object). */
  updatePlan: (id: string, data: PlanInput) => Promise<void>;
  deletePlan: (id: string) => Promise<void>;
  /** Cập nhật trạng thái/tiến độ nhiều nhánh trong 1 plan (ghi 1 lần). */
  setWorkstreamProgress: (
    planId: string,
    updates: { pi: number; wi: number; state?: WorkstreamState; progress?: number }[],
  ) => void;
  /** Ghi TaskID trang Manager cho các nhánh (null = bỏ ghép). `title` để chặn ghi nhầm nhánh khi
   *  plan vừa đổi thứ tự / xoá nhánh lúc dialog đang mở. Trả số nhánh đã ghi. */
  setWorkstreamMgrTaskIds: (
    planId: string,
    updates: { pi: number; wi: number; title: string; mgrTaskId: string | null }[],
  ) => Promise<number>;
  reports: DailyReport[];
  addReport: (data: ReportInput) => DailyReport | null;
  /** Ghi đè toàn bộ báo cáo ngày (trình sửa lưu cả object). Promise reject khi ghi lỗi. */
  updateReport: (id: string, data: ReportInput) => Promise<void>;
  deleteReport: (id: string) => Promise<void>;
  // ---------- KPI member log ----------
  members: KpiMember[];
  /** Tạo member + sheet KPI tại shared/kpi/{token} (1 lần ghi nguyên tử). */
  addMember: (name: string) => KpiMember | null;
  /** Sửa member (đổi tên thì đồng bộ memberName sang sheet). */
  updateMember: (id: string, patch: Partial<Omit<KpiMember, 'id' | 'token'>>) => void;
  /** Xóa member + TOÀN BỘ sheet KPI của member đó. */
  deleteMember: (id: string) => void;
  /** Đổi link (token mới): chuyển dữ liệu sheet sang node mới, link cũ chết ngay. */
  rotateMemberToken: (id: string) => Promise<void>;
  /** Khóa/mở sheet (member nghỉ/lộ link): chặn member ghi, giữ log để đọc. */
  setMemberLocked: (id: string, locked: boolean) => void;
  /** Gán list project (app id) cho member — member chỉ chọn được các project này khi log. */
  setMemberProjects: (id: string, projectIds: string[]) => void;
  /** Ghi đè quy chế chấm điểm KPI. */
  updateKpiRules: (rules: KpiRuleGroup[]) => void;
  /** Ghi đè Khung app (Copy cho trang Manager); null = xoá, quay về khung mặc định. */
  updateDashboardRows: (rows: DashboardRow[] | null) => void;
  /** Đồng bộ snapshot categories/projectNames/memberName sang sheet của member. */
  syncKpiSheetMeta: (memberId: string) => void;
  /** Đồng bộ snapshot cho TẤT CẢ member trong 1 lần ghi; trả về số member đã ghi. */
  syncAllKpiSheetMeta: () => Promise<number>;
  // ---------- Break task & Estimate ----------
  estimates: EstIndexItem[];
  /** Tạo bảng estimate (state draft) + sync mục Estimate sang sheet KPI của participants; trả estId. */
  addEstimate: (data: EstMetaInput) => string | null;
  /** Tạo nhiều bảng trong 1 lần ghi nguyên tử — trả id theo thứ tự input (null = bỏ qua). */
  addEstimates: (list: EstMetaInput[]) => (string | null)[];
  /** Sửa meta bảng (title/app/version/ngày/participants) — không đụng groups. */
  updateEstimateMeta: (id: string, patch: Partial<EstMetaInput>) => void;
  /** Duyệt & chốt (approved — member chỉ còn sửa status/note) hoặc mở lại draft. */
  setEstimateState: (id: string, state: EstState) => void;
  /** Khóa hẳn bảng (chỉ xem) / mở khóa. */
  setEstimateLocked: (id: string, locked: boolean) => void;
  /** Xóa bảng + index + gỡ khỏi mục Estimate trên sheet KPI của participants. */
  deleteEstimate: (id: string) => void;
  // ---------- Tổng kết KPI tháng ----------
  /** Mở bảng tổng kết của tháng: đã có → trả id; chưa có → tổng hợp từ log + tạo mới. */
  ensureKpiSummary: (monthKey: string) => Promise<string | null>;
  /** Ghi đè cả bảng tổng kết (sau khi leader sửa) — trả false nếu ghi lỗi. */
  saveKpiSummary: (id: string, summary: KpiSummary) => Promise<boolean>;
  /** Tổng hợp lại khối member từ log hiện tại (dùng cho nút 🔄, chưa ghi DB). */
  /** memberIds = chỉ tổng hợp các member này (nút 🔄 từng khối); bỏ trống = mọi member. */
  rebuildKpiSummaryMembers: (
    monthKey: string,
    memberIds?: string[],
  ) => Promise<KpiSummaryMember[]>;
}

/** Input meta bảng estimate (leader nhập ở dialog tạo/sửa). */
export interface EstMetaInput {
  title: string;
  appId?: string;
  version?: string;
  /** Task được estimate ('' khi sửa = gỡ gắn task). */
  taskId?: string;
  startDate?: string;
  endDate?: string;
  holidays?: number;
  participantIds: string[];
}

// RTDB bỏ mảng rỗng → chuẩn hóa để mọi mảng lồng nhau luôn tồn tại khi đọc về.
function normalizePlan(p: WeeklyPlan): WeeklyPlan {
  return {
    ...p,
    projects: (p.projects ?? []).map((pr) => ({
      name: pr.name ?? '',
      ...(pr.appId ? { appId: pr.appId } : {}),
      workstreams: (pr.workstreams ?? []).map((w) => ({
        title: w.title ?? '',
        category: w.category ?? 'other',
        items: w.items ?? [],
        ...(w.milestone ? { milestone: w.milestone } : {}),
        ...(w.sourceTaskIds ? { sourceTaskIds: w.sourceTaskIds } : {}),
        ...(w.state ? { state: w.state } : {}),
        ...(typeof w.progress === 'number' ? { progress: w.progress } : {}),
        ...(w.mgrTaskId ? { mgrTaskId: w.mgrTaskId } : {}),
      })),
    })),
    // Dedup + sort theo dòng thời gian ở MỌI đường ghi plan (tạo/lưu/sync từ task) —
    // chốt chặn cuối: dòng trùng mốc bị gom về 1, dòng đổi thứ tự về đúng vị trí.
    timeline: sortTimeline(dedupTimeline(p.timeline ?? [])),
  };
}

// Chuẩn hóa báo cáo ngày (đảm bảo mảng tồn tại, loại key undefined trước khi ghi).
function normalizeReport(r: DailyReport): DailyReport {
  return {
    ...r,
    projects: (r.projects ?? []).map((p) => {
      const progress = cleanProgress(p);
      return {
        name: p.name ?? '',
        ...(p.appId ? { appId: p.appId } : {}),
        body: p.body ?? '',
        ...(progress ? { progress } : {}),
      };
    }),
  };
}

const PmContext = createContext<PmState | null>(null);

// Các nhánh `users/{uid}/pm/*` mà provider onValue — loading tắt khi đủ cả.
const PM_NODES = ['apps', 'tasks', 'meta', 'members', 'estimates', 'plans', 'reports'] as const;
type PmNode = (typeof PM_NODES)[number];

export function PmProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const uid = user?.uid;

  const [apps, setApps] = useState<AppItem[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [meta, setMeta] = useState<PmMeta>(defaultMeta());
  const [plans, setPlans] = useState<WeeklyPlan[]>([]);
  const [reports, setReports] = useState<DailyReport[]>([]);
  const [members, setMembers] = useState<KpiMember[]>([]);
  const [estimates, setEstimates] = useState<EstIndexItem[]>([]);
  // loading chỉ tắt khi MỌI nhánh đã nhận snapshot đầu (như DocumentsContext): trước đây chỉ
  // chờ `apps` nên có khoảng loading=false mà plans/tasks còn rỗng — editor plan nháy "Không tìm
  // thấy plan" và bước reconcile Timeline chạy trên danh sách task rỗng.
  const [readyNodes, setReadyNodes] = useState<ReadonlySet<string>>(new Set());
  const [noDb, setNoDb] = useState(false);
  const loading = !noDb && readyNodes.size < PM_NODES.length;

  // Đọc state mới nhất trong mutator (không đọc closure) — như DocumentsContext.
  const stateRef = useRef<{
    apps: AppItem[];
    tasks: TaskItem[];
    meta: PmMeta;
    plans: WeeklyPlan[];
    reports: DailyReport[];
    members: KpiMember[];
    estimates: EstIndexItem[];
  }>({
    apps: [],
    tasks: [],
    meta: defaultMeta(),
    plans: [],
    reports: [],
    members: [],
    estimates: [],
  });
  stateRef.current.apps = apps;
  stateRef.current.tasks = tasks;
  stateRef.current.meta = meta;
  stateRef.current.plans = plans;
  stateRef.current.reports = reports;
  stateRef.current.members = members;
  stateRef.current.estimates = estimates;

  useEffect(() => {
    if (!db || !uid) {
      setApps([]);
      setTasks([]);
      setMeta(defaultMeta());
      setPlans([]);
      setReports([]);
      setMembers([]);
      setEstimates([]);
      setNoDb(true);
      return;
    }
    setNoDb(false);
    setReadyNodes(new Set());
    // Đánh dấu nhánh đã về (cả khi lỗi quyền đọc — để trang không kẹt "Đang tải…" mãi).
    const mark = (node: PmNode) =>
      setReadyNodes((s) => {
        if (s.has(node)) return s;
        const next = new Set(s);
        next.add(node);
        return next;
      });
    const onErr = (node: PmNode) => () => mark(node);

    const appsRef = ref(db, `users/${uid}/pm/apps`);
    const unsubApps = onValue(appsRef, (snap) => {
      const val = snap.val() as Record<string, AppItem> | null;
      const list = val ? Object.values(val) : [];
      list.sort(
        (a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt),
      );
      setApps(list);
      mark('apps');
    }, onErr('apps'));

    const tasksRef = ref(db, `users/${uid}/pm/tasks`);
    const unsubTasks = onValue(tasksRef, (snap) => {
      const val = snap.val() as Record<string, TaskItem> | null;
      const list = val ? Object.values(val) : [];
      list.sort(
        (a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt),
      );
      setTasks(list);
      mark('tasks');
    }, onErr('tasks'));

    const metaRef = ref(db, `users/${uid}/pm/meta`);
    const unsubMeta = onValue(metaRef, (snap) => {
      const val = snap.val() as Partial<PmMeta> | null;
      setMeta({
        taskTypes:
          val?.taskTypes && val.taskTypes.length
            ? val.taskTypes
            : DEFAULT_TASK_TYPES,
        statuses:
          val?.statuses && val.statuses.length
            ? val.statuses
            : DEFAULT_STATUSES,
        milestoneTypes:
          val?.milestoneTypes && val.milestoneTypes.length
            ? val.milestoneTypes
            : DEFAULT_MILESTONE_TYPES,
        planCategories:
          val?.planCategories && val.planCategories.length
            ? val.planCategories
            : DEFAULT_PLAN_CATEGORIES,
        kpiRules:
          val?.kpiRules && val.kpiRules.length ? val.kpiRules : DEFAULT_KPI_RULES,
        // RTDB bỏ mảng rỗng → appIds có thể thiếu; khung rỗng coi như chưa cấu hình.
        ...(val?.dashboardRows && val.dashboardRows.length
          ? {
              dashboardRows: val.dashboardRows.map((r) => ({
                label: r.label ?? '',
                appIds: r.appIds ?? [],
                ...(r.mgrName ? { mgrName: r.mgrName } : {}),
              })),
            }
          : {}),
      });
      mark('meta');
    }, onErr('meta'));

    const membersRef = ref(db, `users/${uid}/pm/members`);
    const unsubMembers = onValue(membersRef, (snap) => {
      const val = snap.val() as Record<string, KpiMember> | null;
      const list = val ? Object.values(val) : [];
      list.sort((a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt));
      setMembers(list);
      mark('members');
    }, onErr('members'));

    const estimatesRef = ref(db, `users/${uid}/pm/estimates`);
    const unsubEstimates = onValue(estimatesRef, (snap) => {
      const val = snap.val() as Record<string, EstIndexItem> | null;
      const list = val ? Object.values(val) : [];
      // Mới nhất trước.
      list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      setEstimates(list);
      mark('estimates');
    }, onErr('estimates'));

    const plansRef = ref(db, `users/${uid}/pm/plans`);
    const unsubPlans = onValue(plansRef, (snap) => {
      const val = snap.val() as Record<string, WeeklyPlan> | null;
      const list = val ? Object.values(val).map(normalizePlan) : [];
      // Mới nhất trước: theo tuần, rồi order/thời gian tạo.
      list.sort(
        (a, b) =>
          b.weekStart.localeCompare(a.weekStart) ||
          b.order - a.order ||
          b.createdAt.localeCompare(a.createdAt),
      );
      setPlans(list);
      mark('plans');
    }, onErr('plans'));

    const reportsRef = ref(db, `users/${uid}/pm/reports`);
    const unsubReports = onValue(reportsRef, (snap) => {
      const val = snap.val() as Record<string, DailyReport> | null;
      const list = val ? Object.values(val).map(normalizeReport) : [];
      // Mới nhất trước: theo ngày, rồi order/thời gian tạo.
      list.sort(
        (a, b) =>
          b.date.localeCompare(a.date) ||
          b.order - a.order ||
          b.createdAt.localeCompare(a.createdAt),
      );
      setReports(list);
      mark('reports');
    }, onErr('reports'));

    return () => {
      unsubApps();
      unsubTasks();
      unsubMeta();
      unsubPlans();
      unsubReports();
      unsubMembers();
      unsubEstimates();
    };
  }, [uid]);

  const addApp = useCallback(
    (name?: string, platform?: string): AppItem | null => {
      if (!db || !uid) return null;
      const cur = stateRef.current.apps;
      const now = new Date().toISOString();
      const created: AppItem = {
        id: uuidv4(),
        name: name ?? 'App mới',
        platform: platform ?? 'Android',
        order: cur.length,
        createdAt: now,
      };
      set(ref(db, `users/${uid}/pm/apps/${created.id}`), created);
      return created;
    },
    [uid],
  );

  const updateApp = useCallback(
    (id: string, updates: Partial<Omit<AppItem, 'id'>>) => {
      if (!db || !uid) return;
      const writes: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(updates)) {
        writes[`users/${uid}/pm/apps/${id}/${k}`] = v;
      }
      update(ref(db), writes);
    },
    [uid],
  );

  const deleteApp = useCallback(
    (id: string) => {
      if (!db || !uid) return;
      const writes: Record<string, unknown> = {
        [`users/${uid}/pm/apps/${id}`]: null,
      };
      // Xóa luôn task thuộc app này.
      for (const t of stateRef.current.tasks) {
        if (t.appId === id) writes[`users/${uid}/pm/tasks/${t.id}`] = null;
      }
      update(ref(db), writes);
    },
    [uid],
  );

  const splitAppByFlavor = useCallback(
    (appId: string): string[] => {
      if (!db || !uid) return [];
      const app = stateRef.current.apps.find((a) => a.id === appId);
      if (!app) return [];
      const appTasks = stateRef.current.tasks.filter((t) => t.appId === appId);
      // Phân loại flavor: từ trường flavor + suy từ tiêu đề (VD Weather).
      const { allKeys, coreKeys } = computeSplit(appTasks);
      if (allKeys.length < 2) return allKeys; // không đủ để tách

      const now = new Date().toISOString();
      const baseOrder = stateRef.current.apps.length;
      const writes: Record<string, unknown> = {};
      const idByKey: Record<string, string> = {};
      // Tạo các app độc lập (KHÔNG gom group) — cùng platform với app gốc.
      allKeys.forEach((k, i) => {
        const nid = uuidv4();
        idByKey[k] = nid;
        writes[`users/${uid}/pm/apps/${nid}`] = {
          id: nid,
          name: k,
          platform: app.platform,
          order: baseOrder + i,
          createdAt: now,
        };
      });

      // Task "All flavor" (không nhận ra flavor) nhân cho các flavor gốc (coreKeys).
      const dupTargets = coreKeys.length ? coreKeys : allKeys;
      for (const t of appTasks) {
        const k = keyOfTask(t);
        if (k && idByKey[k]) {
          writes[`users/${uid}/pm/tasks/${t.id}/appId`] = idByKey[k];
        } else {
          writes[`users/${uid}/pm/tasks/${t.id}/appId`] = idByKey[dupTargets[0]];
          for (let j = 1; j < dupTargets.length; j++) {
            const cid = uuidv4();
            writes[`users/${uid}/pm/tasks/${cid}`] = {
              ...t,
              id: cid,
              appId: idByKey[dupTargets[j]],
            };
          }
        }
      }

      writes[`users/${uid}/pm/apps/${appId}`] = null; // xóa app gốc
      update(ref(db), writes);
      return allKeys;
    },
    [uid],
  );

  const ungroupApps = useCallback(
    (ids: string[]) => {
      if (!db || !uid || ids.length === 0) return;
      const writes: Record<string, unknown> = {};
      for (const id of ids) writes[`users/${uid}/pm/apps/${id}/group`] = null;
      update(ref(db), writes);
    },
    [uid],
  );

  // Gom writes refresh shared/kpi/{token}/meta/releases cho các member có gán app
  // trong appIds — tính theo danh sách task SAU mutation (nextTasks), ghi chung
  // trong cùng 1 update nguyên tử với mutation. Dùng ở MỌI mutator chạm task
  // (thêm/sửa/xóa/gán app/done từ plan) để chip release trên sheet member luôn đúng.
  const kpiReleaseWrites = useCallback(
    (writes: Record<string, unknown>, nextTasks: TaskItem[], appIds: Set<string>) => {
      if (appIds.size === 0) return;
      for (const m of stateRef.current.members) {
        if (!m.projectIds?.some((id) => appIds.has(id))) continue;
        const assigned = m.projectIds
          .map((aid) => stateRef.current.apps.find((a) => a.id === aid))
          .filter((a): a is AppItem => !!a);
        const releases = upcomingReleases(assigned, nextTasks);
        writes[`shared/kpi/${m.token}/meta/releases`] = releases.length
          ? releases
          : null;
        // Cùng nhịp với releases: mọi mutation chạm task đều đi qua đây, nên danh sách
        // task trên trang Estimate của member luôn khớp task thật của leader.
        writes[`shared/kpi/${m.token}/tasks`] = memberTaskSnaps(assigned, nextTasks);
      }
    },
    [],
  );

  const addTask = useCallback(
    (data: TaskInput): TaskItem | null => {
      if (!db || !uid) return null;
      const cur = stateRef.current.tasks;
      const m = stateRef.current.meta;
      const now = new Date().toISOString();
      // normalizeTask loại các trường optional undefined (tránh undefined trong RTDB).
      const created: TaskItem = normalizeTask({
        id: uuidv4(),
        title: data.title,
        type: data.type ?? m.taskTypes[0] ?? 'Release',
        status: data.status ?? m.statuses[0] ?? 'Chưa bắt đầu',
        order: cur.length,
        createdAt: now,
        updatedAt: now,
        appId: data.appId,
        version: data.version,
        description: data.description,
        startDate: data.startDate,
        endDate: data.endDate,
        planDate: data.planDate,
        milestone: data.milestone,
        assignee: data.assignee,
        flavor: data.flavor,
      });
      // Ghi task + refresh chip release trên sheet member (nếu task thuộc app được gán).
      const writes: Record<string, unknown> = {
        [`users/${uid}/pm/tasks/${created.id}`]: created,
      };
      if (created.appId)
        kpiReleaseWrites(writes, [...cur, created], new Set([created.appId]));
      update(ref(db), writes);
      return created;
    },
    [uid, kpiReleaseWrites],
  );

  const updateTask = useCallback(
    (id: string, updates: TaskUpdates) => {
      if (!db || !uid) return;
      const now = new Date().toISOString();
      const writes: Record<string, unknown> = {
        [`users/${uid}/pm/tasks/${id}/updatedAt`]: now,
      };
      for (const [k, v] of Object.entries(updates)) {
        // v === undefined ⇒ xóa trường (ghi null); còn lại ghi giá trị.
        writes[`users/${uid}/pm/tasks/${id}/${k}`] = v === undefined ? null : v;
      }
      // Task đổi status/version/planDate → sync các plan tuần hiện tại/tương lai
      // có nhánh chứa task này (plan quá khứ giữ nguyên lịch sử): state nhánh,
      // text milestone và dòng timeline release tương ứng.
      // Ghi trực tiếp path plan nên không loop với setWorkstreamProgress (chiều plan → task).
      const curTask = stateRef.current.tasks.find((t) => t.id === id);
      const statusChanged =
        !!curTask && updates.status !== undefined && updates.status !== curTask.status;
      const versionChanged =
        !!curTask &&
        'version' in updates &&
        (updates.version ?? '') !== (curTask.version ?? '');
      const planDateChanged =
        !!curTask &&
        'planDate' in updates &&
        (updates.planDate ?? '') !== (curTask.planDate ?? '');
      // Nội dung (mô tả/tiêu đề) đổi → items nhánh dựng lại theo task (task = nguồn chân lý).
      const contentChanged =
        !!curTask &&
        (('description' in updates &&
          (updates.description ?? '') !== (curTask.description ?? '')) ||
          ('title' in updates &&
            updates.title !== undefined &&
            updates.title !== curTask.title));
      // Loại task & app đổi không ảnh hưởng plan tuần nhưng ảnh hưởng chip release
      // trên sheet member KPI (type hiện trong dialog chi tiết; appId đổi member).
      const typeChanged =
        !!curTask && updates.type !== undefined && updates.type !== curTask.type;
      const appIdChanged =
        !!curTask && 'appId' in updates && (updates.appId ?? '') !== (curTask.appId ?? '');
      if (curTask && (statusChanged || versionChanged || planDateChanged || contentChanged)) {
        const state = statusChanged ? taskStatusToWsState(updates.status!) : null;
        const oldVersion = curTask.version ?? '';
        // Version bị xóa trống → không sửa nhãn (giữ nhãn cũ, tránh ghi rỗng).
        const newVersion = versionChanged ? (updates.version ?? '') : oldVersion;
        const newPlanDate = planDateChanged ? updates.planDate : curTask.planDate;
        const appName =
          stateRef.current.apps.find((a) => a.id === curTask.appId)?.name ?? '';
        const todayIso = isoLocal(new Date());
        for (const p of stateRef.current.plans) {
          if (p.weekEnd < todayIso) continue;
          let touched = false;
          let hasBranch = false;
          const projects = (p.projects ?? []).map((pr) => ({
            ...pr,
            workstreams: (pr.workstreams ?? []).map((w) => {
              if (!w.sourceTaskIds?.includes(id)) return w;
              hasBranch = true;
              let next = w;
              // 1) status → state nhánh (+ % ngầm định)
              if (state && (next.state ?? 'todo') !== state) {
                next = { ...next, state, progress: WORKSTREAM_STATE_META[state].pct };
                touched = true;
              }
              // 2) version đổi → thay version trong text milestone của nhánh
              if (versionChanged && newVersion && next.milestone) {
                const text = replaceVersion(next.milestone.text, oldVersion, newVersion);
                if (text !== next.milestone.text) {
                  next = { ...next, milestone: { ...next.milestone, text } };
                  touched = true;
                }
              }
              // 3) nội dung task đổi → items nhánh dựng lại từ mô tả các task nguồn
              // (task đang sửa dùng dữ liệu MỚI; state/milestone/% giữ nguyên).
              if (contentChanged) {
                const items = (next.sourceTaskIds ?? []).flatMap((tid) => {
                  const src =
                    tid === id
                      ? { ...curTask, ...updates }
                      : stateRef.current.tasks.find((x) => x.id === tid);
                  return src ? taskLines(src) : [];
                });
                if (items.length > 0 && JSON.stringify(items) !== JSON.stringify(next.items ?? [])) {
                  next = { ...next, items };
                  touched = true;
                }
              }
              return next;
            }),
          }));
          // 4) dòng timeline match app (+ version cũ) → cập nhật nhãn release / thứ.
          let timeline = p.timeline ?? [];
          if (hasBranch && appName && (versionChanged || planDateChanged)) {
            timeline = timeline.map((tl) => {
              const rel = normName(tl.release);
              if (!tokensOf(appName).every((k) => rel.includes(k))) return tl;
              // Dòng có version → phải đúng version cũ (app nhiều release không dính
              // nhầm dòng); dòng chưa có version → nhận luôn. (Định nghĩa "có version"
              // dùng chung timelineRowHasVersion — "Music v2" là TÊN app, không phải version.)
              const hasVer = timelineRowHasVersion(tl.release);
              if (hasVer && (!oldVersion || !rel.includes(normName(oldVersion)))) return tl;
              let release = tl.release;
              if (versionChanged && newVersion)
                release = hasVer
                  ? replaceVersion(release, oldVersion, newVersion)
                  : rel.includes(normName(newVersion))
                    ? release
                    : `${release} ${newVersion}`.trim();
              let day = tl.day;
              if (planDateChanged) {
                // Dời trong tuần → thứ mới; dời ra ngoài tuần → thứ trống (không tự xóa dòng).
                const inWeek =
                  !!newPlanDate && p.weekStart <= newPlanDate && newPlanDate <= p.weekEnd;
                day = inWeek ? weekdayVN(newPlanDate!) : '';
              }
              if (release !== tl.release || day !== tl.day) touched = true;
              return { ...tl, day, release };
            });
          }
          if (touched)
            writes[`users/${uid}/pm/plans/${p.id}`] = normalizePlan({
              ...p,
              projects,
              timeline,
              updatedAt: now,
            });
        }
      }
      // Refresh snapshot mốc release trên sheet member KPI (member ẩn danh chỉ đọc
      // được meta của sheet, không đọc được tasks của leader). App ảnh hưởng = app
      // cũ + app mới (đổi appId thì cả hai phía member đều được refresh).
      if (
        curTask &&
        (statusChanged ||
          versionChanged ||
          planDateChanged ||
          contentChanged ||
          typeChanged ||
          appIdChanged)
      ) {
        const nextTasks = stateRef.current.tasks.map((t) =>
          t.id === id ? { ...t, ...updates } : t,
        );
        const appIds = new Set<string>();
        if (curTask.appId) appIds.add(curTask.appId);
        const nextAppId = appIdChanged ? updates.appId : curTask.appId;
        if (nextAppId) appIds.add(nextAppId);
        kpiReleaseWrites(writes, nextTasks, appIds);
      }
      update(ref(db), writes);
    },
    [uid, kpiReleaseWrites],
  );

  const deleteTask = useCallback(
    (id: string) => {
      if (!db || !uid) return;
      const cur = stateRef.current.tasks.find((t) => t.id === id);
      const writes: Record<string, unknown> = {
        [`users/${uid}/pm/tasks/${id}`]: null,
      };
      // Xóa task release → chip trên sheet member phải biến mất theo.
      if (cur?.appId)
        kpiReleaseWrites(
          writes,
          stateRef.current.tasks.filter((t) => t.id !== id),
          new Set([cur.appId]),
        );
      update(ref(db), writes);
    },
    [uid, kpiReleaseWrites],
  );

  const deleteTasks = useCallback(
    (ids: string[]) => {
      if (!db || !uid || ids.length === 0) return;
      const writes: Record<string, unknown> = {};
      const idSet = new Set(ids);
      const appIds = new Set<string>();
      for (const id of ids) writes[`users/${uid}/pm/tasks/${id}`] = null;
      for (const t of stateRef.current.tasks)
        if (idSet.has(t.id) && t.appId) appIds.add(t.appId);
      kpiReleaseWrites(
        writes,
        stateRef.current.tasks.filter((t) => !idSet.has(t.id)),
        appIds,
      );
      update(ref(db), writes);
    },
    [uid, kpiReleaseWrites],
  );

  const assignTasksToApp = useCallback(
    (taskIds: string[], appId: string) => {
      if (!db || !uid || taskIds.length === 0) return;
      const writes: Record<string, unknown> = {};
      const now = new Date().toISOString();
      for (const id of taskIds) {
        writes[`users/${uid}/pm/tasks/${id}/appId`] = appId || null;
        writes[`users/${uid}/pm/tasks/${id}/updatedAt`] = now;
      }
      // Refresh chip release cho member ở CẢ app cũ lẫn app mới của các task được gán.
      const idSet = new Set(taskIds);
      const appIds = new Set<string>();
      if (appId) appIds.add(appId);
      for (const t of stateRef.current.tasks)
        if (idSet.has(t.id) && t.appId) appIds.add(t.appId);
      const nextTasks = stateRef.current.tasks.map((t) =>
        idSet.has(t.id) ? { ...t, appId: appId || undefined } : t,
      );
      kpiReleaseWrites(writes, nextTasks, appIds);
      update(ref(db), writes);
    },
    [uid, kpiReleaseWrites],
  );

  const addTaskType = useCallback(
    (name: string) => {
      if (!db || !uid) return;
      const n = name.trim();
      if (!n) return;
      const cur = stateRef.current.meta.taskTypes;
      if (cur.includes(n)) return;
      set(ref(db, `users/${uid}/pm/meta/taskTypes`), [...cur, n]);
    },
    [uid],
  );

  // Đổi tên loại task: cập nhật danh mục + cascade mọi task đang dùng (ghi 1 lần).
  const updateTaskType = useCallback(
    (oldName: string, newName: string) => {
      if (!db || !uid) return;
      const n = newName.trim();
      const cur = stateRef.current.meta.taskTypes;
      if (!n || oldName === n || !cur.includes(oldName) || cur.includes(n)) return;
      const now = new Date().toISOString();
      const writes: Record<string, unknown> = {};
      writes[`users/${uid}/pm/meta/taskTypes`] = cur.map((t) => (t === oldName ? n : t));
      for (const t of stateRef.current.tasks) {
        if (t.type === oldName) {
          writes[`users/${uid}/pm/tasks/${t.id}/type`] = n;
          writes[`users/${uid}/pm/tasks/${t.id}/updatedAt`] = now;
        }
      }
      update(ref(db), writes);
    },
    [uid],
  );

  // Xóa loại task: chặn nếu còn task dùng — trả về SỐ task đang dùng (0 = đã xóa).
  const deleteTaskType = useCallback(
    (name: string): number => {
      if (!db || !uid) return 0;
      const used = stateRef.current.tasks.filter((t) => t.type === name).length;
      if (used > 0) return used;
      const cur = stateRef.current.meta.taskTypes;
      if (!cur.includes(name)) return 0;
      set(
        ref(db, `users/${uid}/pm/meta/taskTypes`),
        cur.filter((t) => t !== name),
      );
      return 0;
    },
    [uid],
  );

  const addMilestoneType = useCallback(
    (label: string, isRelease: boolean) => {
      if (!db || !uid) return;
      const l = label.trim();
      if (!l) return;
      const cur = stateRef.current.meta.milestoneTypes;
      const key = msKeyFromLabel(l, cur.length);
      if (cur.some((t) => t.key === key)) return;
      set(ref(db, `users/${uid}/pm/meta/milestoneTypes`), [
        ...cur,
        { key, label: l, isRelease },
      ]);
    },
    [uid],
  );

  const updateMilestoneType = useCallback(
    (key: string, patch: { label?: string; isRelease?: boolean }) => {
      if (!db || !uid) return;
      const cur = stateRef.current.meta.milestoneTypes;
      const next = cur.map((t) =>
        t.key === key
          ? {
              ...t,
              ...(patch.label !== undefined ? { label: patch.label.trim() || t.label } : {}),
              ...(patch.isRelease !== undefined ? { isRelease: patch.isRelease } : {}),
            }
          : t,
      );
      set(ref(db, `users/${uid}/pm/meta/milestoneTypes`), next);
    },
    [uid],
  );

  // Xóa loại milestone: chặn 2 loại gốc; plan đang dùng key cũ vẫn giữ (chỉ bỏ khỏi danh mục).
  const deleteMilestoneType = useCallback(
    (key: string) => {
      if (!db || !uid) return;
      if (isPresetMilestoneType(key)) return;
      const cur = stateRef.current.meta.milestoneTypes;
      set(
        ref(db, `users/${uid}/pm/meta/milestoneTypes`),
        cur.filter((t) => t.key !== key),
      );
    },
    [uid],
  );

  const addPlanCategory = useCallback(
    (name: string) => {
      if (!db || !uid) return;
      const n = name.trim();
      if (!n) return;
      const cur = stateRef.current.meta.planCategories;
      if (cur.includes(n)) return;
      set(ref(db, `users/${uid}/pm/meta/planCategories`), [...cur, n]);
    },
    [uid],
  );

  // Đổi tên loại nhánh (chỉ loại tự thêm) + cascade category trong mọi plan (ghi 1 lần).
  const updatePlanCategory = useCallback(
    (oldName: string, newName: string) => {
      if (!db || !uid) return;
      const n = newName.trim();
      const cur = stateRef.current.meta.planCategories;
      if (DEFAULT_PLAN_CATEGORIES.includes(oldName)) return; // không sửa preset
      if (!n || oldName === n || !cur.includes(oldName) || cur.includes(n)) return;
      const now = new Date().toISOString();
      const writes: Record<string, unknown> = {};
      writes[`users/${uid}/pm/meta/planCategories`] = cur.map((c) =>
        c === oldName ? n : c,
      );
      for (const p of stateRef.current.plans) {
        let touched = false;
        const projects = (p.projects ?? []).map((pr) => ({
          ...pr,
          workstreams: (pr.workstreams ?? []).map((w) => {
            if (w.category === oldName) {
              touched = true;
              return { ...w, category: n };
            }
            return w;
          }),
        }));
        if (touched) {
          writes[`users/${uid}/pm/plans/${p.id}/projects`] = projects;
          writes[`users/${uid}/pm/plans/${p.id}/updatedAt`] = now;
        }
      }
      update(ref(db), writes);
    },
    [uid],
  );

  // Xóa loại nhánh (chỉ loại tự thêm); plan đang dùng vẫn giữ giá trị (chỉ bỏ khỏi danh mục).
  const deletePlanCategory = useCallback(
    (name: string) => {
      if (!db || !uid) return;
      if (DEFAULT_PLAN_CATEGORIES.includes(name)) return; // không xóa preset
      const cur = stateRef.current.meta.planCategories;
      set(
        ref(db, `users/${uid}/pm/meta/planCategories`),
        cur.filter((c) => c !== name),
      );
    },
    [uid],
  );

  const importData = useCallback(
    async (payload: PmImportPayload) => {
      if (!db || !uid) return;
      // Ghi đè apps/tasks/meta nhưng GIỮ NGUYÊN plans/members (không đụng 2 node đó).
      // meta bị ghi đè cả node → giữ lại kpiRules hiện tại nếu payload không mang theo.
      const meta = payload.meta ?? defaultMeta();
      await update(ref(db, `users/${uid}/pm`), {
        apps: payload.apps ?? {},
        tasks: payload.tasks ?? {},
        meta: {
          ...meta,
          kpiRules:
            meta.kpiRules && meta.kpiRules.length
              ? meta.kpiRules
              : stateRef.current.meta.kpiRules,
          // Khung app (Copy cho trang Manager) cũng giữ lại nếu payload không mang theo.
          ...((meta.dashboardRows ?? stateRef.current.meta.dashboardRows)
            ? { dashboardRows: meta.dashboardRows ?? stateRef.current.meta.dashboardRows }
            : {}),
        },
      });
    },
    [uid],
  );

  // ---------- KPI member log ----------

  // Snapshot meta cho sheet member (member ẩn danh không đọc được users/{uid}/pm/meta).
  // STRICT tuyệt đối: projectNames CHỈ gồm các project được gán (có thể rỗng — member
  // chưa gán thì KHÔNG log được, không fallback "tất cả app").
  // Danh sách bảng estimate 1 member tham gia (hiển thị mục "Estimate" trên sheet KPI).
  const estimatesOfMember = useCallback(
    (memberId: string): { id: string; title: string }[] =>
      stateRef.current.estimates
        .filter((e) => e.participantIds?.includes(memberId))
        .map((e) => ({ id: e.id, title: e.title, ...(e.taskId ? { taskId: e.taskId } : {}) })),
    [],
  );

  const kpiSnapshot = useCallback(
    (
      member?: KpiMember,
    ): Pick<
      KpiSheetMeta,
      | 'categories'
      | 'projectNames'
      | 'projectIds'
      | 'strictProjects'
      | 'rules'
      | 'releases'
      | 'estimates'
    > => {
      const apps = stateRef.current.apps;
      const assigned = (member?.projectIds ?? [])
        .map((id) => apps.find((a) => a.id === id))
        .filter((a): a is AppItem => !!a);
      return {
        categories: stateRef.current.meta.kpiRules.map((g) => g.label),
        projectNames: assigned.map((a) => a.name),
        // Cùng thứ tự projectNames — dòng log lưu appId để không đứt liên kết khi đổi tên app.
        projectIds: assigned.map((a) => a.id),
        strictProjects: true,
        // Snapshot quy chế để member xem preview (ẩn danh không đọc được meta của leader).
        rules: stateRef.current.meta.kpiRules,
        // Snapshot mốc release sắp tới của app được gán (member xem lịch ở header).
        releases: upcomingReleases(assigned, stateRef.current.tasks),
        // Các bảng estimate member tham gia (mảng rỗng → RTDB tự bỏ key).
        estimates: member ? estimatesOfMember(member.id) : [],
      };
    },
    [estimatesOfMember],
  );

  // Snapshot task cho trang Estimate của member (node shared/kpi/{token}/tasks).
  const kpiTaskSnaps = useCallback(
    (member: KpiMember): Record<string, KpiTaskSnap> | null => {
      const apps = stateRef.current.apps;
      const assigned = (member.projectIds ?? [])
        .map((id) => apps.find((a) => a.id === id))
        .filter((a): a is AppItem => !!a);
      return memberTaskSnaps(assigned, stateRef.current.tasks);
    },
    [],
  );

  const addMember = useCallback(
    (name: string): KpiMember | null => {
      if (!db || !uid) return null;
      const n = name.trim();
      if (!n) return null;
      const now = new Date().toISOString();
      const member: KpiMember = {
        id: uuidv4(),
        name: n,
        token: uuidv4(),
        active: true,
        order: stateRef.current.members.length,
        createdAt: now,
      };
      const sheetMeta: KpiSheetMeta = {
        ownerId: uid,
        memberName: n,
        memberId: member.id,
        ...kpiSnapshot(),
        createdAt: now,
      };
      // 1 lần ghi nguyên tử: bản ghi member riêng tư + meta sheet công khai.
      update(ref(db), {
        [`users/${uid}/pm/members/${member.id}`]: member,
        [`shared/kpi/${member.token}/meta`]: sheetMeta,
      });
      return member;
    },
    [uid, kpiSnapshot],
  );

  const updateMember = useCallback(
    (id: string, patch: Partial<Omit<KpiMember, 'id' | 'token'>>) => {
      if (!db || !uid) return;
      const cur = stateRef.current.members.find((m) => m.id === id);
      if (!cur) return;
      const writes: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(patch)) {
        if (v !== undefined) writes[`users/${uid}/pm/members/${id}/${k}`] = v;
      }
      // Đổi tên → đồng bộ memberName sang sheet công khai.
      if (patch.name && patch.name.trim() && patch.name.trim() !== cur.name) {
        writes[`users/${uid}/pm/members/${id}/name`] = patch.name.trim();
        writes[`shared/kpi/${cur.token}/meta/memberName`] = patch.name.trim();
      }
      if (Object.keys(writes).length > 0) update(ref(db), writes);
    },
    [uid],
  );

  const deleteMember = useCallback(
    (id: string) => {
      if (!db || !uid) return;
      const cur = stateRef.current.members.find((m) => m.id === id);
      if (!cur) return;
      const writes: Record<string, unknown> = {
        [`users/${uid}/pm/members/${id}`]: null,
        [`shared/kpi/${cur.token}`]: null,
      };
      // Gỡ member khỏi participants các bảng estimate (sub task giữ assigneeName denormalized).
      for (const e of stateRef.current.estimates) {
        if (!e.participantIds?.includes(id)) continue;
        const nextIds = e.participantIds.filter((x) => x !== id);
        writes[`users/${uid}/pm/estimates/${e.id}/participantIds`] = nextIds.length
          ? nextIds
          : null;
        writes[`shared/est/${e.id}/meta/participants`] = nextIds.length
          ? nextIds
              .map((mid) => stateRef.current.members.find((m) => m.id === mid))
              .filter((m): m is KpiMember => !!m)
              .map((m) => ({ memberId: m.id, name: m.name }))
          : null;
      }
      update(ref(db), writes);
    },
    [uid],
  );

  const rotateMemberToken = useCallback(
    async (id: string) => {
      if (!db || !uid) return;
      const cur = stateRef.current.members.find((m) => m.id === id);
      if (!cur) return;
      // Đọc toàn bộ sheet cũ → ghi sang token mới + xóa node cũ trong 1 lần (nguyên tử).
      const snap = await get(ref(db, `shared/kpi/${cur.token}`));
      const data = snap.val() as { meta?: KpiSheetMeta } | null;
      const newToken = uuidv4();
      const sheet = data?.meta
        ? data
        : {
            meta: {
              ownerId: uid,
              memberName: cur.name,
              memberId: cur.id,
              ...kpiSnapshot(cur),
              createdAt: new Date().toISOString(),
            } satisfies KpiSheetMeta,
          };
      await update(ref(db), {
        [`shared/kpi/${newToken}`]: sheet,
        [`shared/kpi/${cur.token}`]: null,
        [`users/${uid}/pm/members/${id}/token`]: newToken,
      });
    },
    [uid, kpiSnapshot],
  );

  const setMemberLocked = useCallback(
    (id: string, locked: boolean) => {
      if (!db || !uid) return;
      const cur = stateRef.current.members.find((m) => m.id === id);
      if (!cur) return;
      update(ref(db), {
        [`users/${uid}/pm/members/${id}/active`]: !locked,
        [`shared/kpi/${cur.token}/meta/locked`]: locked,
      });
    },
    [uid],
  );

  const updateKpiRules = useCallback(
    (rules: KpiRuleGroup[]) => {
      if (!db || !uid) return;
      set(ref(db, `users/${uid}/pm/meta/kpiRules`), rules);
    },
    [uid],
  );

  const updateDashboardRows = useCallback(
    (rows: DashboardRow[] | null) => {
      if (!db || !uid) return;
      set(ref(db, `users/${uid}/pm/meta/dashboardRows`), rows);
    },
    [uid],
  );

  // Đồng bộ snapshot danh mục sang sheet (gọi khi leader mở trang member) —
  // ghi các field con của meta (không đụng ownerId).
  const syncKpiSheetMeta = useCallback(
    (memberId: string) => {
      if (!db || !uid) return;
      const cur = stateRef.current.members.find((m) => m.id === memberId);
      if (!cur) return;
      const base = `shared/kpi/${cur.token}`;
      const writes: Record<string, unknown> = {
        [`${base}/meta/memberName`]: cur.name,
        [`${base}/meta/memberId`]: cur.id,
        // Node task nằm NGOÀI meta → phải multi-path từ gốc thay vì update(meta).
        [`${base}/tasks`]: kpiTaskSnaps(cur),
      };
      for (const [k, v] of Object.entries(kpiSnapshot(cur))) writes[`${base}/meta/${k}`] = v;
      update(ref(db), writes);
    },
    [uid, kpiSnapshot, kpiTaskSnaps],
  );

  // Đồng bộ snapshot cho MỌI member trong 1 multi-path update (nút "🔄 Đồng bộ tất
  // cả" ở trang danh sách): dùng khi đổi quy chế / đổi cách dựng snapshot mà không
  // muốn mở lần lượt từng trang member. Ghi kèm ownerId (đúng bằng giá trị cũ nên
  // qua .validate) để sheet có node đã bị xóa tay vẫn ghi được — thiếu nó thì rule
  // deny 1 member là hỏng cả update nguyên tử.
  const syncAllKpiSheetMeta = useCallback(async (): Promise<number> => {
    if (!db || !uid) return 0;
    const list = stateRef.current.members;
    if (list.length === 0) return 0;
    const writes: Record<string, unknown> = {};
    for (const m of list) {
      const base = `shared/kpi/${m.token}/meta`;
      writes[`${base}/ownerId`] = uid;
      writes[`${base}/memberName`] = m.name;
      writes[`${base}/memberId`] = m.id;
      for (const [k, v] of Object.entries(kpiSnapshot(m))) {
        // Mảng rỗng → null để RTDB xóa key (giữ đúng hành vi của các mutator khác).
        writes[`${base}/${k}`] = Array.isArray(v) && v.length === 0 ? null : v;
      }
      writes[`shared/kpi/${m.token}/tasks`] = kpiTaskSnaps(m);
    }
    await update(ref(db), writes);
    return list.length;
  }, [uid, kpiSnapshot, kpiTaskSnaps]);

  // Gán danh sách project cho member + đồng bộ ngay sang sheet (1 lần ghi).
  const setMemberProjects = useCallback(
    (memberId: string, projectIds: string[]) => {
      if (!db || !uid) return;
      const cur = stateRef.current.members.find((m) => m.id === memberId);
      if (!cur) return;
      // Chỉ giữ id app còn tồn tại; rỗng = bỏ gán (member nhập tự do trở lại).
      const cleanIds = projectIds.filter((id) =>
        stateRef.current.apps.some((a) => a.id === id),
      );
      const snapshot = kpiSnapshot({ ...cur, projectIds: cleanIds });
      update(ref(db), {
        [`users/${uid}/pm/members/${memberId}/projectIds`]: cleanIds.length
          ? cleanIds
          : null,
        [`shared/kpi/${cur.token}/meta/projectNames`]: snapshot.projectNames,
        [`shared/kpi/${cur.token}/meta/projectIds`]: snapshot.projectIds,
        [`shared/kpi/${cur.token}/meta/strictProjects`]: snapshot.strictProjects,
        [`shared/kpi/${cur.token}/meta/releases`]: snapshot.releases?.length
          ? snapshot.releases
          : null,
        [`shared/kpi/${cur.token}/tasks`]: kpiTaskSnaps({ ...cur, projectIds: cleanIds }),
      });
    },
    [uid, kpiSnapshot, kpiTaskSnaps],
  );

  // ---------- Break task & Estimate ----------

  // Gom writes sync mục "Estimate" (meta/estimates) trên sheet KPI của các member
  // trong memberIds — tính theo danh sách index SAU mutation (nextIndex).
  const kpiEstimatesWrites = useCallback(
    (
      writes: Record<string, unknown>,
      nextIndex: EstIndexItem[],
      memberIds: Set<string>,
    ) => {
      for (const m of stateRef.current.members) {
        if (!memberIds.has(m.id)) continue;
        const list = nextIndex
          .filter((e) => e.participantIds?.includes(m.id))
          .map((e) => ({ id: e.id, title: e.title, ...(e.taskId ? { taskId: e.taskId } : {}) }));
        writes[`shared/kpi/${m.token}/meta/estimates`] = list.length ? list : null;
      }
    },
    [],
  );

  // memberIds → participants (lọc member còn tồn tại, denormalize tên).
  const toParticipants = useCallback(
    (memberIds: string[]): EstParticipant[] =>
      memberIds
        .map((mid) => stateRef.current.members.find((m) => m.id === mid))
        .filter((m): m is KpiMember => !!m)
        .map((m) => ({ memberId: m.id, name: m.name })),
    [],
  );

  // Tạo NHIỀU bảng trong 1 update nguyên tử (dialog chọn nhiều task ở trang estimate của
  // app). Không gọi addEstimate lặp: mỗi lần tính meta/estimates của member từ
  // stateRef.current.estimates (chưa có bảng vừa tạo) → lần sau ghi đè mất bảng trước.
  // Trả id theo đúng thứ tự input (task đã có bảng → id bảng cũ; title rỗng → null).
  const addEstimates = useCallback(
    (list: EstMetaInput[]): (string | null)[] => {
      if (!db || !uid) return list.map(() => null);
      const now = new Date().toISOString();
      const writes: Record<string, unknown> = {};
      const nextIndex = [...stateRef.current.estimates];
      const touched = new Set<string>();
      const ids = list.map((data) => {
        const title = data.title.trim();
        if (!title) return null;
        // 1 task ↔ tối đa 1 bảng: task đã có bảng (kể cả bảng vừa tạo trong lượt này)
        // thì trả bảng đó, không tạo trùng (bấm 2 lần / 2 tab cùng mở).
        if (data.taskId) {
          const existed = nextIndex.find((e) => e.taskId === data.taskId);
          if (existed) return existed.id;
        }
        const id = uuidv4();
        const participants = toParticipants(data.participantIds);
        const appName = data.appId
          ? stateRef.current.apps.find((a) => a.id === data.appId)?.name
          : undefined;
        const taskTitle = data.taskId
          ? stateRef.current.tasks.find((t) => t.id === data.taskId)?.title
          : undefined;
        const estMeta: EstimateMeta = {
          ownerId: uid,
          title,
          state: 'draft',
          createdAt: now,
          ...(data.appId ? { appId: data.appId } : {}),
          ...(appName ? { appName } : {}),
          ...(data.version ? { version: data.version } : {}),
          ...(data.taskId ? { taskId: data.taskId } : {}),
          ...(taskTitle ? { taskTitle } : {}),
          ...(data.startDate ? { startDate: data.startDate } : {}),
          ...(data.endDate ? { endDate: data.endDate } : {}),
          ...(typeof data.holidays === 'number' ? { holidays: data.holidays } : {}),
          ...(participants.length ? { participants } : {}),
        };
        const index: EstIndexItem = {
          id,
          title,
          createdAt: now,
          ...(data.appId ? { appId: data.appId } : {}),
          ...(data.version ? { version: data.version } : {}),
          ...(data.taskId ? { taskId: data.taskId } : {}),
          ...(participants.length
            ? { participantIds: participants.map((p) => p.memberId) }
            : {}),
        };
        writes[`users/${uid}/pm/estimates/${id}`] = index;
        writes[`shared/est/${id}/meta`] = estMeta;
        nextIndex.push(index);
        for (const mid of index.participantIds ?? []) touched.add(mid);
        return id;
      });
      if (Object.keys(writes).length === 0) return ids;
      // 1 update nguyên tử: index riêng tư + meta công khai + mục Estimate trên sheet KPI.
      kpiEstimatesWrites(writes, nextIndex, touched);
      update(ref(db), writes);
      return ids;
    },
    [uid, kpiEstimatesWrites, toParticipants],
  );

  const addEstimate = useCallback(
    (data: EstMetaInput): string | null => addEstimates([data])[0] ?? null,
    [addEstimates],
  );

  const updateEstimateMeta = useCallback(
    (id: string, patch: Partial<EstMetaInput>) => {
      if (!db || !uid) return;
      const cur = stateRef.current.estimates.find((e) => e.id === id);
      if (!cur) return;
      const writes: Record<string, unknown> = {};
      const base = `shared/est/${id}/meta`;
      const nextItem: EstIndexItem = { ...cur };
      if (patch.title !== undefined && patch.title.trim()) {
        nextItem.title = patch.title.trim();
        writes[`${base}/title`] = nextItem.title;
      }
      if ('appId' in patch) {
        const appName = patch.appId
          ? stateRef.current.apps.find((a) => a.id === patch.appId)?.name
          : undefined;
        if (patch.appId) nextItem.appId = patch.appId;
        else delete nextItem.appId;
        writes[`${base}/appId`] = patch.appId || null;
        writes[`${base}/appName`] = appName || null;
      }
      if ('version' in patch) {
        if (patch.version) nextItem.version = patch.version;
        else delete nextItem.version;
        writes[`${base}/version`] = patch.version || null;
      }
      let taskChanged = false;
      if ('taskId' in patch && (patch.taskId || undefined) !== cur.taskId) {
        // Task đích đã có bảng khác → không gắn (giữ luật 1 task ↔ 1 bảng).
        const taken =
          !!patch.taskId &&
          stateRef.current.estimates.some((e) => e.id !== id && e.taskId === patch.taskId);
        if (!taken) {
          const taskTitle = patch.taskId
            ? stateRef.current.tasks.find((t) => t.id === patch.taskId)?.title
            : undefined;
          if (patch.taskId) nextItem.taskId = patch.taskId;
          else delete nextItem.taskId;
          writes[`${base}/taskId`] = patch.taskId || null;
          writes[`${base}/taskTitle`] = taskTitle || null;
          taskChanged = true;
        }
      }
      if ('startDate' in patch) writes[`${base}/startDate`] = patch.startDate || null;
      if ('endDate' in patch) writes[`${base}/endDate`] = patch.endDate || null;
      if ('holidays' in patch)
        writes[`${base}/holidays`] =
          typeof patch.holidays === 'number' ? patch.holidays : null;
      let affected = new Set<string>();
      if (patch.participantIds) {
        const participants = toParticipants(patch.participantIds);
        if (participants.length)
          nextItem.participantIds = participants.map((p) => p.memberId);
        else delete nextItem.participantIds;
        writes[`${base}/participants`] = participants.length ? participants : null;
        // Sync mục Estimate cho cả member bị gỡ lẫn member mới thêm.
        affected = new Set([
          ...(cur.participantIds ?? []),
          ...(nextItem.participantIds ?? []),
        ]);
      }
      writes[`users/${uid}/pm/estimates/${id}`] = nextItem;
      const nextIndex = stateRef.current.estimates.map((e) =>
        e.id === id ? nextItem : e,
      );
      // Đổi title / đổi task gắn cũng phải sync lại mục Estimate (nhãn + taskId) trên
      // sheet KPI của participants hiện có.
      if (patch.title !== undefined || taskChanged)
        for (const mid of nextItem.participantIds ?? []) affected.add(mid);
      kpiEstimatesWrites(writes, nextIndex, affected);
      update(ref(db), writes);
    },
    [uid, kpiEstimatesWrites, toParticipants],
  );

  const setEstimateState = useCallback(
    (id: string, state: EstState) => {
      if (!db || !uid) return;
      set(ref(db, `shared/est/${id}/meta/state`), state);
    },
    [uid],
  );

  const setEstimateLocked = useCallback(
    (id: string, locked: boolean) => {
      if (!db || !uid) return;
      set(ref(db, `shared/est/${id}/meta/locked`), locked);
    },
    [uid],
  );

  const deleteEstimate = useCallback(
    (id: string) => {
      if (!db || !uid) return;
      const cur = stateRef.current.estimates.find((e) => e.id === id);
      const writes: Record<string, unknown> = {
        [`users/${uid}/pm/estimates/${id}`]: null,
        [`shared/est/${id}`]: null,
      };
      kpiEstimatesWrites(
        writes,
        stateRef.current.estimates.filter((e) => e.id !== id),
        new Set(cur?.participantIds ?? []),
      );
      update(ref(db), writes);
    },
    [uid, kpiEstimatesWrites],
  );

  // ---------- Tổng kết KPI tháng ----------
  // Mỗi tháng 1 bảng: index riêng tư users/{uid}/pm/kpiSummaries/{monthKey} → id;
  // bản đầy đủ tại shared/kpisum/{id} (owner ghi, ai có link đọc — share view-only).
  const ensureKpiSummary = useCallback(
    async (monthKey: string): Promise<string | null> => {
      if (!db || !uid) return null;
      const idxSnap = await get(ref(db, `users/${uid}/pm/kpiSummaries/${monthKey}`));
      const idx = idxSnap.val() as KpiSummaryIndexItem | null;
      if (idx?.id) return idx.id;
      const membersData = await aggregateKpiSummaryMembers(
        stateRef.current.members,
        monthKey,
        { apps: stateRef.current.apps, tasks: stateRef.current.tasks },
      );
      const id = uuidv4();
      const now = new Date().toISOString();
      const meta: KpiSummaryMeta = {
        ownerId: uid,
        monthKey,
        createdAt: now,
        updatedAt: now,
      };
      await update(ref(db), {
        [`shared/kpisum/${id}`]: {
          meta,
          members: normalizeSummaryMembers(membersData),
        },
        [`users/${uid}/pm/kpiSummaries/${monthKey}`]: { id, updatedAt: now },
      });
      return id;
    },
    [uid],
  );

  const saveKpiSummary = useCallback(
    async (id: string, summary: KpiSummary): Promise<boolean> => {
      if (!db || !uid) return false;
      const now = new Date().toISOString();
      const meta: KpiSummaryMeta = {
        ownerId: uid,
        monthKey: summary.meta.monthKey,
        createdAt: summary.meta.createdAt,
        updatedAt: now,
        ...(summary.meta.commonHolidays?.trim()
          ? { commonHolidays: summary.meta.commonHolidays.trim() }
          : {}),
      };
      try {
        await update(ref(db), {
          [`shared/kpisum/${id}`]: {
            meta,
            members: normalizeSummaryMembers(summary.members),
          },
          [`users/${uid}/pm/kpiSummaries/${summary.meta.monthKey}`]: {
            id,
            updatedAt: now,
          },
        });
        return true;
      } catch {
        return false;
      }
    },
    [uid],
  );

  const rebuildKpiSummaryMembers = useCallback(
    (monthKey: string, memberIds?: string[]): Promise<KpiSummaryMember[]> => {
      const all = stateRef.current.members;
      const list = memberIds ? all.filter((m) => memberIds.includes(m.id)) : all;
      return aggregateKpiSummaryMembers(list, monthKey, {
        apps: stateRef.current.apps,
        tasks: stateRef.current.tasks,
      });
    },
    [],
  );

  const addPlan = useCallback(
    (data: PlanInput): WeeklyPlan | null => {
      if (!db || !uid) return null;
      const now = new Date().toISOString();
      const created: WeeklyPlan = {
        ...data,
        id: uuidv4(),
        order: stateRef.current.plans.length,
        createdAt: now,
        updatedAt: now,
      };
      // Chuẩn hóa để loại các key undefined (RTDB set sẽ ném lỗi nếu còn undefined).
      set(ref(db, `users/${uid}/pm/plans/${created.id}`), normalizePlan(created));
      return created;
    },
    [uid],
  );

  const updatePlan = useCallback(
    (id: string, data: PlanInput): Promise<void> => {
      if (!db || !uid) return Promise.resolve();
      const prev = stateRef.current.plans.find((p) => p.id === id);
      const now = new Date().toISOString();
      const next: WeeklyPlan = {
        ...data,
        id,
        order: prev?.order ?? stateRef.current.plans.length,
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      };
      // Chuẩn hóa để loại các key undefined (RTDB set sẽ ném lỗi nếu còn undefined).
      // Trả promise để editor hiện "Đang lưu… / Lưu thất bại" thay vì nuốt lỗi.
      return set(ref(db, `users/${uid}/pm/plans/${id}`), normalizePlan(next));
    },
    [uid],
  );

  const deletePlan = useCallback(
    (id: string): Promise<void> => {
      if (!db || !uid) return Promise.resolve();
      return set(ref(db, `users/${uid}/pm/plans/${id}`), null);
    },
    [uid],
  );

  const setWorkstreamProgress = useCallback(
    (
      planId: string,
      updates: { pi: number; wi: number; state?: WorkstreamState; progress?: number }[],
    ) => {
      if (!db || !uid || updates.length === 0) return;
      const prev = stateRef.current.plans.find((p) => p.id === planId);
      if (!prev) return;
      const now = new Date().toISOString();
      // Gom patch theo (pi,wi) để tra nhanh.
      const byKey = new Map(updates.map((u) => [`${u.pi}:${u.wi}`, u]));
      const next: WeeklyPlan = {
        ...prev,
        updatedAt: now,
        projects: (prev.projects ?? []).map((pr, pi) => ({
          ...pr,
          workstreams: (pr.workstreams ?? []).map((w, wi) => {
            const u = byKey.get(`${pi}:${wi}`);
            if (!u) return w;
            const merged = { ...w };
            if (u.state !== undefined) merged.state = u.state;
            if (u.progress !== undefined) merged.progress = u.progress;
            return merged;
          }),
        })),
      };
      // Nhánh vừa chuyển DONE → sync luôn status các task nguồn (sourceTaskIds)
      // sang "Đã hoàn thành" để page Task không phải update thủ công.
      // Chỉ 1 chiều done: hạ cấp nhánh không revert task.
      const writes: Record<string, unknown> = {
        // Chuẩn hóa để loại key undefined trước khi ghi.
        [`users/${uid}/pm/plans/${planId}`]: normalizePlan(next),
      };
      const taskById = new Map(stateRef.current.tasks.map((t) => [t.id, t]));
      const doneIds = new Set<string>();
      for (const u of updates) {
        if (u.state !== 'done') continue;
        const w = prev.projects?.[u.pi]?.workstreams?.[u.wi];
        for (const tid of w?.sourceTaskIds ?? []) {
          const t = taskById.get(tid);
          if (!t || t.status === DONE_STATUS) continue; // task đã xóa / đã done → bỏ qua
          writes[`users/${uid}/pm/tasks/${tid}/status`] = DONE_STATUS;
          writes[`users/${uid}/pm/tasks/${tid}/updatedAt`] = now;
          doneIds.add(tid);
        }
      }
      // Task release done từ plan tuần → chip trên sheet member KPI phải biến mất theo.
      if (doneIds.size > 0) {
        const appIds = new Set<string>();
        for (const t of stateRef.current.tasks)
          if (doneIds.has(t.id) && t.appId) appIds.add(t.appId);
        const nextTasks = stateRef.current.tasks.map((t) =>
          doneIds.has(t.id) ? { ...t, status: DONE_STATUS } : t,
        );
        kpiReleaseWrites(writes, nextTasks, appIds);
      }
      // Ghi plan + tasks trong 1 lần update nguyên tử.
      update(ref(db), writes);
    },
    [uid, kpiReleaseWrites],
  );

  // Ghi đường hẹp từng nhánh (không set cả plan) để không đè thay đổi khác đang diễn ra.
  const setWorkstreamMgrTaskIds = useCallback(
    async (
      planId: string,
      updates: { pi: number; wi: number; title: string; mgrTaskId: string | null }[],
    ): Promise<number> => {
      if (!db || !uid || updates.length === 0) return 0;
      const prev = stateRef.current.plans.find((p) => p.id === planId);
      if (!prev) return 0;
      const base = `users/${uid}/pm/plans/${planId}`;
      const writes: Record<string, unknown> = {};
      let n = 0;
      for (const u of updates) {
        const w = prev.projects?.[u.pi]?.workstreams?.[u.wi];
        // Nhánh đã đổi chỗ / bị xoá → bỏ qua, không ghi nhầm sang nhánh khác.
        if (!w || w.title !== u.title) continue;
        const id = u.mgrTaskId?.trim() || null;
        if ((w.mgrTaskId ?? null) === id) continue;
        writes[`${base}/projects/${u.pi}/workstreams/${u.wi}/mgrTaskId`] = id;
        n++;
      }
      if (n === 0) return 0;
      writes[`${base}/updatedAt`] = new Date().toISOString();
      await update(ref(db), writes);
      return n;
    },
    [uid],
  );

  const addReport = useCallback(
    (data: ReportInput): DailyReport | null => {
      if (!db || !uid) return null;
      const now = new Date().toISOString();
      const created: DailyReport = {
        ...data,
        id: uuidv4(),
        order: stateRef.current.reports.length,
        createdAt: now,
        updatedAt: now,
      };
      set(ref(db, `users/${uid}/pm/reports/${created.id}`), normalizeReport(created));
      return created;
    },
    [uid],
  );

  const updateReport = useCallback(
    (id: string, data: ReportInput): Promise<void> => {
      if (!db || !uid) return Promise.resolve();
      const prev = stateRef.current.reports.find((r) => r.id === id);
      const now = new Date().toISOString();
      const next: DailyReport = {
        ...data,
        id,
        order: prev?.order ?? stateRef.current.reports.length,
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      };
      // Chuẩn hóa để loại các key undefined (RTDB set sẽ ném lỗi nếu còn undefined).
      // Trả promise để editor hiện "Đang lưu… / Lưu thất bại" thay vì nuốt lỗi.
      return set(ref(db, `users/${uid}/pm/reports/${id}`), normalizeReport(next));
    },
    [uid],
  );

  const deleteReport = useCallback(
    (id: string): Promise<void> => {
      if (!db || !uid) return Promise.resolve();
      return set(ref(db, `users/${uid}/pm/reports/${id}`), null);
    },
    [uid],
  );

  return (
    <PmContext.Provider
      value={{
        apps,
        tasks,
        meta,
        plans,
        loading,
        addApp,
        updateApp,
        deleteApp,
        splitAppByFlavor,
        ungroupApps,
        addTask,
        updateTask,
        deleteTask,
        deleteTasks,
        assignTasksToApp,
        addTaskType,
        updateTaskType,
        deleteTaskType,
        addMilestoneType,
        updateMilestoneType,
        deleteMilestoneType,
        addPlanCategory,
        updatePlanCategory,
        deletePlanCategory,
        importData,
        addPlan,
        updatePlan,
        deletePlan,
        setWorkstreamProgress,
        setWorkstreamMgrTaskIds,
        reports,
        addReport,
        updateReport,
        deleteReport,
        members,
        addMember,
        updateMember,
        deleteMember,
        rotateMemberToken,
        setMemberLocked,
        setMemberProjects,
        updateKpiRules,
        updateDashboardRows,
        syncKpiSheetMeta,
        syncAllKpiSheetMeta,
        estimates,
        addEstimate,
        addEstimates,
        updateEstimateMeta,
        setEstimateState,
        setEstimateLocked,
        deleteEstimate,
        ensureKpiSummary,
        saveKpiSummary,
        rebuildKpiSummaryMembers,
      }}
    >
      {children}
    </PmContext.Provider>
  );
}

export function usePm() {
  const ctx = useContext(PmContext);
  if (!ctx) throw new Error('usePm must be used within PmProvider');
  return ctx;
}

/** Tập key milestone được đánh dấu là release (dẫn xuất từ meta.milestoneTypes) — dùng chung. */
export function useReleaseKeys(): Set<string> {
  const { meta } = usePm();
  return useMemo(() => releaseKeysOf(meta.milestoneTypes), [meta.milestoneTypes]);
}
