import type { DocumentFont } from '@jantrik/shared';

// The print faces a template uses (sprint 1 P9b, as the ID card print page loads them): every
// face and weight, and the Latin face that draws the ASCII digits of identifiers on a Bangla page.

const FACE_VAR: Record<DocumentFont, string> = {
  body: '--font-body',
  display: '--font-display',
  latin: '--font-latin',
  arabic: '--font-arabic',
};
const SAMPLE = 'অআকখ০১২ Aa01';

/** Loads the faces by next/font's own family names; a face that fails prints in the fallback. */
export async function loadFaces(faces: { font: DocumentFont; weight: number }[]): Promise<void> {
  const root = getComputedStyle(document.documentElement);
  const loads = faces.flatMap(({ font, weight }) =>
    [FACE_VAR[font], FACE_VAR.latin].map((v) => {
      const family = root.getPropertyValue(v).trim();
      return family
        ? document.fonts.load(`${weight} 12pt ${family}`, SAMPLE).catch(() => [])
        : Promise.resolve([]);
    }),
  );
  await Promise.all(loads);
  await document.fonts.ready;
}
