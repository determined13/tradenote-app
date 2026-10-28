import { describe, expect, it } from "vitest";
import { brokerUtcOffsetInput } from "./account-settings";

describe("broker offset settings", () => {
  it("accepts blank as unknown and validates range and quarter-hour increments", () => {
    for (const empty of [undefined, null, "", " "]) expect(brokerUtcOffsetInput.parse(empty)).toBeNull();
    expect(brokerUtcOffsetInput.parse("120")).toBe(120);
    expect(brokerUtcOffsetInput.parse("-720")).toBe(-720);
    expect(brokerUtcOffsetInput.parse("840")).toBe(840);
    for (const invalid of ["121", "-735", "855", "abc", "120.5"]) expect(brokerUtcOffsetInput.safeParse(invalid).success).toBe(false);
  });
});
