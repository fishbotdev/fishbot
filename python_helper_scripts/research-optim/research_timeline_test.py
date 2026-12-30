"""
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
"""

# Checks the plan logic behind the timeline window

from research_simulator import GAME_MINUTES, LAB_START_MINUTES, RESEARCH_BLACKLIST, RESEARCH_PRIORITIES, RESEARCHES, simulate
from research_timeline import find_deviation, get_priorities, get_problem, load_queues, run_plan

TANK_KILLER = RESEARCHES["Tank Killer Rocket"].id
SUPER_TANK_KILLER = RESEARCHES["Super Tank-Killer Cyborg"].id
OTHER_LABS = [[] for _ in LAB_START_MINUTES[1:]]


def test_loaded_plan_matches_the_simulator():
    bot_runs = simulate(RESEARCH_PRIORITIES, RESEARCH_BLACKLIST, LAB_START_MINUTES, GAME_MINUTES)
    runs = run_plan(load_queues(RESEARCH_PRIORITIES))
    assert {id: (run.lab, run.start) for id, run in runs.items()} == {id: (run.lab, run.start) for id, run in bot_runs.items()}
    assert find_deviation(runs) is None


def test_lab_is_busy_until_its_topic_is_done():
    runs = run_plan([[TANK_KILLER, SUPER_TANK_KILLER], *OTHER_LABS])
    assert get_priorities(runs) == [TANK_KILLER, SUPER_TANK_KILLER]
    assert runs[SUPER_TANK_KILLER].start >= runs[TANK_KILLER].done


def test_impossible_plans_are_explained():
    def explain(queue):
        queues = [queue, *OTHER_LABS]
        return get_problem(queues, run_plan(queues))

    assert explain([TANK_KILLER, SUPER_TANK_KILLER]) is None
    assert explain([SUPER_TANK_KILLER]) == "Super Tank-Killer Cyborg needs Tank Killer Rocket on the timeline."
    assert explain([SUPER_TANK_KILLER, TANK_KILLER]) == "Super Tank-Killer Cyborg would wait forever for a topic queued behind it."


if __name__ == "__main__":
    test_loaded_plan_matches_the_simulator()
    test_lab_is_busy_until_its_topic_is_done()
    test_impossible_plans_are_explained()
    print("All tests passed.")
