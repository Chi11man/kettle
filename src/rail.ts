import type { TrainRef } from "./types";

/** One row for the Shortcut's "Choose from List". */
export interface TrainOption {
  label: string;
  serviceId: string;
  runDate: string;
  fromCrs: string;
  toCrs: string;
}

/** Live state of one service between the traveller's two stations. Unix seconds. */
export interface TrainProgress {
  /** Display name of the destination station, e.g. "Reading". */
  toName: string;
  scheduledDeparture: number | null;
  expectedDeparture: number | null;
  departed: boolean;
  scheduledArrival: number;
  /** Actual if arrived, else forecast/estimate, else scheduled. */
  expectedArrival: number;
  arrived: boolean;
  cancelled: boolean;
}

export interface RailSource {
  /** Next direct departures from → to. Throws on upstream failure. */
  departures(fromCrs: string, toCrs: string): Promise<TrainOption[]>;
  /** null when the service can't be found or doesn't call at both stations in order. Throws on upstream failure. */
  progress(train: TrainRef): Promise<TrainProgress | null>;
  /** v2: a service's raw answer (parsed in v2/trainParse.ts), shared by everyone following it. null if unknown. */
  service(serviceId: string, runDate: string): Promise<unknown | null>;
  /** v2: a station's raw departure board, cached for 60 s. null when nothing's running. */
  board(crs: string): Promise<unknown | null>;
  /** v2: the raw list of every stop. */
  stops(): Promise<unknown | null>;
}
