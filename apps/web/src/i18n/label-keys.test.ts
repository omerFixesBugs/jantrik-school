import { readFileSync } from 'node:fs';
import path from 'node:path';
import { LABEL_KEYS } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';

// Review of #47: the Labels screen names each renameable label by `setup.labelKey_<key>`. A key
// added to LABEL_KEYS without its message showed the raw message id.

const root = path.resolve(import.meta.dirname, '../..');
const setup = (locale: string) =>
  (
    JSON.parse(readFileSync(path.join(root, `messages/${locale}.json`), 'utf8')) as {
      setup: Record<string, string>;
    }
  ).setup;

describe.each(['bn', 'en'])(
  '%s: every renameable label has its name on the Labels screen',
  (locale) => {
    it.each([...LABEL_KEYS])('%s', (key) => {
      expect(setup(locale)[`labelKey_${key}`]?.trim()).toBeTruthy();
    });
  },
);
