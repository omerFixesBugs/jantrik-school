import { LOCKABLE_MODULES, type LockableModule } from '@jantrik/shared';
import { CheckCircle2Icon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Pill } from '@/components/kit/pill';

// The modules to pick, one line each: CORE first, always on (ticked, fixed), then every module
// in the modules' order. The owner's /billing (self-serve step 5a) and the sign-up form (/start,
// step 6b) share it; each passes its own words (no messages are read here), so neither page
// sends the other's texts.

export const PICKER_INPUT =
  'accent-primary size-5 shrink-0 disabled:cursor-not-allowed disabled:opacity-60';

export function ModulePicker({
  testIdPrefix,
  coreName,
  alwaysOn,
  name,
  lines,
  isOn,
  isFixed = () => false,
  onTick,
  labelledBy,
}: {
  /** `billing`: the list is `billing-modules`, each line `billing-module-<m>`. */
  testIdPrefix: string;
  coreName: string;
  /** CORE's badge. */
  alwaysOn: string;
  name: (m: LockableModule) => string;
  /** The small lines under a module's name (what it does, its price…); none: no line. */
  lines: (m: LockableModule | 'CORE') => ReactNode[];
  isOn: (m: LockableModule) => boolean;
  /** On and not to be changed here (a package's own module on /billing). */
  isFixed?: (m: LockableModule) => boolean;
  onTick: (m: LockableModule, on: boolean) => void;
  /** The heading that names the list. */
  labelledBy?: string;
}) {
  const detail = (m: LockableModule | 'CORE') =>
    lines(m).map((line, i) => (
      <span key={i} className="text-muted-foreground">
        {line}
      </span>
    ));
  return (
    <ul
      className="flex flex-col divide-y rounded-lg border"
      data-testid={`${testIdPrefix}-modules`}
      aria-labelledby={labelledBy}
    >
      <li className="flex items-center gap-3 px-3 py-2.5 text-sm">
        <input type="checkbox" checked disabled aria-label={coreName} className={PICKER_INPUT} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="font-medium">{coreName}</span>
          {detail('CORE')}
        </span>
        <Pill tone="success">
          <CheckCircle2Icon aria-hidden className="size-3.5" />
          {alwaysOn}
        </Pill>
      </li>
      {LOCKABLE_MODULES.map((m) => {
        const fixed = isFixed(m);
        return (
          <li key={m}>
            <label
              className="flex cursor-pointer items-center gap-3 px-3 py-2.5 text-sm"
              data-testid={`${testIdPrefix}-module-${m}`}
            >
              <input
                type="checkbox"
                checked={fixed || isOn(m)}
                disabled={fixed}
                onChange={(e) => onTick(m, e.target.checked)}
                className={PICKER_INPUT}
              />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-medium">{name(m)}</span>
                {detail(m)}
              </span>
            </label>
          </li>
        );
      })}
    </ul>
  );
}
