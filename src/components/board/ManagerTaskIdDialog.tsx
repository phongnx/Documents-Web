// Dialog ghép TaskID trang Manager (task.tohapp.com/mobile.php) cho từng nhánh của 1 plan tuần.
// Nguồn: nút "Copy mẫu" của mục Import báo cáo ngày trên trang Manager (danh sách Dự án + TaskID).
// Tự ghép theo tên dự án Manager (Khung app); dự án nhiều task → lần lượt theo thứ tự nhánh. Lưu
// vào `mgrTaskId` của nhánh (ghi đường hẹp, không set cả plan). Không ghi gì lên trang Manager.
import { useMemo, useState } from 'react';
import { usePm } from '../../context/PmContext';
import KpiDialog from './KpiDialog';
import { IcLink, IcWarn } from './ksumIcons';
import {
  autoAssignMgrTaskIds,
  mgrPlanWorkstreams,
  mgrTaskWeek,
  parseMgrTemplate,
  resolveDashboardRows,
  type MgrTemplateTask,
} from '../../lib/dashboardExport';
import { formatDayMonth } from '../../lib/reportFormat';
import type { WeeklyPlan } from '../../pmTypes';

interface Props {
  plan: WeeklyPlan;
  onClose: () => void;
  /** Lưu xong: số nhánh đã đổi TaskID. */
  onSaved?: (changed: number) => void;
}

export default function ManagerTaskIdDialog({ plan, onClose, onSaved }: Props) {
  const { apps, tasks, meta, setWorkstreamMgrTaskIds } = usePm();
  const list = useMemo(
    () =>
      mgrPlanWorkstreams({ plan, tasks, apps, rows: resolveDashboardRows(meta.dashboardRows, apps) }),
    [plan, tasks, apps, meta.dashboardRows],
  );
  const [raw, setRaw] = useState('');
  const [template, setTemplate] = useState<MgrTemplateTask[]>([]);
  // Lựa chọn TaskID theo 'pi:wi' — mở dialog = TaskID đang lưu.
  const [pick, setPick] = useState<Map<string, string>>(
    () => new Map(list.map((x) => [`${x.pi}:${x.wi}`, x.w.mgrTaskId ?? ''])),
  );
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  const onPaste = (text: string) => {
    setRaw(text);
    const t = parseMgrTemplate(text);
    setTemplate(t);
    // Dán mẫu mới → ghép lại toàn bộ (giữ TaskID đang lưu nếu còn trong mẫu).
    if (t.length) {
      setPick(autoAssignMgrTaskIds(list, t));
      setDirty(true);
    }
  };

  const range = `${formatDayMonth(plan.weekStart)} – ${formatDayMonth(plan.weekEnd)}`;
  const weeks = [...new Set(template.map((t) => mgrTaskWeek(t.id)).filter(Boolean))];
  const wrongWeek = weeks.length > 0 && weeks.some((w) => w !== plan.weekStart);
  const projectOf = new Map(template.map((t) => [t.id, t.project]));

  // TaskID đang chọn: dùng chung nhiều nhánh / có trong mẫu mà chưa ghép.
  const chosen = [...pick.values()].filter(Boolean);
  const shared = [...new Set(chosen.filter((id, i) => chosen.indexOf(id) !== i))];
  const unused = template.filter((t) => !chosen.includes(t.id));
  const assigned = list.filter((x) => pick.get(`${x.pi}:${x.wi}`)).length;

  const save = async () => {
    if (saving) return;
    setSaving(true);
    setErr('');
    try {
      const n = await setWorkstreamMgrTaskIds(
        plan.id,
        list.map((x) => ({
          pi: x.pi,
          wi: x.wi,
          title: x.w.title,
          mgrTaskId: pick.get(`${x.pi}:${x.wi}`) || null,
        })),
      );
      onSaved?.(n);
      onClose();
    } catch {
      setSaving(false);
      setErr('Không lưu được. Kiểm tra mạng rồi thử lại.');
    }
  };

  return (
    <KpiDialog
      title="TaskID trang Manager"
      subtitle={`Plan tuần ${range} · ${assigned}/${list.length} nhánh đã ghép`}
      icon={<IcLink size={20} />}
      wide
      scrollBody
      dismissible={!dirty}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="kml-btn kml-btn-text" onClick={onClose}>
            Huỷ
          </button>
          <button
            type="button"
            className="kml-btn kml-btn-filled"
            disabled={!dirty || saving || wrongWeek}
            onClick={() => void save()}
          >
            {saving ? 'Đang lưu…' : 'Lưu'}
          </button>
        </>
      }
    >
      <p className="mti-help">
        Trên trang Manager: mục <b>Import báo cáo ngày</b> → bấm <b>Copy mẫu</b> (dạng Excel hoặc
        Text đều được), rồi dán vào ô dưới. Dự án có nhiều task được ghép lần lượt theo thứ tự
        nhánh, kiểm lại ở cột TaskID.
      </p>
      <textarea
        className="kml-input mti-paste"
        rows={3}
        value={raw}
        placeholder="Dán nội dung Copy mẫu…"
        aria-label="Nội dung Copy mẫu của trang Manager"
        onChange={(e) => onPaste(e.target.value)}
      />
      {raw.trim() && (
        <p className={`mti-read${template.length === 0 || wrongWeek ? ' is-warn' : ''}`}>
          {template.length === 0
            ? 'Không đọc được TaskID nào. Dán đúng nội dung nút Copy mẫu.'
            : wrongWeek
              ? `TaskID thuộc tuần ${weeks.map(formatDayMonth).join(', ')}, plan đang chọn tuần ${range}. Dán mẫu của đúng tuần.`
              : `Đọc được ${template.length} TaskID · tuần ${formatDayMonth(weeks[0] ?? plan.weekStart)}`}
        </p>
      )}

      <ol className="mti-rows">
        {list.map((x) => {
          const key = `${x.pi}:${x.wi}`;
          const cur = pick.get(key) ?? '';
          const same = template.filter((t) => t.project === x.mgrName);
          const other = template.filter((t) => t.project !== x.mgrName);
          // TaskID đang chọn không có trong mẫu vừa dán (mẫu cũ / chưa dán) → vẫn hiện để giữ.
          const extra = cur && !template.some((t) => t.id === cur) ? cur : '';
          return (
            <li key={key} className="mti-row">
              <span className="mti-ws">
                <small>{x.mgrName}</small>
                <span>
                  {x.pr.name} · <b>{x.w.title || '(chưa đặt tên)'}</b>
                </span>
              </span>
              <select
                className={`kml-input mti-sel${cur ? '' : ' is-empty'}`}
                value={cur}
                aria-label={`TaskID của nhánh ${x.w.title} (${x.pr.name})`}
                onChange={(e) => {
                  const v = e.target.value;
                  setPick((m) => new Map(m).set(key, v));
                  setDirty(true);
                }}
              >
                <option value="">— Chưa ghép —</option>
                {extra && <option value={extra}>{extra} (đang lưu)</option>}
                {same.length > 0 && (
                  <optgroup label={x.mgrName}>
                    {same.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.id}
                      </option>
                    ))}
                  </optgroup>
                )}
                {other.length > 0 && (
                  <optgroup label="Dự án khác">
                    {other.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.project} · {t.id}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </li>
          );
        })}
      </ol>

      {shared.length > 0 && (
        <p className="mti-note">
          <IcWarn size={16} />
          {shared.length} TaskID dùng cho nhiều nhánh ({shared.join(', ')}): khi copy báo cáo, các
          nhánh này gộp thành 1 dòng.
        </p>
      )}
      {unused.length > 0 && (
        <p className="mti-note">
          <IcWarn size={16} />
          TaskID chưa ghép nhánh nào:{' '}
          {unused.map((t) => `${projectOf.get(t.id) || '?'} · ${t.id}`).join('; ')}
        </p>
      )}
      {err && <p className="mti-note is-err">{err}</p>}
    </KpiDialog>
  );
}
