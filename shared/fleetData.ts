export interface FleetUnit {
  unitId: string;
  dtmfCode: string;
  driverName: string;
  driverPhone: string;
  corridor: string;
  lastMilepost: number;
  cargoType: string;
  lotValueUsd: number;
  targetMinC: number;
  targetMaxC: number;
  baselineTempC: number;
  maxExcursionMinutes: number;
  reeferModel: string;
}

export interface RescueDepot {
  depotId: string;
  name: string;
  corridor: string;
  milepost: number;
  mechanicLead: string;
  hotlineNumber: string;
  bayReady: boolean;
  dryIceReserveKg: number;
}

export const FLEET_UNITS: FleetUnit[] = [
  {
    unitId: "UNIT-402",
    dtmfCode: "402",
    driverName: "Marcus Vance",
    driverPhone: "+14155550142",
    corridor: "I-5 North",
    lastMilepost: 218,
    cargoType: "Biologics mRNA Cold Pack",
    lotValueUsd: 480000,
    targetMinC: 2.0,
    targetMaxC: 8.0,
    baselineTempC: 4.4,
    maxExcursionMinutes: 45,
    reeferModel: "ThermoKing Precedent S-700"
  },
  {
    unitId: "UNIT-118",
    dtmfCode: "118",
    driverName: "Elena Rostova",
    driverPhone: "+14155550118",
    corridor: "I-80 East",
    lastMilepost: 142,
    cargoType: "Cryo Plasma Fractions",
    lotValueUsd: 310000,
    targetMinC: -25.0,
    targetMaxC: -18.0,
    baselineTempC: -21.5,
    maxExcursionMinutes: 35,
    reeferModel: "Carrier Vector 8800MT"
  },
  {
    unitId: "UNIT-205",
    dtmfCode: "205",
    driverName: "Devon Morales",
    driverPhone: "+14155550175",
    corridor: "I-10 West",
    lastMilepost: 312,
    cargoType: "Insulin Vials Lot B-19",
    lotValueUsd: 265000,
    targetMinC: 2.0,
    targetMaxC: 8.0,
    baselineTempC: 3.9,
    maxExcursionMinutes: 60,
    reeferModel: "ThermoKing Precedent C-600"
  },
  {
    unitId: "UNIT-709",
    dtmfCode: "709",
    driverName: "Hannah Okafor",
    driverPhone: "+14155550189",
    corridor: "I-5 North",
    lastMilepost: 264,
    cargoType: "Monoclonal Reagents",
    lotValueUsd: 540000,
    targetMinC: 2.0,
    targetMaxC: 6.0,
    baselineTempC: 3.5,
    maxExcursionMinutes: 30,
    reeferModel: "Carrier X4 7500"
  }
];

export const RESCUE_DEPOTS: RescueDepot[] = [
  {
    depotId: "DEPOT-NORTH-01",
    name: "Redding Cold-Chain Hub",
    corridor: "I-5 North",
    milepost: 229,
    mechanicLead: "Ray Alvarez",
    hotlineNumber: "+18005550191",
    bayReady: true,
    dryIceReserveKg: 650
  },
  {
    depotId: "DEPOT-SIERRA-02",
    name: "Truckee Mobile Reefer Unit",
    corridor: "I-80 East",
    milepost: 158,
    mechanicLead: "Priya Nair",
    hotlineNumber: "+18005550192",
    bayReady: true,
    dryIceReserveKg: 420
  },
  {
    depotId: "DEPOT-DESERT-03",
    name: "Indio Cryo Relay Yard",
    corridor: "I-10 West",
    milepost: 325,
    mechanicLead: "Tom Kowalski",
    hotlineNumber: "+18005550193",
    bayReady: true,
    dryIceReserveKg: 500
  },
  {
    depotId: "DEPOT-VALLEY-04",
    name: "Medford Emergency Reefer",
    corridor: "I-5 North",
    milepost: 274,
    mechanicLead: "Claire Jenkins",
    hotlineNumber: "+18005550194",
    bayReady: true,
    dryIceReserveKg: 380
  }
];

export function findFleetUnit(query: string): FleetUnit | undefined {
  const clean = query.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return FLEET_UNITS.find((u) => {
    const uid = u.unitId.replace(/[^A-Z0-9]/g, "");
    return uid === clean || u.dtmfCode === clean || clean.endsWith(u.dtmfCode);
  });
}

export function findNearestDepot(corridor: string, milepost: number): {
  depot: RescueDepot;
  distanceMiles: number;
  etaMinutes: number;
} {
  const corridorMatches = RESCUE_DEPOTS.filter(
    (d) => d.corridor.toLowerCase() === corridor.toLowerCase()
  );
  const pool = corridorMatches.length > 0 ? corridorMatches : RESCUE_DEPOTS;
  let best = pool[0];
  let bestDist = Math.abs(best.milepost - milepost);
  for (const depot of pool.slice(1)) {
    const dist = Math.abs(depot.milepost - milepost);
    if (dist < bestDist) {
      best = depot;
      bestDist = dist;
    }
  }
  const etaMinutes = Math.max(8, Math.round((bestDist / 52) * 60 + 5));
  return { depot: best, distanceMiles: bestDist, etaMinutes };
}
