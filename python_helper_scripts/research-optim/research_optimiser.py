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

# Searches for the one research order, shared by all labs, that earns the most points. Edit the weights, then hit Run (takes about a minute).
# Labs, game length and blacklist come from `research_simulator.py`, and so does the order to beat.

import random

from research_simulator import (GAME_MINUTES, LAB_START_MINUTES, LAB_UPGRADE, RESEARCH_BLACKLIST, RESEARCH_PRIORITIES_BY_LAB,
                                RESEARCHES, T2_START_TOPICS, TOPICS_LEFT, format_time, print_schedule, read_bot_path, simulate)


"""
USER CONFIG
"""

ECONOMIC_WEIGHT = 1
COMBAT_WEIGHT = 1
ADVANCEMENT_WEIGHT = 1

# A topic earns its points for every minute after it finishes. Prerequisites need no row, they are added automatically.
# 1 economic point = 1% more income, 1 combat point = a 1% stronger brigade, both from the game's stats unless marked as a guess.
TOPIC_POINTS = {
    #                                                      economic  combat  advancement
    "R-Struc-Power":                                       (10,      0,      0),
    LAB_UPGRADE:                                           (0,       0,      0),     # earns points by speeding up the rest
    RESEARCHES["Tank Killer Rocket"].id:                   (0,       18,     0),
    "R-Wpn-Rocket-Damage":                                 (0,       4,      0),
    RESEARCHES["Thermal Imaging Rockets"].id:              (0,       3,      0),
    RESEARCHES["Scourge Missile"].id:                      (0,       13,     40),
    "R-Wpn-Missile-ROF":                                   (0,       8,      0),
    "R-Wpn-Missile-Damage":                                (0,       8,      0),
    "R-Wpn-Missile-Accuracy":                              (0,       4,      0),
    RESEARCHES["Twin Assault Gun"].id:                     (0,       8,      0),
    "R-Wpn-MG-Damage":                                     (0,       2,      0),
    "R-Wpn-Mortar-Damage":                                 (0,       4,      0),
    "R-Wpn-Mortar-ROF":                                    (0,       5,      0),
    RESEARCHES["Heavy Body - Tiger"].id:                   (0,       20,     0),
    "R-Vehicle-Metals":                                    (0,       12,     0),
    "R-Vehicle-Engine":                                    (0,       2,      0),     # guess
    RESEARCHES["Auto-Repair"].id:                          (0,       5,      0),     # guess
    RESEARCHES["Super Tank-Killer Cyborg"].id:             (0,       2,      0),     # guess
}

SEARCH_STEPS = 4000


"""
SEARCH
"""

SCOURGE = RESEARCHES["Scourge Missile"].id
REPLACED_BY_SCOURGE = "R-Wpn-Rocket"    # rocket upgrades don't carry over to missiles, so these stop earning once Scourge is done
TOPICS_BY_ID = {topic.id: topic for topic in TOPICS_LEFT}


def get_chain(topic_id: str) -> list[str]:
    """Returns the topic and everything it still needs, prerequisites first."""
    chain = []
    for required_id in TOPICS_BY_ID[topic_id].requiredResearch:
        if required_id not in T2_START_TOPICS:
            chain += [link for link in get_chain(required_id) if link not in chain]
    return chain + [topic_id]


def get_points_by_topic() -> dict[str, float]:
    """Returns the weighted points of every topic with a row in `TOPIC_POINTS`, unless it needs something blacklisted."""
    points_by_topic = {}
    for topic_id in TOPICS_BY_ID:
        row = next((row for text, row in TOPIC_POINTS.items() if text in topic_id), None)
        if row is None or any(text in link for text in RESEARCH_BLACKLIST for link in get_chain(topic_id)):
            continue
        economic, combat, advancement = row
        points_by_topic[topic_id] = ECONOMIC_WEIGHT * economic + COMBAT_WEIGHT * combat + ADVANCEMENT_WEIGHT * advancement
    return points_by_topic


def get_score(priorities_by_lab: list[list[str]], points_by_topic: dict[str, float]) -> float:
    """Returns the points held on average over the game."""
    game_end = GAME_MINUTES * 60
    done_times = {topic_id: run.done for topic_id, run in simulate(priorities_by_lab, RESEARCH_BLACKLIST, LAB_START_MINUTES, GAME_MINUTES).items()
                  if run.done is not None}
    score = 0
    for topic_id, done in done_times.items():
        earns_until = done_times.get(SCOURGE, game_end) if REPLACED_BY_SCOURGE in topic_id else game_end
        score += points_by_topic.get(topic_id, 0) * max(earns_until - done, 0) / game_end
    return score


def find_best_order(first_order: list[str], points_by_topic: dict[str, float]) -> list[str]:
    """Moves one topic at a time, half the time with its prerequisites, and keeps every move that doesn't lose points."""
    rng = random.Random(0)      # the same weights always give the same order
    chains = {topic_id: get_chain(topic_id) for topic_id in first_order}
    order, score = first_order, get_score([first_order], points_by_topic)

    for _ in range(SEARCH_STEPS):
        topic_id = rng.choice(order)
        moved = chains[topic_id] if rng.random() < 0.5 else [topic_id]
        rest = [other_id for other_id in order if other_id not in moved]
        position = rng.randrange(len(rest) + 1)
        new_order = rest[:position] + moved + rest[position:]
        new_score = get_score([new_order], points_by_topic)
        if new_score >= score:
            order, score = new_order, new_score

    return order


def get_topics_started(priorities_by_lab: list[list[str]]) -> list[str]:
    return list(simulate(priorities_by_lab, RESEARCH_BLACKLIST, LAB_START_MINUTES, GAME_MINUTES))


def main():
    points_by_topic = get_points_by_topic()
    candidates = list(dict.fromkeys(link for topic_id in points_by_topic for link in get_chain(topic_id)))

    order_to_beat = [topic_id for topic_id in get_topics_started(RESEARCH_PRIORITIES_BY_LAB) if topic_id in candidates]
    first_order = order_to_beat + [topic_id for topic_id in candidates if topic_id not in order_to_beat]
    best_order = find_best_order(first_order, points_by_topic)
    best_order = [topic_id for topic_id in get_topics_started([best_order]) if topic_id in candidates]

    print("Best order found, ready to paste into `research_simulator.py` or `hq_g4_research.js` as the list of lab 1, with no other lists:\n")
    for topic_id in best_order:
        print(f'    RESEARCHES["{TOPICS_BY_ID[topic_id].name}"].id,')

    print("\nPoints  Scourge done")
    for name, priorities_by_lab in [("FishBot's current order", read_bot_path()["researchPrioritiesByLab"]),
                                    ("your order in research_simulator.py", RESEARCH_PRIORITIES_BY_LAB), ("best order found", [best_order])]:
        scourge = simulate(priorities_by_lab, RESEARCH_BLACKLIST, LAB_START_MINUTES, GAME_MINUTES).get(SCOURGE)
        scourge_done = format_time(scourge.done) if scourge is not None and scourge.done is not None else "never"
        print(f"{get_score(priorities_by_lab, points_by_topic):>6.1f}  {scourge_done:>12}  {name}")

    print()
    print_schedule([best_order])


if __name__ == "__main__":
    main()
