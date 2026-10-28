import { z } from "zod";

/** Minutes east of UTC; blank stays unknown rather than assuming WIB. */
export const brokerUtcOffsetInput = z.preprocess(
  (value) => value == null || String(value).trim() === "" ? null : Number(value),
  z.number().int().min(-720).max(840).multipleOf(15).nullable(),
);
