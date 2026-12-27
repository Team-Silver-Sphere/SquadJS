function getVehicleActor(value) {
  const match = value.match(/^(.*_C)_(\d+)$/);
  if (!match) return null;

  return {
    vehicleClass: match[1],
    vehicleID: value
  };
}

export default {
  regex:
    /^\[([0-9.:-]+)]\[([ 0-9]*)]LogSquadTrace: \[DedicatedServer]TraceAndMessageClient\(\): ((?:SQVehicle(?:Seat)?::TakeDamage|[A-Za-z0-9_-]+_C_\d+: .*health remaining).*)$/,
  onMatch: (args, logParser) => {
    const time = args[1];
    const chainID = args[2];
    const line = args[3];
    const marker = line.match(
      /^SQVehicle(?:Seat)?::TakeDamage\[[^\]]+\] ([A-Za-z0-9_-]+_C_\d+) for [0-9.]+ damage \(type=([A-Za-z0-9_-]+)\)/
    );
    // Health summaries also cover non-vehicle actors, so confirm classes from
    // SQVehicle traces.
    const vehicleDamageMarkers =
      logParser.eventStore.vehicleDamageMarkers ||
      (logParser.eventStore.vehicleDamageMarkers = new Map());
    const vehicleClasses =
      logParser.eventStore.vehicleClasses ||
      (logParser.eventStore.vehicleClasses = new Set());

    if (marker) {
      const actor = getVehicleActor(marker[1]);
      if (!actor) return;

      const key = `${time}\0${chainID}\0${actor.vehicleID}`;
      vehicleDamageMarkers.set(key, marker[2]);
      vehicleClasses.add(actor.vehicleClass);
      if (vehicleDamageMarkers.size > 2048) {
        vehicleDamageMarkers.delete(vehicleDamageMarkers.keys().next().value);
      }
      return;
    }

    const damage = line.match(
      /^([A-Za-z0-9_-]+_C_\d+): (-?[0-9.]+) damage taken by causer (.+?) instigator \(Online Ids: ([^)]*)\)(?: EOS: ([A-Fa-f0-9]+) steam: (\d+))? (?:INVALID )?health remaining (-?[0-9.]+)$/i
    );
    if (!damage) return;

    const actor = getVehicleActor(damage[1]);
    if (!actor) return;

    const key = `${time}\0${chainID}\0${actor.vehicleID}`;
    const damageType = vehicleDamageMarkers.get(key) || null;
    vehicleDamageMarkers.delete(key);
    if (!damageType && !vehicleClasses.has(actor.vehicleClass)) return;

    const healthRemaining = Number(damage[7]);
    if (healthRemaining > 0) return;

    const destroyedVehicleIDs =
      logParser.eventStore.destroyedVehicleIDs ||
      (logParser.eventStore.destroyedVehicleIDs = new Set());
    if (destroyedVehicleIDs.has(actor.vehicleID)) return;
    destroyedVehicleIDs.add(actor.vehicleID);

    const rawAttackerName = damage[4].trim();
    logParser.emit('VEHICLE_DESTROYED', {
      raw: args[0],
      time,
      chainID,
      vehicleClass: actor.vehicleClass,
      vehicleID: actor.vehicleID,
      damage: Number(damage[2]),
      damageType,
      causer: damage[3],
      attackerName: /^(?:nullptr|invalid)$/i.test(rawAttackerName) ? null : rawAttackerName,
      attackerEOSID: damage[5] || null,
      attackerSteamID: damage[6] || null,
      healthRemaining
    });
  }
};
