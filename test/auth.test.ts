import { describe, expect, it } from "vitest";
import { basicTraveller, hasBearer, safeEqual } from "../src/auth";
import type { Env } from "../src/types";
import { MemoryKV, TOKEN } from "./helpers";

const env: Env = { KETTLE: new MemoryKV(), HOUSEHOLD_TOKEN: TOKEN, TRAVELLERS: "alex,sam" };
const req = (authorization?: string) =>
  new Request("https://kettle.test/", { headers: authorization ? { authorization } : {} });

describe("safeEqual", () => {
  it("compares strings", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
    expect(safeEqual("", "")).toBe(true);
  });
});

describe("bearer", () => {
  it("accepts the household token", () => {
    expect(hasBearer(req(`Bearer ${TOKEN}`), env)).toBe(true);
  });
  it("rejects wrong, missing or non-bearer auth", () => {
    expect(hasBearer(req("Bearer nope"), env)).toBe(false);
    expect(hasBearer(req(), env)).toBe(false);
    expect(hasBearer(req(`Basic ${btoa(`sam:${TOKEN}`)}`), env)).toBe(false);
  });
  it("rejects everything when no token is configured", () => {
    expect(hasBearer(req("Bearer "), { KETTLE: new MemoryKV() })).toBe(false);
    expect(hasBearer(req("Bearer undefined"), { KETTLE: new MemoryKV() })).toBe(false);
  });
});

describe("basic (OwnTracks)", () => {
  it("returns the traveller for good credentials, case-insensitively", () => {
    expect(basicTraveller(req(`Basic ${btoa(`sam:${TOKEN}`)}`), env)).toBe("sam");
    expect(basicTraveller(req(`Basic ${btoa(`Alex:${TOKEN}`)}`), env)).toBe("alex");
  });
  it("rejects a wrong password, an unknown user, or junk", () => {
    expect(basicTraveller(req(`Basic ${btoa("sam:wrong")}`), env)).toBeNull();
    expect(basicTraveller(req(`Basic ${btoa(`bob:${TOKEN}`)}`), env)).toBeNull();
    expect(basicTraveller(req("Basic !!!"), env)).toBeNull();
    expect(basicTraveller(req(`Bearer ${TOKEN}`), env)).toBeNull();
  });
});
