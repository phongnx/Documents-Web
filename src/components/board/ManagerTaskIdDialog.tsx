// Dialog ghép TaskID trang Manager (task.tohapp.com/mobile.php) cho từng nhánh của 1 plan tuần.
// Hai cách nhập:
// - Dán nội dung nút "Copy mẫu" (mục Import báo cáo ngày) → tự ghép theo tên dự án Manager (Khung
//   app); dự án nhiều task → lần lượt theo thứ tự nhánh.
// - Gõ tay từng nhánh: TaskID đầy đủ, hoặc chỉ số ('9' → '<prefix>-<thứ 2 tuần>-009'); có mẫu thì
//   ô gợi ý TaskID trong mẫu.
// Lưu vào `mgrTaskId` của nhánh (ghi đường hẹp, không set cả plan). Không ghi gì lên trang Manager.
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { usePm } from '../../context/PmContext';
import KpiDialog from './KpiDialog';
import { IcLink, IcWarn } from './ksumIcons';
import {
  autoAssignMgrTaskIds,
  mgrPlanWorkstreams,
  mgrTaskIdPrefix,
  mgrTaskWeek,
  normalizeMgrTaskId,
  parseMgrTemplate,
  resolveDashboardRows,
  type MgrTemplateTask,
} from '../../lib/dashboardExport';
import { formatDayMonth } from '../../lib/reportFormat';
import type { WeeklyPlan } from '../../pmTypes';

interface Props {
  plan: WeeklyPlan;
  /** Nhánh cần cuộn tới + focus ô nhập (mở từ chip TaskID trên Plan tuần). */
  focus?: { pi: number; wi: number };
  onClose: () => void;
  /** Lưu xong: số nhánh đã đổi TaskID. */
  onSaved?: (changed: number) => void;
}

export default function ManagerTaskIdDialog({ plan, focus, onClose, onSaved }: Props) {
  const { apps, tasks, meta, setWorkstreamMgrTaskIds } = usePm();
  const listId = useId();
  const list = useMemo(
    () =>
      mgrPlanWorkstreams({ plan, tasks, apps, rows: resolveDashboardRows(meta.dashboardRows, apps) }),
    [plan, tasks, apps, meta.dashboardRows],
  );
  const [raw, setRaw] = useState('');
  const [template, setTemplate] = useState<MgrTemplateTask[]>([]);
  // Giá trị ô TaskID theo 'pi:wi' (chuỗi người dùng gõ) — mở dialog = TaskID đang lưu.
  const [pick, setPick] = useState<Map<string, string>>(
    () => new Map(list.map((x) => [`${x.pi}:${x.wi}`, x.w.mgrTaskId ?? ''])),
  );
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const inputRefs = useRef(new Map<string, HTMLInputElement>());

  // Mở từ chip của 1 nhánh → cuộn tới và focus ô nhập của nhánh đó.
  useEffect(() => {
    if (!focus) return;
    const el = inputRefs.current.get(`${focus.pi}:${focus.wi}`);
    el?.scrollIntoView({ block: 'center' });
    el?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
  const prefix = mgrTaskIdPrefix([
    ...template.map((t) => t.id),
    ...list.map((x) => x.w.mgrTaskId ?? '').filter(Boolean),
  ]);

  // Chuẩn hoá từng ô (số ngắn → TaskID đầy đủ; sai định dạng / sai tuần → lỗi).
  const norm = new Map(
    list.map((x) => {
      const key = `${x.pi}:${x.wi}`;
      return [key, normalizeMgrTaskId(pick.get(key) ?? '', plan.weekStart, prefix)];
    }),
  );
  const hasError = [...norm.values()].some((n) => n.error);
  const chosen = [...norm.values()].map((n) => (n.error ? '' : n.id)).filter(Boolean);
  const shared = [...new Set(chosen.filter((id, i) => chosen.indexOf(id) !== i))];
  const unused = template.filter((t) => !chosen.includes(t.id));
  const assigned = chosen.length;

  const save = async () => {
    if (saving || hasError) return;
    setSaving(true);
    setErr('');
    try {
      const n = await setWorkstreamMgrTaskIds(
        plan.id,
        list.map((x) => ({
          pi: x.pi,
          wi: x.wi,
          title: x.w.title,
          mgrTaskId: norm.get(`${x.pi}:${x.wi}`)?.id || null,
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
            disabled={!dirty || saving || wrongWeek || hasError}
            onClick={() => void save()}
          >
            {saving ? 'Đang lưu…' : 'Lưu'}
          </button>
        </>
      }
    >
      <p className="mti-help">
        Gõ TaskID cho từng nhánh: số (VD <b>9</b> → {prefix}-{plan.weekStart.replace(/-/g, '')}-009) hoặc
        TaskID đầy đủ. Hoặc trên trang Manager: mục <b>Import báo cáo ngày</b> → bấm <b>Copy mẫu</b>, dán
        vào ô dưới để ghép tự động (dự án nhiều task ghép lần lượt theo thứ tự nhánh, kiểm lại cột TaskID).
      </p>
      <textarea
        className="kml-input mti-paste"
        rows={3}
        value={raw}
        placeholder="Dán nội dung Copy mẫu… (không bắt buộc)"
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

      {/* Gợi ý TaskID từ mẫu đã dán cho mọi ô nhập. */}
      <datalist id={listId}>
        {template.map((t) => (
          <option key={t.id} value={t.id}>
            {t.project}
          </option>
        ))}
      </datalist>

      <ol className="mti-rows">
        {list.map((x) => {
          const key = `${x.pi}:${x.wi}`;
          const cur = pick.get(key) ?? '';
          const n = norm.get(key)!;
          const expanded = !n.error && n.id && n.id !== cur.trim();
          const notInTpl = !n.error && n.id && template.length > 0 && !template.some((t) => t.id === n.id);
          return (
            <li key={key} className={`mti-row${focus && `${focus.pi}:${focus.wi}` === key ? ' is-focus' : ''}`}>
              <span className="mti-ws">
                <small>{x.mgrName}</small>
                <span>
                  {x.pr.name} · <b>{x.w.title || '(chưa đặt tên)'}</b>
                </span>
              </span>
              <span className="mti-in">
                <input
                  ref={(el) => {
                    if (el) inputRefs.current.set(key, el);
                    else inputRefs.current.delete(key);
                  }}
                  className={`kml-input mti-sel${n.error ? ' is-err' : ''}`}
                  list={listId}
                  value={cur}
                  placeholder="Chưa ghép · gõ số hoặc TaskID"
                  aria-label={`TaskID của nhánh ${x.w.title} (${x.pr.name})`}
                  aria-invalid={n.error ? true : undefined}
                  onChange={(e) => {
                    const v = e.target.value;
                    setPick((m) => new Map(m).set(key, v));
                    setDirty(true);
                  }}
                />
                {n.error ? (
                  <small className="mti-msg is-err">{n.error}</small>
                ) : expanded ? (
                  <small className="mti-msg">→ {n.id}</small>
                ) : notInTpl ? (
                  <small className="mti-msg is-warn">Không có trong Copy mẫu</small>
                ) : n.id && projectOf.get(n.id) && projectOf.get(n.id) !== x.mgrName ? (
                  <small className="mti-msg is-warn">TaskID của {projectOf.get(n.id)}</small>
                ) : null}
              </span>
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
