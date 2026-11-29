import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useSearchParams } from 'react-router';
import { z } from '../../lib/zod';
import { Button } from '../../components/ui/Button';
import { buttonClasses } from '../../components/ui/buttonStyles';
import { FormAlert } from '../../components/ui/FormAlert';
import { Input } from '../../components/ui/Input';
import { parseIdentifier } from './identifier';
import { PasswordInput } from '../../components/ui/PasswordInput';
import { api } from '../../lib/api';
import { useApiErrorMessage } from '../../lib/useApiErrorMessage';
import { usePageTitle } from '../../lib/usePageTitle';
import { AuthLayout } from './AuthLayout';

// Email or phone number: people who signed up with a phone get the link by SMS.
const forgotSchema = z.object({
  identifier: z
    .string()
    .trim()
    .min(1, 'validation.required')
    .refine((v) => parseIdentifier(v) !== null, 'auth.login.identifierInvalid'),
});
const resetSchema = z
  .object({
    password: z.string().min(8, 'validation.passwordMin').max(128, 'validation.tooLong'),
    confirmPassword: z.string().min(1, 'validation.confirmPassword'),
  })
  .refine((v) => v.password === v.confirmPassword, {
    path: ['confirmPassword'],
    message: 'validation.passwordsDiffer',
  });

function BackToLogin() {
  const { t } = useTranslation();
  return (
    <Link
      to="/login"
      className="min-h-11 text-lg font-bold text-kf-primary-text underline underline-offset-4"
    >
      {t('auth.forgot.backToLogin')}
    </Link>
  );
}

/** "Forgot your password?": always the same answer, so nobody can test which emails exist. */
export function ForgotPasswordPage() {
  const { t } = useTranslation();
  usePageTitle(t('auth.forgot.title'));
  const errorMessage = useApiErrorMessage();
  const [sent, setSent] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  // From the log-in page: the email already typed there.
  const typed = (useLocation().state as { email?: string } | null)?.email ?? '';
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof forgotSchema>>({
    resolver: zodResolver(forgotSchema),
    defaultValues: { identifier: typed },
  });

  const onSubmit = handleSubmit(async (values) => {
    setServerError(null);
    try {
      await api.post('/auth/forgot-password', {
        identifier: parseIdentifier(values.identifier)!.value,
      });
      setSent(true);
    } catch (error) {
      setServerError(errorMessage(error));
    }
  });

  return (
    <AuthLayout>
      <div>
        <h1 className="text-3xl font-bold">{t('auth.forgot.title')}</h1>
        <p className="mt-2 text-lg text-ink-muted">{t('auth.forgot.intro')}</p>
      </div>
      {sent ? (
        <FormAlert tone="success">{t('auth.forgot.sent')}</FormAlert>
      ) : (
        <>
          {serverError && <FormAlert>{serverError}</FormAlert>}
          <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
            <Input
              label={t('auth.forgot.email')}
              help={t('auth.forgot.emailHelp')}
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              error={errors.identifier && t(errors.identifier.message ?? 'validation.required')}
              {...register('identifier')}
            />
            <Button type="submit" size="lg" disabled={isSubmitting}>
              {t('auth.forgot.submit')}
            </Button>
          </form>
        </>
      )}
      <BackToLogin />
    </AuthLayout>
  );
}

/** The page the emailed link opens: /reset-password?token=… */
export function ResetPasswordPage() {
  const { t } = useTranslation();
  usePageTitle(t('auth.reset.title'));
  const [params] = useSearchParams();
  const token = params.get('token');
  const errorMessage = useApiErrorMessage();
  const [done, setDone] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof resetSchema>>({ resolver: zodResolver(resetSchema) });

  const onSubmit = handleSubmit(async (values) => {
    setServerError(null);
    try {
      await api.post('/auth/reset-password', { token, password: values.password });
      setDone(true);
    } catch (error) {
      setServerError(errorMessage(error));
    }
  });

  return (
    <AuthLayout>
      <h1 className="text-3xl font-bold">{t('auth.reset.title')}</h1>
      {!token ? (
        <>
          <FormAlert>{t('auth.reset.missingToken')}</FormAlert>
          <Link to="/forgot-password" className={buttonClasses('primary', 'lg')}>
            {t('auth.reset.askAgain')}
          </Link>
        </>
      ) : done ? (
        <>
          <FormAlert tone="success">{t('auth.reset.done')}</FormAlert>
          <Link to="/login" className={buttonClasses('primary', 'lg')}>
            {t('auth.login.submit')}
          </Link>
        </>
      ) : (
        <>
          {serverError && <FormAlert>{serverError}</FormAlert>}
          <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
            <PasswordInput
              label={t('auth.reset.password')}
              help={t('auth.reset.passwordHelp')}
              autoComplete="new-password"
              error={errors.password && t(errors.password.message ?? 'validation.required')}
              {...register('password')}
            />
            <PasswordInput
              label={t('auth.reset.confirmPassword')}
              autoComplete="new-password"
              error={
                errors.confirmPassword && t(errors.confirmPassword.message ?? 'validation.required')
              }
              {...register('confirmPassword')}
            />
            <Button type="submit" size="lg" disabled={isSubmitting}>
              {t('auth.reset.submit')}
            </Button>
          </form>
          <BackToLogin />
        </>
      )}
    </AuthLayout>
  );
}
