import { describe, expect, it } from "vitest";
import {
  ceilMin,
  floorMin,
  formatTime,
  formatWindow,
  roadWindow,
  startMessage,
  trainWindow,
} from "../src/tripMath";
import { T0 } from "./helpers";

const MIN = 60;

describe("rounding", () => {
  it("floors and ceils to whole minutes", () => {
    expect(floorMin(T0 + 59)).toBe(T0);
    expect(ceilMin(T0 + 1)).toBe(T0 + MIN);
    expect(ceilMin(T0)).toBe(T0);
    expect(floorMin(T0)).toBe(T0);
  });
});

describe("drive", () => {
  it("uses a 3 min floor on the late margin for short remaining time", () => {
    const eta = T0 + 20 * MIN; // remaining 10 min → 10% = 1 min < 3 min
    expect(roadWindow("drive", eta, 10 * MIN)).toEqual({ etaEarly: eta - 2 * MIN, etaLate: eta + 3 * MIN });
  });
  it("uses 10% of remaining when that is larger", () => {
    const eta = T0 + 60 * MIN; // remaining 60 min → 6 min
    expect(roadWindow("drive", eta, 60 * MIN)).toEqual({ etaEarly: eta - 2 * MIN, etaLate: eta + 6 * MIN });
  });
  it("rounds outwards to whole minutes", () => {
    const eta = T0 + 30; // 18:00:30
    const w = roadWindow("drive", eta, 5 * MIN);
    expect(w.etaEarly).toBe(T0 - 2 * MIN); // floor(17:58:30) = 17:58
    expect(w.etaLate).toBe(T0 + 4 * MIN); // ceil(18:03:30) = 18:04
  });
  it("narrows as remaining time shrinks", () => {
    const eta = T0 + 90 * MIN;
    const far = roadWindow("drive", eta, 90 * MIN);
    const near = roadWindow("drive", eta, 20 * MIN);
    expect(near.etaLate - near.etaEarly).toBeLessThan(far.etaLate - far.etaEarly);
  });
});

describe("walk", () => {
  it("is -1 / +2 min regardless of remaining time", () => {
    const eta = T0 + 30 * MIN;
    expect(roadWindow("walk", eta, 120 * MIN)).toEqual({ etaEarly: eta - MIN, etaLate: eta + 2 * MIN });
  });
});

describe("transit", () => {
  it("uses a 5 min floor", () => {
    const eta = T0 + 20 * MIN;
    expect(roadWindow("transit", eta, 20 * MIN)).toEqual({ etaEarly: eta - 2 * MIN, etaLate: eta + 5 * MIN });
  });
  it("uses 15% of remaining when larger", () => {
    const eta = T0 + 60 * MIN; // 15% of 60 = 9 min
    expect(roadWindow("transit", eta, 60 * MIN).etaLate).toBe(eta + 9 * MIN);
  });
});

describe("train", () => {
  it("adds the last leg and a 3 min floor", () => {
    const arr = T0 + 40 * MIN;
    expect(trainWindow(arr, 10 * MIN)).toEqual({ etaEarly: arr + 9 * MIN, etaLate: arr + 13 * MIN });
  });
  it("uses 20% of the last leg when larger", () => {
    const arr = T0 + 40 * MIN; // 20% of 30 = 6 min
    expect(trainWindow(arr, 30 * MIN)).toEqual({ etaEarly: arr + 29 * MIN, etaLate: arr + 36 * MIN });
  });
  it("has no window when cancelled", () => {
    expect(trainWindow(T0, 600, true)).toBeNull();
  });
});

describe("formatting", () => {
  it("formats in Europe/London (GMT in December)", () => {
    expect(formatTime(T0)).toBe("18:00");
  });
  it("formats in Europe/London (BST in summer)", () => {
    expect(formatTime(Date.UTC(2026, 6, 1, 17, 5) / 1000)).toBe("18:05");
  });
  it("formats a window with an en dash", () => {
    expect(formatWindow({ etaEarly: T0 + 40 * MIN, etaLate: T0 + 55 * MIN })).toBe("18:40–18:55");
    expect(formatWindow({ etaEarly: null, etaLate: null })).toBeNull();
  });
  it("builds the start message", () => {
    const w = { etaEarly: T0 + 40 * MIN, etaLate: T0 + 55 * MIN };
    expect(startMessage("Home", "drive", w)).toBe("Heading home 🚗 Home between 18:40 and 18:55");
    expect(startMessage("Gym", "walk", w)).toBe("Heading to Gym 🚶 Gym between 18:40 and 18:55");
  });
});
