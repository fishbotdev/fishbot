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

from research_optimiser import SCOURGE, TOPIC_POINTS, get_chain, get_points_by_topic, get_score

TANK_KILLER = "R-Wpn-Rocket07-Tank-Killer"


def test_chain_lists_prerequisites_first():
    chain = get_chain(SCOURGE)
    assert set(chain) == {TANK_KILLER, "R-Wpn-RocketSlow-Accuracy02", "R-Struc-Research-Upgrade06", "R-Struc-Research-Upgrade07", SCOURGE}
    assert chain.index("R-Struc-Research-Upgrade06") < chain.index("R-Struc-Research-Upgrade07") < chain.index(SCOURGE)


def test_rockets_stop_earning_once_scourge_is_done():
    only_rockets_earn = {TANK_KILLER: 10}
    assert get_score([get_chain(SCOURGE)], only_rockets_earn) < get_score([[TANK_KILLER]], only_rockets_earn)


def test_every_row_matches_a_topic():
    points_by_topic = get_points_by_topic()
    for text in TOPIC_POINTS:
        assert any(text in topic_id for topic_id in points_by_topic), text


if __name__ == "__main__":
    test_chain_lists_prerequisites_first()
    test_rockets_stop_earning_once_scourge_is_done()
    test_every_row_matches_a_topic()
    print("All tests passed.")
