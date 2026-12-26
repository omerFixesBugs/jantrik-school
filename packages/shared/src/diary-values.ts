// What every page's first load uses from the diary: the drafts' key for a general note (the
// "can't reach the server" screen counts the drafts). Apart from diary.ts, so the app shell does
// not carry the diary's rules and the SMS length counter they need (docs/design.md → Performance
// budget).

/** The key of a section's general note where a subject id would be (drafts, lists). */
export const DIARY_GENERAL = 'general';
