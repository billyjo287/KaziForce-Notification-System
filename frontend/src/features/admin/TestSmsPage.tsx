import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageSquareText, Smartphone, SmartphoneNfc } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { CardListSkeleton } from '../../components/ui/Skeleton';
import { api } from '../../lib/api';
import { relativeTime } from '../../lib/relativeTime';
import { usePageTitle } from '../../lib/usePageTitle';
import { LoadError } from './shared';

interface TestSms {
  to: string;
  text: string;
  at: string;
}

/**
 * Presentation only (backend SMS_TEST_INBOX): the SMS KaziForce would have sent while SMS is in
 * test mode, shown with a clear "not sent to a phone" label. Refreshes every 3 seconds.
 */
export default function TestSmsPage() {
  const { t, i18n } = useTranslation();
  usePageTitle(t('admin.testSms.title'));
  const queryClient = useQueryClient();
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ['admin', 'testSms'],
    queryFn: async () => (await api.get<{ on: boolean; items: TestSms[] }>('/admin/test-sms')).data,
    refetchInterval: 3000,
  });
  const clear = useMutation({
    mutationFn: () => api.delete('/admin/test-sms'),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['admin', 'testSms'] }),
  });

  return (
    <div className="max-w-5xl">
      <h1 className="text-3xl font-bold">{t('admin.testSms.title')}</h1>
      <p className="mt-2 mb-6 text-lg text-ink-muted">{t('admin.testSms.intro')}</p>
      {isPending ? (
        <CardListSkeleton />
      ) : isError ? (
        <LoadError title={t('admin.testSms.loadError')} onRetry={() => void refetch()} />
      ) : !data.on ? (
        <EmptyState
          icon={Smartphone}
          title={t('admin.testSms.off')}
          body={t('admin.testSms.offBody')}
        />
      ) : (
        <>
          <p
            role="note"
            className="mb-6 flex items-start gap-3 rounded-xl border-2 border-important bg-important-soft p-4 font-bold text-ink"
          >
            <SmartphoneNfc aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
            <span>{t('admin.testSms.notice')}</span>
          </p>
          {data.items.length === 0 ? (
            <EmptyState
              icon={MessageSquareText}
              title={t('admin.testSms.empty')}
              body={t('admin.testSms.emptyBody')}
            />
          ) : (
            <>
              <ul className="flex flex-col gap-3">
                {data.items.map((sms) => (
                  <li
                    key={`${sms.at}-${sms.text}`}
                    className="rounded-kf border border-line bg-surface p-4"
                  >
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ink-muted">
                      <span className="font-bold text-ink">
                        {t('admin.testSms.to', { to: sms.to })}
                      </span>
                      <span>{relativeTime(new Date(sms.at), i18n.language)}</span>
                      <Badge tone="important">{t('admin.testSms.badge')}</Badge>
                    </div>
                    <p className="mt-2 text-lg break-words whitespace-pre-line">{sms.text}</p>
                  </li>
                ))}
              </ul>
              <Button
                variant="secondary"
                className="mt-6"
                onClick={() => clear.mutate()}
                disabled={clear.isPending}
              >
                {t('admin.testSms.clear')}
              </Button>
            </>
          )}
        </>
      )}
    </div>
  );
}
