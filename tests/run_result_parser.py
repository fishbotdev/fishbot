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

import pandas as pd
import re
from pathlib import Path
import json
import io
import sys
import contextlib
from collections import defaultdict


#
# Test map folders are named "<players>c-<base name>", where <players> is one
# more than the real player count (the packager adds a spectator slot).
# The base name is the map folder, not the name the game shows in its map list.
#
MAP_DISPLAY_NAMES = {
    "DustyMaze": "DustyMaze (2P)",
    "DustyMaze-2v2": "DustyMaze-2v2",
    "DustyMaze-FFA": "DustyMaze-FFA",
    "Entropy": "Entropy",
    "Gamma": "Gamma",
    "Melting": "Melting",
    "Monocot_i": "Monocot",
    "Roughness": "Roughness",
    "Thales": "Thales",
    "Vision": "Vision",
    "WindFury": "Sk-WindFury",
    "bananas": "Sk-Bananas",
    "basingstoke": "Sk-Basingstoke",
    "beggarskanyon": "Sk-BeggarsKanyon",
    "bloat": "Bloat",
    "clover": "Sk-Clover",
    "cockate": "Sk-Cockate",
    "cockpit": "Sk-Cockpit",
    "concreteplayground": "Sk-Concrete",
    "fishnet": "Sk-FishNets",
    "greatrift": "Sk-GreatRift",
    "gridlock": "Sk-Gridlock",
    "hidensneak": "Sk-HideNSneak",
    "highground": "Sk-HighGround",
    "littleegypt": "Sk-LittleEgypt",
    "manhattan": "Sk-Manhattan",
    "mizamaze": "Sk-MizaMaze",
    "mountain": "Sk-Mountain",
    "pyramidal": "Sk-Pyramidal",
    "rollinghills": "Sk-RollingHills",
    "rush": "Sk-Rush",
    "rush2": "Sk-Rush2",
    "sandcastles": "Sk-SandCastles",
    "startup": "Sk-Startup",
    "thepit": "Sk-ThePit",
    "urban-chaos": "Sk-Urban-Chaos",
    "urbanchasm": "Sk-UrbanChasm",
    "urbanduel": "Sk-UrbanDuel",
    "valleyofdeath": "Sk-Valley",
    "wheeloffortune": "Sk-Wheel",
    "yinyang": "Sk-YinYang",
    "ziggurat": "Sk-Ziggurat",
}

NO_RESULT = "-"


def read_json(path: Path) -> dict:
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def parse_test_results(test_file_path: Path) -> dict:
    """
    Parse a single test result (.jsonl).

    Returns
    -------
    dict
        {
            "games": 40,
            "wins": 40,
            "win_rate": 1.0,
        }
    """

    df = pd.read_json(test_file_path, lines=True)

    wins = 0
    games = 0

    for _, match_df in df.groupby("match_id"):

        search_result = match_df[
            match_df["name"].str.contains("Fis")
        ]

        if search_result.empty:
            print(f"'Fis' not found in: {test_file_path.resolve()}")
            break

        fishbot_row = search_result.iloc[0]

        if not fishbot_row["defeated"]:
            wins += 1

        games += 1

    return {
        "games": games,
        "wins": wins,
        "win_rate": wins / games if games else 0.0,
    }


def parse_all_results(
    *,
    base_manifest: dict,
    test_results_folder: Path,
) -> list[dict]:
    """
    Parses every completed test.

    Returns
    -------
    list[dict]

    Example entry:
    {
        "test_id": "00042",

        "test_type": "duel",
        "map_name": "3c-highground",
        "fishbot_position": 1,
        "opponent_position": 2,
        "config_file": "...",

        "games": 40,
        "wins": 39,
        "win_rate": 0.975,
    }
    """

    parsed_tests = []

    for test_id, metadata in base_manifest["tests"].items():

        result_file = test_results_folder / f"{test_id}.jsonl"

        if not result_file.exists():
            continue

        stats = parse_test_results(result_file)

        parsed_tests.append({
            "test_id": test_id,
            **metadata,
            **stats,
        })

    return parsed_tests


def group_tests_by_map(parsed_tests: list[dict]) -> dict:
    """
    Groups parsed test results by map and test type.

    Returns
    -------
    dict

        {
            "3c-highground": {
                "duel": [
                    {...},
                    {...},
                ],
                "ffa": [
                    {...},
                    {...},
                    {...},
                ],
            },

            "5c-cockpit": {
                ...
            },
        }
    """

    grouped = defaultdict(
        lambda: {
            "duel": [],
            "ffa": [],
        }
    )

    for map_results in grouped.values():

        map_results["ffa"].sort(
            key=lambda t: t["fishbot_position"]
        )

        map_results["duel"].sort(
            key=lambda t: (
                t["fishbot_position"],
                t["opponent_position"],
            )
        )

    for test in parsed_tests:
        grouped[test["map_name"]][test["test_type"]].append(test)

    return dict(grouped)


def make_bar(win_rate: float, *, length: int = 20) -> str:
    filled = round(win_rate * length)
    return "█" * filled + "░" * (length - filled)


def summarise_tests(test_list: list[dict]) -> dict | None:

    if not test_list:
        return None

    wins = sum(test["wins"] for test in test_list)
    games = sum(test["games"] for test in test_list)

    return {
        "wins": wins,
        "games": games,
        "win_rate": wins / games if games else 0.0,
    }


def print_mode_summary(
    mode_name: str,
    tests: list[dict],
) -> None:

    if not tests:
        return

    summary = summarise_tests(tests)
    worst = min(tests, key=lambda t: t["win_rate"])

    print(
        f"{mode_name:<5}"
        f"{summary['wins']:>4}/{summary['games']:<4}"
        f" ({summary['win_rate']*100:>3.0f}%)  "
        f"[{make_bar(summary['win_rate'])}]"
    )

    print(
        f"  Worst"
        f"{worst['wins']:>4}/{worst['games']:<4}"
        f" ({worst['win_rate']*100:>3.0f}%)  "
        f"[{make_bar(worst['win_rate'])}]"
    )

    print(
        f"  Config "
        f"{worst['config_file']}"
    )


def print_map_summary(grouped_results: dict[str, dict]) -> None:

    #
    # Sort maps by their weakest individual test.
    #
    ranked_maps = []

    for map_name, modes in grouped_results.items():

        all_tests = modes["duel"] + modes["ffa"]

        if not all_tests:
            continue

        ranked_maps.append((
            min(test["win_rate"] for test in all_tests),
            map_name,
        ))

    ranked_maps.sort()

    #
    # Print report.
    #
    for _, map_name in ranked_maps:

        duel_tests = grouped_results[map_name]["duel"]
        ffa_tests = grouped_results[map_name]["ffa"]

        print("-" * 60)
        print(map_name)
        print()

        print_mode_summary("Duel", duel_tests)

        if duel_tests and ffa_tests:
            print()

        print_mode_summary("FFA", ffa_tests)

        print()


def split_map_name(map_name: str) -> tuple[int, str]:
    """Splits a test map name into its real player count and its README display name."""

    match = re.fullmatch(r"(\d+)c-(.+)", map_name)

    if not match:
        return 0, map_name

    test_map_players = int(match.group(1))
    base_name = match.group(2)

    return (
        test_map_players - 1,
        MAP_DISPLAY_NAMES.get(base_name, base_name),
    )


def format_win_rate(summary: dict | None) -> str:

    if not summary:
        return NO_RESULT

    return f"{summary['win_rate'] * 100:.0f}%"


def print_readme_table(grouped_results: dict[str, dict]) -> None:
    """Prints one markdown table per player count, ready to paste into README.md."""

    rows_by_players = defaultdict(list)

    for map_name, modes in grouped_results.items():

        players, display_name = split_map_name(map_name)

        rows_by_players[players].append((
            display_name,
            format_win_rate(summarise_tests(modes["duel"])),
            format_win_rate(summarise_tests(modes["ffa"])),
        ))

    for players in sorted(rows_by_players):

        print(f"### {players} player (T2-NoScav)")

        print("| Map | Duel | FFA |")
        print("| --- | :---: | :---: |")

        rows = sorted(
            rows_by_players[players],
            key=lambda row: row[0].lower(),
        )

        for display_name, duel_rate, ffa_rate in rows:
            print(f"| `{display_name}` | {duel_rate} | {ffa_rate} |")

        print()



class ConsoleRecorder:
    """
    A stdout stand-in that mirrors every write into an in-memory buffer.

    The console still receives the output as it is produced; the buffer keeps
    a byte-for-byte copy of it, so it can be dumped to a file afterwards.
    """

    def __init__(self, stream):
        self._stream = stream
        self._buffer = io.StringIO()

    def write(self, text: str) -> int:
        written = self._stream.write(text)
        self._buffer.write(text)
        return written

    def flush(self) -> None:
        self._stream.flush()

    def isatty(self) -> bool:
        return self._stream.isatty()

    @property
    def text(self) -> str:
        return self._buffer.getvalue()


def write_console_dump(path: Path, console_output: str) -> None:
    """Writes the recorded console output verbatim."""
    with open(path, "w", encoding="utf-8", newline="") as f:
        f.write(console_output)


def confirm_console_dump(path: Path) -> bool:
    """
    Asks whether the printed report should be saved.

    Only "y" (or "yes") saves; anything else - including a closed stdin, so
    that piping the report somewhere never blocks - skips the dump.
    """

    try:
        answer = input(f"\nSave console output to '{path.name}'? [y/N] ")
    except (EOFError, KeyboardInterrupt):
        print()
        return False

    return answer.strip().lower() in ("y", "yes")


def print_report(
    *,
    base_manifest: dict,
    test_results_folder: Path,
) -> None:

    parsed_tests = parse_all_results(
        base_manifest=base_manifest,
        test_results_folder=test_results_folder,
    )

    grouped_results = group_tests_by_map(parsed_tests)

    print_map_summary(grouped_results)

    print("-" * 60)
    print("README.md table")
    print()

    print_readme_table(grouped_results)


if __name__ == "__main__":

    BASE_MANIFEST_PATH = Path.cwd() / "base_manifest.json"
    base_manifest = read_json(BASE_MANIFEST_PATH)

    COMMIT_SHA = "a92ad09367b14890637663b23613ebd9a8098755"
    SHORT_SHA = COMMIT_SHA[:7]

    TEST_RESULTS_PATH = Path.cwd() / "results" / SHORT_SHA

    RUN_BASE_MANIFEST_PATH = TEST_RESULTS_PATH / "base_manifest.json"
    if RUN_BASE_MANIFEST_PATH.exists():
        base_manifest = read_json(RUN_BASE_MANIFEST_PATH)
    else:
        print(f"No base_manifest.json in {TEST_RESULTS_PATH.name} (run before it was kept): labelling with the current base_manifest.json\n")

    console_recorder = ConsoleRecorder(sys.stdout)

    with contextlib.redirect_stdout(console_recorder):
        print_report(
            base_manifest=base_manifest,
            test_results_folder=TEST_RESULTS_PATH,
        )

    #
    # Only reached once the console output completed without error, so the
    # dump always matches what the console just showed.
    #
    # The prompt itself is printed outside the recording, and so is never part
    # of the dump. Handy when parsing a test run that is still in progress.
    #
    dump_path = Path.cwd() / f"{SHORT_SHA}.txt"

    if confirm_console_dump(dump_path):
        write_console_dump(dump_path, console_recorder.text)
        print(f"Saved {dump_path}")
    else:
        print("Not saved.")