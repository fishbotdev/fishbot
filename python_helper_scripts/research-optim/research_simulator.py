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

# Shows which topics FishBot would research, and when. Edit the USER CONFIG, then hit Run.

import json
import re
import zipfile
from collections.abc import Callable
from pathlib import Path
from types import SimpleNamespace

REPO_ROOT = Path(__file__).resolve().parents[2]
BOT_RESEARCH_FILE = next(REPO_ROOT.glob("multiplay/skirmish/fb_includes_v*/hq_g4_research.js"))

with zipfile.ZipFile(REPO_ROOT / "Warzone 2100" / "data" / "mp.wz") as game_data:
    TOPICS = json.loads(game_data.read("stats/research.json")).values()
    TECH_LEVEL_TIMES = re.findall(r'"(R-[^"]+)": (\d+)', game_data.read("multiplay/script/functions/camTechEnabler.js").decode())
RESEARCHES = {topic["name"]: SimpleNamespace(**topic) for topic in TOPICS}


"""
USER CONFIG
"""

# Same structure as `hq_g4_research.js`, so both lists can be pasted either way
WEAPON_PRIORITIES = [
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
]
ARMOUR_PRIORITIES = [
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
]
SUPPORT_PRIORITIES = [      # most helpful per minute of research first, for a bot with power to spare
    RESEARCHES["Twin Assault Gun"].id,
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
    
]
RESEARCH_PRIORITIES_BY_LAB = [
    [*WEAPON_PRIORITIES, *ARMOUR_PRIORITIES, *SUPPORT_PRIORITIES],      # lab 1, and labs 3+ as they have no list of their own
    [*ARMOUR_PRIORITIES, *WEAPON_PRIORITIES, *SUPPORT_PRIORITIES],
]
RESEARCH_BLACKLIST = [      # only hides topics in the timeline and the optimiser, as FishBot researches nothing off its lists
    "Flame", "Rail", "R-Sys-VTOLStrike-Turret", "R-Wpn-PlasmaCannon",
]

GAME_MINUTES = 45
MAX_LABS = 2
LAB_START_MINUTES = [4.9, 11.7, 12.4, 14.2, 17.1][:MAX_LABS]      # medians of 6 Little Egypt games

"""
GAME RULES
"""

T2_START_SECONDS = 17 * 60      # a T2 game starts with every topic up to this time
T2_START_TOPICS = {topic_id for topic_id, seconds in TECH_LEVEL_TIMES if int(seconds) <= T2_START_SECONDS}
TOPICS_LEFT = sorted((topic for topic in RESEARCHES.values() if topic.id not in T2_START_TOPICS), key=lambda topic: topic.id)
LAB_UPGRADE = "R-Struc-Research-Upgrade"
LAB_POINTS_PER_SECOND = 14 + 7  # lab + module
UPGRADE_POINTS_PER_SECOND = 5   # 30% of the lab's 14, rounded up; the module gets nothing
BOT_CHECK_SECONDS = 4           # how often FishBot looks for idle labs


# shortcut: every topic is affordable and no lab is ever paused, add a power model if comparing maps short of oil
def run_labs(choose_topic: Callable, lab_start_minutes: list[float], game_minutes: int) -> dict[str, SimpleNamespace]:
    """
    Returns every topic started, in order, as {topic id: {topic, lab, start, done, points_left}} with times in seconds.
    `choose_topic(lab_index, available, runs)` returns the topic an idle lab starts, or None to leave it idle.
    """
    runs = {}
    completed = set(T2_START_TOPICS)
    labs = [None] * len(lab_start_minutes)
    waiting_labs = set()        # found nothing to start, which can only change once another topic is done
    num_upgrades = sum(LAB_UPGRADE in topic_id for topic_id in completed)

    for now in range(game_minutes * 60):
        points_per_second = LAB_POINTS_PER_SECOND + UPGRADE_POINTS_PER_SECOND * num_upgrades
        for i, run in enumerate(labs):
            if run is None:
                continue
            run.points_left -= points_per_second
            if run.points_left <= 0:
                run.done = now
                completed.add(run.topic.id)
                num_upgrades += LAB_UPGRADE in run.topic.id
                labs[i] = None
                waiting_labs.clear()

        if now % BOT_CHECK_SECONDS != 0:
            continue
        idle_labs = [i for i, run in enumerate(labs) if run is None and now >= lab_start_minutes[i] * 60 and i not in waiting_labs]
        if not idle_labs:
            continue

        available = [topic for topic in TOPICS_LEFT if topic.id not in runs and completed.issuperset(topic.requiredResearch)]
        for i in idle_labs:
            topic = choose_topic(i, available, runs)
            if topic is None:
                waiting_labs.add(i)
                continue
            labs[i] = runs[topic.id] = SimpleNamespace(topic=topic, lab=i + 1, start=now, done=None, points_left=topic.researchPoints)

    return runs


def get_lab_priorities(priorities_by_lab: list[list[str]], lab_index: int) -> list[str]:
    return priorities_by_lab[lab_index] if lab_index < len(priorities_by_lab) else priorities_by_lab[0]


def simulate(priorities_by_lab: list[list[str]], lab_start_minutes: list[float], game_minutes: int) -> dict[str, SimpleNamespace]:
    """Runs the labs the way FishBot does: every idle lab takes the first topic it can start from its own list, or waits."""
    def choose_topic(lab_index, available, runs):
        priorities = get_lab_priorities(priorities_by_lab, lab_index)
        return next((topic for text in priorities for topic in available if text in topic.id and topic.id not in runs), None)

    return run_labs(choose_topic, lab_start_minutes, game_minutes)


def read_bot_path() -> dict[str, list]:
    """Reads FishBot's rocket research path out of `hq_g4_research.js`, which is valid Python once this syntax is swapped."""
    code = re.search(r"getFocusedT2RocketResearchPath\(\) \{\n(.*?)\n\t\}", BOT_RESEARCH_FILE.read_text(encoding="utf-8"), re.DOTALL).group(1)
    for js_syntax, python_syntax in [(r"//.*", ""), (r"\bconst ", ""), (r"\.\.\.", "*"), (r"\breturn ", "path = ")]:
        code = re.sub(js_syntax, python_syntax, code)
    variables = {"RESEARCHES": RESEARCHES}
    exec(f"if True:\n{code}", variables)      # keeps the indentation of the JS method
    return variables["path"]


def format_time(seconds: int) -> str:
    return f"{seconds // 60}:{seconds % 60:02}"


def compare_to_bot(run: SimpleNamespace, bot_run: SimpleNamespace | None) -> str:
    if run.done is None:
        return ""
    if bot_run is None or bot_run.done is None:
        return "new"
    difference = run.done - bot_run.done
    return "same" if difference == 0 else ("+" if difference > 0 else "-") + format_time(abs(difference))


def print_schedule(priorities_by_lab: list[list[str]]) -> None:
    runs = simulate(priorities_by_lab, LAB_START_MINUTES, GAME_MINUTES)
    bot_runs = simulate(read_bot_path()["researchPrioritiesByLab"], LAB_START_MINUTES, GAME_MINUTES)

    print("vs bot: done earlier (-) or later (+) than with FishBot's current order\n")
    print("start   done   vs bot  lab    topic")
    for run in runs.values():
        done = format_time(run.done) if run.done is not None else "-"
        print(f"{format_time(run.start):>5}  {done:>5}  {compare_to_bot(run, bot_runs.get(run.topic.id)):>7}  {run.lab:>3}    {run.topic.name}  [{run.topic.id}]")

    finished = {topic_id for topic_id, run in runs.items() if run.done is not None}
    lost = [run.topic.name for topic_id, run in bot_runs.items() if run.done is not None and topic_id not in finished]
    print(f"\nFinished in {GAME_MINUTES} min by FishBot's current order but not by this one: {', '.join(lost) or 'none'}")

    power = sum(run.topic.researchPower for run in runs.values())
    print(f"Power needed: {power}")

    topics_by_id = {topic.id: topic for topic in RESEARCHES.values()}
    for text in dict.fromkeys(text for priorities in priorities_by_lab for text in priorities):
        if any(text in topic_id for topic_id in runs):
            continue
        missing = [topics_by_id[topic_id].name for topic_id in getattr(topics_by_id.get(text), "requiredResearch", [])
                   if topic_id not in finished | T2_START_TOPICS]
        name = topics_by_id[text].name if text in topics_by_id else text
        print(f"Never started: {name}" + (f" (needs {', '.join(missing)})" if missing else ""))


if __name__ == "__main__":
    print_schedule(RESEARCH_PRIORITIES_BY_LAB)
