import type { EmotionLabel } from "@/lib/analytics/psychology";

const STYLES: Record<EmotionLabel, string> = {
  "REVENGE TRADING": "border-loss/40 bg-loss/10 text-loss",
  "FOMO / LAYERING": "border-warn/40 bg-warn/10 text-warn",
  TENANG: "border-profit/30 bg-profit/10 text-profit",
};

export function EmotionBadge({ emotion, title }: { emotion: EmotionLabel; title?: string }) {
  return (
    <span
      title={title}
      className={`inline-flex shrink-0 items-center rounded-md border px-2 py-0.5 font-mono text-[11px] font-semibold tracking-wide ${STYLES[emotion]}`}
    >
      {emotion}
    </span>
  );
}
