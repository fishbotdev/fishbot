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

# The first test replays a real game (Little Egypt duel, f3_c4, commit a1505e1), so it keeps its own copy of the lists FishBot had then.

from research_simulator import read_bot_path, simulate

PRIORITIES = [
    "R-Wpn-Rocket07-Tank-Killer", "R-Struc-Power", "R-Wpn-Mortar-Damage05", "R-Wpn-Rocket-Damage06", "R-Wpn-Mortar-Damage06",
    "R-Wpn-RocketSlow-Accuracy02", "R-Cyborg-Hvywpn-TK", "R-Wpn-Mortar-ROF", "R-Vehicle-Metals05", "R-Wpn-Rocket-Damage",
    "R-Wpn-Rocket-Accuracy", "R-Vehicle-Metals", "R-Wpn-MG-Damage", "R-Vehicle-Engine",
    "R-Cyborg-Metals06",    # wasn't on the list, but FishBot still filled idle labs with off-list topics then
]
STARTS_IN_GAME = [
    ("5:23", 1, "R-Wpn-Rocket07-Tank-Killer"),
    ("7:35", 1, "R-Struc-Power-Upgrade01c"),
    ("9:47", 1, "R-Wpn-Mortar-Damage05"),
    ("9:55", 2, "R-Wpn-Rocket-Damage06"),
    ("11:35", 3, "R-Wpn-RocketSlow-Accuracy02"),
    ("12:35", 4, "R-Cyborg-Hvywpn-TK"),
    ("13:03", 2, "R-Wpn-Mortar-ROF03"),
    ("13:11", 1, "R-Wpn-Mortar-Damage06"),
    ("14:19", 4, "R-Vehicle-Metals05"),
    ("14:31", 3, "R-Wpn-Rocket-Damage07"),
    ("15:23", 2, "R-Wpn-MG-Damage07"),
    ("16:11", 5, "R-Vehicle-Engine05"),
    ("16:39", 1, "R-Cyborg-Metals06"),
    ("17:35", 3, "R-Wpn-Rocket-Damage08"),
    ("17:51", 4, "R-Vehicle-Metals06"),
]
MAX_ERROR_SECONDS = 30      # the bot also pauses a new lab while its module goes up


def to_seconds(time: str) -> int:
    minutes, seconds = time.split(":")
    return int(minutes) * 60 + int(seconds)


def test_matches_real_game():
    lab_starts = {}
    for time, lab, _ in STARTS_IN_GAME:
        lab_starts.setdefault(lab, to_seconds(time) / 60)

    runs = simulate([PRIORITIES], [lab_starts[lab] for lab in sorted(lab_starts)], 20)

    assert list(runs)[:len(STARTS_IN_GAME)] == [topic_id for _, _, topic_id in STARTS_IN_GAME]
    for time, _, topic_id in STARTS_IN_GAME:
        assert abs(runs[topic_id].start - to_seconds(time)) <= MAX_ERROR_SECONDS, topic_id


def test_each_lab_follows_its_own_list():
    armour, synaptic_link, engine = "R-Vehicle-Metals05", "R-Struc-Research-Upgrade06", "R-Vehicle-Engine05"
    runs = simulate([[armour, engine], [synaptic_link]], [5, 5, 5], 6)
    assert {run.lab: topic_id for topic_id, run in runs.items()} == {1: armour, 2: synaptic_link, 3: engine}


def test_lab_waits_when_nothing_on_its_list_can_start():
    needs_both, bullets, synaptic_link = "R-Wpn-MG-Damage08", "R-Wpn-MG-Damage07", "R-Struc-Research-Upgrade06"
    runs = simulate([[needs_both], [bullets, synaptic_link]], [5, 5], 20)
    assert set(runs) == {needs_both, bullets, synaptic_link}
    assert runs[needs_both].lab == 1 and runs[needs_both].start >= max(runs[bullets].done, runs[synaptic_link].done)


def test_bot_path_can_be_read():
    path = read_bot_path()
    assert all(isinstance(text, str) for priorities in [*path["researchPrioritiesByLab"], path["researchBlacklist"]] for text in priorities)


if __name__ == "__main__":
    test_matches_real_game()
    test_each_lab_follows_its_own_list()
    test_lab_waits_when_nothing_on_its_list_can_start()
    test_bot_path_can_be_read()
    print("All tests passed.")
