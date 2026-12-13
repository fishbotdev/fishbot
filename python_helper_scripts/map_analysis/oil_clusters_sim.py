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

# Simulates FishBot's oil-capture preprocessing on a real map: oils -> Steps (1-5 oils each); command links Steps at runtime.

import json
import struct
from collections import deque
from math import dist, inf
from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np

MAP_ROOT = Path(__file__).resolve().parents[2] / "tests" / "custom_test_map_packager" / "v4.7.0_base_maps"
DEFAULT_MAP = "3c-Gamma"

WORLD_UNITS_PER_TILE = 128
TILE_TEXTURE_MASK = 0x01FF
TER_WATER, TER_CLIFFFACE = 7, 8

LINK_PATH_MAX = 25
LINK_DETOUR_RATIO = 1.5		# path vs Manhattan gap: a bigger detour means a ridge or cliff sits between the oils
HOME_RADIUS_MAX = 25
HOME_STEP_MAX = 5
STEP_MAX = 2


def load_terrain(map_dir):
	"""Returns terrain[x][y] as WZ terrain types, read from game.map + ttypes.ttp."""
	raw = (map_dir / "game.map").read_bytes()
	version, width, height = struct.unpack_from("<III", raw, 4)
	assert raw[:4] == b"map " and version == 10, f"unsupported map format: {raw[:4]} v{version}"

	ttp = (map_dir / "ttypes.ttp").read_bytes()
	texture_count = struct.unpack_from("<I", ttp, 8)[0]
	texture_types = struct.unpack_from(f"<{texture_count}H", ttp, 12)

	terrain = [[0] * height for _ in range(width)]
	for i in range(width * height):
		texture = struct.unpack_from("<H", raw, 16 + 3 * i)[0] & TILE_TEXTURE_MASK		# each tile: u16 texture + u8 height
		terrain[i % width][i // width] = texture_types[texture]
	return terrain


def to_tile(obj):
	return (int(obj["position"][0] // WORLD_UNITS_PER_TILE), int(obj["position"][1] // WORLD_UNITS_PER_TILE))


def load_oils_and_starts(map_dir):
	"""Returns oil tiles (free oil + pre-placed derricks, like the engine's `derrickPositions`) and {player: start tile}."""
	features = json.loads((map_dir / "feature.json").read_text())
	structures = json.loads((map_dir / "struct.json").read_text())
	free_oil = [to_tile(f) for f in features.values() if f["name"] == "OilResource"]
	derricks = [to_tile(s) for s in structures.values() if s["name"] == "A0ResourceExtractor"]
	oils = sorted(set(free_oil + derricks))

	# shortcut: approximates the engine's startPositions by the truck centroid; switch if a base sits away from its trucks
	trucks_by_player = {}
	for droid in json.loads((map_dir / "droid.json").read_text()).values():
		player = droid.get("startpos", droid.get("player"))
		if isinstance(player, int):
			trucks_by_player.setdefault(player, []).append(to_tile(droid))
	starts = {p: tuple(int(round(np.mean(axis))) for axis in zip(*tiles)) for p, tiles in sorted(trucks_by_player.items())}
	return oils, starts


def path_distances(terrain, start, max_steps=inf):
	"""4-way BFS step counts from `start` over walkable tiles, mirroring `getWalkableTiles()` in `_utils.js`."""
	width, height = len(terrain), len(terrain[0])

	def is_walkable(x, y):
		return 0 < x < width - 1 and 0 < y < height - 1 and terrain[x][y] not in (TER_WATER, TER_CLIFFFACE)

	if not is_walkable(*start):
		start = min(((x, y) for x in range(width) for y in range(height) if is_walkable(x, y)), key=lambda t: dist(t, start))

	steps = [[inf] * height for _ in range(width)]
	steps[start[0]][start[1]] = 0
	queue = deque([start])
	while queue:
		x, y = queue.popleft()
		if steps[x][y] == max_steps:
			continue
		for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
			if is_walkable(nx, ny) and steps[nx][ny] == inf:
				steps[nx][ny] = steps[x][y] + 1
				queue.append((nx, ny))
	return steps


def build_steps(terrain, oils, start, steps_from_base, home_radius):
	"""Returns (steps, unreachable oils); a step is a list of oil tiles, every pair of which is linked by a short ground path."""
	reachable = [o for o in oils if steps_from_base[o[0]][o[1]] < inf]

	links = {}
	for a in reachable:
		local = path_distances(terrain, a, LINK_PATH_MAX)
		for b in reachable:
			length = local[b[0]][b[1]]
			if a < b and length <= LINK_PATH_MAX and length <= LINK_DETOUR_RATIO * (abs(a[0] - b[0]) + abs(a[1] - b[1])):
				links[(a, b)] = length

	def is_linked(x, y):
		return (min(x, y), max(x, y)) in links

	# Complete linkage, shortest link first: two steps merge only if every cross pair is linked and the result fits the cap
	step_of = {o: [o] for o in reachable}
	for a, b in sorted(links, key=links.get):
		step_a, step_b = step_of[a], step_of[b]
		merged = step_a + step_b
		IS_HOME = all(dist(o, start) <= home_radius for o in merged)
		if step_a is step_b or len(merged) > (HOME_STEP_MAX if IS_HOME else STEP_MAX):
			continue
		if all(is_linked(x, y) for x in step_a for y in step_b):
			for o in merged:
				step_of[o] = merged

	steps = sorted({id(s): s for s in step_of.values()}.values(), key=lambda s: min(steps_from_base[o[0]][o[1]] for o in s))
	assert sorted(o for s in steps for o in s) == sorted(reachable), "every reachable oil belongs to exactly one step"
	return steps, [o for o in oils if o not in step_of]


def centroid(tiles):
	return tuple(np.mean(tiles, axis=0))


def plot_start(ax, terrain, start, steps, unreachable, home_radius, title):
	grid = np.array(terrain).T
	background = np.select([grid == TER_WATER, grid == TER_CLIFFFACE], [0, 1], default=2)
	ax.imshow(background, cmap=plt.matplotlib.colors.ListedColormap(["#9cc3e6", "#5a5a5a", "#efe9dc"]), origin="upper")
	ax.add_patch(plt.Circle(start, home_radius, fill=False, ls="--", lw=0.8, color="red"))

	colours = plt.cm.tab10.colors
	for s, step in enumerate(steps):
		colour = colours[s % len(colours)]
		cx, cy = centroid(step)
		loop = sorted(step, key=lambda o: np.arctan2(o[1] - cy, o[0] - cx))
		if len(step) == 1:
			ax.scatter(*step[0], s=260, color=colour, alpha=0.35, linewidths=0)
		else:
			ax.add_patch(plt.Polygon(loop, closed=True, color=colour, alpha=0.35, lw=12, joinstyle="round", capstyle="round"))
		ax.scatter(*zip(*step), color=colour, s=22, edgecolors="black", linewidths=0.5, zorder=3)
		ax.annotate(str(len(step)), (cx, cy), xytext=(6, 6), textcoords="offset points", fontsize=7, color=colour, weight="bold")

	if unreachable:
		ax.scatter(*zip(*unreachable), marker="x", color="grey", s=30, label="unreachable by ground")
		ax.legend(loc="lower right", fontsize=7)
	ax.scatter(*start, marker="*", color="red", s=180, edgecolors="black", zorder=4)
	ax.set_title(title, fontsize=9)
	ax.set_xticks([])
	ax.set_yticks([])


def simulate(map_name):
	"""Builds the figure (one panel per start position) and prints each start's steps."""
	map_dir = MAP_ROOT / map_name
	terrain = load_terrain(map_dir)
	oils, starts = load_oils_and_starts(map_dir)
	home_radius = min(HOME_RADIUS_MAX, len(terrain) / 2, len(terrain[0]) / 2)

	fig, axes = plt.subplots(1, len(starts), figsize=(6 * len(starts), 6), squeeze=False)
	for ax, (player, start) in zip(axes[0], starts.items()):
		steps, unreachable = build_steps(terrain, oils, start, path_distances(terrain, start), home_radius)
		sizes = "/".join(str(len(s)) for s in steps)
		plot_start(ax, terrain, start, steps, unreachable, home_radius, f"{map_name} - start {player}: {len(steps)} steps ({sizes})")

		print(f"\n{map_name} start {player} @ {start}")
		for s, step in enumerate(steps):
			print(f"  step {s + 1}: {step}")
		if unreachable:
			print(f"  unreachable: {unreachable}")

	fig.suptitle(f"Oil capture steps (dashed circle = home radius {home_radius:g}, up to {HOME_STEP_MAX} per step inside, {STEP_MAX} outside)", fontsize=10)
	fig.tight_layout()
	return fig


def main():
	maps = sorted(d.name for d in MAP_ROOT.iterdir() if (d / "game.map").exists())
	for i, name in enumerate(maps):
		print(f"{i:>2}: {name}")
	choice = input(f"Map number (Enter = {DEFAULT_MAP}): ").strip()
	simulate(maps[int(choice)] if choice else DEFAULT_MAP)
	plt.show()


if __name__ == "__main__":
	main()
