// Dialog "Đồng bộ từ báo cáo" của trang Tổng quan (thay window.confirm cũ): chip chọn / bỏ chọn
// từng báo cáo ngày trong tuần (mặc định chọn hết), danh sách nhánh sẽ đổi tính lại theo các báo
// cáo được chọn — cùng luật suggestFromReports: trạng thái cao nhất, % lớn nhất, không hạ trạng thái.
// Plan đọc từ props (bản mới nhất của context) nên dữ liệu đổi lúc dialog mở thì gợi ý tự tính lại.
import { useMemo, useState } from 'react';
import KpiDialog from './KpiDialog';
import { ST_CLS, ST_ICON } from './PlanPreviewPane';
import { IcArrowRight, IcCheck, IcRefresh } from './ksumIcons';
import {
  WORKSTREAM_STATE_META,
  workstreamPct,
  type DailyReport,
  type WeeklyPlan,
  type WorkstreamState,
} from '../../pmTypes';
import { suggestFromReports, type StateSuggestion } from '../../lib/planProgress';
import { formatDayMonth, weekdayShort } from '../../lib/reportFormat';

interface Props {
  plan: WeeklyPlan;
  /** Báo cáo ngày trong tuần của plan (tăng dần theo ngày). */
  reports: DailyReport[];
  onClose: () => void;
  /** Ghi các gợi ý đang hiện (trang tự đóng dialog + báo snackbar). */
  onApply: (sugs: StateSuggestion[]) => void;
}

function StTag({ s }: { s: WorkstreamState }) {
  return (
    <span className={`pl-st ${ST_CLS[s]}`}>
      {ST_ICON[s]({ size: 14 })}
      {WORKSTREAM_STATE_META[s].label}
    </span>
  );
}

export default function OverviewSyncDialog({ plan, reports, onClose, onApply }: Props) {
  // Ngày báo cáo bị bỏ chọn (mặc định chọn hết).
  const [off, setOff] = useState<Set<string>>(() => new Set());
  const picked = useMemo(() => reports.filter((r) => !off.has(r.date)), [reports, off]);
  const sugs = useMemo(() => suggestFromReports(plan, picked), [plan, picked]);

  const toggle = (date: string) =>
    setOff((prev) => {
      const next = new Set(prev);
      if (next.has(date)) next.delete(date);
      else next.add(date);
      return next;
    });

  const changed = sugs.filter((s) => s.state !== s.from).length;
  const head =
    sugs.length === 0
      ? ''
      : changed === sugs.length
        ? `${sugs.length} nhánh sẽ đổi trạng thái`
        : `${sugs.length} nhánh sẽ cập nhật (${changed} đổi trạng thái, ${sugs.length - changed} chỉ đổi %)`;

  return (
    <KpiDialog
      title="Đồng bộ từ báo cáo?"
      subtitle="Mỗi nhánh lấy trạng thái cao nhất và % lớn nhất trong các báo cáo được chọn; không hạ trạng thái đã có."
      icon={<IcRefresh size={18} />}
      className="ov-sync-dlg"
      onClose={onClose}
      actions={
        <>
          <button type="button" className="kml-btn kml-btn-text" onClick={onClose}>
            Huỷ
          </button>
          <button
            type="button"
            className="kml-btn kml-btn-filled"
            disabled={sugs.length === 0}
            onClick={() => onApply(sugs)}
          >
            <IcCheck size={18} />
            Cập nhật {sugs.length} nhánh
          </button>
        </>
      }
    >
      <div className="ov-sync-days" role="group" aria-label="Báo cáo ngày dùng để đồng bộ">
        {reports.map((r) => {
          const on = !off.has(r.date);
          return (
            <button
              key={r.id}
              type="button"
              className={`kml-chip${on ? ' is-sel' : ''}`}
              aria-pressed={on}
              onClick={() => toggle(r.date)}
            >
              {on && <IcCheck size={16} />}
              {weekdayShort(r.date)} {formatDayMonth(r.date)}
            </button>
          );
        })}
      </div>
      {sugs.length === 0 ? (
        <p className="ov-sync-none">
          {picked.length === 0
            ? 'Chưa chọn báo cáo ngày nào.'
            : 'Không có nhánh nào đổi theo các báo cáo được chọn.'}
        </p>
      ) : (
        <>
          <p className="ov-sync-h">{head}</p>
          <ul className="ov-sync-list">
            {sugs.map((s) => {
              const w = plan.projects[s.pi]?.workstreams?.[s.wi];
              const newPct =
                typeof s.progress === 'number' ? s.progress : WORKSTREAM_STATE_META[s.state].pct;
              const oldPct = w ? workstreamPct(w) : 0;
              return (
                <li key={`${s.pi}:${s.wi}`}>
                  <span className="ov-sync-name">
                    <b>
                      {s.project} · {s.wsTitle}
                    </b>
                    {s.date && <small>báo cáo {formatDayMonth(s.date)}</small>}
                  </span>
                  <span className="ov-sync-chg">
                    {s.state !== s.from ? (
                      <>
                        <StTag s={s.from} />
                        <IcArrowRight size={16} />
                        <StTag s={s.state} />
                        <span className="ov-sync-pct">{newPct}%</span>
                      </>
                    ) : (
                      <>
                        <StTag s={s.state} />
                        <span className="ov-sync-pct">
                          {oldPct}% → {newPct}%
                        </span>
                      </>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </KpiDialog>
  );
}
