import type { Vehicle } from '../domain/types';
import type { BackendClient } from './backend';
import type { AuctionResult, HoldingCriteria } from './onbidValuation';

export interface AuctionAnalysisInput {
  vehicle: {
    make: string | null;
    model: string;
    fuel: string | null;
    vehicle_category: string | null;
    age_years: number;
    model_year?: number;
    odometer_km: number;
    engine_cc: number | null;
  };
  holding_criteria?: HoldingCriteria;
  monthly_km: number;
  months: number[];
  monthly_upkeep_krw: number;
}
export interface AuctionCacheEntry {
  result: AuctionResult;
  input: AuctionAnalysisInput;
  createdAt: string;
  demoInput: boolean;
}
// Client identity changes on login/logout/server changes. Never persist this cache.
export const auctionResultTtlMs = 30 * 60 * 1000;
const cache = new WeakMap<
  BackendClient,
  { key: string; entry: AuctionCacheEntry; expiresAt: number }
>();
const latestAnalysis = new WeakMap<BackendClient, { key: string; revision: number }>();

export function reserveAuctionRevision(client: BackendClient, key: string): number {
  const revision = (latestAnalysis.get(client)?.revision ?? 0) + 1;
  latestAnalysis.set(client, { key, revision });
  return revision;
}

export function isCurrentAuctionRevision(client: BackendClient, key: string, revision: number) {
  const latest = latestAnalysis.get(client);
  return latest?.key === key && latest.revision === revision;
}

const listeners = new Set<() => void>();
export const auctionVehicleKey = (vehicle: Vehicle | undefined, demo: boolean) =>
  JSON.stringify([vehicle ?? null, demo]);
export function readAuctionCache(client: BackendClient, key: string, now = Date.now()) {
  const value = cache.get(client);
  return value?.key === key && now < value.expiresAt ? value.entry : null;
}
export function auctionCacheExpiry(client: BackendClient, key: string) {
  const value = cache.get(client);
  return value?.key === key ? value.expiresAt : null;
}
export function writeAuctionCache(client: BackendClient, key: string, entry: AuctionCacheEntry) {
  cache.set(client, { key, entry, expiresAt: Date.now() + auctionResultTtlMs });
  listeners.forEach((listener) => listener());
}
export function clearAuctionCache(client: BackendClient, key: string) {
  if (cache.get(client)?.key === key) {
    cache.delete(client);
    listeners.forEach((listener) => listener());
  }
}
export function subscribeAuctionCache(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
