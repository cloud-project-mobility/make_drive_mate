import { createContext } from 'react';
import type { ActionResult, ActiveTrip } from '../domain/types';

export type RecorderStatus = 'idle' | 'requesting' | 'recording' | 'paused' | 'error';
export interface RecorderContextValue {
  status: RecorderStatus;
  activeTrip: ActiveTrip | null;
  distanceKm: number;
  durationSeconds: number;
  accuracy: number | null;
  position: { latitude: number; longitude: number; timestamp: number } | null;
  error: string | null;
  backgroundActive: boolean;
  backgroundNotice: string | null;
  start: (
    vehicleId: string,
    locations?: { origin?: string; destination?: string; planId?: string },
  ) => Promise<ActionResult>;
  pause: () => void;
  resume: () => Promise<ActionResult>;
  finish: () => Promise<ActionResult>;
  cancel: () => Promise<void>;
  /** Synchronous guard for delayed data replacement, including permission requests. */
  isBusy: () => boolean;
}

export const RecorderContext = createContext<RecorderContextValue | null>(null);
