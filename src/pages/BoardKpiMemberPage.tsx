// Trang leader xem log + chấm điểm KPI của 1 member (/board/kpi/:memberId).
// Nội dung dòng là của member (leader không sửa hộ — muốn sửa thì mở link share);
// leader chấm điểm qua popover, xóa dòng (kèm điểm), copy link share.
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { usePm } from '../context/PmContext';
import BoardNav from '../components/board/BoardNav';
import KpiLogTable from '../components/board/KpiLogTable';
import KpiScorePopover from '../components/board/KpiScorePopover';
import KpiLeaveDialog from '../components/board/KpiLeaveDialog';
import KpiEstPanel from '../components/board/KpiEstPanel';
import KpiReopenDialog from '../components/board/KpiReopenDialog';
import { useKpiSheet } from '../hooks/useKpiSheet';
import { isoLocal } from '../lib/pmDates';
import KpiStatusPanel from '../components/board/KpiStatusPanel';
import KpiDayReportDialog from '../components/board/KpiDayReportDialog';
import {
  entriesOfMonth,
  findReopenSuspects,
  missingReportDays,
  REOPEN_DELTA,
  type KpiEntry,
} from '../kpiTypes';

export default function BoardKpiMemberPage() {
  const { memberId = '' } = useParams();
  const navigate = useNavigate();
  const { members, meta, loading, syncKpiSheetMeta } = usePm();
  const member = members.find((m) => m.id === memberId);

  const [monthKey, setMonthKey] = useState(isoLocal(new Date()).slice(0, 7));
  const [scoring, setScoring] = useState<KpiEntry | null>(null);
  const [copied, setCopied] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [reopenOpen, setReopenOpen] = useState(false);
  // Báo cáo cuối ngày: dialog hiện trạng + ngày đang xem báo cáo (chỉ xem).
  const [statusOpen, setStatusOpen] = useState(false);
  const [reportDay, setReportDay] = useState<string | null>(null);
  const sheet = useKpiSheet(member?.token, undefined, monthKey);
  const today = isoLocal(new Date());
  const missingDays = useMemo(
    () => missingReportDays(entriesOfMonth(sheet.entries, monthKey), sheet.dayReports, today),
    [sheet.entries, sheet.dayReports, monthKey, today],
  );

  // Nghi vấn bug reopen trong tháng đang chọn (hook phải nằm TRÊN mọi early return).
  const reopenSuspects = useMemo(
    () => findReopenSuspects(sheet.entries, sheet.scores, sheet.reopenChecks, monthKey),
    [sheet.entries, sheet.scores, sheet.reopenChecks, monthKey],
  );

  // Đồng bộ snapshot danh mục (categories/projectNames/tên) sang sheet mỗi lần mở trang.
  useEffect(() => {
    if (member) syncKpiSheetMeta(member.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [member?.id]);

  if (loading && !member) {
    return (
      <div className="container">
        <BoardNav />
        <p className="muted">Đang tải…</p>
      </div>
    );
  }
  if (!member) {
    return (
      <div className="container">
        <BoardNav />
        <p className="muted empty">Không tìm thấy member này.</p>
        <Link to="/board/kpi" className="board-docs-link">
          ← Danh sách member
        </Link>
      </div>
    );
  }

  // Accept nhanh điểm tự chấm: 1 dòng không hỏi; nhiều dòng confirm kèm tổng điểm.
  const acceptEntries = (list: KpiEntry[]) => {
    const pending = list.filter((e) => !sheet.scores[e.id]);
    if (pending.length === 0) return;
    if (pending.length > 1) {
      const total = Number(
        pending
          .reduce((s, e) => s + (typeof e.selfDelta === 'number' ? e.selfDelta : 0), 0)
          .toFixed(2),
      );
      if (
        !window.confirm(
          `Chấp nhận ${pending.length} dòng theo điểm tự chấm (tổng điểm ${total >= 0 ? '+' : ''}${total})?`,
        )
      )
        return;
    }
    sheet.setScoresBulk(
      pending.map((e) => ({
        entryId: e.id,
        score: {
          delta: typeof e.selfDelta === 'number' ? e.selfDelta : 0,
          reason: 'Chấp nhận điểm tự chấm',
        },
      })),
    );
  };

  const shareUrl = `${window.location.origin}/share/kpi/${member.token}`;
  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      window.prompt('Copy link thủ công:', shareUrl);
    }
  };

  return (
    <div className="container">
      <BoardNav />

      <div className="cal-header">
        <Link to="/board/kpi" className="board-docs-link">
          ← Danh sách member
        </Link>
        <strong className="cal-title">
          {member.active ? '👤' : '🔒'} {member.name}
        </strong>
        <div className="plan-toolbar">
          <button
            type="button"
            title="Task các app được gán cho member + bảng estimate của từng task"
            onClick={() => navigate(`/board/kpi/${member.id}/estimates`)}
          >
            📐 Estimate
          </button>
          <button
            type="button"
            className={missingDays.length > 0 ? 'kpi-reopen-alert' : undefined}
            title="Hiện trạng task theo mốc từ báo cáo cuối ngày của member + ngày thiếu báo cáo"
            onClick={() => setStatusOpen(true)}
          >
            📝 Báo cáo cuối ngày{missingDays.length > 0 ? ` (thiếu ${missingDays.length})` : ''}
          </button>
          <button
            type="button"
            className={reopenSuspects.length > 0 ? 'kpi-reopen-alert' : undefined}
            title="Quét ticket fix bugs bị log nhiều lần trong tháng — nghi bị reopen"
            onClick={() => setReopenOpen(true)}
          >
            🐞 Rà soát reopen{reopenSuspects.length > 0 ? ` (${reopenSuspects.length})` : ''}
          </button>
          <button type="button" onClick={() => setLeaveOpen(true)}>
            🏖 Nghỉ phép{sheet.leaves.length > 0 ? ` (${sheet.leaves.length})` : ''}
          </button>
          <button type="button" onClick={onCopy} title={shareUrl}>
            {copied ? '✓ Đã copy' : '📋 Copy link share'}
          </button>
        </div>
      </div>

      {!member.active && (
        <p className="warn kpi-locked-banner">
          🔒 Trang của member đang bị khóa — member chỉ xem, không log thêm được.
        </p>
      )}

      {sheet.state === 'loading' && <p className="muted">Đang tải log…</p>}
      {sheet.state === 'notfound' && (
        <p className="warn">
          Không đọc được sheet KPI (node có thể đã bị xóa). Thử "🔁 Đổi link" ở danh sách
          member để tạo lại.
        </p>
      )}
      <KpiEstPanel memberId={memberId} />

      {sheet.state === 'ready' && (
        <KpiLogTable
          mode="leader"
          entries={sheet.entries}
          scores={sheet.scores}
          monthKey={monthKey}
          onMonthChange={setMonthKey}
          categories={sheet.meta?.categories ?? []}
          projectNames={sheet.meta?.projectNames ?? []}
          leaves={sheet.leaves}
          weekPlans={sheet.weekPlans}
          onScoreClick={setScoring}
          onAcceptEntries={acceptEntries}
          onDeleteWithScore={sheet.deleteEntryWithScore}
          dayReports={sheet.dayReports}
          onOpenDayReport={setReportDay}
        />
      )}

      {statusOpen && (
        <KpiStatusPanel
          memberName={member.name}
          reports={sheet.dayReports}
          missingDays={missingDays}
          monthKey={monthKey}
          onOpenDay={(d) => {
            setStatusOpen(false);
            setReportDay(d);
          }}
          onClose={() => setStatusOpen(false)}
        />
      )}

      {/* Leader chỉ xem báo cáo cuối ngày (nội dung là của member). */}
      {reportDay && (
        <KpiDayReportDialog
          date={reportDay}
          dayEntries={sheet.entries.filter((e) => e.date === reportDay)}
          tasks={sheet.tasks}
          categories={sheet.meta?.categories ?? []}
          reports={sheet.dayReports}
          readOnly
          onClose={() => setReportDay(null)}
        />
      )}

      {reopenOpen && (
        <KpiReopenDialog
          monthKey={monthKey}
          suspects={reopenSuspects}
          onConfirm={(s) =>
            sheet.setScore(s.latest.id, {
              delta: REOPEN_DELTA,
              reason: 'Bug reopen (đã rà soát)',
              ruleKey: 'fixbug',
            })
          }
          onDismiss={(s) => sheet.dismissReopen(s.latest.id)}
          onClose={() => setReopenOpen(false)}
        />
      )}

      {leaveOpen && (
        <KpiLeaveDialog
          memberName={member.name}
          leaves={sheet.leaves}
          onAdd={sheet.addLeave}
          onDelete={sheet.deleteLeave}
          onClose={() => setLeaveOpen(false)}
        />
      )}

      {scoring && (
        <KpiScorePopover
          entry={scoring}
          current={sheet.scores[scoring.id]}
          rules={meta.kpiRules}
          onSave={(s) => sheet.setScore(scoring.id, s)}
          onClear={() => sheet.clearScore(scoring.id)}
          onClose={() => setScoring(null)}
        />
      )}
    </div>
  );
}
