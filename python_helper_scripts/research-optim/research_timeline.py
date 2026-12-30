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

# Plan research by hand: drag topics from the list onto a lab's timeline, then copy the order out. Hit Run to open the window.
# The labs, game length and starting order come from `research_simulator.py`.

import ctypes
import math
import tkinter as tk
from tkinter import ttk
from types import SimpleNamespace

from research_simulator import (GAME_MINUTES, LAB_POINTS_PER_SECOND, LAB_START_MINUTES, RESEARCH_BLACKLIST, RESEARCH_PRIORITIES,
                                T2_START_TOPICS, TOPICS_LEFT, format_time, run_labs, simulate)

TOPICS_BY_ID = {topic.id: topic for topic in TOPICS_LEFT}
GAME_SECONDS = GAME_MINUTES * 60

PIXELS_PER_MINUTE = 34
ROW_HEIGHT = 92
AXIS_HEIGHT = 26
INK, INK_SECONDARY, GRIDLINE, BLOCKED_FILL, SURFACE, ERROR = "#191919", "#666666", "#e7e7e7", "#efefef", "#ffffff", "#c22f30"
CATEGORIES = [      # the first one whose prefix matches a topic's id
    ("Economy and labs", "#257de0", ("R-Struc-Power", "R-Struc-Research", "R-Struc-Factory")),
    ("Weapons", "#f47230", ("R-Wpn",)),
    ("Vehicles and cyborgs", "#00b894", ("R-Vehicle", "R-Cyborg", "R-Sys-Autorepair")),
    ("Other", "#9c9c9c", ("",)),
]


"""
PLAN
A plan is one queue of topic ids per lab. Labs work through their own queue and wait for prerequisites rather than skip ahead.
"""

def load_queues(priorities: list[str]) -> list[list[str]]:
    """Returns what each lab would research if FishBot used this list."""
    runs = simulate(priorities, RESEARCH_BLACKLIST, LAB_START_MINUTES, GAME_MINUTES).values()
    return [[run.topic.id for run in runs if run.lab == i + 1] for i in range(len(LAB_START_MINUTES))]


def run_plan(queues: list[list[str]]) -> dict[str, SimpleNamespace]:
    def choose_topic(lab_index, available, runs):
        next_id = next((topic_id for topic_id in queues[lab_index] if topic_id not in runs), None)
        return next((topic for topic in available if topic.id == next_id), None)

    # Long enough for one lab to research everything by itself, so any topic that hasn't started by then never will
    planned_points = sum(TOPICS_BY_ID[topic_id].researchPoints for queue in queues for topic_id in queue)
    minutes_needed = math.ceil(max(LAB_START_MINUTES) + planned_points / LAB_POINTS_PER_SECOND / 60) + 1
    return run_labs(choose_topic, LAB_START_MINUTES, minutes_needed)


def get_problem(queues: list[list[str]], runs: dict[str, SimpleNamespace]) -> str | None:
    """Explains why a plan can't be researched, or returns None if it can."""
    planned = [topic_id for queue in queues for topic_id in queue]
    for topic_id in planned:
        missing = [TOPICS_BY_ID[required_id].name for required_id in TOPICS_BY_ID[topic_id].requiredResearch
                   if required_id not in T2_START_TOPICS and required_id not in planned]
        if missing:
            return f"{TOPICS_BY_ID[topic_id].name} needs {' and '.join(missing)} on the timeline."
    stuck = next((topic_id for topic_id in planned if topic_id not in runs), None)
    return f"{TOPICS_BY_ID[stuck].name} would wait forever for a topic queued behind it." if stuck is not None else None


def get_priorities(runs: dict[str, SimpleNamespace]) -> list[str]:
    """Returns the plan as one list, in the order the topics start."""
    return sorted(runs, key=lambda topic_id: (runs[topic_id].start, runs[topic_id].lab))


def find_deviation(runs: dict[str, SimpleNamespace]) -> SimpleNamespace | None:
    """Returns the first run which FishBot would start at another time if it were given the plan as its list."""
    priorities = get_priorities(runs)
    bot_runs = simulate(priorities, RESEARCH_BLACKLIST, LAB_START_MINUTES, GAME_MINUTES)
    planned_runs = [runs[topic_id] for topic_id in priorities if runs[topic_id].start < GAME_SECONDS]
    return next((run for run in planned_runs if run.topic.id not in bot_runs or bot_runs[run.topic.id].start != run.start), None)


def get_category(topic_id: str) -> tuple[str, str]:
    return next((name, colour) for name, colour, prefixes in CATEGORIES if topic_id.startswith(prefixes))


def lighten(colour: str) -> str:
    return "#" + "".join(f"{int(int(colour[i:i + 2], 16) * 0.3 + 255 * 0.7):02x}" for i in (1, 3, 5))


"""
WINDOW
"""

class ResearchTimeline:
    def __init__(self, root: tk.Tk):
        self.root = root
        self.scale = root.winfo_fpixels("1i") / 96
        self.pixels_per_second = PIXELS_PER_MINUTE * self.scale / 60
        self.row_height = ROW_HEIGHT * self.scale
        self.axis_height = AXIS_HEIGHT * self.scale
        self.queues = load_queues(RESEARCH_PRIORITIES)
        self.runs = {}
        self.dragged_id = None

        root.title("FishBot research timeline")
        root.configure(background=SURFACE)
        self.build_topic_list()
        self.build_timeline()
        self.floating_label = tk.Label(root, background=INK, foreground=SURFACE, font=("Segoe UI", 9), justify="left", padx=8, pady=4)
        self.show_plan()

    def build_topic_list(self) -> None:
        frame = tk.Frame(self.root, background=SURFACE)
        frame.pack(side="left", fill="y", padx=(10, 0), pady=10)

        tk.Label(frame, text="Search (also finds blacklisted topics)", font=("Segoe UI", 10, "bold"), background=SURFACE).pack(anchor="w")
        self.search_text = tk.StringVar()
        self.search_text.trace_add("write", lambda *_: self.fill_topic_list())
        ttk.Entry(frame, textvariable=self.search_text).pack(fill="x", pady=(2, 6))

        ttk.Style().configure("Treeview", rowheight=int(22 * self.scale), font=("Segoe UI", 9))
        self.topic_list = ttk.Treeview(frame, columns=["power"], selectmode="browse")
        self.topic_list.heading("#0", text="Drag a topic onto a lab", anchor="w")
        self.topic_list.heading("power", text="Power", anchor="e")
        self.topic_list.column("#0", width=int(310 * self.scale))
        self.topic_list.column("power", width=int(56 * self.scale), anchor="e", stretch=False)
        self.topic_list.tag_configure("not_ready", foreground="#a0a0a0")
        scrollbar = ttk.Scrollbar(frame, command=self.topic_list.yview)
        self.topic_list.configure(yscrollcommand=scrollbar.set)
        scrollbar.pack(side="right", fill="y")
        self.topic_list.pack(side="left", fill="both", expand=True)
        for name, _, _ in CATEGORIES:
            self.topic_list.insert("", "end", iid=name, text=name, open=True)

        self.topic_list.bind("<ButtonPress-1>", lambda event: self.start_drag(self.topic_list.identify_row(event.y)))
        self.topic_list.bind("<B1-Motion>", self.drag)
        self.topic_list.bind("<ButtonRelease-1>", self.drop)

    def build_timeline(self) -> None:
        frame = tk.Frame(self.root, background=SURFACE)
        frame.pack(side="left", fill="both", expand=True, padx=10, pady=10)

        toolbar = tk.Frame(frame, background=SURFACE)
        toolbar.pack(fill="x", pady=(0, 8))
        ttk.Button(toolbar, text="Copy order", command=self.copy_order).pack(side="left")
        ttk.Button(toolbar, text="Reload from simulator", command=lambda: self.replace_plan(load_queues(RESEARCH_PRIORITIES))).pack(side="left", padx=6)
        ttk.Button(toolbar, text="Clear", command=lambda: self.replace_plan([[] for _ in LAB_START_MINUTES])).pack(side="left")
        for name, colour, _ in reversed(CATEGORIES):
            tk.Label(toolbar, text=name, background=SURFACE, foreground=INK_SECONDARY, font=("Segoe UI", 9)).pack(side="right", padx=(3, 10))
            tk.Frame(toolbar, background=colour, width=int(12 * self.scale), height=int(12 * self.scale)).pack(side="right")

        self.status = tk.Label(frame, background=SURFACE, font=("Segoe UI", 10), anchor="w", justify="left")
        self.status.pack(side="bottom", fill="x", pady=(8, 0))
        scrollbar = ttk.Scrollbar(frame, orient="horizontal")
        scrollbar.pack(side="bottom", fill="x")

        height = int(self.axis_height + self.row_height * len(LAB_START_MINUTES)) + 1
        lab_names = tk.Canvas(frame, width=int(48 * self.scale), height=height, background=SURFACE, highlightthickness=0)
        lab_names.pack(side="left", anchor="n")
        for i in range(len(LAB_START_MINUTES)):
            lab_names.create_text(0, self.axis_height + self.row_height * (i + 0.5), text=f"Lab {i + 1}", anchor="w", fill=INK, font=("Segoe UI", 10, "bold"))

        self.canvas = tk.Canvas(frame, height=height, background=SURFACE, highlightthickness=0, xscrollcommand=scrollbar.set)
        self.canvas.pack(side="left", anchor="n", fill="x", expand=True)
        scrollbar.configure(command=self.canvas.xview)

        self.canvas.bind("<ButtonPress-1>", lambda event: self.start_drag(self.get_topic_at(event)))
        self.canvas.bind("<B1-Motion>", self.drag)
        self.canvas.bind("<ButtonRelease-1>", self.drop)
        self.canvas.bind("<Motion>", self.show_details)
        self.canvas.bind("<Leave>", lambda _: self.floating_label.place_forget())
        self.canvas.bind("<MouseWheel>", lambda event: self.canvas.xview_scroll(-event.delta // 40, "units"))

    def show_plan(self) -> None:
        self.runs = run_plan(self.queues)
        self.draw_timeline()
        self.fill_topic_list()

        deviation = find_deviation(self.runs)
        if deviation is None:
            self.show_status("FishBot would follow this plan exactly.", INK_SECONDARY)
        else:
            self.show_status(f"FishBot would stray from this plan at {format_time(deviation.start)} ({deviation.topic.name}): "
                             "it has one list for all labs, so a free lab takes the next topic it can start.", INK_SECONDARY)

    def show_status(self, text: str, colour: str) -> None:
        self.status.configure(text=text, foreground=colour)

    def get_row_top(self, lab_index: int) -> float:
        return self.axis_height + self.row_height * lab_index

    def draw_timeline(self) -> None:
        self.canvas.delete("all")
        end = max([GAME_SECONDS] + [run.done for run in self.runs.values()]) + 5 * 60
        width, bottom = end * self.pixels_per_second, self.get_row_top(len(LAB_START_MINUTES))
        self.canvas.configure(scrollregion=(0, 0, width, bottom))

        for lab_index, start_minutes in enumerate(LAB_START_MINUTES):
            top = self.get_row_top(lab_index)
            opens_at = start_minutes * 60 * self.pixels_per_second
            self.canvas.create_rectangle(0, top + 2, opens_at, top + self.row_height - 2, fill=BLOCKED_FILL, outline="")
            self.canvas.create_text(opens_at / 2, top + self.row_height / 2, text="not built yet", fill=INK_SECONDARY, font=("Segoe UI", 9))
            self.canvas.create_line(0, top + self.row_height, width, top + self.row_height, fill=GRIDLINE)
        for minute in range(0, end // 60, 5):
            x = minute * 60 * self.pixels_per_second
            self.canvas.create_line(x, self.axis_height, x, bottom, fill=GRIDLINE)
            self.canvas.create_text(x + 3, self.axis_height / 2, text=f"{minute} min", anchor="w", fill=INK_SECONDARY, font=("Segoe UI", 9))

        for run in self.runs.values():
            self.draw_run(run)

        game_end = GAME_SECONDS * self.pixels_per_second
        self.canvas.create_line(game_end, 0, game_end, bottom, fill=INK, dash=(4, 3))
        self.canvas.create_text(game_end - 4, self.axis_height / 2, text="game ends", anchor="e", fill=INK, font=("Segoe UI", 9, "bold"))

    def draw_run(self, run: SimpleNamespace) -> None:
        _, colour = get_category(run.topic.id)
        left, right = run.start * self.pixels_per_second + 1, run.done * self.pixels_per_second - 1
        top, bottom = self.get_row_top(run.lab - 1) + 2, self.get_row_top(run.lab) - 2
        stripe_width = 4 * self.scale
        self.canvas.create_rectangle(left, top, right, bottom, fill=lighten(colour), outline="")
        self.canvas.create_rectangle(left, top, left + stripe_width, bottom, fill=colour, outline="")

        # Drops words until the name fits its block; the full name is in the hover label
        words = run.topic.name.split()
        text_width = right - left - stripe_width - 6
        label = self.canvas.create_text(left + stripe_width + 3, (top + bottom) / 2, text=run.topic.name, width=max(text_width, 1), anchor="w",
                                        fill=INK, font=("Segoe UI", 8))
        while words:
            text_left, text_top, text_right, text_bottom = self.canvas.bbox(label)
            if text_bottom - text_top <= bottom - top and text_right - text_left <= text_width + 4:
                return
            words.pop()
            self.canvas.itemconfigure(label, text=" ".join(words) + "…")
        self.canvas.delete(label)

    def fill_topic_list(self) -> None:
        search_text = self.search_text.get().strip().lower()
        researchable = T2_START_TOPICS | set(self.runs)
        for name, _, _ in CATEGORIES:
            self.topic_list.delete(*self.topic_list.get_children(name))

        rows = []
        for topic in TOPICS_LEFT:
            IS_BLACKLISTED = any(text in topic.id for text in RESEARCH_BLACKLIST)
            HIDDEN = IS_BLACKLISTED if search_text == "" else search_text not in f"{topic.name} {topic.id}".lower()
            if topic.id not in self.runs and not HIDDEN:
                rows.append((not researchable.issuperset(topic.requiredResearch), topic.name, topic))
        for not_ready, name, topic in sorted(rows, key=lambda row: row[:2]):
            self.topic_list.insert(get_category(topic.id)[0], "end", iid=topic.id, text=name, values=[topic.researchPower],
                                   tags=["not_ready"] if not_ready else [])

    def get_canvas_position(self, event: tk.Event) -> tuple[float, int] | None:
        """Returns the (time, lab index) under the mouse, or None if it isn't over a lab."""
        x, y = event.x_root - self.canvas.winfo_rootx(), event.y_root - self.canvas.winfo_rooty()
        lab_index = math.floor((y - self.axis_height) / self.row_height)
        if not 0 <= x < self.canvas.winfo_width() or not 0 <= lab_index < len(LAB_START_MINUTES):
            return None
        return self.canvas.canvasx(x) / self.pixels_per_second, lab_index

    def get_topic_at(self, event: tk.Event) -> str:
        position = self.get_canvas_position(event)
        if position is None:
            return ""
        time, lab_index = position
        return next((topic_id for topic_id in self.queues[lab_index] if self.runs[topic_id].start <= time < self.runs[topic_id].done), "")

    def get_drop_target(self, event: tk.Event) -> tuple[int, int] | None:
        """Returns the (lab index, place in its queue) under the mouse, or None if it isn't over a lab."""
        position = self.get_canvas_position(event)
        if position is None:
            return None
        time, lab_index = position
        others = [self.runs[topic_id] for topic_id in self.queues[lab_index] if topic_id != self.dragged_id]
        return lab_index, sum((run.start + run.done) / 2 < time for run in others)

    def place_floating_label(self, event: tk.Event, text: str) -> None:
        self.floating_label.configure(text=text)
        x = event.x_root - self.root.winfo_rootx() + 14
        y = event.y_root - self.root.winfo_rooty() + 14
        self.floating_label.place(x=min(x, self.root.winfo_width() - self.floating_label.winfo_reqwidth()), y=y)
        self.floating_label.lift()

    def show_details(self, event: tk.Event) -> None:
        topic_id = self.get_topic_at(event)
        if topic_id == "":
            self.floating_label.place_forget()
            return
        run = self.runs[topic_id]
        self.place_floating_label(event, f"{run.topic.name}\n{format_time(run.start)} to {format_time(run.done)}, {run.topic.researchPower} power\n{topic_id}")

    def start_drag(self, topic_id: str) -> None:
        self.dragged_id = topic_id if topic_id in TOPICS_BY_ID else None

    def drag(self, event: tk.Event) -> None:
        if self.dragged_id is None:
            return
        target = self.get_drop_target(event)
        WILL_BE_REMOVED = target is None and self.dragged_id in self.runs
        self.place_floating_label(event, f"{'Remove ' if WILL_BE_REMOVED else ''}{TOPICS_BY_ID[self.dragged_id].name}")
        self.canvas.delete("drop_marker")
        if target is None:
            return
        lab_index, place = target
        others = [topic_id for topic_id in self.queues[lab_index] if topic_id != self.dragged_id]
        time = self.runs[others[place - 1]].done if place > 0 else LAB_START_MINUTES[lab_index] * 60
        x = time * self.pixels_per_second
        self.canvas.create_line(x, self.get_row_top(lab_index), x, self.get_row_top(lab_index + 1), fill=INK, width=3 * self.scale, tags="drop_marker")

    def drop(self, event: tk.Event) -> None:
        topic_id, target = self.dragged_id, self.get_drop_target(event)
        self.dragged_id = None
        self.floating_label.place_forget()
        self.canvas.delete("drop_marker")
        if topic_id is None:
            return

        queues = [[other_id for other_id in queue if other_id != topic_id] for queue in self.queues]
        if target is not None:
            lab_index, place = target
            queues[lab_index].insert(place, topic_id)
        self.replace_plan(queues)

    def replace_plan(self, queues: list[list[str]]) -> None:
        problem = get_problem(queues, run_plan(queues))
        if problem is not None:
            self.show_status(f"Not moved: {problem}", ERROR)
            return
        self.queues = queues
        self.show_plan()

    def copy_order(self) -> None:
        self.root.clipboard_clear()
        self.root.clipboard_append("".join(f'    RESEARCHES["{TOPICS_BY_ID[topic_id].name}"].id,\n' for topic_id in get_priorities(self.runs)))
        self.root.update()
        self.show_status("Copied. Paste it into RESEARCH_PRIORITIES in research_simulator.py, or into hq_g4_research.js.", INK_SECONDARY)


def main():
    ctypes.windll.shcore.SetProcessDpiAwareness(1)      # sharp text on scaled displays
    root = tk.Tk()
    ResearchTimeline(root)
    root.mainloop()


if __name__ == "__main__":
    main()
