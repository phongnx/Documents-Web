// Khối "Tiến độ tuần" (cột trái trang Tổng quan, redesign 18/12/2026): tóm tắt Mục tiêu tuần +
// Nhánh chưa Xong, chip lọc (Chưa Xong / Mục tiêu / Tất cả — nhớ lựa chọn trong localStorage),
// danh sách nhánh 1 hàng / nhánh với nút mở menu đổi trạng thái (ghi ngay, như dropdown cũ).
// Màu + icon trạng thái dùng chung với Plan tuần (ST_CLS / ST_ICON, tag pl-st).
import { useEffect, useMemo, useState } from 'react';
import { usePm, useReleaseKeys } from '../../context/PmContext';
import {
  catMeta,
  isGoalWs,
  isReleaseWs,
  WORKSTREAM_STATE_META,
  WORKSTREAM_STATES,
  workstreamPct,
  type PlanProject,
  type PlanWorkstream,
  type WeeklyPlan,
  type WorkstreamState,
} from '../../pmTypes';
import { planProgress } from '../../lib/planProgress';
import { ST_CLS, ST_ICON } from './PlanPreviewPane';
import { IcCheck, IcChevronDown, IcFlag, IcInfo, IcRocket, IcSort, IcStDone, IcWarn } from './ksumIcons';

type Filter = 'open' | 'goal' | 'all';
const FILTER_KEY = 'board.overview.filter';

// Bộ lọc đã lưu; giá trị lạ / không đọc được localStorage → "Chưa Xong".
function readFilter(): Filter {
  try {
    const v = localStorage.getItem(FILTER_KEY);
    return v === 'goal' || v === 'all' || v === 'open' ? v : 'open';
  } catch {
    return 'open';
  }
}

/** Class màu thanh tiến độ theo mức: <50% vàng · 50–99% xanh dương · 100% xanh lá. */
export function levelCls(pct: number): string {
  return pct >= 100 ? ' is-full' : pct < 50 ? ' is-lo' : '';
}

/** Thanh tiến độ 6px + số % bên phải. */
export function OvBar({ pct, label }: { pct: number; label: string }) {
  return (
    <div className="ov-pbar">
      <div
        className={`ov-lp${levelCls(pct)}`}
        role="progressbar"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={label}
      >
        <span style={{ width: `${pct}%` }} />
      </div>
      <span className="ov-pbar-v">{pct}%</span>
    </div>
  );
}

// Thứ tự + màu trong thanh "Nhánh chưa Xong" (chưa Xong trước, Xong cuối).
const SUM_ORDER: WorkstreamState[] = ['doing', 'testing', 'blocked', 'todo', 'done'];
const SUM_COLOR: Record<WorkstreamState, string> = {
  doing: 'var(--base)',
  testing: 'var(--test)',
  blocked: 'var(--note)',
  todo: 'var(--border-strong)',
  done: 'var(--pos)',
};

interface Row {
  pi: number;
  wi: number;
  pr: PlanProject;
  w: PlanWorkstream;
  /** % dự án = trung bình % các nhánh (luật cũ). */
  avg: number;
  goal: boolean;
  rel: boolean;
}

export default function PlanProgressCard({ plan }: { plan: WeeklyPlan }) {
  const { setWorkstreamProgress } = usePm();
  const releaseKeys = useReleaseKeys();
  const [filter, setFilterState] = useState<Filter>(readFilter);
  // Menu trạng thái đang mở (khoá `pi:wi`).
  const [menu, setMenu] = useState<string | null>(null);

  const setFilter = (f: Filter) => {
    setFilterState(f);
    try {
      localStorage.setItem(FILTER_KEY, f);
    } catch {
      /* trình duyệt chặn localStorage → chỉ giữ trong phiên */
    }
  };

  const prog = useMemo(() => planProgress(plan, releaseKeys), [plan, releaseKeys]);

  // Mọi nhánh theo thứ tự cũ: dự án có nhánh release → có milestone → còn lại (ổn định trong nhóm).
  const rows = useMemo<Row[]>(() => {
    const rank = (wss: PlanWorkstream[]) =>
      wss.some((w) => isReleaseWs(w, releaseKeys)) ? 0 : wss.some((w) => !!w.milestone) ? 1 : 2;
    return (plan.projects ?? [])
      .map((pr, pi) => ({ pr, pi, wss: pr.workstreams ?? [] }))
      .sort((a, b) => rank(a.wss) - rank(b.wss))
      .flatMap(({ pr, pi, wss }) => {
        if (wss.length === 0) return [];
        const avg = Math.round(wss.reduce((s, w) => s + workstreamPct(w), 0) / wss.length);
        return wss.map((w, wi) => ({
          pi,
          wi,
          pr,
          w,
          avg,
          goal: isGoalWs(w, releaseKeys),
          rel: isReleaseWs(w, releaseKeys),
        }));
      });
  }, [plan, releaseKeys]);

  const doneCount = prog.counts.done;
  const openCount = prog.total - doneCount;
  const visible = rows.filter((r) =>
    filter === 'open' ? (r.w.state ?? 'todo') !== 'done' : filter === 'goal' ? r.goal : true,
  );

  // Đóng menu khi bấm ra ngoài / Esc (trả focus về nút).
  useEffect(() => {
    if (!menu) return;
    const anchor = () => document.querySelector<HTMLElement>(`[data-st="${menu}"]`);
    const onDown = (e: MouseEvent) => {
      if (!anchor()?.contains(e.target as Node)) setMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      anchor()?.querySelector('button')?.focus();
      setMenu(null);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menu]);

  // Đổi trạng thái 1 nhánh (ghi kèm % ngầm định, như dropdown cũ); chọn lại trạng thái đang có → không ghi.
  const pick = (r: Row, s: WorkstreamState) => {
    setMenu(null);
    if ((r.w.state ?? 'todo') === s) return;
    setWorkstreamProgress(plan.id, [
      { pi: r.pi, wi: r.wi, state: s, progress: WORKSTREAM_STATE_META[s].pct },
    ]);
  };

  const chip = (f: Filter, label: string, n: number) => (
    <button
      type="button"
      className={`kml-chip${filter === f ? ' is-sel' : ''}`}
      aria-pressed={filter === f}
      onClick={() => setFilter(f)}
    >
      {filter === f && <IcCheck size={16} />}
      {label} · {n}
    </button>
  );

  return (
    <section className="ov-card ov-week" aria-label="Nhánh trong plan tuần">
      <div className="ov-sum">
        <div>
          <span className="ov-sum-label">Mục tiêu tuần</span>
          {prog.goalTotal === 0 ? (
            <span className="ov-sum-hint">
              Chưa đặt mục tiêu tuần (nhánh release hoặc có milestone). Tiến độ tuần tính theo các
              mục tiêu này.
            </span>
          ) : (
            <>
              <div className="ov-big">
                <b>
                  {prog.goalDone}/{prog.goalTotal}
                </b>
                <span>đạt</span>
                <span className="ov-big-pct">
                  {prog.overallPct >= 100 && <IcStDone size={14} />}
                  {prog.overallPct}%
                </span>
              </div>
              <div
                className={`ov-lp${levelCls(prog.overallPct)}`}
                role="progressbar"
                aria-valuenow={prog.overallPct}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label="Mục tiêu tuần đã đạt"
              >
                <span style={{ width: `${prog.overallPct}%` }} />
              </div>
              <span className="ov-sum-hint">Nhánh release hoặc có milestone đã Xong</span>
            </>
          )}
        </div>
        <div>
          <span className="ov-sum-label">Nhánh chưa Xong</span>
          <div className="ov-big">
            <b>{openCount}</b>
            <span>/ {prog.total} nhánh</span>
          </div>
          <div
            className="ov-sb"
            role="img"
            aria-label={`${prog.total} nhánh: ${SUM_ORDER.map(
              (s) => `${WORKSTREAM_STATE_META[s].label} ${prog.counts[s]}`,
            ).join(', ')}`}
          >
            {SUM_ORDER.map((s) =>
              prog.counts[s] ? (
                <i key={s} style={{ flexGrow: prog.counts[s], background: SUM_COLOR[s] }} />
              ) : null,
            )}
          </div>
          <div className="ov-legend">
            {SUM_ORDER.map((s) => (
              <span key={s}>
                <i className="ov-sw" style={{ background: SUM_COLOR[s] }} />
                {WORKSTREAM_STATE_META[s].label} <b>{prog.counts[s]}</b>
              </span>
            ))}
          </div>
        </div>
      </div>

      <div className="ov-filter">
        <div className="ov-filter-chips" role="group" aria-label="Lọc nhánh">
          {chip('open', 'Chưa Xong', openCount)}
          {chip('goal', 'Mục tiêu', prog.goalTotal)}
          {chip('all', 'Tất cả', prog.total)}
        </div>
        <span className="ov-filter-order">
          <IcSort size={14} />
          Thứ tự plan: release → milestone → còn lại
        </span>
      </div>

      {/* Nhánh Xong đang ẩn (chỉ ở chip Chưa Xong) — đặt trên danh sách để thấy ngay. */}
      {filter === 'open' && doneCount > 0 && (
        <div className="ov-hidden">
          <IcStDone size={18} />
          <span>
            {doneCount} nhánh đã Xong đang ẩn
            {prog.goalDone > 0 ? `, gồm cả ${prog.goalDone} mục tiêu tuần` : ''}
          </span>
          <button type="button" className="kml-btn kml-btn-text" onClick={() => setFilter('all')}>
            Hiện
          </button>
        </div>
      )}

      {visible.length === 0 ? (
        <p className="ov-empty">
          {filter === 'open' ? 'Tất cả nhánh đã Xong.' : 'Chưa có mục tiêu tuần.'}
        </p>
      ) : (
        <ul className="ov-list">
          <li className="ov-row is-head" aria-hidden="true">
            <span>Dự án</span>
            <span>Nhánh</span>
            <span>Loại</span>
            <span>Tiến độ dự án</span>
            <span>Trạng thái</span>
          </li>
          {visible.map((r) => {
            const key = `${r.pi}:${r.wi}`;
            const st = r.w.state ?? 'todo';
            // "Tất cả": gom theo dự án — tên + % chỉ ở hàng đầu nhóm.
            const lead = filter !== 'all' || r.wi === 0;
            const cat = catMeta(r.w.category).label;
            const manualOff = st === 'done' && typeof r.w.progress === 'number' && r.w.progress < 100;
            return (
              <li key={key} className={`ov-row${lead ? '' : ' is-cont'}`}>
                <span className="ov-c-proj">{lead ? r.pr.name : ''}</span>
                <span className="ov-c-ws">
                  <span className="ov-ws-t">
                    {r.rel && <IcRocket size={14} />}
                    {r.w.title || 'Nhánh chưa đặt tên'}
                  </span>
                  {r.goal && r.w.milestone?.text && (
                    <span className="ov-ws-ms">
                      <IcFlag size={13} />
                      {r.w.milestone.text}
                    </span>
                  )}
                </span>
                <span className="ov-c-meta">
                  {r.pr.name} · {cat}
                </span>
                <span className="ov-c-cat">
                  {r.w.category === 'release' ? <span className="ov-cat-rel">{cat}</span> : cat}
                </span>
                <span className="ov-c-bar">
                  {lead && <OvBar pct={r.avg} label={`Tiến độ dự án ${r.pr.name}`} />}
                  {manualOff && (
                    <span className="ov-warn">
                      <IcWarn size={14} />% nhập tay {r.w.progress} ≠ Xong
                    </span>
                  )}
                </span>
                <span className="ov-c-st" data-st={key}>
                  <button
                    type="button"
                    className={`pl-st ov-st ${ST_CLS[st]}${st === 'done' && r.rel ? ' is-rel' : ''}`}
                    aria-haspopup="menu"
                    aria-expanded={menu === key}
                    aria-label={`Trạng thái ${r.pr.name} · ${r.w.title}: ${WORKSTREAM_STATE_META[st].label}. Đổi trạng thái`}
                    onClick={() => setMenu(menu === key ? null : key)}
                  >
                    {ST_ICON[st]({ size: 16 })}
                    <span>{WORKSTREAM_STATE_META[st].label}</span>
                    <IcChevronDown size={18} />
                  </button>
                  {menu === key && (
                    <div className="kml-menu ov-menu" role="menu" aria-label="Đổi trạng thái nhánh">
                      {WORKSTREAM_STATES.map((s) => (
                        <button
                          key={s}
                          type="button"
                          role="menuitemradio"
                          aria-checked={s === st}
                          className={`kml-menu-item ${ST_CLS[s]}${s === st ? ' is-cur' : ''}`}
                          onClick={() => pick(r, s)}
                        >
                          {ST_ICON[s]({ size: 16 })}
                          <span>
                            {WORKSTREAM_STATE_META[s].label}
                            <small>{WORKSTREAM_STATE_META[s].pct}%</small>
                          </span>
                          {s === st && <IcCheck size={16} />}
                        </button>
                      ))}
                    </div>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      <div className="ov-week-foot">
        <p className="ov-rule">
          <IcInfo size={14} />
          Đổi trạng thái đặt lại % nhánh theo luật: Chưa làm 0 · Đang làm 50 · Testing 80 · Xong
          100 · Pending 0.
        </p>
      </div>
    </section>
  );
}
