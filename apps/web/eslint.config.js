import next from '@jantrik/eslint-config/next';

const config = [
  ...next,
  {
    // Documents (sprint 1 P8, review focus 1): a template is data; nothing in its renderer or pages
    // may inject markup (template-safety.test.ts scans the rest).
    files: [
      'src/components/documents/**/*.{ts,tsx}',
      'src/app/(app)/documents/**/*.{ts,tsx}',
      'src/lib/documents/**/*.{ts,tsx}',
    ],
    rules: { 'react/no-danger': 'error' },
  },
  {
    // The help sheet draws pages from docs/help with React elements only, never their HTML.
    files: ['src/components/help/**/*.{ts,tsx}', 'src/lib/help/**/*.{ts,tsx}'],
    rules: { 'react/no-danger': 'error' },
  },
];

export default config;
