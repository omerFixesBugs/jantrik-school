/**
 * An id inside an in-app link of the documents code (DR-A). template-safety.test.ts allows a link
 * built at run time only as a template literal that starts with a fixed path segment and puts
 * every value through this function, so a link can never leave the app or change its path: only
 * a UUID gets through, anything else (a slash, `..`, a scheme, an empty string) throws.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function idPart(id: string): string {
  if (typeof id !== 'string' || !UUID.test(id)) throw new Error('Not an id');
  return id;
}
