import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { Vehicle } from '../domain/types';
import { useApp } from '../state/AppProvider';
import { useBackend } from '../state/BackendProvider';
import { backendMessage } from './backend';
import { priceFallbackReason, requestAuction, type AuctionResult } from './onbidValuation';
import {
  auctionVehicleKey,
  auctionCacheExpiry,
  clearAuctionCache,
  readAuctionCache,
  reserveAuctionRevision,
  isCurrentAuctionRevision,
  subscribeAuctionCache,
  writeAuctionCache,
  type AuctionAnalysisInput,
} from './auctionCache';
export type { AuctionAnalysisInput, AuctionCacheEntry } from './auctionCache';

export function useAuctionValuation(vehicle?: Vehicle) {
  const { state } = useApp();
  const { client, session, isCurrentClient } = useBackend();
  const key = auctionVehicleKey(vehicle, state.demoMode);
  const current = useRef({ key, client, pending: false });
  const generation = useRef(0);
  const [requestState, setRequestState] = useState({ key, client, busy: false, error: '' });
  const sameScope = requestState.key === key && requestState.client === client;
  const busy = sameScope && requestState.busy;
  const error = sameScope ? requestState.error : '';
  useLayoutEffect(() => {
    current.current = { key, client, pending: false };
    generation.current += 1;
    return () => {
      generation.current += 1;
    };
  }, [key, client]);
  const cached = useSyncExternalStore(
    subscribeAuctionCache,
    useCallback(() => (session ? readAuctionCache(client, key) : null), [client, key, session]),
    () => null,
  );
  useEffect(() => {
    if (!cached) return;
    const expiresAt = auctionCacheExpiry(client, key);
    if (expiresAt === null) return;
    const timer = setTimeout(
      () => {
        if (auctionCacheExpiry(client, key) === expiresAt) clearAuctionCache(client, key);
      },
      Math.max(0, expiresAt - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [cached, client, key]);
  const remember = useCallback(
    (result: AuctionResult, input: AuctionAnalysisInput, revision: number) => {
      if (
        !vehicle ||
        !isCurrentClient(client) ||
        !isCurrentAuctionRevision(client, key, revision) ||
        current.current.key !== key ||
        current.current.client !== client
      )
        return;
      writeAuctionCache(client, key, {
        result,
        input,
        createdAt: new Date().toISOString(),
        demoInput: state.demoMode,
      });
    },
    [client, isCurrentClient, key, state.demoMode, vehicle],
  );
  async function analyze(input: AuctionAnalysisInput, useLlm = false) {
    if (!session || !vehicle || current.current.pending) return null;
    current.current.pending = true;
    const sequence = ++generation.current;
    const revision = reserveAuctionRevision(client, key);
    const latest = () =>
      sequence === generation.current &&
      isCurrentClient(client) &&
      isCurrentAuctionRevision(client, key, revision);
    setRequestState({ key, client, busy: true, error: '' });
    try {
      let result: AuctionResult;
      try {
        result = await requestAuction(client, { ...input, use_llm: useLlm });
      } catch (error) {
        const reason = useLlm ? priceFallbackReason(error) : null;
        if (!reason) throw error;
        if (!latest()) return null;
        const modelResult = await requestAuction(client, { ...input, use_llm: false });
        result = {
          ...modelResult,
          explanation: { ...modelResult.explanation, fallback_reason: reason },
        };
      }
      if (!latest()) return null;
      remember(result, input, revision);
      return result;
    } catch (cause) {
      if (latest()) setRequestState({ key, client, busy: false, error: backendMessage(cause) });
      return null;
    } finally {
      if (sequence === generation.current) {
        current.current.pending = false;
        setRequestState((previous) => ({ ...previous, busy: false }));
      }
    }
  }
  return {
    cached,
    busy,
    error,
    analyze,
    remember,
    reserve: () => reserveAuctionRevision(client, key),
    isLatest: (revision: number) => isCurrentAuctionRevision(client, key, revision),
    forget: () => {
      generation.current += 1;
      reserveAuctionRevision(client, key);
      current.current.pending = false;
      clearAuctionCache(client, key);
      setRequestState({ key, client, busy: false, error: '' });
    },
  };
}
