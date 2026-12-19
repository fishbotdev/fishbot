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
		this.hasReachedTruckCapOnce = false;		// once true, trucks are replenished one at a time, and only while the army can spare them
		this.hasFilledBaseGuardOnce = false;		// once true, base guards are replaced only while the army can spare them
		this.hasOrderedBaseBuilderEngineer = false;	// one early Combat Engineer joins the base builders, so residual starting trucks can take oil

		// Intelligence parameters
		this.TARGET_SEARCH_RADIUS = 25;				// how many tiles away from the brigadeLocation to look for enemies (impacts computational performance)

		// Ground targeting
		this.BRIGADE_DESIGNATIONS = [DIVISION.FIRST_BCT];	// the BCTs in the field

		// Total ground force budget, counted in brigades' worth of units (BCT + reserve).
		this.FORCE_BUDGET_BRIGADES = 2;
		this.BASE_GUARD_SIZE = 4;					// units held at base, outside the force budget
		this.guardAirSupportRequests = [];			// CAS strikes called in by posted guards this tick
		this.guardPosts = [];						// the top unprotected oil defence sites, refreshed once per intel update
		this.guardPostsUpdatedAt = -1;
		this.postedGuardIDs = new Map();			// post id -> the guard holding it, kept while both remain
		this.guardAirSupportLogged = new Set();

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
			GUARD_POST_COUNT: 3,					// the top unprotected oil defence sites we hold, then burning ones (by hardpoint priority), each get one posted guard
			REMOTE_GUARD_SECTORS: 3,				// the oil-richest of this many furthest oil sectors on our side gets the first guard post, held or not
			BASE_GUARDS_KEPT: 1,					// guards never posted away from base; when short, the highest-priority posts are manned first
			GUARD_POST_RADIUS: 12,					// a posted guard attacks enemies within this many tiles of its post
			GUARD_POST_PRIORITY_RADIUS: 8,			// a posted guard attacks the closest ground unit, then structure (e.g. a bunker going up), this near its post before anything else
			GUARD_POST_LEASH_RADIUS: 14,			// a posted guard beyond this is recalled, whatever it is doing
			GUARD_POST_IDLE_RADIUS: 3,				// how far an idle posted guard may sit from its post
			GUARD_POST_FORTIFIED_RADIUS: 6,			// a finished enemy defence this close to an oil site rules it out as a post
			GUARD_AIR_SUPPORT_AIRCRAFT: 2,			// VTOLs a posted guard calls in on each armed enemy near its post; trucks are only chased off
			BASE_GUARD_RADIUS: 30,					// a guard without a post attacks enemies within this many tiles of the base
			BASE_GUARD_LEASH_RADIUS: 35,			// a base guard beyond this is recalled, whatever it is doing
			BASE_GUARD_IDLE_RADIUS: 4,				// how far an idle base guard may sit from the base repair facility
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
			REMOTE_SITE_RADIUS: 9,					// enemy armed units or defences this close to an oil capture / defence site or its trucks call it off; defence planning also counts derricks this close

			// Structure limits
			DYNAMIC_POWER_GENERATOR_CAP: 2,
			MAX_VTOL_REARMING_PADS: 2, 
			SHOULD_BUILD_VTOLS: false,
		};

		// Production parameters
		/** @type {Map<number, number>} */
		const DEFAULT_BRIGADE_WEIGHTS = new Map([
			[DIVISION.FIRST_BCT, 1000],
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
			SHOULD_PRODUCE_BASE_GUARD: false,
			
			BRIGADE_WEIGHTS: DEFAULT_BRIGADE_WEIGHTS,
			BRIGADE_COMPOSITION: DEFAULT_FISHBOT_BRIGADE_COMPOSITION,
			TOTAL_UNITS_PER_BRIGADE: TOTAL_UNITS_PER_BRIGADE,		
			
			UNIT_WEIGHTS: DEFAULT_UNIT_WEIGHTS,
			SHOULD_PRODUCE_INFANTRY: false,
			SHOULD_PRODUCE_VTOLS: false,
			SHOULD_PRODUCE_LAND_VEHICLES: false,

			VEHICLE_REPAIR_THRESHOLD: 30,
			CYBORG_REPAIR_THRESHOLD: 45,
		};
		
		// Research parameters
		this.DEFAULT_RESEARCH_PATH = rnd.researchOrders.getFocusedT2RocketResearchPath();
		this.FOCUSED_COMBAT_RESEARCH_PATH = rnd.researchOrders.getFocusedT2RocketResearchPath();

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
			'runStrategy': {"requestsPerMin": 6},
		};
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

		// Gather information from state
		const playerInfo = state.playerInfo;
		const TOTAL_DERRICKS = state.poi.derricks.length;
		const MY_DERRICK_COUNT = playerInfo[me].numDerricks;

		const livingPlayers = state.enumLivingPlayers();
		const ALIVE_PLAYER_COUNT = Math.max(livingPlayers.length, 1);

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

		/*
			ARMY PARAMETERS
		*/
		const TOTAL_UNITS_PER_BRIGADE = this.PRODUCTION_RESUPPLY_PARAMETERS.TOTAL_UNITS_PER_BRIGADE;

		/*
			CONSTRUCTION PARAMETERS
		*/

		// Concurrency
		const MAX_PARALLEL_BASE_BUILD_TASKS = 1;
		const MAX_PARALLEL_OIL_CAP_TASKS = 4;
		const MAX_PARALLEL_DEFENCE_BUILD_TASKS = (gameTime < 90000) ? 1 : 2;		// a second hardpoint once the initial truck rush is over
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

		const MY_VTOL_COUNT = state.playerInfo[me]['numAirUnits'];
		const HAVE_EXCESSIVE_VTOLS = MY_VTOL_COUNT >= TOTAL_UNITS_PER_BRIGADE;
		const SHOULD_BUILD_VTOLS = !HAVE_EXCESSIVE_VTOLS;

		this.CONSTRUCTION_PARAMETERS.DYNAMIC_POWER_GENERATOR_CAP = DYNAMIC_POWER_GENERATOR_CAP;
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
		const VTOL_UNIT_HARD_LIMIT = COMBAT_UNIT_HARD_LIMIT - LAND_VEHICLE_SOFT_LIMIT - INFANTRY_UNIT_SOFT_LIMIT;

		// Get player data
		const HQ_IS_CONSTRUCTED = state.playerInfo[me]["numConstructedHQs"] > 0;
		const cyborgFactories = state.playerInfo[me]["cyborgFactoryFbObjects"];
		const CYBORG_CONSTRUCTOR_AVAILABLE = cyborgFactories.length > 0;
		const MY_TRUCK_COUNT = state.playerInfo[me]["numTrucks"];
		const BASE_GUARD_COUNT = state.g.groupSize(DIVISION.BASE_GUARD);
		const MY_INFANTRY_COUNT = state.playerInfo[me]["numInfantryUnits"] - BASE_GUARD_COUNT;		// guards sit outside the infantry budget

		// todo: add sensor + repair to land vehicle count
		const MY_LAND_VEHICLE_COUNT = (state.playerInfo[me]["numArmourUnits"] + state.playerInfo[me]["numADAUnits"] + 
									   state.playerInfo[me]["numShortRangeIndirectUnits"] + state.playerInfo[me]["numLongRangeIndirectUnits"]);
			
		// Compare to limits
		const HIT_TRUCK_LIMIT = MY_TRUCK_COUNT >= TRUCK_SOFT_LIMIT;
		const HIT_INFANTRY_LIMIT = MY_INFANTRY_COUNT >= INFANTRY_UNIT_SOFT_LIMIT;
		const HIT_LAND_VEHICLE_LIMIT = MY_LAND_VEHICLE_COUNT >= LAND_VEHICLE_SOFT_LIMIT;
		const HIT_AIR_UNIT_LIMIT = MY_VTOL_COUNT >= VTOL_UNIT_HARD_LIMIT;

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

		// Decide on whether or not to produce base guards: fill early, then replace losses only while the army can spare them
		if (BASE_GUARD_COUNT >= this.BASE_GUARD_SIZE) this.hasFilledBaseGuardOnce = true;
		const ARMY_CAN_SPARE_GUARD = !this.hasFilledBaseGuardOnce || SUFFICIENT_LAND_VEHICLES;
		const SHOULD_PRODUCE_BASE_GUARD = CAN_DESIGN_UNITS && ARMY_CAN_SPARE_GUARD;		// production checks the guard's live size

		// Decide on whether or not to produce trucks
		if (HIT_TRUCK_LIMIT) this.hasReachedTruckCapOnce = true;
		const ARMY_CAN_SPARE_TRUCK = SUFFICIENT_LAND_VEHICLES;
		const TRUCK_DEFICIT = TRUCK_SOFT_LIMIT - MY_TRUCK_COUNT;
		const MAX_TRUCKS_THIS_TICK = this.hasReachedTruckCapOnce ? 1 : TRUCK_DEFICIT;

		const INITIAL_TRUCK_RUSH_PERIOD = gameTime < 90000;

		const SHOULD_PRODUCE_TRUCK_VEHICLES = !HIT_TRUCK_LIMIT && (ARMY_CAN_SPARE_TRUCK || INITIAL_TRUCK_RUSH_PERIOD);
		const SHOULD_PRODUCE_TRUCK_CYBORGS = !HIT_TRUCK_LIMIT && CYBORG_CONSTRUCTOR_AVAILABLE && !INITIAL_TRUCK_RUSH_PERIOD && (!ARMY_CAN_SPARE_TRUCK);
		// Note: power is short at the start of the game. The !INITIAL_TRUCK_RUSH_PERIOD flag on cyborgs reserves cyborg construction for base guards / energy for other units.

		// Brigade production priorities
		/** @type {Map<number, number>} */
		const brigadeWeights = new Map([
			[DIVISION.FIRST_BCT, 1000],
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
		this.PRODUCTION_RESUPPLY_PARAMETERS.SHOULD_PRODUCE_BASE_GUARD = SHOULD_PRODUCE_BASE_GUARD;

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
		const LIVING_ENEMY_COUNT = livingPlayers.filter(isEnemy).length;
		const FIGHTING_LAST_OPPONENT = LIVING_ENEMY_COUNT <= 1;
		const path = FIGHTING_LAST_OPPONENT ? this.FOCUSED_COMBAT_RESEARCH_PATH : this.DEFAULT_RESEARCH_PATH;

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
	 * @returns {BrigadeTargets} Intent: (DroidObject | StructureObject)[]	
	 */
	#prioritiseBrigadeTargets(state, brigadeID, parameters) {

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
				brigadeTargets['casTargets'].unshift(aviation.translateIntoCASRequest(c.targetObj, MISSION_PRIORITY.VERY_HIGH));
			} else {
				brigadeTargets['casTargets'].push(aviation.translateIntoCASRequest(c.targetObj, MISSION_PRIORITY.HIGH));
			}			
		});

		primaryCASTargets.forEach(c => {
			if (outsideOfRadius(c.targetObj, this.AVIATION_PARAMETERS.CAS_SUPPORT_RADIUS)) {
				return;
			}
			const missionRequest = aviation.translateIntoCASRequest(c.targetObj, MISSION_PRIORITY.URGENT); 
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

			const nearPosition = (gameObj, groupPos) => {return distSq(gameObj.x, groupPos.x, gameObj.y, groupPos.y) <= parameters.CAS_SUPPORT_RADIUS ** 2};
			const IS_CALLED_IN_BY_GUARD = this.guardAirSupportRequests.some(r => r.target.id === currObj.id);
			if (c.missionType === MISSION_TYPE.CAS_STRIKE && !IS_CALLED_IN_BY_GUARD) {
				if (!GROUP_POSITIONS.some(p => nearPosition(currObj, p))) {
					// debug(`aborted CAS_STRIKE: ${c.target.name} @ ${gameTime}, too far away`);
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
		const casTargets = [...this.guardAirSupportRequests];
		this.BRIGADE_DESIGNATIONS.forEach(id => {
			casTargets.push(...state.brigades[id]['casStrikeRequests']);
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
	 * Puts one base guard on each unfortified guard post. A guard keeps its post while both remain; new posts take the closest
	 * free guard. Guards left without a post guard the base. No guard is sent at a finished enemy defence.
	 * Posts are the top unprotected oil defence sites we hold, then burning ones, threatened ones included, so a guard holds its post when the enemy turns up.
	 * @param {worldState} state
	 * @param {GroundForceParameters} parameters
	 */
	#manGuardPosts(state, parameters) {
		const isReachable = state.mapData.isReachable;
		const FINISHED_DEFENCE = OBJ_FLAGS.DEFENSIVE_STRUCTURE | OBJ_FLAGS.IS_BUILT;

		/** @param {FbObject} t */
		const isFinishedDefence = (t) => (t.flags & FINISHED_DEFENCE) === FINISHED_DEFENCE;

		/** @param {FbObject[]} candidates */
		const findFirstReachable = (candidates) => {
			for (const c of candidates) {
				const obj = getObject(c.type, c.player, c.id);
				if (obj != null && isReachable[obj.x][obj.y]) return obj;
			}
			return null;
		};

		const findTarget = (x, y, radius) => {
			const nearby = state.grid.enumRangeLazy(x, y, radius, true, false);
			const groundUnits = nearby['targetUnits'].filter(t => !(t.flags & OBJ_FLAGS.AVIATION));
			const softStructures = nearby['targetStructures'].filter(t => !isFinishedDefence(t));
			return findFirstReachable(groundUnits) ?? findFirstReachable(softStructures);
		};

		const findPostTarget = (post) => {
			const nearby = state.grid.enumRangeLazy(post.x, post.y, parameters.GUARD_POST_RADIUS, true, false);
			const distSqToPost = t => distSq(t.x, post.x, t.y, post.y);
			const isWithin = radius => t => distSqToPost(t) <= radius ** 2;
			const byDistance = (a, b) => distSqToPost(a) - distSqToPost(b);
			const groundUnits = nearby['targetUnits'].filter(t => !(t.flags & OBJ_FLAGS.AVIATION)).sort(byDistance);
			const softStructures = nearby['targetStructures'].filter(t => !isFinishedDefence(t)).sort(byDistance);
			return findFirstReachable(groundUnits.filter(isWithin(parameters.GUARD_POST_PRIORITY_RADIUS)))
				?? findFirstReachable(softStructures.filter(isWithin(parameters.GUARD_POST_PRIORITY_RADIUS)))
				?? findFirstReachable(groundUnits)
				?? findFirstReachable(softStructures);
		};

		const ARMED_LAND_UNIT = OBJ_FLAGS.ARMOUR | OBJ_FLAGS.INDIRECT_FIRE | OBJ_FLAGS.INFANTRY;
		/** @param {FbObject} t */
		const isArmedLandUnit = (t) => (t.flags & ARMED_LAND_UNIT) && !(t.flags & OBJ_FLAGS.AVIATION);

		const callAirSupport = (post) => {
			const armedEnemies = state.grid.enumRangeLazy(post.x, post.y, parameters.GUARD_POST_RADIUS, true, false)['targetUnits'].filter(isArmedLandUnit);
			armedEnemies.forEach(t => {
				const obj = getObject(t.type, t.player, t.id);
				if (obj == null) return;
				this.guardAirSupportRequests.push(aviation.translateIntoCASRequest(obj, MISSION_PRIORITY.URGENT, parameters.GUARD_AIR_SUPPORT_AIRCRAFT));
				if (this.guardAirSupportLogged.has(obj.id)) return;
				this.guardAirSupportLogged.add(obj.id);
				const vtolsInReserve = state.g.enumGroup(DIVISION.AIR_RESERVE).length;
				deb(`GUARDTEL post (${post.x}, ${post.y}) calling ${parameters.GUARD_AIR_SUPPORT_AIRCRAFT} VTOLs on ${obj.name} P${obj.player} at (${obj.x}, ${obj.y}), ${vtolsInReserve} VTOLs in reserve`);
			});
		};

		const isFortified = (post) => state.grid.enumRangeLazy(post.x, post.y, parameters.GUARD_POST_FORTIFIED_RADIUS, true, false)['targetStructures'].some(isFinishedDefence);
		if (state.grid.lastUpdatedAt !== this.guardPostsUpdatedAt) {
			this.guardPostsUpdatedAt = state.grid.lastUpdatedAt;
			const previousPosts = this.guardPosts;
			// Guards expect little combat: oil we hold comes first, then burning oil; enemy derricks are left for raiders
			const ranking = engineering.rankOilDefenceSites(state, parameters.BASE_GUARD_RADIUS, this.CONSTRUCTION_PARAMETERS.REMOTE_SITE_RADIUS);
			// A guard reaches the richest remote oil on our side before the enemy's trucks, so it is posted first whoever holds it
			const remoteSite = engineering.pickRemoteGuardSite(state, parameters.BASE_GUARD_RADIUS, parameters.REMOTE_GUARD_SECTORS);
			const remotePost = ranking.filter(({site}) => site === remoteSite).map(option => ({...option, 'priority': `remote, ${option.priority}`}));
			const oilPosts = [OIL_SITE_KIND.HELD, OIL_SITE_KIND.BURNING].flatMap(postKind => ranking.filter(({kind, site}) => kind === postKind && site !== remoteSite));
			this.guardPosts = [...remotePost, ...oilPosts]
				.filter(({site}) => !isFortified(site))
				.slice(0, parameters.GUARD_POST_COUNT)
				.map(({site, priority}) => ({'id': site.id, 'x': site.x, 'y': site.y, 'priority': priority}));
			if (this.guardPosts.map(post => post.id).join() !== previousPosts.map(post => post.id).join()) {
				deb(`GUARDTEL posts: ${this.guardPosts.map(post => `${post.id} (${post.x}, ${post.y}) ${post.priority}`).join('; ') || 'none'}`);
			}
			const isStillPosted = post => this.guardPosts.some(({id}) => id === post.id);
			previousPosts.filter(post => !isStillPosted(post) && isFortified(post)).forEach(post => {
				this.#logGuardTelemetry(`post (${post.x}, ${post.y})`, post, parameters.GUARD_POST_RADIUS, null, `closed: a finished enemy defence is within ${parameters.GUARD_POST_FORTIFIED_RADIUS} tiles`);
			});
		}

		const guards = state.g.enumGroup(DIVISION.BASE_GUARD);
		const openPosts = this.guardPosts.slice(0, Math.max(0, guards.length - parameters.BASE_GUARDS_KEPT));
		this.guardAirSupportRequests = [];

		const pairs = [];
		openPosts.forEach(post => {
			const keptGuard = guards.find(guard => guard.id === this.postedGuardIDs.get(post.id));
			if (keptGuard !== undefined) {
				pairs.push({'post': post, 'guard': keptGuard, 'distSq': -1});
				return;
			}
			guards.forEach(guard => pairs.push({'post': post, 'guard': guard, 'distSq': distSq(guard.x, post.x, guard.y, post.y)}));
		});
		pairs.sort((a, b) => a.distSq - b.distSq);
		this.postedGuardIDs = new Map();

		const manned = new Set();
		pairs.forEach(({post, guard}) => {
			if (manned.has(post) || manned.has(guard)) {
				return;
			}
			manned.add(post).add(guard);
			this.postedGuardIDs.set(post.id, guard.id);
			const target = findPostTarget(post);
			guardLocation([guard], post.x, post.y, target, parameters.GUARD_POST_LEASH_RADIUS, parameters.GUARD_POST_IDLE_RADIUS);
			this.#logGuardTelemetry(`post (${post.x}, ${post.y})`, post, parameters.GUARD_POST_RADIUS, target, `manned by guard ${guard.id}`);
			callAirSupport(post);
		});
		this.guardPosts.filter(post => !manned.has(post)).forEach(post => {
			this.#logGuardTelemetry(`post (${post.x}, ${post.y})`, post, parameters.GUARD_POST_RADIUS, null, 'unmanned');
		});

		const unpostedGuards = guards.filter(guard => !manned.has(guard));
		if (unpostedGuards.length === 0) {
			this.#logGuardTelemetry('base', baseLocation, parameters.BASE_GUARD_RADIUS, null, '0 guards');
			return;
		}

		// Remote repair centres are never built within 14 tiles of base, so a facility this close is the base one.
		const bx = baseLocation.x, by = baseLocation.y;
		const baseRepairFacility = state.playerInfo[me]["repairFacilityFbObjects"].find(f => distSq(f.x, bx, f.y, by) <= 14 ** 2);
		const anchor = baseRepairFacility ?? baseLocation;
		const target = findTarget(bx, by, parameters.BASE_GUARD_RADIUS);
		guardLocation(unpostedGuards, anchor.x, anchor.y, target, parameters.BASE_GUARD_LEASH_RADIUS, parameters.BASE_GUARD_IDLE_RADIUS);
		this.#logGuardTelemetry('base', baseLocation, parameters.BASE_GUARD_RADIUS, target, `${unpostedGuards.length} guards`);
	}

	/**
	 * Telemetry: logs each enemy a guard engages, whether it was destroyed or left the guarded area, and each change of status.
	 * @param {string} label
	 * @param {{x: number, y: number}} centre
	 * @param {number} radius
	 * @param {any} target
	 * @param {string} status
	 */
	#logGuardTelemetry(label, centre, radius, target, status) {
		if (this.guardTelemetry === undefined) {
			this.guardTelemetry = new Map();
		}
		if (!this.guardTelemetry.has(label)) {
			this.guardTelemetry.set(label, {'status': undefined, 'engaged': new Map()});
		}
		const tel = this.guardTelemetry.get(label);
		const tilesAway = obj => Math.round(Math.sqrt(distSq(obj.x, centre.x, obj.y, centre.y)));

		if (status !== tel.status) {
			deb(`GUARDTEL ${label} ${status}`);
			tel.status = status;
		}
		tel.engaged.forEach((t, id) => {
			const obj = getObject(t.type, t.player, id);
			// Targets are picked from the last intel update's positions, so a chased target can be past the radius and still targeted
			if (obj != null && (id === target?.id || tilesAway(obj) <= radius)) return;
			const outcome = (obj == null) ? 'destroyed' : `left, now ${tilesAway(obj)} tiles away`;
			deb(`GUARDTEL ${label} ${t.name} P${t.player} ${outcome} after ${Math.round((gameTime - t.since) / 1000)} s`);
			tel.engaged.delete(id);
		});
		if (target != null && !tel.engaged.has(target.id)) {
			deb(`GUARDTEL ${label} engaging ${target.name} P${target.player} at (${target.x}, ${target.y}), ${tilesAway(target)} tiles away`);
			tel.engaged.set(target.id, {'type': target.type, 'player': target.player, 'name': target.name, 'since': gameTime});
		}
	}

	/**
	 * Directs brigades to maneuver to and attack land targets, as well as directing aircraft to support land efforts.
	 * @param {worldState} state 
	 */
	runCombatOperations(state) {

		this.#manGuardPosts(state, this.GROUND_FORCE_PARAMETERS);

		const READY_TO_ATTACK = groundForces.isReadyToAttack(state);
		if (!READY_TO_ATTACK) {
			return;
		}

		clearAllTileHighlights();
		this.BRIGADE_DESIGNATIONS.forEach(brigadeID => {

			const brigadeLocation = state.brigades[brigadeID]['location'];

			// const CLOSEST_ENEMY_BASE = intelligence.findClosestEnemyBase(state, brigadeLocation.x, brigadeLocation.y); 			

			const groundTargets = this.#prioritiseBrigadeTargets(state, brigadeID, this.GROUND_FORCE_PARAMETERS);

			this.toc.setBrigadeCASStrikeRequests(state, brigadeID, groundTargets['casTargets']);

			this.toc.setBrigadeDirectFireTargets(state, brigadeID, groundTargets['directFireTargetRefs']);

			if (this.#noTargetsAvailable(groundTargets)) {
				const CLOSEST_TARGET = intelligence.findClosestTarget(state, brigadeLocation.x, brigadeLocation.y); 
				if (CLOSEST_TARGET == undefined) {
					moveBrigadeToLocation(state, brigadeID, brigadeLocation.x, brigadeLocation.y);
					return;
				} 
				moveBrigadeToLocation(state, brigadeID, CLOSEST_TARGET.x, CLOSEST_TARGET.y);
				return;
			}
			
			moveBrigadeToAttack(state, brigadeID, groundTargets);	
			// highlightTiles(brigadeLocation.x, brigadeLocation.y);
		});

		// Manage reserves: temporary: Move reserves to pre-emptively reinforce BCT0
		moveReservesToShadow(state, RESERVE_CATEGORY_GROUP_IDS, DIVISION.FIRST_BCT);
	}

	/////////////////////////////////////////////////// G4: LOGISTICS ///////////////////////////////////////////////////
	/**
	 * This function aborts active construction missions where conditions at the build site have become too dangerous.
	 * @param {worldState} state
	 * @param {Array} activeRemoteMissions
	 * @returns {{abortedOilRegionIDs: (number | string)[], abortedDefenceRegionIDs: (number | string)[]}} the regionIDs aborted, split by task type
	 */
	#abortDangerousConstructionTasks(state, activeRemoteMissions) {
		const SITE_RADIUS = this.CONSTRUCTION_PARAMETERS.REMOTE_SITE_RADIUS;

		/** @type {(number | string)[]} */
		const abortedOilRegionIDs = [];
		/** @type {(number | string)[]} */
		const abortedDefenceRegionIDs = [];

		// Cancels a mission if any truck is in danger, or if the site is threatened and no truck has reached it yet.
		// The same radius test as planning and truck picking, so a mission is never planned and then aborted straight away.
		activeRemoteMissions.forEach(md => {
			const assignedTrucks = state.g.enumGroup(md.id);

			const isTruckInDanger = (truck) => engineering.isThreatenedWithin(state, truck.x, truck.y, SITE_RADIUS);
			const isSiteThreatened = engineering.isThreatenedWithin(state, md.x, md.y, SITE_RADIUS);
			const hasReachedSite = (truck) => distSq(truck.x, md.x, truck.y, md.y) <= SITE_RADIUS ** 2;

			const TRUCK_CURRENTLY_IN_DANGER = assignedTrucks.some(isTruckInDanger);
			if (!isSiteThreatened && !TRUCK_CURRENTLY_IN_DANGER) {
				return;
			}

			const NO_TRUCK_HAS_REACHED_SITE = !assignedTrucks.some(hasReachedSite);
			if (TRUCK_CURRENTLY_IN_DANGER || NO_TRUCK_HAS_REACHED_SITE) {
				// debug(`aborted (${md.id}) @ (~ tileco ${md.gx * cellSize} ${md.gy * cellSize}); high threat`);
				md.missionStatus = MISSION_STATUS.ABORT;
				md.abortReason = this.#describeAbort(md, assignedTrucks.find(isTruckInDanger));

				// Todo: unify the oil and defence records into one 'denied region' record (regionID resolves to an oil cluster / derrick ID)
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
	 * Telemetry: why a construction mission was called off, with the threat values the decision used and the armed enemies there now.
	 * @param {ConstructionMissionData} md
	 * @param {DroidObject | undefined} dangerTruck the truck found in danger, if any
	 * @returns {string}
	 */
	#describeAbort(md, dangerTruck) {
		if (dangerTruck !== undefined) {
			return `truck ${dangerTruck.id} at (${dangerTruck.x}, ${dangerTruck.y}) in danger: ${describeArmedEnemiesNear(dangerTruck.x, dangerTruck.y, 15)}`;
		}
		return `site threatened before a truck arrived: ${describeArmedEnemiesNear(md.x, md.y, 15)}`;
	}

	/**
	 * Telemetry: logs every change of oil ownership once per intel update, and an oil capture summary every 30 s.
	 * @param {worldState} state
	 */
	#logOilTelemetry(state) {
		if (this.oilOwners === undefined) {
			this.oilOwners = new Map();
			this.oilTelemetryUpdatedAt = -1;
			this.oilSummaryDueAt = 0;
		}
		const ownerOf = d => d.isClaimed ? (d.playerID === me ? 'mine' : `P${d.playerID}`) : 'free';

		if (state.grid.lastUpdatedAt !== this.oilTelemetryUpdatedAt) {
			this.oilTelemetryUpdatedAt = state.grid.lastUpdatedAt;
			state.poi.derricks.forEach(d => {
				const owner = ownerOf(d);
				const previous = this.oilOwners.get(d.id);
				if (previous !== undefined && previous !== owner) deb(`OILTEL oil (${d.x}, ${d.y}) ${previous} -> ${owner}`);
				this.oilOwners.set(d.id, owner);
			});
		}

		if (gameTime < this.oilSummaryDueAt) return;
		this.oilSummaryDueAt = gameTime + 30000;

		const oilCounts = new Map();
		state.poi.derricks.forEach(d => oilCounts.set(ownerOf(d), (oilCounts.get(ownerOf(d)) || 0) + 1));
		const burning = state.poi.derricks.filter(d => !d.isClaimed && tileIsBurning(d.x, d.y)).length;
		const oilText = [...oilCounts].map(([owner, n]) => `${owner} ${n}`).join(', ');
		const truckText = state.enumLivingPlayers().map(p => `${p === me ? 'mine' : `P${p}`} ${state.playerInfo[p].numTrucks}`).join(', ');

		const missions = this.toc.getActiveConstructionMissions(state);
		const missionsOf = type => missions.filter(md => md.missionType === type);
		const trucksOn = type => missionsOf(type).reduce((n, md) => n + state.g.enumGroup(md.taskForceID).length, 0);
		const oilMissionIDs = missionsOf(MISSION_TYPE.CONSTRUCT_OIL_CLUSTER).map(md => md.regionID);
		const coolingDown = [...state.abortedOilRegions].map(([id, abortedAt]) => `${id} (${Math.round((abortedAt + this.CONSTRUCTION_PARAMETERS.ABORTED_REGION_COOLDOWN_MS - gameTime) / 1000)} s left)`);

		const SITE_RADIUS = this.CONSTRUCTION_PARAMETERS.REMOTE_SITE_RADIUS;
		const nextOptions = engineering.generateOilCaptureOptions(state, [...oilMissionIDs, ...state.abortedOilRegions.keys()], SITE_RADIUS)
			.slice(0, 5)
			.map(request => `${request.payload.id} (${request.payload.derricks.length} open, ${request.payload.derricks[0].pathStepsFromBase} tiles)`);

		const blocked = state.poi.derricks
			.filter(d => !d.isClaimed && engineering.isThreatenedWithin(state, d.x, d.y, SITE_RADIUS))
			.map(d => `(${d.x}, ${d.y}) ${describeArmedEnemiesNear(d.x, d.y, SITE_RADIUS)}`);
		const blockedText = blocked.length > 6 ? `${blocked.slice(0, 6).join('; ')} +${blocked.length - 6} more` : blocked.join('; ');

		deb(`OILTEL summary: oil ${oilText} (${burning} free burning) | trucks ${truckText} | mine: oil reserve ${state.g.enumGroup(ENGINEERING.ENGINEERING_RESERVE).length}, base builders ${state.g.enumGroup(ENGINEERING.BASE_BUILDER).length}, on oil ${trucksOn(MISSION_TYPE.CONSTRUCT_OIL_CLUSTER)}, on defence ${trucksOn(MISSION_TYPE.CONSTRUCT_NEARBY_DEFENCE)}`);
		deb(`OILTEL summary: oil missions ${oilMissionIDs.join(', ') || 'none'} | cooling down ${coolingDown.join(', ') || 'none'} | next ${nextOptions.join(', ') || 'none'} | free oil blocked by threat ${blockedText || 'none'}`);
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
		this.#logOilTelemetry(state);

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

		// OIL CAP
		const oilCapDeficit = this.CONSTRUCTION_PARAMETERS.MAX_PARALLEL_OIL_CAP_TASKS - activeOilCapTaskIDs.length;
		if (oilCapDeficit > 0) {
			// The record was pruned above, so everything left in it is still cooling down.
			const excludedRegionIDs = [];
			excludedRegionIDs.push(...activeOilCapTaskIDs, ...state.abortedOilRegions.keys());
			const oilCapTasks = engineering.generateOilCaptureOptions(state, excludedRegionIDs, this.CONSTRUCTION_PARAMETERS.REMOTE_SITE_RADIUS);
			approvedConstructionTasks.push(...oilCapTasks.slice(0, oilCapDeficit));
		}
	
		// DERRICK DEFENCES
		const fortificationDeficit = this.CONSTRUCTION_PARAMETERS.MAX_PARALLEL_DEFENCE_BUILD_TASKS - activeDefenceBuildTaskIDs.length;
		if (fortificationDeficit > 0) {
			// As with oil capture: a site called off as too dangerous stays off the option list until its
			// cooldown expires, so the trucks are not sent straight back into the threat which turned them away.
			// The record was pruned above, so everything left in it is still cooling down.
			const excludedSiteIDs = [];
			excludedSiteIDs.push(...activeDefenceBuildTaskIDs, ...state.abortedDefenceRegions.keys());
			const defenceTasks = engineering.generateOilDefenceConstructionOptions(state, excludedSiteIDs, this.GROUND_FORCE_PARAMETERS.BASE_GUARD_RADIUS, this.CONSTRUCTION_PARAMETERS.REMOTE_SITE_RADIUS);
			approvedConstructionTasks.push(...defenceTasks.slice(0, fortificationDeficit));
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
	 * This function returns repaired droids to the reserves.
	 * @param {worldState} state 
	 */
	#recoverRepairedUnits(state) {
		const repairedUnits = state.g.enumGroup(DIVISION.RETURNING_FOR_REPAIR);
		repairedUnits.forEach(droid => {
			if (droid.health >= 95) {
				this.toc.resetDroidGroup(state, droid, DIVISION.RETURNING_FOR_REPAIR); 	
			}
		});
	}

	/**
	 * This function:
	 * - returns repaired units to active duty 
	 * - assigns reserve units to active brigade combat teams
	 * - assigns damaged units for repair
	 * @param {worldState} state 
	 * @returns {void}
	 */
	runResupplyLogistics(state) {

		// Return repaired units back into the reserve force
		this.#recoverRepairedUnits(state);		

		// Update brigade supply status
		this.BRIGADE_DESIGNATIONS.forEach(brigadeID => {
			this.toc.updateBrigadeSupplyStatus(state, brigadeID, this.PRODUCTION_RESUPPLY_PARAMETERS);
		});

		const REPAIR_FACILITY_AVAILABLE = state.playerInfo[me]["repairFacilityFbObjects"].length > 0;		// this has the potential to be stale, but it is not critical that it is up-to-date

		// Get reserve force units
		/** @type {Map<number, DroidObject[]>} */
		const reserveUnits = new Map();
		RESERVE_CATEGORY_GROUP_IDS.forEach(id => {reserveUnits.set(id, state.g.enumGroup(id))});

		if (REPAIR_FACILITY_AVAILABLE) {
			const RESERVE_REPAIR_THRESHOLD = 70;

			// In case reserve units are damaged, send these back for repair (reserves should only be engaged in light combat). 
			const unitsToBeRepaired = [];
			for (const [category, unitList] of reserveUnits) {
				if (unitList.length === 0) {
					continue;
				}

				unitsToBeRepaired.length = 0;	// reset the list
				unitList.forEach(droid => {
					if (droid.health < RESERVE_REPAIR_THRESHOLD) {
						unitsToBeRepaired.push(droid);
					}
				});
				
				this.toc.assignUnitsToBrigade(state, unitsToBeRepaired, category, DIVISION.RETURNING_FOR_REPAIR);
			}

			// Units sent for repair have left their category group, but the lists read above still hold them.
			// Re-read, so that resupply cannot hand a repair-bound unit straight back to a BCT.
			RESERVE_CATEGORY_GROUP_IDS.forEach(id => {reserveUnits.set(id, state.g.enumGroup(id))});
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
		[...this.BRIGADE_DESIGNATIONS, DIVISION.BCT_RESERVE].forEach(brigadeID => {
			this.toc.updateBrigadeSupplyStatus(state, brigadeID, this.PRODUCTION_RESUPPLY_PARAMETERS);
		});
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
		const SHOULD_PRODUCE_BASE_GUARD = this.PRODUCTION_RESUPPLY_PARAMETERS.SHOULD_PRODUCE_BASE_GUARD;
		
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
		let baseGuardsQueued = state.g.groupSize(DIVISION.BASE_GUARD) + activeProductionJobs.filter(job => job.type === DIVISION.BASE_GUARD).length;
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
			if (SHOULD_PRODUCE_BASE_GUARD && baseGuardsQueued < this.BASE_GUARD_SIZE && produceBaseGuard(f)) {
				if (DEBUG_PRODUCTION) deb(`produced Base Guard`);
				this.toc.addToActiveProductionJobs(state, {'factory': f, 'type': DIVISION.BASE_GUARD});
				baseGuardsQueued += 1;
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
	 * Organises research, using the provided research path.
	 * @param {worldState} state 
	 */
	runResearchLogistics(state) {
		const myLabs = state.playerInfo[me]["researchFacilityFbObjects"];
		const idleLabs = getIdleStructureObjects(myLabs);
		if (idleLabs.length === 0) {
			return;
		}

		const proposedResearches = rnd.proposeResearch(this.RESEARCH_PARAMETERS);
		const researchOrder = [...proposedResearches['highPriority'], ...proposedResearches['regularPriority']];
		
		let positionInResearchOrder = 0;
		for (let i=0; i<idleLabs.length; i++) {

			for (let j=positionInResearchOrder; j<researchOrder.length; j++) {
				const researchStarted = pursueResearch(idleLabs[i], researchOrder[j].id);
				if (researchStarted) {		// This check avoids conflicts with allies (shared-research mode)
					positionInResearchOrder++;
					// deb(`${researchOrder[j].name}`);		
					break;
				}
			}
		}
	}

	/**
	 * Executes all bot actions which use the mission manager system (e.g. aviation, construction).
	 * @param {worldState} state 
	 */
	runMissionManager(state) {
		this.toc.manageMissions(state);
	}
}