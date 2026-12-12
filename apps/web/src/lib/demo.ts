/**
 * The demo server's build (NEXT_PUBLIC_JANTRIK_DEMO=1, docs/deploy-demo.md): the "Demo" strip,
 * the "Try Jantrik" page and the demo inbox. Inlined at build time; every other build leaves
 * them out.
 */
export const IS_DEMO = process.env.NEXT_PUBLIC_JANTRIK_DEMO === '1';
