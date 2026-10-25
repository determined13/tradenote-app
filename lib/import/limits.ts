// Upload limits, shared by the import page and its Server Actions.
export const MAX_IMAGES = 10;
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
/**
 * Total upload per import. Vercel rejects request bodies over 4.5 MB, and
 * next.config.ts allows 4 MB for Server Actions; this leaves room for form overhead.
 */
export const MAX_UPLOAD_BYTES = 3.8 * 1024 * 1024;
export const MAX_REPORT_CHARS = 60_000;
