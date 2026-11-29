import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Toaster } from '../../components/ui/Toaster';
import i18n from '../../i18n';
import { renderWithRouter } from '../../test/renderWithRouter';
import { api } from '../../lib/api';
import { createNotifications } from '../../test/fixtures/notifications';
import { AlertDetail } from './AlertDetail';
import { AlertsPage } from './AlertsPage';
import { toAlert } from './useAlerts';
import type { AlertRole } from './types';

function renderAlerts(role: AlertRole = 'worker', path = '/worker/alerts') {
  return renderWithRouter(
    <>
      <AlertsPage role={role} />
      <Toaster />
    </>,
    path,
  );
}

// The API client is replaced by a stand-in that returns sample alerts.
vi.mock('../../lib/api', () => ({
  api: { get: vi.fn(), patch: vi.fn(), post: vi.fn() },
  apiErrorCode: () => 'generic',
}));

describe('Alerts dashboard', () => {
  beforeEach(() => {
    vi.mocked(api.get).mockResolvedValue({ data: { items: createNotifications() } });
    vi.mocked(api.patch).mockResolvedValue({ data: { items: [] } });
    vi.mocked(api.post).mockReset();
  });
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('shows a loading placeholder, then one tab per category, opening on Act now', async () => {
    renderAlerts();
    expect(screen.getByRole('status')).toHaveTextContent('Loading…');

    const tabs = await screen.findAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      'Act now2 new',
      'Check today1 new',
      "When you're free1 new",
    ]);
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
  });

  it('an empty inbox: a chai cup and a line for the category', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { items: [] } });
    renderAlerts();
    expect(
      await screen.findByRole('heading', { name: 'Nothing urgent. Enjoy your chai.' }),
    ).toBeVisible();
    await userEvent.click(screen.getByRole('tab', { name: /When you're free/ }));
    expect(await screen.findByRole('heading', { name: 'Quiet day.' })).toBeVisible();
  });

  it('shows priority as a word, not only a colour', async () => {
    renderAlerts();
    const panel = await screen.findByRole('tabpanel', { name: /Act now/ });
    expect(within(panel).getAllByRole('button', { name: /Warehouse/ })[0]).toHaveTextContent(
      'Act now',
    );
  });

  it('each category has the same filters; Unread hides read alerts', async () => {
    renderAlerts();
    await userEvent.click(await screen.findByRole('tab', { name: /When you're free/ }));
    expect(screen.getByText('Tips for a strong profile')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Unread' }));
    expect(screen.getByRole('button', { name: 'Unread' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('Tips for a strong profile')).not.toBeInTheDocument();
    expect(screen.getByText('New job near you: Shop assistant')).toBeInTheDocument();
  });

  it('opens the details, moves focus there and marks the alert as read', async () => {
    renderAlerts();
    expect(await screen.findByText('You have 4 unread alerts.')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /Warehouse packers needed today/ }));

    expect(
      await screen.findByRole('heading', { level: 2, name: 'Warehouse packers needed today' }),
    ).toHaveFocus();
    expect(screen.getByRole('link', { name: 'View job' })).toHaveAttribute(
      'href',
      '/worker/jobs/job-a1',
    );
    expect(screen.getByText('You have 3 unread alerts.')).toBeInTheDocument();
    // The change is saved on the server too.
    expect(api.patch).toHaveBeenCalledWith('/notifications', { ids: ['a1'], read: true });
  });

  it('records a click when the main action is used', async () => {
    renderAlerts();
    await userEvent.click(
      await screen.findByRole('button', { name: /Warehouse packers needed today/ }),
    );
    await userEvent.click(await screen.findByRole('link', { name: 'View job' }));
    expect(api.patch).toHaveBeenCalledWith('/notifications', { ids: ['a1'], clicked: true });
  });

  it('opens the alert named in the link (the "Open" button on a new-alert message)', async () => {
    renderAlerts('worker', '/worker/alerts?open=a2');
    expect(
      await screen.findByRole('heading', { level: 2, name: 'You got the job: Delivery rider' }),
    ).toBeInTheDocument();
    expect(api.patch).toHaveBeenCalledWith('/notifications', { ids: ['a2'], read: true });
  });

  it('"Not important to me" hides the alert, and Undo brings it back', async () => {
    renderAlerts();
    await userEvent.click(await screen.findByRole('tab', { name: /Check today/ }));
    await userEvent.click(screen.getByRole('button', { name: /New message from Pwani Events/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Not important to me' }));

    expect(await screen.findByText(/Marked as not important/)).toBeInTheDocument();
    // The card fades out (200 ms) before it leaves the page.
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: /New message from Pwani Events/ }),
      ).not.toBeInTheDocument(),
    );

    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(
      await screen.findByRole('button', { name: /New message from Pwani Events/ }),
    ).toBeInTheDocument();
  });

  it('after "Not important to me", asks why (optional): Skip, or pick a reason and Send', async () => {
    vi.mocked(api.post).mockResolvedValue({ data: { ok: true } });
    renderAlerts();
    await userEvent.click(await screen.findByRole('tab', { name: /Check today/ }));
    await userEvent.click(screen.getByRole('button', { name: /New message from Pwani Events/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Not important to me' }));

    const card = await screen.findByRole('region', { name: 'Thanks. Want to tell us why?' });
    // Sending without a choice asks for one (nothing is sent).
    await userEvent.click(within(card).getByRole('button', { name: 'Send' }));
    expect(within(card).getByRole('alert')).toHaveTextContent('Choose one reason');
    expect(api.post).not.toHaveBeenCalled();

    await userEvent.click(within(card).getByRole('radio', { name: 'Something else' }));
    await userEvent.type(within(card).getByLabelText('Tell us more (optional)'), 'Weekends only');
    await userEvent.click(within(card).getByRole('button', { name: 'Send' }));
    expect(api.post).toHaveBeenCalledWith('/notifications/a3/feedback', {
      reason: 'other',
      note: 'Weekends only',
    });
    expect(await screen.findByText(/Thank you. We will use this/)).toBeInTheDocument();
    expect(
      screen.queryByRole('region', { name: 'Thanks. Want to tell us why?' }),
    ).not.toBeInTheDocument();
  });

  it('the "why?" card can be skipped', async () => {
    renderAlerts();
    await userEvent.click(await screen.findByRole('tab', { name: /Check today/ }));
    await userEvent.click(screen.getByRole('button', { name: /New message from Pwani Events/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Not important to me' }));
    const card = await screen.findByRole('region', { name: 'Thanks. Want to tell us why?' });
    await userEvent.click(within(card).getByRole('button', { name: 'Skip' }));
    expect(
      screen.queryByRole('region', { name: 'Thanks. Want to tell us why?' }),
    ).not.toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();
  });

  it('"Mark all as read" marks the whole category, and Undo reverses it', async () => {
    renderAlerts();
    expect(await screen.findByText('You have 4 unread alerts.')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Mark all as read' }));
    expect(screen.getByText('You have 2 unread alerts.')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Act now/ })).toHaveTextContent('0 new');

    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(screen.getByText('You have 4 unread alerts.')).toBeInTheDocument();
  });

  it('gives employers the right main action', async () => {
    renderAlerts('business');
    await userEvent.click(await screen.findByRole('button', { name: /You got the job/ }));
    expect(await screen.findByRole('link', { name: 'View applicants' })).toBeInTheDocument();
  });

  it('shows Kiswahili text when the language is sw', async () => {
    await i18n.changeLanguage('sw');
    renderAlerts();
    await screen.findByRole('button', { name: 'Zote' }); // wait until loaded
    expect(screen.getByRole('heading', { level: 1, name: 'Arifa' })).toBeInTheDocument();
    expect(screen.getAllByText('Sasa hivi').length).toBeGreaterThan(0);
  });

  it('"Mark as read" on an unread alert, with Undo; older read alerts can be downloaded', async () => {
    vi.mocked(api.get).mockImplementation(async (url: string) =>
      url === '/notifications/archive'
        ? { data: { count: 12, kept: 10 } }
        : { data: { items: createNotifications() } },
    );
    vi.mocked(api.patch).mockResolvedValue({ data: {} });
    renderAlerts();
    expect(await screen.findByText('You have 4 unread alerts.')).toBeInTheDocument();
    const before = screen.getAllByRole('button', { name: 'Mark as read' }).length;
    await userEvent.click(screen.getAllByRole('button', { name: 'Mark as read' })[0]!);
    expect(api.patch).toHaveBeenCalledWith('/notifications', {
      ids: [expect.any(String)],
      read: true,
    });
    expect(await screen.findByText('Marked as read.')).toBeInTheDocument();
    expect(screen.queryAllByRole('button', { name: 'Mark as read' })).toHaveLength(before - 1);
    expect(screen.getByRole('heading', { name: '12 older read alerts' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download (CSV)' })).toBeInTheDocument();
  });

  it('"Mark as unread" puts an opened alert back to unread (FR-NOT-025)', async () => {
    renderAlerts();
    expect(await screen.findByText('You have 4 unread alerts.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Warehouse packers needed today/ }));
    expect(await screen.findByText('You have 3 unread alerts.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Mark as unread' }));
    expect(api.patch).toHaveBeenLastCalledWith('/notifications', { ids: ['a1'], read: false });
    expect(await screen.findByText('Marked as unread.')).toBeInTheDocument();
    expect(screen.getByText('You have 4 unread alerts.')).toBeInTheDocument();
  });

  it('"This was urgent for me" on a non-urgent alert, with Undo; not offered on urgent ones (BT-15)', async () => {
    renderAlerts();
    await userEvent.click(await screen.findByRole('tab', { name: /Check today/ }));
    await userEvent.click(screen.getByRole('button', { name: /New message from Pwani Events/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'This was urgent for me' }));
    expect(api.patch).toHaveBeenLastCalledWith('/notifications', {
      ids: ['a3'],
      urgentForMe: true,
    });
    expect(await screen.findByText('You said this was urgent for you')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(api.patch).toHaveBeenLastCalledWith('/notifications', {
      ids: ['a3'],
      urgentForMe: false,
    });
  });

  it('does not offer "This was urgent for me" on an alert that was already urgent', () => {
    const urgent = toAlert(createNotifications()[0]!);
    expect(urgent.priority).toBe('urgent');
    renderWithRouter(
      <AlertDetail
        role="worker"
        alert={urgent}
        onBack={() => {}}
        onNotImportant={() => {}}
        onMarkUnread={() => {}}
        onMainAction={() => {}}
        onUrgentForMe={() => {}}
      />,
    );
    expect(screen.getByRole('button', { name: 'Not important to me' })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'This was urgent for me' }),
    ).not.toBeInTheDocument();
  });

  it("says why the priority was moved from the person's own habits (Objective ii)", () => {
    const alert = toAlert({ ...createNotifications()[1]!, personalReason: 'often_skipped' });
    renderWithRouter(
      <AlertDetail
        role="worker"
        alert={alert}
        onBack={() => {}}
        onNotImportant={() => {}}
        onMarkUnread={() => {}}
        onMainAction={() => {}}
        onUrgentForMe={() => {}}
      />,
    );
    expect(
      screen.getByText('Lowered: you usually mark these “Not important to me”'),
    ).toBeInTheDocument();
  });

  it('search asks the server, across the whole history, and opens a result (FR-NOT-027)', async () => {
    const old = { ...createNotifications()[0]!, id: 'old1', title: 'Old job: Loaders in Thika' };
    vi.mocked(api.get).mockImplementation(async (_url, config) =>
      (config as { params?: { q?: string } } | undefined)?.params?.q
        ? { data: { items: [old] } }
        : { data: { items: createNotifications() } },
    );
    renderAlerts();
    await userEvent.type(await screen.findByLabelText('Search your alerts'), 'thika');
    expect(await screen.findByText('1 alert with “thika”')).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith('/notifications', { params: { q: 'thika' } });
    await userEvent.click(screen.getByRole('button', { name: /Old job: Loaders in Thika/ }));
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Old job: Loaders in Thika' }),
    ).toHaveFocus();
  });
});
