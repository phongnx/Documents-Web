// Dialog chi tiết 1 mốc release ở trang share KPI của member — CHỈ ĐỌC.
// Dữ liệu là snapshot trong meta.releases (member ẩn danh không đọc được task của leader).
// Mốc build bản đầu tiên (08/12/2026): ghép từng task với snapshot task (node `tasks`, có Ngày
// kết thúc + trạng thái) theo app + version + tên task — task còn Chưa bắt đầu / Đang thực hiện
// = chưa có bản build, mốc = Ngày kết thúc.
import { versionKey, type KpiRelease, type KpiTaskSnap } from '../../kpiTypes';
import { statusMeta } from '../../pmTypes';
import { isoLocal, weekdayVN } from '../../lib/pmDates';
import { formatDateVi, formatDayMonth } from '../../lib/reportFormat';
import ItemLines from './ItemLines';
import KpiDialog from './KpiDialog';
import { IcRocket } from './ksumIcons';

interface Props {
  release: KpiRelease;
  /** Snapshot task (có Ngày kết thúc) — để tính mốc build bản đầu tiên; thiếu thì không hiện. */
  taskSnaps?: KpiTaskSnap[];
  onClose: () => void;
}

type BuildInfo =
  | { kind: 'todo'; date: string; late: boolean }
  | { kind: 'built' }
  | null;

export default function KpiReleaseInfoDialog({ release, taskSnaps, onClose }: Props) {
  const tasks = release.tasks ?? [];
  const today = isoLocal(new Date());
  const vk = versionKey(release.version);

  // Trạng thái build của 1 task trong popup (null = không ghép được / đã hoàn thành).
  const buildOf = (title: string): BuildInfo => {
    const snap = (taskSnaps ?? []).find(
      (s) => s.appName === release.app && versionKey(s.version) === vk && s.title === title,
    );
    if (!snap) return null;
    const kind = statusMeta(snap.status).kind;
    if (kind === 'fixing') return { kind: 'built' };
    if (kind !== 'todo' && kind !== 'active') return null;
    const date = snap.endDate ?? '';
    return { kind: 'todo', date, late: !!date && date < today };
  };
  const infos = tasks.map((t) => (t.status ? buildOf(t.title) : null));
  // Mốc build bản đầu tiên của cả mốc = Ngày kết thúc sớm nhất của task chưa có bản build.
  const firstDate = infos
    .map((b) => (b?.kind === 'todo' ? b.date : ''))
    .filter(Boolean)
    .sort()[0];
  const releaseText = `Mốc release: ${weekdayVN(release.date)} ${formatDateVi(release.date)}`;
  const subtitle = firstDate
    ? `Build bản đầu tiên: ${weekdayVN(firstDate)} ${formatDateVi(firstDate)}${firstDate < today ? ' (quá hạn)' : ''} · ${releaseText}`
    : releaseText;

  return (
    <KpiDialog
      icon={<IcRocket size={18} />}
      title={`${release.app}${release.version ? ` ${release.version}` : ''}`}
      subtitle={subtitle}
      scrollBody
      onClose={onClose}
      actions={
        <button type="button" className="k-btn" onClick={onClose}>
          Đóng
        </button>
      }
    >
      {tasks.length === 0 ? (
        <p className="k-muted">Chưa có dữ liệu chi tiết — leader mở trang chấm để đồng bộ.</p>
      ) : (
        <div className="kml-rel-tasks">
          {tasks.map((t, i) => {
            const b = infos[i];
            return (
              <section key={i} className="kml-rel-task">
                <div className="kml-rel-task-h">
                  {/* Dòng đánh dấu "… còn N task khác" có status rỗng → ẩn badge. */}
                  {t.status && (
                    <span className={`task-badge ${statusMeta(t.status).badgeClass}`}>{t.status}</span>
                  )}
                  <strong>{t.title}</strong>
                  {t.type && <span className="k-muted">{t.type}</span>}
                </div>
                {b?.kind === 'todo' && (
                  <p className={`kml-rel-build${b.late ? ' is-late' : ''}`}>
                    Build bản đầu tiên:{' '}
                    {b.date
                      ? `${weekdayVN(b.date)} · ${formatDayMonth(b.date)}${b.late ? ' · quá hạn' : ''}`
                      : 'chưa có ngày'}
                  </p>
                )}
                {b?.kind === 'built' && <p className="kml-rel-build is-built">Đã có bản build</p>}
                {t.items && t.items.length > 0 && (
                  <ItemLines items={t.items} className="kml-rel-task-items" />
                )}
              </section>
            );
          })}
        </div>
      )}
    </KpiDialog>
  );
}
