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

# Plots every oil-accounting log pasted into `.claude/oil-accounting/*.txt` to a PNG beside it.

import re
from pathlib import Path

import matplotlib.pyplot as plt
from matplotlib.ticker import MultipleLocator

LOG_DIR = Path(__file__).resolve().parents[2] / ".claude" / "oil-accounting"
OIL_LINE = re.compile(r"F(\d+):\s+(\d+):(\d+):\s+oil (income=.*)")
BLOCK_MINUTES = 20 / 60     # FishBot's accounting period
DERRICKS_PER_POWER_GENERATOR = 4

INK, INK_SECONDARY, GRIDLINE, BASELINE = "#191919", "#666666", "#e7e7e7", "#c2c2c2"
SERIES_COLOURS = {"income": "#257de0", "expenditure": "#f47230", "bank": "#00b894", "queued": "#f2a600"}


def read_oil_lines(path: Path) -> dict[str, list[dict[str, float]]]:
    """Returns each FishBot player's `oil` lines as rows of {'minutes', 'income', 'expenditure', 'bank', 'queued', 'derricks'}."""
    rows_by_player = {}
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        match = OIL_LINE.match(line.strip())
        if match:
            player, mins, secs, fields = match.groups()
            row = {key: float(value) for key, value in (field.split("=") for field in fields.split())}
            row["minutes"] = int(mins) + int(secs) / 60
            rows_by_player.setdefault(player, []).append(row)
    return rows_by_player


def style_panel(ax, y_label: str) -> None:
    ax.set_ylabel(y_label, color=INK_SECONDARY)
    ax.grid(axis="y", color=GRIDLINE, linewidth=0.8)
    ax.set_axisbelow(True)
    ax.tick_params(colors=INK_SECONDARY, length=0)
    for side in ("top", "right"):
        ax.spines[side].set_visible(False)
    for side in ("left", "bottom"):
        ax.spines[side].set_color(BASELINE)


def plot_series_pair(ax, minutes: list[float], rows: list[dict[str, float]], keys: tuple[str, str], is_flow: bool) -> None:
    """Flows cover the 20 s block ending at each sample, so they are drawn as steps; stocks are point readings."""
    lower_at_end = min(keys, key=lambda key: rows[-1][key])
    for key in keys:
        values = [row[key] for row in rows]
        if is_flow:
            first_block_start = minutes[0] - BLOCK_MINUTES
            ax.step([first_block_start] + minutes, [values[0]] + values, where="pre", color=SERIES_COLOURS[key], linewidth=2, label=key)
        else:
            ax.plot(minutes, values, color=SERIES_COLOURS[key], linewidth=2, label=key)
        ax.annotate(key, (minutes[-1], values[-1]), xytext=(6, 0), textcoords="offset points",
                    va="top" if key == lower_at_end else "bottom", color=INK_SECONDARY, fontsize=9)
    ax.legend(loc="upper right", frameon=False, labelcolor=INK_SECONDARY, ncols=2)


def plot_player(path: Path, player: str, rows: list[dict[str, float]]) -> Path:
    minutes = [row["minutes"] for row in rows]
    fig, (flow_ax, stock_ax, derrick_ax) = plt.subplots(3, 1, sharex=True, figsize=(11, 8), height_ratios=[3, 2, 1])

    plot_series_pair(flow_ax, minutes, rows, ("income", "expenditure"), is_flow=True)
    flow_ax.axhline(0, color=BASELINE, linewidth=0.8)
    style_panel(flow_ax, "Power per 20 s block")

    plot_series_pair(stock_ax, minutes, rows, ("bank", "queued"), is_flow=False)
    style_panel(stock_ax, "Power")

    derrick_ax.plot(minutes, [row["derricks"] for row in rows], color=INK, linewidth=2)
    derrick_ax.yaxis.set_major_locator(MultipleLocator(DERRICKS_PER_POWER_GENERATOR))
    derrick_ax.set_ylim(bottom=0)
    style_panel(derrick_ax, "Connected\nderricks")
    derrick_ax.set_xlabel("Game time (min)", color=INK_SECONDARY)

    fig.suptitle(f"{path.stem}: FishBot (player {player}) oil accounting", color=INK, x=0.07, ha="left")
    fig.tight_layout()

    png_path = path.with_name(f"{path.stem}_F{player}.png")
    fig.savefig(png_path, dpi=150)
    plt.close(fig)
    return png_path


if __name__ == "__main__":
    plt.rcParams["font.family"] = ["Segoe UI", "sans-serif"]
    for log_path in sorted(LOG_DIR.glob("*.txt")):
        for player, rows in read_oil_lines(log_path).items():
            print(f"Saved {plot_player(log_path, player, rows)}")
