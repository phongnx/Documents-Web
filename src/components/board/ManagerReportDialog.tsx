// Dialog "Copy cho trang Manager" của 1 báo cáo ngày → nội dung dán vào mục Import báo cáo ngày
// (task.tohapp.com/mobile.php, định dạng Excel / Google Sheets, 5 cột Dự án · TaskID · Tiến độ ·
// Đầu việc · Vướng mắc). Mỗi phần '#' của dự án (dự án 1 nhánh: cả ô) là 1 dòng, TaskID lấy từ
// nhánh plan đã ghép; Tiến độ = form Tiến độ của báo cáo → % ghi trong text → % nhánh; Vướng mắc =
// form Tiến độ. Tiến độ / Vướng mắc chỉ xem (sửa ở form báo cáo — nút Sửa); dialog chỉ đổi TaskID
// cho lần copy. Không ghi gì vào báo cáo / trang Manager.
import { useMemo, useState } from 'react';
import { usePm } from '../../context/PmContext';
import KpiDialog from './KpiDialog';
import ManagerTaskIdDialog from './ManagerTaskIdDialog';
import { IcCopy, IcLink, IcWarn } from './ksumIcons';
import {
  buildManagerReportText,
  MGR_REPORT_MAX,
  mgrPlanWorkstreams,
  resolveDashboardRows,
  type MgrReportRow,
} from '../../lib/dashboardExport';
import { reportChunksForPlan } from '../../lib/planProgress';
import { formatDateVi, formatDayMonth } from '../../lib/reportFormat';
import { isoLocal, mondayOf } from '../../lib/pmDates';
import { downloadTextFile } from '../../lib/downloadHelpers';
import { workstreamPct, type DailyReport } from '../../pmTypes';

interface Props {
  /** Báo cáo cần copy (editor truyền bản đang sửa). */
  report: DailyReport;
  /** Editor đang có thay đổi chưa lưu → ghi chú vào thông báo. */
  unsaved?: boolean;
  onClose: () => void;
  onNotify: (text: string, error?: boolean) => void;
  /** Mở chỗ sửa form Tiến độ (editor: đóng dialog; danh sách: mở editor). */
  onEdit: () => void;
}

const PCT_SRC = { form: 'form', text: 'trong text', plan: '% nhánh' } as const;

export default function ManagerReportDialog({ report, unsaved, onClose, onNotify, onEdit }: Props) {
  const { plans, apps, tasks, meta } = usePm();
  const plan = plans.find((p) => p.weekStart <= report.date && report.date <= p.weekEnd);
  const [mapOpen, setMapOpen] = useState(false);
  // TaskID đổi tay cho lần copy này (khoá = phần).
  const [edits, setEdits] = useState<Record<string, string>>({});

  const list = useMemo(
    () =>
      plan
        ? mgrPlanWorkstreams({ plan, tasks, apps, rows: resolveDashboardRows(meta.dashboardRows, apps) })
        : [],
    [plan, tasks, apps, meta.dashboardRows],
  );
  const chunks = useMemo(() => reportChunksForPlan(plan, report.projects ?? []), [plan, report.projects]);

  // TaskID → tên dự án Manager + nhánh (để hiện trong dropdown và cột Dự án khi copy).
  const withId = list.filter((x) => x.w.mgrTaskId);
  const byId = new Map(withId.map((x) => [x.w.mgrTaskId!, x]));

  // Dòng xem trước (giá trị mặc định + phần đã sửa).
  const rows = chunks.map((c, i) => {
    const key = `c${i}`;
    const ws = c.pi !== undefined && c.wi !== undefined ? plan?.projects[c.pi]?.workstreams[c.wi] : undefined;
    const id = edits[key] ?? ws?.mgrTaskId ?? '';
    // Ưu tiên: form Tiến độ → % trong text → % nhánh trong plan.
    const [pct, src]: [number | undefined, keyof typeof PCT_SRC | undefined] =
      c.formPct !== undefined
        ? [c.formPct, 'form']
        : c.pct !== undefined
          ? [c.pct, 'text']
          : ws
            ? [workstreamPct(ws), 'plan']
            : [undefined, undefined];
    return {
      key,
      c,
      ws,
      id,
      pct,
      src,
      blocker: c.blocker ?? '',
      name: report.projects[c.ri]?.name.trim() || 'Dự án',
    };
  });

  // Gộp theo TaskID (Manager chặn trùng TaskID trong 1 lần nhập), giữ thứ tự xuất hiện.
  const included = rows.filter((r) => r.id);
  const badPct = included.filter((r) => r.pct === undefined);
  const merged: MgrReportRow[] = [];
  for (const r of included) {
    const prev = merged.find((m) => m.id === r.id);
    const pct = r.pct ?? 0;
    if (prev) {
      prev.pct = Math.max(prev.pct, pct);
      prev.result = `${prev.result}\n\n${r.c.text}`;
      prev.blocker = [prev.blocker, r.blocker.trim()].filter(Boolean).join('\n');
    } else {
      merged.push({
        project: byId.get(r.id)?.mgrName ?? r.name,
        id: r.id,
        pct,
        result: r.c.text,
        blocker: r.blocker.trim(),
      });
    }
  }
  const tooLong = merged.filter((m) => m.result.length > MGR_REPORT_MAX || m.blocker.length > MGR_REPORT_MAX);
  const mergedCount = included.length - merged.length;
  const skipped = rows.length - included.length;
  // Nhánh đã có TaskID nhưng báo cáo hôm nay không nhắc tới → trang Manager giữ nguyên.
  const usedIds = new Set(included.map((r) => r.id));
  const silent = withId.filter((x) => !usedIds.has(x.w.mgrTaskId!));
  const canCopy = merged.length > 0 && badPct.length === 0 && tooLong.length === 0;

  const notThisWeek = mondayOf(report.date) !== mondayOf(isoLocal(new Date()));
  const dateText = formatDateVi(report.date);

  const onCopy = async () => {
    if (!canCopy) return;
    const text = buildManagerReportText(merged);
    const tail = unsaved ? ' (bản đang sửa, chưa lưu)' : '';
    try {
      await navigator.clipboard.writeText(text);
      onNotify(`Đã copy ${merged.length} dòng báo cáo ${dateText} cho trang Manager${tail}`);
    } catch {
      const fileName = `manager_report_${report.date}.txt`;
      downloadTextFile(fileName, text, 'text/plain');
      onNotify(`Trình duyệt chặn copy, đã tải file ${fileName}${tail}`);
    }
    onClose();
  };

  if (mapOpen && plan) {
    return (
      <ManagerTaskIdDialog
        plan={plan}
        onClose={() => setMapOpen(false)}
        onSaved={(n) => onNotify(n ? `Đã lưu TaskID cho ${n} nhánh` : 'TaskID không đổi')}
      />
    );
  }

  const mapBtn = plan && (
    <button type="button" className="kml-btn kml-btn-text mrp-map" onClick={() => setMapOpen(true)}>
      <IcLink size={18} />
      Ghép TaskID
    </button>
  );

  return (
    <KpiDialog
      title="Copy cho trang Manager"
      subtitle={`Báo cáo ${dateText} → Import báo cáo ngày`}
      icon={<IcCopy size={20} />}
      wide
      scrollBody
      dismissible={Object.keys(edits).length === 0}
      onClose={onClose}
      actions={
        <>
          {mapBtn}
          <button type="button" className="kml-btn kml-btn-text" onClick={onClose}>
            Huỷ
          </button>
          <button type="button" className="kml-btn kml-btn-filled" disabled={!canCopy} onClick={() => void onCopy()}>
            <IcCopy size={18} />
            Copy {merged.length} dòng
          </button>
        </>
      }
    >
      {!plan ? (
        <p className="mrp-empty">
          Chưa có Plan tuần chứa ngày {dateText}. Tạo plan và ghép TaskID trước khi copy.
        </p>
      ) : withId.length === 0 ? (
        <p className="mrp-empty">
          Plan tuần {formatDayMonth(plan.weekStart)} – {formatDayMonth(plan.weekEnd)} chưa ghép TaskID
          trang Manager. Bấm <b>Ghép TaskID</b> rồi dán nội dung nút Copy mẫu của trang Manager.
        </p>
      ) : (
        <>
          <p className="mrp-help">
            Tiến độ / Vướng mắc lấy từ form Tiến độ của báo cáo, sửa ở editor{' '}
            <button type="button" className="kml-btn kml-btn-text mrp-edit" onClick={onEdit}>
              Sửa
            </button>
            . Trên trang Manager: <b>Import báo cáo ngày</b> → Ngày báo cáo <b>{dateText}</b> → Định dạng
            Excel / Google Sheets → dán → <b>Xem trước / Kiểm tra</b> → Lưu. Trùng ngày và TaskID sẽ
            ghi đè báo cáo cũ của ngày đó.
          </p>
          {notThisWeek && (
            <p className="mti-note">
              <IcWarn size={16} />
              Báo cáo không thuộc tuần này: trang Manager chỉ nhận TaskID của plan đang mở trên trang.
            </p>
          )}
          {rows.length === 0 ? (
            <p className="mrp-empty">Báo cáo chưa có nội dung.</p>
          ) : (
            <ol className="mrp-rows">
              {rows.map((r) => {
                const pctBad = !!r.id && r.pct === undefined;
                const long = r.c.text.length > MGR_REPORT_MAX;
                return (
                  <li key={r.key} className={`mrp-row${r.id ? '' : ' is-off'}`}>
                    <div className="mrp-row-h">
                      <b>{r.name}</b>
                      {r.c.section && <span>· {r.c.section}</span>}
                      {!r.ws && (
                        <span className="mrp-tag is-warn">
                          {r.c.pi === undefined ? 'Dự án không có trong plan' : 'Không khớp nhánh nào'}
                        </span>
                      )}
                    </div>
                    <div className="mrp-row-f">
                      <label className="mrp-f mrp-f-id">
                        <span>TaskID</span>
                        <select
                          className={`kml-input${r.id ? '' : ' is-empty'}`}
                          value={r.id}
                          onChange={(e) => {
                            const v = e.target.value;
                            setEdits((m) => ({ ...m, [r.key]: v }));
                          }}
                        >
                          <option value="">— Không copy —</option>
                          {withId.map((x) => (
                            <option key={`${x.pi}:${x.wi}`} value={x.w.mgrTaskId}>
                              {x.mgrName} · {x.w.title} ({x.w.mgrTaskId!.replace(/^.*-(\d+)$/, '#$1')})
                            </option>
                          ))}
                        </select>
                      </label>
                      <div className="mrp-f mrp-f-pct">
                        <span>Tiến độ</span>
                        <b className={`mrp-val${pctBad ? ' is-err' : ''}`}>
                          {r.pct !== undefined ? `${r.pct}%` : 'Chưa có'}
                          {r.src && <small> · {PCT_SRC[r.src]}</small>}
                        </b>
                      </div>
                      <div className="mrp-f mrp-f-bl">
                        <span>Vướng mắc</span>
                        <b className={`mrp-val${r.blocker ? '' : ' is-empty'}`}>{r.blocker || 'Không có'}</b>
                      </div>
                    </div>
                    <pre className="mrp-text">{r.c.text}</pre>
                    {pctBad && (
                      <p className="mrp-err">
                        Chưa có Tiến độ: nhập % ở form Tiến độ của báo cáo.{' '}
                        <button type="button" className="kml-btn kml-btn-text mrp-edit" onClick={onEdit}>
                          Sửa
                        </button>
                      </p>
                    )}
                    {long && <p className="mrp-err">Đầu việc dài {r.c.text.length} ký tự, trang Manager nhận tối đa {MGR_REPORT_MAX}.</p>}
                  </li>
                );
              })}
            </ol>
          )}
          <p className="mrp-sum">
            {merged.length} dòng sẽ copy
            {mergedCount > 0 && ` · ${mergedCount} phần gộp chung TaskID`}
            {skipped > 0 && ` · ${skipped} phần không có TaskID (không copy)`}
            {tooLong.length > 0 && ` · ${tooLong.length} dòng gộp vượt ${MGR_REPORT_MAX} ký tự`}
          </p>
          {silent.length > 0 && (
            <p className="mrp-silent">
              Báo cáo không nhắc tới: {silent.map((x) => `${x.mgrName} · ${x.w.title}`).join('; ')}
            </p>
          )}
        </>
      )}
    </KpiDialog>
  );
}
