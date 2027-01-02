/*
	This file is part of FishBot, a Warzone 2100 AI.

	FishBot is free software; you can redistribute it and/or modify
	it under the terms of the GNU General Public License as published by
	the Free Software Foundation; either version 2 of the License, or
	(at your option) any later version.

	FishBot is distributed in the hope that it will be useful,
	but WITHOUT ANY WARRANTY; without even the implied warranty of
	MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
	GNU General Public License for more details.

	You should have received a copy of the GNU General Public License along with this program. 
	If not, see <https://www.gnu.org/licenses/>.
*/

/**
 * Driver for using a repair facility.
 * @param {string | number} taskForceID 
 */
function returnForRepair(taskForceID) {

	const unitsToRepair = state.g.enumGroup(taskForceID);
	
	const HAVE_REPAIR = state.playerInfo[me]["numRepairFacilities"] > 0;

	// WZ pathfinding occasionally causes units to "shuffle" rather than passing; 
	// a random nudge when another droid is close breaks the tie. 
	// The random nudge also refreshes the pathfinding on the next RTR call.
	const NUDGE_OFFSETS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
	const NUDGE_CHANCE = 1 / 6;

	unitsToRepair.forEach(droid => {
		const IS_NEXT_TO_ANOTHER_DROID = enumRange(droid.x, droid.y, 2).some(obj => obj.type === DROID && obj.id !== droid.id);
		if (IS_NEXT_TO_ANOTHER_DROID && Math.random() < NUDGE_CHANCE) {
			const [dx, dy] = NUDGE_OFFSETS[Math.floor(Math.random() * NUDGE_OFFSETS.length)];
			orderDroidLoc(droid, DORDER_MOVE, clampValue(droid.x + dx, 0, mapWidth - 1), clampValue(droid.y + dy, 0, mapHeight - 1));
		} else if (HAVE_REPAIR) {
			orderDroid(droid, DORDER_RTR);
		} else {
			orderDroid(droid, DORDER_RTB);		// assuming mobile repair units will be at base
		}
	});
	
	return {status: MISSION_STATUS.IN_PROGRESS};		// Note: this is a default behaviour; another function will remove these units from the group.
}

/*
	Driver for attacking
*/
function attackTarget(droid, target) {
	if (target == null || droid == null) {
		return;
	}

	// Switch based on type of target
	switch (target.type) {
		case DROID:
			if (droid.droidType === DROID_SENSOR)
				orderDroidObj(droid, DORDER_OBSERVE, target);
			else if (droid.canHitGround === true && !isVTOL(target)) {
					orderDroidObj(droid, DORDER_ATTACK, target);	
			} else if ((droid.canHitAir === true && droid.canHitGround === false) && isVTOL(target))
				// added 'canHitGround' === false so dedicated ground units do not attack VTOLs for now
				orderDroidObj(droid, DORDER_ATTACK, target);
			else
				orderDroidLoc(droid, DORDER_SCOUT, target.x, target.y);
			break;
		case FEATURE:
			orderDroidObj(droid, DORDER_RECOVER, target);
			break;
		case STRUCTURE:
			if (droid.droidType !== DROID_SENSOR)
				// orderDroidLoc(droid, DORDER_SCOUT, target.x, target.y);
				orderDroidObj(droid, DORDER_ATTACK, target);
			else
				orderDroidObj(droid, DORDER_OBSERVE, target);
			break;
		default:
			orderDroidObj(droid, DORDER_ATTACK, target);
			break;
	}
}

/*
    Helper for finding closest droid to target
*/
function findClosestDroidToTarget(unitGroup, currGroundTarget) {
	if (unitGroup.length === 0 || currGroundTarget == null) {
		return undefined;
	}

	const LOWER_THRESHOLD = 6 ** 2;

	let closestDroidIdx = 0;
	let closestDroidSquaredDist = distSq(unitGroup[0].x, currGroundTarget.x, unitGroup[0].y, currGroundTarget.y);

	for (let i=1; i<unitGroup.length; i++) {

		const squaredDist = distSq(unitGroup[i].x, currGroundTarget.x, unitGroup[i].y, currGroundTarget.y);

		if (squaredDist < LOWER_THRESHOLD) {
			return unitGroup[i];
		}

		if (squaredDist < closestDroidSquaredDist) {
			closestDroidSquaredDist = squaredDist;
			closestDroidIdx = i;
		}
	}

	return unitGroup[closestDroidIdx];
}

/**
 * Orders a unit (droid) to return to base.
 * @param {DroidObject} droid 
 */
function returnUnitToBase(droid) {
	orderDroid(droid, DORDER_RTB);
}

/**
 * Returns all units (droids) in the specified `unitGroups` to base.
 * @param {DroidObject[][]} unitGroups 
 */
function returnUnitGroupsToBase(unitGroups) {
	unitGroups.forEach(unitGroup => unitGroup.forEach(returnUnitToBase));
}

/**
 * TAC SOP: HOLD THE RESERVE BEHIND A BRIGADE, READY TO REINFORCE IT
 *
 * The reserve is held on the same leash as the brigade it shadows: it is given the brigade's own regroup
 * radius, so it sits as close behind a heavy brigade as it does behind a mid-size one.
 * @param {worldState} state
 * @param {number[]} reserveGroupIDs 
 * @param {number} anchorBrigadeID the brigade which the reserve is held behind
 */
function moveReservesToShadow(state, reserveGroupIDs, anchorBrigadeID) {

	const anchorBrigade = state.brigades[anchorBrigadeID];
	const x = anchorBrigade.location.x;
	const y = anchorBrigade.location.y;

	const REGROUP_RADIUS_SQ = interpolateCohesionRadiusSq(COHESION_RADII.REGROUP, anchorBrigade.avgBodySize);

	const isTooFarAway = (droid) => distSq(droid.x, x, droid.y, y) > REGROUP_RADIUS_SQ;

	const maintainPositionBehind = (droid) => {
		if (isTooFarAway(droid)) {
			orderDroidLoc(droid, DORDER_MOVE, x, y);
		} else {
			orderDroidLoc(droid, DORDER_SCOUT, droid.x, droid.y);
		}
	};

	reserveGroupIDs.forEach(id => {
		const reserveUnits = state.g.enumGroup(id);
		reserveUnits.forEach(maintainPositionBehind);		
	});

}

/**
 * TAC SOP: GUARD A LOCATION
 *
 * The guards attack the given target, or else wait at (idleX, idleY). A guard beyond the leash is recalled there every tick,
 * whatever it is doing, so a guard already on its way elsewhere is turned round.
 * @param {DroidObject[]} guards
 * @param {number} x
 * @param {number} y
 * @param {DroidObject | StructureObject | FeatureObject | null} target
 * @param {number} leashRadius in tiles from (x, y)
 * @param {number} idleX
 * @param {number} idleY
 * @param {number} idleRadius in tiles from (idleX, idleY)
 */
function guardLocation(guards, x, y, target, leashRadius, idleX, idleY, idleRadius) {
	guards.forEach(guard => {
		const AWAY_FROM_POST = distSq(guard.x, idleX, guard.y, idleY) > idleRadius ** 2;
		const BEYOND_LEASH = AWAY_FROM_POST && distSq(guard.x, x, guard.y, y) > leashRadius ** 2;		// the post itself may be beyond the leash
		if (BEYOND_LEASH) {
			orderDroidLoc(guard, DORDER_MOVE, idleX, idleY);
			return;
		}
		if (guard.order === DORDER_ATTACK) {
			return;
		}
		if (target != null) {
			// temporary: flags enemies raiding, or building near, the guarded location
			// deb(`guard ${guard.id} at (${x}, ${y}) attacking ${target.name} (player ${target.player}) at (${target.x}, ${target.y})`);
			attackTarget(guard, target);
			return;
		}
		if (AWAY_FROM_POST && guard.order !== DORDER_MOVE) {
			orderDroidLoc(guard, DORDER_MOVE, idleX, idleY);
		}
	});
}

const COHESION_RADII = {
	/** @type {CohesionRadius} */
	REGROUP:         {tight: 8, relaxed: 12},		// beyond this, a unit breaks off what it is doing and rejoins the group
	HOLD:            {tight: 5, relaxed: 9},		// beyond this, a unit which is ahead of the group waits for the group to catch up.  
	// Note: `HOLD` thresholds must stay below `REGROUP` thresholds at every body size (otherwise the behaviour gets eaten by "REGROUP").
	FIRE_SUPPORT:    {tight: 6, relaxed: 7.5},		// how far fire support may sit from the group center before it is recalled
	STATION_KEEPING: {tight: 4, relaxed: 5},		// how far a sensor / AA unit may sit from the unit nearest the target
	REPAIR:          {tight: 7, relaxed: 8.75},		// how far a repair unit may roam from the unit nearest the target
};

// The average body size a brigade's vehicles must reach for it to be given the `tight` and `relaxed` radii.
const COHESION_TIGHT_AT_BODY_SIZE = BODY_WEIGHT.LIGHT;
const COHESION_RELAXED_AT_BODY_SIZE = BODY_WEIGHT.MEDIUM;

/**
 * Returns the squared cohesion radius a brigade of the given average body size gets.
 * @param {CohesionRadius} cohesionRadius one of `COHESION_RADII`
 * @param {number} avgBodySize the brigade's average `BODY_WEIGHT`, over its vehicles
 * @returns {number}
 */
function interpolateCohesionRadiusSq(cohesionRadius, avgBodySize) {
	const relativeBodySize = (avgBodySize - COHESION_TIGHT_AT_BODY_SIZE) / (COHESION_RELAXED_AT_BODY_SIZE - COHESION_TIGHT_AT_BODY_SIZE);
	const linearScalingFactor = clampValue(relativeBodySize, 0, 1); 
	const interpolatedRadius = cohesionRadius.tight + ((cohesionRadius.relaxed - cohesionRadius.tight) * linearScalingFactor);
	return interpolatedRadius ** 2;
}

/**
 * Reports whether friendly armour is packed tightly enough around (x, y) to be getting in its own way. Also a function of body size.
 * @param {worldState} state 
 * @param {number} x 
 * @param {number} y 
 * @param {number} avgBodySize the brigade's average `BODY_WEIGHT`. Note: BODY_WEIGHT is a zero-indexed enum; this is why "1" is added.
 * @returns {boolean}
 */
function isLocationCongested(state, x, y, avgBodySize) {
	const CHECK_RADIUS = 5;
	const MAX_CONGESTION_SCORE_IN_CHECK_RADIUS = 5 * (BODY_WEIGHT.MEDIUM + 1);			// = 5 medium tanks in a 5 tile radius
	
	const nearby = state.grid.enumRangeLazy(x, y, CHECK_RADIUS, false, true);

	const TRACKED_VEHICLE_MASK = (OBJ_FLAGS.ARMOUR | OBJ_FLAGS.ADA | OBJ_FLAGS.INDIRECT_FIRE | OBJ_FLAGS.REPAIR);
	const CONGESTION_SCORE_PER_TRACKED_VEHICLE = avgBodySize + 1;

	let congestionScore = 0;
	for (let i=0; i<nearby['friendlyUnits'].length; i++) {
		const IS_TRACKED_VEHICLE = nearby['friendlyUnits'][i].flags & TRACKED_VEHICLE_MASK;
		if (IS_TRACKED_VEHICLE) {
			congestionScore += CONGESTION_SCORE_PER_TRACKED_VEHICLE;
			if (congestionScore > MAX_CONGESTION_SCORE_IN_CHECK_RADIUS) {
				return true;
			}
		}
	}

	return false;
}

/**
 * TAC SOP: MOVE A BRIGADE COMBAT TEAM (BCT) TO A LOCATION
 * @param {worldState} state
 * @param {number} brigadeID
 * @param {number} targetX
 * @param {number} targetY
 */
function moveBrigadeToLocation(state, brigadeID, targetX, targetY) {

	const brigadeUnits = state.g.enumGroup(brigadeID);

	const LOCATION_X = state.brigades[brigadeID].location.x;
	const LOCATION_Y = state.brigades[brigadeID].location.y;

	// How much room this brigade gets to maneuver in, which is set by how big its units are.
	const AVG_BODY_SIZE = state.brigades[brigadeID].avgBodySize;
	const REGROUP_RADIUS_SQ = interpolateCohesionRadiusSq(COHESION_RADII.REGROUP, AVG_BODY_SIZE);
	const HOLD_RADIUS_SQ = interpolateCohesionRadiusSq(COHESION_RADII.HOLD, AVG_BODY_SIZE);

	const DISTSQ_CENTER_TO_TARGET = distSq(LOCATION_X, targetX, LOCATION_Y, targetY);
	const BRIGADE_CONGESTED = isLocationCongested(state, LOCATION_X, LOCATION_Y, AVG_BODY_SIZE);

	brigadeUnits.forEach(droid => {
		const DISTSQ_TO_CENTER = distSq(LOCATION_X, droid.x, LOCATION_Y, droid.y);
		const DISTSQ_TO_TARGET = distSq(targetX, droid.x, targetY, droid.y);

		const TOO_FAR_AWAY_FROM_CENTER = DISTSQ_TO_CENTER > REGROUP_RADIUS_SQ;
		const FAR_AWAY_FROM_CENTER = DISTSQ_TO_CENTER > HOLD_RADIUS_SQ;
		const AHEAD_OF_GROUP = DISTSQ_TO_TARGET < DISTSQ_CENTER_TO_TARGET;
		const UNIT_ROADBLOCKED = state.mapData.isChokepoint[droid.x][droid.y] && BRIGADE_CONGESTED;

		if (TOO_FAR_AWAY_FROM_CENTER) {
			orderDroidLoc(droid, DORDER_MOVE, LOCATION_X, LOCATION_Y);
		} else if (FAR_AWAY_FROM_CENTER) {
			if (AHEAD_OF_GROUP) {
				if (UNIT_ROADBLOCKED) {
					orderDroidLoc(droid, DORDER_MOVE, targetX, targetY);
				} else {
					orderDroid(droid, DORDER_HOLD);
				}
			} else {
				orderDroidLoc(droid, DORDER_MOVE, LOCATION_X, LOCATION_Y);
			}
		} else {
			orderDroidLoc(droid, DORDER_MOVE, targetX, targetY);
		}
	});
}

/**
 * TAC SOP: MOVE A BRIGADE COMBAT TEAM (BCT) TO ATTACK A TARGET
 * @param {worldState} state 
 * @param {number} brigadeID 
 * @param {BrigadeTargets} groundTargets 
 * @returns 
 */
function moveBrigadeToAttack(state, brigadeID, groundTargets) {

	// Note: object == `null` checks are not required because they have been integrated with the function which generates `groundTargets`.
	const directFireTargets = groundTargets["directFireTargets"];
	const fireSupportTargets = groundTargets["fireSupportTargets"];		
	const adaTargets = groundTargets["adaTargets"];

	const DIRECT_FIRE_TARGET = directFireTargets[0];
	const FIRE_SUPPORT_TARGET = fireSupportTargets[0];
	const ADA_TARGET = adaTargets[0];

	const DIRECT_FIRE_TARGET_AVAILABLE = DIRECT_FIRE_TARGET != undefined;
	const FIRE_SUPPORT_TARGET_AVAILABLE = FIRE_SUPPORT_TARGET != undefined;
	const ANTI_AIR_TARGET_AVAILABLE = ADA_TARGET != undefined;

	// Get up to date unit information
	const forceLocation = state.brigades[brigadeID].location;
	const LOCATION_X = forceLocation.x;
	const LOCATION_Y = forceLocation.y;

	// How much room this brigade gets to maneuver in, which is set by how big its units are.
	const AVG_BODY_SIZE = state.brigades[brigadeID].avgBodySize;
	const REGROUP_RADIUS_SQ = interpolateCohesionRadiusSq(COHESION_RADII.REGROUP, AVG_BODY_SIZE);
	const HOLD_RADIUS_SQ = interpolateCohesionRadiusSq(COHESION_RADII.HOLD, AVG_BODY_SIZE);
	const FIRE_SUPPORT_RADIUS_SQ = interpolateCohesionRadiusSq(COHESION_RADII.FIRE_SUPPORT, AVG_BODY_SIZE);
	const STATION_KEEPING_RADIUS_SQ = interpolateCohesionRadiusSq(COHESION_RADII.STATION_KEEPING, AVG_BODY_SIZE);
	const REPAIR_RADIUS_SQ = interpolateCohesionRadiusSq(COHESION_RADII.REPAIR, AVG_BODY_SIZE);

	const BRIGADE_CONGESTED = isLocationCongested(state, LOCATION_X, LOCATION_Y, AVG_BODY_SIZE);

	const ARMOUR_UNITS = [];
	const INFANTRY_UNITS = [];
	/** @type {DroidObject[]} */
	const SHORT_RANGE_FIRE_SUPPORT = [];
	const AA_UNITS = [];
	const SENSOR_UNITS = [];
	const REPAIR_UNITS = [];

	const brigadeUnits = state.g.enumGroup(brigadeID);
	brigadeUnits.forEach(droid => {
		const category = getDroidFbGroupClassification(droid);
		switch(category) {
			case DIVISION.HEAVY_CAV_RESERVE:
			case DIVISION.LIGHT_CAV_RESERVE:
				ARMOUR_UNITS.push(droid);
				break;
			case DIVISION.INFANTRY_RESERVE:
				INFANTRY_UNITS.push(droid);
				break;
			case DIVISION.SHORT_RANGE_FIRE_SUPPORT_RESERVE:
				SHORT_RANGE_FIRE_SUPPORT.push(droid);
				break;
			case DIVISION.SENSOR_RESERVE:
				SENSOR_UNITS.push(droid);
				break;
			case DIVISION.AIR_DEFENCE_RESERVE:
				AA_UNITS.push(droid);
				break;
			case DIVISION.MAINTENANCE_RESERVE:
				REPAIR_UNITS.push(droid);
				break;
			default:
				debug(`tac_com_ground -> brigadeUnit classifier failed for ${droid.name} (${droid.id})`);
				break;
		}
	});

	const returnAllUnitsToBase = () => returnUnitGroupsToBase([ARMOUR_UNITS, INFANTRY_UNITS, SHORT_RANGE_FIRE_SUPPORT, AA_UNITS, SENSOR_UNITS]);

	if (ARMOUR_UNITS.length === 0 && INFANTRY_UNITS.length === 0) {
		returnAllUnitsToBase();		
		return;
	}

	if (!DIRECT_FIRE_TARGET_AVAILABLE) {
		return;
	}

	const closestDroidToTarget = findClosestDroidToTarget([...ARMOUR_UNITS, ...INFANTRY_UNITS], DIRECT_FIRE_TARGET);

	const CLOSEST_X = closestDroidToTarget.x, CLOSEST_Y = closestDroidToTarget.y;

	let HAS_FIRE_SUPPORT = true;
	if (DIRECT_FIRE_TARGET_AVAILABLE && 
		SHORT_RANGE_FIRE_SUPPORT.length > 0 &&
		distSq(CLOSEST_X, DIRECT_FIRE_TARGET.x, CLOSEST_Y, DIRECT_FIRE_TARGET.y) > 10 ** 2) 
	{
		const SOME_FIRE_SUPPORT_NEARBY = SHORT_RANGE_FIRE_SUPPORT.some(u => (distSq(u.x, CLOSEST_X, u.y, CLOSEST_Y)) < 9 ** 2);
		if (!SOME_FIRE_SUPPORT_NEARBY) {
			HAS_FIRE_SUPPORT = false;
		}
	}

	const _distSqToClosestDroid = (droid) => distSq(droid.x, closestDroidToTarget.x, droid.y, closestDroidToTarget.y);

	const moveToClosestDroid = (droid) => orderDroidLoc(droid, DORDER_MOVE, closestDroidToTarget.x, closestDroidToTarget.y);
	
	const attackDirectFireTarget = (droid, distSqGroupCenterToTarget, hasFireSupport) => {
		const UNIT_ROADBLOCKED = state.mapData.isChokepoint[droid.x][droid.y] && BRIGADE_CONGESTED;
		const DISTSQ_TO_CENTER = distSq(LOCATION_X, droid.x, LOCATION_Y, droid.y);

		const TOO_FAR_AWAY_FROM_CENTER = DISTSQ_TO_CENTER > REGROUP_RADIUS_SQ;
		const FAR_AWAY_FROM_CENTER = DISTSQ_TO_CENTER > HOLD_RADIUS_SQ;

		const DISTSQ_TO_TARGET = distSq(targetX, droid.x, targetY, droid.y);
		const AHEAD_OF_GROUP = DISTSQ_TO_TARGET < distSqGroupCenterToTarget;

		if (hasFireSupport) {
			if (TOO_FAR_AWAY_FROM_CENTER) {
				if (UNIT_ROADBLOCKED) {
					attackTarget(droid, DIRECT_FIRE_TARGET);
				} else {
					orderDroidLoc(droid, DORDER_MOVE, LOCATION_X, LOCATION_Y);
				}
			} else if (FAR_AWAY_FROM_CENTER) {
				if (AHEAD_OF_GROUP || UNIT_ROADBLOCKED) {
					attackTarget(droid, DIRECT_FIRE_TARGET);
				} else {
					orderDroidLoc(droid, DORDER_MOVE, LOCATION_X, LOCATION_Y);
				}
			} else {
				attackTarget(droid, DIRECT_FIRE_TARGET);
			}
		} else {
			if (TOO_FAR_AWAY_FROM_CENTER) {
				orderDroidLoc(droid, DORDER_MOVE, LOCATION_X, LOCATION_Y);
			} else if (FAR_AWAY_FROM_CENTER && AHEAD_OF_GROUP) {
				orderDroidLoc(droid, DORDER_MOVE, LOCATION_X, LOCATION_Y);
			} else {
				attackTarget(droid, DIRECT_FIRE_TARGET);
			}
		}
	}

	const maintainPosition = (droid) => {
		if (_distSqToClosestDroid(droid) > STATION_KEEPING_RADIUS_SQ) {
			moveToClosestDroid(droid);
		} else {
			orderDroidLoc(droid, DORDER_MOVE, LOCATION_X, LOCATION_Y);
		}
	};

	const fixNearestDamaged = (droid) => {
		if (_distSqToClosestDroid(droid) >= REPAIR_RADIUS_SQ) {
			moveToClosestDroid(droid);
			return;
		} 
		const REPAIR_IN_PROGRESS = droid.order === DORDER_DROIDREPAIR;
		if (REPAIR_IN_PROGRESS) {
			return;	
		}
		const nearby = enumRange(droid.x, droid.y, 8, ALLIES);
		for (let i=0; i<nearby.length; i++) {
			const obj = nearby[i];
			if (obj.type !== DROID) {
				continue;
			}
			if (obj.health < 99) {
				orderDroidObj(droid, DORDER_DROIDREPAIR, obj);
				return;
			}
		}
	};

	let targetX, targetY, DISTSQ_CENTER_TO_TARGET;
	if (DIRECT_FIRE_TARGET_AVAILABLE) {
		targetX = DIRECT_FIRE_TARGET.x;
		targetY = DIRECT_FIRE_TARGET.y;
		DISTSQ_CENTER_TO_TARGET = distSq(LOCATION_X, targetX, LOCATION_Y, targetY);
	}

	ARMOUR_UNITS.forEach(droid => attackDirectFireTarget(droid, DISTSQ_CENTER_TO_TARGET, HAS_FIRE_SUPPORT));

	INFANTRY_UNITS.forEach(droid => attackDirectFireTarget(droid, DISTSQ_CENTER_TO_TARGET, HAS_FIRE_SUPPORT));

	SENSOR_UNITS.forEach(maintainPosition);

	AA_UNITS.forEach((droid) => {
		if (ANTI_AIR_TARGET_AVAILABLE) {
			attackTarget(droid, ADA_TARGET);		
		} else {
			maintainPosition(droid);
		}
	});

	const FIRE_SUPPORT_TARGETS_TO_SEARCH = Math.min(5, fireSupportTargets.length);
	const DIRECT_FIRE_TARGETS_TO_SEARCH = Math.min(5, directFireTargets.length);

	SHORT_RANGE_FIRE_SUPPORT.forEach(droid => {
		const UNIT_ROADBLOCKED = state.mapData.isChokepoint[droid.x][droid.y] && BRIGADE_CONGESTED;
		const DISTSQ_TO_CENTER = distSq(LOCATION_X, droid.x, LOCATION_Y, droid.y);

		const TOO_FAR_AWAY_FROM_CENTER = DISTSQ_TO_CENTER > FIRE_SUPPORT_RADIUS_SQ;

		const DISTSQ_TO_TARGET = distSq(targetX, droid.x, targetY, droid.y);
		const AHEAD_OF_GROUP = DISTSQ_TO_TARGET < DISTSQ_CENTER_TO_TARGET;		// this is the direct fire target

		if ((AHEAD_OF_GROUP || TOO_FAR_AWAY_FROM_CENTER) && !UNIT_ROADBLOCKED) {
			orderDroidLoc(droid, DORDER_MOVE, LOCATION_X, LOCATION_Y);
		} else {
			const DROID_RANGE_SQ = (droid.range * WZ2100_TILERANGE_SCALING_FACTOR) ** 2;

			if (FIRE_SUPPORT_TARGET_AVAILABLE) {
				for (let i=0; i<FIRE_SUPPORT_TARGETS_TO_SEARCH; i++) {
					if (distSq(droid.x, fireSupportTargets[i].x, droid.y, fireSupportTargets[i].y) < DROID_RANGE_SQ) {
						attackTarget(droid, fireSupportTargets[i]);
						return;
					}
				}
			}
			for (let i=0; i<DIRECT_FIRE_TARGETS_TO_SEARCH; i++) {
				if (distSq(droid.x, directFireTargets[i].x, droid.y, directFireTargets[i].y) < DROID_RANGE_SQ) {
					attackTarget(droid, directFireTargets[i]);
					return;
				}
			}
			orderDroidLoc(droid, DORDER_MOVE, LOCATION_X, LOCATION_Y);
		}
	});

	REPAIR_UNITS.forEach(fixNearestDamaged);

	// DEBUG
	if (false) {
		if (DIRECT_FIRE_TARGET != null) {
			addBeacon(DIRECT_FIRE_TARGET.x, DIRECT_FIRE_TARGET.y, 0);
		}
		if (FIRE_SUPPORT_TARGET != null) {
			const RADIUS = 1;		// creates a bounding box with dimension [2*RADIUS + 1 by 2*RADIUS+1]
			highlightTiles(FIRE_SUPPORT_TARGET.x - RADIUS, FIRE_SUPPORT_TARGET.y - RADIUS, FIRE_SUPPORT_TARGET.x + RADIUS, FIRE_SUPPORT_TARGET.y + RADIUS);
		}
	}
}