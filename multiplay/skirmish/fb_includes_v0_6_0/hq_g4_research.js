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


class FishBotResearchOrders {
	constructor() {

	}

	/**
	 * @returns {ResearchPath} Research priorities and & blacklist for Rockets @ Tech Level 2 (T2).
	 */
	getFocusedT2RocketResearchPath() {
		const FISHBOT_T2_ROCKET_RESEARCH_BLACKLIST = [
			"Flame", "Rail", "R-Sys-VTOLStrike-Turret", "R-Wpn-PlasmaCannon",
		];

		const LAB1_PRIORITIES = [
			RESEARCHES["Tank Killer Rocket"].id,               
			RESEARCHES["Gas Turbine Generator Mk3"].id,        
			RESEARCHES["Mortar Autoloader Mk3"].id,            
			RESEARCHES["HEAT Rocket Warhead Mk3"].id,          
			RESEARCHES["Thermal Imaging Rockets"].id,          
			RESEARCHES["HEAP Mortar Shells Mk2"].id,           
			RESEARCHES["HESH Rocket Warhead"].id,              
			RESEARCHES["Tungsten-Tipped MG Bullets Mk3"].id,   
			RESEARCHES["HEAP Mortar Shells Mk3"].id,           
			RESEARCHES["HESH Rocket Warhead Mk2"].id,          
			RESEARCHES["Vapor Turbine Generator"].id,          
			RESEARCHES["Depleted Uranium MG Bullets"].id,      
			RESEARCHES["HESH Rocket Warhead Mk3"].id,          
			RESEARCHES["Depleted Uranium MG Bullets Mk2"].id,  
			RESEARCHES["Depleted Uranium MG Bullets Mk3"].id,  
		];
		const LAB2_PRIORITIES = [
			RESEARCHES["Dense Composite Alloys Mk2"].id,                          
			RESEARCHES["Dedicated Synaptic Link Data Analysis Mk3"].id,           
			RESEARCHES["Dense Composite Alloys Mk3"].id,                          
			RESEARCHES["Cannon Autoloader Mk3"].id,                               
			RESEARCHES["Mortar Fast Loader"].id,                                  
			RESEARCHES["Neural Synapse Research Brain"].id,                       
			RESEARCHES["Neural Synapse Research Brain Mk2"].id,                   
			RESEARCHES["Superdense Composite Alloys"].id,                         
			RESEARCHES["Auto-Repair"].id,                                         
			RESEARCHES["Superdense Composite Alloys Mk2"].id,                     
    		RESEARCHES["Superdense Composite Alloys Mk3"].id,                     
		];
		const SUPPORT_PRIORITIES = [      
			RESEARCHES["Twin Assault Gun"].id,                    
			RESEARCHES["Heavy Body - Tiger"].id,                    
			RESEARCHES["Auto-Repair"].id,                         
			RESEARCHES["Automated VTOL Rearming Mk2"].id,         
			RESEARCHES["Whirlwind AA Turret"].id,                 
			RESEARCHES["Whirlwind AA Site"].id,                   
			RESEARCHES["Turbo-Charged Engine Mk2"].id,            
			RESEARCHES["Turbo-Charged Engine Mk3"].id,            
			RESEARCHES["Light Body - Retaliation"].id,            
			RESEARCHES["Medium Body - Retribution"].id,           
			RESEARCHES["Gas Turbine Engine"].id,                  
			RESEARCHES["Heavy Body - Vengeance"].id,              
			RESEARCHES["Sensor Upgrade Mk3"].id,
			RESEARCHES["Neural Synapse Research Brain Mk3"].id,                   
			RESEARCHES["Automated VTOL Rearming Mk3"].id,         													
			RESEARCHES["Hardened Base Structure Materials"].id,   													
			RESEARCHES["Robotic VTOL Rearming"].id,               
			RESEARCHES["Advanced Repair Facility"].id,            
			RESEARCHES["Advanced Engineering"].id,                													
			RESEARCHES["Supercrete Mk2"].id,                      
			RESEARCHES["Gas Turbine Engine Mk2"].id,              
			RESEARCHES["Supercrete Mk3"].id,                      
			RESEARCHES["Plascrete"].id,                           
			RESEARCHES["Advanced Base Structure Materials"].id,   
			RESEARCHES["Gas Turbine Engine Mk3"].id,              
			RESEARCHES["Robotic VTOL Rearming Mk2"].id,           
			RESEARCHES["Robotic VTOL Rearming Mk3"].id,           
			RESEARCHES["Advanced Manufacturing"].id,              
			RESEARCHES["Self-Replicating Manufacturing"].id,      
		];

		return {
			'researchPrioritiesByLab': [    
				[...LAB1_PRIORITIES, ...LAB2_PRIORITIES, ...SUPPORT_PRIORITIES],      
				[...LAB2_PRIORITIES, ...LAB1_PRIORITIES, ...SUPPORT_PRIORITIES],
			],
			'researchBlacklist': FISHBOT_T2_ROCKET_RESEARCH_BLACKLIST,
		};
	}

	/**
	 * @returns {ResearchPath} Research priorities and & blacklist for Cannons @ Tech Level 2 (T2).
	 */
	getT2CannonResearchPath() {

		const FISHBOT_T2_CANNON_RESEARCH_PRIORITIES = [
			RESEARCHES["Dedicated Synaptic Link Data Analysis Mk3"].id,
			RESEARCHES["APFSDS Cannon Rounds Mk3"].id,
			"R-Struc-Power",

			RESEARCHES["Twin Assault Cannon"].id,
			RESEARCHES["Heavy Body - Tiger"].id,
			"R-Wpn-Cannon-Damage",			
			RESEARCHES["Dense Composite Alloys Mk2"].id,
			RESEARCHES["Neural Synapse Research Brain"].id,
			RESEARCHES["Neural Synapse Research Brain Mk2"].id,

			RESEARCHES["Needle Gun"].id,
			RESEARCHES["Rail Gun"].id,
			RESEARCHES["Gauss Cannon"].id,
			"R-Wpn-Rail-Damage",		

			RESEARCHES["Twin Assault Gun"].id,
			"R-Wpn-Cannon-ROF", 
			"R-Wpn-Mortar-Damage",
			
			RESEARCHES["Light Body - Retaliation"].id,
			RESEARCHES["Medium Body - Retribution"].id,
			RESEARCHES["Heavy Body - Vengeance"].id,
			
			RESEARCHES["Whirlwind AA Turret"].id,
			"R-Vehicle-Metals",
			"R-Wpn-MG-Damage",
			"R-Vehicle-Engine",
			"R-Wpn-Mortar-ROF",

			RESEARCHES["Advanced Engineering"].id,
			RESEARCHES["Advanced Repair Facility"].id,
			"R-Wpn-Rail-ROF", 
			"R-Wpn-Rail-Accuracy",

			RESEARCHES["Neural Synapse Research Brain Mk3"].id,

			RESEARCHES["Auto-Repair"].id,
			"R-Cyborg-Metals",

			"R-Vehicle-Armor-Heat",
			"R-Cyborg-Armor-Heat",
			
			"R-Struc-Factory-Upgrade",
			"R-Struc-VTOLPad-Upgrade",
		];

		const FISHBOT_T2_CANNON_RESEARCH_BLACKLIST = [
			"Flame", "Rocket", "Missile", "R-Defense", "R-Sys-VTOLStrike-Turret", "R-Wpn-PlasmaCannon", 
		];

		return {
			'researchPrioritiesByLab': [FISHBOT_T2_CANNON_RESEARCH_PRIORITIES], 
			'researchBlacklist': FISHBOT_T2_CANNON_RESEARCH_BLACKLIST,
		};
	}

	getFocusedT2CannonResearchPath() {

		// This list is intended to be fairly prescriptive (it is the research order for a sub-25min game)
		const FISHBOT_T2_CANNON_RESEARCH_PRIORITIES = [
			RESEARCHES["APFSDS Cannon Rounds Mk3"].id,
			RESEARCHES["Dedicated Synaptic Link Data Analysis Mk3"].id,
			RESEARCHES["HVAPFSDS Cannon Rounds"].id,
			RESEARCHES["Twin Assault Cannon"].id,
			"R-Struc-Power",
			"R-Wpn-Cannon-ROF", 
			"R-Wpn-Mortar-Damage",
			"R-Wpn-Cannon-Damage",		
			"R-Vehicle-Metals",
			RESEARCHES["Neural Synapse Research Brain"].id,
			"R-Wpn-Mortar-ROF",
			"R-Vehicle-Engine",
			RESEARCHES["Neural Synapse Research Brain Mk2"].id,
			"R-Wpn-MG-Damage",
			RESEARCHES["Auto-Repair"].id,
			"R-Cyborg-Metals",
		];

		const FISHBOT_T2_CANNON_RESEARCH_BLACKLIST = ["Flame", "Rocket", "Missile", "R-Defense", "R-Sys-VTOLStrike-Turret", "R-Wpn-PlasmaCannon"];

		return {
			'researchPrioritiesByLab': [FISHBOT_T2_CANNON_RESEARCH_PRIORITIES], 
			'researchBlacklist': FISHBOT_T2_CANNON_RESEARCH_BLACKLIST,
		};
	}
}


class armyResearchAndDevelopment {
	constructor() {
		this.researchOrders = new FishBotResearchOrders();
	}

	/**
	 * Chooses the next research (from the list of available researches) for one lab, using its list in the provided research path.
	 * @param {ResearchParameters} parameters 
	 * @param {number} labIndex 0 for the oldest lab
	 */
	proposeResearch(parameters, labIndex) {
		const { researchPrioritiesByLab } = parameters.path;
		const researchPriorities = researchPrioritiesByLab[labIndex] ?? researchPrioritiesByLab[0];
		const researchBlacklist = parameters.path.researchBlacklist;

		const currAvailableResearches = enumResearch();		

		let highPriority = [], highPriorityUnsorted = [], regularPriority = [];

		for (let i=0; i<currAvailableResearches.length; i++) {
			const curr = RESEARCHES_BY_ID[currAvailableResearches[i].id];

			// Check if high priority, if so, add to `highPriority` list 
			if (researchPriorities.some(searchText => curr.id.includes(searchText))) {
				highPriorityUnsorted.push(curr);
				continue;
			}

			// Else, check if blacklisted, if not, add to `regularPriority` list
			if (researchBlacklist.some(searchText => curr.id.includes(searchText))) {
				continue;
			}

			regularPriority.push(curr);
		}

		for (let i=0; i<researchPriorities.length; i++) {
			const f = highPriorityUnsorted.find(r => r.id.includes(researchPriorities[i]));
			if (f != null) {
				highPriority.push(f);
			}
		}

		return {
			'regularPriority': regularPriority,
			'highPriority': highPriority
		};

	}
}
