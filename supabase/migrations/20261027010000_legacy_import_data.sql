-- Data-only repair. No row or fingerprint is deleted/rekeyed blindly.
-- Forward-only: restoring the old interpretation would require the pre-migration
-- backup. Do not blanket-remove SL tags that later imports may have added.
-- Old sources did not distinguish unavailable SL from absent SL. Preserve all
-- numbers and mark unobserved values unknown. Reimport reconciles identities
-- only when source deal IDs / exact geometry prove a match, archiving changes.
update public.trades
set tags = array_append(tags, 'sl-unknown')
where source in ('broker_report', 'screenshot') and stop_loss is null
  and not (tags && array['sl-none', 'sl-unknown', 'sl']);

-- Make configuration-failed Lynk events eligible for an explicit resend. This
-- does not send mail or grant access by itself. Run the documented retry command
-- only after the product filter and email configuration have been completed.
update public.payment_events set processed_at = null
where source = 'lynk' and result = 'ignored_no_product_filter';
