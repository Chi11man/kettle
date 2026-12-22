import { describe, expect, it } from "vitest";
import { displayName, travellers } from "../src/travellers";
import { HttpError } from "../src/http";
import { bearer, post, setup, TOKEN } from "./helpers";
import type { Env } from "../src/types";

const env = (TRAVELLERS?: string) => ({ TRAVELLERS }) as Env;

describe("travellers config", () => {
  it("reads comma-separated ids, trimmed and lower-cased", () => {
    expect(travellers(env("alex, Sam ,robin"))).toEqual(["alex", "sam", "robin"]);
    expect(displayName("robin")).toBe("Robin");
  });

  it.each([[undefined], [""], ["alex,alex"], ["alex,s m"], ["1alex"], [Array.from({ length: 11 }, (_, i) => `p${i}`).join(",")]])(
    "refuses a missing or malformed list: %s",
    (raw) => {
      expect(() => travellers(env(raw))).toThrow(HttpError);
    },
  );

  it("works with any household: a configured third person can travel, others can't", async () => {
    const { call } = setup({ TRAVELLERS: "alex,sam,robin" });
    const trip = { mode: "drive", destinationName: "Home", destination: { lat: 51.46, lon: -0.97 }, travelSeconds: 900 };
    expect((await call("/trip", post({ traveller: "robin", ...trip }))).status).toBe(200);
    expect((await call("/trip", post({ traveller: "bob", ...trip }))).status).toBe(400);
    const status = await (await call("/status", { headers: bearer(TOKEN) })).json();
    expect(status.trips.map((t: { traveller: string }) => t.traveller)).toEqual(["Robin"]);
  });

  it("serves the traveller list to the web app, and explains a missing config", async () => {
    let res = await setup().call("/go/config.json");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ travellers: [{ id: "alex", name: "Alex" }, { id: "sam", name: "Sam" }] });
    res = await setup({ TRAVELLERS: "" }).call("/go/config.json");
    expect(res.status).toBe(500);
    expect((await res.json()).error).toMatch(/npm run configure/);
  });
});
