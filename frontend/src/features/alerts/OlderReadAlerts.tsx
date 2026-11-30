import { Archive, Download } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { buttonClasses } from '../../components/ui/buttonStyles';
import { addPageStrings } from '../../i18n/addPageStrings';
import archiveEn from '../../i18n/locales/alertArchive.en.json';
import archiveSw from '../../i18n/locales/alertArchive.sw.json';
import { api } from '../../lib/api';
import { showToast } from '../../stores/toasts';
import { useReadArchive } from './useAlerts';

addPageStrings(archiveEn, archiveSw);

/** Saves the older read alerts as a CSV file (opens in Excel or Google Sheets). */
async function downloadReadArchive() {
  const res = await api.get<Blob>('/notifications/archive.csv', { responseType: 'blob' });
  const name =
    /filename="([^"]+)"/.exec(String(res.headers['content-disposition'] ?? ''))?.[1] ??
    'kaziforce-read-alerts.csv';
  const url = URL.createObjectURL(res.data);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** "Older read alerts": read alerts beyond the newest 10 leave the inbox; download them here. */
export default function OlderReadAlerts() {
  const { t } = useTranslation();
  const { data } = useReadArchive();
  const [busy, setBusy] = useState(false);
  if (!data?.count) return null;
  async function download() {
    setBusy(true);
    try {
      await downloadReadArchive();
    } catch {
      showToast({ message: t('alerts.archive.failed') });
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      aria-labelledby="older-read-title"
      className="mt-6 flex flex-col gap-3 rounded-kf border border-line bg-surface p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex items-start gap-2">
        <Archive aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-ink-muted" />
        <div>
          <h2 id="older-read-title" className="font-bold">
            {t('alerts.archive.title', { count: data.count })}
          </h2>
          <p className="text-ink-muted">{t('alerts.archive.body', { kept: data.kept })}</p>
        </div>
      </div>
      <button
        type="button"
        onClick={() => void download()}
        disabled={busy}
        className={buttonClasses('secondary', 'md', 'shrink-0')}
      >
        <Download aria-hidden="true" className="size-5" />
        {t('alerts.archive.download')}
      </button>
    </section>
  );
}
