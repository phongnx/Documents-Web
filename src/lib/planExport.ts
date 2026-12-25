import {
  catMeta,
  isReleaseWs,
  isTrackedWs,
  sortTimeline,
  type PlanWorkstream,
  type TaskItem,
  type WeeklyPlan,
} from '../pmTypes';
import { isoLocal, weekdayVN } from './pmDates';
import { taskMilestoneDate } from './planAutofill';
import { FIRST_BUILD_LABEL, wsFirstBuildInWeek } from './planProgress';
import { escHtml as esc, parseItemLines, renderItemsHtml } from './planItems';

// Sinh 2 file HTML tĩnh từ 1 WeeklyPlan, bám sát 2 template mẫu trong docs/plan.
// Nội dung nhánh render theo cấp bậc marker (xem planItems.ts) — tiêu đề '#' in đậm
// đứng riêng, '- ' là đầu việc, '+ ' là ý con, dòng trần là phần tiếp của đầu việc trên.

// 'yyyy-mm-dd' → 'dd/mm/yyyy' | 'dd/mm'
function dmy(iso: string): string {
  const [y, m, d] = (iso || '').split('-');
  return y && m && d ? `${d}/${m}/${y}` : iso || '';
}
function dm(iso: string): string {
  const [, m, d] = (iso || '').split('-');
  return m && d ? `${d}/${m}` : iso || '';
}

const ROMAN = [
  'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X',
  'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI', 'XVII', 'XVIII', 'XIX', 'XX',
];
const roman = (i: number) => ROMAN[i] ?? String(i + 1);

// "Test" = nhánh không-release cần theo dõi (isTrackedWs): có milestone không-release, hoặc
// Loại nhánh khác Khác/Plan (Test/Fix, Development, Fix bugs…) dù chưa thêm milestone.
const isTestWs = (w: PlanWorkstream, releaseKeys: Set<string>) => isTrackedWs(w, releaseKeys);

// Các nhánh khớp `pick` gom theo DỰ ÁN: 1 dự án = 1 mục dù có nhiều nhánh/mốc. Dự án
// trùng tên (VD 1 nhập tay + 1 gắn app) cũng gộp làm 1; thứ tự = lần xuất hiện đầu tiên.
interface ProjectGroup {
  name: string;
  ws: PlanWorkstream[];
}
function groupByProject(
  projects: WeeklyPlan['projects'],
  pick: (w: PlanWorkstream) => boolean,
): ProjectGroup[] {
  const map = new Map<string, ProjectGroup>();
  for (const p of projects ?? []) {
    const ws = (p.workstreams ?? []).filter(pick);
    if (ws.length === 0) continue;
    const key = p.name.trim().toLowerCase().replace(/\s+/g, ' ');
    const g = map.get(key);
    if (g) g.ws.push(...ws);
    else map.set(key, { name: p.name.trim(), ws });
  }
  return [...map.values()];
}

// ---------- Mã release (version) của nhánh ----------
// Chỉ thêm lúc xuất file, KHÔNG sửa dữ liệu plan. Nguồn: version trong text milestone
// ("Build release v1.99"); không có thì version các task nguồn (không trùng, đúng thứ tự
// sourceTaskIds, VD "v1.64, v1.65"). Nhánh nhập tay / task không có version → ''.
const VERSION_RE = /\bv\d[\w.]*/i;
function srcVersions(w: PlanWorkstream, tasks?: TaskItem[]): string {
  const out: string[] = [];
  for (const tid of w.sourceTaskIds ?? []) {
    const v = (tasks ?? []).find((t) => t.id === tid)?.version?.trim();
    if (v && !out.includes(v)) out.push(v);
  }
  return out.join(', ');
}
function wsVersion(w: PlanWorkstream, tasks?: TaskItem[]): string {
  return w.milestone?.text.match(VERSION_RE)?.[0] ?? srcVersions(w, tasks);
}
// Text milestone kèm mã release: đã có 'vX' thì giữ nguyên, chưa có thì nối version task nguồn.
// (Export để Copy cho trang Manager dùng chung — dashboardExport.ts.)
export function msWithVersion(w: PlanWorkstream, tasks?: TaskItem[]): string {
  const text = (w.milestone?.text ?? '').trim();
  if (VERSION_RE.test(text)) return text;
  return [text, srcVersions(w, tasks)].filter(Boolean).join(' ');
}

// ---------- Template 1: bản chi tiết (mobile_team_weekly_plan) ----------

const DETAILED_CSS = `
    :root {
      --bg: #f4f7fb;
      --card: #ffffff;
      --text: #1f2937;
      --muted: #6b7280;
      --primary: #2563eb;
      --primary-dark: #1d4ed8;
      --line: #e5e7eb;
      --tag-bg: #eff6ff;
      --tag-text: #1d4ed8;
      --release-bg: #ecfdf5;
      --release-text: #047857;
      --test-bg: #fff7ed;
      --test-text: #c2410c;
      --research-bg: #f5f3ff;
      --research-text: #6d28d9;
      --shadow: 0 10px 25px rgba(15, 23, 42, 0.08);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0; padding: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
      background: var(--bg); color: var(--text); line-height: 1.6;
    }
    .page { max-width: 1120px; margin: 0 auto; padding: 40px 24px 56px; }
    .hero {
      background: linear-gradient(135deg, #1d4ed8 0%, #2563eb 55%, #60a5fa 100%);
      color: #ffffff; border-radius: 24px; padding: 36px 40px;
      box-shadow: var(--shadow); margin-bottom: 28px;
    }
    .hero .label {
      display: inline-block; padding: 6px 12px; border-radius: 999px;
      background: rgba(255, 255, 255, 0.16); font-size: 13px; font-weight: 600;
      letter-spacing: 0.02em; margin-bottom: 14px;
    }
    h1 { margin: 0 0 10px; font-size: 34px; line-height: 1.2; letter-spacing: -0.02em; }
    .hero p { margin: 0; color: rgba(255, 255, 255, 0.88); font-size: 16px; }
    .overview {
      display: grid; grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 16px; margin-bottom: 28px;
    }
    .metric {
      background: var(--card); border: 1px solid var(--line); border-radius: 18px;
      padding: 18px 20px; box-shadow: 0 6px 14px rgba(15, 23, 42, 0.04);
    }
    .metric strong {
      display: block; font-size: 28px; line-height: 1.1; color: var(--primary); margin-bottom: 6px;
    }
    .metric span { color: var(--muted); font-size: 14px; }
    .section-title { margin: 34px 0 16px; font-size: 22px; letter-spacing: -0.01em; }
    .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px; }
    .project-card {
      background: var(--card); border: 1px solid var(--line); border-radius: 20px;
      padding: 22px 24px; box-shadow: 0 8px 20px rgba(15, 23, 42, 0.05); break-inside: avoid;
    }
    .project-header {
      display: flex; align-items: flex-start; justify-content: space-between; gap: 16px;
      border-bottom: 1px solid var(--line); padding-bottom: 14px; margin-bottom: 16px;
    }
    .project-title { margin: 0; font-size: 20px; color: #111827; }
    .project-index {
      flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center;
      min-width: 36px; height: 36px; border-radius: 12px; background: var(--tag-bg);
      color: var(--tag-text); font-weight: 700; font-size: 14px;
    }
    .workstream { margin-top: 16px; }
    .workstream:first-of-type { margin-top: 0; }
    .workstream-title {
      display: inline-flex; align-items: center; gap: 8px; margin: 0 0 8px;
      font-size: 15px; font-weight: 700; color: #374151;
    }
    .badge {
      display: inline-flex; align-items: center; padding: 3px 9px; border-radius: 999px;
      background: var(--tag-bg); color: var(--tag-text); font-size: 12px; font-weight: 700; white-space: nowrap;
    }
    .badge.release-badge { background: var(--release-bg); color: var(--release-text); }
    .badge.test-badge { background: var(--test-bg); color: var(--test-text); }
    .badge.research-badge { background: var(--research-bg); color: var(--research-text); }
    ul { margin: 0; padding-left: 20px; }
    li { margin: 6px 0; }
    /* Cấp bậc nội dung nhánh: tiêu đề '#' đứng riêng, ý con thụt thêm, dòng nối tiếp nhạt hơn. */
    .item-head {
      margin: 12px 0 6px; font-weight: 700; font-size: 14.5px; color: #111827;
    }
    .item-head:first-child { margin-top: 0; }
    .item-arrow { margin: 10px 0 6px; font-weight: 600; color: var(--primary-dark); }
    ul.item-sub { margin: 4px 0 2px; padding-left: 18px; list-style: circle; }
    ul.item-sub > li { margin: 3px 0; color: #374151; }
    .item-cont {
      margin: 2px 0 2px 2px; color: var(--muted); font-size: 13.5px;
    }
    /* Chuỗi dài không khoảng trắng (URL…) phải bẻ dòng trong card, không tràn ra ngoài. */
    li, .milestone, .project-title, .workstream-title, .hero p, h1, .item-head, .item-cont {
      overflow-wrap: anywhere; word-break: break-word;
    }
    .milestone {
      margin-top: 12px; padding: 10px 12px; border-radius: 12px; font-weight: 700;
      font-size: 14px; display: inline-flex; align-items: center; gap: 8px;
    }
    .release { background: var(--release-bg); color: var(--release-text); }
    .test { background: var(--test-bg); color: var(--test-text); }
    .first-build { background: var(--research-bg); color: var(--research-text); }
    .summary-card {
      background: var(--card); border: 1px solid var(--line); border-radius: 20px;
      padding: 24px; box-shadow: 0 8px 20px rgba(15, 23, 42, 0.05); margin-top: 18px;
    }
    .summary-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 24px; }
    .summary-block h3 { margin: 0 0 10px; font-size: 17px; color: #111827; }
    .summary-list { margin-top: 8px; }
    .note {
      margin-top: 18px; padding: 14px 16px; border-radius: 14px; background: #f9fafb;
      border: 1px dashed var(--line); color: var(--muted); font-size: 14px;
    }
    footer { margin-top: 36px; color: var(--muted); font-size: 13px; text-align: center; }
    @media (max-width: 860px) {
      .overview, .grid, .summary-grid { grid-template-columns: 1fr; }
      .hero { padding: 28px 24px; }
      h1 { font-size: 28px; }
    }
    @media print {
      body { background: #ffffff; }
      .page { max-width: none; padding: 24px; }
      .hero, .project-card, .metric, .summary-card { box-shadow: none; }
      .grid, .summary-grid { grid-template-columns: 1fr; }
    }`;

export function buildDetailedHtml(
  plan: WeeklyPlan,
  releaseKeys: Set<string> = new Set(['release']),
  // Task nguồn (tùy chọn) — để gắn nhãn thứ cho mốc milestone KHÔNG phải release
  // (mốc non-release chỉ hiển thị trong file này, không vào Timeline release) và
  // nối mã release (version) vào milestone chưa ghi version.
  tasks?: TaskItem[],
): string {
  const projects = plan.projects ?? [];
  const allWs = projects.flatMap((p) => p.workstreams ?? []);
  // Mốc build bản đầu tiên (kể cả nhánh release, ngày = Ngày kết thúc task nguồn; chỉ mốc trong
  // tuần / quá hạn / chưa có ngày; nhánh đã Testing / Xong giữ mốc trong tuần, ghi "đã build" —
  // wsFirstBuildInWeek) — tính lúc xuất, không có trong dữ liệu plan. Nhánh có mốc này KHÔNG vào
  // nhóm build test.
  const firstBuildOf = (w: PlanWorkstream) => wsFirstBuildInWeek(plan, w, tasks ?? [], releaseKeys);
  const isTestOnly = (w: PlanWorkstream) => isTestWs(w, releaseKeys) && !firstBuildOf(w);
  // 2 ô release / test đếm theo DỰ ÁN (1 dự án nhiều mốc vẫn tính 1), khớp mục Milestone.
  const releaseCount = groupByProject(projects, (w) => isReleaseWs(w, releaseKeys)).length;
  const testCount = groupByProject(projects, isTestOnly).length;
  const planCount = allWs.filter((w) => w.category === 'plan').length;

  const cards = projects
    .map((p, i) => {
      const streams = (p.workstreams ?? [])
        .map((w) => {
          const meta = catMeta(w.category);
          const items = renderItemsHtml(w.items ?? [], '          ');
          const fb = firstBuildOf(w);
          // Nhánh release chưa Testing có cả 2 dòng: mốc release + mốc build bản đầu tiên.
          const ms =
            (w.milestone
              ? `\n          <div class="milestone ${isReleaseWs(w, releaseKeys) ? 'release' : 'test'}">→ ${esc(msWithVersion(w, tasks))}</div>`
              : '') +
            (fb
              ? `\n          <div class="milestone first-build">→ ${esc(FIRST_BUILD_LABEL)} (${
                  !fb.date
                    ? 'chưa có ngày'
                    : fb.built
                      ? `${esc(dm(fb.date))}, đã build`
                      : `dự kiến ${esc(dm(fb.date))}${fb.late ? ', quá hạn' : ''}`
                })</div>`
              : '');
          return `        <div class="workstream">
          <h4 class="workstream-title">${esc(w.title)} <span class="badge ${meta.badgeClass}">${esc(meta.label)}</span></h4>
${items}${ms}
        </div>`;
        })
        .join('\n\n');
      return `      <article class="project-card">
        <div class="project-header">
          <h3 class="project-title">${esc(p.name)}</h3>
          <span class="project-index">${roman(i)}</span>
        </div>

${streams}
      </article>`;
    })
    .join('\n\n');

  // Mục Milestone: 1 dòng / dự án, các mốc nối bằng '; ' — "Nhánh → mốc (thứ)".
  const msLine = (g: ProjectGroup, label: (w: PlanWorkstream) => string) =>
    `            <li><strong>${esc(g.name)}:</strong> ${g.ws.map(label).join('; ')}.</li>`;
  // Nhánh chưa có milestone (vào danh sách nhờ Loại nhánh) → mốc = tên Loại + version.
  const msOf = (w: PlanWorkstream) =>
    w.milestone
      ? msWithVersion(w, tasks)
      : [catMeta(w.category).label, srcVersions(w, tasks)].filter(Boolean).join(' ');
  const msText = (w: PlanWorkstream) =>
    w.title.trim() ? `${esc(w.title.trim())} → ${esc(msOf(w))}` : esc(msOf(w));
  const releaseGroups = groupByProject(
    projects,
    (w) => !!w.milestone && isReleaseWs(w, releaseKeys),
  );
  const releaseSummary = releaseGroups.map((g) => msLine(g, msText)).join('\n');
  // Nhãn thứ cho mốc non-release: từ mốc task nguồn (planDate/endDate) khi nằm trong tuần.
  const msDayLabel = (w: PlanWorkstream): string => {
    for (const tid of w.sourceTaskIds ?? []) {
      const t = (tasks ?? []).find((x) => x.id === tid);
      const d = t ? taskMilestoneDate(t) : '';
      if (d && plan.weekStart <= d && d <= plan.weekEnd) return weekdayVN(d);
    }
    return '';
  };
  const testGroups = groupByProject(projects, isTestOnly);
  const testSummary = testGroups
    .map((g) =>
      msLine(g, (w) => {
        const day = msDayLabel(w);
        return `${msText(w)}${day ? ` <em>(${esc(day)})</em>` : ''}`;
      }),
    )
    .join('\n');
  // Mốc build bản đầu tiên: "Nhánh → dd/mm (Thứ x)" — thứ chỉ khi ngày nằm trong tuần plan.
  const fbGroups = groupByProject(projects, (w) => !!firstBuildOf(w));
  const fbSummary = fbGroups
    .map((g) =>
      msLine(g, (w) => {
        const fb = firstBuildOf(w);
        const d = fb?.date ?? '';
        const inWeek = !!d && plan.weekStart <= d && d <= plan.weekEnd;
        const when = d
          ? `${esc(dm(d))}${inWeek ? ` <em>(${esc(weekdayVN(d))})</em>` : ''}${fb?.built ? ' <em>(đã build)</em>' : fb?.late ? ' <em>(quá hạn)</em>' : ''}`
          : '<em>chưa có ngày</em>';
        return w.title.trim() ? `${esc(w.title.trim())} → ${when}` : when;
      }),
    )
    .join('\n');
  const fbBlock = fbGroups.length
    ? `

        <div class="summary-block">
          <h3>Mốc build bản đầu tiên <span class="badge research-badge">${fbGroups.length}</span></h3>
          <ul class="summary-list">
${fbSummary}
          </ul>
        </div>`
    : '';

  const rangeFull = `${dmy(plan.weekStart)} – ${dmy(plan.weekEnd)}`;

  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Weekly Plan Mobile Team - ${esc(dm(plan.weekStart))} - ${esc(dmy(plan.weekEnd))}</title>
  <style>${DETAILED_CSS}
  </style>
</head>
<body>
  <main class="page">
    <section class="hero">
      <div class="label">Mobile Team Weekly Plan</div>
      <h1>Kế hoạch tuần ${esc(rangeFull)}</h1>
      <p>${esc(plan.description)}</p>
    </section>

    <section class="overview" aria-label="Tổng quan kế hoạch">
      <div class="metric"><strong>${projects.length}</strong><span>Nhóm dự án chính</span></div>
      <div class="metric"><strong>${releaseCount}</strong><span>Mốc build release</span></div>
      <div class="metric"><strong>${testCount}</strong><span>Nhóm có build test & fix bugs</span></div>
      <div class="metric"><strong>${planCount}</strong><span>Nhóm plan / hỗ trợ kỹ thuật</span></div>
    </section>

    <h2 class="section-title">Danh sách công việc theo dự án</h2>

    <section class="grid">
${cards}
    </section>

    <h2 class="section-title">Milestone cần theo dõi</h2>
    <section class="summary-card">
      <div class="summary-grid">
        <div class="summary-block">
          <h3>Mốc build release <span class="badge release-badge">${releaseGroups.length}</span></h3>
          <ul class="summary-list">
${releaseSummary}
          </ul>
        </div>

        <div class="summary-block">
          <h3>Nhóm build test & fix bugs <span class="badge test-badge">${testGroups.length}</span></h3>
          <ul class="summary-list">
${testSummary}
          </ul>
        </div>${fbBlock}
      </div>
    </section>

    <footer>
      Mobile Team Weekly Plan · ${esc(rangeFull)}
    </footer>
  </main>
</body>
</html>
`;
}

// ---------- Template 2: bản release/test (plan_team_mobile_release_test) ----------

const RELEASE_TEST_CSS = `
    :root {
      --bg: #f5f7fb;
      --card: #ffffff;
      --text: #1f2937;
      --muted: #6b7280;
      --primary: #2563eb;
      --primary-soft: #e8f0ff;
      --border: #e5e7eb;
      --release: #16a34a;
      --test: #f59e0b;
      --timeline: #7c3aed;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0; padding: 32px 16px; font-family: Arial, Helvetica, sans-serif;
      background: var(--bg); color: var(--text); line-height: 1.6;
    }
    .container { max-width: 980px; margin: 0 auto; }
    .header {
      padding: 28px 32px; margin-bottom: 24px;
      background: linear-gradient(135deg, #2563eb, #7c3aed); color: #ffffff;
      border-radius: 18px; box-shadow: 0 14px 35px rgba(37, 99, 235, 0.22);
    }
    .header h1 { margin: 0 0 8px; font-size: 30px; line-height: 1.25; }
    .header p { margin: 0; font-size: 16px; opacity: 0.92; }
    .section {
      margin-bottom: 24px; padding: 24px; background: var(--card);
      border: 1px solid var(--border); border-radius: 16px; box-shadow: 0 8px 24px rgba(15, 23, 42, 0.06);
    }
    .section-title {
      display: flex; align-items: center; gap: 10px; margin: 0 0 20px;
      font-size: 22px; line-height: 1.3;
    }
    .badge {
      display: inline-flex; align-items: center; justify-content: center;
      min-width: 34px; height: 34px; padding: 0 10px; color: #ffffff;
      border-radius: 999px; font-size: 14px; font-weight: 700;
    }
    .badge.release { background: var(--release); }
    .badge.test { background: var(--test); }
    .badge.timeline { background: var(--timeline); }
    .badge.other { background: #64748b; }
    .badge.first-build { background: #0891b2; }
    /* Mốc build bản đầu tiên của nhánh (ngày = Ngày kết thúc task nguồn). */
    .ws-branch .first-build { margin: 0 0 8px; color: #0e7490; font-weight: 700; }
    .ws-branch .first-build.is-late { color: #dc2626; }
    .fb-list { margin: 0; padding-left: 22px; }
    .fb-list em { color: var(--muted); font-style: normal; }
    .workstream {
      padding: 18px 18px 16px; margin-bottom: 16px; background: #fafafa;
      border: 1px solid var(--border); border-radius: 14px;
    }
    .workstream:last-child { margin-bottom: 0; }
    .workstream h3 { margin: 0 0 8px; font-size: 18px; color: #111827; }
    .sub-title { margin: 0 0 8px; color: var(--primary); font-weight: 700; }
    ul { margin: 0; padding-left: 22px; }
    li { margin: 4px 0; }
    /* Cấp bậc nội dung nhánh: tiêu đề '#' đứng riêng, ý con thụt thêm, dòng nối tiếp nhạt hơn. */
    .item-head { margin: 12px 0 6px; font-weight: 700; font-size: 16px; color: #111827; }
    .item-head:first-of-type { margin-top: 0; }
    .item-arrow { margin: 10px 0 6px; font-weight: 700; color: var(--primary); }
    ul.item-sub { margin: 4px 0 2px; padding-left: 18px; list-style: circle; }
    ul.item-sub > li { margin: 3px 0; color: #374151; }
    .item-cont { margin: 2px 0 2px 2px; color: var(--muted); font-size: 14px; }
    /* Chuỗi dài không khoảng trắng (URL…) phải bẻ dòng trong khối, không tràn ra ngoài. */
    li, .sub-title, .workstream h3, .timeline-release, .header h1, .item-head, .item-cont {
      overflow-wrap: anywhere; word-break: break-word;
    }
    /* 1 dự án nhiều nhánh: mỗi nhánh (dòng phụ + đầu việc) cách nhau 1 nhịp. */
    .ws-branch + .ws-branch { margin-top: 14px; }
    /* Nút copy nhanh nội dung khối (text thuần, đúng format gửi chat). */
    .copy-btn {
      margin-left: auto; padding: 6px 14px; border: 1px solid var(--border); border-radius: 999px;
      background: #ffffff; color: var(--primary); font: inherit; font-size: 14px; font-weight: 700;
      cursor: pointer;
    }
    .copy-btn:hover { background: var(--primary-soft); }
    .copy-btn.done { color: var(--release); border-color: var(--release); }
    /* Textarea nguồn copy: ẩn; chỉ hiện (đã bôi đen) khi trình duyệt chặn copy tự động. */
    .copy-src {
      display: block; width: 100%; min-height: 160px; margin: 0 0 16px; padding: 10px;
      border: 1px solid var(--border); border-radius: 10px; font: 13px/1.5 monospace; resize: vertical;
    }
    .copy-src[hidden] { display: none; }
    @media print { .copy-btn, .copy-src { display: none !important; } }
    .timeline-list {
      display: grid; grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 12px; padding: 0; list-style: none;
    }
    .timeline-item {
      padding: 16px; background: var(--primary-soft); border: 1px solid #dbeafe; border-radius: 14px;
    }
    .timeline-day { display: block; margin-bottom: 4px; color: var(--muted); font-size: 14px; font-weight: 700; }
    .timeline-release { display: block; color: #111827; font-size: 16px; font-weight: 700; }
    @media (max-width: 900px) { .timeline-list { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    @media (max-width: 760px) {
      body { padding: 20px 12px; }
      .header { padding: 24px 20px; }
      .header h1 { font-size: 24px; }
      .section { padding: 20px; }
      .timeline-list { grid-template-columns: 1fr; }
    }`;

// Dòng phụ của 1 nhánh trong bản release/test: milestone (kèm mã release), không có
// milestone thì tiêu đề nhánh (kèm version task nguồn nếu có).
const rtSub = (w: PlanWorkstream, tasks?: TaskItem[]) =>
  w.milestone?.text.trim()
    ? msWithVersion(w, tasks)
    : [w.title.trim(), srcVersions(w, tasks)].filter(Boolean).join(' ');

// Mốc build bản đầu tiên của 1 nhánh trong bản release/test (wsFirstBuild — cùng luật bản chi
// tiết / Copy trang Manager): text hiển thị + cờ quá hạn; null = nhánh không có mốc này.
type FirstBuildOf = (w: PlanWorkstream) => { text: string; date: string; late: boolean } | null;
function firstBuildFn(
  plan: WeeklyPlan,
  releaseKeys: Set<string>,
  tasks: TaskItem[] | undefined,
): FirstBuildOf {
  const today = isoLocal(new Date());
  return (w) => {
    // Kể cả nhánh release chưa Testing; bỏ mốc ở tuần sau (wsFirstBuildInWeek).
    const fb = wsFirstBuildInWeek(plan, w, tasks ?? [], releaseKeys);
    if (!fb) return null;
    const d = fb.date;
    if (!d) return { text: `${FIRST_BUILD_LABEL}: chưa có ngày`, date: '', late: false };
    const inWeek = plan.weekStart <= d && d <= plan.weekEnd;
    // Nhánh đã Testing / Xong (ngày build trong tuần): giữ mốc, không "dự kiến" / "quá hạn".
    if (fb.built)
      return { text: `${FIRST_BUILD_LABEL}: ${weekdayVN(d)} · ${dm(d)} (đã build)`, date: d, late: false };
    // Quá hạn: ngày trước tuần plan, hoặc trong tuần nhưng đã qua lúc xuất mà nhánh chưa Testing.
    const late = fb.late || d < today;
    return {
      text: `${FIRST_BUILD_LABEL}: dự kiến ${inWeek ? `${weekdayVN(d)} · ${dm(d)}` : dm(d)}${late ? ' (quá hạn)' : ''}`,
      date: d,
      late,
    };
  };
}

// 1 dự án trong bản release/test: h3 = "roman. project", mỗi nhánh = dòng phụ (+ mốc build bản
// đầu tiên) + đầu việc.
function rtProject(g: ProjectGroup, index: number, tasks: TaskItem[] | undefined, fbOf: FirstBuildOf): string {
  const branches = g.ws
    .map((w) => {
      const sub = rtSub(w, tasks);
      const subLine = sub ? `          <p class="sub-title">${esc(sub)}</p>\n` : '';
      const fb = fbOf(w);
      const fbLine = fb
        ? `          <p class="first-build${fb.late ? ' is-late' : ''}">→ ${esc(fb.text)}</p>\n`
        : '';
      const items = renderItemsHtml(w.items ?? [], '          ');
      return `        <div class="ws-branch">
${subLine}${fbLine}${items}
        </div>`;
    })
    .join('\n');
  return `      <article class="workstream">
        <h3>${roman(index)}. ${esc(g.name)}</h3>
${branches}
      </article>`;
}

// Text copy của 1 khối (format gửi chat): "Tiêu đề:" → dòng trống → "I. Dự án" + các dòng
// đầu việc đã bỏ marker; dự án cách nhau 1 dòng trống. Dự án có ≥ 2 nhánh trong khối thì
// thêm dòng "Dòng phụ:" (kèm mã release) trước đầu việc mỗi nhánh để các mốc không trộn
// vào nhau; dự án 1 nhánh thì mã release gắn vào dòng tên dự án ("III. Outlook, Hotmail v1.29").
function rtCopyText(
  heading: string,
  groups: ProjectGroup[],
  tasks: TaskItem[] | undefined,
  fbOf: FirstBuildOf,
): string {
  const blocks = groups.map((g, i) => {
    const multi = g.ws.length > 1;
    const ver = multi ? '' : wsVersion(g.ws[0], tasks);
    const lines = [`${roman(i)}. ${g.name}${ver ? ` ${ver}` : ''}`];
    for (const w of g.ws) {
      const sub = rtSub(w, tasks).replace(/:+$/, '');
      if (multi && sub) lines.push(`${sub}:`);
      const fb = fbOf(w);
      if (fb) lines.push(`→ ${fb.text}`);
      for (const n of parseItemLines(w.items ?? [])) lines.push(n.text);
    }
    return lines.join('\n');
  });
  return [`${heading}:`, '', blocks.join('\n\n')].join('\n');
}

// Nút Copy ở tiêu đề khối + textarea nguồn (ẩn). Khối rỗng → không có nút.
function rtCopyParts(
  heading: string,
  groups: ProjectGroup[],
  tasks: TaskItem[] | undefined,
  fbOf: FirstBuildOf,
): { btn: string; src: string } {
  if (groups.length === 0) return { btn: '', src: '' };
  return {
    btn: '<button type="button" class="copy-btn">Copy</button>',
    src: `      <textarea class="copy-src" hidden readonly aria-label="Nội dung copy">${esc(rtCopyText(heading, groups, tasks, fbOf))}</textarea>\n`,
  };
}

// Script nút Copy: clipboard API → không được (iframe/quyền) thì execCommand trên textarea →
// vẫn không được thì hiện textarea đã bôi đen để người xem tự Ctrl+C.
const RT_COPY_SCRIPT = `
    document.addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('.copy-btn') : null;
      if (!btn) return;
      var src = btn.closest('.section').querySelector('.copy-src');
      if (!src) return;
      function done() {
        src.hidden = true;
        btn.textContent = 'Đã copy';
        btn.classList.add('done');
        clearTimeout(btn._t);
        btn._t = setTimeout(function () {
          btn.textContent = 'Copy';
          btn.classList.remove('done');
        }, 1500);
      }
      function fallback() {
        // Giữ vị trí cuộn: textarea hiện ra rồi ẩn lại không được làm trang nhảy.
        var y = window.scrollY;
        src.hidden = false;
        src.focus({ preventScroll: true });
        src.select();
        var ok = false;
        try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
        if (ok) {
          done();
          window.scrollTo(0, y);
        } else btn.textContent = 'Bấm Ctrl+C để copy';
      }
      if (navigator.clipboard && navigator.clipboard.writeText)
        navigator.clipboard.writeText(src.value).then(done, fallback);
      else fallback();
    });`;

export function buildReleaseTestHtml(
  plan: WeeklyPlan,
  releaseKeys: Set<string> = new Set(['release']),
  // Task nguồn (tùy chọn) — để nối mã release (version) vào milestone chưa ghi version.
  tasks?: TaskItem[],
): string {
  // Dự án "Others" (việc chung, nghiên cứu team) không đưa vào bản gửi tester.
  const projects = (plan.projects ?? []).filter((p) => p.name.trim().toLowerCase() !== 'others');
  const fbOf = firstBuildFn(plan, releaseKeys, tasks);
  // Gom theo dự án: 1 dự án nhiều nhánh/mốc = 1 mục trong mỗi khối. Mỗi nhánh vào ĐÚNG 1
  // khối: release → Build Release; nhánh cần theo dõi (isTrackedWs) → Build Test; nhánh loại
  // Khác / Plan chưa có milestone mà đang Testing hoặc có bản build trong tuần (mốc build bản
  // đầu tiên trong tuần / quá hạn) → cũng Build Test (chốt 07/12/2026); còn lại → Khác /
  // Nghiên cứu — để file có đủ mọi nhánh.
  const buildsThisWeek = (w: PlanWorkstream) => {
    const fb = fbOf(w);
    return (w.state ?? 'todo') === 'testing' || (!!fb && !!fb.date);
  };
  const isTestBlock = (w: PlanWorkstream) =>
    !isReleaseWs(w, releaseKeys) && (isTestWs(w, releaseKeys) || buildsThisWeek(w));
  const isOther = (w: PlanWorkstream) => !isReleaseWs(w, releaseKeys) && !isTestBlock(w);
  const releaseGroups = groupByProject(projects, (w) => isReleaseWs(w, releaseKeys));
  const testGroups = groupByProject(projects, isTestBlock);
  const otherGroups = groupByProject(projects, isOther);
  const releaseWs = releaseGroups.map((g, i) => rtProject(g, i, tasks, fbOf));
  const testWs = testGroups.map((g, i) => rtProject(g, i, tasks, fbOf));
  const otherWs = otherGroups.map((g, i) => rtProject(g, i, tasks, fbOf));
  const releaseCopy = rtCopyParts('Build Release', releaseGroups, tasks, fbOf);
  const testCopy = rtCopyParts('Build Test & fix bugs', testGroups, tasks, fbOf);
  const otherCopy = rtCopyParts('Khác / Nghiên cứu', otherGroups, tasks, fbOf);

  // Mốc build bản đầu tiên: "Dự án · Nhánh → Thứ x · dd/mm", theo ngày (chưa có ngày cuối).
  const fbRows = projects
    .flatMap((p) =>
      (p.workstreams ?? []).map((w) => ({ p, w, fb: fbOf(w) })),
    )
    .filter((x): x is { p: (typeof projects)[number]; w: PlanWorkstream; fb: NonNullable<ReturnType<FirstBuildOf>> } => !!x.fb)
    .sort((a, b) => (a.fb.date || '9999').localeCompare(b.fb.date || '9999'));
  const fbList = fbRows
    .map(({ p, w, fb }) => {
      const who = [p.name.trim(), w.title.trim()].filter(Boolean).join(' · ');
      const when = fb.text.replace(`${FIRST_BUILD_LABEL}: `, '');
      return `        <li><strong>${esc(who)}</strong> → ${esc(when)}</li>`;
    })
    .join('\n');

  // Đánh số khối theo các khối có mặt (khối Khác / Mốc build chỉ hiện khi có nhánh).
  let no = 0;
  const badgeNo = () => ++no;

  // Sort theo dòng thời gian (plan cũ chưa lưu lại có thể đang lệch thứ tự).
  const timeline = sortTimeline(plan.timeline ?? [])
    .filter((t) => t.day.trim() || t.release.trim())
    .map(
      (t) => `        <li class="timeline-item">
          <span class="timeline-day">${esc(t.day)}</span>
          <span class="timeline-release">${esc(t.release)}</span>
        </li>`,
    )
    .join('\n');

  const range = `${dm(plan.weekStart)} - ${dmy(plan.weekEnd)}`;

  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Plan tuần ${esc(range)} - Team Mobile</title>
  <style>${RELEASE_TEST_CSS}
  </style>
</head>
<body>
  <main class="container">
    <header class="header">
      <h1>Plan tuần ${esc(range)} của Team Mobile</h1>
      <p>Kế hoạch build release, build test và timeline release trong tuần.</p>
    </header>

    <section class="section">
      <h2 class="section-title"><span class="badge release">${badgeNo()}</span>Build Release${releaseCopy.btn}</h2>
${releaseCopy.src}${releaseWs.join('\n\n') || '      <p>Chưa có mục release.</p>'}
    </section>

    <section class="section">
      <h2 class="section-title"><span class="badge test">${badgeNo()}</span>Build Test${testCopy.btn}</h2>
${testCopy.src}${testWs.join('\n\n') || '      <p>Chưa có mục test.</p>'}
    </section>
${
  otherWs.length
    ? `
    <section class="section">
      <h2 class="section-title"><span class="badge other">${badgeNo()}</span>Khác / Nghiên cứu${otherCopy.btn}</h2>
${otherCopy.src}${otherWs.join('\n\n')}
    </section>
`
    : ''
}${
  fbRows.length
    ? `
    <section class="section">
      <h2 class="section-title"><span class="badge first-build">${badgeNo()}</span>Mốc build bản đầu tiên</h2>
      <ul class="fb-list">
${fbList}
      </ul>
    </section>
`
    : ''
}
    <section class="section">
      <h2 class="section-title"><span class="badge timeline">${badgeNo()}</span>Timeline Release</h2>
      <ul class="timeline-list">
${timeline || '        <li class="timeline-item"><span class="timeline-release">Chưa có timeline.</span></li>'}
      </ul>
    </section>
  </main>
  <script>${RT_COPY_SCRIPT}
  </script>
</body>
</html>
`;
}
