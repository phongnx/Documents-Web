// Dialog "Báo cáo cuối ngày" của member (trang /share/kpi/:token): hiện trạng từng đầu việc theo
// mốc đã log trong ngày. Danh sách đầu việc của mỗi mốc:
// - mang sang từ lần báo cáo trước của mốc đó (kể cả đầu việc không báo cáo hôm đó — lưu `off`);
// - chưa từng báo cáo mốc → task trên page Task (báo cáo chung cả mốc);
// - nút "Lấy từ mô tả task" (dòng '- …' cấp 1 trong mô tả task, chỉ có với mốc sắp tới) và
//   "+ Thêm đầu việc" (gõ tay).
// Dòng log "Không thuộc mốc" / chưa chọn mốc gom thành nhóm "Không thuộc mốc" (relKey NO_REL_KEY),
// cũng bắt buộc ≥ 1 đầu việc; đầu việc tạo sẵn theo dòng log không mốc trong ngày.
// Mỗi đầu việc được tích: Giai đoạn · Tiến độ % (tổng của giai đoạn, luỹ kế) · Build · Bug mở ·
// Ghi chú. Mốc có log trong ngày bắt buộc ≥ 1 đầu việc. Tiến độ để trống (gợi ý mờ = lần trước),
// các ô khác điền sẵn từ lần trước. readOnly = chỉ xem (quá hạn sửa / sheet khoá / leader).
import { useMemo, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import {
  descItemsOfRel,
  durationMin,
  NO_REL_KEY,
  noRelItemsOfDay,
  prevRelItems,
  prevReportItem,
  relsNeedingReport,
  reportRelKeyOf,
  tasksOfRel,
  type DayReportState,
  type KpiDayReport,
  type KpiDayReportItem,
  type KpiEntry,
  type KpiRelease,
  type KpiRelNeed,
  type KpiTaskSnap,
} from '../../kpiTypes';
import { weekdayVN } from '../../lib/pmDates';
import KpiDialog from './KpiDialog';
import { IcList, IcNote, IcPlus, IcRocket, IcTrash, IcWarn } from './ksumIcons';

/** Tag trạng thái báo cáo cuối ngày ở đầu mục 1 ngày (bấm mở dialog). Dùng chung trang member
 *  và trang leader. state 'none' → không hiện. */
export function DayReportTag({
  state,
  missing,
  onClick,
}: {
  state: DayReportState;
  missing: KpiRelNeed[];
  onClick: () => void;
}) {
  if (state === 'none') return null;
  const miss = missing.map((m) => m.label).join(', ');
  const view =
    state === 'done'
      ? { cls: 'is-done', text: 'Đã báo cáo', title: 'Xem báo cáo cuối ngày' }
      : state === 'pending'
        ? { cls: 'is-pending', text: 'Chưa báo cáo cuối ngày', title: `Cần báo cáo: ${miss}` }
        : { cls: 'is-miss', text: 'Thiếu báo cáo', title: `Thiếu báo cáo: ${miss}` };
  return (
    <button type="button" className={`kml-tag kdr-tag ${view.cls}`} title={view.title} onClick={onClick}>
      {state === 'done' ? <IcNote size={13} /> : <IcWarn size={13} />}
      {view.text}
    </button>
  );
}

interface Row {
  key: string;
  /** Dòng "cả mốc" = task trên page Task. */
  taskId?: string;
  title: string;
  checked: boolean;
  phase: string;
  pct: string;
  build: string;
  bugsOpen: string;
  note: string;
  /** 'task' = task trên page Task (tên cố định); 'item' = đầu việc (sửa tên / xoá được). */
  kind: 'task' | 'item';
  /** Task không còn trên page Task. */
  gone: boolean;
  /** Đã nằm trong danh sách đầu việc của mốc (lưu cả khi bỏ tích → mang sang ngày sau). */
  listed: boolean;
  /** % lần báo cáo trước (gợi ý mờ). */
  prevPct?: number;
}
interface Group {
  relKey: string;
  relLabel: string;
  /** Có log trong ngày → bắt buộc ≥ 1 đầu việc. */
  needed: boolean;
  rows: Row[];
}

interface Props {
  date: string;
  /** Dòng log của ngày đó. */
  dayEntries: KpiEntry[];
  tasks: KpiTaskSnap[];
  /** Mốc sắp tới (meta.releases) — nguồn mô tả task cho nút "Lấy từ mô tả task". */
  releases?: KpiRelease[];
  categories: string[];
  /** Mọi báo cáo đã tải (để lấy báo cáo của ngày + lần trước). */
  reports: Record<string, KpiDayReport>;
  readOnly: boolean;
  /** Lý do chỉ xem (hiện ở đầu dialog). */
  readOnlyNote?: string;
  onSave?: (items: Record<string, KpiDayReportItem>) => Promise<boolean>;
  onClose: () => void;
}

const isInt = (s: string, max: number) => /^\d{1,5}$/.test(s.trim()) && Number(s.trim()) <= max;
const newKey = () => `x${uuidv4().replace(/-/g, '').slice(0, 20)}`;

// Giai đoạn chiếm nhiều giờ nhất của mốc trong ngày (gợi ý khi chưa có báo cáo trước).
function dominantPhase(entries: KpiEntry[], relKey: string): string {
  const min = new Map<string, number>();
  for (const e of entries) {
    if (reportRelKeyOf(e.rel) !== relKey || !e.category) continue;
    min.set(e.category, (min.get(e.category) ?? 0) + (durationMin(e) ?? 0));
  }
  return [...min.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
}

function buildGroups(p: Props): Group[] {
  const curItems = Object.entries(p.reports[p.date]?.items ?? {});
  const rels = relsNeedingReport(p.dayEntries).map((r) => ({ ...r, needed: true }));
  for (const [, it] of curItems)
    if (!rels.some((r) => r.key === it.relKey))
      rels.push({ key: it.relKey, label: it.relLabel, needed: false });

  return rels.map((r) => {
    const snap = tasksOfRel(p.tasks, r.key);
    const saved = curItems.filter(([, it]) => it.relKey === r.key).sort((a, b) => a[1].order - b[1].order);
    // Chỉ xem: chỉ đúng phần đã lưu. Sửa: phần đã lưu, chưa có thì mang từ lần báo cáo trước.
    const carry = p.readOnly || saved.length ? [] : prevRelItems(p.reports, p.date, r.key);
    const listed = saved.length ? saved : carry;

    const rowOf = (key: string, it: KpiDayReportItem | undefined, title: string, taskId?: string): Row => {
      const savedIt = saved.find(([k]) => k === key)?.[1];
      const prev = prevReportItem(p.reports, p.date, key);
      const src = savedIt && !savedIt.off ? savedIt : prev;
      const tId = it?.taskId ?? taskId;
      return {
        key,
        ...(tId ? { taskId: tId } : {}),
        title: it?.title ?? title,
        checked: it ? !it.off : false,
        phase: src?.phase ?? dominantPhase(p.dayEntries, r.key),
        pct: savedIt && !savedIt.off && typeof savedIt.pct === 'number' ? String(savedIt.pct) : '',
        build: src?.build ?? '',
        bugsOpen: typeof src?.bugsOpen === 'number' ? String(src.bugsOpen) : '',
        note: src?.note ?? '',
        kind: tId ? 'task' : 'item',
        gone: !!tId && !snap.some((t) => t.id === tId),
        listed: !!it,
        ...(prev && typeof prev.pct === 'number' ? { prevPct: prev.pct } : {}),
      };
    };

    let rows: Row[];
    if (r.key === NO_REL_KEY && !p.readOnly && !saved.length) {
      // "Không thuộc mốc": không có task trên page Task. Đầu việc = dòng log không mốc trong ngày
      // (tích sẵn) + danh sách mang sang (chỉ tích sẵn mục trùng tên với log hôm nay).
      const today = r.needed ? noRelItemsOfDay(p.dayEntries) : [];
      const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
      rows = carry.map(([k, it]) => ({
        ...rowOf(k, it, it.title),
        checked: today.some((t) => same(t, it.title)),
      }));
      for (const t of today)
        if (!rows.some((x) => same(x.title, t)))
          rows.push({
            key: newKey(),
            title: t,
            checked: true,
            phase: dominantPhase(p.dayEntries, r.key),
            pct: '',
            build: '',
            bugsOpen: '',
            note: '',
            kind: 'item',
            gone: false,
            listed: true,
          });
    } else if (listed.length) rows = listed.map(([k, it]) => rowOf(k, it, it.title));
    else {
      // Chưa từng báo cáo mốc: báo cáo chung theo task trên page Task (mốc 1 task → tích sẵn).
      rows = snap.map((t) => rowOf(t.id, undefined, t.title, t.id));
      if (!p.readOnly && rows.length === 1) rows[0].checked = true;
    }
    return { relKey: r.key, relLabel: r.label, needed: r.needed, rows };
  });
}

export default function KpiDayReportDialog(props: Props) {
  const { date, categories, readOnly, readOnlyNote, onSave, onClose } = props;
  const initial = useMemo(() => buildGroups(props), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [groups, setGroups] = useState<Group[]>(initial);
  const [saving, setSaving] = useState(false);
  const dirty = JSON.stringify(groups) !== JSON.stringify(initial);

  const setRows = (gi: number, fn: (rows: Row[]) => Row[]) =>
    setGroups((gs) => gs.map((g, i) => (i !== gi ? g : { ...g, rows: fn(g.rows) })));
  const patchRow = (gi: number, key: string, u: Partial<Row>) =>
    setRows(gi, (rows) => rows.map((r) => (r.key === key ? { ...r, ...u } : r)));
  const newItem = (g: Group, title: string): Row => ({
    key: newKey(),
    title,
    checked: true,
    phase: dominantPhase(props.dayEntries, g.relKey),
    pct: '',
    build: '',
    bugsOpen: '',
    note: '',
    kind: 'item',
    gone: false,
    listed: true,
  });
  // Đầu việc gợi ý từ mô tả task chưa có trong danh sách (so theo tên).
  const descOf = (g: Group) =>
    descItemsOfRel(props.releases ?? [], props.tasks, g.relKey).filter(
      (t) => !g.rows.some((r) => r.title.trim().toLowerCase() === t.toLowerCase()),
    );
  // Thêm đầu việc → bỏ tích dòng "cả mốc" chưa từng lưu (đã chia nhỏ theo đầu việc).
  const addItems = (gi: number, titles: string[]) =>
    setRows(gi, (rows) => [
      ...rows.map((r) => (r.kind === 'task' && !r.listed ? { ...r, checked: false } : r)),
      ...titles.map((t) => newItem(groups[gi], t)),
    ]);

  // ----- Kiểm tra -----
  const errs: string[] = [];
  const rowErr = (r: Row): string[] => {
    if (!r.checked) return [];
    const e: string[] = [];
    if (!r.title.trim()) e.push('tên đầu việc');
    if (!r.phase) e.push('giai đoạn');
    if (!isInt(r.pct, 100)) e.push('tiến độ 0–100');
    if (r.bugsOpen.trim() && !isInt(r.bugsOpen, 10000)) e.push('số bug');
    return e;
  };
  for (const g of groups) {
    if (g.needed && !g.rows.some((r) => r.checked)) errs.push(`${g.relLabel}: tích ít nhất 1 đầu việc`);
    for (const r of g.rows) {
      const e = rowErr(r);
      if (e.length) errs.push(`${r.title.trim() || 'Đầu việc mới'}: thiếu ${e.join(', ')}`);
    }
  }

  const save = async () => {
    if (!onSave || errs.length || saving) return;
    const items: Record<string, KpiDayReportItem> = {};
    let order = 0;
    for (const g of groups)
      for (const r of g.rows) {
        order++;
        const base = {
          ...(r.taskId ? { taskId: r.taskId } : {}),
          title: r.title.trim(),
          relLabel: g.relLabel,
          relKey: g.relKey,
          order,
        };
        if (!r.checked) {
          // Bỏ tích: giữ trong danh sách (mang sang ngày sau) nếu đã là đầu việc của mốc.
          if (r.listed && r.title.trim()) items[r.key] = { ...base, off: true };
          continue;
        }
        items[r.key] = {
          ...base,
          phase: r.phase,
          pct: Number(r.pct.trim()),
          ...(r.build.trim() ? { build: r.build.trim() } : {}),
          ...(r.bugsOpen.trim() ? { bugsOpen: Number(r.bugsOpen.trim()) } : {}),
          ...(r.note.trim() ? { note: r.note.trim() } : {}),
        };
      }
    setSaving(true);
    const ok = await onSave(items);
    setSaving(false);
    if (ok) onClose();
  };

  const dm = `${date.slice(8, 10)}/${date.slice(5, 7)}`;
  return (
    <KpiDialog
      title="Báo cáo cuối ngày"
      subtitle={`${weekdayVN(date)}, ${dm} · tổng tiến độ từng đầu việc theo giai đoạn đang làm`}
      icon={<IcNote size={20} />}
      wide
      scrollBody
      dismissible={!dirty}
      onClose={onClose}
      actions={
        readOnly ? (
          <button type="button" className="kml-btn kml-btn-filled" onClick={onClose}>
            Đóng
          </button>
        ) : (
          <>
            <button type="button" className="kml-btn kml-btn-text" onClick={onClose}>
              Huỷ
            </button>
            <button
              type="button"
              className="kml-btn kml-btn-filled"
              disabled={errs.length > 0 || saving}
              onClick={() => void save()}
            >
              {saving ? 'Đang lưu…' : 'Lưu báo cáo'}
            </button>
          </>
        )
      }
    >
      {readOnlyNote && <p className="kdr-note">{readOnlyNote}</p>}
      {groups.length === 0 && (
        <p className="kdr-note">Ngày này không có dòng log — không cần báo cáo.</p>
      )}
      {groups.map((g, gi) => {
        const desc = readOnly ? [] : descOf(g);
        return (
          <section key={g.relKey} className="kdr-rel">
            <div className="kdr-rel-h">
              <IcRocket size={16} />
              <b>{g.relLabel}</b>
              {!g.needed && <span className="kml-tag is-none">Không có log ngày này</span>}
            </div>
            {readOnly
              ? !g.rows.some((r) => r.checked) && <p className="kdr-empty is-warn">Chưa báo cáo mốc này.</p>
              : g.rows.length === 0 && (
                  <p className="kdr-empty">
                    {g.relKey === NO_REL_KEY
                      ? 'Việc không thuộc mốc release — thêm đầu việc bên dưới.'
                      : 'Mốc chưa có task trên page Task — thêm đầu việc bên dưới.'}
                  </p>
                )}
            {g.rows.map((r) => {
              if (readOnly && !r.checked) return null;
              const e = rowErr(r);
              return (
                <div key={r.key} className={`kdr-task${r.checked ? ' is-on' : ''}`}>
                  <div className="kdr-task-h">
                    {!readOnly && (
                      <input
                        type="checkbox"
                        checked={r.checked}
                        aria-label={`Báo cáo ${r.title || 'đầu việc mới'}`}
                        onChange={(ev) => patchRow(gi, r.key, { checked: ev.target.checked })}
                      />
                    )}
                    {r.kind === 'item' && !readOnly ? (
                      <input
                        className="kml-input kdr-title-in"
                        value={r.title}
                        placeholder="Tên đầu việc"
                        aria-label="Tên đầu việc"
                        onChange={(ev) => patchRow(gi, r.key, { title: ev.target.value })}
                      />
                    ) : (
                      <span className="kdr-title">
                        {r.title}
                        {r.kind === 'task' && <small> (cả mốc)</small>}
                        {r.gone && <small> · không còn trên page Task</small>}
                      </span>
                    )}
                    {r.kind === 'item' && !readOnly && (
                      <button
                        type="button"
                        className="kml-iconbtn"
                        aria-label={`Xoá đầu việc ${r.title}`}
                        title="Xoá khỏi danh sách (không mang sang ngày sau)"
                        onClick={() => setRows(gi, (rows) => rows.filter((x) => x.key !== r.key))}
                      >
                        <IcTrash size={16} />
                      </button>
                    )}
                  </div>
                  {readOnly ? (
                    <div className="kdr-ro">
                      <b>
                        {r.phase} {r.pct}%
                      </b>
                      {r.build && <span>build {r.build}</span>}
                      {r.bugsOpen !== '' && <span>{r.bugsOpen} bug mở</span>}
                      {r.note && <p>{r.note}</p>}
                    </div>
                  ) : (
                    r.checked && (
                      <div className="kdr-fields">
                        <label className="kdr-f">
                          <span>Giai đoạn</span>
                          <select
                            className={`kml-input${!r.phase ? ' is-err' : ''}`}
                            value={r.phase}
                            onChange={(ev) => patchRow(gi, r.key, { phase: ev.target.value })}
                          >
                            <option value="">— Chọn —</option>
                            {[...new Set([...categories, ...(r.phase ? [r.phase] : [])])].map((c) => (
                              <option key={c} value={c}>
                                {c}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="kdr-f kdr-f-pct">
                          <span>Tiến độ %</span>
                          <input
                            className={`kml-input${r.pct && !isInt(r.pct, 100) ? ' is-err' : ''}`}
                            inputMode="numeric"
                            maxLength={3}
                            value={r.pct}
                            placeholder={r.prevPct !== undefined ? `${r.prevPct}` : '0–100'}
                            title={r.prevPct !== undefined ? `Lần trước: ${r.prevPct}%` : undefined}
                            onChange={(ev) => patchRow(gi, r.key, { pct: ev.target.value.replace(/\D/g, '') })}
                          />
                        </label>
                        <label className="kdr-f kdr-f-build">
                          <span>Build</span>
                          <input
                            className="kml-input"
                            value={r.build}
                            maxLength={60}
                            placeholder="v0.006"
                            onChange={(ev) => patchRow(gi, r.key, { build: ev.target.value })}
                          />
                        </label>
                        <label className="kdr-f kdr-f-bug">
                          <span>Bug mở</span>
                          <input
                            className="kml-input"
                            inputMode="numeric"
                            maxLength={5}
                            value={r.bugsOpen}
                            placeholder="0"
                            onChange={(ev) => patchRow(gi, r.key, { bugsOpen: ev.target.value.replace(/\D/g, '') })}
                          />
                        </label>
                        <label className="kdr-f kdr-f-note">
                          <span>Ghi chú</span>
                          <textarea
                            className="kml-input"
                            rows={2}
                            maxLength={2000}
                            value={r.note}
                            placeholder="VD: v0.005 có 4 lỗi event screen_open_ev, v0.006 chưa phát sinh thêm"
                            onChange={(ev) => patchRow(gi, r.key, { note: ev.target.value })}
                          />
                        </label>
                        {e.length > 0 && <p className="kdr-err">Thiếu {e.join(', ')}</p>}
                      </div>
                    )
                  )}
                </div>
              );
            })}
            {!readOnly && (
              <div className="kdr-acts">
                {desc.length > 0 && (
                  <button
                    type="button"
                    className="kml-btn kml-btn-tonal"
                    title={desc.join('\n')}
                    onClick={() => addItems(gi, desc)}
                  >
                    <IcList size={16} />
                    Lấy từ mô tả task ({desc.length})
                  </button>
                )}
                <button type="button" className="kml-btn kml-btn-text" onClick={() => addItems(gi, [''])}>
                  <IcPlus size={16} />
                  Thêm đầu việc
                </button>
              </div>
            )}
          </section>
        );
      })}
      {!readOnly && errs.length > 0 && (
        <p className="kdr-sum">
          <IcWarn size={16} />
          Còn {errs.length} chỗ cần điền: {errs.slice(0, 3).join('; ')}
          {errs.length > 3 ? '…' : ''}
        </p>
      )}
    </KpiDialog>
  );
}
