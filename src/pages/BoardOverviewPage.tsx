// Trang Tổng quan (/board) — redesign 18/12/2026 (canvas "Tổng quan Bảng dự án"):
// đầu trang "Tiến độ tuần này" + nút Đồng bộ (chỉ plan tuần hiện tại) → 2 cột: khối Tiến độ tuần
// (PlanProgressCard) | cột số liệu 400px (Release tháng, Task chưa hoàn thành, App đã release).
// Chỉ ghi dữ liệu qua setWorkstreamProgress (đổi trạng thái nhánh / Đồng bộ), như bản cũ.
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { usePm } from '../context/PmContext';
import BoardNav from '../components/board/BoardNav';
import ImportDataButton from '../components/board/ImportDataButton';
import PlanProgressCard from '../components/board/PlanProgressCard';
import OverviewSyncDialog from '../components/board/OverviewSyncDialog';
import { EstSnackbar, useEstNotice } from '../components/board/EstSheetTable';
import {
  IcCalendar,
  IcInfo,
  IcList,
  IcPlus,
  IcRefresh,
  IcStDone,
  IcTimeline,
  IcWarn,
} from '../components/board/ksumIcons';
import { DONE_STATUS, statusMeta, WORKSTREAM_STATE_META, type StatusKind } from '../pmTypes';
import { relDate } from '../lib/pmSort';
import { currentWeek, isoLocal } from '../lib/pmDates';
import { formatDateVi, formatDayMonth } from '../lib/reportFormat';
import {
  pickCurrentPlan,
  reportsInWeek,
  suggestFromReports,
  type StateSuggestion,
} from '../lib/planProgress';

const RELEASE_TYPE = 'Release';
// Màu thanh trạng thái task theo nhóm (cùng màu với trạng thái nhánh của Plan tuần).
const KIND_COLOR: Record<StatusKind, string> = {
  done: 'var(--pos)',
  fixing: 'var(--test)',
  active: 'var(--base)',
  todo: 'var(--muted)',
};
const KIND_ORDER: StatusKind[] = ['done', 'fixing', 'active', 'todo'];
// Số app đã release hiện sẵn (còn lại mở rộng tại chỗ).
const RELEASED_PREVIEW = 5;

// Số ngày còn lại tính từ hôm nay tới hết weekEnd (bao gồm hôm nay).
function daysLeft(today: string, weekEnd: string): number {
  if (today > weekEnd) return 0;
  const a = new Date(today + 'T00:00:00');
  const b = new Date(weekEnd + 'T00:00:00');
  return Math.round((b.getTime() - a.getTime()) / 86400000) + 1;
}
const weekText = (start: string, end: string) => `${formatDayMonth(start)} – ${formatDateVi(end)}`;

interface StatusSlice {
  label: string;
  value: number;
  kind: StatusKind;
}
// Đếm theo tên trạng thái, xếp theo nhóm (KIND_ORDER) rồi số lượng giảm dần.
function slicesOf(statuses: string[]): StatusSlice[] {
  const m = new Map<string, number>();
  for (const s of statuses) m.set(s, (m.get(s) ?? 0) + 1);
  return [...m.entries()]
    .map(([label, value]) => ({ label, value, kind: statusMeta(label).kind }))
    .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || b.value - a.value);
}

function StackBar({ slices, label }: { slices: StatusSlice[]; label: string }) {
  return (
    <>
      <div
        className="ov-sb"
        role="img"
        aria-label={`${label}: ${slices.map((s) => `${s.value} ${s.label.toLowerCase()}`).join(', ')}`}
      >
        {slices.map((s) => (
          <i key={s.label} style={{ flexGrow: s.value, background: KIND_COLOR[s.kind] }} />
        ))}
      </div>
      <div className="ov-legend is-2col">
        {slices.map((s) => (
          <span key={s.label}>
            <i className="ov-sw" style={{ background: KIND_COLOR[s.kind] }} />
            {s.label} <b>{s.value}</b>
          </span>
        ))}
      </div>
    </>
  );
}

export default function BoardOverviewPage() {
  const { apps, tasks, plans, reports, loading, setWorkstreamProgress } = usePm();
  const { notice, notify } = useEstNotice();
  const [syncOpen, setSyncOpen] = useState(false);
  const [relAll, setRelAll] = useState(false);
  const today = isoLocal(new Date());

  const stats = useMemo(() => {
    const now = new Date();
    const ym = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const thisMonth = ym(now);
    const releases = tasks.filter((t) => t.type === RELEASE_TYPE);

    // Release 12 tháng gần nhất (theo ngày dự kiến, mọi trạng thái) + task Release của tháng này.
    const months: string[] = [];
    for (let i = 11; i >= 0; i--) months.push(ym(new Date(now.getFullYear(), now.getMonth() - i, 1)));
    const monthCount = new Map<string, number>(months.map((m) => [m, 0]));
    const monthStatuses: string[] = [];
    for (const t of releases) {
      const key = relDate(t).slice(0, 7);
      if (monthCount.has(key)) monthCount.set(key, (monthCount.get(key) ?? 0) + 1);
      if (key === thisMonth) monthStatuses.push(t.status);
    }
    const series = months.map((m) => ({ key: m, label: m.slice(5), value: monthCount.get(m) ?? 0 }));
    const y0 = months[0].slice(0, 4);
    const y1 = thisMonth.slice(0, 4);
    const range =
      y0 === y1 ? y1 : `${months[0].slice(5)}/${y0} – ${thisMonth.slice(5)}/${y1}`;
    const monthSlices = slicesOf(monthStatuses);
    const monthDone = monthStatuses.filter((s) => s === DONE_STATUS).length;

    // Task chưa hoàn thành (theo trạng thái) + số đã hoàn thành.
    const doneCount = tasks.filter((t) => t.status === DONE_STATUS).length;
    const openSlices = slicesOf(tasks.filter((t) => t.status !== DONE_STATUS).map((t) => t.status));

    // App đã release: Release đã hoàn thành + có ngày → bản mới nhất mỗi app (giữ luật cũ).
    type Released = { id: string; name: string; platform?: string; version?: string; date: string };
    const released: Released[] = [];
    for (const a of apps) {
      const done = releases
        .filter((t) => t.appId === a.id && t.status === DONE_STATUS && relDate(t))
        .sort((x, y) => relDate(y).localeCompare(relDate(x)));
      if (done[0])
        released.push({
          id: a.id,
          name: a.name,
          platform: a.platform,
          version: done[0].version,
          date: relDate(done[0]),
        });
    }
    released.sort((a, b) => b.date.localeCompare(a.date));

    return {
      thisMonth,
      series,
      range,
      monthTotal: monthStatuses.length,
      monthDone,
      monthSlices,
      total: tasks.length,
      doneCount,
      openSlices,
      released,
    };
  }, [apps, tasks]);

  const picked = pickCurrentPlan(plans, today);
  const plan = picked?.plan;
  const isCurrent = !!picked?.isCurrent;
  const weekReports = useMemo(() => (plan ? reportsInWeek(reports, plan) : []), [plan, reports]);
  const hasWs = !!plan?.projects?.some((p) => (p.workstreams ?? []).length > 0);
  const canSync = !!plan && isCurrent && hasWs;

  // Bấm Đồng bộ: không có gợi ý → snackbar; có → dialog chọn báo cáo.
  const onSync = () => {
    if (!plan || weekReports.length === 0) return;
    if (suggestFromReports(plan, weekReports).length === 0) {
      notify({ text: 'Báo cáo trong tuần không có thay đổi trạng thái nào' });
      return;
    }
    setSyncOpen(true);
  };
  const onApply = (sugs: StateSuggestion[]) => {
    if (!plan || sugs.length === 0) return;
    setWorkstreamProgress(
      plan.id,
      sugs.map((s) => ({
        pi: s.pi,
        wi: s.wi,
        state: s.state,
        progress: typeof s.progress === 'number' ? s.progress : WORKSTREAM_STATE_META[s.state].pct,
      })),
    );
    setSyncOpen(false);
    notify({ text: `Đã cập nhật ${sugs.length} nhánh theo báo cáo ngày` });
  };

  if (loading) {
    return (
      <div className="container">
        <BoardNav />
        <div className="ov-main" aria-busy="true" aria-label="Đang tải">
          <span className="ov-skel" style={{ width: 280, height: 56 }} />
          <div className="ov-cols">
            <span className="ov-skel" style={{ height: 520 }} />
            <div className="ov-side">
              <span className="ov-skel" style={{ height: 300 }} />
              <span className="ov-skel" style={{ height: 160 }} />
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (apps.length === 0 && tasks.length === 0) {
    return (
      <div className="container">
        <BoardNav />
        <div className="ov-main">
          <section className="ov-card ov-state">
            <span className="ov-state-ic">
              <IcList size={20} />
            </span>
            <h2>Chưa có app và task</h2>
            <p>Import file JSON hoặc thêm app đầu tiên để bắt đầu.</p>
            <div className="ov-state-act">
              <ImportDataButton />
              <Link to="/board/apps" className="kml-btn kml-btn-outlined">
                <IcPlus size={16} />
                Thêm app
              </Link>
            </div>
          </section>
        </div>
      </div>
    );
  }

  const cw = currentWeek();
  const maxMonth = Math.max(1, ...stats.series.map((s) => s.value));
  const relShown = relAll ? stats.released : stats.released.slice(0, RELEASED_PREVIEW);
  const openTotal = stats.total - stats.doneCount;

  return (
    <div className="container">
      <BoardNav />
      <main className="ov-main">
        <div className="ov-head">
          <div>
            <h1>Tiến độ tuần này</h1>
            <p className="ov-head-date">
              <IcCalendar size={16} />
              {plan
                ? `${weekText(plan.weekStart, plan.weekEnd)}${isCurrent ? ` · còn ${daysLeft(today, plan.weekEnd)} ngày` : ''}`
                : weekText(cw.start, cw.end)}
            </p>
          </div>
          {canSync && (
            <div className="ov-head-act">
              {weekReports.length > 0 ? (
                <span className="ov-head-note">
                  Dùng {weekReports.length} báo cáo ngày trong tuần
                </span>
              ) : (
                <span className="ov-head-note is-warn">
                  <IcInfo size={14} />
                  Chưa có báo cáo ngày nào trong tuần nên chưa đồng bộ được.
                </span>
              )}
              <button
                type="button"
                className="kml-btn kml-btn-filled"
                disabled={weekReports.length === 0}
                onClick={onSync}
              >
                <IcRefresh size={18} />
                Đồng bộ từ báo cáo
              </button>
            </div>
          )}
        </div>

        {plan && !isCurrent && (
          <div className="kml-banner ov-banner" role="status">
            <IcWarn size={20} />
            <span>
              Đang xem plan mới nhất: {weekText(plan.weekStart, plan.weekEnd)}. Tuần này chưa có
              plan nên không đồng bộ được.
            </span>
            <Link to="/board/plan" className="kml-btn kml-btn-outlined">
              Tạo plan tuần này
            </Link>
          </div>
        )}

        <div className="ov-cols">
          {!plan ? (
            <section className="ov-card ov-state">
              <span className="ov-state-ic">
                <IcCalendar size={20} />
              </span>
              <h2>Tuần {weekText(cw.start, cw.end)} chưa có plan</h2>
              <p>Tạo plan tuần ở trang Plan tuần, rồi đổi trạng thái nhánh ở đây.</p>
              <div className="ov-state-act">
                <Link to="/board/plan" className="kml-btn kml-btn-filled">
                  Mở Plan tuần
                </Link>
              </div>
            </section>
          ) : !hasWs ? (
            <section className="ov-card ov-state">
              <span className="ov-state-ic">
                <IcTimeline size={20} />
              </span>
              <h2>Plan tuần này chưa có nhánh</h2>
              <p>Thêm dự án và nhánh vào plan để theo dõi mục tiêu tuần.</p>
              <div className="ov-state-act">
                <Link to={`/board/plan/${plan.id}`} className="kml-btn kml-btn-filled">
                  Sửa plan
                </Link>
              </div>
            </section>
          ) : (
            <PlanProgressCard plan={plan} />
          )}

          <aside className="ov-side" aria-label="Số liệu task và release">
            <section className="ov-card">
              <div>
                <h2>
                  Release tháng {stats.thisMonth.slice(5)}/{stats.thisMonth.slice(0, 4)}
                </h2>
                <p className="ov-card-sub">Task loại Release có ngày dự kiến trong tháng</p>
              </div>
              {stats.monthTotal === 0 ? (
                <p className="ov-card-sub">Chưa có task Release nào dự kiến trong tháng.</p>
              ) : (
                <>
                  <div className="ov-big">
                    <b>{stats.monthDone}</b>
                    <span>/ {stats.monthTotal} dự kiến đã hoàn thành</span>
                  </div>
                  <StackBar slices={stats.monthSlices} label={`${stats.monthTotal} task Release tháng này`} />
                </>
              )}
              <div className="ov-sep" />
              <figure className="ov-chart">
                <figcaption>
                  Task Release theo tháng {stats.range} · theo ngày dự kiến, mọi trạng thái
                </figcaption>
                <div
                  className="ov-cols-chart"
                  role="img"
                  aria-label={`Task Release theo tháng: ${stats.series.map((s) => `${s.label}: ${s.value}`).join(', ')}`}
                >
                  {stats.series.map((s) => (
                    <div key={s.key} className={`ov-col${s.key === stats.thisMonth ? ' is-cur' : ''}`}>
                      <span>{s.value}</span>
                      <i style={{ height: `${Math.round((s.value / maxMonth) * 72)}px` }} />
                      <span>{s.label}</span>
                    </div>
                  ))}
                </div>
              </figure>
            </section>

            <section className="ov-card">
              <h2>Task chưa hoàn thành</h2>
              <div className="ov-big">
                <b>{openTotal}</b>
                <span>/ {stats.total} task</span>
              </div>
              {openTotal > 0 && <StackBar slices={stats.openSlices} label={`${openTotal} task chưa hoàn thành`} />}
              <span className="ov-done-line">
                <IcStDone size={16} />
                {stats.doneCount} task đã hoàn thành
                {stats.total > 0 ? ` · ${Math.round((stats.doneCount / stats.total) * 100)}%` : ''}
              </span>
            </section>

            <section className="ov-card">
              <div>
                <h2>App đã release</h2>
                <p className="ov-card-sub">
                  {stats.released.length} / {apps.length} app · bản mới nhất mỗi app, ngày dự kiến
                  (thiếu thì ngày kết thúc) như Lịch release
                </p>
              </div>
              {stats.released.length === 0 ? (
                <p className="ov-card-sub">Chưa có app nào release.</p>
              ) : (
                <ul className="ov-rel-list">
                  {relShown.map((r) => (
                    <li key={r.id}>
                      <span className="ov-rel-name">
                        <b>{r.name}</b>
                        <small>{[r.platform, r.version].filter(Boolean).join(' · ')}</small>
                      </span>
                      <span className="ov-rel-date">{formatDateVi(r.date)}</span>
                    </li>
                  ))}
                </ul>
              )}
              {stats.released.length > RELEASED_PREVIEW && (
                <button
                  type="button"
                  className="kml-btn kml-btn-text ov-more"
                  aria-expanded={relAll}
                  onClick={() => setRelAll((v) => !v)}
                >
                  {relAll ? 'Thu gọn' : `Hiện thêm ${stats.released.length - RELEASED_PREVIEW} app`}
                </button>
              )}
            </section>

            <p className="ov-links">
              Xem chi tiết và lọc ở <Link to="/board/tasks">Task</Link> · lịch mốc ở{' '}
              <Link to="/board/calendar">Lịch release</Link>
            </p>
          </aside>
        </div>
      </main>

      {syncOpen && plan && (
        <OverviewSyncDialog
          plan={plan}
          reports={weekReports}
          onClose={() => setSyncOpen(false)}
          onApply={onApply}
        />
      )}
      <EstSnackbar notice={notice} onClose={() => notify(null)} />
    </div>
  );
}
