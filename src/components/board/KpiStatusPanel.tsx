// Dialog "Báo cáo cuối ngày" phía leader (/board/kpi/:memberId): hiện trạng MỚI NHẤT của từng
// task theo mốc (gom từ báo cáo cuối ngày của tháng đang xem + tháng trước), nút Copy ra text
// để gửi tiếp, và danh sách ngày đã qua còn thiếu báo cáo (bấm mở báo cáo ngày đó).
import { useState } from 'react';
import { latestStatus, statusText, type KpiDayReport } from '../../kpiTypes';
import { weekdayVN } from '../../lib/pmDates';
import KpiDialog from './KpiDialog';
import { IcCopy, IcNote, IcRocket, IcWarn } from './ksumIcons';

interface Props {
  memberName: string;
  reports: Record<string, KpiDayReport>;
  /** Ngày đã qua còn thiếu báo cáo (tháng đang xem), mới nhất trước. */
  missingDays: string[];
  monthKey: string;
  onOpenDay: (date: string) => void;
  onClose: () => void;
}

const dm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

export default function KpiStatusPanel({
  memberName,
  reports,
  missingDays,
  monthKey,
  onOpenDay,
  onClose,
}: Props) {
  const rels = latestStatus(reports);
  const [copied, setCopied] = useState<'ok' | 'err' | null>(null);

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(statusText(rels, memberName));
      setCopied('ok');
    } catch {
      setCopied('err');
    }
    window.setTimeout(() => setCopied(null), 2000);
  };

  return (
    <KpiDialog
      title={`Báo cáo cuối ngày · ${memberName}`}
      subtitle="Hiện trạng mới nhất từng task theo mốc (tháng đang xem + tháng trước)"
      icon={<IcNote size={20} />}
      wide
      scrollBody
      onClose={onClose}
      actions={
        <>
          <button type="button" className="kml-btn kml-btn-text" onClick={onClose}>
            Đóng
          </button>
          <button
            type="button"
            className="kml-btn kml-btn-filled"
            disabled={rels.length === 0}
            onClick={() => void onCopy()}
          >
            <IcCopy size={18} />
            {copied === 'ok' ? 'Đã copy' : copied === 'err' ? 'Trình duyệt chặn copy' : 'Copy hiện trạng'}
          </button>
        </>
      }
    >
      <section className="kst-miss">
        <b>
          Ngày thiếu báo cáo · tháng {monthKey.slice(5)}/{monthKey.slice(0, 4)}:
        </b>{' '}
        {missingDays.length === 0 ? (
          <span className="kst-ok">không có</span>
        ) : (
          missingDays.map((d) => (
            <button key={d} type="button" className="kml-tag kdr-tag is-miss" onClick={() => onOpenDay(d)}>
              <IcWarn size={13} />
              {weekdayVN(d)} {dm(d)}
            </button>
          ))
        )}
      </section>

      {rels.length === 0 ? (
        <p className="kdr-note">Member chưa có báo cáo cuối ngày nào trong khoảng này.</p>
      ) : (
        rels.map((r) => (
          <section key={r.relKey} className="kdr-rel">
            <div className="kdr-rel-h">
              <IcRocket size={16} />
              <b>{r.relLabel}</b>
              <span className="kst-date">cập nhật {dm(r.date)}</span>
            </div>
            {r.tasks.map((t, i) => (
              <div key={i} className="kdr-task is-on">
                <div className="kdr-task-h">
                  <span className="kdr-title">{t.title}</span>
                  <span className="kst-date">{dm(t.date)}</span>
                </div>
                <div className="kdr-ro">
                  <b>
                    {t.phase} {t.pct}%
                  </b>
                  {t.build && <span>build {t.build}</span>}
                  {typeof t.bugsOpen === 'number' && <span>{t.bugsOpen} bug mở</span>}
                  {t.note && <p>{t.note}</p>}
                </div>
              </div>
            ))}
          </section>
        ))
      )}
    </KpiDialog>
  );
}
