import type { ActiveTrip } from '../domain/types';
import type { BackgroundTripRecord, TripBinding } from './backgroundTripJournal';

/** Web never requests background permission or imports native task modules. */
export const nativeTripCapture = {
  async prepare(): Promise<{ enabled: boolean; notice: string | null }> {
    return { enabled: false, notice: null };
  },
  async begin(_scope: string | null, _trip: ActiveTrip): Promise<BackgroundTripRecord> {
    throw new Error('브라우저에서는 화면을 보고 있을 때만 위치를 기록해요.');
  },
  async reconcileIdle(_scope: string | null): Promise<void> {},
  async restore(_binding: TripBinding): Promise<BackgroundTripRecord | null> {
    return null;
  },
  async pause(_binding: TripBinding): Promise<BackgroundTripRecord | null> {
    return null;
  },
  async cancel(_binding: TripBinding): Promise<BackgroundTripRecord | null> {
    return null;
  },
  async clear(_binding: TripBinding): Promise<void> {},
  subscribe(
    _record: (record: BackgroundTripRecord | null) => void,
    _failure: (message: string) => void,
  ): () => void {
    return () => undefined;
  },
};
