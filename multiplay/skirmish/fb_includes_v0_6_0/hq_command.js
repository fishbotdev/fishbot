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
 * This file implements FishBot's *strategic* layer.
 * 
 * All of FishBot's reasoning and decision-making functions are implemented here:
	- `runIntelligence` (gathers information from the map & stores in `state`)
	- `runCombatOperations` (directs combat units to move around)
	- `runConstructionLogistics` (directs trucks to build / demolish stuff)
 	- `runResupplyLogistics` (assigns newly produced units into combat groups)
 	- `runProductionLogistics` (directs factories to build new units depending on supply requirements)
	- `runResearchLogistics` (directs labs to research)
 * 
 * Architecture notes:
 * The functions in this class:
 * - Have the authority to write to the global state (but the state writing is delegated to `hq_toc.js`)
 * - Should make decisions on what course of action to take, but should handle no direct execution (this should be delegated to other functions)
 * - Should make decisions informed by courses of action proposed by the staff functions `hq_gX_Y`.
 * This models how a HQ at divisional level is structured in real life. Much of the terminology in this bot is borrowed from the real world.
 */
class CommandCenter {
	constructor() {

		this.toc = new TacticalOperationsCenter();

		/*
			This constructor is intended to contain *all* FishBot parameters which change how it behaves.
		*/

		// Oil strategic parameters
		this.isOilDominant = false;					// reports whether or not FishBot has enough oil (for the time being)
		this.SURPLUS_POWER_THRESHOLD = 320;			// net power (bank - queued) above which power counts as surplus
		this.LASTING_SURPLUS_MS = 60000;			// surplus this long lets the next base structure through whatever the income; shorter spikes only await the next order
		this.lastWithoutSurplusAt = 0;
		this.LAB_RELEASE_INTERVAL_MS = 120000;		// at most one more lab opens per interval, so income can pay for the last one
		this.MAX_RESEARCH_LABS = 5;
		this.numLabsReleased = 1;
		this.labReleasedAt = 0;
		this.pausedLabIDs = new Set();				// labs left idle because nothing on their list can start yet
		this.hasReachedTruckCapOnce = false;		// once true, trucks are replenished one at a time, and only while the army can spare them
		this.hasFilledMPOnce = false;				// once true, MPs are replaced only while the army can spare them
		this.hasOrderedBaseBuilderEngineer = false;	// one early Combat Engineer joins the base builders, so residual starting trucks can take oil
		/** @type {Set<string>} */
		this.closestOilDefenceSites = new Set();	// oil sites closest to us
		/** @type {{site: DefenceSiteObject}[]} */
		this.rankedHardpointSites = [];				// oil sites to fortify, best first
		/** @type {{site: DefenceSiteObject}[]} */
		this.rankedGuardSites = [];					// oil sites to guard, best first

		// Intelligence parameters
		this.TARGET_SEARCH_RADIUS = 25;				// how many tiles away from the brigadeLocation to look for enemies (impacts computational performance)

		// Ground targeting
		this.MAX_BRIGADES = 3;
		this.BRIGADE_DESIGNATIONS = [DIVISION.FIRST_BCT];	// the BCTs in the field; grows and shrinks as the division can man them
		/** @type {number[]} */
		this.attackingBCTs = [];					// the BCTs free to attack anywhere; the rest are leashed to our side of the map
		/** @type {{x: number, y: number}[]} */
		this.patrolRoute = [];						// the stops a leashed BCT with nothing to attack moves between
		this.numPatrolStopsReached = new Map(BRIGADE_IDS.map(id => [id, 0]));
		this.MP_PLATOON_DESIGNATIONS = [DIVISION.MP_FIRST_PLATOON, DIVISION.MP_SECOND_PLATOON, DIVISION.MP_THIRD_PLATOON, DIVISION.MP_FOURTH_PLATOON, DIVISION.MP_FIFTH_PLATOON];	// one guard post each

		/** @type {ForceStructureParameters} */
		this.FORCE_STRUCTURE_PARAMETERS = {
			SPLIT_DWELL_MS: 30000,		// how long the division must stay ready to split before a new BCT is formed
			MAX_THREAT_RATIO: 0.6,		// nearby ground threats per combat unit, above which a BCT is expecting heavy combat
			MAX_UNREPLACED_LOSSES: 2,	// direct-fire units a BCT may be down on its recent peak before the division won't split
			ATTACK_AT_STRENGTH: 0.9,	// share of its combat units a BCT needs to go on the attack
			DEFEND_AT_STRENGTH: 0.5,	// an attacking BCT down to this share defends our side of the map
		};
		this.lastNotReadyToSplitAt = 0;

		// Total ground force budget, counted in brigades' worth of units (BCTs + reserve).
		// Each new BCT empties the reserve, so this must exceed MAX_BRIGADES for the reserve to refill after the last split.
		this.FORCE_BUDGET_BRIGADES = 4;
		/** @type {DefenceSiteObject[]} */
		this.mpPosts = [];							// the guard posts in priority order, one per MP platoon
		this.mpPostsUpdatedAt = -1;

		const DEFAULT_FISHBOT_BRIGADE_COMPOSITION = {
			'MAX_HEAVY_CAVALRY': 6,
			'MAX_LIGHT_CAVALRY': 3,
			'MAX_MORTAR': 5,
			'MAX_ADA': 2,
			'MAX_SENSOR': 1,
			'MAX_REPAIR': 0,
			'MAX_INFANTRY': 0,
		};

		const TOTAL_UNITS_PER_BRIGADE = Object.values(DEFAULT_FISHBOT_BRIGADE_COMPOSITION).reduce((a, b) => a + b, 0);

		/** @type {GroundForceParameters} */
		this.GROUND_FORCE_PARAMETERS = {
			IMMEDIATE_DIRECT_FIRE_RADIUS: 10,
			DIRECT_FIRE_COMMITMENT_RADIUS: 20,		// a committed target is only released once it is further away than this (or dead / unreachable)

			// Direct fire cost weights, applied by `directFireCost()` as multipliers on the *squared* distance to the
			// target. Below 1.0 promotes a target, above 1.0 demotes it. Squared, so a weight of w lets a promoted target
			// sit 1/sqrt(w) times further away than a rival and still win: 0.2 => ~2.2x, 0.25 => 2x, 0.56 => ~1.3x.
			TARGET_ADJACENCY_RADIUS: 8,				// how close a target must be to the current battle to count as "part of the same fight"
			COMMITMENT_WEIGHT: 0.2,					// the committed target only loses its place to something ~2.2x closer
			ADJACENCY_WEIGHT: 0.25,					// promotes further-away targets which are part of the same fight (e.g. the rest of an enemy base)
			KNOCKOUT_WEIGHT: 0.56,					// promotes targets which the brigade has already damaged
			LOW_HEALTH_THRESHOLD: 50,				// a target below this health percentage is considered worth finishing off
			THREAT_WEIGHT: 0.44,					// promotes targets which can hurt the brigade: armour, indirect fire, infantry & defences
			BLOCKED_APPROACH_WEIGHT: 2.0,			// demotes targets with terrain in the way; a target with a clear approach wins from ~1.4x further away

			EFFECTIVE_FIRE_SUPPORT_RADIUS: 12,		// todo: this should be adaptive - when the brigade has a sensor, this is better, without, it is restricted by sight range of the front units
			EFFECTIVE_ADA_RADIUS: 12,

			PATROL_FRONTIER_SITES: 3,				// how many oil sites a patrol visits: those on our side closest to an enemy's
			PATROL_STOP_RADIUS: 8,					// how close a patrol gets to a stop before heading for the next one
		};

		// Military police parameters
		/** @type {MPRanges} */
		const BASE_GUARD_RANGES = {
			searchRadius: 30,
			targetRadius: 30,
			leashRadius: 35,						// a base guard beyond this is recalled, whatever it is doing
			idleRadius: 4,							// how far an idle base guard may sit from the base repair facility
		};
		/** @type {MPRanges} */
		const MP_POST_RANGES = {
			searchRadius: 18,						// must cover targetRadius
			targetRadius: 12,						// a posted guard attacks, and calls VTOLs on, enemies within this many tiles of its post
			leashRadius: 18,
			idleRadius: 3,
		};

		/** @type {MPParameters} */
		this.MP_PARAMETERS = {
			MP_RESERVE_SIZE: 6,
			MIN_MP_RESERVE: 1,						// platoons only take MPs beyond this many from the reserve, so the base keeps a guard
			REMOTE_POST_SECTORS: 3,					// high priority guard sectors

			BASE_GUARD_RANGES: BASE_GUARD_RANGES,
			MP_POST_RANGES: MP_POST_RANGES,
			MP_POST_FORTIFIED_RADIUS: 6,			// closes a guard post or releases a guard from a guard post
			MP_CAS_AIRCRAFT: 2,						// number of vtols per strike used for guarding support
			MP_MAX_CAS_TARGETS: 4,
		};

		// Aviation parameters
		/** @type {AviationParameters} */
		this.AVIATION_PARAMETERS = {
			totalNumAircraft: 0,
			prioritiseCasTargets: false,
			prioritiseIndustrialTargets: false,
			prioritiseRaidTargets: false,
			SATURATION_RAID_ACTIVE: false,
			STANDARD_THREAT_THRESHOLD: 0,
			URGENT_THREAT_THRESHOLD: 0,
			SATURATION_THREAT_THRESHOLD: 0,
			CAS_SUPPORT_RADIUS: 25,
			UNITS_FOR_ADA_STRIKE: 3,
			BASE_DEFENCE_RADIUS: 40,				 
			BASE_DEFENCE_LEASH_RADIUS: 45,			
		};

		// Construction parameters
		/** @type {ConstructionParameters} */
		this.CONSTRUCTION_PARAMETERS = {
			// Concurrency
			MAX_PARALLEL_BASE_BUILD_TASKS: 1,
			MAX_PARALLEL_OIL_CAP_TASKS: 4,
			MAX_PARALLEL_DEFENCE_BUILD_TASKS: 1,
			MAX_PARALLEL_REPAIR_CENTER_BUILD_TASKS: 1,
			ABORTED_REGION_COOLDOWN_MS: 30000,		// how long a region aborted as dangerous stays off the option list
			BUILD_SITE_DANGER_RADIUS: 9,					

			// Structure limits
			DYNAMIC_POWER_GENERATOR_CAP: 2,
			DYNAMIC_RESEARCH_LAB_CAP: 1,
			MAX_VTOL_REARMING_PADS: 2, 
			SHOULD_BUILD_VTOLS: false,
			RUNNING_COSTS: {						// power per minute while busy; these structures wait for income
				"Factory": 450,						// with 2 modules
				"VTOL Factory": 300,				// without modules
				"Research Facility": 120,			// with its module
			},
			INCOME_CAPS: {},
		};

		// Production parameters
		/** @type {Map<number, number>} */
		const DEFAULT_BRIGADE_WEIGHTS = new Map([
			[DIVISION.FIRST_BCT, 1000],
			[DIVISION.SECOND_BCT, 100],
			[DIVISION.THIRD_BCT, 10],
			[DIVISION.BCT_RESERVE, 1],
		]);
		
		/** @type {Map<number, number>} */
		const DEFAULT_UNIT_WEIGHTS = new Map([
			// Production weights (which influences production order) are tuned using `python_helper_scripts / production_scheduling.py`.
			// Must be rebalanced each time the brigade composition is changed.	
			[DIVISION.HEAVY_CAV_RESERVE, 0.55],
			[DIVISION.LIGHT_CAV_RESERVE, 0.95],
			[DIVISION.SHORT_RANGE_FIRE_SUPPORT_RESERVE, 0.6],
			[DIVISION.AIR_DEFENCE_RESERVE, 0.35],
			[DIVISION.SENSOR_RESERVE, 0.2],
			[DIVISION.MAINTENANCE_RESERVE, 0.1],
		]);

		/** @type {ProductionParameters} */
		this.PRODUCTION_RESUPPLY_PARAMETERS = {
			CAN_DESIGN_UNITS: false,

			SHOULD_PRODUCE_TRUCK_VEHICLES: true,
			MAX_TRUCKS_THIS_TICK: 1,
			SHOULD_PRODUCE_TRUCK_CYBORGS: false,
			DYNAMIC_TRUCK_CAP: 8,
			SHOULD_PRODUCE_MP: false,
			MP_UNIT_SOFT_LIMIT: 0,
			
			BRIGADE_WEIGHTS: DEFAULT_BRIGADE_WEIGHTS,
			BRIGADE_COMPOSITION: DEFAULT_FISHBOT_BRIGADE_COMPOSITION,
			TOTAL_UNITS_PER_BRIGADE: TOTAL_UNITS_PER_BRIGADE,		
			
			UNIT_WEIGHTS: DEFAULT_UNIT_WEIGHTS,
			SHOULD_PRODUCE_INFANTRY: false,
			SHOULD_PRODUCE_VTOLS: false,
			SHOULD_PRODUCE_LAND_VEHICLES: false,

			VEHICLE_REPAIR_THRESHOLD: 30,
			DEFENDING_REPAIR_THRESHOLD: 70,	// units on our side of the map can afford to leave early
			CYBORG_REPAIR_THRESHOLD: 45,

			STRENGTH_DECAY_PER_SEC: 0.5,	// how fast a brigade's recent peak of direct-fire units fades
		};
		
		// Research parameters
		this.DEFAULT_RESEARCH_PATH = rnd.researchOrders.getFocusedT2RocketResearchPath();
		this.FOCUSED_COMBAT_RESEARCH_PATH = rnd.researchOrders.getFocusedT2RocketResearchPath();
		this.TEAM_SUPPORT_RESEARCH_PATH = {			// lab 1 and lab 2 swap lists
			...this.DEFAULT_RESEARCH_PATH,
			researchPrioritiesByLab: [...this.DEFAULT_RESEARCH_PATH.researchPrioritiesByLab].reverse(),
		};

		/** @type {ResearchParameters} */
		this.RESEARCH_PARAMETERS = {
			path: this.DEFAULT_RESEARCH_PATH,
		};

		// Task scheduling parameters
		// Add regular, high priority, high computational load tasks to the start of the list.
		// Update `_run.js` if any of the below task names change.
		this.TASK_SCHEDULE = {
			'combat_runC2': {"requestsPerMin": 60},
			'global_missionManager': {"requestsPerMin": 60},
			'logistics_runConstruction': {"requestsPerMin": 60},
			'logistics_runResupplyLogistics': {"requestsPerMin": 30},
			'intel_getNearbyGroundTargets': {"requestsPerMin": 20},
			'logistics_runStructureLogistics': {"requestsPerMin": 15},
			'intel_getMapIntelligence': {"requestsPerMin": 12},		
			'intel_getAviationTargets': {"requestsPerMin": 10},
		};
		this.strategyUpdatedAt = -1;				// strategy isn't scheduled: it follows every intel update
	}

	/**
	 * @param {worldState} state 
	 */
	initialise(state) {
		this.toc.setDefaultMissions(state, this.AVIATION_PARAMETERS);			
		this.toc.setSchedulerParameters(state, this.TASK_SCHEDULE);
		this.updateStrategicParameters(state);		// initialises all strategic parameters to realistic values
	}

	///////////////////////////////////////////////////     STRATEGY     ///////////////////////////////////////////////////

	/**
	 * Updates FishBot's strategic parameters dynamically with the evolution of the game state.
	 * The intent is `_world_state.js` stores the objective world, while `hq_command.js` stores the decisions based on observations of that state.
	 * @param {worldState} state 
	 * @returns {void} Writes directly to `this`.
	 */
	updateStrategicParameters(state) {
		this.strategyUpdatedAt = state.grid.lastUpdatedAt;

		// Gather information from state
		const playerInfo = state.playerInfo;
		const TOTAL_DERRICKS = state.poi.derricks.length;
		const MY_DERRICK_COUNT = playerInfo[me].numDerricks;

		const livingPlayers = state.enumLivingPlayers();
		const ALIVE_PLAYER_COUNT = Math.max(livingPlayers.length, 1);
		const livingEnemyPlayerIDs = livingPlayers.filter(isEnemy);
		const LIVING_ENEMY_COUNT = livingEnemyPlayerIDs.length;

		const FAIR_SHARE_DERRICK_COUNT = Math.floor(TOTAL_DERRICKS / ALIVE_PLAYER_COUNT);
		const MINIMUM_OILS_CLAIMED = MY_DERRICK_COUNT >= 4;

		const getDynamicTruckCap = (fairShareDerrickCount, minBaseBuilderTrucks, maxFishbotTruckCount) => {
			// TODO: make this depend the construction state of the base (e.g. `CAMP_CLEAN`)
			const NOMINAL_TRUCKS = Math.floor(fairShareDerrickCount / 2) + minBaseBuilderTrucks;
			const DYNAMIC_TRUCK_LIMIT = clampValue(NOMINAL_TRUCKS, 1, maxFishbotTruckCount);
			return DYNAMIC_TRUCK_LIMIT;
		};

		const BASE_BUILDER_TRUCK_COUNT = 2;
		const FISHBOT_TRUCK_SOFT_CAP = 10;
		
		this.PRODUCTION_RESUPPLY_PARAMETERS.DYNAMIC_TRUCK_CAP = getDynamicTruckCap(FAIR_SHARE_DERRICK_COUNT, BASE_BUILDER_TRUCK_COUNT, FISHBOT_TRUCK_SOFT_CAP);

		/*
			Oil parameters (the most important strategic resource)
			Warzone 2100 lacks the concepts of food, fuel for vehicles & aircraft and ammunition (VTOL only).
				- Supply of oil: Combat operations + oil capture (at the moment - no cost to construct a derrick)
				- Demand of oil: Production, construction, research
		*/
		const DERRICKS_PER_PLAYER = Math.ceil(TOTAL_DERRICKS / ALIVE_PLAYER_COUNT);
		const o = [];

		let oilDominance = false;

		if (livingPlayers.length > 0) {
			livingPlayers.forEach(playerID => {
				o.push([playerID, playerInfo[playerID].numDerricks / DERRICKS_PER_PLAYER]);
			});

			o.sort((a, b) => b[1] - a[1]);			// largest to smallest oil share
			
			const oilShare = new Map(o);

			const largestOilSharePlayer = o[0][0];
			const LARGEST_OIL_SHARE = oilShare.get(largestOilSharePlayer);
			const MY_OIL_SHARE = oilShare.get(me);

			const BIGGEST_OIL_SHARE = MY_OIL_SHARE >= LARGEST_OIL_SHARE;

			oilDominance = MINIMUM_OILS_CLAIMED && BIGGEST_OIL_SHARE;
		}

		if (this.isOilDominant != oilDominance) {
			// const derrickCount = `${MY_DERRICK_COUNT} out of ${TOTAL_DERRICKS} (${Math.ceil(MY_DERRICK_COUNT / TOTAL_DERRICKS * 100)}%)`;
			// deb(`oil dominance changed to: ${oilDominance} (${derrickCount})`);
			this.isOilDominant = oilDominance;
		}

		this.closestOilDefenceSites = intelligence.findClosestOilDefenceSites(state, livingEnemyPlayerIDs);
		this.patrolRoute = this.#planPatrolRoute(state, livingEnemyPlayerIDs, this.GROUND_FORCE_PARAMETERS.PATROL_FRONTIER_SITES);
		const rankedSites = this.#rankOilSites(state);
		this.rankedHardpointSites = rankedSites['defenceSites'];
		this.rankedGuardSites = rankedSites['guardSites'];

		/*
			ARMY PARAMETERS
		*/
		const TOTAL_UNITS_PER_BRIGADE = this.PRODUCTION_RESUPPLY_PARAMETERS.TOTAL_UNITS_PER_BRIGADE;

		/*
			CONSTRUCTION PARAMETERS
		*/

		const INITIAL_TRUCK_RUSH_PERIOD = gameTime < 90000;

		// Concurrency
		const MAX_PARALLEL_BASE_BUILD_TASKS = 1;
		const MAX_PARALLEL_OIL_CAP_TASKS = 4;
		const MAX_PARALLEL_DEFENCE_BUILD_TASKS = INITIAL_TRUCK_RUSH_PERIOD ? 1 : 2;		
		const MAX_PARALLEL_REPAIR_CENTER_BUILD_TASKS = 1;

		this.CONSTRUCTION_PARAMETERS.MAX_PARALLEL_BASE_BUILD_TASKS = MAX_PARALLEL_BASE_BUILD_TASKS;
		this.CONSTRUCTION_PARAMETERS.MAX_PARALLEL_OIL_CAP_TASKS = MAX_PARALLEL_OIL_CAP_TASKS;
		this.CONSTRUCTION_PARAMETERS.MAX_PARALLEL_DEFENCE_BUILD_TASKS = MAX_PARALLEL_DEFENCE_BUILD_TASKS;
		this.CONSTRUCTION_PARAMETERS.MAX_PARALLEL_REPAIR_CENTER_BUILD_TASKS = MAX_PARALLEL_REPAIR_CENTER_BUILD_TASKS;

		// Structure limit adaptation
		const getDynamicPowerGeneratorCap = (myDerrickCount, minGeneratorCounts, maxGeneratorCounts) => {
			const generatorsRequired = Math.ceil(myDerrickCount / 4);
			return clampValue(generatorsRequired, minGeneratorCounts, maxGeneratorCounts);
		};
		const TYPICAL_MIN_GENERATORS = 2;
		const MIN_GENERATORS = Math.min(TYPICAL_MIN_GENERATORS, Math.ceil(FAIR_SHARE_DERRICK_COUNT / 4));
		const MAX_GENERATORS = state.getMaxStructureCount("Power Generator");
		const DYNAMIC_POWER_GENERATOR_CAP = getDynamicPowerGeneratorCap(MY_DERRICK_COUNT, MIN_GENERATORS, MAX_GENERATORS);

		const INCOME_PER_MIN = state.oilAccounts.incomePerSec * 60;
		const HAS_SURPLUS_POWER = playerPower(me) - queuedPower(me) > this.SURPLUS_POWER_THRESHOLD;
		if (!HAS_SURPLUS_POWER) this.lastWithoutSurplusAt = gameTime;
		const HAS_LASTING_SURPLUS = gameTime - this.lastWithoutSurplusAt >= this.LASTING_SURPLUS_MS;
		const INCOME_CAPS = engineering.getIncomeCaps(HAS_LASTING_SURPLUS ? Infinity : INCOME_PER_MIN, this.CONSTRUCTION_PARAMETERS.RUNNING_COSTS);

		const LABS_AFFORDED = Math.min(INCOME_CAPS["Research Facility"], this.MAX_RESEARCH_LABS);
		const RELEASED_LABS_ARE_PLACED = state.playerInfo[me]["researchFacilityFbObjects"].length >= this.numLabsReleased;
		const RELEASE_INTERVAL_PASSED = gameTime - this.labReleasedAt >= this.LAB_RELEASE_INTERVAL_MS;
		if (RELEASED_LABS_ARE_PLACED && RELEASE_INTERVAL_PASSED && this.numLabsReleased < LABS_AFFORDED) {
			this.numLabsReleased += 1;
			this.labReleasedAt = gameTime;
		}
		const DYNAMIC_RESEARCH_LAB_CAP = Math.min(this.numLabsReleased, LABS_AFFORDED);

		const MY_VTOL_COUNT = state.playerInfo[me]['numAirUnits'];
		const HAVE_EXCESSIVE_VTOLS = MY_VTOL_COUNT >= TOTAL_UNITS_PER_BRIGADE;
		const SHOULD_BUILD_VTOLS = !HAVE_EXCESSIVE_VTOLS;

		this.CONSTRUCTION_PARAMETERS.DYNAMIC_POWER_GENERATOR_CAP = DYNAMIC_POWER_GENERATOR_CAP;
		this.CONSTRUCTION_PARAMETERS.INCOME_CAPS = INCOME_CAPS;
		this.CONSTRUCTION_PARAMETERS.DYNAMIC_RESEARCH_LAB_CAP = DYNAMIC_RESEARCH_LAB_CAP;
		this.CONSTRUCTION_PARAMETERS.MAX_VTOL_REARMING_PADS = MY_VTOL_COUNT;
		this.CONSTRUCTION_PARAMETERS.SHOULD_BUILD_VTOLS = SHOULD_BUILD_VTOLS;

		/*
			PRODUCTION
		*/
		const BRIGADE_COMPOSITION = this.PRODUCTION_RESUPPLY_PARAMETERS.BRIGADE_COMPOSITION;
		const FORCE_BUDGET_BRIGADES = this.FORCE_BUDGET_BRIGADES;

		// Define unit limits

		const MAX_INFANTRY = BRIGADE_COMPOSITION['MAX_INFANTRY'];

		const TRUCK_HARD_LIMIT = state.getMaxUnitCount("DROID_CONSTRUCT");
		const TRUCK_SOFT_LIMIT = Math.min(TRUCK_HARD_LIMIT, this.PRODUCTION_RESUPPLY_PARAMETERS.DYNAMIC_TRUCK_CAP);

		const COMBAT_UNIT_HARD_LIMIT = state.getMaxUnitCount("DROID_WEAPON") - TRUCK_SOFT_LIMIT;
		const INFANTRY_UNIT_SOFT_LIMIT = MAX_INFANTRY * FORCE_BUDGET_BRIGADES;
		const LAND_VEHICLE_SOFT_LIMIT = (TOTAL_UNITS_PER_BRIGADE - MAX_INFANTRY) * FORCE_BUDGET_BRIGADES;
		const MP_UNIT_HARD_LIMIT = 12;
		const MP_UNIT_SOFT_LIMIT = Math.min(MP_UNIT_HARD_LIMIT, this.MP_PARAMETERS.MP_RESERVE_SIZE);
		const VTOL_UNIT_HARD_LIMIT = COMBAT_UNIT_HARD_LIMIT - LAND_VEHICLE_SOFT_LIMIT - INFANTRY_UNIT_SOFT_LIMIT - MP_UNIT_HARD_LIMIT;

		// Get player data
		const HQ_IS_CONSTRUCTED = state.playerInfo[me]["numConstructedHQs"] > 0;
		const cyborgFactories = state.playerInfo[me]["cyborgFactoryFbObjects"];
		const CYBORG_CONSTRUCTOR_AVAILABLE = cyborgFactories.length > 0;
		const MY_TRUCK_COUNT = state.playerInfo[me]["numTrucks"];
		const MY_MP_COUNT = this.#countMPs(state);
		const MY_MPS_UNDER_REPAIR = state.g.groupSize(DIVISION.MP_RETURNING_FOR_REPAIR);
		const MY_INFANTRY_COUNT = state.playerInfo[me]["numInfantryUnits"] - MY_MP_COUNT - MY_MPS_UNDER_REPAIR;		// MPs sit outside the infantry budget

		// todo: add sensor + repair to land vehicle count
		const MY_LAND_VEHICLE_COUNT = (state.playerInfo[me]["numArmourUnits"] + state.playerInfo[me]["numADAUnits"] + 
									   state.playerInfo[me]["numShortRangeIndirectUnits"] + state.playerInfo[me]["numLongRangeIndirectUnits"]);
			
		// Compare to limits
		const HIT_TRUCK_LIMIT = MY_TRUCK_COUNT >= TRUCK_SOFT_LIMIT;
		const HIT_INFANTRY_LIMIT = MY_INFANTRY_COUNT >= INFANTRY_UNIT_SOFT_LIMIT;
		const HIT_LAND_VEHICLE_LIMIT = MY_LAND_VEHICLE_COUNT >= LAND_VEHICLE_SOFT_LIMIT;
		const HIT_AIR_UNIT_LIMIT = MY_VTOL_COUNT >= VTOL_UNIT_HARD_LIMIT;
		const HIT_MP_LIMIT = MY_MP_COUNT >= MP_UNIT_SOFT_LIMIT;

		if (false) {
			debug(`==${gameTime}: (FishBot ${me}) PRODUCTION LIMITS==`);
			debug(`  HIT_TRUCK_LIMIT: ${MY_TRUCK_COUNT} >= ${TRUCK_SOFT_LIMIT}?`);
			debug(`  HIT_INFANTRY_LIMIT: ${MY_INFANTRY_COUNT} >= ${INFANTRY_UNIT_SOFT_LIMIT}?`);
			debug(`  HIT_LAND_VEHICLE_LIMIT: ${MY_LAND_VEHICLE_COUNT} >= ${LAND_VEHICLE_SOFT_LIMIT}?`);
			debug(`  HIT_AIR_UNIT_LIMIT: ${MY_VTOL_COUNT} >= ${VTOL_UNIT_HARD_LIMIT}?`);
		}
		
		// Decide on whether or not to produce combat units
		// Note: FishBot will not build combat vehicles, combat cyborgs or VTOLs before it can design them, on any difficulty (in line with human player rules).	
		const CAN_DESIGN_UNITS = HQ_IS_CONSTRUCTED;
		const SUFFICIENT_LAND_VEHICLES = MY_LAND_VEHICLE_COUNT >= TOTAL_UNITS_PER_BRIGADE;

		const SHOULD_PRODUCE_LAND_VEHICLES = CAN_DESIGN_UNITS && !HIT_LAND_VEHICLE_LIMIT;
		const SHOULD_PRODUCE_INFANTRY = CAN_DESIGN_UNITS && !HIT_INFANTRY_LIMIT;
		const SHOULD_PRODUCE_VTOLS = CAN_DESIGN_UNITS && !HIT_AIR_UNIT_LIMIT;

		// Decide on whether or not to produce MPs: fill early, then replace losses only while the army can spare them
		if (HIT_MP_LIMIT) this.hasFilledMPOnce = true;
		const ARMY_CAN_SPARE_MP = !this.hasFilledMPOnce || SUFFICIENT_LAND_VEHICLES;
		const SHOULD_PRODUCE_MP = CAN_DESIGN_UNITS && !HIT_MP_LIMIT && ARMY_CAN_SPARE_MP;

		// Decide on whether or not to produce trucks
		if (HIT_TRUCK_LIMIT) this.hasReachedTruckCapOnce = true;
		const ARMY_CAN_SPARE_TRUCK = SUFFICIENT_LAND_VEHICLES;
		const TRUCK_DEFICIT = TRUCK_SOFT_LIMIT - MY_TRUCK_COUNT;
		const MAX_TRUCKS_THIS_TICK = this.hasReachedTruckCapOnce ? 1 : TRUCK_DEFICIT;

		const SHOULD_PRODUCE_TRUCK_VEHICLES = !HIT_TRUCK_LIMIT && (ARMY_CAN_SPARE_TRUCK || INITIAL_TRUCK_RUSH_PERIOD);
		const SHOULD_PRODUCE_TRUCK_CYBORGS = !HIT_TRUCK_LIMIT && CYBORG_CONSTRUCTOR_AVAILABLE && !INITIAL_TRUCK_RUSH_PERIOD && (!ARMY_CAN_SPARE_TRUCK);
		// Note: power is short at the start of the game. The !INITIAL_TRUCK_RUSH_PERIOD flag on cyborgs reserves cyborg construction for base guards / energy for other units.

		// Brigade production priorities
		/** @type {Map<number, number>} */
		const brigadeWeights = new Map([
			[DIVISION.FIRST_BCT, 1000],
			[DIVISION.SECOND_BCT, 100],
			[DIVISION.THIRD_BCT, 10],
			[DIVISION.BCT_RESERVE, 1],
		]);
		
		/** @type {Map<number, number>} */
		const UNIT_WEIGHTS = new Map([
			// Production weights (which influences production order) are tuned using `python_helper_scripts / production_scheduling.py`.
			// Must be rebalanced each time the brigade composition is changed.	
			[DIVISION.HEAVY_CAV_RESERVE, 0.55],
			[DIVISION.LIGHT_CAV_RESERVE, 0.95],
			[DIVISION.SHORT_RANGE_FIRE_SUPPORT_RESERVE, 0.6],
			[DIVISION.AIR_DEFENCE_RESERVE, 0.35],
			[DIVISION.SENSOR_RESERVE, 0.2],
			[DIVISION.MAINTENANCE_RESERVE, 0.1],
		]);

		this.PRODUCTION_RESUPPLY_PARAMETERS.CAN_DESIGN_UNITS = CAN_DESIGN_UNITS;

		this.PRODUCTION_RESUPPLY_PARAMETERS.MAX_TRUCKS_THIS_TICK = MAX_TRUCKS_THIS_TICK;
		this.PRODUCTION_RESUPPLY_PARAMETERS.SHOULD_PRODUCE_TRUCK_VEHICLES = SHOULD_PRODUCE_TRUCK_VEHICLES;
		this.PRODUCTION_RESUPPLY_PARAMETERS.SHOULD_PRODUCE_TRUCK_CYBORGS = SHOULD_PRODUCE_TRUCK_CYBORGS;
		this.PRODUCTION_RESUPPLY_PARAMETERS.SHOULD_PRODUCE_MP = SHOULD_PRODUCE_MP;
		this.PRODUCTION_RESUPPLY_PARAMETERS.MP_UNIT_SOFT_LIMIT = MP_UNIT_SOFT_LIMIT;

		this.PRODUCTION_RESUPPLY_PARAMETERS.SHOULD_PRODUCE_INFANTRY = SHOULD_PRODUCE_INFANTRY;
		this.PRODUCTION_RESUPPLY_PARAMETERS.SHOULD_PRODUCE_VTOLS = SHOULD_PRODUCE_VTOLS;
		this.PRODUCTION_RESUPPLY_PARAMETERS.SHOULD_PRODUCE_LAND_VEHICLES = SHOULD_PRODUCE_LAND_VEHICLES;
		this.PRODUCTION_RESUPPLY_PARAMETERS.BRIGADE_WEIGHTS = brigadeWeights;
		this.PRODUCTION_RESUPPLY_PARAMETERS.UNIT_WEIGHTS = UNIT_WEIGHTS;

		/*
			AVIATION
		*/
		const IS_OIL_DOMINANT = this.isOilDominant;
		const NUM_AIRCRAFT = state.playerInfo[me].numAirUnits;	
		const AIR_UNIT_DOMINANCE = NUM_AIRCRAFT >= 10;

		let maxCasTargets = 0;
		let numUrgentCasMissions = 0;

		this.BRIGADE_DESIGNATIONS.forEach(id => {
			const casStrikeRequests = state.brigades[id]['casStrikeRequests'];

			const targetsInRadius = casStrikeRequests.length;
			maxCasTargets = Math.max(maxCasTargets, targetsInRadius);

			casStrikeRequests.forEach(r => {
				if (r.priority === MISSION_PRIORITY.URGENT) {
					numUrgentCasMissions += 1
				}
			});
		});

		const prioritiseCasTargets = IS_OIL_DOMINANT && (numUrgentCasMissions >= 1 || maxCasTargets >= 4);
		const prioritiseRaidTargets = !IS_OIL_DOMINANT;
		const prioritiseIndustrialTargets = IS_OIL_DOMINANT;
		const SATURATION_RAID_ACTIVE = prioritiseIndustrialTargets && AIR_UNIT_DOMINANCE;
		
		// The following thresholds set no-fly regions. Modify the threshold to match the "hq_toc/updateSpatialFields" spatial filter.
		//	0 => avoids all anti-air defences, 
		//	0.69 > (0.33 * 2) => allows targeting 1 cell over from a single air defence. 
		//	2 => allows 2 air defences in one isolated cell (with no cells directly adjacent containing anti-air defences) or adjacent air defences - 1 per cell.
		const STANDARD_THREAT_THRESHOLD = IS_OIL_DOMINANT ? 0.69 : 0;		
		const URGENT_THREAT_THRESHOLD = 2;
		const SATURATION_THREAT_THRESHOLD = 2;	

		this.AVIATION_PARAMETERS.totalNumAircraft = NUM_AIRCRAFT;
		this.AVIATION_PARAMETERS.prioritiseCasTargets = prioritiseCasTargets;
		this.AVIATION_PARAMETERS.prioritiseRaidTargets = prioritiseRaidTargets;
		this.AVIATION_PARAMETERS.prioritiseIndustrialTargets = prioritiseIndustrialTargets;
		this.AVIATION_PARAMETERS.SATURATION_RAID_ACTIVE = SATURATION_RAID_ACTIVE;

		this.AVIATION_PARAMETERS.STANDARD_THREAT_THRESHOLD = STANDARD_THREAT_THRESHOLD;
		this.AVIATION_PARAMETERS.URGENT_THREAT_THRESHOLD = URGENT_THREAT_THRESHOLD;
		this.AVIATION_PARAMETERS.SATURATION_THREAT_THRESHOLD = SATURATION_THREAT_THRESHOLD;
		this.AVIATION_PARAMETERS.CAS_SUPPORT_RADIUS = 25;
		this.AVIATION_PARAMETERS.UNITS_FOR_ADA_STRIKE = 3;

		/*
			RESEARCH
		*/
		const FIGHTING_LAST_OPPONENT = LIVING_ENEMY_COUNT <= 1;
		const soloPath = FIGHTING_LAST_OPPONENT ? this.FOCUSED_COMBAT_RESEARCH_PATH : this.DEFAULT_RESEARCH_PATH;

		// FishBots that share research split the tree: the lowest player number starts with lab 2's list
		const teamFishBots = livingPlayers.filter(id => !isEnemy(id) && playerData[id].name.startsWith("FishBot"));
		const IS_TEAM_SUPPORT_RESEARCHER = alliancesType === ALLIANCES_TEAMS && teamFishBots.length > 1 && me === Math.min(...teamFishBots);
		const path = IS_TEAM_SUPPORT_RESEARCHER ? this.TEAM_SUPPORT_RESEARCH_PATH : soloPath;

		if (this.RESEARCH_PARAMETERS.path !== path) {
			// deb(`research weights changed to: ${FIGHTING_LAST_OPPONENT ? "focused combat" : "default"} (${LIVING_ENEMY_COUNT} enemies remaining)`);
			this.RESEARCH_PARAMETERS.path = path;
		}
	}
	
	/////////////////////////////////////////////////// G2: INTELLIGENCE ///////////////////////////////////////////////////

	/**
	 * Performs targeting & writes the result to `state`.
	 * @param {worldState} state
	 * @param {string} taskName
	 * @returns {void}
	 */
	runTargeting(state, taskName) {

		switch(taskName) {

			case 'intel_getNearbyGroundTargets':
				// Update location(s) & target(s) of active combat force(s)
				this.BRIGADE_DESIGNATIONS.forEach(brigadeID => {
					const brigadeLocation = groundForces.getForceCenterLoc(state, brigadeID, this.GROUND_FORCE_PARAMETERS);
					this.toc.setBrigadeLocation(state, brigadeID, brigadeLocation);

					const nearbyTargets = intelligence.getTargetClassesInRadius(state, brigadeLocation, this.TARGET_SEARCH_RADIUS);
					this.toc.addBrigadeTargets(state, brigadeID, nearbyTargets);
				});

				// Update location(s) & target(s) of the military police
				const {BASE_GUARD_RANGES, MP_POST_RANGES} = this.MP_PARAMETERS;
				this.toc.setMPPlatoonLocation(state, DIVISION.MP_RESERVE, groundForces.getMPStagingArea(state));
				[...this.MP_PLATOON_DESIGNATIONS, DIVISION.MP_RESERVE].forEach(platoonID => {
					const platoon = state.mpPlatoons[platoonID];
					if (platoon.post == null && platoonID !== DIVISION.MP_RESERVE) return;
					const ranges = platoonID === DIVISION.MP_RESERVE ? BASE_GUARD_RANGES : MP_POST_RANGES;
					const nearbyTargets = intelligence.getTargetClassesInRadius(state, platoon.location, ranges.searchRadius);
					this.toc.addMPPlatoonTargets(state, platoonID, nearbyTargets);
				});
				break;

			case 'intel_getAviationTargets':
				const raidTargets = intelligence.getTargetsNearDerricksLazy(state);
				const baseTargets = intelligence.getBaseTargetsLazy(state);
				this.toc.setAviationTargets(
					state, 
					raidTargets, 
					baseTargets['productionTargets'], 
					baseTargets['adaTargets'],  
					baseTargets['indirectFireTargets'],  
					baseTargets['defensiveStructureTargets']
				);
				break;

			default:
				warn(`runTargeting(): could not understand "${taskName}". Ignoring.`);
				return;
		}
	}

	/**
	 * Gathers game information directly from the game engine and stores it in the shared `state`.
	 * @param {worldState} state
	 * @returns {void}
	 */
	runIntelligence(state) {
		this.toc.updateCoreIntel(state);
	}

	/**
	 * Measures FishBot's oil income & expenditure for the accounting period just ended.
	 * @param {worldState} state
	 * @returns {void}
	 */
	runOilAccounting(state) {
		this.toc.updateOilAccounts(state);
	}

	/////////////////////////////////////////////////// G3: COMBAT OPERATIONS ///////////////////////////////////////////////////

	/**
	 * Returns `true` if all of the sublists of a target array are empty, else `false`.
	 * @param {BrigadeTargets | NearbyTargets} targetArray 
	 * @returns {boolean}
	 */
	#noTargetsAvailable(targetArray) {
		for (const metadata of Object.values(targetArray)) {
			if (Array.isArray(metadata)) {
				if (metadata.length !== 0) {
					return false;
				}
			}
		}
		return true;
	}

	/**
	 * This function returns a list of prioritised Droid / Structure Objects (fresh data) which can be directly used in the `__tac` functions.
	 * @param {worldState} state 
	 * @param {number} brigadeID 
	 * @param {GroundForceParameters} parameters
	 * @param {(x: number, y: number) => boolean} isWithinLeash direct fire targets failing this are ignored
	 * @returns {BrigadeTargets} Intent: (DroidObject | StructureObject)[]	
	 */
	#prioritiseBrigadeTargets(state, brigadeID, parameters, isWithinLeash) {

		const isReachable = state.mapData.isReachable;
		const isWalkable = state.mapData.isWalkable;

		/** @type {BrigadeTargets} */
		const brigadeTargets = {
			"directFireTargets": [], 
			"fireSupportTargets": [],
			"adaTargets": [], 
			"casTargets": [],
			"directFireTargetRefs": [],
		};

		const x = state.brigades[brigadeID].location.x;
		const y = state.brigades[brigadeID].location.y;

		const TARGETS = state.brigades[brigadeID].nearbyTargets;
		const PREVIOUS_TARGET = state.brigades[brigadeID].currentDirectFireTargets[0];		

		if (this.#noTargetsAvailable(TARGETS)) {
			return brigadeTargets;
		}

		/**
		 * Pairs each target with a freshly fetched game object, dropping any which is gone or unreachable.
		 * @param {FbObject[]} targetList
		 * @returns {TargetCandidate[]}
		 */
		const getCandidates = (targetList) => {
			const candidates = [];
			targetList.forEach(target => {
				const targetObj = getObject(target.type, target.player, target.id);
				if (targetObj == null) {
					return;
				}
				const ON_ISLAND_OR_WATER = !isReachable[targetObj.x][targetObj.y];
				if (ON_ISLAND_OR_WATER) {
					return;
				}
				candidates.push({'target': target, 'targetObj': targetObj, 'cost': 0});
			});
			return candidates;
		}

		const enemyArmor = getCandidates(TARGETS['enemyArmor']);
		const enemyInfantry = getCandidates(TARGETS['enemyInfantry']);
		const enemyIndirectFire = getCandidates(TARGETS['enemyIndirectFire']);
		const enemyADA = getCandidates(TARGETS['enemyADA']);
		const enemyConstructor = getCandidates(TARGETS['enemyConstructor']);
		const enemyIndustrial = getCandidates(TARGETS['enemyIndustrial']);
		const enemyUtility = getCandidates(TARGETS['enemyUtility']);
		const enemyDefenses = getCandidates(TARGETS['enemyDefenses']);
		
		/** @param {DroidObject | StructureObject | FeatureObject | PositionInfo | FbObject | null} obj */
		const outsideOfRadius = (obj, radius) => {
			if (obj == null) {
				return true;
			}
			const d = distSq(obj.x, x, obj.y, y);		
			if (d > radius ** 2) {		
				return true;
			} else {
				return false;
			}
		}

		/*
			Direct Fire Targeting: attack what is closest and reachable in a straight line, and see the current fight to completion.
			TODO: Lacks input from the strategic layer (which reasons about objectives & OAKOC) because it is currently non-existent.
		*/

		// Where the brigade's fight is, or `null` if it is not near one. Relies on FbObject carrying the stale 'x', 'y'.
		let CURRENT_BATTLE_LOCATION = null;
		const PREV_TARGET_DEFINED = PREVIOUS_TARGET != null;
		const PREV_TARGET_TOO_FAR_AWAY = outsideOfRadius(PREVIOUS_TARGET, parameters.DIRECT_FIRE_COMMITMENT_RADIUS);
		if (PREV_TARGET_DEFINED && !PREV_TARGET_TOO_FAR_AWAY) {
			CURRENT_BATTLE_LOCATION = PREVIOUS_TARGET;
		}

		/**
		 * Re-acquires lock on the existing target. Lock released when the target was destroyed, is unreachable, or the brigade is now too far from it.
		 * @param {FbObject | undefined} previousTarget
		 * @returns {DroidObject | StructureObject | FeatureObject | null}
		 */
		const getCommittedTarget = (previousTarget) => {
			if (previousTarget == null) {
				return null;
			}
			const obj = getObject(previousTarget.type, previousTarget.player, previousTarget.id);
			if (obj == null) {
				return null;		// destroyed
			}
			if (!isReachable[obj.x][obj.y]) {
				return null;		// on an island / water terrain
			}
			if (outsideOfRadius(obj, parameters.DIRECT_FIRE_COMMITMENT_RADIUS)) {
				return null;		// the brigade has been pushed (or has wandered) off this fight
			}
			if (!isWithinLeash(obj.x, obj.y)) {
				return null;
			}
			return obj;
		};

		const COMMITTED_TARGET_OBJ = getCommittedTarget(PREVIOUS_TARGET);

		const COMMITTED_TARGET_FOUND = COMMITTED_TARGET_OBJ != null;

		/** @param {TargetCandidate} c */
		const isCommittedTarget = (c) => COMMITTED_TARGET_FOUND && c.target.id === PREVIOUS_TARGET.id && c.target.player === PREVIOUS_TARGET.player;

		const ADJACENCY_RADIUS_SQ = parameters.TARGET_ADJACENCY_RADIUS ** 2;

		/** @param {TargetCandidate} c */
		const directFireCost = (c) => {
			const obj = c.targetObj;
			let cost = distSq(x, obj.x, y, obj.y);

			if (isCommittedTarget(c)) {
				// Inertia 1: Prefers the existing target 
				cost *= parameters.COMMITMENT_WEIGHT;
			} else if (CURRENT_BATTLE_LOCATION != null && distSq(obj.x, CURRENT_BATTLE_LOCATION.x, obj.y, CURRENT_BATTLE_LOCATION.y) <= ADJACENCY_RADIUS_SQ) {
				// Inertia 2: Prefers targets near the current battle
				cost *= parameters.ADJACENCY_WEIGHT;
			}
			if (obj.health < parameters.LOW_HEALTH_THRESHOLD) {
				// Opportunity 1: Prefers weak targets if available
				cost *= parameters.KNOCKOUT_WEIGHT;
			}
			if (c.target.flags & (OBJ_FLAGS.ARMOUR | OBJ_FLAGS.INDIRECT_FIRE | OBJ_FLAGS.INFANTRY | OBJ_FLAGS.DEFENSIVE_STRUCTURE)) {
				cost *= parameters.THREAT_WEIGHT;
			}
			if (lineIsBlocked(x, y, obj.x, obj.y, isWalkable)) {
				// Terrain 1: Demotes targets the brigade cannot drive straight at. 
				// TODO: Simplistic. Projects a straight line from the brigade position to the target & checks if the tiles are walkable. Replace by strategic layer inputs.
				cost *= parameters.BLOCKED_APPROACH_WEIGHT;
			}
			return cost;
		}

		const primaryDroidTargets = [...enemyArmor, ...enemyInfantry, ...enemyDefenses];
		const secondaryDirectFireTargets = [...enemyIndirectFire, ...enemyADA, ...enemyIndustrial];
		const tertiaryDirectFireTargets = [...enemyConstructor, ...enemyUtility];

		const directFireTargetsInRange = [];
		const targetsOutOfRange = [];		

		let FOUND_COMMITTED_TARGET_IN_RANGE = false;

		/** @param {TargetCandidate[]} candidates */
		const addDirectFireTargetByProximity = (candidates) => {
			candidates.forEach(c => {
				if (!isWithinLeash(c.targetObj.x, c.targetObj.y)) return;
				if (isCommittedTarget(c)) {		
					FOUND_COMMITTED_TARGET_IN_RANGE = true;
					directFireTargetsInRange.push(c);
					return;					
				}
				if (outsideOfRadius(c.targetObj, parameters.IMMEDIATE_DIRECT_FIRE_RADIUS)) {
					targetsOutOfRange.push(c);
				} else {
					directFireTargetsInRange.push(c);
				}
			});
		};

		addDirectFireTargetByProximity(primaryDroidTargets);
		addDirectFireTargetByProximity(secondaryDirectFireTargets);
		addDirectFireTargetByProximity(tertiaryDirectFireTargets);

		// Note: currently, `nearbyTargets` (INTEL) is refreshed less often than combat operations run (RUN_C2), so the committed target can be missing
		// from RUNC2 for a cycle (as RUNC2 finds out that the target is destroyed first). Re-inserting it stops a gap from breaking the brigade's commitment.
		if (COMMITTED_TARGET_FOUND && !FOUND_COMMITTED_TARGET_IN_RANGE) {
			directFireTargetsInRange.push({'target': PREVIOUS_TARGET, 'targetObj': COMMITTED_TARGET_OBJ, 'cost': 0});
		}

		directFireTargetsInRange.forEach(c => {c.cost = directFireCost(c);});
		directFireTargetsInRange.sort((a,b) => a.cost - b.cost);		// Note: this ignores the primary/secondary/tertiary ordering currently; cost based on type will be added later.

		const MAX_DIRECT_FIRE_TARGETS = 8;
		const targetDeficit = MAX_DIRECT_FIRE_TARGETS - directFireTargetsInRange.length;
		if (targetDeficit > 0) {
			targetsOutOfRange.sort((a,b) => distSq(x, a.targetObj.x, y, a.targetObj.y) - distSq(x, b.targetObj.x, y, b.targetObj.y));
			directFireTargetsInRange.push(...targetsOutOfRange.slice(0, targetDeficit));
		}

		directFireTargetsInRange.forEach(c => {
			brigadeTargets['directFireTargets'].push(c.targetObj);
			brigadeTargets['directFireTargetRefs'].push(c.target);
		});

		if (false) {
			// Draw lines to the top 3 targets (to see what the brigade is trying to attack)
			for (let i=0; i<Math.min(brigadeTargets['directFireTargets'].length, 3); i++) {
				const target = brigadeTargets['directFireTargets'][i];
				const lineToTarget = drawLine(x, y, target.x, target.y);
				lineToTarget.forEach(point => highlightTiles(point[0], point[1]));		
			}
		}

		/*
			Fire Support Targeting
			Intent: Suppress enemy infantry then destroy defences, indirect fires & ADA, preferring targets that are already in sensor range of the brigade.
			The visible-targets preference prevents mortar units from driving in front of the direct fire units to reveal the target with its own sight range.
		*/
		/** @type {Map<number, number>} object ID -> owning player, for every enemy object the brigade can currently see */
		const visibleEnemies = new Map();
		enumRange(x, y, 22, ENEMIES, true).forEach(obj => visibleEnemies.set(obj.id, obj.player));

		/** @type {(DroidObject | StructureObject | FeatureObject)[]} */
		const visibleFireSupportTargets = [];
		/** @type {(DroidObject | StructureObject | FeatureObject)[]} */
		const hiddenFireSupportTargets = [];

		/** @param {DroidObject | StructureObject | FeatureObject} obj */
		const addFireSupportTarget = (obj) => {
			if (outsideOfRadius(obj, parameters.EFFECTIVE_FIRE_SUPPORT_RADIUS)) 	return;
			const IS_VISIBLE_TO_BRIGADE = (visibleEnemies.get(obj.id) === obj.player);
			if (IS_VISIBLE_TO_BRIGADE) {
				visibleFireSupportTargets.push(obj);
				return;
			}
			hiddenFireSupportTargets.push(obj);
		};

		const primaryIndirectFireTargets = [...enemyInfantry, ...enemyDefenses, ...enemyIndirectFire, ...enemyADA, ...enemyIndustrial, ...enemyArmor];
		const secondaryIndirectFireTargets = [...enemyConstructor, ...enemyUtility];

		primaryIndirectFireTargets.forEach(c => addFireSupportTarget(c.targetObj));
		secondaryIndirectFireTargets.forEach(c => addFireSupportTarget(c.targetObj));

		brigadeTargets["fireSupportTargets"].push(...visibleFireSupportTargets, ...hiddenFireSupportTargets);		// prefers visible & in range

		const FALLBACK_TO_DIRECT_FIRE_TARGETS = (brigadeTargets["fireSupportTargets"].length === 0);
		if (FALLBACK_TO_DIRECT_FIRE_TARGETS) {
			brigadeTargets["fireSupportTargets"].push(...brigadeTargets['directFireTargets']);
		}		

		// CAS Targeting (Close Air Support)
		// Intent: `casTargets` should be a list of mission requests interpretable by a following call of `#prioritiseAviationTargets`.
		const primaryCASTargets = [...enemyIndirectFire];
		const secondaryCASTargets = [...enemyADA, ...enemyArmor, ...enemyDefenses];

		const isHealthy = (obj) => obj.health > 25;

		secondaryCASTargets.forEach(c => {
			if (outsideOfRadius(c.targetObj, this.AVIATION_PARAMETERS.CAS_SUPPORT_RADIUS)) {
				return;
			}
			if (isHealthy(c.targetObj)) {
				brigadeTargets['casTargets'].unshift(aviation.translateIntoCASRequest(c.targetObj, MISSION_PRIORITY.VERY_HIGH, 1));
			} else {
				brigadeTargets['casTargets'].push(aviation.translateIntoCASRequest(c.targetObj, MISSION_PRIORITY.HIGH, 1));
			}			
		});

		primaryCASTargets.forEach(c => {
			if (outsideOfRadius(c.targetObj, this.AVIATION_PARAMETERS.CAS_SUPPORT_RADIUS)) {
				return;
			}
			const missionRequest = aviation.translateIntoCASRequest(c.targetObj, MISSION_PRIORITY.URGENT, 1); 
			brigadeTargets['casTargets'].unshift(missionRequest);
		});

		// ADA Targeting (Air Defense Artillery)
		// Intent: Concentrate fire on one target.
		const enemyAircraft = getCandidates(TARGETS['enemyAviation']);		
		enemyAircraft.forEach(c => {
			const obj = c.targetObj;
			if (outsideOfRadius(obj, parameters.EFFECTIVE_ADA_RADIUS)) return;
			if (!('isFlying' in obj)) return;
			if (obj.isFlying !== true) return;
			brigadeTargets["adaTargets"].push(obj);
		});		
		brigadeTargets["adaTargets"].sort((a,b) => a.health - b.health);			

		return brigadeTargets;
	}

	/**
	 * Terminates aviation missions which are TWO PRIORITY LEVELS below. e.g. If new URGENT task -> cancel HIGH missions.
	 * @param {worldState} state 
	 * @param {AviationParameters} parameters 
	 * @returns {number[]}
	 */
	#filterPriorityAirMissions(state, parameters) {

		const adaThreat = state.fields.adaThreat;
		const cellSize = state.grid.cellSize;
		/** @type {PositionInfo[]} */
		const GROUP_POSITIONS = [];
		this.BRIGADE_DESIGNATIONS.forEach(brigadeID => {
			GROUP_POSITIONS.push(state.brigades[brigadeID].location);
		})
		this.MP_PLATOON_DESIGNATIONS.forEach(platoonID => {
			const IS_MANNED_POST = state.mpPlatoons[platoonID].post !== null && state.g.groupSize(platoonID) > 0;
			if (IS_MANNED_POST) {
				GROUP_POSITIONS.push(state.mpPlatoons[platoonID].location);
			}
		});

		const OFFENSIVE_MISSION_TYPES = [MISSION_TYPE.CAS_STRIKE, MISSION_TYPE.AIR_RAID, MISSION_TYPE.DAS_STRIKE];
		const activeMissions = this.toc.getActiveAviationMissions(state).filter(m => OFFENSIVE_MISSION_TYPES.includes(m.missionType));
		
		const activeTargetIDs = [];		// Intent: Even if cancelled, I want this knowledge that this task was present so that it can be pre-emptively removed from the target candidate list.
		
		activeMissions.forEach(c => {
			activeTargetIDs.push(c.target.id);

			const currObj = getObject(c.target.type, c.target.player, c.target.id);
			if (currObj == null) 	return;

			if (parameters.prioritiseCasTargets && c.missionType !== MISSION_TYPE.CAS_STRIKE) {
				// debug(`removed DAS / RAID mission to make room for CAS`);
				c.missionStatus = MISSION_STATUS.ABORT;
				return;
			}

			let threatThreshold = (c.priority === MISSION_PRIORITY.URGENT) ? parameters.URGENT_THREAT_THRESHOLD : parameters.STANDARD_THREAT_THRESHOLD;
			if (parameters.SATURATION_RAID_ACTIVE) {
				threatThreshold  = parameters.SATURATION_THREAT_THRESHOLD;
			}

			const gx = Math.floor(currObj.x / cellSize); 
			const gy = Math.floor(currObj.y / cellSize);
			if (adaThreat[gx][gy] > threatThreshold) {
				// debug(`	removed ACTIVE: ${currObj.name} (${c.missionType}) @ grid (${currObj.x} ${currObj.y})`);
				c.missionStatus = MISSION_STATUS.ABORT;		
				return;
			}

			// Proximity check for CAS (brigades and manned MP posts)
			const nearPosition = (gameObj, groupPos) => {return distSq(gameObj.x, groupPos.x, gameObj.y, groupPos.y) <= parameters.CAS_SUPPORT_RADIUS ** 2};
			if (c.missionType === MISSION_TYPE.CAS_STRIKE) {
				if (!GROUP_POSITIONS.some(p => nearPosition(currObj, p))) {
					// deb(`aborted CAS_STRIKE: ${c.target.name}, too far away`);
					c.missionStatus = MISSION_STATUS.ABORT;					
					return;
				}
			}
		});

		return activeTargetIDs;
	}

	/**
	 * This function returns a list of prioritised Droid / Structure Objects (fresh data) which can be directly used in the `__tac` functions.
	 * @param {worldState} state 
	 * @param {AviationParameters} parameters
	 * @returns {AirStrikeMissionRequest[]}	
	 */
	#prioritiseAviationTargets(state, parameters) {

		const airRaidTargets = state.aviationTargets['raidTargets'];
		const industrialTargets = state.aviationTargets['productionTargets'];
		const adaTargets = state.aviationTargets['adaTargets'];
		adaTargets.forEach(t => {t.numAircraft = parameters.UNITS_FOR_ADA_STRIKE;});
		const indirectFireTargets = state.aviationTargets['indirectFireTargets'];
		const defensiveStructureTargets = state.aviationTargets['defensiveStructureTargets'];

		const adaThreat = state.fields.adaThreat;
		const cellSize = state.grid.cellSize;

		/** @type {AirStrikeMissionRequest[]} */
		const casTargets = [];
		this.BRIGADE_DESIGNATIONS.forEach(id => {
			casTargets.push(...state.brigades[id]['casStrikeRequests']);
		});
		this.MP_PLATOON_DESIGNATIONS.forEach(id => {
			casTargets.push(...state.mpPlatoons[id]['casStrikeRequests']);
		});
		casTargets.sort((a, b) => b.priority - a.priority);		// todo: prioritise based on brigade need (e.g. brigade weights); to be passed in 'parameters'
		
		const aviationTargets = [];
		let targetCandidates = [];

		const casPriorityTargets = [...casTargets, ...airRaidTargets];
		const raidPriorityTargets = [...airRaidTargets];

		if (parameters.prioritiseIndustrialTargets) {

			if (parameters.prioritiseCasTargets) {
				targetCandidates = [...casTargets, ...adaTargets, ...indirectFireTargets, ...defensiveStructureTargets, ...industrialTargets, ...airRaidTargets];
			} else {
				// Industrial strike
				if (parameters.SATURATION_RAID_ACTIVE) {
					targetCandidates = [...adaTargets, ...industrialTargets, ...indirectFireTargets, ...defensiveStructureTargets, ...casPriorityTargets];
				} else {
					targetCandidates = [...industrialTargets, ...indirectFireTargets, ...adaTargets, ...defensiveStructureTargets, ...casPriorityTargets];			
				}
			}

		} else if (parameters.prioritiseCasTargets) {
			targetCandidates = casPriorityTargets;
		} else if (parameters.prioritiseRaidTargets) {
			targetCandidates = raidPriorityTargets;
		} else {
			targetCandidates = casPriorityTargets;
		}
		targetCandidates = casTargets;		// NOTE: temporary - currently overrides all VTOL raiding, CAS only.

		if (targetCandidates.length === 0) {
			return aviationTargets;
		} 
		
		const activeTargetObjIDs = this.#filterPriorityAirMissions(state, parameters);
		
		// Remove already active missions from the target candidate pool
		let newAviationTargets = [], existingAviationTargets = [];

		targetCandidates.forEach(missionRequest => {

			let threatThreshold = (missionRequest.priority === MISSION_PRIORITY.URGENT) ? parameters.URGENT_THREAT_THRESHOLD : parameters.STANDARD_THREAT_THRESHOLD;
			if (parameters.SATURATION_RAID_ACTIVE) {
				threatThreshold  = parameters.SATURATION_THREAT_THRESHOLD;
			}

			const t = missionRequest.target;

			const obj = getObject(t.type, t.player, t.id);
			if (obj == null) {
				return;
			};
			
			const gx = Math.floor(obj.x / cellSize); 
			const gy = Math.floor(obj.y / cellSize);
			if (adaThreat[gx][gy] > threatThreshold) {
				// debug(`	removed CANDIDATE, adaThreat: ${c.name} @ grid (${c.x} ${c.y})`);
				return;
			}

			if (activeTargetObjIDs.includes(obj.id)) {
				existingAviationTargets.push(missionRequest);
			} else {
				newAviationTargets.push(missionRequest);
			}
		});

		aviationTargets.push(...newAviationTargets);
		const TOO_MANY_AIRCRAFT = newAviationTargets.length <= Math.floor(parameters.totalNumAircraft / 2);
		if (TOO_MANY_AIRCRAFT) {
			aviationTargets.push(...existingAviationTargets);
		}

		return aviationTargets;
	}

	/**
	 * @param {worldState} state 
	 */
	runAviationOperations(state) {
		const aviationTargets = this.#prioritiseAviationTargets(state, this.AVIATION_PARAMETERS);

		this.toc.assignAviationMissions(state, aviationTargets);	
	}

	/**
	 * Returns how many MPs FishBot has on duty, in the reserve and in every platoon: MPs away for repair are not counted, so they are replaced.
	 * @param {worldState} state
	 * @returns {number}
	 */
	#countMPs(state) {
		return [DIVISION.MP_RESERVE, ...MP_PLATOON_IDS].reduce((count, groupID) => count + state.g.groupSize(groupID), 0);
	}

	/**
	 * Ranks the oil sites worth defending, best first: `hardpointSites` for construction & `guardSites` for MPs.
	 * @param {worldState} state
	 * @returns {{defenceSites: {site: DefenceSiteObject}[], guardSites: {site: DefenceSiteObject}[]}}
	 */
	#rankOilSites(state) {
		const {BASE_GUARD_RANGES, REMOTE_POST_SECTORS} = this.MP_PARAMETERS;
		const SITE_RADIUS = this.CONSTRUCTION_PARAMETERS.BUILD_SITE_DANGER_RADIUS;
		const controlStability = state.fields.controlStability;
		const MAX_CONTROL = 5;
		const CONTESTED_OIL_WEIGHT = 2;		// contested oil is fortified ahead of quiet oil unless that is less than half as far
		const BUILT_DEFENCES = OBJ_FLAGS.DEFENSIVE_STRUCTURE | OBJ_FLAGS.IS_BUILT;

		// A guard reaches the richest remote oil on our side before the enemy's trucks, so it is posted first whoever holds it
		const remoteSite = this.#pickRemoteGuardSite(state, BASE_GUARD_RANGES.targetRadius, REMOTE_POST_SECTORS);

		const defenceSites = [];
		const guardSites = [];

		state.poi.oilSectors.forEach(sector => {
			const sites = sector.defenceSites;

			for (let i=0; i<sites.length; i++) {
				const site = sites[i];

				const IS_GUARDED_BY_BASE_GUARDS = distSq(site.x, baseLocation.x, site.y, baseLocation.y) <= BASE_GUARD_RANGES.targetRadius ** 2;
				if (IS_GUARDED_BY_BASE_GUARDS) continue;

				const gx = Math.floor(site.x / state.grid.cellSize);
				const gy = Math.floor(site.y / state.grid.cellSize);
				const IS_ENEMY_TERRITORY = controlStability[gx][gy] <= -MAX_CONTROL;
				const IS_HELD_BY_ME = site.derricks.some(d => d.isClaimed && d.playerID === me);
				if (IS_ENEMY_TERRITORY && !IS_HELD_BY_ME) continue;

				const nearby = state.grid.enumRangeLazy(site.x, site.y, SITE_RADIUS, true, true);
				const HAS_FRIENDLY_DEFENCE_NEARBY = nearby['friendlyStructures'].some(obj => ((obj.flags & BUILT_DEFENCES) === BUILT_DEFENCES && !(obj.flags & OBJ_FLAGS.ADA)));
				if (HAS_FRIENDLY_DEFENCE_NEARBY) continue;

				const IS_BURNING = site.derricks.some(member => tileIsBurning(member.x, member.y));
				const HAS_ENEMY_DERRICK_NEARBY = nearby['targetStructures'].some(obj => obj.flags & OBJ_FLAGS.RESOURCE_EXTRACTOR);
				const IS_CONTESTED = IS_BURNING || HAS_ENEMY_DERRICK_NEARBY;
				if (!IS_HELD_BY_ME && !IS_CONTESTED && !this.closestOilDefenceSites.has(site.id)) continue;		// conservative rule; don't defend something that doesn't need defending yet

				const IS_REMOTE_SITE = site === remoteSite;
				const travelPerOil = site.centre.pathStepsFromBase / site.derricks.length;
				const candidate = {
					'site': site,
					'travelPerOil': travelPerOil,
					'weightedTravel': IS_CONTESTED ? travelPerOil / CONTESTED_OIL_WEIGHT : travelPerOil,
					'guardPriority': IS_REMOTE_SITE ? GUARD_POST_PRIORITY.REMOTE : IS_HELD_BY_ME ? GUARD_POST_PRIORITY.HELD : IS_BURNING ? GUARD_POST_PRIORITY.BURNING : GUARD_POST_PRIORITY.UNCONTESTED,
				};
				defenceSites.push(candidate);

				const IS_LEFT_FOR_RAIDERS = HAS_ENEMY_DERRICK_NEARBY && !IS_HELD_BY_ME && !IS_REMOTE_SITE;
				if (!IS_LEFT_FOR_RAIDERS) {
					guardSites.push(candidate);
				}
			}
		});

		defenceSites.sort((p, q) => p.weightedTravel - q.weightedTravel || p.travelPerOil - q.travelPerOil);
		guardSites.sort((p, q) => p.guardPriority - q.guardPriority || p.travelPerOil - q.travelPerOil);

		return {'defenceSites': defenceSites, 'guardSites': guardSites};
	}

	/**
	 * Picks the remote guard post: of the furthest oil sectors on our side beyond the base guards' reach, the one with the most oil
	 * (the further on a tie), at its defence site covering the most derricks.
	 * @param {worldState} state
	 * @param {number} baseGuardRadius sectors this close to base are left to the base guards
	 * @param {number} sectorsConsidered how many of the furthest sectors on our side to choose from
	 * @returns {DefenceSiteObject | undefined}
	 */
	#pickRemoteGuardSite(state, baseGuardRadius, sectorsConsidered) {
		const candidates = [];
		state.poi.oilSectors.forEach(sector => {
			const biggestSite = sector.defenceSites[0];

			const IS_GUARDED_BY_BASE_GUARDS = distSq(biggestSite.x, baseLocation.x, biggestSite.y, baseLocation.y) <= baseGuardRadius ** 2;
			if (IS_GUARDED_BY_BASE_GUARDS || !this.closestOilDefenceSites.has(biggestSite.id)) return;

			candidates.push({'site': biggestSite, 'numOils': sector.numOils});
		});

		candidates.sort((p, q) => q.site.centre.pathStepsFromBase - p.site.centre.pathStepsFromBase);
		const furthest = candidates.slice(0, sectorsConsidered);
		return furthest.sort((p, q) => q.numOils - p.numOils)[0]?.site;
	}

	/**
	 * A platoon keeps its post while the post is still listed. A dropped post sends the platoon's MPs back to the reserve, and new posts go to the lowest-numbered free platoons.
	 * @param {worldState} state
	 * @param {DefenceSiteObject[]} posts
	 */
	#assignMPPosts(state, posts) {
		const existingPosts = this.MP_PLATOON_DESIGNATIONS.map(platoonID => state.mpPlatoons[platoonID].post);
		const newPosts = posts.filter(post => !existingPosts.includes(post));

		this.MP_PLATOON_DESIGNATIONS.forEach(platoonID => {
			const currentPost = state.mpPlatoons[platoonID].post;
			const KEEPS_ITS_POST = currentPost != null && posts.includes(currentPost);
			if (KEEPS_ITS_POST) return;

			this.toc.assignUnitsToBrigade(state, state.g.enumGroup(platoonID), platoonID, DIVISION.MP_RESERVE);
			this.toc.setMPPlatoonPost(state, platoonID, newPosts.shift() ?? null);
		});
	}

	/**
	 * Mans the top guard posts the MPs can hold while `MIN_MP_RESERVE` stay at base: each unmanned post takes the reserve MP closest to it.
	 * A platoon whose post falls beyond what the MPs can hold sends its MPs back to the reserve.
	 * @param {worldState} state
	 * @param {MPParameters} parameters
	 */
	#resupplyMPPlatoons(state, parameters) {
		const maxMannedPosts = Math.max(0, this.#countMPs(state) - parameters.MIN_MP_RESERVE);
		const openPosts = this.mpPosts.slice(0, maxMannedPosts);

		const unmannedPlatoons = [];
		this.MP_PLATOON_DESIGNATIONS.forEach(platoonID => {
			const currentPost = state.mpPlatoons[platoonID].post;
			const HOLDS_OPEN_POST = currentPost != null && openPosts.includes(currentPost);
			if (!HOLDS_OPEN_POST) {
				this.toc.assignUnitsToBrigade(state, state.g.enumGroup(platoonID), platoonID, DIVISION.MP_RESERVE);
				return;
			}
			if (state.g.groupSize(platoonID) === 0) unmannedPlatoons.push({'platoonID': platoonID, 'post': currentPost});
		});

		const reserve = state.g.enumGroup(DIVISION.MP_RESERVE);
		unmannedPlatoons.forEach(({platoonID, post}) => {
			reserve.sort((p, q) => distSq(p.x, post.x, p.y, post.y) - distSq(q.x, post.x, q.y, post.y));
			this.toc.assignUnitsToBrigade(state, reserve.splice(0, 1), DIVISION.MP_RESERVE, platoonID);
		});
	}

	/**
	 * Direct fire targeting & CAS support requests for MP platoons.
	 * @param {worldState} state
	 * @param {number} platoonID
	 * @param {MPRanges} ranges the correct search radii have been pre-selected here
	 * @param {MPParameters} parameters
	 * @returns {{directFireTarget: DroidObject | StructureObject | null, casTargets: AirStrikeMissionRequest[]}}
	 */
	#prioritiseMPTargets(state, platoonID, ranges, parameters) {
		const adaThreat = state.fields.adaThreat;
		const cellSize = state.grid.cellSize;
		const isReachable = state.mapData.isReachable;

		const {location: loc, nearbyTargets: TARGETS} = state.mpPlatoons[platoonID];
		const orderedTargetCategories = [TARGETS['enemyInfantry'], TARGETS['enemyIndirectFire'], TARGETS['enemyArmor'], TARGETS['enemyConstructor'], TARGETS['enemyDefenses'], TARGETS['enemyIndustrial']];
		const requiresAirSupport = [false, true, true, false, true, false];

		let directFireTarget = null;
		const casTargets = [];
		for (let i=0; i<orderedTargetCategories.length; i++) {
			for (const t of orderedTargetCategories[i]) {
				const obj = getObject(t.type, t.player, t.id);
				if (obj == null || distSq(obj.x, loc.x, obj.y, loc.y) > ranges.targetRadius ** 2) continue;

				if (directFireTarget == null && isReachable[obj.x][obj.y]) {
					directFireTarget = obj;
				}

				if (!requiresAirSupport[i]) continue;

				const gx = Math.floor(obj.x / cellSize), gy = Math.floor(obj.y / cellSize); 
				if (adaThreat[gx][gy] > 0) continue;

				casTargets.push(aviation.translateIntoCASRequest(obj, MISSION_PRIORITY.URGENT, parameters.MP_CAS_AIRCRAFT));
				if (casTargets.length >= parameters.MP_MAX_CAS_TARGETS) {
					return {'directFireTarget': directFireTarget, 'casTargets': casTargets};
				};
			};
		}
		return {'directFireTarget': directFireTarget, 'casTargets': casTargets};
	}

	/**
	 * Directs the military police: assigns the guard posts to platoons, then has every manned platoon, and the MP reserve at the base,
	 * attack its target or hold its ground.
	 * @param {worldState} state
	 */
	runMPOperations(state) {
		const parameters = this.MP_PARAMETERS;

		const POSTS_ARE_STALE = state.grid.lastUpdatedAt !== this.mpPostsUpdatedAt;
		if (POSTS_ARE_STALE) {
			this.mpPostsUpdatedAt = state.grid.lastUpdatedAt;
			this.mpPosts = intelligence.findGuardableOilSites(state, this.rankedGuardSites, parameters.MP_POST_FORTIFIED_RADIUS, this.MP_PLATOON_DESIGNATIONS.length);
			this.#assignMPPosts(state, this.mpPosts);
		}

		[...this.MP_PLATOON_DESIGNATIONS, DIVISION.MP_RESERVE].forEach(platoonID => {
			const units = state.g.enumGroup(platoonID);
			if (units.length === 0) {
				this.toc.setMPPlatoonCASStrikeRequests(state, platoonID, []);
				return;
			}
			const platoon = state.mpPlatoons[platoonID];
			const ranges = platoonID === DIVISION.MP_RESERVE ? parameters.BASE_GUARD_RANGES : parameters.MP_POST_RANGES;
			const mpTargets = this.#prioritiseMPTargets(state, platoonID, ranges, parameters);
			this.toc.setMPPlatoonCASStrikeRequests(state, platoonID, mpTargets['casTargets']);
			guardLocation(units, platoon.location.x, platoon.location.y, mpTargets['directFireTarget'], ranges.leashRadius, ranges.idleRadius);
		});
	}

	/**
	 * Plans the patrol along the edge of our side: the oil sites nearest the edge, each followed by the repair centre closest to it.
	 * @param {worldState} state
	 * @param {number[]} livingEnemyPlayerIDs
	 * @param {number} maxNumSites
	 * @returns {{x: number, y: number}[]}
	 */
	#planPatrolRoute(state, livingEnemyPlayerIDs, maxNumSites) {
		const repairCentres = state.playerInfo[me].repairFacilityFbObjects.filter(f => intelligence.isOnOurSide(state, livingEnemyPlayerIDs, f.x, f.y));
		const stepsFromEdge = derrick => Math.min(...livingEnemyPlayerIDs.map(playerID => derrick.pathStepsFromStarts[playerID])) - derrick.pathStepsFromBase;

		const frontier = [];
		state.poi.oilSectors.forEach(sector => sector.defenceSites.forEach(site => {
			if (this.closestOilDefenceSites.has(site.id)) {
				frontier.push({'site': site, 'stepsFromEdge': stepsFromEdge(site.centre)});
			}
		}));
		frontier.sort((p, q) => p.stepsFromEdge - q.stepsFromEdge);

		const route = [];
		frontier.slice(0, maxNumSites).forEach(({site}) => {
			route.push(site);
			repairCentres.sort((p, q) => distSq(p.x, site.x, p.y, site.y) - distSq(q.x, site.x, q.y, site.y));
			if (repairCentres.length > 0) route.push(repairCentres[0]);
		});
		return route;
	}

	/**
	 * Directs brigades to maneuver to and attack land targets, as well as directing aircraft to support land efforts.
	 * A leashed brigade only attacks targets on our side of the map. With none left it patrols the edge of our side.
	 * @param {worldState} state 
	 */
	runCombatOperations(state) {

		const READY_TO_ATTACK = groundForces.isReadyToAttack(state);
		if (!READY_TO_ATTACK) {
			return;
		}

		const livingEnemyPlayerIDs = state.enumLivingPlayers().filter(isEnemy);
		const isOnOurSide = (x, y) => intelligence.isOnOurSide(state, livingEnemyPlayerIDs, x, y);

		this.BRIGADE_DESIGNATIONS.forEach(brigadeID => {

			const brigadeLocation = state.brigades[brigadeID]['location'];

			const IS_LEASHED = !this.attackingBCTs.includes(brigadeID);
			const isWithinLeash = IS_LEASHED ? isOnOurSide : () => true;

			// const CLOSEST_ENEMY_BASE = intelligence.findClosestEnemyBase(state, brigadeLocation.x, brigadeLocation.y); 			

			const groundTargets = this.#prioritiseBrigadeTargets(state, brigadeID, this.GROUND_FORCE_PARAMETERS, isWithinLeash);

			this.toc.setBrigadeCASStrikeRequests(state, brigadeID, groundTargets['casTargets']);

			this.toc.setBrigadeDirectFireTargets(state, brigadeID, groundTargets['directFireTargetRefs']);

			const NO_TARGET_WITHIN_LEASH = IS_LEASHED && groundTargets['directFireTargets'].length === 0;
			if (this.#noTargetsAvailable(groundTargets) || NO_TARGET_WITHIN_LEASH) {
				const CLOSEST_TARGET = intelligence.findClosestTarget(state, brigadeLocation.x, brigadeLocation.y, isWithinLeash); 
				if (CLOSEST_TARGET == undefined) {
					const SHOULD_PATROL = IS_LEASHED && this.patrolRoute.length > 0;
					if (!SHOULD_PATROL) {
						holdGroupsNearBrigade(state, [brigadeID], brigadeID);
						return;
					}

					const numStopsReached = this.numPatrolStopsReached.get(brigadeID);
					const stop = this.patrolRoute[numStopsReached % this.patrolRoute.length];
					moveBrigadeToLocation(state, brigadeID, stop.x, stop.y);

					const REACHED_STOP = distSq(brigadeLocation.x, stop.x, brigadeLocation.y, stop.y) <= this.GROUND_FORCE_PARAMETERS.PATROL_STOP_RADIUS ** 2;
					if (REACHED_STOP) this.numPatrolStopsReached.set(brigadeID, numStopsReached + 1);
					return;
				} 
				moveBrigadeToLocation(state, brigadeID, CLOSEST_TARGET.x, CLOSEST_TARGET.y);
				return;
			}
			
			moveBrigadeToAttack(state, brigadeID, groundTargets);	
			// highlightTiles(brigadeLocation.x, brigadeLocation.y);
		});

		// Manage reserves: temporary: Move reserves to pre-emptively reinforce BCT0
		holdGroupsNearBrigade(state, RESERVE_CATEGORY_GROUP_IDS, DIVISION.FIRST_BCT);
	}

	/////////////////////////////////////////////////// G4: LOGISTICS ///////////////////////////////////////////////////
	/**
	 * This function aborts active construction missions where conditions at the build site have become too dangerous.
	 * @param {worldState} state
	 * @param {Array} activeRemoteMissions
	 * @returns {{abortedOilRegionIDs: (number | string)[], abortedDefenceRegionIDs: (number | string)[]}} the regionIDs aborted, split by task type
	 */
	#abortDangerousConstructionTasks(state, activeRemoteMissions) {
		const SITE_DANGER_RADIUS = this.CONSTRUCTION_PARAMETERS.BUILD_SITE_DANGER_RADIUS;

		/** @type {(number | string)[]} */
		const abortedOilRegionIDs = [];
		/** @type {(number | string)[]} */
		const abortedDefenceRegionIDs = [];

		// Trucks are not recalled for their own danger: finishing the job is worth more than the truck.
		// The same radius test as planning, so a mission is never planned and then aborted straight away.
		activeRemoteMissions.forEach(md => {
			const assignedTrucks = state.g.enumGroup(md.id);

			const SITE_IS_THREATENED = isThreatenedWithin(state, md.x, md.y, SITE_DANGER_RADIUS);
			const hasReachedSite = (truck) => distSq(truck.x, md.x, truck.y, md.y) <= SITE_DANGER_RADIUS ** 2;

			const NO_TRUCK_HAS_REACHED_SITE = !assignedTrucks.some(hasReachedSite);
			if (SITE_IS_THREATENED && NO_TRUCK_HAS_REACHED_SITE) {
				// debug(`aborted (${md.id}) @ (${md.x}, ${md.y}); high threat`);
				md.missionStatus = MISSION_STATUS.ABORT;

				if (md.missionType === MISSION_TYPE.CONSTRUCT_OIL_CLUSTER) {
					abortedOilRegionIDs.push(md.regionID);
				} else if (md.missionType === MISSION_TYPE.CONSTRUCT_NEARBY_DEFENCE) {
					abortedDefenceRegionIDs.push(md.regionID);
				}
			}
		});

		return {abortedOilRegionIDs: abortedOilRegionIDs, abortedDefenceRegionIDs: abortedDefenceRegionIDs};
	}

	/**
	 * Organises the construction of structures, e.g. base building, oil capture (derricks & oil-defences) & repair facilities.
	 * @param {worldState} state 
	 */
	runConstructionLogistics(state) {

		const activeOilCapTaskIDs = [];
		const activeBaseBuildTasks = []; 
		const activeDefenceBuildTaskIDs = [];
		const activeRepairCenterBuildTaskIDs = [];
		const activeRemoteMissions = [];

		this.toc.getActiveConstructionMissions(state).forEach(missionData => {
			switch(missionData.missionType) {
				case MISSION_TYPE.CONSTRUCT_OIL_CLUSTER:
					activeOilCapTaskIDs.push(missionData.regionID);	
					activeRemoteMissions.push(missionData);	
					break;
				case MISSION_TYPE.CONSTRUCT_BASE_STRUCTURE:
				case MISSION_TYPE.CONSTRUCT_SINGLE_MODULE:
					activeBaseBuildTasks.push(missionData);	
					break;
				case MISSION_TYPE.CONSTRUCT_NEARBY_DEFENCE:
					activeDefenceBuildTaskIDs.push(missionData.regionID);	
					activeRemoteMissions.push(missionData);
					break;
				case MISSION_TYPE.CONSTRUCT_REPAIR_CENTER:
				case MISSION_TYPE.DEMOLISH_REPAIR_CENTER:
					activeRepairCenterBuildTaskIDs.push(missionData.regionID);		// should follow different cancellation logic
					break;
				default:
					// Ignore missions like default mission "HELP_CONSTRUCT"
			}
		});
		
		const abortedRegions = this.#abortDangerousConstructionTasks(state, activeRemoteMissions);

		// Command then terminates, if there are no available trucks this tick (avoids expensive planning tasks)
		const trucksUnavailable = (state.g.enumGroup(ENGINEERING.ENGINEERING_RESERVE).length === 0) && 
								  (state.g.enumGroup(ENGINEERING.BASE_BUILDER).length === 0);

		// `state.fields` / `state.grid` is updated slowly by intel (nominally once every 5 seconds). 
		// To avoid redundant work, construction should be planned only once per intel update.
		const WORLD_UNCHANGED_SINCE_LAST_PLAN = (state.grid.lastUpdatedAt === state.constructionPlannedAt);
		const SHOULD_PLAN_REMOTE_CONSTRUCTION = !trucksUnavailable && !WORLD_UNCHANGED_SINCE_LAST_PLAN;

		this.toc.updateConstructionPlanningRecord(state, abortedRegions, SHOULD_PLAN_REMOTE_CONSTRUCTION, this.CONSTRUCTION_PARAMETERS.ABORTED_REGION_COOLDOWN_MS);

		if (trucksUnavailable) {
			return;
		}

		const approvedConstructionTasks = [];

		// BASE BUILD
		const baseBuildDeficit = this.CONSTRUCTION_PARAMETERS.MAX_PARALLEL_BASE_BUILD_TASKS - activeBaseBuildTasks.length;
		if (baseBuildDeficit > 0) {
			const requestedBaseBuildTasks = engineering.requestBaseConstruction(state, this.CONSTRUCTION_PARAMETERS);
			approvedConstructionTasks.push(...requestedBaseBuildTasks.slice(0, baseBuildDeficit));
		}

		if (!SHOULD_PLAN_REMOTE_CONSTRUCTION) {
			this.toc.assignConstructionTasks(state, approvedConstructionTasks);
			return;
		}

		const SITE_DANGER_RADIUS = this.CONSTRUCTION_PARAMETERS.BUILD_SITE_DANGER_RADIUS;

		// OIL CAP
		const oilCapDeficit = this.CONSTRUCTION_PARAMETERS.MAX_PARALLEL_OIL_CAP_TASKS - activeOilCapTaskIDs.length;
		if (oilCapDeficit > 0) {
			const excludedRegionIDs = [...activeOilCapTaskIDs, ...state.abortedOilRegions.keys()];
			const openClusters = intelligence.findCapturableOilClusters(state, excludedRegionIDs, SITE_DANGER_RADIUS, oilCapDeficit);
			approvedConstructionTasks.push(...engineering.generateOilCaptureOrders(openClusters, SITE_DANGER_RADIUS));
		}
	
		// DERRICK DEFENCES
		const fortificationDeficit = this.CONSTRUCTION_PARAMETERS.MAX_PARALLEL_DEFENCE_BUILD_TASKS - activeDefenceBuildTaskIDs.length;
		if (fortificationDeficit > 0) {
			const excludedSiteIDs = [...activeDefenceBuildTaskIDs, ...state.abortedDefenceRegions.keys()];
			const openSites = intelligence.findVulnerableOilSites(state, this.rankedHardpointSites, excludedSiteIDs, SITE_DANGER_RADIUS, fortificationDeficit);
			approvedConstructionTasks.push(...engineering.generateOilDefenceConstructionOrders(openSites, SITE_DANGER_RADIUS));
		}

		// LOCAL REPAIR CENTERS
		const repairCenterEmptyTaskSlots = this.CONSTRUCTION_PARAMETERS.MAX_PARALLEL_REPAIR_CENTER_BUILD_TASKS - activeRepairCenterBuildTaskIDs.length;
		if (repairCenterEmptyTaskSlots > 0) {

			const myRepairFacilities = state.playerInfo[me]["repairFacilityFbObjects"];
			const DEMOLITION_REQUIRED = myRepairFacilities.length >= state.getMaxStructureCount("Repair Facility");

			const GROUP_POSITIONS = [];
			this.BRIGADE_DESIGNATIONS.forEach(brigadeID => {
				GROUP_POSITIONS.push(state.brigades[brigadeID]['location']);
			});

			const options = engineering.generateRemoteServiceCenterConstructionOptions(state, myRepairFacilities, GROUP_POSITIONS, DEMOLITION_REQUIRED);
			const newFacilityLocations = options["newFacilityLocations"];
			const demolitionLocations = options["demolitionLocations"];

			const NEW_FACILITY_REQUESTED = newFacilityLocations.length !== 0;

			if (NEW_FACILITY_REQUESTED) {
				if (!DEMOLITION_REQUIRED) {
					const approvedRepairCenterConstructionTasks = newFacilityLocations.slice(0, repairCenterEmptyTaskSlots);
					approvedConstructionTasks.push(...approvedRepairCenterConstructionTasks);
				} else {
					const approvedDemolitionTasks = demolitionLocations.slice(0, 1);
					// debug(`Demolition approved @ ${approvedDemolitionTasks[0].payload.x} ${approvedDemolitionTasks[0].payload.y}`);
					approvedConstructionTasks.push(...approvedDemolitionTasks);
				}
			}
		}

		this.toc.assignConstructionTasks(state, approvedConstructionTasks);
	}

	/**
	 * This function returns repaired droids to the reserves, and repaired MPs to the MP reserve.
	 * @param {worldState} state 
	 */
	#recoverRepairedUnits(state) {
		const isRepaired = droid => droid.health >= 95;
		const repairedUnits = state.g.enumGroup(DIVISION.RETURNING_FOR_REPAIR);
		repairedUnits.forEach(droid => {
			if (isRepaired(droid)) {
				this.toc.resetDroidGroup(state, droid, DIVISION.RETURNING_FOR_REPAIR); 	
			}
		});

		const repairedMPs = state.g.enumGroup(DIVISION.MP_RETURNING_FOR_REPAIR).filter(isRepaired);
		this.toc.assignUnitsToBrigade(state, repairedMPs, DIVISION.MP_RETURNING_FOR_REPAIR, DIVISION.MP_RESERVE);
	}

	/**
	 * Sends damaged MPs for repair: posted MPs below `platoonThreshold`, reserve MPs below `reserveThreshold`.
	 * @param {worldState} state
	 * @param {number} platoonThreshold
	 * @param {number} reserveThreshold
	 */
	#sendDamagedMPsForRepair(state, platoonThreshold, reserveThreshold) {
		const sendForRepair = (groupID, threshold) => {
			const damagedMPs = state.g.enumGroup(groupID).filter(mp => mp.health < threshold);
			this.toc.assignUnitsToBrigade(state, damagedMPs, groupID, DIVISION.MP_RETURNING_FOR_REPAIR);
		};
		this.MP_PLATOON_DESIGNATIONS.forEach(platoonID => sendForRepair(platoonID, platoonThreshold));
		sendForRepair(DIVISION.MP_RESERVE, reserveThreshold);
	}

	/**
	 * Returns how many healthy combat units a BCT has (anti-air, sensor & repair units are not counted).
	 * @param {worldState} state
	 * @param {number} brigadeID
	 * @returns {number}
	 */
	#getBctCombatUnitCount(state, brigadeID) {
		const EXCLUDED_CATEGORIES = [DIVISION.AIR_DEFENCE_RESERVE, DIVISION.SENSOR_RESERVE, DIVISION.MAINTENANCE_RESERVE];

		let unitCount = 0;
		for (const [category, btnComposition] of state.brigades[brigadeID]["composition"]) {
			if (!EXCLUDED_CATEGORIES.includes(category)) {
				unitCount += btnComposition["count"];
			}
		}
		return unitCount;
	}

	/**
	 * Returns whether a brigade (or the reserve) has all its tanks. Mortars & infantry may lag behind without holding up a split.
	 * @param {worldState} state
	 * @param {number} brigadeID
	 * @returns {boolean}
	 */
	#isCavalryFullyManned(state, brigadeID) {
		const brigadeComposition = state.brigades[brigadeID]["composition"];
		return [DIVISION.HEAVY_CAV_RESERVE, DIVISION.LIGHT_CAV_RESERVE].every(category => brigadeComposition.get(category)["deficit"] <= 0);
	}

	/**
	 * Returns whether a BCT has many enemies nearby which can shoot back, for its own size.
	 * @param {worldState} state
	 * @param {number} brigadeID
	 * @returns {boolean}
	 */
	#isExpectingHeavyCombat(state, brigadeID) {
		const nearbyTargets = state.brigades[brigadeID]['nearbyTargets'];
		const threatCount = ['enemyArmor', 'enemyInfantry', 'enemyIndirectFire', 'enemyDefenses'].reduce((count, targetClass) => count + nearbyTargets[targetClass].length, 0);
		return threatCount > this.#getBctCombatUnitCount(state, brigadeID) * this.FORCE_STRUCTURE_PARAMETERS.MAX_THREAT_RATIO;
	}

	/**
	 * Returns whether a BCT is losing units faster than the reserve replaces them.
	 * @param {worldState} state
	 * @param {number} brigadeID
	 * @returns {boolean}
	 */
	#isTakingUnreplacedLosses(state, brigadeID) {
		const brigade = state.brigades[brigadeID];
		return brigade['strength'] - brigade['directFireCount'] > this.FORCE_STRUCTURE_PARAMETERS.MAX_UNREPLACED_LOSSES;
	}

	/**
	 * Returns whether the division can afford another BCT: every BCT and the reserve have all their tanks, and no BCT is in trouble.
	 * @param {worldState} state
	 * @returns {boolean}
	 */
	#isReadyToSplit(state) {
		const AT_BRIGADE_CEILING = this.BRIGADE_DESIGNATIONS.length >= this.MAX_BRIGADES;
		const FORCE_IS_SUFFICIENT = [...this.BRIGADE_DESIGNATIONS, DIVISION.BCT_RESERVE].every(id => this.#isCavalryFullyManned(state, id));
		const RESERVE_IS_NEEDED = this.BRIGADE_DESIGNATIONS.some(id => this.#isExpectingHeavyCombat(state, id) || this.#isTakingUnreplacedLosses(state, id));
		return !AT_BRIGADE_CEILING && FORCE_IS_SUFFICIENT && !RESERVE_IS_NEEDED;
	}

	/**
	 * Returns the under-strength BCTs to fold back into the reserve. One is tolerated, so the first BCT is never folded.
	 * @param {worldState} state
	 * @returns {number[]}
	 */
	#findBCTsToRecombine(state) {
		const MIN_COMBAT_UNITS = this.PRODUCTION_RESUPPLY_PARAMETERS.TOTAL_UNITS_PER_BRIGADE / 2;
		const weakBCTs = this.BRIGADE_DESIGNATIONS.filter(id => this.#getBctCombatUnitCount(state, id) <= MIN_COMBAT_UNITS);
		return weakBCTs.slice(1);
	}

	/**
	 * Returns the BCTs strong enough to attack: a BCT attacks from `ATTACK_AT_STRENGTH` until it is down to `DEFEND_AT_STRENGTH`.
	 * @param {worldState} state
	 * @returns {number[]}
	 */
	#findAttackingBCTs(state) {
		const {ATTACK_AT_STRENGTH, DEFEND_AT_STRENGTH} = this.FORCE_STRUCTURE_PARAMETERS;
		const {BRIGADE_COMPOSITION, TOTAL_UNITS_PER_BRIGADE} = this.PRODUCTION_RESUPPLY_PARAMETERS;
		const MAX_COMBAT_UNITS = TOTAL_UNITS_PER_BRIGADE - BRIGADE_COMPOSITION['MAX_ADA'] - BRIGADE_COMPOSITION['MAX_SENSOR'] - BRIGADE_COMPOSITION['MAX_REPAIR'];

		return this.BRIGADE_DESIGNATIONS.filter(id => {
			const strength = this.#getBctCombatUnitCount(state, id) / MAX_COMBAT_UNITS;
			const WAS_ATTACKING = this.attackingBCTs.includes(id);
			return WAS_ATTACKING ? strength > DEFEND_AT_STRENGTH : strength >= ATTACK_AT_STRENGTH;
		});
	}

	/**
	 * This function:
	 * - returns repaired units to active duty 
	 * - splits the division into another BCT, or recombines depleted BCTs
	 * - assigns reserve units to active brigade combat teams
	 * - assigns damaged units for repair
	 * - decides which brigades are strong enough to attack
	 * @param {worldState} state 
	 * @returns {void}
	 */
	runResupplyLogistics(state) {

		// Return repaired units back into the reserve force
		this.#recoverRepairedUnits(state);		

		const REPAIR_FACILITY_AVAILABLE = state.playerInfo[me]["repairFacilityFbObjects"].length > 0;		// this has the potential to be stale, but it is not critical that it is up-to-date
		const {VEHICLE_REPAIR_THRESHOLD, DEFENDING_REPAIR_THRESHOLD, CYBORG_REPAIR_THRESHOLD} = this.PRODUCTION_RESUPPLY_PARAMETERS;

		const updateSupplyStatus = brigadeID => {
			const SHOULD_REPAIR_EARLY = REPAIR_FACILITY_AVAILABLE && !this.attackingBCTs.includes(brigadeID);
			this.toc.updateBrigadeSupplyStatus(state, brigadeID, this.PRODUCTION_RESUPPLY_PARAMETERS, SHOULD_REPAIR_EARLY ? DEFENDING_REPAIR_THRESHOLD : VEHICLE_REPAIR_THRESHOLD);
		};

		// Update brigade supply status
		this.BRIGADE_DESIGNATIONS.forEach(updateSupplyStatus);

		// Get reserve force units
		/** @type {Map<number, DroidObject[]>} */
		const reserveUnits = new Map();
		RESERVE_CATEGORY_GROUP_IDS.forEach(id => {reserveUnits.set(id, state.g.enumGroup(id))});

		if (REPAIR_FACILITY_AVAILABLE) {
			// In case reserve units are damaged, send these back for repair (reserves should only be engaged in light combat). 
			const unitsToBeRepaired = [];
			for (const [category, unitList] of reserveUnits) {
				if (unitList.length === 0) {
					continue;
				}

				unitsToBeRepaired.length = 0;	// reset the list
				unitList.forEach(droid => {
					if (droid.health < DEFENDING_REPAIR_THRESHOLD) {
						unitsToBeRepaired.push(droid);
					}
				});
				
				this.toc.assignUnitsToBrigade(state, unitsToBeRepaired, category, DIVISION.RETURNING_FOR_REPAIR);
			}

			this.#sendDamagedMPsForRepair(state, CYBORG_REPAIR_THRESHOLD, DEFENDING_REPAIR_THRESHOLD);

			// Units sent for repair have left their category group, but the lists read above still hold them.
			// Re-read, so that resupply cannot hand a repair-bound unit straight back to a BCT.
			RESERVE_CATEGORY_GROUP_IDS.forEach(id => {reserveUnits.set(id, state.g.enumGroup(id))});
		}

		// Count the reserve only once its damaged units have been sent away, so that a split sees the units resupply can hand out
		updateSupplyStatus(DIVISION.BCT_RESERVE);

		// Recombine: the units of a folded BCT rejoin the reserve once repaired
		const foldedBCTs = this.#findBCTsToRecombine(state);
		foldedBCTs.forEach(id => this.toc.assignUnitsToBrigade(state, state.g.enumGroup(id), id, DIVISION.RETURNING_FOR_REPAIR));
		this.BRIGADE_DESIGNATIONS = this.BRIGADE_DESIGNATIONS.filter(id => !foldedBCTs.includes(id));

		// Split: a new BCT starts empty and takes a whole brigade out of the reserve below
		if (!this.#isReadyToSplit(state)) this.lastNotReadyToSplitAt = gameTime;
		const SHOULD_SPLIT = gameTime - this.lastNotReadyToSplitAt >= this.FORCE_STRUCTURE_PARAMETERS.SPLIT_DWELL_MS;
		if (SHOULD_SPLIT) {
			const newBrigadeID = BRIGADE_IDS.find(id => !this.BRIGADE_DESIGNATIONS.includes(id));
			this.BRIGADE_DESIGNATIONS.push(newBrigadeID);
			updateSupplyStatus(newBrigadeID);
			this.lastNotReadyToSplitAt = gameTime;
		}

		// Reinforce & replace damaged units for existing brigades
		for (const brigadeID of this.BRIGADE_DESIGNATIONS) {
			const brigadeComposition = state.brigades[brigadeID]["composition"];

			// By battalion,
			// 	 1. assign units to reach base / core strength, 
			//   2. then return any damaged units for repair, sending reinforcements if available
			for (const [category, btnComposition] of brigadeComposition) {

				const deficit = btnComposition['deficit'];
				const battalionReserve = reserveUnits.get(category);
				if (battalionReserve == null) {
					warn(`Tried to get reserve units from non-existent category "${category}". Skipping.`);
					continue;
				}

				const reinforcements = battalionReserve.splice(0, deficit);
				this.toc.assignUnitsToBrigade(state, reinforcements, category, brigadeID);

				if (REPAIR_FACILITY_AVAILABLE) {
					const damagedUnitCount = btnComposition['damagedUnitList'].length;
					const replacements = battalionReserve.splice(0, damagedUnitCount);
					this.toc.assignUnitsToBrigade(state, replacements, category, brigadeID);
					this.toc.assignUnitsToBrigade(state, btnComposition['damagedUnitList'], brigadeID, DIVISION.RETURNING_FOR_REPAIR);
				}
			}
		}

		// Count after the hand-out (and after damaged units are sent away), so that production sees what each brigade now holds.
		[...this.BRIGADE_DESIGNATIONS, DIVISION.BCT_RESERVE].forEach(updateSupplyStatus);

		this.attackingBCTs = this.#findAttackingBCTs(state);

		this.#resupplyMPPlatoons(state, this.MP_PARAMETERS);
	}

	/**
	 * Organises the production of land vehicles, cyborgs & VTOLs.
	 * @param {worldState} state 
	 * @returns {void}
	 */
	runProductionLogistics(state) {

		const activeProductionJobs = state.activeProductionJobs;

		// Check factories for idle
		const factories = state.playerInfo[me]["normalFactoryFbObjects"];
		const cyborgFactories = state.playerInfo[me]["cyborgFactoryFbObjects"];
		const vtolFactories = state.playerInfo[me]["vtolFactoryFbObjects"];

		const idleFactories = getIdleStructureObjects(factories);
		const idleCyborgFactories = getIdleStructureObjects(cyborgFactories);
		const idleVtolFactories = getIdleStructureObjects(vtolFactories);

		const NO_IDLE_FACTORIES = idleFactories.length === 0 && idleCyborgFactories.length === 0 && idleVtolFactories.length === 0
		if (NO_IDLE_FACTORIES) {
			// Cleanup of the activeProductionJobs list, e.g. if a factory is destroyed mid-way through a job.
			const factoryIdList = [];
			factories.forEach(f => factoryIdList.push(f.id));
			cyborgFactories.forEach(f => factoryIdList.push(f.id));
			vtolFactories.forEach(f => factoryIdList.push(f.id));

			activeProductionJobs.forEach(j => {
				const FACTORY_ID = j['factory'].id;
				if (!factoryIdList.includes(FACTORY_ID)) {
					warn(`Removed ProductionJob "${FACTORY_ID} | ${j['type']}" as Factory "${FACTORY_ID}" was not found.`);
					this.toc.removeFromActiveProductionJobs(state, j['factory'], j['type']);
				}
			});
			return;
		}

		// Hands out and counts units finished since the last resupply, so that a factory does not re-order the unit it just built.
		this.runResupplyLogistics(state);

		// Extract parameters
		
		const MAX_TRUCKS_THIS_TICK = this.PRODUCTION_RESUPPLY_PARAMETERS.MAX_TRUCKS_THIS_TICK;
		const SHOULD_PRODUCE_TRUCK_VEHICLES = this.PRODUCTION_RESUPPLY_PARAMETERS.SHOULD_PRODUCE_TRUCK_VEHICLES;
		const SHOULD_PRODUCE_TRUCK_CYBORGS = this.PRODUCTION_RESUPPLY_PARAMETERS.SHOULD_PRODUCE_TRUCK_CYBORGS;
		const SHOULD_PRODUCE_MP = this.PRODUCTION_RESUPPLY_PARAMETERS.SHOULD_PRODUCE_MP;
		const MP_UNIT_SOFT_LIMIT = this.PRODUCTION_RESUPPLY_PARAMETERS.MP_UNIT_SOFT_LIMIT;
		
		const CAN_DESIGN_UNITS = this.PRODUCTION_RESUPPLY_PARAMETERS.CAN_DESIGN_UNITS;
		
		const SHOULD_PRODUCE_LAND_VEHICLES = this.PRODUCTION_RESUPPLY_PARAMETERS.SHOULD_PRODUCE_LAND_VEHICLES;
		const SHOULD_PRODUCE_INFANTRY = this.PRODUCTION_RESUPPLY_PARAMETERS.SHOULD_PRODUCE_INFANTRY;
		const SHOULD_PRODUCE_VTOLS = this.PRODUCTION_RESUPPLY_PARAMETERS.SHOULD_PRODUCE_VTOLS;

		const landUnitQueue = [];

		// Decide on which category of land combat vehicle to produce (basic greedy algorithm)
		const brigadeIDs = [...this.BRIGADE_DESIGNATIONS, DIVISION.BCT_RESERVE];

		if (SHOULD_PRODUCE_LAND_VEHICLES && idleFactories.length > 0) {
			const productionRequests = [];

			brigadeIDs.forEach((brigadeID, idx) => {
				const brigadeComposition = state.brigades[brigadeID]["composition"];
				const weightedRequests = supply.prioritiseLandVehicleCategory(brigadeComposition, this.PRODUCTION_RESUPPLY_PARAMETERS);

				let brigadeWeight = this.PRODUCTION_RESUPPLY_PARAMETERS.BRIGADE_WEIGHTS.get(brigadeID);
				if (brigadeWeight == null) {
					warn(`brigadeWeight for "${brigadeID}" returned null (missing). Defaulting to 1.0`);
					brigadeWeight = 1.0;
				}

				weightedRequests.forEach(request => request["score"] *= brigadeWeight);
				productionRequests.push(...weightedRequests);
			});

			productionRequests.sort((a, b) => b.score - a.score);

			// Remove active jobs
			const removedRequests = [];
			activeProductionJobs.forEach(job => {
				for (let i=0; i<productionRequests.length; i++) {
					if (job.type !== productionRequests[i].type) {
						continue;
					}
					removedRequests.push(...productionRequests.splice(i, 1));
					break;
				}
			});

			for (let i=0; i<productionRequests.length; i++) {
				landUnitQueue.push(productionRequests[i].type);
			}

			if (false) {
				let deletedEntries = "";
				removedRequests.forEach(r => deletedEntries += `${r.type},`)
				deb(`Cleaned Production Requests (removed ${deletedEntries})`); 
				productionRequests.forEach(r => debug(`\t-${r.type} | ${r.score}`));
				deb(`producing: ${landUnitQueue[0]}`);
			}
		}

		// Run production
		let trucksInProduction = activeProductionJobs.filter(job => job.type === ENGINEERING.ENGINEERING_RESERVE || job.type === ENGINEERING.BASE_BUILDER).length;
		let mpsQueued = this.#countMPs(state) + activeProductionJobs.filter(job => job.type === DIVISION.MP_RESERVE).length;
		const DEBUG_PRODUCTION = false;

		// Note: for now, we will directly call the tactical level functions
		for (let i=0; i<idleCyborgFactories.length; i++) {
			const f = idleCyborgFactories[i];

			if (!this.hasOrderedBaseBuilderEngineer && produceCombatEngineer(f)) {
				if (DEBUG_PRODUCTION) deb(`produced base builder Combat Engineer`);
				this.toc.addToActiveProductionJobs(state, {'factory': f, 'type': ENGINEERING.BASE_BUILDER});
				this.hasOrderedBaseBuilderEngineer = true;
				trucksInProduction += 1;
				continue;
			}

			if (SHOULD_PRODUCE_TRUCK_CYBORGS && trucksInProduction < MAX_TRUCKS_THIS_TICK) {
				if (DEBUG_PRODUCTION) deb(`produced Combat Engineer`);
				const productionStarted = produceCombatEngineer(f);
				if (productionStarted) {
					this.toc.addToActiveProductionJobs(state, {'factory': f, 'type': ENGINEERING.ENGINEERING_RESERVE});
					trucksInProduction += 1;
				}
				continue;
			}

			// Falls through to infantry if the guard unit cannot be built, so the guard never idles the factory.
			if (SHOULD_PRODUCE_MP && mpsQueued < MP_UNIT_SOFT_LIMIT && produceMP(f)) {
				if (DEBUG_PRODUCTION) deb(`produced MP`);
				this.toc.addToActiveProductionJobs(state, {'factory': f, 'type': DIVISION.MP_RESERVE});
				mpsQueued += 1;
				continue;
			}

			if (SHOULD_PRODUCE_INFANTRY) {
				if (DEBUG_PRODUCTION) debug(`	${gameTime}: produced Infantry`);
				const productionStarted = produceInfantry(f);
				if (productionStarted) {
					this.toc.addToActiveProductionJobs(state, {'factory': f, 'type': DIVISION.INFANTRY_RESERVE});
				}
			}
		}

		for (let i=0; i<idleVtolFactories.length; i++) {
			const factory = idleVtolFactories[i];

			if (SHOULD_PRODUCE_VTOLS) {
				if (DEBUG_PRODUCTION) debug(`	${gameTime}: produced VTOL`);
				const productionStarted = produceCannonDrone(factory);
				if (productionStarted) {
					this.toc.addToActiveProductionJobs(state, {'factory': factory, 'type': DIVISION.AIR_RESERVE});
				}
			} else {
				break;
			}
		}

		for (let i=0; i<idleFactories.length; i++) {
			const factory = idleFactories[i];

			if (SHOULD_PRODUCE_TRUCK_VEHICLES && trucksInProduction < MAX_TRUCKS_THIS_TICK) {
				if (DEBUG_PRODUCTION) debug(`	${gameTime}: produced Truck`);
				// Note: CAN_DESIGN_UNITS prevents FishBot from producing any other trucks other than `Truck Viper Wheels` until the command center is built
				const productionStarted = produceTruck(factory, CAN_DESIGN_UNITS);
				if (productionStarted) {
					this.toc.addToActiveProductionJobs(state, {'factory': factory, 'type': ENGINEERING.ENGINEERING_RESERVE});
					trucksInProduction += 1;
				}		
				continue;
			}

			if (SHOULD_PRODUCE_LAND_VEHICLES && landUnitQueue.length > 0) {
				if (DEBUG_PRODUCTION) debug(`	${gameTime}: produced Land Vehicle Template`);
				const productionStarted = produceLandUnitCategory(landUnitQueue[0], factory);
				if (productionStarted) {
					const landUnitCategory = landUnitQueue.shift();
					this.toc.addToActiveProductionJobs(state, {'factory': factory, 'type': landUnitCategory});

					/*
					// temporary: numbered like `python_helper_scripts / production_scheduling.py`, to compare against its prediction
					this.landUnitsOrdered = (this.landUnitsOrdered ?? 0) + 1;
					deb(`${this.landUnitsOrdered}. ${landUnitCategory}: ${Object.keys(DIVISION).find(k => DIVISION[k] === landUnitCategory)}`);
					*/
					
				}
				continue;
			} else {
				break;
			}
		}

	}

	/**
	 * Organises research, using the provided research path. A lab is left idle rather than given an off-list topic.
	 * @param {worldState} state 
	 */
	runResearchLogistics(state) {
		const myLabs = state.playerInfo[me]["researchFacilityFbObjects"].sort((a, b) => a.id - b.id);		// oldest first, as in `researchPrioritiesByLab`
		const idleLabs = getIdleStructureObjects(myLabs);
		const BUSY_LAB_COUNT = myLabs.filter(lab => lab.flags & OBJ_FLAGS.IS_BUILT).length - idleLabs.length;
		const LABS_TO_START = Math.min(idleLabs.length, this.CONSTRUCTION_PARAMETERS.DYNAMIC_RESEARCH_LAB_CAP - BUSY_LAB_COUNT);
		if (LABS_TO_START <= 0) {
			return;
		}

		let numLabsStarted = 0;
		for (let i=0; i<idleLabs.length && numLabsStarted<LABS_TO_START; i++) {
			const lab = idleLabs[i];
			const labIndex = myLabs.findIndex(myLab => myLab.id === lab.id);
			const { highPriority, regularPriority } = rnd.proposeResearch(this.RESEARCH_PARAMETERS, labIndex);

			const startedTopic = highPriority.find(topic => pursueResearch(lab, topic.id));		// tries the next topic if an ally has this one (shared-research mode)
			if (startedTopic != undefined) {
				numLabsStarted++;
				this.pausedLabIDs.delete(lab.id);
				deb(`lab ${labIndex + 1}: ${startedTopic.name}`);
				continue;
			}

			if (regularPriority.length > 0 && !this.pausedLabIDs.has(lab.id)) {
				this.pausedLabIDs.add(lab.id);
				deb(`lab ${labIndex + 1}: paused, only off-list research is available (e.g. ${regularPriority[0].name})`);
			}
		}
	}

	/**
	 * Executes all bot actions which use the mission manager system (e.g. aviation, construction).
	 * @param {worldState} state 
	 */
	runMissionManager(state) {
		clearAllTileHighlights();
		this.toc.manageMissions(state);
	}
}