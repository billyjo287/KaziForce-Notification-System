import { Navigate, createBrowserRouter, type RouteObject } from 'react-router';
import { RootLayout } from './app/RootLayout';
import { ErrorPage, NotFoundPage, PageSkeleton } from './pages/StatusPages';

// Each part of the site is a separate download (code splitting), so a phone on a slow
// connection only downloads the page it opens:
//   /                        landing page (GSAP; the Three.js hero is a further, optional file)
//   /login, /register, ...   account pages
//   /worker, /employer, /admin   the logged-in app (shell + alerts), then one file per page
const app = () => import('./app/appRoutes');
const alerts = () => import('./features/alerts/AlertsPage');
const guards = () => import('./app/RequireAuth');
const admin = () => import('./features/admin/AdminPages');
const messages = () => import('./features/messages/MessagesPages');
const passwordPages = () => import('./features/auth/PasswordResetPages');

const settingsRoute: RouteObject = {
  path: 'settings',
  lazy: async () => ({
    Component: (await import('./features/settings/SettingsPage')).SettingsPage,
  }),
};

const sharedSideRoutes: RouteObject[] = [
  settingsRoute,
  {
    path: 'settings/profile',
    lazy: async () => ({ Component: (await import('./features/profile/ProfilePage')).default }),
  },
  { path: 'messages', lazy: async () => ({ Component: (await messages()).ConversationsPage }) },
  {
    path: 'messages/:applicationId',
    lazy: async () => ({ Component: (await messages()).ConversationPage }),
  },
];

/** Log-in and sign-up: people who are already logged in go straight to their side. */
const guestOnly = (load: () => Promise<{ default: () => React.ReactNode }>) => async () => {
  const [{ default: Page }, { RedirectIfLoggedIn }] = await Promise.all([load(), guards()]);
  return {
    Component: () => (
      <RedirectIfLoggedIn>
        <Page />
      </RedirectIfLoggedIn>
    ),
  };
};

export const router = createBrowserRouter([
  {
    path: '/',
    Component: RootLayout,
    HydrateFallback: PageSkeleton,
    ErrorBoundary: ErrorPage,
    children: [
      {
        index: true,
        lazy: async () => ({ Component: (await import('./features/landing/LandingPage')).default }),
      },

      // ---------- Accounts ----------
      { path: 'login', lazy: guestOnly(() => import('./features/auth/LoginPage')) },
      { path: 'register', lazy: guestOnly(() => import('./features/auth/RegisterPage')) },
      // Back from "Continue with Google / GitHub" (ADR 0022).
      {
        path: 'oauth/done',
        lazy: async () => ({ Component: (await import('./features/auth/OAuthDonePage')).default }),
      },
      {
        path: 'forgot-password',
        lazy: async () => ({ Component: (await passwordPages()).ForgotPasswordPage }),
      },
      {
        path: 'reset-password',
        lazy: async () => ({ Component: (await passwordPages()).ResetPasswordPage }),
      },
      // Privacy notice (BT-10): open to everyone, logged in or not.
      {
        path: 'privacy',
        lazy: async () => ({ Component: (await import('./features/privacy/PrivacyPage')).default }),
      },
      // Terms of Service: agreed to at sign-up; open to everyone.
      {
        path: 'terms',
        lazy: async () => ({ Component: (await import('./features/terms/TermsPage')).default }),
      },
      {
        path: 'onboarding',
        lazy: async () => ({
          Component: (await import('./features/onboarding/OnboardingPage')).default,
        }),
      },
      // The component gallery is a developer tool: only in `npm run dev`, never in the built site.
      ...(import.meta.env.DEV
        ? [
            {
              path: 'ui-kit',
              lazy: async () => ({ Component: (await import('./pages/UiKitPage')).default }),
            },
          ]
        : []),

      // ---------- Worker ----------
      {
        path: 'worker',
        lazy: async () => ({
          Component: (await import('./app/workerLayout')).WorkerLayout,
        }),
        children: [
          { index: true, element: <Navigate to="home" replace /> },
          // Design refresh: the worker's first page, and the daily summary on screen.
          {
            path: 'home',
            lazy: async () => ({
              Component: (await import('./features/home/WorkerHomePage')).default,
            }),
          },
          {
            path: 'summary',
            lazy: async () => ({
              Component: (await import('./features/home/DailySummaryPage')).default,
            }),
          },
          { path: 'alerts', lazy: async () => ({ Component: (await alerts()).WorkerAlerts }) },
          {
            path: 'jobs',
            lazy: async () => ({ Component: (await import('./features/jobs/JobsPage')).default }),
          },
          {
            path: 'jobs/:id',
            lazy: async () => ({
              Component: (await import('./features/jobs/JobDetailPage')).default,
            }),
          },
          ...sharedSideRoutes,
        ],
      },

      // ---------- Employer ----------
      {
        path: 'employer',
        lazy: async () => ({ Component: (await app()).EmployerLayout }),
        children: [
          { index: true, element: <Navigate to="home" replace /> },
          {
            path: 'home',
            lazy: async () => ({
              Component: (await import('./features/home/EmployerHomePage')).default,
            }),
          },
          { path: 'alerts', lazy: async () => ({ Component: (await alerts()).EmployerAlerts }) },
          {
            path: 'jobs',
            lazy: async () => ({
              Component: (await import('./features/employer/MyJobsPage')).default,
            }),
          },
          {
            path: 'jobs/new',
            lazy: async () => ({
              Component: (await import('./features/employer/PostJobPage')).default,
            }),
          },
          {
            path: 'jobs/:id',
            lazy: async () => ({
              Component: (await import('./features/employer/ApplicantsPage')).default,
            }),
          },
          ...sharedSideRoutes,
        ],
      },

      // ---------- Admin ----------
      {
        path: 'admin',
        lazy: async () => ({ Component: (await import('./app/adminLayout')).AdminLayout }),
        children: [
          { index: true, element: <Navigate to="overview" replace /> },
          {
            path: 'overview',
            lazy: async () => ({
              Component: (await import('./features/admin/OverviewPage')).default,
            }),
          },
          {
            path: 'delivery-logs',
            lazy: async () => ({
              Component: (await import('./features/admin/DeliveryLogsPage')).default,
            }),
          },
          {
            path: 'test-sms',
            lazy: async () => ({
              Component: (await import('./features/admin/TestSmsPage')).default,
            }),
          },
          {
            path: 'spam',
            lazy: async () => ({
              Component: (await import('./features/admin/SpamReviewPage')).default,
            }),
          },
          {
            path: 'announcements',
            lazy: async () => ({
              Component: (await import('./features/admin/AnnouncementsPage')).default,
            }),
          },
          {
            path: 'models',
            lazy: async () => ({
              Component: (await import('./features/admin/ModelsPage')).default,
            }),
          },
          {
            path: 'notification-rules',
            lazy: async () => ({
              Component: (await import('./features/admin/NotificationRulesPage')).default,
            }),
          },
          { path: 'users', lazy: async () => ({ Component: (await admin()).UsersPage }) },
          { path: 'users/:id', lazy: async () => ({ Component: (await admin()).UserDetailPage }) },
          { path: 'jobs', lazy: async () => ({ Component: (await admin()).AdminJobsPage }) },
          { path: 'audit-log', lazy: async () => ({ Component: (await admin()).AuditLogPage }) },
          settingsRoute,
        ],
      },
      { path: '*', Component: NotFoundPage },
    ],
  },
]);
