/**
 * The pages drawn without the app's shell: the card kiosk itself (`/attendance/kiosk/<id>`, phase
 * 2 item 9b-2, P2-9.6), full screen on a reader's computer. Its picker and tap to assign keep the
 * shell.
 */
const BARE = /^\/attendance\/kiosk\/[^/]+\/?$/;

export const isBarePath = (pathname: string): boolean => BARE.test(pathname);
