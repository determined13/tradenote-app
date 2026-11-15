// Upload limits, shared by the import page and its Server Actions.
export const MAX_IMAGES = 10;
/** Screenshots per AI request (the vision model accepts at most 3); the browser sends them in groups. */
export const MAX_AI_IMAGES = 3;
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
/**
 * Total upload per import. Vercel rejects request bodies over 4.5 MB, and
 * next.config.ts allows 4 MB for Server Actions; this leaves room for form overhead.
 */
export const MAX_UPLOAD_BYTES = 3.8 * 1024 * 1024;
/** Pasted text sent to AI (slow for long reports). */
export const MAX_REPORT_CHARS = 60_000;
/** Pasted statement tables read without AI (a month of trades fits easily). */
export const MAX_STATEMENT_CHARS = 400_000;
