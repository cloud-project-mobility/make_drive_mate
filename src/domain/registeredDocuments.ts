import manuals from '../../assets/vehicle-manuals/links.json';
import { consultationVehicleIdentity } from './aiConsultation';
import { searchLaunchSpecs } from './launchSpecs';
import type { Vehicle } from './types';

const clean = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s/g, '');
const fuelAliases: Record<string, string> = {
  가솔린: '휘발유',
  gasoline: '휘발유',
  petrol: '휘발유',
  hev: '하이브리드',
  ev: '전기',
};

type Identity = ReturnType<typeof consultationVehicleIdentity>;
type Manual = (typeof manuals)[number];

function matchesModelYear(manual: Manual, identity: Identity) {
  const scope = manual.applicability;
  return (
    clean(identity.make ?? '').replace('자동차', '') === clean(scope.make) &&
    clean(identity.model ?? '') === clean(scope.model) &&
    identity.model_year !== null &&
    identity.model_year >= scope.year_from &&
    identity.model_year <= scope.year_to
  );
}

function matchesGeneration(manual: Manual, vehicle: Vehicle) {
  return (
    vehicle.powertrain === manual.powertrain &&
    (!vehicle.catalogId || manual.catalog_id === vehicle.catalogId)
  );
}

export function registeredDocuments(vehicle: Vehicle | undefined) {
  if (!vehicle) return { manuals: [], specs: [] };
  const identity = consultationVehicleIdentity(vehicle);
  const fuel = clean(identity.fuel ?? '');
  const matched = manuals.filter(
    (manual) =>
      matchesModelYear(manual, identity) &&
      matchesGeneration(manual, vehicle) &&
      (!fuel || manual.applicability.fuel_types.includes(fuelAliases[fuel] ?? fuel)),
  );
  const specs = searchLaunchSpecs('', identity).filter(
    ({ row }) =>
      row.powertrain === vehicle.powertrain && (!vehicle.catalogId || row.id === vehicle.catalogId),
  );
  return { manuals: matched, specs };
}

/** Keep identically named model years in other generations out of the assistant's source set. */
export function registeredManualIdentity(vehicle: Vehicle | undefined) {
  const identity = consultationVehicleIdentity(vehicle);
  if (!vehicle) return identity;
  const candidates = manuals.filter((manual) => matchesModelYear(manual, identity));
  if (candidates.length && !candidates.some((manual) => matchesGeneration(manual, vehicle))) {
    return { ...identity, model: null };
  }
  return identity;
}
