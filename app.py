import os
import time

import psutil
from flask import Flask, jsonify, render_template, request

app = Flask(__name__)
CPU_COUNT = psutil.cpu_count() or 1
CPU_ALGORITHMS = ("FCFS", "SJF", "SRTF", "Priority", "Round Robin")
MEMORY_ALGORITHMS = ("FIFO", "LRU", "Optimal")
PROCESS_FIELDS = ["pid", "name", "cpu_percent", "memory_percent", "memory_info", "num_threads", "username", "create_time", "status"]
DISK_ALGORITHMS = ("FCFS", "SSTF", "SCAN", "C-SCAN")


# ---------- Input checks ----------

def check_number(value, label, low, high):
    if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
        raise ValueError(f"{label} must be a whole number from {low} to {high}.")
    return value


def check_numbers(values, label, low, high, max_items):
    if not isinstance(values, list) or not 1 <= len(values) <= max_items:
        raise ValueError(f"{label}: enter between 1 and {max_items} numbers.")
    return [check_number(value, label, low, high) for value in values]


def check_choice(value, choices):
    if value not in choices:
        raise ValueError("Choose one of: " + ", ".join(choices) + ".")
    return value


def check_jobs(jobs):
    if not isinstance(jobs, list) or not 1 <= len(jobs) <= 12:
        raise ValueError("Enter between 1 and 12 processes.")
    clean = []
    for job in jobs:
        name = job.get("name") if isinstance(job, dict) else None
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 24:
            raise ValueError("Each process needs a name of 1 to 24 characters.")
        name = name.strip()
        if any(name.lower() == other["name"].lower() for other in clean):
            raise ValueError("Process names must be different.")
        clean.append({
            "name": name,
            "arrival": check_number(job.get("arrival"), f"{name}: arrival", 0, 100),
            "burst": check_number(job.get("burst"), f"{name}: burst", 1, 50),
            "priority": check_number(job.get("priority"), f"{name}: priority", 1, 10),
        })
    return clean


# ---------- Simulations ----------

def schedule_cpu(jobs, algorithm, quantum):
    """Run one CPU scheduling algorithm and explain every decision."""
    remaining = [job["burst"] for job in jobs]
    started = [None] * len(jobs)
    finished = [None] * len(jobs)
    waiting_to_arrive = sorted(range(len(jobs)), key=lambda i: jobs[i]["arrival"])
    queue, steps, clock, announced = [], [], 0, 0

    # How each algorithm picks a process, the value shown to the user, and the reason.
    rules = {
        "FCFS": (lambda i: jobs[i]["arrival"], "arrival", "arrived first"),
        "SJF": (lambda i: remaining[i], "burst", "has the shortest burst time"),
        "SRTF": (lambda i: remaining[i], "left", "has the least time left"),
        "Priority": (lambda i: jobs[i]["priority"], "priority", "has the lowest priority number (most important)"),
        "Round Robin": (None, "left", "is at the front of the queue"),
    }
    key, label, reason = rules[algorithm]

    def admit_arrivals():
        while waiting_to_arrive and jobs[waiting_to_arrive[0]]["arrival"] <= clock:
            queue.append(waiting_to_arrive.pop(0))

    admit_arrivals()
    while queue or waiting_to_arrive:
        if not queue:
            next_arrival = jobs[waiting_to_arrive[0]]["arrival"]
            steps.append({"start": clock, "end": next_arrival, "process": None, "ready": [], "arrived": [],
                          "why": "No process has arrived yet, so the CPU waits.", "then": ""})
            clock = next_arrival
            admit_arrivals()
            continue

        # Python's min() keeps the first match, so a tie goes to the earlier process.
        current = queue[0] if key is None else min(queue, key=lambda i: (key(i), jobs[i]["arrival"], i))
        ready = [{"name": jobs[i]["name"], "note": f"{label} {key(i) if key else remaining[i]}"} for i in queue]
        name = jobs[current]["name"]
        why = f"{name} {reason}." if len(queue) > 1 else f"{name} is the only process waiting."
        queue.remove(current)

        run_for = remaining[current]
        if algorithm == "Round Robin":
            run_for = min(run_for, quantum)
        elif algorithm == "SRTF" and waiting_to_arrive:
            run_for = min(run_for, jobs[waiting_to_arrive[0]]["arrival"] - clock)

        start = clock
        if started[current] is None:
            started[current] = start
        arrived = [job["name"] for job in jobs if announced <= job["arrival"] <= start]
        announced = start + 1
        clock += run_for
        remaining[current] -= run_for
        admit_arrivals()

        if remaining[current] == 0:
            finished[current] = clock
            then = f"{name} finishes at time {clock}."
        else:
            queue.append(current)
            then = (f"Its time slice ends, so {name} goes to the back of the queue." if algorithm == "Round Robin"
                    else f"A new process arrives at time {clock}, so the CPU compares again.")
        steps.append({"start": start, "end": clock, "process": name, "ready": ready, "arrived": arrived,
                      "why": why, "then": then})

    results = []
    for i, job in enumerate(jobs):
        turnaround = finished[i] - job["arrival"]
        results.append({**job, "completion": finished[i], "turnaround": turnaround,
                        "waiting": turnaround - job["burst"], "started": started[i],
                        "response": started[i] - job["arrival"]})

    def average(field):
        return round(sum(result[field] for result in results) / len(results), 2)

    return {"algorithm": algorithm, "steps": steps, "results": results,
            "average_waiting": average("waiting"), "average_turnaround": average("turnaround"),
            "average_response": average("response")}


def replace_pages(pages, frame_count, algorithm):
    frames, steps, last_used, oldest = [], [], {}, 0
    for position, page in enumerate(pages):
        fault = page not in frames
        if fault and len(frames) < frame_count:
            frames.append(page)
        elif fault:
            if algorithm == "FIFO":
                slot = oldest
                oldest = (oldest + 1) % frame_count
            elif algorithm == "LRU":
                slot = min(range(frame_count), key=lambda i: last_used[frames[i]])
            else:
                future = pages[position + 1:]
                slot = max(range(frame_count),
                           key=lambda i: future.index(frames[i]) if frames[i] in future else len(pages))
            frames[slot] = page
        last_used[page] = position
        steps.append({"page": page, "frames": frames.copy(), "fault": fault})
    faults = sum(step["fault"] for step in steps)
    return {"algorithm": algorithm, "steps": steps, "faults": faults, "hits": len(pages) - faults}


def schedule_disk(requests, head, last_cylinder, algorithm):
    lower = sorted(r for r in requests if r < head)
    higher = sorted(r for r in requests if r >= head)
    if algorithm == "FCFS":
        order = requests
    elif algorithm == "SSTF":
        left, position, order = requests.copy(), head, []
        while left:
            position = min(left, key=lambda r: abs(r - position))
            left.remove(position)
            order.append(position)
    elif not lower:
        order = higher
    elif algorithm == "SCAN":
        order = higher + [last_cylinder] + lower[::-1]
    else:
        order = higher + [last_cylinder, 0] + lower

    path = [head]
    for cylinder in order:
        if cylinder != path[-1]:
            path.append(cylinder)
    return {"algorithm": algorithm, "path": path,
            "total_seek": sum(abs(b - a) for a, b in zip(path, path[1:]))}


def check_safe_state(allocation, maximum, available):
    """Banker's algorithm: find an order in which every process can finish."""
    need = [[m - a for m, a in zip(max_row, row)] for max_row, row in zip(maximum, allocation)]
    work, waiting, steps = available.copy(), list(range(len(allocation))), []
    while waiting:
        ready = next((p for p in waiting if all(n <= w for n, w in zip(need[p], work))), None)
        if ready is None:
            break
        before = work
        work = [w + a for w, a in zip(work, allocation[ready])]
        steps.append({"process": f"P{ready}", "need": need[ready], "before": before, "after": work})
        waiting.remove(ready)
    return {"safe": not waiting, "steps": steps, "need": need, "stuck": [f"P{p}" for p in waiting]}


# ---------- Pages and API ----------

@app.errorhandler(ValueError)
def invalid_input(error):
    return jsonify({"error": str(error)}), 400


def read_json():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        raise ValueError("Expected a JSON object.")
    return data


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/system")
def system():
    memory = psutil.virtual_memory()
    processes = []
    for process in psutil.process_iter(PROCESS_FIELDS):
        info = process.info
        processes.append({
            "pid": info["pid"],
            "name": info["name"] or "Unknown",
            # psutil counts 100% per core; show the share of the whole CPU instead.
            "cpu": round(min(100, (info["cpu_percent"] or 0) / CPU_COUNT), 1),
            "memory": round(info["memory_percent"] or 0, 1),
            "memory_mb": round(info["memory_info"].rss / 1024 ** 2, 1) if info["memory_info"] else 0,
            "threads": info["num_threads"] or 0,
            "user": info["username"] or "Unknown",
            "started": info["create_time"],
            "status": info["status"] or "unknown",
        })
    cores = psutil.cpu_percent(interval=0.2, percpu=True)
    disk_io = psutil.disk_io_counters()
    network = psutil.net_io_counters()
    return jsonify({
        "cpu": round(sum(cores) / len(cores), 1),
        "cores": cores,
        "memory": memory.percent,
        "memory_used": round(memory.used / 1024 ** 3, 1),
        "memory_total": round(memory.total / 1024 ** 3, 1),
        "uptime": int(time.time() - psutil.boot_time()),
        # Totals since boot; the page turns them into speeds.
        "disk_read": disk_io.read_bytes if disk_io else 0,
        "disk_write": disk_io.write_bytes if disk_io else 0,
        "network_received": network.bytes_recv if network else 0,
        "network_sent": network.bytes_sent if network else 0,
        "processes": processes,
    })


@app.route("/api/cpu", methods=["POST"])
def cpu():
    data = read_json()
    algorithm = check_choice(data.get("algorithm"), CPU_ALGORITHMS)
    quantum = check_number(data.get("quantum", 2), "Time quantum", 1, 50)
    return jsonify(schedule_cpu(check_jobs(data.get("jobs")), algorithm, quantum))


@app.route("/api/memory", methods=["POST"])
def memory():
    data = read_json()
    algorithm = check_choice(data.get("algorithm"), MEMORY_ALGORITHMS)
    frames = check_number(data.get("frames"), "Frames", 1, 8)
    pages = check_numbers(data.get("pages"), "Pages", 0, 999, 40)
    return jsonify(replace_pages(pages, frames, algorithm))


@app.route("/api/disk", methods=["POST"])
def disk():
    data = read_json()
    algorithm = check_choice(data.get("algorithm"), DISK_ALGORITHMS)
    last = check_number(data.get("last_cylinder"), "Last cylinder", 1, 9999)
    head = check_number(data.get("head"), "Head position", 0, last)
    requests = check_numbers(data.get("requests"), "Requests", 0, last, 30)
    return jsonify(schedule_disk(requests, head, last, algorithm))


@app.route("/api/deadlock", methods=["POST"])
def deadlock():
    data = read_json()
    available = check_numbers(data.get("available"), "Available", 0, 999, 6)
    tables = []
    for name in ("allocation", "maximum"):
        rows = data.get(name)
        if not isinstance(rows, list) or not 1 <= len(rows) <= 8:
            raise ValueError("Enter between 1 and 8 processes.")
        rows = [check_numbers(row, f"P{i} {name}", 0, 999, 6) for i, row in enumerate(rows)]
        if any(len(row) != len(available) for row in rows):
            raise ValueError(f"Every row needs {len(available)} numbers, the same as Available.")
        tables.append(rows)
    allocation, maximum = tables
    if len(allocation) != len(maximum):
        raise ValueError("Every process needs both an allocation and a maximum.")
    for i, (row, max_row) in enumerate(zip(allocation, maximum)):
        if any(a > m for a, m in zip(row, max_row)):
            raise ValueError(f"P{i} holds more than its maximum.")
    return jsonify(check_safe_state(allocation, maximum, available))


if __name__ == "__main__":
    # Restart by itself when a file changes, so the page and the server always match.
    app.config["TEMPLATES_AUTO_RELOAD"] = True
    app.run(host="127.0.0.1", debug=os.environ.get("FLASK_DEBUG") == "1", use_reloader=True)
