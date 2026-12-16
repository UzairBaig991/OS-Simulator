# OS Simulator

A simple web app for learning the main operating system algorithms.

| Page | What it shows |
| --- | --- |
| Dashboard | Live CPU, memory, disk, network and process readings from your computer |
| CPU Scheduling | FCFS, SJF, SRTF, Priority and Round Robin, explained step by step |
| Memory | FIFO, LRU and Optimal page replacement |
| Disk | FCFS, SSTF, SCAN and C-SCAN |
| Deadlock | Banker's algorithm |

## Run it

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python3 app.py
```

Open http://127.0.0.1:5000

## Test it

```bash
python3 -m unittest tests/test_app.py
```
