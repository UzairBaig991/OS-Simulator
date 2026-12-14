const $ = (id) => document.getElementById(id);
const resourceHistory = [];
let selectedChart = "cpu";
const activeResourceAlerts = new Set();
const DEFAULT_ALERT_THRESHOLDS = { cpu: 85, memory: 90, disk: 90 };
let resourceThresholds = { ...DEFAULT_ALERT_THRESHOLDS };
let latestStats = null;
let currentProcesses = [];
let monitorTimer = null;
let monitorPaused = false;
let lastConnectionState = null;
const ALERT_COOLDOWN_MS = 5 * 60 * 1000;
const lastAlertAt = {};
const WORKLOAD_KEY = "os-simulator-workload";
const SAMPLE_WORKLOAD = [
    { name: "Process A", arrival: 0, burst: 8, priority: 3 },
    { name: "Process B", arrival: 1, burst: 4, priority: 1 },
    { name: "Process C", arrival: 2, burst: 9, priority: 4 },
    { name: "Process D", arrival: 3, burst: 5, priority: 2 }
];
const MAX_PROCESSES = 12;

function formatUptime(seconds) {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const days = Math.floor(hours / 24);
    const remainingHours = hours % 24;
    return days ? `${days}d ${remainingHours}h` : `${hours}h ${minutes}m`;
}

function formatBytes(bytes) {
    if (!Number.isFinite(Number(bytes))) return "--";
    const units = ["B", "KB", "MB", "GB", "TB"];
    let value = Number(bytes), unit = 0;
    while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
    return `${value.toFixed(unit > 1 ? 1 : 0)} ${units[unit]}`;
}

function showToast(message, kind = "success") {
    const stack = $("toastStack");
    if (!stack || kind === "info") return;
    const toast = document.createElement("article");
    toast.className = `toast toast-${kind}`;
    toast.setAttribute("role", "status");
    const icon = document.createElement("span");
    icon.className = "toast-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = kind === "error" ? "!" : kind === "warning" ? "⚠" : "✓";
    const content = document.createElement("span");
    content.className = "toast-copy";
    const title = document.createElement("strong");
    title.textContent = kind === "error" ? "Needs attention" : kind === "warning" ? "Check this result" : "All set";
    const detail = document.createElement("small");
    detail.textContent = message;
    content.append(title, detail);
    const close = document.createElement("button");
    close.className = "toast-dismiss";
    close.type = "button";
    close.setAttribute("aria-label", "Dismiss notification");
    close.textContent = "×";
    toast.append(icon, content, close);
    stack.prepend(toast);
    const dismiss = () => {
        if (toast.classList.contains("toast-leaving")) return;
        toast.classList.add("toast-leaving");
        window.setTimeout(() => toast.remove(), 220);
    };
    close.addEventListener("click", dismiss);
    window.setTimeout(dismiss, 5200);
    while (stack.children.length > 3) stack.lastElementChild.remove();
    requestAnimationFrame(() => toast.classList.add("toast-visible"));
}

// Only problems interrupt the user; routine results are already visible on the page.
function notify(message, kind = "info") {
    if (kind === "warning" || kind === "error") showToast(message, kind);
}

async function fetchJSON(url, options) {
    const response = await fetch(url, options);
    const data = await response.json();
    if (!response.ok) {
        throw new Error(data.error || `Request failed (${response.status})`);
    }
    return data;
}

function setSystemStatus(online) {
    const status = $("systemStatus");
    status.classList.toggle("offline", !online);
    status.innerHTML = `<i></i> ${online ? "System online" : "Connection lost"}`;
    if (lastConnectionState !== online) {
        if (!online) notify("System monitor connection lost. Retrying automatically.", "error");
        else if (lastConnectionState === false) showToast("System monitor reconnected.", "success");
        lastConnectionState = online;
    }
}

function updateResourceHealth(data) {
    const conditions = [
        ["CPU", Number(data.cpu) >= resourceThresholds.cpu, `${Number(data.cpu).toFixed(0)}%`],
        ["Memory", Number(data.memory) >= resourceThresholds.memory, `${Number(data.memory).toFixed(0)}%`],
        ["Disk", Number(data.disk) >= resourceThresholds.disk, `${Number(data.disk).toFixed(0)}%`]
    ];
    conditions.forEach(([name, warning, reading]) => {
        const wasActive = activeResourceAlerts.has(name);
        if (warning && !wasActive && Date.now() - (lastAlertAt[name] || 0) > ALERT_COOLDOWN_MS) {
            lastAlertAt[name] = Date.now();
            notify(`High ${name.toLowerCase()} usage detected (${reading}).`, "warning");
        }
        if (warning) activeResourceAlerts.add(name);
        else activeResourceAlerts.delete(name);
    });
    const indicator = $("resourceHealth");
    const hasAlerts = activeResourceAlerts.size > 0;
    indicator.classList.toggle("warning", hasAlerts);
    indicator.innerHTML = `<i></i> ${hasAlerts ? `High ${[...activeResourceAlerts].join(" · ")} usage` : "Resources healthy"}`;
}

function loadAlertThresholds() {
    try {
        const saved = JSON.parse(localStorage.getItem("os-simulator-alert-thresholds") || "null");
        if (saved && ["cpu", "memory", "disk"].every(key => Number.isInteger(saved[key]) && saved[key] >= 50 && saved[key] <= 100)) {
            resourceThresholds = saved;
        }
    } catch (error) {
        console.warn("Could not restore alert thresholds:", error);
    }
    $("cpuThreshold").value = resourceThresholds.cpu;
    $("memoryThreshold").value = resourceThresholds.memory;
    $("diskThreshold").value = resourceThresholds.disk;
}

function saveAlertThresholds(reset = false) {
    const next = reset ? { ...DEFAULT_ALERT_THRESHOLDS } : {
        cpu: Number($("cpuThreshold").value),
        memory: Number($("memoryThreshold").value),
        disk: Number($("diskThreshold").value)
    };
    if (Object.values(next).some(value => !Number.isInteger(value) || value < 50 || value > 100)) {
        $("thresholdStatus").textContent = "Enter whole-number thresholds from 50% to 100%.";
        return;
    }
    resourceThresholds = next;
    $("cpuThreshold").value = next.cpu;
    $("memoryThreshold").value = next.memory;
    $("diskThreshold").value = next.disk;
    try {
        localStorage.setItem("os-simulator-alert-thresholds", JSON.stringify(next));
        $("thresholdStatus").textContent = reset ? "Default thresholds restored." : "Thresholds saved on this device.";
    } catch (error) {
        $("thresholdStatus").textContent = "Thresholds active for this session.";
    }
    if (latestStats) updateResourceHealth(latestStats);
}

function applyAccentTheme(theme, save = false) {
    const allowedThemes = ["mint", "ocean", "violet"];
    const selected = allowedThemes.includes(theme) ? theme : "mint";
    document.body.dataset.accent = selected;
    $("accentTheme").value = selected;
    if (!save) return;
    try {
        localStorage.setItem("os-simulator-accent", selected);
        $("appearanceStatus").textContent = `${$("accentTheme").selectedOptions[0].text} saved on this device.`;
    } catch (error) {
        $("appearanceStatus").textContent = "Accent applied for this session.";
    }
}

function loadAccentTheme() {
    try {
        const saved = localStorage.getItem("os-simulator-accent");
        applyAccentTheme(saved || "mint");
        if (saved && ["mint", "ocean", "violet"].includes(saved)) {
            $("appearanceStatus").textContent = `${$("accentTheme").selectedOptions[0].text} loaded from this device.`;
        }
    } catch (error) {
        applyAccentTheme("mint");
    }
}

async function loadStats() {
    try {
        const data = await fetchJSON("/api/stats");
        latestStats = data;
        updateResourceHealth(data);
        const cpu = Number(data.cpu);
        const memory = Number(data.memory);
        $("cpu").textContent = Number.isFinite(cpu) ? cpu.toFixed(1) : "--";
        $("memory").textContent = Number.isFinite(memory) ? memory.toFixed(1) : "--";
        $("cpuBar").style.width = `${Math.max(0, Math.min(100, cpu || 0))}%`;
        $("memoryBar").style.width = `${Math.max(0, Math.min(100, memory || 0))}%`;
        $("cpuDetail").textContent = "Live processor load";
        $("memoryDetail").textContent =
            `${data.used_memory} GB used of ${data.total_memory} GB`;
        $("processCount").textContent = Number(data.processes).toLocaleString();
        $("uptime").textContent = formatUptime(Number(data.uptime));
        $("coreCount").textContent = Number(data.cores).toLocaleString();
        $("threadCount").textContent = Number(data.threads).toLocaleString();
        $("runningCount").textContent = Number(data.running).toLocaleString();
        $("diskUsage").textContent = `${Number(data.disk).toFixed(1)}%`;
        $("diskDetail").textContent = `${data.disk_used} GB of ${data.disk_total} GB`;
        $("swapUsage").textContent = `${Number(data.swap).toFixed(1)}%`;
        $("networkTotals").textContent = `${formatBytes(data.network_recv)} / ${formatBytes(data.network_sent)}`;
        $("osName").textContent = data.os_name || "Unknown";
        $("osRelease").textContent = data.os_release || "Unknown";
        $("architecture").textContent = data.architecture || "Unknown";
        $("lastUpdated").textContent = `Updated ${new Date().toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit"
        })}`;
        const sampledAt = Date.now();
        const previous = resourceHistory[resourceHistory.length - 1];
        const elapsed = previous ? Math.max(0.001, (sampledAt - previous.time) / 1000) : 1;
        const diskReadRate = previous && Number.isFinite(Number(data.disk_read))
            ? Math.max(0, (Number(data.disk_read) - previous.diskRead) / elapsed) : 0;
        const diskWriteRate = previous && Number.isFinite(Number(data.disk_write))
            ? Math.max(0, (Number(data.disk_write) - previous.diskWrite) / elapsed) : 0;
        const networkReceiveRate = previous && Number.isFinite(Number(data.network_recv))
            ? Math.max(0, (Number(data.network_recv) - previous.networkRecv) / elapsed) : 0;
        const networkSendRate = previous && Number.isFinite(Number(data.network_sent))
            ? Math.max(0, (Number(data.network_sent) - previous.networkSend) / elapsed) : 0;
        $("networkRate").textContent = `${formatBytes(networkReceiveRate)}/s · ${formatBytes(networkSendRate)}/s`;
        resourceHistory.push({
            time: sampledAt, cpu: cpu || 0, memory: memory || 0,
            processes: Number(data.processes) || 0,
            diskRead: Number(data.disk_read) || 0, diskWrite: Number(data.disk_write) || 0,
            diskReadRate, diskWriteRate,
            networkRecv: Number(data.network_recv) || 0, networkSend: Number(data.network_sent) || 0,
            networkReceiveRate, networkSendRate,
            cores: Array.isArray(data.cpu_per_core) ? data.cpu_per_core.map(Number) : [],
            diskRate: diskReadRate + diskWriteRate
        });
        if (resourceHistory.length > 30) resourceHistory.shift();
        drawMetricSparklines();
        drawResourceChart();
        setSystemStatus(true);
    } catch (error) {
        console.error("Could not load system statistics:", error);
        $("cpuDetail").textContent = "Unable to reach the system monitor";
        setSystemStatus(false);
    }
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
    const left = 48;
    const right = width - 10;
    const top = 16;
    const bottom = height - 26;
    context.clearRect(0, 0, width, height);
    $("chartEmpty").classList.toggle("hidden", resourceHistory.length > 0);
    const palette = ["#39a4ff", "#19d999", "#bd83ff", "#ffc45a", "#ff718e", "#62d9e8", "#89a7ff", "#c1e267", "#ff9b58", "#e77ee2", "#59c6a6", "#e6d06a"];
    const coreCount = Math.max(1, ...(latestStats?.cpu_per_core || []).map((_, index) => index + 1));
    const chartConfig = {
        cpu: { title: "CPU utilization", unit: "%", max: 100, series: [{ key: "cpu", label: "Total CPU", color: "#289bff" }] },
        memory: { title: "Memory usage", unit: "%", max: 100, series: [{ key: "memory", label: "Memory", color: "#16d996" }] },
        processes: { title: "Active processes", unit: "", max: null, series: [{ key: "processes", label: "Processes", color: "#ae70ff" }] },
        disk: { title: "Disk I/O throughput", unit: "MB/s", rate: true, max: null, series: [
            { key: "diskReadRate", label: "Read", color: "#ffb642" },
            { key: "diskWriteRate", label: "Write", color: "#f273ae" }
        ] },
        cores: { title: "Per-core CPU load", unit: "%", max: 100, series: Array.from({ length: coreCount }, (_, index) => ({ key: `core-${index}`, label: `Core ${index + 1}`, color: palette[index % palette.length] })) },
        network: { title: "Network throughput", unit: "MB/s", rate: true, max: null, series: [
            { key: "networkReceiveRate", label: "Receive", color: "#39a4ff" },
            { key: "networkSendRate", label: "Send", color: "#19d999" }
        ] }
    }[selectedChart];
    $("chartTitle").textContent = chartConfig.title;
    $("resourceChart").setAttribute("aria-label", `Live ${chartConfig.title.toLowerCase()} over the last minute`);
    const seriesValues = chartConfig.series.map(series => resourceHistory.map(point => {
        const value = series.key.startsWith("core-") ? (point.cores[Number(series.key.slice(5))] || 0) : (point[series.key] || 0);
        return chartConfig.rate ? value / (1024 * 1024) : value;
    }));
    const peak = Math.max(0, ...seriesValues.flat());
    const axisMax = chartConfig.max || (chartConfig.rate ? Math.max(0.1, Math.ceil(peak * 10) / 10) : Math.max(1, Math.ceil(peak * 1.15)));
    const latestValues = seriesValues.map(values => values[values.length - 1] || 0);
    let currentText = "Waiting for readings";
    if (resourceHistory.length && selectedChart === "cores") {
        const average = latestValues.reduce((sum, value) => sum + value, 0) / latestValues.length;
        currentText = `${latestValues.length} cores · ${average.toFixed(1)}% average · ${Math.max(...latestValues).toFixed(1)}% peak`;
    } else if (resourceHistory.length && (selectedChart === "disk" || selectedChart === "network")) {
        currentText = `${chartConfig.title}: ${chartConfig.series.map((series, index) => `${series.label} ${formatBytes(latestValues[index] * 1024 * 1024)}/s`).join(" · ")}`;
    } else if (resourceHistory.length) {
        currentText = `${chartConfig.title}: ${latestValues[0].toFixed(selectedChart === "processes" ? 0 : 1)}${chartConfig.unit}`;
    }
    $("chartCurrent").textContent = currentText;
    const legendSeries = chartConfig.series.length > 18
        ? [...chartConfig.series.slice(0, 18), { label: `+${chartConfig.series.length - 18} cores`, color: "#7180a3" }]
        : chartConfig.series;
    $("chartLegend").innerHTML = legendSeries.map(series => `<span><i style="background:${series.color}"></i>${escapeHTML(series.label)}</span>`).join("");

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
        const label = chartConfig.unit === "%" ? `${Math.round(value)}%`
            : chartConfig.rate ? `${value.toFixed(1)}` : `${Math.round(value)}`;
        context.fillText(label, left - 9, y);
    }

    if (!resourceHistory.length) return;
    const allPoints = seriesValues.map((values, seriesIndex) => {
        const points = values.map((value, index) => ({
            x: values.length === 1 ? (left + right) / 2 : left + index / (values.length - 1) * (right - left),
            y: bottom - Math.max(0, Math.min(axisMax, value)) / axisMax * (bottom - top)
        }));
        const color = chartConfig.series[seriesIndex].color;
        if (seriesValues.length === 1) {
            const gradient = context.createLinearGradient(0, top, 0, bottom);
            gradient.addColorStop(0, `${color}66`);
            gradient.addColorStop(1, `${color}03`);
            context.beginPath();
            context.moveTo(points[0].x, bottom);
            points.forEach(point => context.lineTo(point.x, point.y));
            context.lineTo(points[points.length - 1].x, bottom);
            context.closePath();
            context.fillStyle = gradient;
            context.fill();
        }
        context.beginPath();
        points.forEach((point, index) => index ? context.lineTo(point.x, point.y) : context.moveTo(point.x, point.y));
        context.strokeStyle = color;
        context.lineWidth = seriesValues.length > 1 ? 1.5 : 2.5;
        context.lineJoin = "round";
        context.lineCap = "round";
        context.stroke();
        if (seriesValues.length <= 18) {
            const point = points[points.length - 1];
            context.beginPath();
            context.arc(point.x, point.y, 2.5, 0, Math.PI * 2);
            context.fillStyle = color;
            context.fill();
            context.strokeStyle = "#f2f5ff";
            context.lineWidth = 1;
            context.stroke();
        }
        return points;
    });

    context.textAlign = "center";
    context.textBaseline = "top";
    context.fillStyle = "#8592b7";
    const ticks = Math.min(6, resourceHistory.length);
    for (let index = 0; index < ticks; index += 1) {
        const pointIndex = ticks === 1 ? resourceHistory.length - 1 : Math.round(index / (ticks - 1) * (resourceHistory.length - 1));
        const point = resourceHistory[pointIndex];
        const x = allPoints[0][pointIndex].x;
        context.beginPath(); context.moveTo(x, top); context.lineTo(x, bottom); context.strokeStyle = "#ffffff0b"; context.stroke();
        context.fillText(new Date(point.time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }), x, bottom + 7);
    }
}

function renderProcesses() {
    const query = $("processSearch").value.trim().toLocaleLowerCase();
    const sort = $("processSort").value;
    const processes = currentProcesses
        .filter(process => process.name.toLocaleLowerCase().includes(query))
        .sort((a, b) => {
            if (sort === "name") return a.name.localeCompare(b.name);
            if (sort === "pid") return a.pid - b.pid;
            return b[sort] - a[sort];
        });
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
            <td>${Number(process.threads) || 0}</td>
            <td><span class="status-tag ${escapeHTML(status)}">${escapeHTML(status)}</span></td>
            <td><button class="inspect-process" type="button" data-pid="${Number(process.pid)}">Inspect</button></td>
        </tr>`;
    }).join("");
    $("processSummary").textContent = `Showing ${processes.length} of ${currentProcesses.length} processes`;
}

async function loadProcesses() {
    const tbody = $("processTable");
    try {
        currentProcesses = await fetchJSON("/api/processes");
        renderProcesses();
    } catch (error) {
        console.error("Could not load processes:", error);
        tbody.innerHTML = "<tr><td colspan='7' class='table-message'>Unable to load processes. Check the system monitor.</td></tr>";
        $("processSummary").textContent = "Process data unavailable";
    }
}

function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, ch => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;",
        '"': "&quot;", "'": "&#39;"
    })[ch]);
}

function inspectProcess(pid) {
    const process = currentProcesses.find(item => item.pid === pid);
    if (!process) return;
    $("inspectName").textContent = process.name || "Unknown process";
    $("inspectPid").textContent = process.pid;
    $("inspectCpu").textContent = `${Number(process.cpu || 0).toFixed(2)}%`;
    $("inspectMemory").textContent = `${Number(process.memory || 0).toFixed(2)}%`;
    $("inspectRss").textContent = `${Number(process.rss_mb || 0).toFixed(1)} MB`;
    $("inspectThreads").textContent = Number(process.threads || 0).toLocaleString();
    $("inspectStatus").textContent = process.status || "Unknown";
    $("inspectUser").textContent = process.user || "Unknown";
    $("inspectCreated").textContent = process.created
        ? new Date(Number(process.created) * 1000).toLocaleString() : "Unknown";
    $("processDialog").showModal();
}

function formatNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number.toFixed(2) : "—";
}

function updateWorkloadControls() {
    const count = $("workloadTable").rows.length;
    $("workloadBadge").textContent = `${count} PROCESS${count === 1 ? "" : "ES"}`;
    $("addProcess").disabled = count >= MAX_PROCESSES;
    $("workloadTable").querySelectorAll(".remove-process").forEach(button => { button.disabled = count <= 1; });
}

function setWorkloadStatus(message) {
    $("workloadStatus").textContent = message;
    $("workloadStatus").classList.remove("has-error");
}

function renderWorkload(jobs, status = "Unsaved workload changes") {
    $("workloadTable").innerHTML = jobs.map(job => `<tr>
        <td><input class="workload-input workload-name" data-field="name" maxlength="24" value="${escapeHTML(job.name)}" aria-label="Process name"></td>
        <td><input class="workload-input" data-field="arrival" type="number" min="0" max="10000" step="1" value="${job.arrival}" aria-label="Arrival time"></td>
        <td><input class="workload-input" data-field="burst" type="number" min="1" max="500" step="1" value="${job.burst}" aria-label="CPU burst"></td>
        <td><input class="workload-input" data-field="priority" type="number" min="1" max="10" step="1" value="${job.priority}" aria-label="Priority"></td>
        <td><button class="remove-process" type="button" aria-label="Remove ${escapeHTML(job.name)}" title="Remove process">×</button></td>
    </tr>`).join("");
    updateWorkloadControls();
    setWorkloadStatus(status);
    scheduleAutoRun();
}

function readWorkload() {
    const jobs = [...$("workloadTable").querySelectorAll("tr")].map(row => {
        const getValue = field => row.querySelector(`[data-field="${field}"]`).value.trim();
        return {
            name: getValue("name"),
            arrival: Number(getValue("arrival")),
            burst: Number(getValue("burst")),
            priority: Number(getValue("priority"))
        };
    });
    if (!jobs.length || jobs.length > MAX_PROCESSES) {
        throw new Error(`Add between 1 and ${MAX_PROCESSES} processes to your workload.`);
    }
    const names = new Set();
    let totalBurst = 0;
    for (const job of jobs) {
        if (!job.name || job.name.length > 24) {
            throw new Error("Each process needs a name of 1–24 characters.");
        }
        if (names.has(job.name.toLocaleLowerCase())) {
            throw new Error("Process names must be unique.");
        }
        names.add(job.name.toLocaleLowerCase());
        if (!Number.isInteger(job.arrival) || job.arrival < 0 || job.arrival > 10000) {
            throw new Error(`${job.name}: arrival must be a whole number from 0 to 10,000.`);
        }
        if (!Number.isInteger(job.burst) || job.burst < 1 || job.burst > 500) {
            throw new Error(`${job.name}: CPU burst must be a whole number from 1 to 500.`);
        }
        if (!Number.isInteger(job.priority) || job.priority < 1 || job.priority > 10) {
            throw new Error(`${job.name}: priority must be a whole number from 1 to 10.`);
        }
        totalBurst += job.burst;
    }
    if (totalBurst > 500) {
        throw new Error("Total CPU burst time cannot exceed 500 units.");
    }
    return jobs;
}

function saveWorkload() {
    try {
        const jobs = readWorkload();
        localStorage.setItem(WORKLOAD_KEY, JSON.stringify(jobs));
        setWorkloadStatus("Workload saved in this browser");
    } catch (error) {
        $("workloadStatus").textContent = error.message;
        $("workloadStatus").classList.add("has-error");
    }
}

function addProcess() {
    const rows = [...$("workloadTable").querySelectorAll("tr")];
    if (rows.length >= MAX_PROCESSES) return;
    const existing = new Set(rows.map(row =>
        row.querySelector('[data-field="name"]').value.trim().toLocaleLowerCase()
    ));
    let suffix = rows.length + 1;
    let name = `Process ${String.fromCharCode(64 + Math.min(suffix, 26))}`;
    while (existing.has(name.toLocaleLowerCase())) {
        suffix += 1;
        name = `Process ${suffix}`;
    }
    const jobs = rows.map(row => ({
        name: row.querySelector('[data-field="name"]').value,
        arrival: Number(row.querySelector('[data-field="arrival"]').value),
        burst: Number(row.querySelector('[data-field="burst"]').value),
        priority: Number(row.querySelector('[data-field="priority"]').value)
    }));
    jobs.push({ name, arrival: 0, burst: 5, priority: 5 });
    renderWorkload(jobs);
    document.querySelector("#workloadTable tr:last-child [data-field='name']").focus();
}

function loadWorkloadPreset(preset) {
    const presets = {
        cpu: [
            { name: "Compile", arrival: 0, burst: 14, priority: 3 },
            { name: "Render", arrival: 1, burst: 11, priority: 4 },
            { name: "Index", arrival: 2, burst: 16, priority: 5 },
            { name: "Encode", arrival: 3, burst: 9, priority: 2 }
        ],
        io: [
            { name: "Browser", arrival: 0, burst: 3, priority: 3 },
            { name: "Editor", arrival: 2, burst: 2, priority: 2 },
            { name: "Sync", arrival: 4, burst: 4, priority: 4 },
            { name: "Terminal", arrival: 6, burst: 2, priority: 1 }
        ],
        priority: [
            { name: "Urgent", arrival: 0, burst: 7, priority: 1 },
            { name: "Backup", arrival: 1, burst: 12, priority: 8 },
            { name: "Service", arrival: 2, burst: 8, priority: 5 },
            { name: "Update", arrival: 3, burst: 10, priority: 9 }
        ]
    };
    if (presets[preset]) renderWorkload(presets[preset].map(job => ({ ...job })), "Preset loaded");
}

function exportResultsCSV() {
    const data = cpuState.lastResult;
    if (!data) return;
    const columns = ["name", "arrival", "burst", "priority", "first_start", "completion", "turnaround", "waiting", "response"];
    const csvCell = value => `"${String(value).replace(/"/g, '""')}"`;
    const content = [
        columns.join(","),
        ...data.results.map(result =>
            columns.map(column => csvCell(result[column])).join(",")
        )
    ].join("\r\n");
    const url = URL.createObjectURL(new Blob([content], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `os-simulator-${data.algorithm.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-results.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportProcessesCSV() {
    const columns = ["pid", "name", "cpu", "memory", "rss_mb", "threads", "status", "user", "created"];
    const cell = value => `"${String(value ?? "").replace(/"/g, '""')}"`;
    const csv = [columns.join(","), ...currentProcesses.map(process => columns.map(key => cell(process[key])).join(","))].join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a"); link.href = url; link.download = "os-resource-processes.csv"; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function processListVisible() {
    return !$("processes").hidden && !document.querySelector('[data-view-container="overview"]').hidden;
}

function scheduleMonitor() {
    window.clearInterval(monitorTimer);
    if (!monitorPaused) monitorTimer = window.setInterval(() => {
        loadStats();
        if (processListVisible()) loadProcesses();
    }, Number($("refreshRate").value));
}

// ---------------------------------------------------------------------------
// CPU scheduling: algorithm guides, results, and step-by-step walkthrough
// ---------------------------------------------------------------------------
const ALGORITHMS = ["FCFS", "SJF", "SRTF", "LJF", "LRTF", "HRRN", "Priority", "Priority Preemptive", "Aging", "Round Robin", "Multilevel Queue", "MLFQ"];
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
    "LJF": {
        name: "Longest Job First", mode: "NON-PREEMPTIVE",
        summary: "The opposite of SJF: when the CPU becomes free, the longest job runs first.",
        steps: ["Wait until the CPU is free.", "Among the ready processes, pick the one with the largest burst time.", "Run it to completion, then choose again."],
        formula: "Pick max(burst time) among the ready processes.",
        example: "Ready: A (burst 9) and B (burst 4). A runs first, so B waits 9 units.",
        pros: ["Long jobs are never starved", "Simple rule"],
        cons: ["Very high average waiting time", "Short and interactive jobs wait a long time", "Mostly useful as a contrast to SJF"]
    },
    "LRTF": {
        name: "Longest Remaining Time First", mode: "PREEMPTIVE",
        summary: "Preemptive LJF: the process with the most work left always runs.",
        steps: ["At each arrival, compare the remaining time of every ready process.", "The process with the most remaining time gets the CPU.", "The running process is preempted if another process now has more work left."],
        formula: "At every arrival, pick max(remaining time).",
        example: "A has 3 units left when B arrives needing 6, so B takes the CPU.",
        pros: ["Keeps long jobs moving", "Jobs tend to finish close together"],
        cons: ["Worst average waiting and turnaround times", "Many context switches", "Rarely used in real systems"]
    },
    "HRRN": {
        name: "Highest Response Ratio Next", mode: "NON-PREEMPTIVE",
        summary: "Balances short jobs against long-waiting jobs with a ratio that grows while a process waits.",
        steps: ["When the CPU is free, compute the response ratio of every ready process.", "Response ratio = (waiting time + burst time) ÷ burst time.", "Run the process with the highest ratio to completion.", "Waiting raises a ratio, so long jobs eventually win."],
        formula: "Response ratio = (W + S) ÷ S. Pick the highest.",
        example: "B waited 7 with burst 4: (7 + 4) ÷ 4 = 2.75. C waited 6 with burst 9: (6 + 9) ÷ 9 = 1.67. B runs.",
        pros: ["Favors short jobs, like SJF", "Prevents starvation because waiting raises the ratio"],
        cons: ["Needs burst estimates", "Extra calculation at every decision", "Non-preemptive, so urgent newcomers still wait"]
    },
    "Priority": {
        name: "Priority Scheduling (non-preemptive)", mode: "NON-PREEMPTIVE",
        summary: "Each process has a priority number; the most important ready process runs next.",
        steps: ["Every process carries a priority (here, a lower number means a higher priority).", "When the CPU is free, pick the ready process with the best priority.", "It runs to completion even if a more important process arrives."],
        formula: "Pick min(priority number) among the ready processes.",
        example: "Ready: A (priority 3) and B (priority 1). B runs first.",
        pros: ["Important work is served first", "Easy to map to real-world importance"],
        cons: ["Low-priority processes can starve", "An urgent arrival still waits for the running job"]
    },
    "Priority Preemptive": {
        name: "Priority Scheduling (preemptive)", mode: "PREEMPTIVE",
        summary: "The most important ready process always runs, interrupting less important work.",
        steps: ["Every process carries a priority (lower number = higher priority).", "At each arrival, compare the priorities of all ready processes, including the running one.", "If a newcomer has a better priority, it preempts the running process.", "A preempted process waits in the ready queue with its remaining time."],
        formula: "At every arrival, pick min(priority number).",
        example: "A (priority 5) is running when B (priority 1) arrives. B takes the CPU immediately.",
        pros: ["Urgent processes get the CPU immediately", "Good response for high-priority work"],
        cons: ["Low-priority processes can starve", "More context switches than the non-preemptive version"]
    },
    "Aging": {
        name: "Priority with Aging", mode: "STARVATION AWARE",
        summary: "Priority scheduling that slowly raises the priority of waiting processes so none starve.",
        steps: ["Start from each process's base priority (lower number = higher priority).", "For every 2 time units a process waits, its priority number drops by 1 (to a minimum of 0).", "When the CPU is free, the process with the best effective priority runs to completion.", "Long-waiting processes eventually reach the top."],
        formula: "Effective priority = base priority − ⌊waiting time ÷ 2⌋. Pick the lowest.",
        example: "C has priority 4 and has waited 8 units: 4 − ⌊8 ÷ 2⌋ = 0, so it can now beat a fresh priority 1 process.",
        pros: ["Prevents starvation", "Still respects priorities in the short term"],
        cons: ["The aging rate needs tuning", "High-priority work can be delayed by aged processes"]
    },
    "Round Robin": {
        name: "Round Robin", mode: "TIME-SLICED",
        summary: "Every ready process takes turns on the CPU for a fixed time slice called the quantum.",
        steps: ["Ready processes wait in a first-in, first-out queue.", "The process at the front runs for at most one quantum.", "If it finishes, it leaves; otherwise it goes to the back of the queue.", "Processes that arrive during a turn join the queue before the preempted process."],
        formula: "Run the front of the queue for min(quantum, remaining time).",
        example: "With quantum 2, A (burst 5) runs 2 units, then goes to the back with 3 units left.",
        pros: ["Fair: every process gets regular CPU time", "Good response time for interactive systems", "No starvation"],
        cons: ["A small quantum causes many context switches", "A large quantum behaves like FCFS", "Average turnaround can be higher than SJF"]
    },
    "Multilevel Queue": {
        name: "Multilevel Queue", mode: "FIXED QUEUES",
        summary: "Processes are permanently placed in one of several queues by priority; higher queues always go first.",
        steps: ["Queue 1 holds priorities 1–3, Queue 2 holds 4–7, and Queue 3 holds 8–10.", "A process stays in its queue for its whole life.", "The CPU always serves the highest non-empty queue, using Round Robin inside it.", "A process arriving in a higher queue preempts a process from a lower queue."],
        formula: "Pick the highest non-empty queue, then the front of that queue.",
        example: "A system process (priority 2) is in Queue 1, so it always runs before a batch job (priority 9) in Queue 3.",
        pros: ["Separates classes of work, such as system, interactive and batch", "Low scheduling overhead"],
        cons: ["Lower queues can starve", "Inflexible: a process can never change queue"]
    },
    "MLFQ": {
        name: "Multilevel Feedback Queue", mode: "FEEDBACK QUEUES",
        summary: "Processes move between queues based on how much CPU they use, so short interactive jobs stay fast.",
        steps: ["Every new process starts in Queue 1, the highest priority.", "Queue 1 uses the base quantum, Queue 2 twice that, and Queue 3 four times.", "A process that uses its whole quantum is demoted one queue.", "Every 8 base quanta, a priority boost moves every process back to Queue 1, so nobody starves."],
        formula: "Pick the highest non-empty queue. Using the full quantum means demotion.",
        example: "With quantum 2, A runs 2 units in Queue 1, is demoted to Queue 2, and next gets 4 units.",
        pros: ["Short and interactive jobs finish quickly without knowing burst times", "The priority boost prevents starvation"],
        cons: ["More complex to tune (queues, quanta, boost interval)", "CPU-heavy jobs sink to the lowest queue"]
    }
};

const cpuState = { selected: "FCFS", lastMode: "single", request: 0, autoRunTimer: null, initialized: false, lastResult: null };
const walk = { data: null, index: 0, timer: null, colors: new Map() };

function formatTime(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return "—";
    return Number.isInteger(number) ? String(number) : String(Number(number.toFixed(2)));
}

function shortName(name) {
    return String(name).replace(/^Process\s+/i, "P");
}

function plural(count, word) {
    return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function buildColorMap(results) {
    walk.colors = new Map(results.map((result, index) => [result.name, PROCESS_COLORS[index % PROCESS_COLORS.length]]));
}

function colorFor(name) {
    return walk.colors.get(name) || "#91b5ff";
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

function selectAlgorithm(algorithm, { focus = false, run = true } = {}) {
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
    if (run) runSimulation();
}

function readSchedulerInput(quiet) {
    const quantum = Number($("quantum").value);
    try {
        if (!Number.isInteger(quantum) || quantum < 1 || quantum > 100) {
            throw new Error("Time quantum must be a whole number from 1 to 100.");
        }
        const jobs = readWorkload();
        $("workloadStatus").classList.remove("has-error");
        return { jobs, quantum };
    } catch (error) {
        if (quiet) {
            $("workloadStatus").textContent = error.message;
            $("workloadStatus").classList.add("has-error");
        } else {
            $("simulationResult").innerHTML = `<p class="module-error">${escapeHTML(error.message)}</p>`;
        }
        return null;
    }
}

function requestSimulation(algorithm, jobs, quantum) {
    return fetchJSON("/api/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ algorithm, quantum, jobs })
    });
}

async function runSimulation({ quiet = false } = {}) {
    cpuState.lastMode = "single";
    cpuState.initialized = true;
    const input = readSchedulerInput(quiet);
    if (!input) return;
    const algorithm = cpuState.selected;
    const requestId = ++cpuState.request;
    $("simulationResult").setAttribute("aria-busy", "true");
    try {
        const data = await requestSimulation(algorithm, input.jobs, input.quantum);
        if (requestId === cpuState.request) renderSimulation(data);
    } catch (error) {
        if (requestId === cpuState.request) {
            $("simulationResult").innerHTML = `<p class="module-error">Simulation failed: ${escapeHTML(error.message)}</p>`;
        }
    } finally {
        if (requestId === cpuState.request) $("simulationResult").removeAttribute("aria-busy");
    }
}

function scheduleAutoRun() {
    window.clearTimeout(cpuState.autoRunTimer);
    if (!cpuState.initialized) return;
    cpuState.autoRunTimer = window.setTimeout(() => {
        if (cpuState.lastMode === "compare") compareSimulations({ quiet: true });
        else runSimulation({ quiet: true });
    }, 450);
}

function renderSimulation(data) {
    stopWalkthrough();
    cpuState.lastResult = data;
    walk.data = data;
    walk.index = 0;
    buildColorMap(data.results);
    const guide = algorithmGuides[data.algorithm];
    const usesQuantum = ["Round Robin", "Multilevel Queue", "MLFQ"].includes(data.algorithm);
    const busy = data.results.reduce((sum, result) => sum + result.burst, 0);
    const finish = data.steps.length ? data.steps[data.steps.length - 1].end : 0;
    const stat = (label, value, hint) => `<div class="result-stat"><span>${label}</span><strong>${value}</strong><small>${escapeHTML(hint)}</small></div>`;

    $("simulationResult").innerHTML = `
        <div class="result-header">
            <div><h3>${escapeHTML(guide.name)} results</h3><p>${plural(data.results.length, "process")}${usesQuantum ? ` · quantum ${data.quantum}` : ""} · everything finishes at t=${formatTime(finish)}</p></div>
            <button id="exportResults" class="button button-secondary export-button" type="button">Export CSV ↓</button>
        </div>
        <div class="result-stats">
            ${stat("Average waiting", `${formatNumber(data.average_waiting)} units`, "Mean time spent in the ready queue")}
            ${stat("Average turnaround", `${formatNumber(data.average_turnaround)} units`, "Mean time from arrival to completion")}
            ${stat("Average response", `${formatNumber(data.average_response)} units`, "Mean time until a process first runs")}
            ${stat("CPU utilization", `${formatNumber(data.cpu_utilization)}%`, `Busy ${formatTime(busy)} of ${formatTime(finish)} units`)}
            ${stat("Throughput", `${formatNumber(data.throughput)} / unit`, `${data.results.length} processes ÷ ${formatTime(finish)} units`)}
        </div>
        ${renderGantt(data)}
        ${renderWalkthrough(data)}
        ${renderMetricsTable(data)}`;
    $("exportResults").addEventListener("click", exportResultsCSV);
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
    const list = data.steps.map((step, index) => `<li><button type="button" data-step="${index}"><span class="walk-list-time">t=${formatTime(step.start)}–${formatTime(step.end)}</span><span class="walk-list-dot" style="background:${step.process ? colorFor(step.process) : "#3a475c"}"></span><span><strong>${escapeHTML(step.process || "Idle")}</strong> ${escapeHTML(step.reason)}${step.outcome ? ` ${escapeHTML(step.outcome)}` : ""}</span></button></li>`).join("");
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
        <td><span class="metric-process"><i style="background:${colorFor(result.name)}"></i>${escapeHTML(result.name)}</span></td>
        <td>${formatTime(result.arrival)}</td><td>${formatTime(result.burst)}</td><td>${formatTime(result.priority)}</td>
        <td>${formatTime(result.first_start)}</td><td>${formatTime(result.completion)}</td>
        ${cell(result.turnaround, `${formatTime(result.completion)} − ${formatTime(result.arrival)}`)}
        ${cell(result.waiting, `${formatTime(result.turnaround)} − ${formatTime(result.burst)}`)}
        ${cell(result.response, `${formatTime(result.first_start)} − ${formatTime(result.arrival)}`)}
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
        ? `<i style="background:${colorFor(step.process)}"></i>${escapeHTML(step.process)} ${step.continued ? "keeps the CPU" : "gets the CPU"}`
        : `<i class="idle-dot"></i>The CPU is idle`;
    const finished = walk.data.results.filter(result => result.completion <= step.end).map(result => result.name);
    $("walkCard").innerHTML = `
        <div class="walk-time"><span>Step ${walk.index + 1} of ${steps.length}</span><strong>t = ${formatTime(step.start)} → ${formatTime(step.end)}</strong><span>${plural(duration, "unit")}</span></div>
        <h5 class="walk-title">${title}</h5>
        ${step.arrived.length ? `<div class="walk-row"><span class="walk-label">Just arrived</span><div class="walk-chips">${chips(step.arrived.map(name => ({ name })), null)}</div></div>` : ""}
        ${step.ready.length ? `<div class="walk-row"><span class="walk-label">Ready queue at t=${formatTime(step.start)}</span><div class="walk-chips">${chips(step.ready, step.process)}</div></div>` : ""}
        <p class="walk-reason"><b>Why?</b> ${escapeHTML(step.reason)}</p>
        ${step.outcome ? `<p class="walk-outcome"><b>Then:</b> ${escapeHTML(step.outcome)}</p>` : ""}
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

async function compareSimulations({ quiet = false } = {}) {
    cpuState.lastMode = "compare";
    cpuState.initialized = true;
    const input = readSchedulerInput(quiet);
    if (!input) return;
    stopWalkthrough();
    walk.data = null;
    cpuState.lastResult = null;
    const requestId = ++cpuState.request;
    if (!quiet) $("simulationResult").innerHTML = `<p class='table-message'>Comparing ${ALGORITHMS.length} scheduling algorithms…</p>`;
    try {
        const comparisons = await Promise.all(ALGORITHMS.map(algorithm => requestSimulation(algorithm, input.jobs, input.quantum)));
        if (requestId !== cpuState.request) return;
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
            <td>${formatNumber(item.cpu_utilization)}%</td>
        </tr>`).join("");
        $("simulationResult").innerHTML = `<div class="result-header"><div><h3>Algorithm comparison</h3><p>The same ${plural(input.jobs.length, "process")} with quantum ${input.quantum}. Lower times are better; the best value in each column is highlighted.</p></div><span class="result-badge">${ALGORITHMS.length} algorithms</span></div>
            <div class="compare-summary">
                <p><b>Lowest average waiting:</b> ${escapeHTML(winners("waiting"))}</p>
                <p><b>Fastest average response:</b> ${escapeHTML(winners("response"))}</p>
                <p class="compare-tip">Select any row to open that algorithm with its step-by-step walkthrough.</p>
            </div>
            <div class="table-wrap"><table class="comparison-table"><thead><tr><th>ALGORITHM</th><th>AVG. WAITING</th><th>AVG. TURNAROUND</th><th>AVG. RESPONSE</th><th>CPU UTILIZATION</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    } catch (error) {
        if (requestId === cpuState.request) {
            $("simulationResult").innerHTML = `<p class="module-error">Comparison failed: ${escapeHTML(error.message)}</p>`;
        }
    }
}

$("algorithmTabs").addEventListener("click", event => {
    const tab = event.target.closest(".algorithm-tab");
    if (tab) selectAlgorithm(tab.dataset.algorithm);
});
$("algorithmTabs").addEventListener("keydown", event => {
    if (!event.target.matches(".algorithm-tab")) return;
    const tabs = [...document.querySelectorAll(".algorithm-tab")];
    const current = tabs.indexOf(event.target);
    const targets = { ArrowRight: (current + 1) % tabs.length, ArrowLeft: (current - 1 + tabs.length) % tabs.length, Home: 0, End: tabs.length - 1 };
    if (!(event.key in targets)) return;
    event.preventDefault();
    selectAlgorithm(tabs[targets[event.key]].dataset.algorithm, { focus: true });
});
$("simulationResult").addEventListener("click", event => {
    const control = event.target.closest("[data-walk]");
    if (control) { handleWalkControl(control.dataset.walk); return; }
    const stepTarget = event.target.closest("[data-step]");
    if (stepTarget) { stopWalkthrough(); showStep(Number(stepTarget.dataset.step)); return; }
    const row = event.target.closest("tr[data-algorithm]");
    if (row) selectAlgorithm(row.dataset.algorithm);
});
$("simulationResult").addEventListener("input", event => {
    if (event.target.id === "walkSlider") { stopWalkthrough(); showStep(Number(event.target.value)); }
});
$("simulationResult").addEventListener("keydown", event => {
    const row = event.target.closest("tr[data-algorithm]");
    if (row && (event.key === "Enter" || event.key === " ")) {
        event.preventDefault();
        selectAlgorithm(row.dataset.algorithm);
        return;
    }
    if (!event.target.closest("#walkthrough") || event.target.id === "walkSlider") return;
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        event.preventDefault();
        handleWalkControl(event.key === "ArrowRight" ? "next" : "prev");
    }
});
$("runSimulation").addEventListener("click", () => runSimulation());
$("compareSimulation").addEventListener("click", () => compareSimulations());
$("quantum").addEventListener("input", scheduleAutoRun);

const viewLabels = {
    dashboard: "Dashboard", processes: "Process Manager", resources: "Resource Monitor",
    cpu: "CPU Scheduling", memory: "Memory Manager", partitions: "Partition Allocator", disk: "Disk Scheduling",
    deadlock: "Deadlock & Safety", sync: "Synchronization", files: "File Allocation",
    system: "System Info"
};
const viewDescriptions = {
    processes: "Inspect live CPU, memory, thread count, and process state.",
    resources: "Follow CPU, memory, process, and disk activity over time.",
    cpu: "Learn how each CPU scheduling policy works, step by step, on your own workload.",
    system: "Review live host resource and operating system telemetry."
};
const quickCommands = [
    ...Object.entries(viewLabels).map(([view, label]) => ({
        label, detail: viewDescriptions[view] || `Open the ${label.toLowerCase()} workspace`, category: "Module", view
    })),
    { label: "Compare CPU algorithms", detail: "Run all 12 scheduling policies on the current workload", category: "Action", action: "compare-cpu" },
    ...ALGORITHMS.map(algorithm => ({ label: `Learn ${algorithmGuides[algorithm].name}`, detail: algorithmGuides[algorithm].summary, category: "Learn", algorithm })),
    { label: "Refresh live system data", detail: "Update resource readings and the process list now", category: "Action", action: "refresh" }
];

function renderQuickCommands(query = "") {
    const normalized = query.trim().toLocaleLowerCase();
    const matches = quickCommands.filter(command => `${command.label} ${command.detail} ${command.category}`.toLocaleLowerCase().includes(normalized));
    $("quickCommands").innerHTML = matches.length ? matches.map(command => `
        <button class="quick-command" type="button" data-view="${command.view || ""}" data-action="${command.action || ""}" data-algorithm="${escapeHTML(command.algorithm || "")}">
            <span class="quick-command-icon" aria-hidden="true">${command.category === "Module" ? "↗" : command.category === "Learn" ? "?" : "⚡"}</span>
            <span class="quick-command-copy"><strong>${escapeHTML(command.label)}</strong><small>${escapeHTML(command.detail)}</small></span>
            <span class="quick-command-category">${command.category}</span>
        </button>`).join("") : `<p class="quick-no-results">No matching modules or actions.</p>`;
}

function runQuickCommand(button) {
    if (!button) return;
    const dialog = $("quickDialog");
    const { view, action, algorithm } = button.dataset;
    dialog.close();
    if (view) switchView(view, true);
    if (algorithm) {
        switchView("cpu", true);
        selectAlgorithm(algorithm);
    } else if (action === "compare-cpu") {
        switchView("cpu", true);
        compareSimulations();
    } else if (action === "refresh") {
        loadStats();
        loadProcesses();
    }
}

function switchView(view, updateHistory = false) {
    if (!viewLabels[view]) return;
    const visiblePages = {
        dashboard: ["dashboard", "resources", "processes"],
        processes: ["processes"], resources: ["resources"],
        cpu: ["cpu"], memory: ["memory"], partitions: ["partitions"], disk: ["disk"],
        deadlock: ["deadlock"], sync: ["sync"], files: ["files"],
        system: ["system"]
    }[view];
    document.querySelectorAll("[data-view-page]").forEach(element => {
        element.hidden = !visiblePages.includes(element.dataset.viewPage);
    });
    const overview = document.querySelector('[data-view-container="overview"]');
    const operations = document.querySelector('[data-view-container="operations"]');
    overview.hidden = !["dashboard", "resources", "processes"].includes(view);
    operations.hidden = view !== "cpu";
    const telemetry = document.querySelector(".advanced-telemetry");
    telemetry.open = view === "system";
    document.querySelectorAll(".nav-link[data-view]").forEach(link => {
        link.classList.toggle("active", link.dataset.view === view);
        if (link.dataset.view === view) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
    });
    $("breadcrumbCurrent").textContent = viewLabels[view].toLocaleUpperCase();
    const moduleHeading = $("moduleHeading");
    const hasGenericHeading = ["processes", "resources", "cpu", "system"].includes(view);
    moduleHeading.hidden = !hasGenericHeading;
    if (hasGenericHeading) {
        $("moduleTitle").textContent = viewLabels[view];
        $("moduleDescription").textContent = viewDescriptions[view];
    }
    document.body.dataset.activeView = view;
    if (updateHistory && window.location.hash !== `#${view}`) window.history.pushState({ view }, "", `#${view}`);
    window.scrollTo({ top: 0, behavior: "smooth" });
    if (view === "dashboard" || view === "resources") drawResourceChart();
    if (view === "dashboard" || view === "processes") loadProcesses();
    if (view === "cpu" && !cpuState.initialized) runSimulation();
}

function parseIntegerList(value, label, maximum = 100) {
    const parts = value.split(",").map(part => part.trim());
    if (!parts.length || parts.length > maximum || parts.some(part => !/^\d+$/.test(part))) {
        throw new Error(`${label} must be a comma separated list of up to ${maximum} whole numbers.`);
    }
    return parts.map(Number);
}

function parseMatrix(text, label) {
    let matrix;
    try { matrix = JSON.parse(text); } catch { throw new Error(`${label} must be valid JSON.`); }
    if (!Array.isArray(matrix)) throw new Error(`${label} must be a JSON matrix.`);
    return matrix;
}

async function runMemoryPolicy(algorithm, pages, frames) {
    return fetchJSON("/api/memory/simulate", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ algorithm, pages, frames })
    });
}

function renderMemoryResult(data) {
    const frameHeaders = Array.from({ length: data.frame_count }, (_, index) => `<th>FRAME ${index + 1}</th>`).join("");
    const rows = data.states.map((state, index) => `<tr class="${state.fault ? "fault-row" : "hit-row"}"><td>${index + 1}</td><td>${escapeHTML(state.page)}</td>${Array.from({ length: data.frame_count }, (_, frame) => `<td>${escapeHTML(state.frames[frame] ?? "–")}</td>`).join("")}<td><span class="result-badge ${state.fault ? "fault-badge" : "hit-badge"}">${state.fault ? "FAULT" : "HIT"}</span></td></tr>`).join("");
    $("memoryResult").innerHTML = `<div class="module-result-head"><strong>${escapeHTML(data.algorithm)} page replacement</strong><span>${data.faults} page faults · ${data.hits} hits · ${data.fault_rate}% fault rate</span></div><div class="table-wrap"><table class="module-data-table"><thead><tr><th>STEP</th><th>PAGE</th>${frameHeaders}<th>RESULT</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

async function submitMemory(compare = false) {
    let pages, frames;
    try {
        pages = parseIntegerList($("pageReferences").value, "Page reference string");
        frames = Number($("memoryFrames").value);
        if (!Number.isInteger(frames) || frames < 1 || frames > 16) throw new Error("Frame count must be between 1 and 16.");
    } catch (error) { $("memoryResult").innerHTML = `<p class="module-error">${escapeHTML(error.message)}</p>`; return; }
    const algorithms = compare ? ["FIFO", "LRU", "Optimal"] : [$("memoryAlgorithm").value];
    try {
        const results = await Promise.all(algorithms.map(algorithm => runMemoryPolicy(algorithm, pages, frames)));
        if (!compare) renderMemoryResult(results[0]);
        else {
            const best = Math.min(...results.map(item => item.faults));
            $("memoryResult").innerHTML = `<div class="module-result-head"><strong>Page replacement comparison</strong><span>${pages.length} references · ${frames} frames</span></div><div class="table-wrap"><table class="module-data-table"><thead><tr><th>POLICY</th><th>HITS</th><th>FAULTS</th><th>FAULT RATE</th></tr></thead><tbody>${results.map(item => `<tr class="${item.faults === best ? "best-row" : ""}"><td>${item.algorithm}${item.faults === best ? " · Best" : ""}</td><td>${item.hits}</td><td>${item.faults}</td><td>${item.fault_rate}%</td></tr>`).join("")}</tbody></table></div>`;
        }
    } catch (error) { $("memoryResult").innerHTML = `<p class="module-error">${escapeHTML(error.message)}</p>`; }
}

function parsePartitionProcesses(value) {
    const items = value.split(",").map(item => item.trim());
    if (!items.length || items.length > 32) throw new Error("Enter between 1 and 32 processes.");
    return items.map((item, index) => {
        const split = item.lastIndexOf(":");
        if (split < 1 || !/^\d+$/.test(item.slice(split + 1).trim())) throw new Error(`Process ${index + 1} must use name:size format.`);
        return { name: item.slice(0, split).trim(), size: Number(item.slice(split + 1).trim()) };
    });
}

async function runPartitionPolicy(algorithm, partitions, processes) {
    return fetchJSON("/api/memory/partitions", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ algorithm, partitions, processes })
    });
}

function renderPartitionMap(data) {
    const segments = data.layout.map((partition, index) => {
        const used = Boolean(partition.process);
        const ratio = used ? partition.process_size / partition.size * 100 : 0;
        const title = used
            ? `Partition ${partition.partition}: ${partition.process}, ${partition.process_size} of ${partition.size} KB; ${partition.internal_fragmentation} KB internal fragmentation`
            : `Partition ${partition.partition}: ${partition.size} KB free`;
        return `<div class="memory-segment ${used ? `memory-segment-${index % 6}` : "memory-segment-free"}" style="flex:${partition.size} 1 0%" title="${escapeHTML(title)}"><span class="memory-segment-fill" style="width:${ratio}%"></span><strong>${escapeHTML(partition.process || `Free ${partition.size}K`)}</strong><small>${partition.size} KB${used ? ` · ${partition.internal_fragmentation} waste` : " free"}</small></div>`;
    }).join("");
    const rows = data.placements.map(item => `<tr><td>${escapeHTML(item.name)}</td><td>${item.size} KB</td><td>${item.partition === null ? "—" : `Partition ${item.partition + 1}`}</td><td>${item.allocated ? `${item.internal_fragmentation} KB` : "—"}</td><td><span class="status-tag ${item.allocated ? "running" : "waiting"}">${item.allocated ? "Allocated" : "Waiting"}</span></td></tr>`).join("");
    return `<div class="partition-map">${segments}</div><div class="partition-legend"><span><i class="allocated-legend"></i>Allocated memory</span><span><i class="free-legend"></i>Free partition</span></div><div class="table-wrap"><table class="module-data-table"><thead><tr><th>PROCESS</th><th>REQUEST</th><th>PLACEMENT</th><th>INTERNAL WASTE</th><th>STATUS</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

async function submitPartitionAllocation(compare = false) {
    let partitions, processes;
    try {
        partitions = parseIntegerList($("partitionSizes").value, "Partition sizes", 32);
        if (partitions.some(size => size < 1) || partitions.reduce((sum, size) => sum + size, 0) > 1000000) throw new Error("Partition sizes must be positive and total at most 1,000,000 KB.");
        processes = parsePartitionProcesses($("partitionProcesses").value);
    } catch (error) { $("partitionResult").innerHTML = `<p class="module-error">${escapeHTML(error.message)}</p>`; return; }
    const algorithms = compare ? ["First Fit", "Best Fit", "Worst Fit", "Next Fit"] : [$("partitionAlgorithm").value];
    try {
        const results = await Promise.all(algorithms.map(algorithm => runPartitionPolicy(algorithm, partitions, processes)));
        if (!compare) {
            const data = results[0];
            $("partitionResult").innerHTML = `<div class="module-result-head"><strong>${data.algorithm}</strong><span>${data.allocated_processes}/${data.placements.length} processes · ${data.internal_fragmentation} KB internal waste${data.external_fragmentation ? " · external fragmentation" : ""}</span></div>${renderPartitionMap(data)}`;
        } else {
            const best = Math.max(...results.map(item => item.allocated_processes));
            const cards = results.map(data => `<article class="partition-compare-card"><div class="module-result-head"><strong>${data.algorithm}${data.allocated_processes === best ? " · Most allocated" : ""}</strong><span>${data.allocated_processes}/${data.placements.length} placed · ${data.internal_fragmentation} KB waste</span></div>${renderPartitionMap(data)}</article>`).join("");
            $("partitionResult").innerHTML = `<div class="partition-comparison">${cards}</div>`;
        }
    } catch (error) { $("partitionResult").innerHTML = `<p class="module-error">${escapeHTML(error.message)}</p>`; }
}

async function runDiskPolicy(algorithm, requests, head, maxCylinder, direction) {
    return fetchJSON("/api/disk/simulate", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ algorithm, requests, head, max_cylinder: maxCylinder, direction })
    });
}

function renderDiskResult(data, maxCylinder) {
    const last = Math.max(1, data.path.length - 1);
    const points = data.path.map((cylinder, index) => `${10 + cylinder / maxCylinder * 980},${12 + index / last * 136}`).join(" ");
    const nodes = data.path.map((cylinder, index) => {
        const x = 10 + cylinder / maxCylinder * 980, y = 12 + index / last * 136;
        return `<circle cx="${x}" cy="${y}" r="5"><title>Step ${index}: cylinder ${cylinder}</title></circle>`;
    }).join("");
    $("diskResult").innerHTML = `<div class="module-result-head"><strong>${escapeHTML(data.algorithm)} seek path</strong><span>${data.total_seek} total seeks · ${data.average_seek} average</span></div><svg class="disk-plot" viewBox="0 0 1000 160" role="img" aria-label="Disk head movement path"><line x1="10" y1="150" x2="990" y2="150"></line><polyline points="${points}"></polyline>${nodes}</svg><div class="disk-scale"><span>0</span><span>${Math.round(maxCylinder / 2)}</span><span>${maxCylinder}</span></div><p class="sequence-line"><strong>Head order:</strong> ${data.path.map(value => `<span>${value}</span>`).join(" → ")}</p>`;
}

async function submitDisk(compare = false) {
    let requests, head, maxCylinder, direction;
    try {
        requests = parseIntegerList($("diskRequests").value, "Cylinder requests");
        head = Number($("diskHead").value); maxCylinder = Number($("maxCylinder").value); direction = $("diskDirection").value;
        if (!Number.isInteger(head) || !Number.isInteger(maxCylinder) || maxCylinder < 1 || maxCylinder > 100000 || head < 0 || head > maxCylinder) throw new Error("Set a valid head and maximum cylinder between 1 and 100,000.");
        if (requests.some(request => request > maxCylinder)) throw new Error("A request exceeds the configured maximum cylinder.");
    } catch (error) { $("diskResult").innerHTML = `<p class="module-error">${escapeHTML(error.message)}</p>`; return; }
    const algorithms = compare ? ["FCFS", "SSTF", "SCAN", "C-SCAN", "LOOK", "C-LOOK"] : [$("diskAlgorithm").value];
    try {
        const results = await Promise.all(algorithms.map(algorithm => runDiskPolicy(algorithm, requests, head, maxCylinder, direction)));
        if (!compare) renderDiskResult(results[0], maxCylinder);
        else {
            const best = Math.min(...results.map(item => item.total_seek));
            $("diskResult").innerHTML = `<div class="module-result-head"><strong>Disk scheduling comparison</strong><span>${requests.length} requests · head at ${head}</span></div><div class="table-wrap"><table class="module-data-table"><thead><tr><th>ALGORITHM</th><th>TOTAL SEEK</th><th>AVERAGE SEEK</th><th>ORDER</th></tr></thead><tbody>${results.map(item => `<tr class="${item.total_seek === best ? "best-row" : ""}"><td>${item.algorithm}${item.total_seek === best ? " · Best" : ""}</td><td>${item.total_seek}</td><td>${item.average_seek}</td><td>${item.order.join(" → ")}</td></tr>`).join("")}</tbody></table></div>`;
        }
    } catch (error) { $("diskResult").innerHTML = `<p class="module-error">${escapeHTML(error.message)}</p>`; }
}

async function submitBanker() {
    let allocation, maximum, available;
    try {
        allocation = parseMatrix($("bankerAllocation").value, "Allocation matrix");
        maximum = parseMatrix($("bankerMaximum").value, "Maximum matrix");
        available = JSON.parse($("bankerAvailable").value);
        if (!Array.isArray(available)) throw new Error("Available resources must be a JSON array.");
    } catch (error) { $("bankerResult").innerHTML = `<p class="module-error">${escapeHTML(error.message || "Available resources must be valid JSON.")}</p>`; return; }
    try {
        const data = await fetchJSON("/api/deadlock/banker", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ allocation, maximum, available }) });
        const sequence = data.safe ? data.sequence.join(" → ") : `No safe sequence. Waiting processes: ${data.remaining.join(", ")}`;
        $("bankerResult").innerHTML = `<div class="safety-result ${data.safe ? "safe" : "unsafe"}"><span class="safety-mark">${data.safe ? "✓" : "!"}</span><div><strong>${data.safe ? "Safe state" : "Unsafe state"}</strong><p>${escapeHTML(sequence)}</p></div></div><div class="table-wrap"><table class="module-data-table"><thead><tr><th>PROCESS</th>${available.map((_, index) => `<th>NEED R${index + 1}</th>`).join("")}</tr></thead><tbody>${data.need.map((row, index) => `<tr><td>P${index}</td>${row.map(value => `<td>${value}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
    } catch (error) { $("bankerResult").innerHTML = `<p class="module-error">${escapeHTML(error.message)}</p>`; }
}

async function submitSynchronization() {
    let capacity = Number($("bufferCapacity").value);
    const operations = $("syncOperations").value.split(",").map(item => item.trim().toUpperCase());
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 20 || !operations.length || operations.length > 40 || operations.some(item => !["P", "C"].includes(item))) {
        $("syncResult").innerHTML = "<p class='module-error'>Capacity must be 1–20. Enter up to 40 comma-separated P and C operations.</p>";
        return;
    }
    try {
        const data = await fetchJSON("/api/sync/bounded-buffer", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ capacity, operations })
        });
        const steps = data.trace.map(step => `<div class="sync-step"><span class="sync-step-number">${step.step}</span><span class="sync-task ${step.task.startsWith("Producer") ? "producer" : "consumer"}">${escapeHTML(step.task)}</span><strong>${escapeHTML(step.event)}</strong><span class="sync-semaphores">empty ${step.empty} · full ${step.full} · mutex ${step.mutex}</span><span class="sync-buffer">${step.buffer.map(item => `<i>${escapeHTML(item.replace("Item ", "#"))}</i>`).join("") || "empty buffer"}</span></div>`).join("");
        $("syncResult").innerHTML = `<div class="module-result-head"><strong>Semaphore execution trace</strong><span>${operations.length - data.blocked.length}/${operations.length} operations completed · ${data.blocked.length} waiting</span></div><div class="sync-summary"><span>empty <strong>${data.empty}</strong></span><span>full <strong>${data.full}</strong></span><span>mutex <strong>1 · unlocked</strong></span><span>capacity <strong>${data.capacity}</strong></span></div><div class="sync-trace">${steps}</div>${data.blocked.length ? `<p class="module-error">Waiting at end of trace: ${data.blocked.map(escapeHTML).join(", ")}. Add the opposite operation to release them.</p>` : ""}`;
    } catch (error) { $("syncResult").innerHTML = `<p class="module-error">${escapeHTML(error.message)}</p>`; }
}

function parseFileRequests(value) {
    const entries = value.split(",").map(item => item.trim());
    if (!entries.length || entries.length > 25) throw new Error("Enter between 1 and 25 files.");
    return entries.map((entry, index) => {
        const separator = entry.lastIndexOf(":");
        if (separator < 1 || !/^\d+$/.test(entry.slice(separator + 1).trim())) throw new Error(`File ${index + 1} must use name:size format.`);
        return { name: entry.slice(0, separator).trim(), blocks: Number(entry.slice(separator + 1).trim()) };
    });
}

async function runFilePolicy(algorithm, files, block_count, reserved) {
    return fetchJSON("/api/files/allocation", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ algorithm, files, block_count, reserved })
    });
}

function renderFileMap(data) {
    const owner = new Map();
    data.files.forEach((file, index) => {
        file.blocks.forEach(block => owner.set(block, { file, index, indexed: false }));
        if (file.index_block !== null) owner.set(file.index_block, { file, index, indexed: true });
    });
    const reservedBlocks = new Set(data.reserved);
    const blocks = Array.from({ length: data.block_count }, (_, block) => {
        const allocation = owner.get(block);
        const isReserved = reservedBlocks.has(block);
        const className = allocation ? `file-${allocation.index % 6}${allocation.indexed ? " index-block" : ""}` : isReserved ? "reserved-block" : "free-block";
        const label = allocation ? (allocation.indexed ? "IDX" : allocation.file.name.slice(0, 3)) : isReserved ? "RSV" : "";
        const title = allocation ? `${allocation.file.name}${allocation.indexed ? " · index block" : ""} · block ${block}` : isReserved ? `Reserved · block ${block}` : `Free · block ${block}`;
        return `<span class="file-block ${className}" title="${escapeHTML(title)}">${escapeHTML(label)}</span>`;
    }).join("");
    const rows = data.files.map(file => `<tr><td>${escapeHTML(file.name)}</td><td>${file.requested}</td><td>${file.allocated ? file.blocks.join(", ") : "—"}</td><td>${file.index_block === null ? "—" : file.index_block}</td><td><span class="status-tag ${file.allocated ? "running" : "waiting"}">${file.allocated ? "Allocated" : file.fragmented ? "Fragmented" : "Insufficient space"}</span></td></tr>`).join("");
    return `<div class="file-map" style="--block-columns:${Math.min(16, data.block_count)}">${blocks}</div><div class="disk-scale"><span>0</span><span>${Math.floor(data.block_count / 2)}</span><span>${data.block_count - 1}</span></div><div class="table-wrap"><table class="module-data-table"><thead><tr><th>FILE</th><th>SIZE</th><th>DATA BLOCKS</th><th>INDEX</th><th>STATUS</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

async function submitFileAllocation(compare = false) {
    let files, reserved = [], block_count = Number($("fileBlockCount").value);
    try {
        files = parseFileRequests($("fileRequests").value);
        if (!Number.isInteger(block_count) || block_count < 8 || block_count > 512) throw new Error("Disk blocks must be between 8 and 512.");
        reserved = $("reservedBlocks").value.trim() ? parseIntegerList($("reservedBlocks").value, "Reserved blocks", 512) : [];
        if (reserved.some(block => block >= block_count) || new Set(reserved).size !== reserved.length) throw new Error("Reserved blocks must be unique positions inside the disk range.");
    } catch (error) { $("fileResult").innerHTML = `<p class="module-error">${escapeHTML(error.message)}</p>`; return; }
    const algorithms = compare ? ["Contiguous", "Linked", "Indexed"] : [$("fileAlgorithm").value];
    try {
        const results = await Promise.all(algorithms.map(algorithm => runFilePolicy(algorithm, files, block_count, reserved)));
        if (!compare) {
            const data = results[0];
            $("fileResult").innerHTML = `<div class="module-result-head"><strong>${data.algorithm} allocation</strong><span>${data.used_count}/${data.block_count} blocks used · ${data.free_count} free${data.external_fragmentation ? " · external fragmentation detected" : ""}</span></div>${renderFileMap(data)}`;
        } else {
            const cards = results.map(data => {
                const allocated = data.files.filter(file => file.allocated).length;
                return `<article class="file-compare-card"><div class="module-result-head"><strong>${data.algorithm}</strong><span>${allocated}/${data.files.length} files · ${data.used_count} blocks used</span></div>${renderFileMap(data)}</article>`;
            }).join("");
            $("fileResult").innerHTML = `<div class="file-comparison">${cards}</div>`;
        }
    } catch (error) { $("fileResult").innerHTML = `<p class="module-error">${escapeHTML(error.message)}</p>`; }
}

document.querySelectorAll(".nav-link[data-view], .brand[data-view]").forEach(link => {
    link.addEventListener("click", event => { event.preventDefault(); switchView(link.dataset.view, true); });
});
document.querySelectorAll(".quick-action[data-view]").forEach(button => {
    button.addEventListener("click", () => switchView(button.dataset.view, true));
});
document.querySelectorAll(".module-result, .simulation-result").forEach(result => {
    new MutationObserver(() => {
        result.classList.remove("result-updated");
        requestAnimationFrame(() => result.classList.add("result-updated"));
    }).observe(result, { childList: true });
});
renderQuickCommands();
$("quickOpen").addEventListener("click", () => {
    $("quickDialog").showModal();
    $("quickSearch").value = "";
    renderQuickCommands();
    $("quickSearch").focus();
});
$("quickClose").addEventListener("click", () => $("quickDialog").close());
$("quickSearch").addEventListener("input", event => renderQuickCommands(event.target.value));
$("quickCommands").addEventListener("click", event => runQuickCommand(event.target.closest(".quick-command")));
$("quickDialog").addEventListener("click", event => {
    if (event.target === $("quickDialog")) $("quickDialog").close();
});
$("quickSearch").addEventListener("keydown", event => {
    if (event.key === "Enter") {
        event.preventDefault();
        runQuickCommand($("quickCommands").querySelector(".quick-command"));
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const buttons = [...$("quickCommands").querySelectorAll(".quick-command")];
        if (!buttons.length) return;
        event.preventDefault();
        buttons[event.key === "ArrowDown" ? 0 : buttons.length - 1].focus();
    }
});
$("quickCommands").addEventListener("keydown", event => {
    if (!event.target.matches(".quick-command") || !["ArrowDown", "ArrowUp"].includes(event.key)) return;
    const buttons = [...$("quickCommands").querySelectorAll(".quick-command")];
    const current = buttons.indexOf(event.target);
    const next = (current + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
    event.preventDefault();
    buttons[next].focus();
});
document.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (!$("quickDialog").open) $("quickOpen").click();
    }
});
window.addEventListener("popstate", () => switchView(viewLabels[window.location.hash.slice(1)] ? window.location.hash.slice(1) : "dashboard"));
$("runMemory").addEventListener("click", () => submitMemory(false));
$("compareMemory").addEventListener("click", () => submitMemory(true));
$("runPartitions").addEventListener("click", () => submitPartitionAllocation(false));
$("comparePartitions").addEventListener("click", () => submitPartitionAllocation(true));
$("runDisk").addEventListener("click", () => submitDisk(false));
$("compareDisk").addEventListener("click", () => submitDisk(true));
$("runBanker").addEventListener("click", submitBanker);
$("runSync").addEventListener("click", submitSynchronization);
$("resetSync").addEventListener("click", () => { $("bufferCapacity").value = 3; $("syncOperations").value = "P, P, C, P, C, C, P"; });
$("runFiles").addEventListener("click", () => submitFileAllocation(false));
$("compareFiles").addEventListener("click", () => submitFileAllocation(true));
document.querySelectorAll(".chart-tab").forEach(button => {
    button.addEventListener("click", () => {
        selectedChart = button.dataset.chart;
        document.querySelectorAll(".chart-tab").forEach(tab => {
            const active = tab === button;
            tab.classList.toggle("active", active);
            tab.setAttribute("aria-pressed", String(active));
        });
        drawResourceChart();
    });
});
$("processSearch").addEventListener("input", renderProcesses);
$("processSort").addEventListener("change", renderProcesses);
$("processTable").addEventListener("click", event => {
    const button = event.target.closest(".inspect-process");
    if (button) inspectProcess(Number(button.dataset.pid));
});
$("refreshButton").addEventListener("click", () => {
    loadStats();
    loadProcesses();
});
$("saveThresholds").addEventListener("click", () => saveAlertThresholds());
$("resetThresholds").addEventListener("click", () => saveAlertThresholds(true));
$("accentTheme").addEventListener("change", event => applyAccentTheme(event.target.value, true));
$("exportProcesses").addEventListener("click", exportProcessesCSV);
$("refreshRate").addEventListener("change", scheduleMonitor);
$("pauseMonitor").addEventListener("click", () => {
    monitorPaused = !monitorPaused;
    $("pauseMonitor").textContent = monitorPaused ? "Resume live updates" : "Pause live updates";
    scheduleMonitor();
});
$("addProcess").addEventListener("click", addProcess);
$("workloadPreset").addEventListener("change", event => {
    loadWorkloadPreset(event.target.value);
    event.target.value = "";
});
$("saveWorkload").addEventListener("click", saveWorkload);
$("restoreWorkload").addEventListener("click", () => {
    renderWorkload(SAMPLE_WORKLOAD.map(job => ({ ...job })), "Sample workload loaded");
});
$("workloadTable").addEventListener("input", () => {
    setWorkloadStatus("Unsaved workload changes");
    scheduleAutoRun();
});
$("workloadTable").addEventListener("click", event => {
    const button = event.target.closest(".remove-process");
    if (!button) return;
    if ($("workloadTable").rows.length <= 1) return;
    button.closest("tr").remove();
    updateWorkloadControls();
    setWorkloadStatus("Unsaved workload changes");
    scheduleAutoRun();
});
window.addEventListener("resize", drawResourceChart);

let initialWorkload = SAMPLE_WORKLOAD.map(job => ({ ...job }));
let restoredWorkload = false;
let workloadRestoreFailed = false;
try {
    const savedWorkload = localStorage.getItem(WORKLOAD_KEY) || localStorage.getItem("orbit-saved-workload");
    if (savedWorkload) {
        const parsedWorkload = JSON.parse(savedWorkload);
        if (Array.isArray(parsedWorkload) && parsedWorkload.length > 0 &&
            parsedWorkload.length <= MAX_PROCESSES &&
            parsedWorkload.every(job => job && typeof job.name === "string" &&
                Number.isInteger(job.arrival) && Number.isInteger(job.burst) &&
                Number.isInteger(job.priority))) {
            initialWorkload = parsedWorkload;
            restoredWorkload = true;
        } else {
            workloadRestoreFailed = true;
        }
    }
} catch (error) {
    console.error("Could not restore the saved workload:", error);
    workloadRestoreFailed = true;
}
renderWorkload(initialWorkload, restoredWorkload ? "Saved workload restored from this browser"
    : workloadRestoreFailed ? "Saved workload was invalid; loaded the sample instead" : "Sample workload ready");
selectAlgorithm("FCFS", { run: false });
loadAccentTheme();
loadAlertThresholds();
loadStats();
scheduleMonitor();
const requestedView = window.location.hash.slice(1);
switchView(viewLabels[requestedView] ? requestedView : "dashboard");
