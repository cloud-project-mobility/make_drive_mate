import { createInitialState, parseStoredState } from '../domain/state';
import type { AppState } from '../domain/types';

export class GarageSwitchError extends Error {}

export const GARAGE_KEY = '@drivemate/state:v1';
const marker = '_deviceGarage';
const archivedKey = (scope: string) => `${GARAGE_KEY}:account:${encodeURIComponent(scope)}`;

/** The marker belongs only to local storage. App state, backups and API payloads never include it. */
export function localSnapshot(serialized: string, scope: string | null): string {
  if (!scope) return serialized;
  return `{"${marker}":${JSON.stringify(encodeURIComponent(scope))},${serialized.slice(1)}`;
}

export function readLocalSnapshot(raw: string) {
  // Markers produced above contain only URI-encoded characters; the original app state's
  // size and corruption checks still apply to its exact JSON bytes.
  const header = /^\{"_deviceGarage":"([^"\\]{1,4000})",/.exec(raw);
  const parsed = parseStoredState(header ? '{' + raw.slice(header[0].length) : raw);
  try {
    if (raw.startsWith('{"_deviceGarage":') && !header) throw new Error();
    return { parsed, scope: header ? decodeURIComponent(header[1]) : null };
  } catch {
    return {
      parsed: {
        ok: false as const,
        error: '기기 차량 정보의 계정 표시를 읽을 수 없어요. 원본을 보존했어요.',
      },
      scope: null,
    };
  }
}

export async function nextLocalGarage(
  previous: { scope: string; state: AppState },
  target: string,
  storage: {
    getItem(key: string): Promise<string | null>;
    setItem(key: string, value: string): Promise<void>;
  },
): Promise<AppState> {
  if (previous.state.activeTrip)
    throw new GarageSwitchError('진행 중인 주행을 마친 뒤 다른 계정으로 전환해 주세요.');
  const saved = await storage.getItem(archivedKey(target));
  let next = { ...createInitialState(), onboarded: previous.state.onboarded };
  if (saved !== null) {
    const restored = parseStoredState(saved);
    if (!restored.ok)
      throw new GarageSwitchError('이 계정의 기기 기록을 읽지 못했어요. 기존 기록을 보존했어요.');
    next = restored.state;
  }
  await storage.setItem(archivedKey(previous.scope), JSON.stringify(previous.state));
  return next;
}

/** Once the active copy is durable, the restored archive is redundant. */
export async function releaseRestoredGarage(
  scope: string,
  storage: { removeItem(key: string): Promise<void> },
) {
  await storage.removeItem(archivedKey(scope));
}
