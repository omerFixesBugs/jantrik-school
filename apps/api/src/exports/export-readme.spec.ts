import { exportReadme } from './export-readme.js';

// The export's README (docs/exit.md → Format): the download link lasts 2 minutes and works once;
// the export itself can be downloaded for 7 days (review round 1 of #58, nit 15). Bangla text
// takes Bangla digits.

const readme = exportReadme({
  institute: { id: 'i', slug: 'shapla', name: 'শাপলা উচ্চ বিদ্যালয়', timezone: 'Asia/Dhaka' },
  exportId: 'e',
  createdAt: new Date('2026-11-30T00:00:00Z'),
  requestedBy: 'OWNER',
  files: [],
  excluded: [],
});

describe('the export README', () => {
  it('says the link lasts 2 minutes, once, and the export 7 days, in both languages', () => {
    expect(readme).toContain('৭ দিন');
    expect(readme).toContain('২ মিনিট');
    expect(readme).not.toMatch(/লিংক তৈরি হওয়ার পর/);
    expect(readme).toContain('7 days');
    expect(readme).toContain('2 minutes');
  });
});
