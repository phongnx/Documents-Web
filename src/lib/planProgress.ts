// Tính tiến độ tuần từ Plan tuần + gợi ý trạng thái từ Báo cáo ngày.
import {
  catMeta,
  isGoalWs,
  isReleaseWs,
  sortTimeline,
  workstreamPct,
  type AppItem,
  type DailyReport,
  type PlanProject,
  type PlanTimelineItem,
  type PlanWorkstream,
  type ReportProject,
  type TaskItem,
  type WeeklyPlan,
  type WorkstreamState,
} from '../pmTypes';
import { formatDateVi, parseBody, progressKey, progressOf, type ReportLine } from './reportFormat';
import { hasMarker } from './planItems';
import { normName as norm } from './pmText';
import { dateOfWeekday, weekdayVN } from './pmDates';

// Re-export để các nơi đang import từ đây không phải đổi (nguồn thật ở pmTypes).
export { isGoalWs, isReleaseWs };

// Chọn plan của tuần hiện tại; không có → plan mới nhất (đánh dấu isCurrent=false).
export function pickCurrentPlan(
  plans: WeeklyPlan[],
  today: string,
): { plan: WeeklyPlan; isCurrent: boolean } | null {
  const cur = plans.find((p) => p.weekStart <= today && today <= p.weekEnd);
  if (cur) return { plan: cur, isCurrent: true };
  if (plans.length === 0) return null;
  // `plans` đã sort mới nhất trước ở context.
  return { plan: plans[0], isCurrent: false };
}

// MỌI báo cáo nằm trong khoảng tuần của plan, sắp theo ngày TĂNG dần.
// (Sync tổng hợp cả tuần — mốc done báo giữa tuần không bị mất khi các ngày sau vắng mặt.)
export function reportsInWeek(reports: DailyReport[], plan: WeeklyPlan): DailyReport[] {
  return reports
    .filter((r) => r.date >= plan.weekStart && r.date <= plan.weekEnd)
    .sort((a, b) => a.date.localeCompare(b.date));
}

export interface WsRef {
  pi: number;
  wi: number;
  project: string;
  w: PlanWorkstream;
  pct: number;
}
export interface PlanProgress {
  total: number;
  /** % tuần = số mục tiêu ĐẠT (Xong) / tổng mục tiêu × 100. */
  overallPct: number;
  counts: Record<WorkstreamState, number>;
  all: WsRef[];
  /** Mục tiêu tuần (release + nhánh có milestone). */
  goals: WsRef[];
  goalDone: number;
  goalTotal: number;
}

// Tổng hợp tiến độ toàn plan (tiến độ tuần đo theo MỤC TIÊU tuần, binary Xong).
export function planProgress(
  plan: WeeklyPlan,
  releaseKeys: Set<string> = new Set(['release']),
): PlanProgress {
  const all: WsRef[] = [];
  const counts: Record<WorkstreamState, number> = {
    todo: 0,
    doing: 0,
    testing: 0,
    done: 0,
    blocked: 0,
  };
  (plan.projects ?? []).forEach((pr, pi) => {
    (pr.workstreams ?? []).forEach((w, wi) => {
      all.push({ pi, wi, project: pr.name, w, pct: workstreamPct(w) });
      counts[w.state ?? 'todo'] += 1;
    });
  });
  const total = all.length;
  const goals = all.filter((r) => isGoalWs(r.w, releaseKeys));
  const goalDone = goals.filter((r) => (r.w.state ?? 'todo') === 'done').length;
  const goalTotal = goals.length;
  const overallPct = goalTotal === 0 ? 0 : Math.round((goalDone / goalTotal) * 100);
  return { total, overallPct, counts, all, goals, goalDone, goalTotal };
}

export interface StateSuggestion {
  pi: number;
  wi: number;
  project: string;
  wsTitle: string;
  state: WorkstreamState;
  progress?: number;
  /** State hiện tại (để chỉ đề xuất khi khác). */
  from: WorkstreamState;
  /** Ngày báo cáo là nguồn của trạng thái gợi ý (hiển thị trong dialog confirm). */
  date?: string;
}

// Hai chuỗi (đã norm) coi là "khớp milestone" nếu chứa nhau hoặc chung tiền tố ≥6 ký tự.
function looseMatch(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a.includes(b) || b.includes(a)) return true;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i >= 6;
}

// Các token version trong chuỗi ('Build release v14.2' → ['v142'], đã normalize).
function versionsOf(t: string): string[] {
  return [...t.toLowerCase().matchAll(/v[0-9][\w.]*/g)].map((m) => norm(m[0]));
}

// Dòng và milestone ĐỀU có version mà không trùng cái nào → là mốc KHÁC.
// (Chặn looseMatch chung tiền tố gán nhầm "Build release v14.2" cho milestone v14.3.)
function versionConflict(lineText: string, msText: string): boolean {
  const a = versionsOf(lineText);
  const b = versionsOf(msText);
  if (a.length === 0 || b.length === 0) return false;
  return !a.some((v) => b.includes(v));
}

// Hạng trạng thái để áp dụng luật "không hạ cấp" (blocked coi như thấp nhất, có thể được gỡ).
const STATE_RANK: Record<WorkstreamState, number> = {
  blocked: 0,
  todo: 0,
  doing: 1,
  testing: 2,
  done: 3,
};

// ---- Các tín hiệu suy trạng thái (nguồn duy nhất cho luật sync) ----
const PENDING_RE =
  /(tester|đang check|đang test|đang fix|chưa|pending|review|đang chờ|waiting)/;
const DONE_RE =
  /(hoàn thành|hoàn tất|đã xong|\bxong\b|\bdone\b|đã release|đã build xong|release thành công|đã lên store|đã submit|đã publish|✅)/;
const RELEASE_KW_RE = /(release|build|submit|publish|store|phát hành|lên store)/;
// Cụm ép coi là ĐANG TEST: "fix bug(s) phát sinh" hoặc "build test".
const FORCE_TEST_RE = /(fix\s*bugs?\s*phát\s*sinh|build\s*test)/;

// Mọi % trong đoạn text (0–100), kể cả dạng "(100)" thiếu dấu % hay gặp trong báo cáo.
function pctsOf(t: string): number[] {
  return [
    ...[...t.matchAll(/(\d{1,3})\s*%/g)].map((m) => Number(m[1])),
    ...[...t.matchAll(/\((\d{1,3})\)/g)].map((m) => Number(m[1])),
  ].filter((n) => n >= 0 && n <= 100);
}

// Nối plan-project ↔ report-project. Đã gắn app → CHỈ khớp appId hoặc tên chính xác
// (bỏ khớp "chứa nhau" để không dính app tên gần giống: WF3 vs WF3_Radar, Music1 vs Music2).
// Chưa gắn app → khớp tên chính xác rồi mới tới chứa nhau (như cũ).
function matchReportProjectIdx(pr: PlanProject, rps: ReportProject[]): number {
  if (pr.appId) {
    const i = rps.findIndex((x) => x.appId === pr.appId);
    return i >= 0 ? i : rps.findIndex((x) => norm(x.name) === norm(pr.name));
  }
  const i = rps.findIndex((x) => norm(x.name) === norm(pr.name));
  if (i >= 0 || norm(pr.name).length === 0) return i;
  return rps.findIndex((x) => norm(x.name).includes(norm(pr.name)));
}
function matchReportProject(pr: PlanProject, report: DailyReport): ReportProject | null {
  const rps = report.projects ?? [];
  const i = matchReportProjectIdx(pr, rps);
  return i >= 0 ? rps[i] : null;
}

// Dòng '#' thuộc nhánh nào (đã norm) — mỗi dòng chỉ thuộc TỐI ĐA 1 nhánh, chọn nhánh khớp nhất:
// 1. trùng hẳn tên nhánh;
// 2. dòng '#' chứa tên nhánh → nhánh tên DÀI nhất (cụ thể nhất);
// 3. tên nhánh chứa dòng '#' (gõ tắt) → nhánh tên NGẮN nhất (gần nhất);
// bằng nhau → nhánh đứng trước. Dòng '#' trống → -1.
// (Trước đây lấy nhánh khớp "chứa nhau" đầu tiên: plan có "A/B test" và "A/B test Ad" thì dòng
// "# A/B test Ad" bị gán cho "A/B test" → Copy cho trang Manager lấy nhầm TaskID.)
function sectionWsIndex(sectionText: string, wss: PlanWorkstream[]): number {
  const sk = norm(sectionText);
  if (!sk) return -1;
  const keys = wss.map((w) => norm(w.title));
  const exact = keys.findIndex((k) => k === sk);
  if (exact >= 0) return exact;
  let best = -1;
  keys.forEach((k, i) => {
    if (k && sk.includes(k) && (best < 0 || k.length > keys[best].length)) best = i;
  });
  if (best >= 0) return best;
  keys.forEach((k, i) => {
    if (k && k.includes(sk) && (best < 0 || k.length < keys[best].length)) best = i;
  });
  return best;
}

// Suy {state, pct} cho 1 nhánh từ 1 report-project; null nếu report không nhắc tới nhánh.
// Luật done STRICT theo TỪNG DÒNG MỐC: nhánh có milestone chỉ nhận done trên dòng '->'
// (khớp milestone/chứa từ khóa release) có done-token/100% và KHÔNG pending ngay trên dòng.
// Done trên dòng mốc THẮNG forceTest/pending ở các dòng khác (VD "- Fix bugs phát sinh"
// đi kèm "-> Build release v1.0 (DONE)" phải ra done, không phải testing).
// `wss` = mọi nhánh của dự án (chứa `w`) — để mỗi dòng '#' chỉ tính cho nhánh khớp nhất.
function inferWorkstream(
  w: PlanWorkstream,
  wss: PlanWorkstream[],
  rp: ReportProject,
): { state: WorkstreamState; pct?: number } | null {
  const inf = inferFromLines(w, wss, parseBody(rp.body));
  // % ở form Tiến độ THẮNG % ghi trong text; trạng thái vẫn chỉ suy từ text (100% ở form không
  // tự thành Xong — Xong theo dòng mốc như cũ).
  const fp = formPctOf(w, wss, rp);
  return inf && { state: inf.state, pct: fp ?? inf.pct };
}

// % form Tiến độ của nhánh trong 1 dự án báo cáo: plan 1 nhánh → mục cả dự án (''); nhiều nhánh
// → mục của dòng '#' khớp nhánh (cùng luật sectionWsIndex), nhiều mục khớp lấy max.
function formPctOf(w: PlanWorkstream, wss: PlanWorkstream[], rp: ReportProject): number | undefined {
  const items = (rp.progress ?? []).filter((it) => typeof it.pct === 'number');
  if (wss.length === 1) return items.find((it) => progressKey(it.sec) === '')?.pct;
  const hit = items.filter(
    (it) => progressKey(it.sec) !== '' && wss[sectionWsIndex(it.sec, wss)] === w,
  );
  return hit.length ? Math.max(...hit.map((it) => it.pct!)) : undefined;
}

// Lõi của inferWorkstream trên các dòng đã parse; kèm `goalIdx` = chỉ số dòng thô của các
// dòng '->' dùng làm mốc (chỉ nhánh có milestone) để editor gạch chân.
function inferFromLines(
  w: PlanWorkstream,
  wss: PlanWorkstream[],
  lines: ReportLine[],
): { state: WorkstreamState; pct?: number; goalIdx: number[] } | null {
  const singleWs = wss.length === 1;
  const allArrows = lines.filter((l) => l.kind === 'arrow');
  const contentLines = lines.filter((l) => l.kind !== 'section');

  // Dòng liên quan tới nhánh: 1-nhánh → cả body; nhiều-nhánh → theo section khớp title.
  let relevant: ReportLine[];
  if (singleWs) {
    relevant = contentLines;
  } else {
    let active = false;
    const chunk: ReportLine[] = [];
    for (const ln of lines) {
      if (ln.kind === 'section') {
        active = wss[sectionWsIndex(ln.text, wss)] === w;
        continue;
      }
      if (active) chunk.push(ln);
    }
    relevant = chunk;
  }

  // Bổ sung các dòng '->' toàn project khớp milestone.text (nếu nhánh có milestone).
  // Khác version với milestone → là mốc của nhánh khác, không lấy.
  const msLines: ReportLine[] = [];
  if (w.milestone) {
    const mKey = norm(w.milestone.text);
    for (const a of allArrows) {
      if (
        looseMatch(norm(a.text), mKey) &&
        !versionConflict(a.text, w.milestone.text) &&
        !relevant.includes(a)
      )
        msLines.push(a);
    }
  }
  const consider = [...relevant, ...msLines];
  if (consider.length === 0) return null;

  const hasMs = !!w.milestone;
  const text = consider.map((l) => l.text).join('\n').toLowerCase();

  // "Dòng mốc": nhánh có milestone → CHỈ dòng '->' (không lấy done từ % trên bullet
  // task lẻ kiểu "- Build test cases (100%)") và KHÔNG khác version với milestone
  // (dòng "v14.2" không được làm mốc cho milestone v14.3); nhánh thường → mọi dòng.
  const goalLines = hasMs
    ? consider.filter(
        (l) =>
          l.kind === 'arrow' &&
          (RELEASE_KW_RE.test(l.text.toLowerCase()) ||
            looseMatch(norm(l.text), norm(w.milestone!.text))) &&
          !versionConflict(l.text, w.milestone!.text),
      )
    : consider;
  const lineDone = goalLines.some((l) => {
    const lt = l.text.toLowerCase();
    if (PENDING_RE.test(lt)) return false; // "(tester đang check confirm)" cùng dòng → chưa done
    return DONE_RE.test(lt) || pctsOf(lt).some((p) => p >= 100);
  });

  const pending = PENDING_RE.test(text);
  const forceTest = FORCE_TEST_RE.test(text);
  const hasBuildArrow = consider.some(
    (l) =>
      l.kind === 'arrow' && /(release|build|submit|publish|store)/.test(l.text.toLowerCase()),
  );

  let state: WorkstreamState;
  if (lineDone) state = 'done';
  else if (pending || forceTest) state = 'testing';
  else if (hasBuildArrow) state = 'testing';
  else state = 'doing';

  // % gợi ý: nhánh có milestone lấy theo dòng mốc; nhánh thường lấy toàn bộ.
  const goalPcts = goalLines.flatMap((l) => pctsOf(l.text.toLowerCase()));
  const allPcts = pctsOf(text);
  const pct = hasMs
    ? goalPcts.length
      ? Math.max(...goalPcts)
      : undefined
    : allPcts.length
      ? Math.max(...allPcts)
      : undefined;
  return { state, pct, goalIdx: hasMs ? goalLines.map((l) => l.idx) : [] };
}

// Suy trạng thái/% cho từng nhánh từ MỌI báo cáo trong tuần (duyệt ngày tăng dần):
// mỗi nhánh lấy trạng thái CAO NHẤT đạt được trong tuần (done "dính" — mốc báo giữa tuần
// không mất khi project vắng mặt các ngày sau), % lấy max. KHÔNG hạ cấp trạng thái đã set tay.
export function suggestFromReports(
  plan: WeeklyPlan,
  reports: DailyReport[],
): StateSuggestion[] {
  const sorted = [...reports].sort((a, b) => a.date.localeCompare(b.date));
  const out: StateSuggestion[] = [];
  (plan.projects ?? []).forEach((pr, pi) => {
    const wss = pr.workstreams ?? [];
    wss.forEach((w, wi) => {
      let best: { state: WorkstreamState; pct?: number; date: string } | null = null;
      for (const r of sorted) {
        const rp = matchReportProject(pr, r);
        if (!rp) continue;
        const inf = inferWorkstream(w, wss, rp);
        if (!inf) continue;
        if (!best || STATE_RANK[inf.state] > STATE_RANK[best.state]) {
          best = { ...inf, date: r.date };
        } else if (inf.pct !== undefined && (best.pct === undefined || inf.pct > best.pct)) {
          best.pct = inf.pct;
        }
      }
      if (!best) return;

      // Luật KHÔNG hạ cấp: chỉ nhận khi tiến lên hạng; bằng hạng chỉ cập nhật % khi cao hơn.
      const from = w.state ?? 'todo';
      const curRank = STATE_RANK[from];
      const newRank = STATE_RANK[best.state];
      const curPct = workstreamPct(w);
      const sug: StateSuggestion = {
        pi,
        wi,
        project: pr.name,
        wsTitle: w.title,
        state: best.state,
        from,
        date: best.date,
      };
      if (newRank > curRank) {
        if (best.pct !== undefined) sug.progress = best.pct;
      } else if (newRank === curRank) {
        sug.state = from; // giữ nguyên trạng thái, chỉ có thể cập nhật %
        if (best.pct !== undefined && best.pct > curPct) sug.progress = best.pct;
        else return; // không có gì để cập nhật
      } else {
        return; // hạ cấp → bỏ
      }
      out.push(sug);
    });
  });
  return out;
}

// ---- Xem trước sync cho 1 báo cáo (chip trong editor Báo cáo ngày) ----

export interface SyncChip {
  /** Trạng thái báo cáo này suy ra cho nhánh. */
  state: WorkstreamState;
  /** Trạng thái nhánh đang lưu trong plan. */
  planState: WorkstreamState;
  wsTitle: string;
}
export interface ProjectSync {
  /** Tên dự án trong plan đã nối được. */
  planProject: string;
  /** Plan chỉ có 1 nhánh → chip ở hàng tên dự án; null = báo cáo chưa nhắc gì tới nhánh. */
  whole: SyncChip | null;
  /** Plan nhiều nhánh → chip theo dòng '#' (khoá = chỉ số dòng thô); 'none' = nhánh không có trong plan. */
  sections: Map<number, SyncChip | 'none'>;
  /** Dòng '->' được dùng làm mốc để xét Xong (chỉ số dòng thô). */
  goalLines: Set<number>;
}

// Cùng bộ luật suggestFromReports nhưng CHỈ xét 1 báo cáo: chip = trạng thái báo cáo này
// suy ra, chưa áp luật "lấy mức cao nhất trong tuần / không hạ cấp".
// Phần tử undefined = plan không có dự án nào nối được với dự án báo cáo đó.
export function reportSyncPreview(
  plan: WeeklyPlan,
  projects: ReportProject[],
): (ProjectSync | undefined)[] {
  const out: (ProjectSync | undefined)[] = projects.map(() => undefined);
  for (const pr of plan.projects ?? []) {
    const i = matchReportProjectIdx(pr, projects);
    // 2 dự án plan cùng nối vào 1 dự án báo cáo → chip theo dự án plan đứng trước.
    if (i < 0 || out[i]) continue;
    const wss = pr.workstreams ?? [];
    const single = wss.length === 1;
    const lines = parseBody(projects[i].body);
    const infs = wss.map((w) => inferFromLines(w, wss, lines));
    const chipAt = (wi: number): SyncChip | null => {
      const inf = infs[wi];
      return inf && { state: inf.state, planState: wss[wi].state ?? 'todo', wsTitle: wss[wi].title };
    };
    const goalLines = new Set(infs.flatMap((inf) => inf?.goalIdx ?? []));
    const sections = new Map<number, SyncChip | 'none'>();
    if (wss.length > 1) {
      for (const ln of lines) {
        if (ln.kind !== 'section') continue;
        const wi = sectionWsIndex(ln.text, wss);
        const chip = wi < 0 ? 'none' : chipAt(wi);
        if (chip) sections.set(ln.idx, chip);
      }
    }
    out[i] = { planProject: pr.name, whole: single ? chipAt(0) : null, sections, goalLines };
  }
  return out;
}

// ---- Tách báo cáo ngày theo nhánh (Copy báo cáo cho trang Manager) ----

export interface ReportChunk {
  /** Chỉ số dự án trong báo cáo. */
  ri: number;
  /** Nhánh plan gợi ý; undefined = không xác định được nhánh. */
  pi?: number;
  wi?: number;
  /** Chữ của dòng '#' (bỏ marker); '' = lấy cả ô nhập hoặc phần trước dòng '#' đầu tiên. */
  section: string;
  /** Nguyên văn phần đó (giữ dòng '#', thụt lề), bỏ dòng trống đầu / cuối. */
  text: string;
  /** % ghi trong text báo cáo (cùng luật chip sync); undefined = không ghi %. */
  pct?: number;
  /** Form Tiến độ của phần này (khoá = `section`): % và Vướng mắc đã nhập. */
  formPct?: number;
  blocker?: string;
}

// Bỏ dòng trống đầu / cuối, giữ thụt lề dòng đầu.
const trimBlock = (lines: string[]) =>
  lines.join('\n').replace(/^(?:[ \t]*\n)+/, '').trimEnd();
const maxPct = (t: string) => {
  const ps = pctsOf(t.toLowerCase());
  return ps.length ? Math.max(...ps) : undefined;
};

// Mỗi dự án có nội dung → các phần theo nhánh plan của tuần:
// - Dự án plan 1 nhánh, hoặc ô nhập không có dòng '#' → cả ô là 1 phần (1 nhánh thì gán nhánh đó).
// - Nhiều nhánh → mỗi dòng '#' mở 1 phần, gán nhánh theo luật ghép tiêu đề như chip sync;
//   phần trước dòng '#' đầu tiên (nếu có chữ) là phần không có nhánh.
// - Dự án báo cáo không nối được với dự án nào của plan → 1 phần không có nhánh.
export function reportChunksForPlan(
  plan: WeeklyPlan | undefined,
  projects: ReportProject[],
): ReportChunk[] {
  const found: ReportChunk[] = [];
  // Dự án báo cáo → dự án plan (2 dự án plan cùng nối 1 dự án báo cáo → lấy dự án đứng trước).
  const planOf = new Map<number, number>();
  (plan?.projects ?? []).forEach((pr, pi) => {
    const i = matchReportProjectIdx(pr, projects);
    if (i >= 0 && !planOf.has(i)) planOf.set(i, pi);
  });
  projects.forEach((rp, ri) => {
    const raw = (rp.body ?? '').replace(/\r/g, '').split('\n');
    const whole = trimBlock(raw);
    if (!whole) return;
    const pi = planOf.get(ri);
    const wss = pi !== undefined ? (plan?.projects?.[pi]?.workstreams ?? []) : [];
    const hasSection = raw.some((l) => l.trim().startsWith('#'));
    if (pi === undefined || wss.length === 0) {
      found.push({ ri, section: '', text: whole, pct: maxPct(whole) });
      return;
    }
    if (wss.length === 1 || !hasSection) {
      const single = wss.length === 1;
      found.push({
        ri,
        ...(single ? { pi, wi: 0 } : { pi }),
        section: '',
        text: whole,
        pct: single ? inferFromLines(wss[0], wss, parseBody(whole))?.pct : maxPct(whole),
      });
      return;
    }
    // Nhiều nhánh: cắt theo dòng '#'.
    const parts: { head: string; lines: string[] }[] = [{ head: '', lines: [] }];
    for (const l of raw) {
      if (l.trim().startsWith('#')) parts.push({ head: l.trim().replace(/^#+\s*/, ''), lines: [l] });
      else parts[parts.length - 1].lines.push(l);
    }
    for (const part of parts) {
      const text = trimBlock(part.lines);
      if (!text) continue;
      const wi = part.head ? sectionWsIndex(part.head, wss) : -1;
      found.push({
        ri,
        pi,
        ...(wi >= 0 ? { wi } : {}),
        section: part.head,
        text,
        pct: wi >= 0 ? inferFromLines(wss[wi], wss, parseBody(text))?.pct : maxPct(text),
      });
    }
  });
  // Gắn giá trị form Tiến độ theo khoá phần.
  return found.map((c) => {
    const it = progressOf(projects[c.ri], c.section);
    return {
      ...c,
      ...(typeof it?.pct === 'number' ? { formPct: it.pct } : {}),
      ...(it?.blocker ? { blocker: it.blocker } : {}),
    };
  });
}

// ---- Copy danh sách release đã đạt mốc trong tuần ----

export interface ReleasedWs {
  project: string;
  wsTitle: string;
  milestoneText?: string;
  /** Items của nhánh (nội dung mục tiêu tuần) — làm content của mục khi copy. */
  items: string[];
  /** Ngày ĐẦU TIÊN báo cáo trong tuần suy ra done; undefined = done tay, không rõ ngày. */
  doneDate?: string;
  /** Text mục Timeline match được (chính là "app + phiên bản release" — dùng làm tiêu đề). */
  timelineText?: string;
  /** Vị trí match trong mục Timeline của plan; -1 = không match. */
  timelineIdx: number;
}

// Tách chuỗi thành token chữ/số (≥2 ký tự) — match tên app với text Timeline
// KHÔNG phụ thuộc thứ tự từ ("CalcAI iOS" khớp được "iOS CalcAI v1.0").
// (Export để PmContext dùng chung khi sync timeline theo thay đổi của task.)
export function tokensOf(s: string): string[] {
  return (s ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2);
}

// ---------- Match & dedup dòng Timeline (dùng chung cho MỌI đường ghi plan) ----------

// Regex version RELEASE trong nhãn timeline: "vX.Y" BẮT BUỘC có dấu chấm.
// (Cố ý — tên app có thể chứa "v+số" trần như "Music v2": đó là tên, không phải version.)
const TL_VERSION_RE = /v[0-9]\w*\.[\w.]*/gi;

/** Nhãn dòng timeline đã chứa version release chưa? */
export function timelineRowHasVersion(release: string): boolean {
  return /v[0-9]\w*\./i.test(release);
}

// Version trong nhãn timeline ("Music v2 v1.62" → "v1.62" — lấy match cuối,
// version release luôn đứng sau tên app).
function timelineVersionOf(release: string): string {
  const all = release.match(TL_VERSION_RE);
  return (all?.[all.length - 1] ?? '').replace(/\.$/, '');
}

/** Dòng timeline `release` có phải mốc của (app, version) không?
 * - token TÊN APP phải khớp đủ (không phụ thuộc thứ tự từ);
 * - version đã biết: nhận dòng ĐÚNG version hoặc dòng CHƯA có version (dòng sinh ra
 *   lúc task chưa điền version — caller NÂNG CẤP nhãn dòng đó thay vì thêm dòng mới,
 *   đây là nguồn gốc lỗi duplicate mốc release trước đây);
 * - version rỗng: chỉ nhận dòng không version (không dính nhầm mốc release khác của app). */
export function matchTimelineRow(release: string, appName: string, version: string): boolean {
  const rel = norm(release);
  if (!tokensOf(appName).every((k) => rel.includes(k))) return false;
  if (!timelineRowHasVersion(release)) return true;
  return !!version && rel.includes(norm(version));
}

/** Gom các dòng timeline trùng mốc — chốt chặn cuối cho mọi đường ghi plan:
 * - trùng khi cùng "base" (nhãn bỏ version) và cùng version → giữ dòng đầu;
 * - dòng KHÔNG version gộp vào dòng có version cùng base khi base đó chỉ có ĐÚNG
 *   1 version (≥2 version thì không đoán được thuộc mốc nào → giữ nguyên);
 * - khi gộp: nhãn lấy dòng có version, thứ ưu tiên dòng có version (day từ planDate
 *   của task chuẩn hơn), dòng đó trống thứ thì lấy của dòng kia;
 * - dòng nhãn rỗng giữ nguyên (dòng user vừa thêm chưa kịp gõ). */
export function dedupTimeline(list: PlanTimelineItem[]): PlanTimelineItem[] {
  const baseOf = (s: string) => norm(s.replace(TL_VERSION_RE, ' '));
  // Số version KHÁC NHAU theo base — quyết định dòng không version có được gộp không.
  const versByBase = new Map<string, Set<string>>();
  for (const t of list) {
    const b = baseOf(t.release);
    const v = norm(timelineVersionOf(t.release));
    if (!b || !v) continue;
    if (!versByBase.has(b)) versByBase.set(b, new Set());
    versByBase.get(b)!.add(v);
  }
  const out: PlanTimelineItem[] = [];
  const keyIdx = new Map<string, number>();
  for (const t of list) {
    const b = baseOf(t.release);
    if (!b) {
      out.push(t);
      continue;
    }
    let v = norm(timelineVersionOf(t.release));
    const vers = versByBase.get(b);
    if (!v && vers?.size === 1) v = [...vers][0]; // gộp dòng trần vào version duy nhất
    const key = `${b}|${v}`;
    const i = keyIdx.get(key);
    if (i === undefined) {
      keyIdx.set(key, out.length);
      out.push(t);
      continue;
    }
    const cur = out[i];
    const withVer = timelineRowHasVersion(cur.release)
      ? cur
      : timelineRowHasVersion(t.release)
        ? t
        : null;
    const release = withVer ? withVer.release : cur.release;
    const day = withVer?.day ? withVer.day : cur.day || t.day;
    if (release !== cur.release || day !== cur.day) out[i] = { day, release };
  }
  return out;
}

/** Đối chiếu timeline của plan với TASK NGUỒN của các nhánh (task = nguồn chân lý).
 * Timeline CHỈ chứa mốc của nhánh có milestone LOẠI RELEASE:
 * - nhánh milestone Release: dòng match sai thứ so với planDate → sửa (trong tuần →
 *   đúng thứ, ngoài tuần → trống); dòng chưa có version mà task có → nâng cấp nhãn;
 *   chưa có dòng → thêm; mỗi dòng chỉ nhận 1 task (app có 2 release không tranh nhau);
 * - nhánh KHÔNG có milestone Release (test/custom/không milestone): dòng match task
 *   nguồn là rác do luật cũ → XÓA;
 * - dòng gõ tay không match nhánh nào / task đã xóa → giữ nguyên;
 * - kết quả LUÔN dedup + sort theo dòng thời gian.
 * Trả về timeline mới nếu có thay đổi, null nếu đã khớp. */
export function reconcileTimeline(
  form: Pick<WeeklyPlan, 'weekStart' | 'weekEnd' | 'projects' | 'timeline'>,
  tasks: TaskItem[],
  apps: AppItem[],
  releaseKeys: Set<string>,
): PlanTimelineItem[] | null {
  let timeline = [...(form.timeline ?? [])];
  let changed = false;
  // Duyệt task nguồn của các nhánh, tách theo nhánh có milestone Release hay không.
  const eachSourceTask = (
    wantReleaseMs: boolean,
    fn: (t: TaskItem, appName: string) => void,
  ) => {
    for (const pr of form.projects ?? []) {
      for (const w of pr.workstreams ?? []) {
        const isRelMs = !!w.milestone && releaseKeys.has(w.milestone.type);
        if (isRelMs !== wantReleaseMs) continue;
        for (const tid of w.sourceTaskIds ?? []) {
          const t = tasks.find((x) => x.id === tid);
          if (!t) continue;
          const appName = (apps.find((a) => a.id === t.appId)?.name ?? pr.name).trim();
          if (appName) fn(t, appName);
        }
      }
    }
  };
  // Pass 1: xóa MỌI dòng match của nhánh không-Release TRƯỚC (cả dòng trần lẫn dòng
  // versioned trùng mốc); nếu task cũng thuộc nhánh Release, pass 2 sẽ thêm lại đúng thứ.
  eachSourceTask(false, (t, appName) => {
    const before = timeline.length;
    timeline = timeline.filter((x) => !matchTimelineRow(x.release, appName, t.version ?? ''));
    if (timeline.length !== before) changed = true;
  });
  // Pass 2: nhánh milestone Release — nâng cấp nhãn / sửa thứ / thêm dòng thiếu.
  const used = new Set<PlanTimelineItem>();
  eachSourceTask(true, (t, appName) => {
    const version = t.version ?? '';
    const inWeek =
      !!t.planDate && form.weekStart <= t.planDate && t.planDate <= form.weekEnd;
    const day = inWeek ? weekdayVN(t.planDate!) : '';
    const i = timeline.findIndex(
      (x) => !used.has(x) && matchTimelineRow(x.release, appName, version),
    );
    if (i >= 0) {
      let row = timeline[i];
      // Dòng chưa có version mà task đã có → nâng cấp nhãn (KHÔNG thêm dòng mới).
      // Guard includes: nhãn kiểu "Music v2" đã chứa sẵn version trần thì không nối thêm.
      if (
        version &&
        !timelineRowHasVersion(row.release) &&
        !norm(row.release).includes(norm(version))
      )
        row = { ...row, release: `${row.release} ${version}`.trim() };
      if (row.day !== day) row = { ...row, day };
      if (row !== timeline[i]) {
        timeline = timeline.map((x, xi) => (xi === i ? row : x));
        changed = true;
      }
      used.add(row);
    } else {
      const row = { day, release: `${appName} ${version}`.trim() };
      timeline = [...timeline, row];
      used.add(row);
      changed = true;
    }
  });
  // Dedup + sort là chốt chặn cuối — dòng rác cũ trùng mốc cũng được gom về 1.
  const result = sortTimeline(dedupTimeline(timeline));
  // Chỉ lệch thứ tự/trùng dòng (không đổi nội dung) cũng tính là thay đổi.
  if (JSON.stringify(result) !== JSON.stringify(form.timeline ?? [])) changed = true;
  return changed ? result : null;
}

/** Version trong text milestone ("Build release v1.60." → "v1.60"); không có → ''. */
export function msVersion(text: string): string {
  return (text.match(/v[0-9][\w.]*/i)?.[0] ?? '').replace(/\.$/, '');
}

/** Chữ của mốc build bản đầu tiên (xem trước plan, export bản chi tiết, Copy cho trang Manager). */
export const FIRST_BUILD_LABEL = 'Build bản đầu tiên';

/** Mốc "Build bản đầu tiên" của nhánh task mới (chốt 30/11/2026). TÍNH lúc hiển thị / export,
 *  không lưu vào plan → sửa Ngày kết thúc ở trang Task thì mọi nơi tự cập nhật.
 *  Điều kiện: nhánh chưa có milestone; loại khác Release và Test/Fix (loại tự thêm có chữ
 *  test / fix / bug cũng coi là Test/Fix); trạng thái Chưa làm / Đang làm / Pending (Testing =
 *  đã có bản build đầu tiên); có task nguồn còn tồn tại.
 *  Ngày = Ngày kết thúc sớm nhất của task nguồn ('' = chưa có ngày). null = không có mốc này. */
export function wsFirstBuild(
  w: PlanWorkstream,
  tasks: TaskItem[],
  releaseKeys: Set<string>,
): { date: string } | null {
  if (w.milestone || isReleaseWs(w, releaseKeys) || w.category === 'test') return null;
  if (/test|fix|bug/.test(catMeta(w.category).label.toLowerCase())) return null;
  const st = w.state ?? 'todo';
  if (st !== 'todo' && st !== 'doing' && st !== 'blocked') return null;
  const src = (w.sourceTaskIds ?? [])
    .map((id) => tasks.find((t) => t.id === id))
    .filter((t): t is TaskItem => !!t);
  if (src.length === 0) return null;
  return { date: src.map((t) => t.endDate ?? '').filter(Boolean).sort()[0] ?? '' };
}

/** Như wsFirstBuild nhưng TÍNH CẢ nhánh release (Loại Release / milestone Release) chưa
 *  Testing (chốt 07/12/2026: task release đang làm cũng có mốc build bản đầu tiên = Ngày kết
 *  thúc). Dùng cho khung xem trước plan + 2 bản export; Copy trang Manager vẫn dùng
 *  wsFirstBuild (giữ "Build release vX" + ngày release). Milestone KHÔNG phải release (Test/Fix…)
 *  → không có mốc. */
export function wsFirstBuildAll(
  w: PlanWorkstream,
  tasks: TaskItem[],
  releaseKeys: Set<string>,
): { date: string } | null {
  if (w.milestone && !releaseKeys.has(w.milestone.type)) return null;
  if (w.category === 'test' || /test|fix|bug/.test(catMeta(w.category).label.toLowerCase())) return null;
  const st = w.state ?? 'todo';
  if (st !== 'todo' && st !== 'doing' && st !== 'blocked') return null;
  const src = (w.sourceTaskIds ?? [])
    .map((id) => tasks.find((t) => t.id === id))
    .filter((t): t is TaskItem => !!t);
  if (src.length === 0) return null;
  return { date: src.map((t) => t.endDate ?? '').filter(Boolean).sort()[0] ?? '' };
}

/** Mốc build bản đầu tiên cho BẢN EXPORT (chốt 07/12/2026): chỉ giữ mốc có ngày trong tuần plan,
 *  ngày trước tuần (late = quá hạn — nhánh vẫn chưa Testing) hoặc chưa có ngày; mốc ở tuần sau
 *  → null (không ghi).
 *  Nhánh đã build (Testing / Xong) vẫn giữ mốc nếu ngày build nằm trong tuần plan (built = true),
 *  để xuất lại giữa tuần không mất mốc đã qua (chốt 25/12/2026); ngày ngoài tuần → null. */
export function wsFirstBuildInWeek(
  plan: Pick<WeeklyPlan, 'weekStart' | 'weekEnd'>,
  w: PlanWorkstream,
  tasks: TaskItem[],
  releaseKeys: Set<string>,
): { date: string; late: boolean; built: boolean } | null {
  const st = w.state ?? 'todo';
  const built = st === 'testing' || st === 'done';
  // Nhánh đã build: tính mốc như lúc chưa build (cùng luật loại / milestone / task nguồn).
  const fb = wsFirstBuildAll(built ? { ...w, state: 'doing' } : w, tasks, releaseKeys);
  if (!fb) return null;
  if (built) {
    const inWeek = !!fb.date && plan.weekStart <= fb.date && fb.date <= plan.weekEnd;
    return inWeek ? { date: fb.date, late: false, built: true } : null;
  }
  if (fb.date && fb.date > plan.weekEnd) return null;
  return { date: fb.date, late: !!fb.date && fb.date < plan.weekStart, built: false };
}

/** Task chưa xong của các app có trong plan, Ngày kết thúc nằm trong tuần plan nhưng KHÔNG thuộc
 *  nhánh nào — để nhắc trước khi export (chỉ đọc, không sửa plan). */
export function tasksMissingFromPlan(
  plan: Pick<WeeklyPlan, 'weekStart' | 'weekEnd' | 'projects'>,
  tasks: TaskItem[],
  doneStatus: string,
): TaskItem[] {
  const inPlan = new Set<string>();
  const appIds = new Set<string>();
  for (const p of plan.projects ?? []) {
    if (p.appId) appIds.add(p.appId);
    for (const w of p.workstreams ?? [])
      for (const id of w.sourceTaskIds ?? []) {
        inPlan.add(id);
        const a = tasks.find((t) => t.id === id)?.appId;
        if (a) appIds.add(a);
      }
  }
  return tasks
    .filter(
      (t) =>
        !!t.appId &&
        appIds.has(t.appId) &&
        !inPlan.has(t.id) &&
        t.status !== doneStatus &&
        !!t.endDate &&
        plan.weekStart <= t.endDate &&
        t.endDate <= plan.weekEnd,
    )
    .sort((a, b) => (a.endDate ?? '').localeCompare(b.endDate ?? ''));
}

/** Ngày mốc của 1 nhánh (ISO, '' = không có) để xếp nhánh gần nhất lên trên:
 *  mốc release có dòng timeline đã chọn thứ → ngày của thứ đó trong tuần plan;
 *  nhánh có mốc build bản đầu tiên → Ngày kết thúc (wsFirstBuild);
 *  còn lại → Ngày plan (release) sớm nhất của các task nguồn. */
export function wsMilestoneDate(
  plan: Pick<WeeklyPlan, 'weekStart' | 'weekEnd' | 'timeline'>,
  p: PlanProject,
  w: PlanWorkstream,
  tasks: TaskItem[],
  apps: AppItem[],
  releaseKeys: Set<string>,
): string {
  const src = (w.sourceTaskIds ?? [])
    .map((id) => tasks.find((t) => t.id === id))
    .filter((t): t is TaskItem => !!t);
  if (w.milestone && releaseKeys.has(w.milestone.type)) {
    const appName = (apps.find((a) => a.id === p.appId)?.name ?? p.name).trim();
    const vers = new Set([msVersion(w.milestone.text), ...src.map((t) => t.version ?? '').filter(Boolean)]);
    const row = appName
      ? (plan.timeline ?? []).find((x) => [...vers].some((v) => matchTimelineRow(x.release, appName, v)))
      : undefined;
    const iso = row ? dateOfWeekday(row.day, plan.weekStart, plan.weekEnd) : '';
    if (iso) return iso;
  }
  const fb = wsFirstBuild(w, tasks, releaseKeys);
  if (fb?.date) return fb.date;
  return src.map((t) => t.planDate ?? '').filter(Boolean).sort()[0] ?? '';
}

/** Bản plan với nhánh trong MỖI dự án xếp theo ngày mốc tăng dần (gần nhất lên trên),
 *  nhánh không có ngày xuống cuối, cùng ngày giữ thứ tự nhập. Chỉ dùng để HIỂN THỊ /
 *  EXPORT — không ghi vào dữ liệu (form editor giữ thứ tự người dùng tự sắp). */
export function sortPlanWorkstreamsByDate<T extends Pick<WeeklyPlan, 'weekStart' | 'weekEnd' | 'timeline' | 'projects'>>(
  plan: T,
  tasks: TaskItem[],
  apps: AppItem[],
  releaseKeys: Set<string>,
): T {
  const projects = (plan.projects ?? []).map((p) => {
    const ws = p.workstreams ?? [];
    if (ws.length < 2) return p;
    const keyed = ws.map((w, i) => ({ w, i, d: wsMilestoneDate(plan, p, w, tasks, apps, releaseKeys) }));
    keyed.sort((a, b) => (a.d && b.d ? a.d.localeCompare(b.d) : a.d ? -1 : b.d ? 1 : 0) || a.i - b.i);
    return { ...p, workstreams: keyed.map((k) => k.w) };
  });
  return { ...plan, projects };
}

/** Nhánh release nào trong plan ứng với 1 dòng timeline (để editor hiện "Khớp nhánh X").
 * Version lấy từ text milestone và từ task nguồn; null = dòng nhập tay / không khớp. */
export function timelineRowSource(
  release: string,
  projects: PlanProject[],
  apps: AppItem[],
  tasks: TaskItem[],
  releaseKeys: Set<string>,
): { project: string; ws: string } | null {
  if (!release.trim()) return null;
  for (const pr of projects) {
    const appName = (apps.find((a) => a.id === pr.appId)?.name ?? pr.name).trim();
    if (!appName) continue;
    for (const w of pr.workstreams ?? []) {
      if (!w.milestone || !releaseKeys.has(w.milestone.type)) continue;
      const vers = new Set([msVersion(w.milestone.text)]);
      for (const tid of w.sourceTaskIds ?? []) {
        const v = tasks.find((t) => t.id === tid)?.version;
        if (v) vers.add(v);
      }
      if ([...vers].some((v) => matchTimelineRow(release, appName, v)))
        return { project: pr.name, ws: w.title };
    }
  }
  return null;
}

// Khoá so khớp tên (giữ dấu tiếng Việt — normName bỏ ký tự ngoài a-z0-9).
const keyText = (s: string) => (s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

/** Lấy state/progress MỚI NHẤT (đã đổi ở Tổng quan / sync task trong lúc editor đang mở)
 * đè lên form trước khi lưu, để Lưu ở editor không ghi đè trạng thái bằng bản cũ lúc mở.
 * Khớp nhánh theo: dự án (appId, thiếu thì tên) + tiêu đề nhánh + task nguồn; nhiều nhánh
 * trùng khoá thì khớp lần lượt theo thứ tự. Nhánh không khớp (mới thêm / vừa đổi tên) giữ
 * nguyên giá trị trong form. */
export function mergeLatestState(
  projects: PlanProject[],
  latest: PlanProject[] | undefined,
): PlanProject[] {
  if (!latest) return projects;
  const wsKey = (pr: PlanProject, w: PlanWorkstream) =>
    `${pr.appId || `n:${keyText(pr.name)}`}|${keyText(w.title)}|${(w.sourceTaskIds ?? []).join(',')}`;
  const pool = new Map<string, PlanWorkstream[]>();
  for (const pr of latest)
    for (const w of pr.workstreams ?? []) {
      const k = wsKey(pr, w);
      if (!pool.has(k)) pool.set(k, []);
      pool.get(k)!.push(w);
    }
  return projects.map((pr) => ({
    ...pr,
    workstreams: (pr.workstreams ?? []).map((w) => {
      const src = pool.get(wsKey(pr, w))?.shift();
      if (!src) return w;
      const next: PlanWorkstream = { ...w };
      delete next.state;
      delete next.progress;
      delete next.mgrTaskId;
      if (src.state) next.state = src.state;
      if (typeof src.progress === 'number') next.progress = src.progress;
      // TaskID trang Manager chỉ ghép ở dialog riêng (editor không sửa) → luôn lấy bản trong DB.
      if (src.mgrTaskId) next.mgrTaskId = src.mgrTaskId;
      return next;
    }),
  }));
}

// Điểm match nhánh release ↔ mục Timeline: tổng ký tự token khớp (bắt buộc có
// token TÊN APP khớp); frac = tỉ lệ token app khớp trọn — để "WF3" ưu tiên đúng
// mục "WF3 v2.1" thay vì "WF3_Radar v1" và ngược lại.
function tlMatchScore(
  r: ReleasedWs,
  tlNorm: string,
): { score: number; frac: number } {
  const appTokens = tokensOf(r.project);
  let appHit = 0;
  let score = 0;
  for (const t of appTokens)
    if (tlNorm.includes(t)) {
      appHit += t.length;
      score += t.length;
    }
  if (appHit === 0) return { score: 0, frac: 0 };
  for (const t of tokensOf(`${r.milestoneText ?? ''} ${r.wsTitle}`))
    if (tlNorm.includes(t)) score += t.length;
  const appTotal = appTokens.reduce((s, t) => s + t.length, 0) || 1;
  return { score, frac: appHit / appTotal };
}

// Các nhánh release đã done của plan, kèm ngày done suy từ báo cáo trong tuần.
// Sắp xếp: theo thứ tự mục Timeline của plan trước; nhánh không match Timeline
// xếp sau, theo ngày done tăng dần (không rõ ngày → cuối).
export function releasedInWeek(
  plan: WeeklyPlan,
  reports: DailyReport[],
  releaseKeys: Set<string> = new Set(['release']),
): ReleasedWs[] {
  const weekReports = reportsInWeek(reports, plan);
  const out: ReleasedWs[] = [];
  (plan.projects ?? []).forEach((pr) => {
    const wss = pr.workstreams ?? [];
    wss.forEach((w) => {
      if (!isReleaseWs(w, releaseKeys) || (w.state ?? 'todo') !== 'done') return;
      // Ngày done = ngày đầu tiên báo cáo suy ra done cho nhánh (cùng bộ luật sync).
      let doneDate: string | undefined;
      for (const r of weekReports) {
        const rp = matchReportProject(pr, r);
        if (!rp) continue;
        if (inferWorkstream(w, wss, rp)?.state === 'done') {
          doneDate = r.date;
          break;
        }
      }
      out.push({
        project: pr.name,
        wsTitle: w.title,
        milestoneText: w.milestone?.text,
        items: (w.items ?? []).filter((it) => it.trim()),
        doneDate,
        timelineIdx: -1,
      });
    });
  });

  // Gán mục Timeline theo thứ tự: mỗi mục nhận nhánh CHƯA gán có điểm cao nhất
  // (điểm bằng nhau → ưu tiên khớp trọn tên app). Mỗi nhánh chỉ nhận 1 mục.
  (plan.timeline ?? []).forEach((t, ti) => {
    const raw = t.release.trim();
    const tlNorm = norm(t.release);
    if (!tlNorm) return;
    let best: { r: ReleasedWs; score: number; frac: number } | null = null;
    for (const r of out) {
      if (r.timelineIdx !== -1) continue;
      const m = tlMatchScore(r, tlNorm);
      if (m.score === 0) continue;
      if (!best || m.score > best.score || (m.score === best.score && m.frac > best.frac))
        best = { r, ...m };
    }
    if (best) {
      best.r.timelineIdx = ti;
      best.r.timelineText = raw;
    }
  });

  return out.sort((a, b) => {
    if (a.timelineIdx !== b.timelineIdx) {
      if (a.timelineIdx === -1) return 1;
      if (b.timelineIdx === -1) return -1;
      return a.timelineIdx - b.timelineIdx;
    }
    return (
      (a.doneDate ?? '9999').localeCompare(b.doneDate ?? '9999') ||
      a.project.localeCompare(b.project)
    );
  });
}

// Text copy gửi team: header tuần + mỗi release done 1 MỤC — tiêu đề đánh số
// (ưu tiên text mục Timeline = app + phiên bản) + ngày done, content là items
// của nhánh đúng như nội dung mục tiêu tuần.
export function buildReleaseDoneText(
  plan: WeeklyPlan,
  reports: DailyReport[],
  releaseKeys: Set<string> = new Set(['release']),
): string | null {
  const rel = releasedInWeek(plan, reports, releaseKeys);
  if (rel.length === 0) return null;
  const blocks = rel.map((r, i) => {
    const title = r.timelineText || `${r.project} — ${r.milestoneText || r.wsTitle}`;
    const when = r.doneDate
      ? `✅ ${weekdayVN(r.doneDate)} (${formatDateVi(r.doneDate)})`
      : '✅ done (không rõ ngày)';
    // Giữ marker cấp bậc sẵn có của item; chỉ dòng trần mới thêm '- '.
    return [
      `${i + 1}. ${title} — ${when}`,
      ...r.items.map((it) => (hasMarker(it) ? it.trim() : `- ${it}`)),
    ].join('\n');
  });
  return [
    `🚀 Release tuần ${formatDateVi(plan.weekStart)} – ${formatDateVi(plan.weekEnd)}`,
    '',
    blocks.join('\n\n'),
  ].join('\n');
}
