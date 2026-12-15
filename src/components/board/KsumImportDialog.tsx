// Dialog "Import từ Excel / Sheets" cho 1 khối của trang Tổng kết KPI tháng: dán vùng ô
// (Category, Apps, Tasks, Start, End — kèm hay không kèm dòng tiêu đề) → xem trước từng dòng
// kèm cảnh báo, ghép tên app trong sheet với app của Bảng dự án, chọn thêm vào cuối hay thay
// các dòng đang có. Chỉ đổi trên form — bấm Lưu ở thanh trang mới ghi.
import { useMemo, useState } from 'react';
import KsumConfirmDialog from './KsumConfirmDialog';
import { IcDownload, IcInfo, IcWarn } from './ksumIcons';
import {
  importDupKey,
  importRowsToSummary,
  isBlankSummaryRow,
  parseKsumImport,
  suggestImportApp,
} from '../../lib/kpiSummary';
import type { KpiSummaryRow } from '../../kpiTypes';

export type KsumImportMode = 'append' | 'replace';

interface Props {
  memberName: string;
  /** 'yyyy-mm' của bảng — cảnh báo dòng ngoài tháng. */
  monthKey: string;
  categories: string[];
  /** App gán cho member (ưu tiên khi ghép tên). */
  preferredApps: string[];
  /** Mọi app của Bảng dự án. */
  allApps: string[];
  /** Các dòng khối đang có (để chọn thêm/thay và báo trùng). */
  existingRows: KpiSummaryRow[];
  /** Khối của KPI member có log → nhắc "Tổng hợp lại từ log" sẽ đè dòng nhập. */
  fromLog: boolean;
  onImport: (rows: KpiSummaryRow[], mode: KsumImportMode) => void;
  onCancel: () => void;
}

const ddmmyyyy = (iso?: string) => (iso ? iso.split('-').reverse().join('/') : '');

export default function KsumImportDialog({
  memberName,
  monthKey,
  categories,
  preferredApps,
  allApps,
  existingRows,
  fromLog,
  onImport,
  onCancel,
}: Props) {
  const [raw, setRaw] = useState('');
  // Ghép tay tên app trong sheet → app (ghi đè gợi ý); '' = giữ nguyên chữ trong sheet.
  const [appPick, setAppPick] = useState<Map<string, string>>(new Map());
  const [mode, setMode] = useState<KsumImportMode>('append');

  const parsed = useMemo(
    () => parseKsumImport(raw, { monthKey, categories }),
    [raw, monthKey, categories],
  );
  const rows = parsed.rows;

  // Tên app khác nhau trong sheet (theo thứ tự xuất hiện) + số dòng + gợi ý.
  const appNames = useMemo(() => {
    const count = new Map<string, number>();
    rows.forEach((r) => r.appRaw && count.set(r.appRaw, (count.get(r.appRaw) ?? 0) + 1));
    return [...count.entries()].map(([name, n]) => ({
      name,
      n,
      suggest: suggestImportApp(name, preferredApps, allApps),
    }));
  }, [rows, preferredApps, allApps]);

  const appMap = new Map(
    appNames.map((a) => [a.name, appPick.has(a.name) ? appPick.get(a.name)! : a.suggest]),
  );
  const unmapped = appNames.filter((a) => !appMap.get(a.name) && !allApps.includes(a.name));

  const kept = existingRows.filter((r) => !isBlankSummaryRow(r));
  const next = importRowsToSummary(rows, appMap);
  const existingKeys = new Set(kept.map(importDupKey));
  const dups = mode === 'append' ? next.filter((r) => existingKeys.has(importDupKey(r))).length : 0;
  const warnRows = rows.filter((r) => r.warns.length > 0).length;
  const otherApps = allApps.filter((a) => !preferredApps.includes(a));

  return (
    <KsumConfirmDialog
      plain
      wide
      tone="info"
      icon={<IcDownload size={18} />}
      title={`Import từ Excel / Sheets vào khối “${memberName}”`}
      subtitle="Copy vùng ô Category · Apps · Tasks · Start · End (kèm dòng tiêu đề hay không đều được) rồi dán vào ô dưới."
      confirmLabel={rows.length > 0 ? `Nhập ${rows.length} dòng` : 'Nhập'}
      confirmDisabled={rows.length === 0}
      dismissible={!raw.trim()}
      onConfirm={() => onImport(next, kept.length > 0 ? mode : 'append')}
      onCancel={onCancel}
    >
      <textarea
        className="k-ta k-imp-paste"
        rows={5}
        value={raw}
        onChange={(e) => setRaw(e.target.value)}
        placeholder={'Dán ở đây — VD:\nFix bugs\tMany AI\tFix bug logic OPA\t02/11/2026\t04/11/2026'}
        aria-label="Nội dung dán từ Excel / Sheets"
        autoFocus
      />

      {raw.trim() && rows.length === 0 && (
        <div className="k-callout is-warn" role="status">
          <IcWarn />
          <span>
            Không đọc được dòng nào. Copy đúng vùng ô từ Excel / Sheets (các cột cách nhau bằng
            tab), không copy dạng văn bản.
          </span>
        </div>
      )}

      {rows.length > 0 && (
        <>
          <p className="k-small k-muted" role="status">
            Đọc được <b>{rows.length} dòng</b>
            {parsed.hasHeader ? ' · ghép cột theo dòng tiêu đề' : ' · đọc theo thứ tự cột'}
            {warnRows > 0 && (
              <>
                {' · '}
                <span className="k-imp-warn">{warnRows} dòng có cảnh báo</span>
              </>
            )}
          </p>

          {appNames.length > 0 && (
            <div className="k-imp-apps">
              <b className="k-small">Ghép tên app trong sheet với app của Bảng dự án</b>
              {appNames.map((a) => {
                const val = appMap.get(a.name) ?? '';
                return (
                  <label key={a.name} className="k-imp-app">
                    <span>
                      {a.name} <small className="k-muted">({a.n} dòng)</small>
                    </span>
                    <select
                      className={`k-select${!val && !allApps.includes(a.name) ? ' is-warn' : ''}`}
                      value={val}
                      onChange={(e) => setAppPick(new Map(appPick).set(a.name, e.target.value))}
                    >
                      <option value="">Giữ nguyên “{a.name}”</option>
                      {preferredApps.length > 0 && (
                        <optgroup label="App của member">
                          {preferredApps.map((x) => (
                            <option key={x} value={x}>
                              {x}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      <optgroup label={preferredApps.length > 0 ? 'App khác' : 'App'}>
                        {otherApps.map((x) => (
                          <option key={x} value={x}>
                            {x}
                          </option>
                        ))}
                      </optgroup>
                    </select>
                  </label>
                );
              })}
              {unmapped.length > 0 && (
                <p className="k-small k-imp-warn">
                  Chưa ghép: {unmapped.map((a) => a.name).join(', ')} — tên không khớp đúng 1 app,
                  chọn tay để nút Tối ưu gộp đúng theo App.
                </p>
              )}
            </div>
          )}

          <div className="k-imp-wrap">
            <table className="k-imp-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Giai đoạn</th>
                  <th>App</th>
                  <th>Tasks</th>
                  <th>Start</th>
                  <th>End</th>
                  <th>Ngày</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className={r.warns.length ? 'is-warn' : undefined}>
                    <td>{i + 1}</td>
                    <td>{r.category}</td>
                    <td>{appMap.get(r.appRaw) || r.appRaw}</td>
                    <td>
                      <span className="k-imp-tasks">{r.tasks}</span>
                      {r.warns.length > 0 && (
                        <span className="k-imp-warn k-imp-note">
                          <IcWarn size={12} />
                          {r.warns.join(' · ')}
                        </span>
                      )}
                    </td>
                    <td>{ddmmyyyy(r.start)}</td>
                    <td>{ddmmyyyy(r.end)}</td>
                    <td>{typeof r.days === 'number' ? r.days : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {kept.length > 0 && (
            <fieldset className="k-fieldset">
              <legend className="k-sr">Cách nhập</legend>
              <div className="k-radio-cards">
                <label className={`k-radio-card${mode === 'append' ? ' is-on' : ''}`}>
                  <input
                    type="radio"
                    name="ksum-imp-mode"
                    checked={mode === 'append'}
                    onChange={() => setMode('append')}
                  />
                  <span>
                    <b>Thêm vào cuối</b>
                    <span>Giữ {kept.length} dòng đang có</span>
                  </span>
                </label>
                <label className={`k-radio-card${mode === 'replace' ? ' is-on' : ''}`}>
                  <input
                    type="radio"
                    name="ksum-imp-mode"
                    checked={mode === 'replace'}
                    onChange={() => setMode('replace')}
                  />
                  <span>
                    <b>Thay các dòng đang có</b>
                    <span>Xóa {kept.length} dòng hiện tại của khối</span>
                  </span>
                </label>
              </div>
            </fieldset>
          )}

          {dups > 0 && (
            <div className="k-callout is-warn">
              <IcWarn />
              <span>
                {dups} dòng trùng với dòng đang có trong khối (cùng App, Tasks, Start, End) — vẫn
                nhập nếu bấm Nhập.
              </span>
            </div>
          )}
          {fromLog && (
            <div className="k-callout is-ok">
              <IcInfo />
              <span>
                Khối của KPI member: bấm “Tổng hợp lại từ log” sau này sẽ thay luôn các dòng nhập
                từ sheet.
              </span>
            </div>
          )}
          <p className="k-muted k-small">Chưa ghi gì cho tới khi bấm Lưu ở thanh trang.</p>
        </>
      )}
    </KsumConfirmDialog>
  );
}
