// Khối "Tiến độ" dưới ô nội dung mỗi dự án trong editor Báo cáo ngày: mỗi phần (dòng '#' khi dự án
// plan có nhiều nhánh; còn lại cả dự án) 1 hàng % + Vướng mắc. Hàng tự tách từ nội dung theo
// reportChunksForPlan (cùng luật với Copy cho trang Manager). % để trống thì hiện mờ gợi ý
// (% ghi trong text, thiếu thì % nhánh trong plan). Giá trị lưu ở ReportProject.progress.
import type { ReportChunk } from '../../lib/planProgress';
import { progressKey, progressOf } from '../../lib/reportFormat';
import { workstreamPct, type ReportProgressItem, type ReportProject, type WeeklyPlan } from '../../pmTypes';

interface Props {
  project: ReportProject;
  /** Các phần của dự án này (đã lọc theo dự án). */
  chunks: ReportChunk[];
  plan?: WeeklyPlan;
  onChange: (progress: ReportProgressItem[]) => void;
}

export default function ReportProgressForm({ project, chunks, plan, onChange }: Props) {
  if (chunks.length === 0) return null;
  // Hai dòng '#' trùng chữ dùng chung 1 hàng.
  const seen = new Set<string>();
  const rows = chunks.filter((c) => {
    const k = progressKey(c.section);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const dupCount = chunks.length - rows.length;

  const patch = (sec: string, u: Partial<ReportProgressItem>) => {
    const k = progressKey(sec);
    const list = [...(project.progress ?? [])];
    const i = list.findIndex((it) => progressKey(it.sec) === k);
    const next: ReportProgressItem = { ...(i >= 0 ? list[i] : { sec }), ...u, sec };
    if (next.pct === undefined) delete next.pct;
    if (i >= 0) list[i] = next;
    else list.push(next);
    onChange(list);
  };

  return (
    <div className="rpg" role="group" aria-label={`Tiến độ ${project.name}`}>
      <div className="rpg-h">Tiến độ</div>
      {rows.map((c) => {
        const it = progressOf(project, c.section);
        const ws =
          c.pi !== undefined && c.wi !== undefined ? plan?.projects[c.pi]?.workstreams[c.wi] : undefined;
        const hint = c.pct ?? (ws ? workstreamPct(ws) : undefined);
        const label = c.section || (chunks.length > 1 ? 'Phần đầu (trước dòng #)' : 'Cả dự án');
        const note = ws
          ? c.section
            ? ''
            : `nhánh ${ws.title}`
          : c.pi === undefined
            ? 'ngoài plan tuần'
            : 'không khớp nhánh nào';
        return (
          <div key={progressKey(c.section)} className="rpg-row">
            <span className="rpg-sec">
              <b>{label}</b>
              {note && <small>{note}</small>}
            </span>
            <label className="rpg-pct">
              <input
                className="kml-input"
                inputMode="numeric"
                maxLength={3}
                value={it?.pct ?? ''}
                placeholder={hint !== undefined ? String(hint) : '–'}
                aria-label={`Tiến độ % của ${label}`}
                onChange={(e) => {
                  const v = e.target.value.replace(/\D/g, '');
                  if (v === '') return patch(c.section, { pct: undefined });
                  const n = Number(v);
                  if (n > 100) return; // không nhận % > 100
                  patch(c.section, { pct: n });
                }}
              />
              <span aria-hidden="true">%</span>
            </label>
            <input
              className="kml-input rpg-bl"
              value={it?.blocker ?? ''}
              placeholder="Vướng mắc (nếu có)"
              aria-label={`Vướng mắc của ${label}`}
              onChange={(e) => patch(c.section, { blocker: e.target.value })}
            />
          </div>
        );
      })}
      {dupCount > 0 && (
        <p className="rpg-dup">Có dòng # trùng chữ — các phần trùng dùng chung 1 hàng tiến độ.</p>
      )}
    </div>
  );
}
