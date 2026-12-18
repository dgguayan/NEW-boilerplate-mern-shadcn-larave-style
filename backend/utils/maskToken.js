// A share link's token is its only secret. Anything that is logged (a path, a referrer) goes through this first:
// `/api/public/reports/<token>` (the API) and `/r/<token>` (the page), in any letter case.
const SHARE_PATH = /(\/(?:api\/public\/reports|r)\/)[^/?#\s"']+/gi;

export const maskToken = (text) => (typeof text === 'string' ? text.replace(SHARE_PATH, '$1:token') : text);
