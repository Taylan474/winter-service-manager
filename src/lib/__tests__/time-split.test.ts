import { describe, it, expect } from "vitest";
import { splitTimeRange } from "../time-split";

describe("splitTimeRange", () => {
  it("splits evenly into back-to-back slots", () => {
    const slots = splitTimeRange("06:00", "09:00", 60);
    expect(slots).toHaveLength(60);
    expect(slots![0]).toEqual({ startTime: "06:00", endTime: "06:03", minutes: 3 });
    expect(slots![59]).toEqual({ startTime: "08:57", endTime: "09:00", minutes: 3 });
  });

  it("gives leftover minutes to the first streets and keeps the total exact", () => {
    const slots = splitTimeRange("06:00", "06:10", 3)!;
    expect(slots.map((s) => s.minutes)).toEqual([4, 3, 3]);
    expect(slots.map((s) => `${s.startTime}-${s.endTime}`)).toEqual(["06:00-06:04", "06:04-06:07", "06:07-06:10"]);
  });

  it("rejects end before start and ranges shorter than 1 minute per street", () => {
    expect(splitTimeRange("09:00", "06:00", 3)).toBeNull();
    expect(splitTimeRange("06:00", "06:02", 3)).toBeNull();
    expect(splitTimeRange("06:00", "07:00", 0)).toBeNull();
  });
});
