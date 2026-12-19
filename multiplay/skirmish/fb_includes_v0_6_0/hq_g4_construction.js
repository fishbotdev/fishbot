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

class armyEngineering {
	constructor() {

	}

	/**
	 * Gets the number of finished power, factory or research modules.
	 * @param {string} structureID 
	 * @returns {number}
	 */
	#getNumFinishedModules(structureID) {
		let completedModuleCount = 0;
		switch (structureID) {
			case STRUCTURES["Power Module"].id:
				let numFinishedGenerators = enumStruct(me, POWER_GEN).filter(s => s.status === BUILT);
				numFinishedGenerators.forEach(g => {completedModuleCount += g.modules;});
				break;
			case STRUCTURES["Factory Module"].id:
				let numFinishedFactories = enumStruct(me, FACTORY).filter(s => s.status === BUILT);
				let numFinishedVtolFactories = enumStruct(me, VTOL_FACTORY).filter(s => s.status === BUILT);
				numFinishedFactories.push(...numFinishedVtolFactories);		// add vtol factories to the end
				numFinishedFactories.forEach(f => {completedModuleCount += f.modules;});
				break;
			case STRUCTURES["Research Module"].id:
				let numFinishedLabs = enumStruct(me, RESEARCH_LAB).filter(s => s.status === BUILT);
				numFinishedLabs.forEach(l => {completedModuleCount += l.modules;})
				break;
			default:
				debug(`#getNumFinishedModules(): Could not recognise structureID ${structureID}, returning 0 modules`);
		}

		return completedModuleCount;
	}

	/**
	 * The remote construction threat test, shared by planning, truck picking and the abort check: an enemy armed land unit or built ground defence within `radius` of (x, y).
	 * @param {worldState} state
	 * @param {number} x
	 * @param {number} y
	 * @param {number} radius
	 * @returns {boolean}
	 */
	isThreatenedWithin(state, x, y, radius) {
		const ARMED_LAND_UNITS = OBJ_FLAGS.ARMOUR | OBJ_FLAGS.INDIRECT_FIRE | OBJ_FLAGS.INFANTRY;
		const BUILT_DEFENCE = OBJ_FLAGS.DEFENSIVE_STRUCTURE | OBJ_FLAGS.IS_BUILT;
		const nearby = state.grid.enumRangeLazy(x, y, radius, true, false);
		return nearby['targetUnits'].some(unit => unit.flags & ARMED_LAND_UNITS) ||
			nearby['targetStructures'].some(obj => (obj.flags & BUILT_DEFENCE) === BUILT_DEFENCE && !(obj.flags & OBJ_FLAGS.ADA));
	}

	/**
	 * Generates one capture option per oil cluster with open derricks, least travel per oil first: ground path from base divided by the oils in its sector.
	 * @param {worldState} state
	 * @param {string[]} excludedClusterIDs clusters with an active mission, or cooling down after one was called off as dangerous
	 * @param {number} siteRadius
	 * @returns {Array}
	 */
	generateOilCaptureOptions(state, excludedClusterIDs, siteRadius) {
		const isCapturable = (d) => !d.isClaimed && !this.isThreatenedWithin(state, d.x, d.y, siteRadius);
		const createOilClusterCaptureRequest = (clusterID, capturableDerricks) => this.translateIntoBuildRequest({
			missionType: MISSION_TYPE.CONSTRUCT_OIL_CLUSTER,
			structureData: STRUCTURES["Oil Derrick"],
			payload: {id: clusterID, derricks: capturableDerricks, radius: siteRadius}
		});

		const sectorOilsOf = new Map(state.poi.oilSectors.flatMap(sector => {
			const oils = sector.clusters.reduce((count, cluster) => count + cluster.derricks.length, 0);
			return sector.clusters.map(cluster => [cluster.id, oils]);
		}));

		const openClusters = [];
		state.poi.oilClusters.forEach(cluster => {
			if (excludedClusterIDs.includes(cluster.id)) return;

			const capturableDerricks = cluster.derricks.filter(isCapturable);
			if (capturableDerricks.length > 0) {
				const travelPerOil = cluster.derricks[0].pathStepsFromBase / sectorOilsOf.get(cluster.id);
				openClusters.push({'id': cluster.id, 'derricks': capturableDerricks, 'travelPerOil': travelPerOil});
			}
		});
		openClusters.sort((p, q) => p.travelPerOil - q.travelPerOil);

		return openClusters.map(cluster => createOilClusterCaptureRequest(cluster.id, cluster.derricks));
	}

	/**
	 * Ranks the oil defence sites without a friendly defence (held, contested, or uncontested on our side), least travel per oil first: ground path
	 * from base divided by the derricks the site covers. Shared by hardpoint planning and guard posts.
	 * @param {worldState} state
	 * @param {number} baseGuardRadius sites this close to base are left to the base guards
	 * @param {number} siteRadius a site's surroundings: enemy units, defences and derricks within this many tiles count
	 * @returns {{site: DefenceSiteObject, kind: string, isThreatened: boolean, priority: string}[]}
	 */
	rankOilDefenceSites(state, baseGuardRadius, siteRadius) {
		const controlStability = state.fields.controlStability;

		const MAX_CONTROL = 5;
		const BUILT_DEFENCES = OBJ_FLAGS.DEFENSIVE_STRUCTURE | OBJ_FLAGS.IS_BUILT;

		/** @param {FbObject} obj */
		const isBuiltDefence = obj => (obj.flags & BUILT_DEFENCES) === BUILT_DEFENCES && !(obj.flags & OBJ_FLAGS.ADA);

		/**
		 * Ranks a defence site for a hardpoint, or returns undefined if it should not get one.
		 * @param {DefenceSiteObject} site
		 */
		const rankSite = site => {
			const gx = Math.floor(site.x / state.grid.cellSize);
			const gy = Math.floor(site.y / state.grid.cellSize);
			const IS_GUARDED_BY_BASE_GUARDS = distSq(site.x, baseLocation.x, site.y, baseLocation.y) <= baseGuardRadius ** 2;
			const IS_HELD_BY_ENEMY = controlStability[gx][gy] <= -MAX_CONTROL;
			if (IS_GUARDED_BY_BASE_GUARDS || IS_HELD_BY_ENEMY) return undefined;

			// Intent: enumRange is used as this offers better granularity compared to directly accessing the grid
			const nearby = state.grid.enumRangeLazy(site.x, site.y, siteRadius, true, true);
			const HAS_FRIENDLY_DEFENCE_NEARBY = nearby['friendlyStructures'].some(isBuiltDefence);
			const HAS_ENEMY_DERRICK_NEARBY = nearby['targetStructures'].some(obj => obj.flags & OBJ_FLAGS.RESOURCE_EXTRACTOR);
			if (HAS_FRIENDLY_DEFENCE_NEARBY) return undefined;

			const IS_BURNING = site.derricks.some(member => tileIsBurning(member.x, member.y));
			const IS_CONTESTED = IS_BURNING || HAS_ENEMY_DERRICK_NEARBY;
			const myPath = site.centre.pathStepsFromBase;
			const IS_OUR_SIDE = this.isOnOurSide(state, site.centre);
			// Fortifying what we hold makes the enemy send units to dislodge it, which our army can then engage
			const IS_HELD = site.derricks.some(d => d.isClaimed && d.playerID === me);
			if (!IS_HELD && !IS_CONTESTED && !IS_OUR_SIDE) return undefined;

			const kind = IS_HELD ? OIL_SITE_KIND.HELD : HAS_ENEMY_DERRICK_NEARBY ? OIL_SITE_KIND.ENEMY_DERRICK : IS_BURNING ? OIL_SITE_KIND.BURNING : OIL_SITE_KIND.UNCONTESTED;
			const travelPerOil = myPath / site.derricks.length;
			return {
				'site': site,
				'travelPerOil': travelPerOil,
				'kind': kind,
				'isThreatened': this.isThreatenedWithin(state, site.x, site.y, siteRadius),
				'priority': `${kind}, covers ${site.derricks.length}, ${myPath} tiles from base (${Math.round(travelPerOil)} per oil)`,
			};
		};

		return state.poi.oilSectors
			.flatMap(sector => sector.defenceSites)
			.map(rankSite)
			.filter(option => option !== undefined)
			.sort((p, q) => p.travelPerOil - q.travelPerOil);
	}

	/**
	 * A ground-path Voronoi of the living players: an oil is on our side if no living enemy's base is closer by ground.
	 * @param {worldState} state
	 * @param {DerrickObject} derrick
	 */
	isOnOurSide(state, derrick) {
		const livingEnemies = state.enumLivingPlayers().filter(player => isEnemy(player));
		return derrick.pathStepsFromBase <= Math.min(...livingEnemies.map(player => derrick.pathStepsFromStarts[player]));
	}

	/**
	 * Picks the remote guard post: of the furthest oil sectors on our side beyond the base guards' reach, the one with the most oil
	 * (the nearer on a tie, as guards reach it sooner), at its defence site covering the most derricks.
	 * @param {worldState} state
	 * @param {number} baseGuardRadius sectors this close to base are left to the base guards
	 * @param {number} sectorsConsidered how many of the furthest sectors on our side to choose from
	 * @returns {DefenceSiteObject | undefined}
	 */
	pickRemoteGuardSite(state, baseGuardRadius, sectorsConsidered) {
		const oilsIn = sector => sector.clusters.reduce((count, cluster) => count + cluster.derricks.length, 0);
		const biggestSiteOf = sector => sector.defenceSites.reduce((best, site) => site.derricks.length > best.derricks.length ? site : best);
		const isBeyondBaseGuards = site => distSq(site.x, baseLocation.x, site.y, baseLocation.y) > baseGuardRadius ** 2;
		const pathTo = candidate => candidate.site.centre.pathStepsFromBase;

		const furthest = state.poi.oilSectors
			.map(sector => ({'oils': oilsIn(sector), 'site': biggestSiteOf(sector)}))
			.filter(({site}) => isBeyondBaseGuards(site) && Number.isFinite(site.centre.pathStepsFromBase) && this.isOnOurSide(state, site.centre))
			.sort((p, q) => pathTo(q) - pathTo(p))
			.slice(0, sectorsConsidered);
		return furthest.sort((p, q) => q.oils - p.oils || pathTo(p) - pathTo(q))[0]?.site;
	}

	/**
	 * Generates options for building a hardpoint at the ranked oil defence sites that are not threatened.
	 * @param {worldState} state
	 * @param {(number | string)[]} excludedSiteIDs defence sites with an active defence-build task, or cooling down after one was called off as dangerous
	 * @param {number} baseGuardRadius sites this close to base are left to the base guards
	 * @param {number} siteRadius a site's surroundings: enemy units, defences and derricks within this many tiles count
	 * @returns {Array}
	 */
	generateOilDefenceConstructionOptions(state, excludedSiteIDs, baseGuardRadius, siteRadius) {
		return this.rankOilDefenceSites(state, baseGuardRadius, siteRadius)
			.filter(({site, isThreatened}) => !isThreatened && !excludedSiteIDs.includes(site.id))
			.map(({site, priority}) => this.translateIntoBuildRequest({
				missionType: MISSION_TYPE.CONSTRUCT_NEARBY_DEFENCE,
				structureData: STRUCTURES["Assault Gun Hardpoint"],
				payload: {id: site.id, x: site.x, y: site.y, fallback: {x: site.centre.x, y: site.centre.y}, radius: siteRadius, priority: priority}
			}));
	}

	/**
	 * Generates locations for construction and demolition of repair facilities.
	 * Demolition is required because there is a hard cap on the number of repair facilities you can build.
	 * @param {worldState} state
	 * @param {FbObject[]} myRepairFacilities
	 * @param {PositionInfo[]} forceLocations
	 * @param {boolean} demolitionRequired 
	 * @returns
	 */
	generateRemoteServiceCenterConstructionOptions(state, myRepairFacilities, forceLocations, demolitionRequired) {

		const enemyUnitThreat = state.fields.enemyUnitThreat;
		const cellSize = state.grid.cellSize;
		const isChokepoint = state.mapData.isChokepoint;

		const potentialRepairCenterLocations = [];
		const potentialDemolitionLocations = [];

		const options = {
			'newFacilityLocations': potentialRepairCenterLocations,
			'demolitionLocations': potentialDemolitionLocations
		}

		const REPAIR_CENTER_SEARCH_RADIUS = 14;

		// PART 1: FIND DEMOLITION LOCATIONS
		if (demolitionRequired) {
			myRepairFacilities.forEach(f => {
				const gx = Math.floor(f.x / cellSize);
				const gy = Math.floor(f.y / cellSize);

				if (enemyUnitThreat[gx][gy] !== 0) {
					return;
				}

				const repairFacility = getObject(f.type, f.player, f.id);
				if (repairFacility == null) {
					return;
				}

				const FACILITY_INSIDE_BASE_RADIUS = distSq(repairFacility.x, baseLocation.x, repairFacility.y, baseLocation.y) <= REPAIR_CENTER_SEARCH_RADIUS ** 2;
				if (FACILITY_INSIDE_BASE_RADIUS) {
					// debug(`${gameTime}: repair facility @ ${repairFacility.x}, ${repairFacility.y} - ignored`);
					return;
				}

				const FACILITY_NEAR_SOME_GROUP = forceLocations.some(brigadeLoc => {
					if (distSq(brigadeLoc.x, repairFacility.x, brigadeLoc.y, repairFacility.y) <= REPAIR_CENTER_SEARCH_RADIUS ** 2) {
						return true;
					}
					return false;
				});
				if (FACILITY_NEAR_SOME_GROUP) {
					return;
				}

				const buildRequest = this.translateIntoBuildRequest({
					missionType: MISSION_TYPE.DEMOLISH_REPAIR_CENTER,
					structureData: STRUCTURES["Repair Facility"],
					payload: repairFacility
				});

				potentialDemolitionLocations.push(buildRequest);
			});

			// Sort closest to furthest from base (simplistic assumption). Intent: want to find the least useful repair facility
			potentialDemolitionLocations.sort((a,b) =>
				distSq(a.payload.x, baseLocation.x, a.payload.y, baseLocation.y) - distSq(b.payload.x, baseLocation.x, b.payload.y, baseLocation.y));
		}

		// PART 2: FIND CONSTRUCTION LOCATIONS
		// Note: `pickStructLocation3()` is expensive so it should be run only after all possible cheap tests are passed.
		forceLocations.forEach(LOCATION => {
			const x = LOCATION.x, y = LOCATION.y;

			const TOO_CLOSE_TO_BASE = distSq(baseLocation.x, x, baseLocation.y, y) < REPAIR_CENTER_SEARCH_RADIUS ** 2;
			if (TOO_CLOSE_TO_BASE) {
				return;
			}

			const gx = Math.floor(x / cellSize);
			const gy = Math.floor(y / cellSize);
			if (enemyUnitThreat[gx][gy] !== 0) {
				return;
			}

			const nearby = state.grid.enumRangeLazy(x, y, REPAIR_CENTER_SEARCH_RADIUS, false, true);

			const NEARBY_REPAIR_FACILITY = nearby['friendlyStructures'].some(s => s.flags & OBJ_FLAGS.REPAIR);
			if (NEARBY_REPAIR_FACILITY) {
				return;
			}

			const MIN_NEARBY_FRIENDLY_UNITS = 4;
			let nearbyFriendlyUnits = 0;
			for (let i=0; i<nearby['friendlyUnits'].length; i++) {
				const unit = nearby['friendlyUnits'][i];
				if (unit.flags & (OBJ_FLAGS.ARMOUR | OBJ_FLAGS.INFANTRY)) {
					nearbyFriendlyUnits++;
				}

				if (nearbyFriendlyUnits >= MIN_NEARBY_FRIENDLY_UNITS) {
					break;
				}
			}
			if (nearbyFriendlyUnits < MIN_NEARBY_FRIENDLY_UNITS) {
				return;
			}

			const potentialLocation = pickStructLocation3(STRUCTURES["Repair Facility"].id, x, y);
			if (potentialLocation == undefined) {
				return;
			}

			if (isChokepoint[potentialLocation.x][potentialLocation.y]) {
				return;
			}

			const buildRequest = this.translateIntoBuildRequest({
				missionType: MISSION_TYPE.CONSTRUCT_REPAIR_CENTER,
				structureData: STRUCTURES["Repair Facility"],
				payload: potentialLocation
			});

			potentialRepairCenterLocations.push(buildRequest);
		});

		return options;
	}

	/**
	 * Yields the next base structure to be constructed.
	 * @param {worldState} state
	 * @param {ConstructionParameters} parameters
	 * @returns 
	 */
	requestBaseConstruction(state, parameters) {

		const MODULES_PER_FACTORY = 2;		
		// Note: this function will automatically assign placements of the requested modules.
				
		const baseBuildOrder_T2NoBase = [
			STRUCTURES["Factory"],
			STRUCTURES["Command Center"],
			STRUCTURES["Cyborg Factory"],	
			STRUCTURES["Power Generator"],	
			STRUCTURES["Power Module"],			
			STRUCTURES["Power Generator"],	
			STRUCTURES["Power Module"],	
			STRUCTURES["Factory Module"],
			STRUCTURES["Factory Module"],		
			STRUCTURES["Power Generator"],		
			STRUCTURES["Power Module"],
			STRUCTURES["Repair Facility"],
			STRUCTURES["Research Facility"],
			STRUCTURES["Research Module"],

			STRUCTURES["VTOL Factory"],
			STRUCTURES["VTOL Rearming Pad"],
			STRUCTURES["VTOL Rearming Pad"],

			STRUCTURES["Power Generator"],		
			STRUCTURES["Power Module"],
			STRUCTURES["Power Generator"],		
			STRUCTURES["Power Module"],

			STRUCTURES["Factory"],
			STRUCTURES["Factory Module"],
			STRUCTURES["Factory Module"],

			STRUCTURES["VTOL Rearming Pad"],
			STRUCTURES["VTOL Rearming Pad"],

			STRUCTURES["Factory Module"],
			
			STRUCTURES["Power Generator"],		
			STRUCTURES["Power Module"],
			STRUCTURES["Power Generator"],		
			STRUCTURES["Power Module"],
			STRUCTURES["Power Generator"],		
			STRUCTURES["Power Module"],
			STRUCTURES["Power Generator"],		
			STRUCTURES["Power Module"],
			STRUCTURES["Power Generator"],		
			STRUCTURES["Power Module"],

			STRUCTURES["VTOL Rearming Pad"],
			STRUCTURES["VTOL Rearming Pad"],
			STRUCTURES["VTOL Rearming Pad"],
			STRUCTURES["VTOL Rearming Pad"],
			STRUCTURES["VTOL Rearming Pad"],
			STRUCTURES["VTOL Rearming Pad"],
		];

		// Put each task into an appropriate format for approval ("buildTask", which is internal to g4_construction)
		let buildTasks = [];

		// Create structure information
		const structureCounts = new Map();
		let count;
		baseBuildOrder_T2NoBase.forEach(structInfo => {
			if (structureCounts.get(structInfo) != null) {
				return;		// skip because it exists already
			}
			if (["Research Module", "Power Module", "Factory Module"].includes(structInfo.name)) {
				count = this.#getNumFinishedModules(structInfo.id);
			} else {
				count = enumStruct(me, structInfo.id).length;	// `enumStruct` returns both 'BUILT' & 'BEING_BUILT'	
			}	
			structureCounts.set(structInfo, {'target': 0, 'count': count});
		});

		for (let i=0; i<baseBuildOrder_T2NoBase.length; i++) {
			const currStructureData = baseBuildOrder_T2NoBase[i];
			const STRUCTURE_NAME = currStructureData.name;

			const counts = structureCounts.get(currStructureData);
			const structCount = counts['count'];
			
			// Implement construction adaptations
			// 0. Implement custom structure limits set in skirmish settings
			if (structCount >= state.getMaxStructureCount(STRUCTURE_NAME)) {
				continue;
			}
			// 1. Adapt base structures to oil situation
			if (["Power Generator", "Power Module"].includes(STRUCTURE_NAME)) {
				if (structCount >= parameters.DYNAMIC_POWER_GENERATOR_CAP) {
					continue;
				}	
			}
			// 2. Remove VTOLs if unused
			if (["VTOL Factory", "VTOL Rearming Pad"].includes(STRUCTURE_NAME)) {
				if (!parameters.SHOULD_BUILD_VTOLS) {	
					continue;
				}
			}
			// 3.0 Remove extra factory modules 
			if (["Factory Module"].includes(STRUCTURE_NAME)) {
				const factoryPointer = structureCounts.get(STRUCTURES["Factory"]);
				const factoryCount = factoryPointer != undefined ? factoryPointer['count'] : 0;
				const vtolFactoryPointer = structureCounts.get(STRUCTURES["VTOL Factory"]);
				const vtolFactoryCount = vtolFactoryPointer != undefined ? vtolFactoryPointer['count'] : 0;

				const factoryModuleCount = structureCounts.get(STRUCTURES["Factory Module"])['count'];

				const MAXIMUM_FACTORY_MODULES_REACHED = (factoryModuleCount >= (factoryCount + vtolFactoryCount) * MODULES_PER_FACTORY);
				if (MAXIMUM_FACTORY_MODULES_REACHED) {		
					continue;
				}
			}
			// 3.1 Repeat for research modules
			if (["Research Module"].includes(STRUCTURE_NAME)) {
				const labPointer = structureCounts.get(STRUCTURES["Research Facility"]);
				const labCount = labPointer != undefined ? labPointer['count'] : 0;
				
				const researchModuleCount = structureCounts.get(STRUCTURES["Research Module"])['count'];

				const MAXIMUM_RESEARCH_MODULES_REACHED = (researchModuleCount >= labCount);
				if (MAXIMUM_RESEARCH_MODULES_REACHED) {
					continue;
				}
			}

			// 4. Match rearming pads to the number of VTOLs
			if (["VTOL Rearming Pad"].includes(STRUCTURE_NAME)) {
				if (structCount >= parameters.MAX_VTOL_REARMING_PADS) {
					continue;
				}
			}

			// Add to running tally & continue if the current disposition exceeds the new target
			counts['target'] += 1;
			if (structCount >= counts['target']) {
				continue;
			}

			// Else, schedule a new task
			// debug(`(FishBot ${me}) ${gameTime}: building ${STRUCTURE_NAME}`);
			const buildRequest = this.translateIntoBuildRequest({
				missionType: MISSION_TYPE.CONSTRUCT_AUTO_DETECT_BY_STRUCTURE, 
				structureData: currStructureData,
				payload: undefined
			});
			buildTasks.push(buildRequest);
			break;		// Note: this means that only the first available will be selected.
		}
		
		return buildTasks;
	}

	/*
		MISSION CREATION
	*/

	#createBuildRequest({missionType, structureData, payload}) {
		return {
			missionType: missionType,
			structureID: structureData.id,
			payload: payload,
		};
	}

	translateIntoBuildRequest({missionType, structureData, payload}) {
		let buildRequest = undefined;

		switch (missionType) {
			case MISSION_TYPE.CONSTRUCT_AUTO_DETECT_BY_STRUCTURE:
				let mt = undefined;
				switch(structureData.id) {
					case STRUCTURES["Research Module"].id:	
					case STRUCTURES["Power Module"].id:
					case STRUCTURES["Factory Module"].id:		// these three have the same handler
						mt = MISSION_TYPE.CONSTRUCT_SINGLE_MODULE;	
						break;
					default:
						mt = MISSION_TYPE.CONSTRUCT_BASE_STRUCTURE;
				}
				buildRequest = this.#createBuildRequest({missionType: mt, structureData: structureData, payload: payload});
				break;
			case MISSION_TYPE.CONSTRUCT_OIL_CLUSTER:
			case MISSION_TYPE.CONSTRUCT_NEARBY_DEFENCE:
			case MISSION_TYPE.CONSTRUCT_REPAIR_CENTER:
			case MISSION_TYPE.DEMOLISH_REPAIR_CENTER:
				buildRequest = this.#createBuildRequest({missionType: missionType, structureData: structureData, payload: payload});
				break;
			default:
				warn(`hq_g4_construction / translateIntoBuildRequest(): Unrecognised missionType: ${missionType}`);
				// do nothing for now
		}

		return buildRequest;
	}

	/**
	 * Factory function for `ConstructionMissionData`.
	 * @param {number} missionType
	 * @param {number | string} id
	 * @param {number | string} groupID
	 * @param {string} regionID
	 * @param {number} gx
	 * @param {number} gy
	 * @returns {ConstructionMissionData}
	 */
	#createMissionOrders(missionType, id, groupID, regionID, gx, gy) {
		return {
			'id': id, 
			'missionType': missionType, 
			'missionStatus': MISSION_STATUS.FAILED_CREATION, 
			'priority': MISSION_PRIORITY.LOW, 
			'taskForceID': groupID, 
			'orders': () => {}, 
			'ceaseOrders': () => {},
			'timeStarted': -2,
			'timeCompleted': -1,
			'regionID': regionID,
			'gx': gx,				// v0.4.0 grid system
			'gy': gy,				// v0.4.0 grid system
		};
	}

	/**
	 * Mission cleanup function (releases units back to the reserves).
	 * @param {ConstructionMissionData} md 
	 * @param {number | string} reserveID Construction uses both `BASE_BUILDER` and `ENGINEERING_RESERVE` as two separate reserves.
	 * @param {boolean} returnToBase
	 * @returns {void} Writes `timeCompleted` to missionData.
	 */
	#finaliseConstruction(md, reserveID, returnToBase = true) {
		const taskForceUnits = state.g.enumGroup(md.taskForceID);
		taskForceUnits.forEach((droid) => {
			state.g.addDroidToGroup({groupID: reserveID, droidID: droid.id});
			if (returnToBase) orderDroidLoc(droid, DORDER_MOVE, baseLocation.x, baseLocation.y);
		});
		// if (taskForceUnits.length === 0)	debug(`Terminated mission: taskForceID ${md.taskForceID} are all dead.`);
		
		state.g.deleteGroup(md.taskForceID);
		md.timeCompleted = gameTime;
	}
	
	/**
	 * Defines the default behaviour of all trucks in `ENGINEERING_RESERVE`.
	 * @param {Object} missionConfig
	 * @param {number} missionConfig.missionType
	 * @returns {ConstructionMissionData} Returns `missionData` which is used by the mission manager to continuously execute the default mission.
	*/
	createHelpConstructTask({missionType}) {
		const regionID = "THESE_THREE_PARAMETERS_ARE_UNUSED", gx = -1, gy = -1;
		
		const md = this.#createMissionOrders(missionType, "HELP_CONSTRUCT", ENGINEERING.ENGINEERING_RESERVE, regionID, gx, gy);
		md.orders = () => helpConstructAroundBase(md.taskForceID);		
		md.ceaseOrders = () => {};	
		
		return md;
	}

	/**
	 * @typedef {Object} MissionParams
	 * @property {number} missionType
	 * @property {Object} buildTask Build task details (standard format generated by `translateIntoBuildRequest()`).
	 * @property {number} tickUID Number used by mission planning to differentiate tasks assigned in the same decision tick.
	 */
	
	/**
	 * Creates a task to build a single base structure.
	 * @param {MissionParams} params 
	 * @returns {ConstructionMissionData | undefined} Returns `missionData` if mission was successfully created (all conditions satisfied), else `undefined`.
	 */
	createBuildBaseStructureTask({missionType, buildTask, tickUID}) {
		const cellSize = state.grid.cellSize;
		
		let reserveID = ENGINEERING.BASE_BUILDER;
		let taskForceUnits = state.g.enumGroup(reserveID);
		
		if (taskForceUnits.length === 0) {
			// warn(`createBuildBaseStructureTask(): Falling back to ENGINEERING.ENGINEERING_RESERVE.`);
			reserveID = ENGINEERING.ENGINEERING_RESERVE;
			taskForceUnits = state.g.enumGroup(reserveID);
			if (taskForceUnits.length === 0) {
				warn(`createBuildBaseStructureTask(): No trucks available to construct ${buildTask.structureID}.`);
				return undefined;
			}
		}

		if (!isStructureAvailable(buildTask.structureID, me)) {
			warn(`createBuildBaseStructureTask(): Structure not available: ${buildTask.structureID}.`);
			return undefined;
		}

		const loc = pickBaseStructLocation(buildTask.structureID);		
		if (loc == undefined) {
			warn(`createBuildBaseStructureTask() / pickBaseStructLocation(): couldn't find a good location for ${buildTask.structureID}.`);
			return undefined;
		}

		// Create mission details
		const id = gameTime + "_CONSTRUCT_BASE_STRUCTURE_" + tickUID;
		const gx = Math.floor(loc.x / cellSize);
		const gy = Math.floor(loc.y / cellSize);
		
		const md = this.#createMissionOrders(missionType, id, id, "REGION_ID_UNUSED", gx, gy);
		taskForceUnits.forEach((droid) => {
			state.g.addDroidToGroup({groupID: md.taskForceID, droidID: droid.id});
			state.g.removeDroidFromGroup({groupID: reserveID, droidID: droid.id});
		});		
		md.orders = () => buildBaseStructure(md.taskForceID, buildTask.structureID, loc.x, loc.y);		
		md.ceaseOrders = () => this.#finaliseConstruction(md, ENGINEERING.BASE_BUILDER);		

		return md;
	}

	/**
	 * Creates a task for one truck to build every open derrick in an oil cluster.
	 * @param {MissionParams} params Build information. Note: `buildTask.payload` is `{id, derricks, radius}`, where:
	 * 	- `id` is the cluster's id,
	 * 	- `derricks` are its derricks and
	 * 	- `radius` is the danger test's radius.
	 * @returns {ConstructionMissionData | undefined} Returns `missionData` if mission was successfully created (all conditions satisfied), else `undefined`.
	 */
	createBuildOilClusterTask({missionType, buildTask, tickUID}) {
		const cluster = buildTask.payload;
		const firstDerrick = cluster.derricks[0];

		let engineeringReserve = state.g.enumGroup(ENGINEERING.ENGINEERING_RESERVE).filter(truck => !this.isThreatenedWithin(state, truck.x, truck.y, cluster.radius));
		if (engineeringReserve.length === 0) {
			return undefined;
		}

		let MAX_TRUCKS = 1;

		engineeringReserve.sort((a,b) => distSq(a.x, firstDerrick.x, a.y, firstDerrick.y) - distSq(b.x, firstDerrick.x, b.y, firstDerrick.y));
		const taskForceUnits = engineeringReserve.slice(0, MAX_TRUCKS);

		if (!isStructureAvailable(buildTask.structureID, me)) {
			warn(`createBuildOilClusterTask(): Structure not available: "${buildTask.structureID}" - were oil derricks disabled?`);
			return undefined;
		}

		// Create mission details
		const id = gameTime + "_CONSTRUCT_OIL_CLUSTER_" + tickUID;
		const regionID = cluster.id;				

		// shortcut: the danger check watches only the first derrick, switch to every derrick if far-apart pairs get aborted late
		const md = this.#createMissionOrders(missionType, id, id, regionID, firstDerrick.gx, firstDerrick.gy);
		md.x = firstDerrick.x;
		md.y = firstDerrick.y;
		taskForceUnits.forEach((droid) => {
			state.g.addDroidToGroup({groupID: md.taskForceID, droidID: droid.id});
			state.g.removeDroidFromGroup({groupID: ENGINEERING.ENGINEERING_RESERVE, droidID: droid.id});
		});
		md.orders = () => buildMultipleOilDerricks(md.taskForceID, buildTask.structureID, cluster.derricks);
		// A truck that finished its cluster stays there, unless `missionWasAbortedForDanger()` yields true at the point that `ceaseOrders()` is called.
		const missionWasAbortedForDanger = () => md.missionStatus === MISSION_STATUS.ABORT;
		md.ceaseOrders = () => this.#finaliseConstruction(md, ENGINEERING.ENGINEERING_RESERVE, missionWasAbortedForDanger());
		md.describeTarget = () => describeOilOwners(cluster.derricks);

		return md;
	}

	/**
	 * Creates a task to build *one* additional module extension on an upgradeable structure.
	 * @param {MissionParams} params Build information. Note: `buildTask.payload` is not required (only `buildTask.structureID`).
	 * @returns {ConstructionMissionData | undefined} Returns `missionData` if mission was successfully created (all conditions satisfied), else `undefined`.
	 */
	createBuildSingleModuleTask({missionType, buildTask, tickUID}) {

		const cellSize = state.grid.cellSize;

		let reserveID = ENGINEERING.BASE_BUILDER;
		let taskForceUnits = state.g.enumGroup(reserveID);

		if (taskForceUnits.length === 0) {
			// warn(`createBuildSingleModuleTask(): Falling back to ENGINEERING.ENGINEERING_RESERVE.`);
			reserveID = ENGINEERING.ENGINEERING_RESERVE;
			taskForceUnits = state.g.enumGroup(reserveID);
			if (taskForceUnits.length === 0) {
				warn(`createBuildSingleModuleTask(): No trucks available to construct "${buildTask.structureID}".`);
				return undefined;
			}
		}

		if (!isStructureAvailable(buildTask.structureID, me)) {
			warn(`createBuildSingleModuleTask(): Structure not available: "${buildTask.structureID}".`);
			return undefined;
		}
		
		const MAX_POWER_MODULES = 1;
		const MAX_FACTORY_MODULES = 2;
		const MAX_RESEARCH_MODULES = 1;

		let baseStructures = [];
		switch(buildTask.structureID) {
			case (STRUCTURES["Power Module"].id):
				let generators = enumStruct(me, POWER_GEN).filter(gen => gen.modules < MAX_POWER_MODULES);
				baseStructures.push(...generators);
				break;
			case (STRUCTURES["Factory Module"].id):
				let factories = enumStruct(me, FACTORY).filter(factory => factory.modules < MAX_FACTORY_MODULES);
				let vtolFactories = enumStruct(me, VTOL_FACTORY).filter(factory => factory.modules < MAX_FACTORY_MODULES);
				baseStructures.push(...factories, ...vtolFactories);
				break;
			case (STRUCTURES["Research Module"].id):
				let labs = enumStruct(me, RESEARCH_LAB).filter(lab => lab.modules < MAX_RESEARCH_MODULES);
				baseStructures.push(...labs);
				break;
			default:
				// Do nothing
		}

		if (baseStructures.length === 0) {
			warn(`createBuildSingleModuleTask(): no available structures to place: "${buildTask.structureID}"`);
			return undefined;
		}

		const x = baseStructures[0].x; 
		const y = baseStructures[0].y;
		const numFinishedModules = baseStructures[0].modules + 1;

		// Create mission details
		const id = gameTime + "_CONSTRUCT_SINGLE_MODULE_" + tickUID;
		const gx = Math.floor(x / cellSize);
		const gy = Math.floor(y / cellSize);

		const md = this.#createMissionOrders(missionType, id, id, "REGION_ID_UNUSED", gx, gy);
		taskForceUnits.forEach((droid) => {
			state.g.addDroidToGroup({groupID: md.taskForceID, droidID: droid.id});
			state.g.removeDroidFromGroup({groupID: reserveID, droidID: droid.id});
		});		
		md.orders = () => buildSingleModule(md.taskForceID, buildTask.structureID, x, y, numFinishedModules);
		md.ceaseOrders = () => this.#finaliseConstruction(md, ENGINEERING.BASE_BUILDER);		// puts the reserve back in BASE_BUILDER

		return md;
	}

	/**
	 * Creates a task to build one defensive structure near a specified location.
	 * @param {MissionParams} params Build information. Note: `buildTask.payload` requires `.x` and `.y`; its optional `.fallback` ({x, y}) is tried if nothing can be built near them.
	 * @returns {ConstructionMissionData | undefined} Returns `missionData` if mission was successfully created (all conditions satisfied), else `undefined`.
	 */
	createBuildNearbyDefenceTask({missionType, buildTask, tickUID}) {
		const cellSize = state.grid.cellSize;

		const site = buildTask.payload;
		const x = site.x;
		const y = site.y;

		const MINIMUM_TRUCKS = 2;
		
		let engineeringReserve = state.g.enumGroup(ENGINEERING.ENGINEERING_RESERVE).filter(truck => !this.isThreatenedWithin(state, truck.x, truck.y, site.radius));
		if (engineeringReserve.length < MINIMUM_TRUCKS) {
			return undefined;
		}

		// Select closest trucks to new location
		engineeringReserve.sort((a,b) => distSq(a.x, x, a.y, y) - distSq(b.x, x, b.y, y));
		const taskForceUnits = engineeringReserve.slice(0, MINIMUM_TRUCKS); 

		if (!isStructureAvailable(buildTask.structureID, me)) {
			warn(`createBuildNearbyDefenceTask(): Structure not available: "${buildTask.structureID}"`);
			return undefined;
		}

		let preferredLoc = pickStructLocation3(buildTask.structureID, x, y);
		if (preferredLoc === undefined && site.fallback !== undefined) {
			preferredLoc = pickStructLocation3(buildTask.structureID, site.fallback.x, site.fallback.y);
		}
		if (preferredLoc === undefined) {
			warn(`createBuildNearbyDefenceTask / pickStructLocation3(): could not find a valid location near (${x}, ${y}).`);
			return undefined;
		}

		// Create mission details
		const id = gameTime + "_CONSTRUCT_NEARBY_DEFENCE_" + tickUID;
		const regionID = site.id;
		const gx = Math.floor(preferredLoc.x / cellSize);
		const gy = Math.floor(preferredLoc.y / cellSize);
		
		const md = this.#createMissionOrders(missionType, id, id, regionID, gx, gy);
		taskForceUnits.forEach((droid) => {
			state.g.addDroidToGroup({groupID: md.taskForceID, droidID: droid.id});
			state.g.removeDroidFromGroup({groupID: ENGINEERING.ENGINEERING_RESERVE, droidID: droid.id});
		});		
		md.x = x;
		md.y = y;
		md.orders = () => buildSingleStructure(md.taskForceID, buildTask.structureID, preferredLoc.x, preferredLoc.y);		
		md.ceaseOrders = () => this.#finaliseConstruction(md, ENGINEERING.ENGINEERING_RESERVE);
		md.describeTarget = () => `hardpoint at (${preferredLoc.x}, ${preferredLoc.y}) for ${site.id} (${site.priority})`;

		return md;
	}

	/**
	 * Creates a task to build one repair facility near a specified location.
	 * Note: the specified location is already validated by pickStructLocation3 (incl. chokepoint check), so it should not be re-evaluated here.
	 * @param {MissionParams} params Build information. Note: `buildTask.payload` requires the `.x` and `.y` properties.
	 * @returns {ConstructionMissionData | undefined} Returns `missionData` if mission was successfully created (all conditions satisfied), else `undefined`.
	 */
	createBuildRepairCenterTask({missionType, buildTask, tickUID}) {
		const cellSize = state.grid.cellSize;

		const MINIMUM_TRUCKS = 2;
		
		let engineeringReserve = state.g.enumGroup(ENGINEERING.ENGINEERING_RESERVE);
		if (engineeringReserve.length < MINIMUM_TRUCKS) {
			return undefined;
		}

		// Select closest trucks to new location
		const loc = buildTask.payload;
		engineeringReserve.sort((a,b) => distSq(a.x, loc.x, a.y, loc.y) - distSq(b.x, loc.x, b.y, loc.y));
		const taskForceUnits = engineeringReserve.slice(0, MINIMUM_TRUCKS); 

		if (!isStructureAvailable(buildTask.structureID, me)) {
			warn(`createBuildRepairCenterTask(): Structure not available: "${buildTask.structureID}"`);
			return undefined;
		}

		// Create mission details
		const id = gameTime + "_CONSTRUCT_REPAIR_CENTER_" + tickUID;
		const regionID = loc.id;			
		const gx = Math.floor(loc.x / cellSize);
		const gy = Math.floor(loc.y / cellSize);
		
		const md = this.#createMissionOrders(missionType, id, id, regionID, gx, gy);
		taskForceUnits.forEach((droid) => {
			state.g.addDroidToGroup({groupID: md.taskForceID, droidID: droid.id});
			state.g.removeDroidFromGroup({groupID: ENGINEERING.ENGINEERING_RESERVE, droidID: droid.id});
		});		
		md.orders = () => buildRepairCentre(md.taskForceID, buildTask.structureID, loc.x, loc.y);
		md.ceaseOrders = () => this.#finaliseConstruction(md, ENGINEERING.ENGINEERING_RESERVE);

		return md;
	}

	/**
	 * Creates a task to demolish one repair facility at a specified location.
	 * @param {MissionParams} params Build information. Note: `buildTask.payload` requires the `.x` and `.y` properties.
	 * @returns {ConstructionMissionData | undefined} Returns `missionData` if mission was successfully created (all conditions satisfied), else `undefined`.
	 */
	createDemolishRepairCenterTask({missionType, buildTask, tickUID}) {
		const cellSize = state.grid.cellSize;

		const MINIMUM_TRUCKS = 1;
		
		let engineeringReserve = state.g.enumGroup(ENGINEERING.ENGINEERING_RESERVE);
		if (engineeringReserve.length < MINIMUM_TRUCKS) {
			// debug(`#createBuildRepairCenterTask(): No trucks available.`);
			return undefined;
		}

		// Select closest trucks to new location
		const loc = buildTask.payload;
		engineeringReserve.sort((a,b) => distSq(a.x, loc.x, a.y, loc.y) - distSq(b.x, loc.x, b.y, loc.y));
		const taskForceUnits = engineeringReserve.slice(0, MINIMUM_TRUCKS); 

		// Create mission details
		const id = gameTime + "_DEMOLISH_REPAIR_CENTER_" + tickUID;
		const regionID = loc.id;			
		const gx = Math.floor(loc.x / cellSize);
		const gy = Math.floor(loc.y / cellSize);
		
		const md = this.#createMissionOrders(missionType, id, id, regionID, gx, gy);
		taskForceUnits.forEach((droid) => {
			state.g.addDroidToGroup({groupID: md.taskForceID, droidID: droid.id});
			state.g.removeDroidFromGroup({groupID: ENGINEERING.ENGINEERING_RESERVE, droidID: droid.id});
		});		
		md.orders = () => demolishStructure(md.taskForceID, buildTask.structureID, loc.x, loc.y);		
		md.ceaseOrders = () => this.#finaliseConstruction(md, ENGINEERING.ENGINEERING_RESERVE);

		// deb(`Mission creation for: DEMOLISH_REPAIR_CENTER -> (${loc.x}, ${loc.y}) `);		

		return md;
	}
}