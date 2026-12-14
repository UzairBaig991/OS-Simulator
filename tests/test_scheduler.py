import unittest

from app import app


class SchedulerAPITests(unittest.TestCase):
    def setUp(self):
        self.client = app.test_client()

    def simulate(self, algorithm, jobs, quantum=1):
        response = self.client.post(
            "/api/simulate",
            json={"algorithm": algorithm, "jobs": jobs, "quantum": quantum}
        )
        self.assertEqual(response.status_code, 200, response.get_json())
        return response.get_json()

    def test_existing_algorithms_keep_sample_workload_results(self):
        expected_waiting = {
            "FCFS": 8.75,
            "SJF": 7.75,
            "Priority": 7.75,
            "Aging": 8.75,
            "Round Robin": 12.75  # default quantum of 2 time units
        }
        for algorithm, average_waiting in expected_waiting.items():
            with self.subTest(algorithm=algorithm):
                result = self.client.post(
                    "/api/simulate", json={"algorithm": algorithm}
                ).get_json()
                self.assertEqual(result["average_waiting"], average_waiting)

    def test_srtf_preempts_for_shorter_arriving_process(self):
        jobs = [
            {"name": "Long", "arrival": 0, "burst": 8, "priority": 5},
            {"name": "Short", "arrival": 2, "burst": 2, "priority": 1}
        ]
        result = self.simulate("SRTF", jobs)
        self.assertEqual(
            [(entry["name"], entry["start"], entry["duration"]) for entry in result["timeline"]],
            [("Long", 0, 2), ("Short", 2, 2), ("Long", 4, 6)]
        )
        self.assertEqual(result["average_response"], 0)

    def test_preemptive_priority_and_non_preemptive_priority_differ(self):
        jobs = [
            {"name": "Current", "arrival": 0, "burst": 8, "priority": 5},
            {"name": "Urgent", "arrival": 2, "burst": 2, "priority": 1}
        ]
        preemptive = self.simulate("Priority Preemptive", jobs)
        non_preemptive = self.simulate("Priority", jobs)
        self.assertEqual(preemptive["timeline"][1]["name"], "Urgent")
        self.assertEqual(non_preemptive["timeline"][0]["duration"], 8)

    def test_arrival_gaps_are_included_in_utilization(self):
        result = self.simulate(
            "FCFS",
            [{"name": "Later", "arrival": 2, "burst": 2, "priority": 1}]
        )
        self.assertEqual(result["timeline"][0]["start"], 2)
        self.assertEqual(result["cpu_utilization"], 50)
        self.assertEqual(result["throughput"], 0.25)
        self.assertEqual(result["results"][0]["response"], 0)

    def test_round_robin_respects_configured_quantum(self):
        jobs = [
            {"name": "A", "arrival": 0, "burst": 2, "priority": 1},
            {"name": "B", "arrival": 0, "burst": 2, "priority": 1}
        ]
        result = self.simulate("Round Robin", jobs, quantum=1)
        self.assertEqual(
            [entry["name"] for entry in result["timeline"]],
            ["A", "B", "A", "B"]
        )
        self.assertEqual([entry["duration"] for entry in result["timeline"]], [1, 1, 1, 1])

    def test_rejects_invalid_and_oversized_workloads(self):
        invalid_workloads = [
            [],
            [{"name": "Same", "arrival": 0, "burst": 1, "priority": 1},
             {"name": "same", "arrival": 0, "burst": 1, "priority": 1}],
            [{"name": "Too long", "arrival": 0, "burst": 501, "priority": 1}],
            [{"name": "Negative", "arrival": -1, "burst": 1, "priority": 1}]
        ]
        for jobs in invalid_workloads:
            with self.subTest(jobs=jobs):
                response = self.client.post(
                    "/api/simulate", json={"algorithm": "FCFS", "jobs": jobs}
                )
                self.assertEqual(response.status_code, 400)
                self.assertIn("error", response.get_json())

    def test_rejects_invalid_quantum(self):
        for quantum in (0, 101, 1.5, "2", True):
            with self.subTest(quantum=quantum):
                response = self.client.post(
                    "/api/simulate", json={"algorithm": "Round Robin", "quantum": quantum}
                )
                self.assertEqual(response.status_code, 400)

    def test_steps_explain_every_decision(self):
        algorithms = ["FCFS", "SJF", "SRTF", "LJF", "LRTF", "HRRN", "Priority",
                      "Priority Preemptive", "Aging", "Round Robin", "Multilevel Queue", "MLFQ"]
        for algorithm in algorithms:
            with self.subTest(algorithm=algorithm):
                result = self.client.post(
                    "/api/simulate", json={"algorithm": algorithm, "quantum": 2}
                ).get_json()
                steps = result["steps"]
                self.assertTrue(steps)
                self.assertEqual(steps[0]["start"], 0)
                for previous, step in zip(steps, steps[1:]):
                    self.assertEqual(previous["end"], step["start"])
                self.assertEqual(steps[-1]["end"], max(r["completion"] for r in result["results"]))
                for step in steps:
                    self.assertTrue(step["reason"])
                busy = sum(s["end"] - s["start"] for s in steps if s["process"])
                self.assertEqual(busy, sum(r["burst"] for r in result["results"]))

    def test_steps_describe_idle_time_and_choices(self):
        jobs = [
            {"name": "Late", "arrival": 3, "burst": 2, "priority": 1},
            {"name": "Later", "arrival": 3, "burst": 1, "priority": 1}
        ]
        steps = self.simulate("SJF", jobs)["steps"]
        self.assertIsNone(steps[0]["process"])
        self.assertIn("idle", steps[0]["reason"])
        self.assertEqual(steps[1]["process"], "Later")
        self.assertIn("shortest CPU burst", steps[1]["reason"])
        self.assertEqual(steps[1]["arrived"], ["Late", "Later"])
        self.assertIn("finishes at t=4", steps[1]["outcome"])

    def test_rejects_unknown_scheduling_algorithm(self):
        response = self.client.post(
            "/api/simulate", json={"algorithm": "Unknown", "jobs": []}
        )
        self.assertEqual(response.status_code, 400)


if __name__ == "__main__":
    unittest.main()
