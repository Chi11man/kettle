/** RTT next-gen API response builders, shaped per specification/main.yml. Times are ISO with Z. */

const iso = (t: number) => new Date(t * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");

export interface StopSpec {
  crs: string;
  name: string;
  arr?: number;
  dep?: number;
  arrForecast?: number;
  depForecast?: number;
  arrActual?: number;
  depActual?: number;
  displayAs?: string;
  status?: string;
  cancelled?: boolean;
}

function temporal(s: number | undefined, forecast?: number, actual?: number, cancelled?: boolean) {
  if (s == null) return undefined;
  return {
    scheduleAdvertised: iso(s),
    scheduleInternal: iso(s),
    ...(forecast != null ? { realtimeForecast: iso(forecast) } : {}),
    ...(actual != null ? { realtimeActual: iso(actual) } : {}),
    isCancelled: cancelled ?? false,
  };
}

export function serviceBody(stops: StopSpec[], identity = "W12345", date = "2026-12-20") {
  return {
    systemStatus: { realtimeNetworkRail: "OK", rttCore: "OK" },
    query: { uniqueIdentity: `gb-nr:${identity}:${date}` },
    service: {
      scheduleMetadata: { uniqueIdentity: `gb-nr:${identity}:${date}`, identity, departureDate: date, modeType: "TRAIN", inPassengerService: true },
      locations: stops.map((s) => ({
        location: { namespace: "gb-nr", description: s.name, shortCodes: [s.crs], longCodes: [`${s.crs}XXXX`] },
        temporalData: {
          arrival: temporal(s.arr, s.arrForecast, s.arrActual, s.cancelled),
          departure: temporal(s.dep, s.depForecast, s.depActual, s.cancelled),
          displayAs: s.displayAs ?? "CALL",
          status: s.status ?? null,
        },
        locationMetadata: {},
      })),
    },
  };
}

export interface LineUpSpec {
  identity: string;
  date?: string;
  dep?: number;
  arr?: number;
  forecast?: number;
  platform?: { planned?: string; actual?: string };
  displayAs?: string;
  cancelled?: boolean;
  modeType?: string;
}

export function lineUpBody(services: LineUpSpec[]) {
  return {
    systemStatus: { realtimeNetworkRail: "OK", rttCore: "OK" },
    query: {},
    services: services.map((s) => ({
      scheduleMetadata: {
        uniqueIdentity: `gb-nr:${s.identity}:${s.date ?? "2026-12-20"}`,
        identity: s.identity,
        departureDate: s.date ?? "2026-12-20",
        modeType: s.modeType ?? "TRAIN",
        inPassengerService: true,
      },
      temporalData: {
        ...(s.dep != null ? { departure: temporal(s.dep, s.forecast, undefined, s.cancelled) } : {}),
        ...(s.arr != null ? { arrival: temporal(s.arr, s.forecast, undefined, s.cancelled) } : {}),
        displayAs: s.displayAs ?? "CALL",
      },
      locationMetadata: { platform: s.platform ?? {} },
    })),
  };
}
