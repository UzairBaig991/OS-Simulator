// ---------- Helpers ----------
const $ = id => document.getElementById(id);

async function fetchJSON(url, options) {
    const response = await fetch(url, options);
    const data = await response.json().catch(() => {
        throw new Error("The app needs a restart. Stop it with Ctrl+C, run python3 app.py again, then refresh this page.");
    });
    if (!response.ok) {
        throw new Error(data.error || `Request failed (${response.status})`);
    }
    return data;
}

function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, ch => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;",
        '"': "&quot;", "'": "&#39;"
    })[ch]);
}

function formatUptime(seconds) {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const days = Math.floor(hours / 24);
    const remainingHours = hours % 24;
    return days ? `${days}d ${remainingHours}h` : `${hours}h ${minutes}m`;
}

function formatNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number.toFixed(2) : "—";
}

function postJSON(url, data) {
    return fetchJSON(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
}

function plural(count, word) {
    return `${count} ${word}${count === 1 ? "" : word.endsWith("s") ? "es" : "s"}`;
}

// An empty box becomes null, so the server can ask for a number.
function readNumber(id) {
    const input = typeof id === "string" ? $(id) : id;
    return input.value.trim() === "" ? null : Number(input.value);
}

// "1, 2 3" -> [1, 2, 3]
function readList(text) {
    return text.split(/[\s,]+/).filter(Boolean).map(Number);
}

function showError(id, error) {
    $(id).innerHTML = `<p class="module-error">${escapeHTML(error.message)}</p>`;
}

// ---------- Dashboard ----------
// Each chart draws one or more lines. "B/s" charts show a speed.
const CHARTS = {
    cpu: { title: "CPU utilization", unit: "%", lines: [["cpu", "CPU utilization", "#289bff"]] },
    memory: { title: "Memory usage", unit: "%", lines: [["memory", "Memory usage", "#16d996"]] },
    processes: { title: "Active processes", unit: "", lines: [["processes", "Active processes", "#ae70ff"]] },
    disk: { title: "Disk I/O", unit: "B/s", lines: [["disk_read", "Read", "#289bff"], ["disk_write", "Write", "#ffb45e"]] },
    cores: { title: "CPU cores", unit: "%", lines: [] },
    network: { title: "Network", unit: "B/s", lines: [["network_received", "Received", "#16d996"], ["network_sent", "Sent", "#ae70ff"]] }
};
const TOTALS = ["disk_read", "disk_write", "network_received", "network_sent"];
const resourceHistory = [];
let selectedChart = "cpu";
let currentProcesses = [];
let paused = false;
let lastTotals = null;
let refreshTimer = null;

async function loadSystem() {
    try {
        const data = await fetchJSON("/api/system");
        $("cpu").textContent = data.cpu.toFixed(1);
        $("memory").textContent = data.memory.toFixed(1);
        $("cpuBar").style.width = `${data.cpu}%`;
        $("memoryBar").style.width = `${data.memory}%`;
        $("memoryDetail").textContent = `${data.memory_used} GB used of ${data.memory_total} GB`;
        $("processCount").textContent = data.processes.length;
        $("uptime").textContent = formatUptime(data.uptime);
        $("lastUpdated").textContent = `Updated ${new Date().toLocaleTimeString()}`;
        const high = [data.cpu >= 85 && "CPU", data.memory >= 90 && "memory"].filter(Boolean);
        $("resourceHealth").classList.toggle("warning", high.length > 0);
        $("resourceHealth").innerHTML = `<i></i> ${high.length ? `High ${high.join(" and ")} usage` : "Resources healthy"}`;
        currentProcesses = data.processes;
        const point = { time: Date.now(), cpu: data.cpu, memory: data.memory, processes: data.processes.length };
        data.cores.forEach((value, index) => { point[`core${index}`] = value; });
        CHARTS.cores.lines = data.cores.map((_, index) => [`core${index}`, `Core ${index + 1}`, PROCESS_COLORS[index % PROCESS_COLORS.length]]);
        // Speed = bytes moved since the last reading / seconds passed.
        const seconds = lastTotals ? Math.max(0.1, (point.time - lastTotals.time) / 1000) : 1;
        TOTALS.forEach(key => { point[key] = lastTotals ? Math.max(0, data[key] - lastTotals[key]) / seconds : 0; });
        lastTotals = { ...data, time: point.time };
        resourceHistory.push(point);
        while (Date.now() - resourceHistory[0].time > 60000) resourceHistory.shift();
        renderProcesses();
        drawMetricSparklines();
        drawResourceChart();
        setOnline(true);
    } catch (error) {
        console.error(error);
        setOnline(false);
    }
}

function formatReading(value, unit) {
    if (unit === "%") return `${value.toFixed(1)}%`;
    if (unit !== "B/s") return String(Math.round(value));
    if (value < 1024) return `${Math.round(value)} B/s`;
    if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KB/s`;
    return `${(value / 1024 ** 2).toFixed(1)} MB/s`;
}

function setOnline(online) {
    $("systemStatus").classList.toggle("offline", !online);
    $("systemStatus").innerHTML = `<i></i> ${online ? "System online" : "Connection lost"}`;
}

function drawMetricSparklines() {
    const sparks = [["cpuSpark", "cpu"], ["memorySpark", "memory"], ["processSpark", "processes"]];
    sparks.forEach(([id, key]) => {
        const path = $(id);
        if (!path || !resourceHistory.length) return;
        const values = resourceHistory.map(point => point[key]);
        const min = Math.min(...values), max = Math.max(...values), range = max - min || 1;
        const coords = values.map((value, index) => ({
            x: values.length === 1 ? 90 : index / (values.length - 1) * 180,
            y: 26 - (value - min) / range * 20
        }));
        path.setAttribute("d", coords.map((point, index) => `${index ? "L" : "M"}${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" "));
    });
}

function drawResourceChart() {
    const canvas = $("resourceChart");
    const context = canvas.getContext("2d");
    if (!context) return;

    const bounds = canvas.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(bounds.width * ratio);
    canvas.height = Math.round(bounds.height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);

    const width = bounds.width;
    const height = bounds.height;
    if (!width || !height) return;
    const left = CHARTS[selectedChart].unit === "B/s" ? 72 : 48;
    const right = width - 10;
    const top = 16;
    const bottom = height - 26;
    context.clearRect(0, 0, width, height);
    $("chartEmpty").classList.toggle("hidden", resourceHistory.length > 0);
    const { title, unit, lines } = CHARTS[selectedChart];
    const latest = resourceHistory[resourceHistory.length - 1];
    const highest = Math.max(0, ...resourceHistory.flatMap(point => lines.map(([key]) => point[key])));
    const axisMax = unit === "%" ? 100 : Math.max(unit ? 1024 : 1, Math.ceil(highest * 1.15));
    $("chartTitle").textContent = title;
    canvas.setAttribute("aria-label", `Live ${title} over the last minute`);
    let reading = "Waiting for readings";
    if (latest && selectedChart === "cores") reading = `${plural(lines.length, "core")} · busiest ${Math.max(...lines.map(([key]) => latest[key])).toFixed(1)}%`;
    else if (latest) reading = lines.map(([key, label]) => `${label}: ${formatReading(latest[key], unit)}`).join(" · ");
    $("chartCurrent").textContent = reading;
    $("chartLegend").innerHTML = lines.map(([, label, color]) => `<span><i style="background:${color}"></i>${label}</span>`).join("");

    context.font = "10px DM Sans, Segoe UI, sans-serif";
    context.textAlign = "right";
    context.textBaseline = "middle";
    const divisions = 4;
    for (let index = 0; index <= divisions; index += 1) {
        const value = axisMax * (1 - index / divisions);
        const y = top + (index / divisions) * (bottom - top);
        context.beginPath();
        context.strokeStyle = "#303a65";
        context.lineWidth = 1;
        context.moveTo(left, y);
        context.lineTo(right, y);
        context.stroke();
        context.fillStyle = "#9aa6cf";
        const label = unit === "B/s" ? formatReading(value, unit) : `${Math.round(value)}${unit}`;
        context.fillText(label, left - 9, y);
    }

    if (!resourceHistory.length) return;
    const count = resourceHistory.length;
    const xAt = index => count === 1 ? (left + right) / 2 : left + index / (count - 1) * (right - left);
    lines.forEach(([key, , color]) => {
        const points = resourceHistory.map((point, index) => ({
            x: xAt(index), y: bottom - Math.min(axisMax, point[key]) / axisMax * (bottom - top)
        }));
        if (lines.length === 1) {
            const gradient = context.createLinearGradient(0, top, 0, bottom);
            gradient.addColorStop(0, `${color}66`);
            gradient.addColorStop(1, `${color}03`);
            context.beginPath();
            context.moveTo(points[0].x, bottom);
            points.forEach(point => context.lineTo(point.x, point.y));
            context.lineTo(points[count - 1].x, bottom);
            context.fillStyle = gradient;
            context.fill();
        }
        context.beginPath();
        points.forEach(point => context.lineTo(point.x, point.y));
        context.strokeStyle = color;
        context.lineWidth = lines.length > 2 ? 1.5 : 2.5;
        context.lineJoin = "round";
        context.stroke();
    });

    context.textAlign = "center";
    context.textBaseline = "top";
    context.fillStyle = "#8592b7";
    const ticks = Math.min(6, resourceHistory.length);
    for (let index = 0; index < ticks; index += 1) {
        const pointIndex = ticks === 1 ? resourceHistory.length - 1 : Math.round(index / (ticks - 1) * (resourceHistory.length - 1));
        const point = resourceHistory[pointIndex];
        const x = xAt(pointIndex);
        context.beginPath(); context.moveTo(x, top); context.lineTo(x, bottom); context.strokeStyle = "#ffffff0b"; context.stroke();
        context.fillText(new Date(point.time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }), x, bottom + 7);
    }
}

// The processes that match the search box, in the chosen order.
function visibleProcesses() {
    const query = $("processSearch").value.trim().toLocaleLowerCase();
    const sort = $("processSort").value;
    return currentProcesses
        .filter(process => process.name.toLocaleLowerCase().includes(query))
        .sort((a, b) => {
            if (sort === "name") return a.name.localeCompare(b.name);
            if (sort === "pid") return a.pid - b.pid;
            return b[sort] - a[sort];
        });
}

function renderProcesses() {
    const processes = visibleProcesses();
    const tbody = $("processTable");
    if (!processes.length) {
        tbody.innerHTML = `<tr><td colspan="7" class="table-message">${
            currentProcesses.length ? "No processes match your search." : "No processes found."
        }</td></tr>`;
        $("processSummary").textContent = currentProcesses.length
            ? "Try a different process name"
            : "No process data available";
        return;
    }

    tbody.innerHTML = processes.map(process => {
        const name = escapeHTML(process.name);
        const status = String(process.status || "unknown").toLowerCase();
        const memory = Math.max(0, Math.min(100, Number(process.memory) || 0));
        const cpu = Math.max(0, Math.min(100, Number(process.cpu) || 0));
        return `<tr>
            <td><span class="process-name-cell"><span class="process-avatar">${escapeHTML(process.name.charAt(0) || "?")}</span>${name}</span></td>
            <td>${Number(process.pid)}</td>
            <td class="memory-cell"><span class="memory-reading"><span>${cpu.toFixed(1)}%</span><span class="memory-track cpu-track"><i style="width:${cpu}%"></i></span></span></td>
            <td class="memory-cell"><span class="memory-reading"><span>${memory.toFixed(2)}%</span><span class="memory-track"><i style="width:${memory}%"></i></span></span></td>
            <td>${Number(process.threads)}</td>
            <td><span class="status-tag ${escapeHTML(status)}">${escapeHTML(status)}</span></td>
            <td><button class="inspect-process" type="button" data-pid="${Number(process.pid)}">Inspect</button></td>
        </tr>`;
    }).join("");
    $("processSummary").textContent = `Showing ${processes.length} of ${currentProcesses.length} processes`;
}

function inspectProcess(pid) {
    const process = currentProcesses.find(item => item.pid === pid);
    if (!process) return;
    const details = {
        Name: process.name, Pid: process.pid, Cpu: `${process.cpu.toFixed(1)}%`, Memory: `${process.memory.toFixed(1)}%`,
        Rss: `${process.memory_mb} MB`, Threads: process.threads, Status: process.status, User: process.user,
        Created: process.started ? new Date(process.started * 1000).toLocaleString() : "Unknown"
    };
    Object.entries(details).forEach(([key, value]) => { $(`inspect${key}`).textContent = value; });
    $("processDialog").showModal();
}

function exportProcesses() {
    const columns = ["name", "pid", "cpu", "memory", "threads", "status"];
    // Quote every value, and stop spreadsheets from running a name as a formula.
    const cell = value => `"${String(value).replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`;
    const rows = [columns, ...visibleProcesses().map(process => columns.map(column => process[column]))];
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([rows.map(row => row.map(cell).join(",")).join("\r\n")], { type: "text/csv" }));
    link.download = "processes.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function startRefreshing() {
    clearInterval(refreshTimer);
    refreshTimer = setInterval(() => { if (!paused && !document.hidden) loadSystem(); }, Number($("refreshRate").value));
}

// ---------- Quick jump ----------
const QUICK_COMMANDS = [
    ["⌂", "Dashboard", "Live CPU, memory and processes", "dashboard"],
    ["▱", "CPU Scheduling", "FCFS, SJF, SRTF, Priority, Round Robin", "cpu"],
    ["▦", "Memory Manager", "FIFO, LRU, Optimal", "memory"],
    ["◉", "Disk Scheduling", "FCFS, SSTF, SCAN, C-SCAN", "disk"],
    ["⬡", "Deadlock & Safety", "Banker's algorithm", "deadlock"]
];

function renderQuickCommands() {
    const query = $("quickSearch").value.trim().toLowerCase();
    const matches = QUICK_COMMANDS.filter(([, label, detail]) => `${label} ${detail}`.toLowerCase().includes(query));
    $("quickCommands").innerHTML = matches.map(([icon, label, detail, page]) => `<button class="quick-command" type="button" data-page="${page}">
        <span class="quick-command-icon" aria-hidden="true">${icon}</span><span class="quick-command-copy"><strong>${escapeHTML(label)}</strong><small>${escapeHTML(detail)}</small></span></button>`).join("")
        || `<p class="quick-no-results">Nothing matches your search.</p>`;
}

function openQuickJump() {
    if ($("quickDialog").open) return;
    $("quickSearch").value = "";
    renderQuickCommands();
    $("quickDialog").showModal();
    $("quickSearch").focus();
}

function runQuickCommand(button) {
    if (!button) return;
    $("quickDialog").close();
    location.hash = button.dataset.page;
}

// ---------- CPU scheduling ----------
const SAMPLE_WORKLOAD = [
    { name: "Process A", arrival: 0, burst: 8, priority: 3 },
    { name: "Process B", arrival: 1, burst: 4, priority: 1 },
    { name: "Process C", arrival: 2, burst: 9, priority: 4 },
    { name: "Process D", arrival: 3, burst: 5, priority: 2 }
];
const MAX_PROCESSES = 12;
const PROCESS_COLORS = ["#80dfc0", "#91b5ff", "#d0a6ff", "#ffc27c", "#ff9eb1", "#7fd8ec", "#c8e27a", "#f5a3e6", "#a8b7ff", "#ffd88a", "#8fe3a6", "#ffb38a"];
const algorithmGuides = {
    "FCFS": {
        name: "First Come, First Served", mode: "NON-PREEMPTIVE",
        summary: "The CPU serves processes in the order they arrive, like a queue at a ticket counter.",
        steps: ["Every arriving process joins the back of the ready queue.", "When the CPU is free, it takes the process at the front of the queue.", "That process runs its whole burst and is never interrupted.", "Repeat until every process has finished."],
        formula: "Pick the ready process with the earliest arrival time.",
        example: "A (burst 8) arrives at t=0 and B (burst 2) at t=1. B must wait until t=8, even though it is short.",
        pros: ["Very simple to understand and implement", "No starvation: every process is served eventually", "Few context switches"],
        cons: ["Convoy effect: one long job delays every short job behind it", "Average waiting time is often high", "Poor fit for interactive systems"]
    },
    "SJF": {
        name: "Shortest Job First", mode: "NON-PREEMPTIVE",
        summary: "When the CPU becomes free, the process with the shortest CPU burst runs next.",
        steps: ["Wait until the CPU is free.", "Look at every process that has arrived and is waiting.", "Pick the one with the smallest burst time (ties go to the earlier arrival).", "Run it to completion, then choose again."],
        formula: "Pick min(burst time) among the ready processes.",
        example: "Ready: A (burst 9), B (burst 4), C (burst 5). B runs first, then C, then A.",
        pros: ["Lowest average waiting time of any non-preemptive policy", "Short jobs finish quickly"],
        cons: ["Burst times must be known or estimated in advance", "Long jobs can starve if short jobs keep arriving", "A short newcomer still waits for the running job"]
    },
    "SRTF": {
        name: "Shortest Remaining Time First", mode: "PREEMPTIVE",
        summary: "The preemptive version of SJF: the process with the least work left always runs.",
        steps: ["Whenever a process arrives, compare the remaining time of every ready process, including the running one.", "The process with the least remaining time gets the CPU.", "If a newcomer needs less time than the running process has left, the running process is preempted.", "A preempted process returns to the ready queue with its remaining time."],
        formula: "At every arrival, pick min(remaining time).",
        example: "A is running with 7 units left. B arrives needing 4, so B preempts A because 4 < 7.",
        pros: ["Lowest average waiting time of all the policies here", "Very responsive to short jobs"],
        cons: ["Long jobs can starve", "More context switches", "Needs burst estimates"]
    },
    "Priority": {
        name: "Priority Scheduling", mode: "NON-PREEMPTIVE",
        summary: "Each process has a priority number; the most important ready process runs next.",
        steps: ["Every process carries a priority (here, a lower number means a higher priority).", "When the CPU is free, pick the ready process with the best priority.", "It runs to completion even if a more important process arrives."],
        formula: "Pick min(priority number) among the ready processes.",
        example: "Ready: A (priority 3) and B (priority 1). B runs first.",
        pros: ["Important work is served first", "Easy to map to real-world importance"],
        cons: ["Low-priority processes can starve", "An urgent arrival still waits for the running job"]
    },
    "Round Robin": {
        name: "Round Robin", mode: "TIME-SLICED",
        summary: "Every ready process takes turns on the CPU for a fixed time slice called the quantum.",
        steps: ["Ready processes wait in a first-in, first-out queue.", "The process at the front runs for at most one quantum.", "If it finishes, it leaves; otherwise it goes to the back of the queue.", "Processes that arrive during a turn join the queue before the preempted process."],
        formula: "Run the front of the queue for min(quantum, remaining time).",
        example: "With quantum 2, A (burst 5) runs 2 units, then goes to the back with 3 units left.",
        pros: ["Fair: every process gets regular CPU time", "Good response time for interactive systems", "No starvation"],
        cons: ["A small quantum causes many context switches", "A large quantum behaves like FCFS", "Average turnaround can be higher than SJF"]
    }
};
const ALGORITHMS = Object.keys(algorithmGuides);
const cpuState = { selected: "FCFS", comparing: false, request: 0, timer: null };
const walk = { data: null, index: 0, timer: null, colors: new Map() };

function workloadRow(job) {
    return `<tr>
        <td><input class="workload-input workload-name" maxlength="24" value="${escapeHTML(job.name)}" aria-label="Process name"></td>
        <td><input class="workload-input" type="number" min="0" max="100" value="${job.arrival}" aria-label="Arrival time"></td>
        <td><input class="workload-input" type="number" min="1" max="50" value="${job.burst}" aria-label="CPU burst"></td>
        <td><input class="workload-input" type="number" min="1" max="10" value="${job.priority}" aria-label="Priority"></td>
        <td><button class="remove-process" type="button" aria-label="Remove process">×</button></td>
    </tr>`;
}

function updateWorkloadControls() {
    const count = $("workloadTable").rows.length;
    $("workloadBadge").textContent = plural(count, "process").toUpperCase();
    $("addProcess").disabled = count >= MAX_PROCESSES;
    document.querySelectorAll(".remove-process").forEach(button => { button.disabled = count === 1; });
}

function loadSample() {
    $("workloadTable").innerHTML = SAMPLE_WORKLOAD.map(workloadRow).join("");
    updateWorkloadControls();
}

function addProcess() {
    const used = [...document.querySelectorAll(".workload-name")].map(input => input.value.trim().toLowerCase());
    const letter = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].find(item => !used.includes(`process ${item.toLowerCase()}`));
    $("workloadTable").insertAdjacentHTML("beforeend", workloadRow({ name: `Process ${letter}`, arrival: 0, burst: 5, priority: 5 }));
    updateWorkloadControls();
}

function readWorkload() {
    return [...$("workloadTable").rows].map(row => {
        const [name, arrival, burst, priority] = row.querySelectorAll("input");
        return { name: name.value, arrival: readNumber(arrival), burst: readNumber(burst), priority: readNumber(priority) };
    });
}

// Run the selected algorithm, or all of them when comparing.
async function runCPU() {
    clearTimeout(cpuState.timer);
    const request = ++cpuState.request;
    const jobs = readWorkload();
    const usesQuantum = cpuState.comparing || cpuState.selected === "Round Robin";
    $("quantumField").hidden = !usesQuantum;
    const quantum = usesQuantum ? readNumber("quantum") : 1;
    const algorithms = cpuState.comparing ? ALGORITHMS : [cpuState.selected];
    const status = $("workloadStatus");
    try {
        const results = await Promise.all(algorithms.map(algorithm => postJSON("/api/cpu", { algorithm, quantum, jobs })));
        if (request !== cpuState.request) return; // a newer run has started
        status.textContent = "Results are up to date";
        status.classList.remove("has-error");
        if (cpuState.comparing) renderComparison(results);
        else renderSimulation(results[0]);
    } catch (error) {
        if (request !== cpuState.request) return;
        stopWalkthrough();
        status.textContent = "Please check your input";
        status.classList.add("has-error");
        showError("simulationResult", error);
    }
}

function runCPUSoon() {
    clearTimeout(cpuState.timer);
    cpuState.timer = setTimeout(runCPU, 350);
}

function selectAlgorithm(algorithm, focus = false) {
    const tabs = [...document.querySelectorAll(".algorithm-tab")];
    const selected = tabs.find(tab => tab.dataset.algorithm === algorithm) || tabs[0];
    cpuState.selected = selected.dataset.algorithm;
    tabs.forEach(tab => {
        const active = tab === selected;
        tab.classList.toggle("active", active);
        tab.setAttribute("aria-selected", String(active));
        tab.tabIndex = active ? 0 : -1;
    });
    renderAlgorithmGuide(cpuState.selected);
    $("simulationResult").setAttribute("aria-labelledby", selected.id);
    if (focus) {
        selected.focus();
        selected.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    cpuState.comparing = false;
    runCPU();
}

function renderAlgorithmGuide(algorithm) {
    const guide = algorithmGuides[algorithm];
    const list = items => items.map(item => `<li>${escapeHTML(item)}</li>`).join("");
    $("algorithmMode").textContent = guide.mode;
    $("guideTitle").textContent = `How ${guide.name} works`;
    $("guideSummary").textContent = guide.summary;
    $("guideSteps").innerHTML = list(guide.steps);
    $("guideFormula").textContent = guide.formula;
    $("guideExample").textContent = guide.example;
    $("guidePros").innerHTML = list(guide.pros);
    $("guideCons").innerHTML = list(guide.cons);
}

function formatTime(value) {
    return String(Number(Number(value).toFixed(2)));
}

function shortName(name) {
    return String(name).replace(/^Process\s+/i, "P");
}

function buildColorMap(results) {
    walk.colors = new Map(results.map((result, index) => [result.name, PROCESS_COLORS[index % PROCESS_COLORS.length]]));
}

function colorFor(name) {
    return walk.colors.get(name) || "#91b5ff";
}

function renderSimulation(data) {
    stopWalkthrough();
    walk.data = data;
    walk.index = 0;
    buildColorMap(data.results);
    const guide = algorithmGuides[data.algorithm];
    const finish = data.steps.length ? data.steps[data.steps.length - 1].end : 0;
    const stat = (label, value, hint) => `<div class="result-stat"><span>${label}</span><strong>${value}</strong><small>${escapeHTML(hint)}</small></div>`;

    $("simulationResult").innerHTML = `
        <div class="result-header">
            <div><h3>${escapeHTML(guide.name)} results</h3><p>${plural(data.results.length, "process")} · everything finishes at t=${formatTime(finish)}</p></div>
        </div>
        <div class="result-stats">
            ${stat("Average waiting", `${formatNumber(data.average_waiting)} units`, "Mean time spent in the ready queue")}
            ${stat("Average turnaround", `${formatNumber(data.average_turnaround)} units`, "Mean time from arrival to completion")}
            ${stat("Average response", `${formatNumber(data.average_response)} units`, "Mean time until a process first runs")}
        </div>
        ${renderGantt(data)}
        ${renderWalkthrough(data)}
        ${renderMetricsTable(data)}`;
    showStep(0);
}

function renderGantt(data) {
    const steps = data.steps;
    const end = steps.length ? steps[steps.length - 1].end : 0;
    if (!steps.length || end <= 0) return "<p class='section-description'>No execution timeline was returned.</p>";
    const segments = steps.map((step, index) => {
        const label = step.process ? shortName(step.process) : "Idle";
        const title = `${step.process || "Idle"}: t=${formatTime(step.start)} → ${formatTime(step.end)}`;
        return `<button type="button" class="gantt-segment${step.process ? "" : " gantt-idle"}" data-step="${index}" style="--segment:${step.end - step.start};--segment-color:${step.process ? colorFor(step.process) : "#283447"}" title="${escapeHTML(title)}" aria-label="Step ${index + 1}: ${escapeHTML(title)}">${escapeHTML(label)}</button>`;
    }).join("");
    const times = [...new Set(steps.flatMap(step => [step.start, step.end]))];
    const ticks = times.length <= 16 ? times : [0, end / 2, end];
    const scale = ticks.map(time => `<span style="left:${time / end * 100}%">${formatTime(time)}</span>`).join("");
    const legend = data.results.map(result => `<span><i style="background:${colorFor(result.name)}"></i>${escapeHTML(result.name)}</span>`).join("");
    return `<div class="timeline-heading"><span>Gantt chart · select a block to jump to that step</span><span>${formatTime(end)} time units</span></div>
        <div class="gantt" id="ganttChart">${segments}</div>
        <div class="gantt-scale">${scale}</div>
        <div class="gantt-legend">${legend}</div>`;
}

function renderWalkthrough(data) {
    const count = data.steps.length;
    const list = data.steps.map((step, index) => `<li><button type="button" data-step="${index}"><span class="walk-list-time">t=${formatTime(step.start)}–${formatTime(step.end)}</span><span class="walk-list-dot" style="background:${step.process ? colorFor(step.process) : "#3a475c"}"></span><span><strong>${escapeHTML(step.process || "Idle")}</strong> ${escapeHTML(step.why)}${step.then ? ` ${escapeHTML(step.then)}` : ""}</span></button></li>`).join("");
    return `<section class="walkthrough" id="walkthrough" tabindex="0" aria-label="Step-by-step walkthrough. Use the left and right arrow keys to move between steps.">
        <div class="walk-head">
            <div><p class="eyebrow">STEP-BY-STEP WALKTHROUGH</p><h4>How ${escapeHTML(algorithmGuides[data.algorithm].name)} scheduled this workload</h4></div>
            <div class="walk-controls" role="group" aria-label="Walkthrough controls">
                <button type="button" class="walk-button" data-walk="first" aria-label="First step" title="First step">⏮</button>
                <button type="button" class="walk-button" data-walk="prev" aria-label="Previous step" title="Previous step (←)">‹ Prev</button>
                <button type="button" class="walk-button walk-play" data-walk="play" id="walkPlay">▶ Play</button>
                <button type="button" class="walk-button" data-walk="next" aria-label="Next step" title="Next step (→)">Next ›</button>
                <button type="button" class="walk-button" data-walk="last" aria-label="Last step" title="Last step">⏭</button>
            </div>
        </div>
        <input id="walkSlider" class="walk-slider" type="range" min="0" max="${Math.max(0, count - 1)}" value="0" aria-label="Choose a step">
        <div id="walkCard" class="walk-card" aria-live="polite"></div>
        <details class="walk-all"><summary>Show all ${plural(count, "step")}</summary><ol class="walk-list">${list}</ol></details>
    </section>`;
}

function renderMetricsTable(data) {
    const cell = (value, formula) => `<td><strong>${formatTime(value)}</strong><small>${formula}</small></td>`;
    const rows = data.results.map(result => `<tr>
        <td><span class="process-tag"><i style="background:${colorFor(result.name)}"></i>${escapeHTML(result.name)}</span></td>
        <td>${formatTime(result.arrival)}</td><td>${formatTime(result.burst)}</td><td>${formatTime(result.priority)}</td>
        <td>${formatTime(result.started)}</td><td>${formatTime(result.completion)}</td>
        ${cell(result.turnaround, `${formatTime(result.completion)} − ${formatTime(result.arrival)}`)}
        ${cell(result.waiting, `${formatTime(result.turnaround)} − ${formatTime(result.burst)}`)}
        ${cell(result.response, `${formatTime(result.started)} − ${formatTime(result.arrival)}`)}
    </tr>`).join("");
    return `<div class="metrics-explainer">
        <div class="timeline-heading"><span>How the metrics are calculated</span><span>Averages = column total ÷ ${data.results.length}</span></div>
        <div class="formula-chips">
            <span><b>Turnaround</b> = Completion − Arrival</span>
            <span><b>Waiting</b> = Turnaround − Burst</span>
            <span><b>Response</b> = First run − Arrival</span>
        </div>
        <div class="table-wrap results-table"><table>
            <thead><tr><th>PROCESS</th><th>ARRIVAL</th><th>BURST</th><th>PRIORITY</th><th>FIRST RUN</th><th>COMPLETION</th><th>TURNAROUND</th><th>WAITING</th><th>RESPONSE</th></tr></thead>
            <tbody>${rows}</tbody>
            <tfoot><tr><td colspan="6">Average</td><td>${formatNumber(data.average_turnaround)}</td><td>${formatNumber(data.average_waiting)}</td><td>${formatNumber(data.average_response)}</td></tr></tfoot>
        </table></div>
    </div>`;
}

function showStep(index) {
    if (!walk.data || !walk.data.steps.length || !$("walkCard")) return;
    const steps = walk.data.steps;
    walk.index = Math.max(0, Math.min(steps.length - 1, index));
    const step = steps[walk.index];
    document.querySelectorAll("#ganttChart .gantt-segment").forEach(segment => {
        const position = Number(segment.dataset.step);
        segment.classList.toggle("is-current", position === walk.index);
        segment.classList.toggle("is-future", position > walk.index);
    });
    document.querySelectorAll(".walk-list button").forEach(button => {
        button.classList.toggle("is-current", Number(button.dataset.step) === walk.index);
    });
    $("walkSlider").value = walk.index;
    const duration = Number(formatTime(step.end - step.start));
    const chips = (items, selected) => items.map(item => `<span class="walk-chip${item.name === selected ? " is-selected" : ""}"><i style="background:${colorFor(item.name)}"></i>${escapeHTML(item.name)}${item.note ? `<small>${escapeHTML(item.note)}</small>` : ""}</span>`).join("");
    const title = step.process
        ? `<i style="background:${colorFor(step.process)}"></i>${escapeHTML(step.process)} ${walk.index > 0 && steps[walk.index - 1].process === step.process ? "keeps the CPU" : "gets the CPU"}`
        : `<i class="idle-dot"></i>The CPU is idle`;
    const finished = walk.data.results.filter(result => result.completion <= step.end).map(result => result.name);
    $("walkCard").innerHTML = `
        <div class="walk-time"><span>Step ${walk.index + 1} of ${steps.length}</span><strong>t = ${formatTime(step.start)} → ${formatTime(step.end)}</strong><span>${plural(duration, "unit")}</span></div>
        <h5 class="walk-title">${title}</h5>
        ${step.arrived.length ? `<div class="walk-row"><span class="walk-label">Just arrived</span><div class="walk-chips">${chips(step.arrived.map(name => ({ name })), null)}</div></div>` : ""}
        ${step.ready.length ? `<div class="walk-row"><span class="walk-label">Ready queue at t=${formatTime(step.start)}</span><div class="walk-chips">${chips(step.ready, step.process)}</div></div>` : ""}
        <p class="walk-reason"><b>Why?</b> ${escapeHTML(step.why)}</p>
        ${step.then ? `<p class="walk-outcome"><b>Then:</b> ${escapeHTML(step.then)}</p>` : ""}
        <p class="walk-progress">Finished by t=${formatTime(step.end)}: ${finished.length ? finished.map(escapeHTML).join(", ") : "none yet"}</p>`;
    const atEnd = walk.index === steps.length - 1;
    document.querySelectorAll('[data-walk="first"], [data-walk="prev"]').forEach(button => { button.disabled = walk.index === 0; });
    document.querySelectorAll('[data-walk="next"], [data-walk="last"]').forEach(button => { button.disabled = atEnd; });
    if (atEnd && walk.timer) stopWalkthrough();
}

function stopWalkthrough() {
    window.clearInterval(walk.timer);
    walk.timer = null;
    if ($("walkPlay")) $("walkPlay").textContent = "▶ Play";
}

function toggleWalkthrough() {
    if (walk.timer) { stopWalkthrough(); return; }
    if (!walk.data) return;
    if (walk.data.steps.length < 2) return;
    if (walk.index >= walk.data.steps.length - 1) showStep(0);
    $("walkPlay").textContent = "❚❚ Pause";
    walk.timer = window.setInterval(() => showStep(walk.index + 1), 1400);
}

function handleWalkControl(action) {
    if (action === "play") { toggleWalkthrough(); return; }
    stopWalkthrough();
    const targets = { first: 0, prev: walk.index - 1, next: walk.index + 1, last: Infinity };
    showStep(targets[action]);
}

function renderComparison(comparisons) {
    stopWalkthrough();
    walk.data = null;
    const bestOf = key => Math.min(...comparisons.map(item => item[key]));
    const best = { waiting: bestOf("average_waiting"), turnaround: bestOf("average_turnaround"), response: bestOf("average_response") };
    const worstWait = Math.max(...comparisons.map(item => item.average_waiting)) || 1;
    const winners = key => comparisons.filter(item => item[`average_${key}`] === best[key]).map(item => algorithmGuides[item.algorithm].name).join(", ");
    const mark = (value, target) => value === target ? "is-best" : "";
    const rows = comparisons.map(item => `<tr data-algorithm="${escapeHTML(item.algorithm)}" tabindex="0" title="Open ${escapeHTML(algorithmGuides[item.algorithm].name)} with its walkthrough">
        <td><strong>${escapeHTML(algorithmGuides[item.algorithm].name)}</strong></td>
        <td class="compare-wait ${mark(item.average_waiting, best.waiting)}"><span>${formatNumber(item.average_waiting)}</span><span class="compare-bar"><i style="width:${item.average_waiting / worstWait * 100}%"></i></span></td>
        <td class="${mark(item.average_turnaround, best.turnaround)}">${formatNumber(item.average_turnaround)}</td>
        <td class="${mark(item.average_response, best.response)}">${formatNumber(item.average_response)}</td>
    </tr>`).join("");
    $("simulationResult").innerHTML = `<div class="result-header"><div><h3>Algorithm comparison</h3><p>The same ${plural(comparisons[0].results.length, "process")} in every algorithm. Lower times are better; the best value in each column is highlighted.</p></div><span class="result-badge">${ALGORITHMS.length} algorithms</span></div>
        <div class="compare-summary">
            <p><b>Lowest average waiting:</b> ${escapeHTML(winners("waiting"))}</p>
            <p><b>Fastest average response:</b> ${escapeHTML(winners("response"))}</p>
            <p class="compare-tip">Select any row to open that algorithm with its step-by-step walkthrough.</p>
        </div>
        <div class="table-wrap"><table class="comparison-table"><thead><tr><th>ALGORITHM</th><th>AVG. WAITING</th><th>AVG. TURNAROUND</th><th>AVG. RESPONSE</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

// ---------- Memory ----------
const MEMORY_GUIDES = {
    "FIFO": "FIFO removes the page that has been in memory the longest.",
    "LRU": "LRU (Least Recently Used) removes the page that has not been used for the longest time.",
    "Optimal": "Optimal removes the page that will not be needed for the longest time. It gives the fewest faults, but a real system cannot know the future."
};

function renderMemory(data, frameCount) {
    const frames = [...Array(frameCount).keys()];
    const rows = data.steps.map((step, index) => `<tr class="${step.fault ? "fault-row" : "hit-row"}"><td>${index + 1}</td><td>${step.page}</td>${frames.map(frame => `<td>${step.frames[frame] ?? "–"}</td>`).join("")}<td><span class="result-badge ${step.fault ? "fault-badge" : "hit-badge"}">${step.fault ? "FAULT" : "HIT"}</span></td></tr>`).join("");
    $("memoryResult").innerHTML = `<div class="module-result-head"><strong>${data.algorithm} page replacement</strong><span>${plural(data.faults, "page fault")} (not in memory) · ${plural(data.hits, "hit")} (already in memory)</span></div>
        <div class="table-wrap"><table class="module-data-table"><thead><tr><th>STEP</th><th>PAGE</th>${frames.map(frame => `<th>FRAME ${frame + 1}</th>`).join("")}<th>RESULT</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

async function runMemory(compare) {
    $("memoryGuide").textContent = MEMORY_GUIDES[$("memoryAlgorithm").value];
    const algorithms = compare ? Object.keys(MEMORY_GUIDES) : [$("memoryAlgorithm").value];
    const pages = readList($("pageReferences").value);
    const frames = readNumber("memoryFrames");
    try {
        const results = await Promise.all(algorithms.map(algorithm => postJSON("/api/memory", { algorithm, pages, frames })));
        if (compare) renderTable("memoryResult", "Page replacement comparison", "PAGE FAULTS", results, data => data.faults);
        else renderMemory(results[0], frames);
    } catch (error) { showError("memoryResult", error); }
}

// Comparison table shared by memory and disk
function renderTable(id, title, column, results, score) {
    const best = Math.min(...results.map(score));
    const rows = results.map(data => `<tr class="${score(data) === best ? "best-row" : ""}"><td>${data.algorithm}${score(data) === best ? " · Best" : ""}</td><td>${score(data)}</td></tr>`).join("");
    $(id).innerHTML = `<div class="module-result-head"><strong>${title}</strong><span>Lower is better</span></div>
        <div class="table-wrap"><table class="module-data-table"><thead><tr><th>ALGORITHM</th><th>${column}</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

// ---------- Disk ----------
const DISK_GUIDES = {
    "FCFS": "FCFS visits the requests in the order they came.",
    "SSTF": "SSTF (Shortest Seek Time First) always goes to the closest request.",
    "SCAN": "SCAN moves up to the end like an elevator, then turns around and serves the rest.",
    "C-SCAN": "C-SCAN moves up to the end, jumps back to 0, then moves up again."
};

function renderDisk(data, lastCylinder) {
    const last = Math.max(1, data.path.length - 1);
    const points = data.path.map((cylinder, index) => [10 + cylinder / lastCylinder * 980, 12 + index / last * 136, cylinder]);
    $("diskResult").innerHTML = `<div class="module-result-head"><strong>${data.algorithm} seek path</strong><span>Total head movement: ${data.total_seek} cylinders</span></div>
        <svg class="disk-plot" viewBox="0 0 1000 160" role="img" aria-label="Disk head movement path"><line x1="10" y1="150" x2="990" y2="150"></line><polyline pathLength="1800" points="${points.map(([x, y]) => `${x},${y}`).join(" ")}"></polyline>${points.map(([x, y, cylinder]) => `<circle cx="${x}" cy="${y}" r="5"><title>Cylinder ${cylinder}</title></circle>`).join("")}</svg>
        <div class="disk-scale"><span>0</span><span>${Math.round(lastCylinder / 2)}</span><span>${lastCylinder}</span></div>
        <p class="sequence-line"><strong>Head order:</strong> ${data.path.map(cylinder => `<span>${cylinder}</span>`).join(" → ")}</p>`;
}

async function runDisk(compare) {
    $("diskGuide").textContent = DISK_GUIDES[$("diskAlgorithm").value];
    const algorithms = compare ? Object.keys(DISK_GUIDES) : [$("diskAlgorithm").value];
    const input = { requests: readList($("diskRequests").value), head: readNumber("diskHead"), last_cylinder: readNumber("maxCylinder") };
    try {
        const results = await Promise.all(algorithms.map(algorithm => postJSON("/api/disk", { ...input, algorithm })));
        if (compare) renderTable("diskResult", "Disk scheduling comparison", "TOTAL HEAD MOVEMENT", results, data => data.total_seek);
        else renderDisk(results[0], input.last_cylinder);
    } catch (error) { showError("diskResult", error); }
}

// ---------- Deadlock ----------
async function runBanker() {
    const readRows = id => $(id).value.trim().split("\n").map(readList);
    try {
        const data = await postJSON("/api/deadlock", {
            allocation: readRows("bankerAllocation"), maximum: readRows("bankerMaximum"), available: readList($("bankerAvailable").value)
        });
        const message = data.safe
            ? `Every process can finish in this order: ${data.steps.map(step => step.process).join(" → ")}`
            : `A deadlock could happen. Not enough resources are free for: ${data.stuck.join(", ")}`;
        const rows = data.steps.map((step, index) => `<tr><td>${index + 1}</td><td>${step.process}</td><td>${step.need.join(" ")}</td><td>${step.before.join(" ")}</td><td>${step.after.join(" ")}</td></tr>`).join("");
        $("bankerResult").innerHTML = `<div class="safety-result ${data.safe ? "safe" : "unsafe"}"><span class="safety-mark">${data.safe ? "✓" : "!"}</span><div><strong>${data.safe ? "Safe state" : "Unsafe state"}</strong><p>${message}</p></div></div>
            ${rows && `<div class="table-wrap"><table class="module-data-table"><thead><tr><th>STEP</th><th>PROCESS</th><th>STILL NEEDS</th><th>FREE BEFORE</th><th>FREE AFTER IT FINISHES</th></tr></thead><tbody>${rows}</tbody></table></div>`}`;
    } catch (error) { showError("bankerResult", error); }
}

// ---------- Pages ----------
const PAGES = { dashboard: "DASHBOARD", cpu: "CPU SCHEDULING", memory: "MEMORY MANAGER", disk: "DISK SCHEDULING", deadlock: "DEADLOCK & SAFETY" };

function showPage() {
    const wanted = location.hash.slice(1);
    const page = PAGES[wanted] ? wanted : "dashboard";
    document.querySelectorAll("[data-view-page]").forEach(section => { section.hidden = section.dataset.viewPage !== page; });
    document.querySelectorAll(".nav-link").forEach(link => {
        link.classList.toggle("active", link.dataset.view === page);
        if (link.dataset.view === page) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
    });
    $("breadcrumbCurrent").textContent = PAGES[page];
    stopWalkthrough();
    window.scrollTo(0, 0);
    if (page === "dashboard") drawResourceChart();
}

// ---------- Buttons and inputs ----------
document.querySelectorAll(".quick-action").forEach(button => button.addEventListener("click", () => { location.hash = button.dataset.view; }));
document.querySelectorAll(".chart-tab").forEach(button => button.addEventListener("click", () => {
    selectedChart = button.dataset.chart;
    document.querySelectorAll(".chart-tab").forEach(tab => {
        tab.classList.toggle("active", tab === button);
        tab.setAttribute("aria-pressed", String(tab === button));
    });
    drawResourceChart();
}));
$("refreshButton").addEventListener("click", loadSystem);
$("processSearch").addEventListener("input", renderProcesses);
$("processSort").addEventListener("change", renderProcesses);
$("pauseMonitor").addEventListener("click", () => {
    paused = !paused;
    $("pauseMonitor").textContent = paused ? "Resume live updates" : "Pause live updates";
});

$("processTable").addEventListener("click", event => {
    if (event.target.matches(".inspect-process")) inspectProcess(Number(event.target.dataset.pid));
});
$("exportProcesses").addEventListener("click", exportProcesses);
$("refreshRate").addEventListener("change", startRefreshing);

$("quickOpen").addEventListener("click", openQuickJump);
$("quickClose").addEventListener("click", () => $("quickDialog").close());
$("quickSearch").addEventListener("input", renderQuickCommands);
$("quickCommands").addEventListener("click", event => runQuickCommand(event.target.closest(".quick-command")));
$("quickDialog").addEventListener("click", event => { if (event.target === $("quickDialog")) $("quickDialog").close(); });
$("quickDialog").addEventListener("keydown", event => {
    const buttons = [...document.querySelectorAll(".quick-command")];
    const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (move && buttons.length) {
        event.preventDefault();
        const current = buttons.indexOf(document.activeElement);
        buttons[current < 0 ? (move > 0 ? 0 : buttons.length - 1) : (current + move + buttons.length) % buttons.length].focus();
    } else if (event.key === "Enter" && event.target.id === "quickSearch") {
        event.preventDefault();
        runQuickCommand(buttons[0]);
    }
});
document.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") { event.preventDefault(); openQuickJump(); }
});

$("algorithmTabs").addEventListener("click", event => {
    const tab = event.target.closest(".algorithm-tab");
    if (tab) selectAlgorithm(tab.dataset.algorithm);
});
$("algorithmTabs").addEventListener("keydown", event => {
    const move = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!move) return;
    event.preventDefault();
    const next = (ALGORITHMS.indexOf(cpuState.selected) + move + ALGORITHMS.length) % ALGORITHMS.length;
    selectAlgorithm(ALGORITHMS[next], true);
});
$("workloadTable").addEventListener("input", runCPUSoon);
$("quantum").addEventListener("input", runCPUSoon);
$("addProcess").addEventListener("click", () => { addProcess(); runCPU(); });
$("restoreWorkload").addEventListener("click", () => { loadSample(); runCPU(); });
$("workloadTable").addEventListener("click", event => {
    if (!event.target.matches(".remove-process")) return;
    event.target.closest("tr").remove();
    updateWorkloadControls();
    runCPU();
});
$("runSimulation").addEventListener("click", () => { cpuState.comparing = false; runCPU(); });
$("compareSimulation").addEventListener("click", () => { cpuState.comparing = true; runCPU(); });
$("simulationResult").addEventListener("click", event => {
    const control = event.target.closest("[data-walk]");
    const step = event.target.closest("[data-step]");
    const row = event.target.closest("tr[data-algorithm]");
    if (control) handleWalkControl(control.dataset.walk);
    else if (step) { stopWalkthrough(); showStep(Number(step.dataset.step)); }
    else if (row) selectAlgorithm(row.dataset.algorithm);
});
$("simulationResult").addEventListener("input", event => { stopWalkthrough(); showStep(Number(event.target.value)); });
$("simulationResult").addEventListener("keydown", event => {
    const row = event.target.closest("tr[data-algorithm]");
    if (row && event.key === "Enter") selectAlgorithm(row.dataset.algorithm);
    const move = { ArrowRight: "next", ArrowLeft: "prev" }[event.key];
    if (move && event.target.closest("#walkthrough") && event.target.id !== "walkSlider") handleWalkControl(move);
});

$("runMemory").addEventListener("click", () => runMemory(false));
$("compareMemory").addEventListener("click", () => runMemory(true));
$("memoryAlgorithm").addEventListener("change", () => runMemory(false));
$("runDisk").addEventListener("click", () => runDisk(false));
$("compareDisk").addEventListener("click", () => runDisk(true));
$("diskAlgorithm").addEventListener("change", () => runDisk(false));
$("runBanker").addEventListener("click", runBanker);

// ---------- Start ----------
window.addEventListener("hashchange", showPage);
window.addEventListener("resize", drawResourceChart);
loadSample();
selectAlgorithm("FCFS");
runMemory(false);
runDisk(false);
runBanker();
showPage();
loadSystem();
startRefreshing();
