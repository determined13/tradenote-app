// Local OCR for MT5 screenshots: runs entirely in the browser with
// tesseract.js (no API key, no upload). Used when the AI reader is not
// configured, rate limited or failing. Less accurate than the AI, so the
// preview asks the user to check every row.

import { parseMt5OcrText } from "@/lib/import/ocr-text";
import { extractedTradeSchema } from "@/lib/import/mt5";
import type { ScreenshotRead } from "@/lib/import/screenshot-cache";
import type { AccountCurrency } from "@/lib/types/trade";

/**
 * Tesseract expects dark text on a light page. MT5 uses coloured numbers
 * (blue profit, red loss) on a dark or a light theme. Coloured text stands out
 * from a dark page in its brightest channel and from a light page in its
 * darkest one, so pick the channel by theme, then invert dark pages. Small
 * screenshots are enlarged first.
 */
async function prepare(file: Blob): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(file);
  const scale = bitmap.width < 1400 ? 2 : 1;
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width * scale;
  canvas.height = bitmap.height * scale;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();

  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = image.data;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += (d[i] + d[i + 1] + d[i + 2]) / 3;
  const dark = sum / (d.length / 4) < 128;
  for (let i = 0; i < d.length; i += 4) {
    const v = dark ? 255 - Math.max(d[i], d[i + 1], d[i + 2]) : Math.min(d[i], d[i + 1], d[i + 2]);
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

/** Reads each screenshot with OCR; one result per file, in order. */
export async function readScreenshotsWithOcr(files: Blob[], currency: AccountCurrency): Promise<ScreenshotRead[]> {
  // Loaded on demand: the OCR engine is several MB and most reads never need it.
  const { createWorker, PSM } = await import("tesseract.js");
  const worker = await createWorker("eng");
  try {
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK, preserve_interword_spaces: "1" });
    const reads: ScreenshotRead[] = [];
    for (const file of files) {
      let text = "";
      let unreadable = false;
      try {
        const canvas = await prepare(file);
        text = (await worker.recognize(canvas)).data.text;
        canvas.width = canvas.height = 0; // release the pixel buffer before the next screenshot
      } catch {
        unreadable = true; // one bad file must not stop the others
      }
      const parsed = parseMt5OcrText(text, currency);
      const trades = parsed.trades.flatMap((t) => {
        const valid = extractedTradeSchema.safeParse(t);
        return valid.success ? [valid.data] : [];
      });
      const invalid = parsed.invalid + (parsed.trades.length - trades.length);
      reads.push({
        trades,
        invalid,
        note: unreadable ? "Ada screenshot yang tidak bisa dibuka sebagai gambar." : null,
        detected: { number: null, currency, broker: null },
        facts: { kind: "screenshot", invalid, unmatched: 0, unsupported: 0, reportedNet: null },
      });
    }
    return reads;
  } finally {
    await worker.terminate();
  }
}
