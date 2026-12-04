# OS Resource Simulator

A local Flask dashboard for live host monitoring and interactive operating system algorithm simulations.

## Run locally

```bash
python3 -m venv .venv
source .venv/bin/activate
python3 -m pip install -r requirements.txt
python3 app.py
```

Open `http://127.0.0.1:5000`. For development reloading, start the app with `FLASK_DEBUG=1 python3 app.py`.

## Modules

- **Dashboard and process manager:** live CPU, memory, process count, per-process usage, thread count, and process inspection.
- **Resource monitor:** rolling CPU, memory, process, and disk I/O graphs with high-usage alerts.
- **CPU scheduling:** FCFS, SJF, SRTF, LJF, LRTF, HRRN, non-preemptive and preemptive priority, aging, Round Robin, Multilevel Queue, and MLFQ. Each policy has a selectable tab, an explanation, a Gantt timeline, and comparison metrics. Multilevel Queue groups priorities 1–3, 4–7, and 8–10, with higher bands preempting lower bands and Round Robin within each band.
- **Memory manager:** FIFO, LRU, and Optimal page replacement with frame-by-frame results, plus First Fit, Best Fit, Worst Fit, and Next Fit fixed-partition allocation.
- **Disk scheduling:** FCFS, SSTF, SCAN, C-SCAN, LOOK, and C-LOOK with seek-path visualization.
- **Deadlock safety:** Banker’s algorithm with editable allocation, maximum, and available-resource matrices.
- **Process synchronization:** producer–consumer semaphore trace with bounded-buffer wait queues and mutex state.
- **File allocation:** contiguous, linked, and indexed block allocation, including reserved blocks for fragmentation scenarios.
- **System info:** host OS, release, architecture, logical CPUs, threads, disk, swap, and network counters.

Live system readings describe the machine running Flask. Scheduling, memory, disk, and deadlock modules operate on the values entered into their simulators; they do not change the host operating system.

## Stack

- Python, Flask, and psutil
- HTML, CSS, and vanilla JavaScript
