import unittest

from app import app

JOBS = [
    {"name": "P1", "arrival": 0, "burst": 8, "priority": 3},
    {"name": "P2", "arrival": 1, "burst": 4, "priority": 1},
    {"name": "P3", "arrival": 2, "burst": 9, "priority": 4},
    {"name": "P4", "arrival": 3, "burst": 5, "priority": 2},
]
PAGES = [7, 0, 1, 2, 0, 3, 0, 4, 2, 3, 0, 3, 2]
REQUESTS = [98, 183, 37, 122, 14, 124, 65, 67]


class AppTests(unittest.TestCase):
    def setUp(self):
        self.client = app.test_client()

    def post(self, url, status=200, **data):
        response = self.client.post(url, json=data)
        self.assertEqual(response.status_code, status, response.get_json())
        return response.get_json()

    def test_page_and_system_data(self):
        self.assertEqual(self.client.get("/").status_code, 200)
        data = self.client.get("/api/system").get_json()
        for key in ("cpu", "cores", "memory", "uptime", "disk_read", "disk_write", "network_received", "network_sent"):
            self.assertIn(key, data)
        for key in ("pid", "name", "cpu", "memory", "memory_mb", "threads", "user", "started", "status"):
            self.assertIn(key, data["processes"][0])

    def test_cpu_average_waiting(self):
        expected = {"FCFS": 8.75, "SJF": 7.75, "SRTF": 6.5, "Priority": 7.75, "Round Robin": 12.75}
        for algorithm, waiting in expected.items():
            with self.subTest(algorithm=algorithm):
                result = self.post("/api/cpu", algorithm=algorithm, jobs=JOBS, quantum=2)
                self.assertEqual(result["average_waiting"], waiting)
                self.assertTrue(all(step["why"] for step in result["steps"]))
                for before, after in zip(result["steps"], result["steps"][1:]):
                    self.assertEqual(before["end"], after["start"])

    def test_cpu_idle_until_first_arrival(self):
        result = self.post("/api/cpu", algorithm="FCFS", jobs=[{**JOBS[0], "arrival": 3}])
        self.assertIsNone(result["steps"][0]["process"])
        self.assertEqual(result["results"][0]["waiting"], 0)

    def test_memory_faults(self):
        for algorithm, faults in {"FIFO": 10, "LRU": 9, "Optimal": 7}.items():
            with self.subTest(algorithm=algorithm):
                result = self.post("/api/memory", algorithm=algorithm, pages=PAGES, frames=3)
                self.assertEqual(result["faults"], faults)

    def test_disk_total_seek(self):
        for algorithm, seek in {"FCFS": 640, "SSTF": 236, "SCAN": 331, "C-SCAN": 382}.items():
            with self.subTest(algorithm=algorithm):
                result = self.post("/api/disk", algorithm=algorithm, requests=REQUESTS, head=53, last_cylinder=199)
                self.assertEqual(result["total_seek"], seek)

    def test_deadlock_safe_and_unsafe(self):
        tables = {"allocation": [[0, 1, 0], [2, 0, 0], [3, 0, 2], [2, 1, 1], [0, 0, 2]],
                  "maximum": [[7, 5, 3], [3, 2, 2], [9, 0, 2], [2, 2, 2], [4, 3, 3]]}
        safe = self.post("/api/deadlock", available=[3, 3, 2], **tables)
        self.assertTrue(safe["safe"])
        self.assertEqual([step["process"] for step in safe["steps"]], ["P1", "P3", "P0", "P2", "P4"])
        self.assertFalse(self.post("/api/deadlock", available=[0, 0, 0], **tables)["safe"])

    def test_bad_input_is_rejected(self):
        self.post("/api/cpu", 400, algorithm="Unknown", jobs=JOBS)
        self.post("/api/cpu", 400, algorithm=[], jobs=JOBS)
        self.post("/api/cpu", 400, algorithm="FCFS", jobs=[])
        self.post("/api/cpu", 400, algorithm="FCFS", jobs=[JOBS[0], JOBS[0]])
        self.post("/api/cpu", 400, algorithm="Round Robin", jobs=JOBS, quantum=0)
        self.post("/api/memory", 400, algorithm="LRU", pages=[], frames=3)
        self.post("/api/disk", 400, algorithm="SCAN", requests=[500], head=53, last_cylinder=199)
        self.post("/api/deadlock", 400, allocation=[[5]], maximum=[[1]], available=[1])


if __name__ == "__main__":
    unittest.main()
