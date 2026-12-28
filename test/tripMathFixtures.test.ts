import { describe, expect, it } from "vitest";
import fixtures from "../fixtures/trip-math.json";
import { expiryTime, formatWindow, roadWindow, trainWindow, tripCap, windowMiddle } from "../src/tripMath";

// The same fixtures are checked by the iOS app's Swift tests (Kettle/Tests), so both stay in step.
describe("shared window-maths fixtures", () => {
  it.each(fixtures.road)("$name", (f) => {
    expect(roadWindow(f.mode as "drive" | "walk" | "transit", f.eta, f.remaining)).toEqual({ etaEarly: f.etaEarly, etaLate: f.etaLate });
  });
  it.each(fixtures.train)("$name", (f) => {
    const w = trainWindow(f.expectedArrival, f.lastLeg, f.cancelled);
    expect(w).toEqual(f.etaEarly == null ? null : { etaEarly: f.etaEarly, etaLate: f.etaLate });
  });
  it.each(fixtures.expiry)("hard end: $name", (f) => {
    expect(expiryTime(f.capAt, f.etaLate, f.extendedUntil)).toBe(f.expires);
  });
  it.each(fixtures.cap)("safety cap: $name", (f) => {
    expect(tripCap(f.mode as "drive" | "walk" | "train", f.leftAt, f.firstEta)).toBe(f.cap);
  });
  it.each(fixtures.middle)("middle of the window: $name", (f) => {
    expect(windowMiddle(f)).toBe(f.middle);
  });
  it.each(fixtures.format)("formats $name", (f) => {
    expect(formatWindow(f)).toBe(f.window);
  });
});
