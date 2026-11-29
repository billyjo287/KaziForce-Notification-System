import { Mail, Phone } from 'lucide-react';
import { lazy, Suspense } from 'react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useUpdateProfile } from '../../api/hooks';
import { LocationSelect } from '../../components/LookupSelects';
import { BackLink } from '../../components/ui/BackLink';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { FormAlert } from '../../components/ui/FormAlert';
import { Input } from '../../components/ui/Input';
import { formatPhone } from '../../lib/phone';
import { useApiErrorMessage } from '../../lib/useApiErrorMessage';
import { usePageTitle } from '../../lib/usePageTitle';
import { sidePath, useAuth } from '../../stores/auth';
import { showToast } from '../../stores/toasts';
import type { User } from '../../types/api';
import { PhoneVerification } from '../onboarding/PhoneVerification';
import '../employer/strings';
import { SkillPicker } from './SkillPicker';
import './strings';

/**
 * Worker "Your profile" (name, place, up to 5 skills) and employer "Company profile"
 * (company name, place). Both can change their phone number.
 */
export default function ProfilePage() {
  const user = useAuth((s) => s.user);
  if (!user) return null;
  return <ProfileForm user={user} />;
}

function ProfileForm({ user }: { user: User }) {
  const { t } = useTranslation();
  const isEmployer = user.role === 'business';
  usePageTitle(t(isEmployer ? 'employer.company.title' : 'profile.title'));
  const update = useUpdateProfile();
  const errorMessage = useApiErrorMessage();
  const [name, setName] = useState(isEmployer ? (user.companyName ?? '') : user.name);
  const [locationId, setLocationId] = useState(user.location?.id);
  const [skillIds, setSkillIds] = useState(user.skills.map((s) => s.id));
  const [nameError, setNameError] = useState<string | undefined>();
  const [areaError, setAreaError] = useState<string | undefined>();
  const [serverError, setServerError] = useState<string | null>(null);
  const [changingPhone, setChangingPhone] = useState(false);
  const [changingEmail, setChangingEmail] = useState(false);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const nameBad = name.trim().length < 2;
    // Workers must keep an area: it decides which jobs come first and which alerts they get.
    const areaBad = !isEmployer && !locationId;
    setNameError(nameBad ? t('validation.nameMin') : undefined);
    setAreaError(areaBad ? t('profile.locationRequired') : undefined);
    if (nameBad || areaBad) return;
    setServerError(null);
    try {
      await update.mutateAsync(
        isEmployer
          ? { companyName: name.trim(), locationId: locationId ?? null }
          : { name: name.trim(), locationId: locationId ?? null, skillIds },
      );
      showToast({ message: t('common.saved') });
    } catch (error) {
      setServerError(errorMessage(error));
    }
  }

  return (
    <div className="max-w-2xl">
      <BackLink to={`${sidePath(user.role)}/settings`}>{t('profile.back')}</BackLink>
      <h1 className="mb-6 text-3xl font-bold">
        {t(isEmployer ? 'employer.company.title' : 'profile.title')}
      </h1>

      <Card>
        <form onSubmit={save} noValidate className="flex flex-col gap-6">
          {serverError && <FormAlert>{serverError}</FormAlert>}
          <Input
            label={t(isEmployer ? 'employer.company.name' : 'profile.name')}
            help={isEmployer ? t('employer.company.nameHelp') : undefined}
            autoComplete={isEmployer ? 'organization' : 'name'}
            value={name}
            onChange={(e) => setName(e.target.value)}
            error={nameError}
          />
          <LocationSelect
            label={t(isEmployer ? 'employer.company.location' : 'profile.location')}
            help={isEmployer ? undefined : t('profile.locationHelp')}
            placeholder={t('employer.post.choose')}
            value={locationId}
            onChange={setLocationId}
            error={areaError}
          />

          {!isEmployer && <SkillPicker value={skillIds} onChange={setSkillIds} />}

          <Button type="submit" size="lg" disabled={update.isPending} className="self-start">
            {update.isPending ? t('common.saving') : t('common.save')}
          </Button>
        </form>
      </Card>

      <Card className="mt-6">
        <h2 className="flex items-center gap-2 text-xl font-bold">
          <Phone aria-hidden="true" className="size-5" />
          {t('profile.phoneTitle')}
        </h2>
        {changingPhone ? (
          <div className="mt-4">
            <PhoneVerification onVerified={() => setChangingPhone(false)} />
          </div>
        ) : (
          <div className="mt-2 flex flex-col items-start gap-3">
            <p className="text-lg">
              {user.phone && user.phoneVerified
                ? t('profile.phoneVerified', { phone: formatPhone(user.phone) })
                : t('profile.phoneNone')}
            </p>
            <Button variant="secondary" onClick={() => setChangingPhone(true)}>
              {user.phone ? t('profile.changePhone') : t('profile.addPhone')}
            </Button>
          </div>
        )}
      </Card>

      {/* Email: optional (phone-only sign-ups can add one), changed only with a code. */}
      <Card className="mt-6">
        {changingEmail || !user.email ? (
          <Suspense fallback={null}>
            <EmailBox mode={user.email ? 'change' : 'add'} onDone={() => setChangingEmail(false)} />
          </Suspense>
        ) : (
          <>
            <h2 className="flex items-center gap-2 text-xl font-bold">
              <Mail aria-hidden="true" className="size-5" />
              {t('profile.emailTitle')}
            </h2>
            <div className="mt-2 flex flex-col items-start gap-3">
              <p className="text-lg">
                {user.emailConfirmed
                  ? t('profile.emailConfirmed', { email: user.email })
                  : t('profile.emailUnconfirmed', { email: user.email })}
              </p>
              <Button variant="secondary" onClick={() => setChangingEmail(true)}>
                {t('profile.changeEmail')}
              </Button>
            </div>
          </>
        )}
      </Card>
    </div>
  );
}

const EmailBox = lazy(() => import('../auth/ConfirmEmailBanner'));
