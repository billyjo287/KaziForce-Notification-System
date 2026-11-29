import { Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useSkills } from '../../api/hooks';
import { useSkillName } from '../../lib/useSkillName';
import './strings';

export const MAX_SKILLS = 5;

/** "Your skills": up to 5 chips to tap. Optional; used on the profile page and in onboarding. */
export function SkillPicker({
  value,
  onChange,
}: {
  value: string[];
  onChange: (next: string[]) => void;
}) {
  const { t } = useTranslation();
  const { data: allSkills = [] } = useSkills();
  const skillName = useSkillName();
  const toggle = (id: string) =>
    onChange(
      value.includes(id)
        ? value.filter((s) => s !== id)
        : value.length < MAX_SKILLS
          ? [...value, id]
          : value,
    );
  return (
    <fieldset aria-describedby="skills-help skills-count">
      <legend className="text-lg font-bold">{t('profile.skills')}</legend>
      <p id="skills-help" className="text-ink-muted">
        {t('profile.skillsHelp')}
      </p>
      <p id="skills-count" className="mt-1 font-bold" aria-live="polite">
        {value.length >= MAX_SKILLS
          ? t('profile.skillsFull')
          : t('profile.skillsCount', { count: value.length })}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {[...allSkills]
          .sort((a, b) => skillName(a).localeCompare(skillName(b)))
          .map((skill) => {
            const chosen = value.includes(skill.id);
            const disabled = !chosen && value.length >= MAX_SKILLS;
            return (
              <button
                key={skill.id}
                type="button"
                aria-pressed={chosen}
                disabled={disabled}
                onClick={() => toggle(skill.id)}
                className={`inline-flex min-h-11 items-center gap-1.5 rounded-full border-2 px-4 font-bold transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
                  chosen
                    ? 'border-primary bg-primary text-on-primary'
                    : 'border-line-strong bg-surface text-ink hover:bg-canvas'
                }`}
              >
                {chosen && <Check aria-hidden="true" className="size-4" strokeWidth={3} />}
                {skillName(skill)}
              </button>
            );
          })}
      </div>
    </fieldset>
  );
}
