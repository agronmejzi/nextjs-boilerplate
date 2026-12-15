/**
 * Release label shared by the API (/version) and the web (/version). Both apps depend on this package, so a change
 * here rebuilds both on Vercel and Render from the same commit (docs/STAGING.md).
 */
export const RELEASE = 'v2.1';
