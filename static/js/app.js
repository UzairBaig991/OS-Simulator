const $ = (id) => document.getElementById(id);
const resourceHistory = [];
let selectedChart = "cpu";
const activeResourceAlerts = new Set();
const DEFAULT_ALERT_THRESHOLDS = { cpu: 85, memory: 90, disk: 90 };
let resourceThresholds = { ...DEFAULT_ALERT_THRESHOLDS };
let latestStats = null;
let currentProcesses = [];
let lastSimulationResults = null;
let monitorTimer = null;
let monitorPaused = false;
let lastConnectionState = null;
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

function appendLog(message, kind = "info") {
    const log = $("systemLog");
    if (!log) return;
    const row = document.createElement("p");
    const marker = document.createElement("i");
    const text = document.createElement("span");
    const time = document.createElement("time");
    marker.className = `log-${kind}`;
    text.textContent = message;
    time.textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    row.append(marker, text, time);
    log.append(row);
    while (log.children.length > 30) log.firstElementChild.remove();
    log.scrollTop = log.scrollHeight;
    showToast(message, kind);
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
        appendLog(online ? "Live system monitoring connected." : "System monitor connection lost.", online ? "success" : "error");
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
        if (warning && !wasActive) appendLog(`High ${name.toLowerCase()} usage detected (${reading}).`, "warning");
        if (!warning && wasActive) appendLog(`${name} usage returned to normal.`, "success");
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
    appendLog(`Resource alert thresholds updated: CPU ${next.cpu}%, memory ${next.memory}%, disk ${next.disk}%.`, "info");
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
            uptime: Number(data.uptime) || 0,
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
    const sparks = [["cpuSpark", "cpu"], ["memorySpark", "memory"], ["processSpark", "processes"], ["uptimeSpark", "uptime"]];
    sparks.forEach(([id, key]) => {
        const path = $(id);
        if (!path || !resourceHistory.length) return;
        const values = resourceHistory.map(point => key === "uptime" ? point.uptime / 60 : point[key]);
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

function processColor(name) {
    const colors = ["#80dfc0", "#91b5ff", "#d0a6ff", "#ffc27c"];
    const index = [...name].reduce((sum, character) => sum + character.charCodeAt(0), 0);
    return colors[index % colors.length];
}

function renderTimeline(timeline) {
    const end = timeline.reduce((max, entry) => Math.max(max, entry.start + entry.duration), 0);
    if (!timeline.length || end <= 0) return "<p class='section-description'>No execution timeline was returned.</p>";

    let cursor = 0;
    const segments = timeline.map(entry => {
        const idle = Math.max(0, entry.start - cursor);
        cursor = entry.start + entry.duration;
        const idleMarkup = idle > 0
            ? `<span class="timeline-segment" style="--segment:${idle};background:#283447;color:#aab5c5" title="Idle: ${formatNumber(idle)} time units">Idle</span>`
            : "";
        const name = escapeHTML(entry.name);
        const duration = Number(entry.duration) || 0;
        return `${idleMarkup}<span class="timeline-segment" style="--segment:${duration};background:${processColor(entry.name)}" title="${name}: ${formatNumber(duration)} time units">${name.replace("Process ", "P")}</span>`;
    }).join("");
    return `<div class="timeline-heading"><span>CPU execution order</span><span>${formatNumber(end)} time units</span></div>
        <div class="timeline">${segments}</div>
        <div class="timeline-scale"><span>0</span><span>${formatNumber(end / 2)}</span><span>${formatNumber(end)}</span></div>`;
}

function renderWorkload(jobs) {
    $("workloadTable").innerHTML = jobs.map(job => `<tr>
        <td><input class="workload-input workload-name" data-field="name" maxlength="24" value="${escapeHTML(job.name)}" aria-label="Process name"></td>
        <td><input class="workload-input" data-field="arrival" type="number" min="0" max="10000" step="1" value="${job.arrival}" aria-label="Arrival time"></td>
        <td><input class="workload-input" data-field="burst" type="number" min="1" max="500" step="1" value="${job.burst}" aria-label="CPU burst"></td>
        <td><input class="workload-input" data-field="priority" type="number" min="1" max="10" step="1" value="${job.priority}" aria-label="Priority"></td>
        <td><button class="remove-process" type="button" aria-label="Remove ${escapeHTML(job.name)}" title="Remove process">×</button></td>
    </tr>`).join("");
    $("workloadBadge").textContent = `${jobs.length} PROCES${jobs.length === 1 ? "S" : "SES"}`;
    $("addProcess").disabled = jobs.length >= MAX_PROCESSES;
    $("workloadStatus").textContent = "Unsaved workload changes";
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
        localStorage.setItem("orbit-saved-workload", JSON.stringify(jobs));
        $("workloadStatus").textContent = "Workload saved in this browser";
    } catch (error) {
        $("workloadStatus").textContent = error.message;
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
    if (presets[preset]) renderWorkload(presets[preset].map(job => ({ ...job })));
}

function exportResultsCSV() {
    if (!lastSimulationResults) return;
    const columns = ["name", "arrival", "burst", "priority", "waiting", "turnaround", "response", "completion"];
    const csvCell = value => `"${String(value).replace(/"/g, '""')}"`;
    const content = [
        columns.join(","),
        ...lastSimulationResults.results.map(result =>
            columns.map(column => csvCell(result[column])).join(",")
        )
    ].join("\r\n");
    const url = URL.createObjectURL(new Blob([content], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `orbit-${lastSimulationResults.algorithm.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-results.csv`;
    link.click();
    URL.revokeObjectURL(url);
}

function exportProcessesCSV() {
    const columns = ["pid", "name", "cpu", "memory", "rss_mb", "threads", "status", "user", "created"];
    const cell = value => `"${String(value ?? "").replace(/"/g, '""')}"`;
    const csv = [columns.join(","), ...currentProcesses.map(process => columns.map(key => cell(process[key])).join(","))].join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a"); link.href = url; link.download = "os-resource-processes.csv"; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function scheduleMonitor() {
    window.clearInterval(monitorTimer);
    if (!monitorPaused) monitorTimer = window.setInterval(() => { loadStats(); loadProcesses(); }, Number($("refreshRate").value));
}

const viewLabels = {
    dashboard: "Dashboard", processes: "Process Manager", resources: "Resource Monitor",
    cpu: "CPU Scheduling", memory: "Memory Manager", partitions: "Partition Allocator", disk: "Disk Scheduling",
    deadlock: "Deadlock & Safety", sync: "Synchronization", files: "File Allocation",
    starvation: "Starvation Prevention", system: "System Info"
};
const viewDescriptions = {
    processes: "Inspect live CPU, memory, thread count, and process state.",
    resources: "Follow CPU, memory, process, and disk activity over time.",
    cpu: "Model CPU scheduling policies and compare turnaround and response times.",
    starvation: "Explore aging and fairness for processes waiting on CPU time.",
    system: "Review live host resource and operating system telemetry."
};
const quickCommands = [
    ...Object.entries(viewLabels).map(([view, label]) => ({
        label, detail: viewDescriptions[view] || `Open the ${label.toLowerCase()} workspace`, category: "Module", view
    })),
    { label: "Compare CPU algorithms", detail: "Run all 12 scheduling policies on the current workload", category: "Action", action: "compare-cpu" },
    { label: "Refresh live system data", detail: "Update resource readings and the process list now", category: "Action", action: "refresh" }
];

function renderQuickCommands(query = "") {
    const normalized = query.trim().toLocaleLowerCase();
    const matches = quickCommands.filter(command => `${command.label} ${command.detail} ${command.category}`.toLocaleLowerCase().includes(normalized));
    $("quickCommands").innerHTML = matches.length ? matches.map(command => `
        <button class="quick-command" type="button" data-view="${command.view || ""}" data-action="${command.action || ""}">
            <span class="quick-command-icon" aria-hidden="true">${command.category === "Module" ? "↗" : "⚡"}</span>
            <span class="quick-command-copy"><strong>${escapeHTML(command.label)}</strong><small>${escapeHTML(command.detail)}</small></span>
            <span class="quick-command-category">${command.category}</span>
        </button>`).join("") : `<p class="quick-no-results">No matching modules or actions.</p>`;
}

function runQuickCommand(button) {
    if (!button) return;
    const dialog = $("quickDialog");
    const { view, action } = button.dataset;
    dialog.close();
    if (view) switchView(view, true);
    if (action === "compare-cpu") {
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
        starvation: ["starvation"], system: ["system"]
    }[view];
    document.querySelectorAll("[data-view-page]").forEach(element => {
        element.hidden = !visiblePages.includes(element.dataset.viewPage);
    });
    const overview = document.querySelector('[data-view-container="overview"]');
    const operations = document.querySelector('[data-view-container="operations"]');
    overview.hidden = !["dashboard", "resources", "processes"].includes(view);
    operations.hidden = !["cpu", "starvation"].includes(view);
    const telemetry = document.querySelector(".advanced-telemetry");
    telemetry.open = view === "system";
    document.querySelectorAll(".nav-link[data-view]").forEach(link => {
        link.classList.toggle("active", link.dataset.view === view);
        if (link.dataset.view === view) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
    });
    $("breadcrumbCurrent").textContent = viewLabels[view].toLocaleUpperCase();
    const moduleHeading = $("moduleHeading");
    const hasGenericHeading = ["processes", "resources", "cpu", "starvation", "system"].includes(view);
    moduleHeading.hidden = !hasGenericHeading;
    if (hasGenericHeading) {
        $("moduleTitle").textContent = viewLabels[view];
        $("moduleDescription").textContent = viewDescriptions[view];
    }
    document.body.dataset.activeView = view;
    if (updateHistory && window.location.hash !== `#${view}`) window.history.pushState({ view }, "", `#${view}`);
    window.scrollTo({ top: 0, behavior: "smooth" });
    if (view === "dashboard" || view === "resources") drawResourceChart();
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
        appendLog(`Memory simulation completed${compare ? " for all page policies" : ` with ${algorithms[0]}`}.`, "success");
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
        appendLog(`Memory partition allocation completed${compare ? " for all fit strategies" : ` with ${algorithms[0]}`}.`, "success");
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
        appendLog(`Disk simulation completed${compare ? " for all seek policies" : ` with ${algorithms[0]}`}.`, "success");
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
        appendLog(`Banker's algorithm reports an ${data.safe ? "available safe state" : "unsafe resource state"}.`, data.safe ? "success" : "warning");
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
        appendLog("Producer/consumer semaphore trace completed.", "success");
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
        appendLog(`File allocation completed${compare ? " for all policies" : ` with ${algorithms[0]}`}.`, "success");
    } catch (error) { $("fileResult").innerHTML = `<p class="module-error">${escapeHTML(error.message)}</p>`; }
}

function renderSimulation(data) {
    const completion = data.timeline.reduce((max, entry) => Math.max(max, entry.start + entry.duration), 0);
    const rows = data.results.map(result => `<tr>
        <td>${escapeHTML(result.name)}</td><td>${formatNumber(result.arrival)}</td>
        <td>${formatNumber(result.burst)}</td><td>${formatNumber(result.priority)}</td>
        <td>${formatNumber(result.waiting)}</td><td>${formatNumber(result.turnaround)}</td>
        <td>${formatNumber(result.response)}</td>
    </tr>`).join("");
    lastSimulationResults = data;
    $("simulationResult").innerHTML = `
        <div class="result-header"><div><h3>${escapeHTML(data.algorithm)} results</h3><p>Performance for ${data.results.length} custom workload process${data.results.length === 1 ? "" : "es"}.</p></div><button id="exportResults" class="button button-secondary export-button" type="button">Export CSV ↓</button></div>
        <div class="result-stats">
            <div class="result-stat"><span>Average waiting</span><strong>${formatNumber(data.average_waiting)} units</strong></div>
            <div class="result-stat"><span>Average turnaround</span><strong>${formatNumber(data.average_turnaround)} units</strong></div>
            <div class="result-stat"><span>Average response</span><strong>${formatNumber(data.average_response)} units</strong></div>
            <div class="result-stat"><span>CPU utilization</span><strong>${formatNumber(data.cpu_utilization)}%</strong></div>
            <div class="result-stat"><span>Throughput</span><strong>${formatNumber(data.throughput)} / unit</strong></div>
        </div>
        ${renderTimeline(data.timeline)}
        <div class="table-wrap results-table"><table><thead><tr><th>PROCESS</th><th>ARRIVAL</th><th>BURST</th><th>PRIORITY</th><th>WAITING</th><th>TURNAROUND</th><th>RESPONSE</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    $("exportResults").addEventListener("click", exportResultsCSV);
}

async function requestSimulation(algorithm, jobs, quantum) {
    return fetchJSON("/api/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ algorithm, quantum, jobs })
    });
}

async function runSimulation() {
    const algorithm = $("algorithm").value;
    const quantum = Number($("quantum").value);
    const buttons = [$("runSimulation"), $("compareSimulation")];
    if (!Number.isInteger(quantum) || quantum < 1 || quantum > 10000) {
        $("simulationResult").innerHTML = "<p class='table-message'>Enter a time quantum between 1 and 10,000 ms.</p>";
        $("quantum").focus();
        return;
    }
    let jobs;
    try {
        jobs = readWorkload();
    } catch (error) {
        $("simulationResult").innerHTML = `<p class="table-message">${escapeHTML(error.message)}</p>`;
        return;
    }
    buttons.forEach(button => { button.disabled = true; });
    appendLog(`Started ${algorithm} scheduling simulation.`, "info");
    $("simulationResult").innerHTML = "<p class='table-message'>Running the selected scheduling algorithm…</p>";
    try {
        const data = await requestSimulation(algorithm, jobs, quantum);
        if ($("algorithm").value === algorithm) renderSimulation(data);
        appendLog(`${algorithm} simulation completed for ${jobs.length} processes.`, "success");
    } catch (error) {
        console.error("Simulation failed:", error);
        $("simulationResult").innerHTML = `<p class="table-message">Simulation failed: ${escapeHTML(error.message)}</p>`;
    } finally {
        buttons.forEach(button => { button.disabled = false; });
    }
}

async function compareSimulations() {
    const algorithms = ["FCFS", "SJF", "SRTF", "LJF", "LRTF", "HRRN", "Priority", "Priority Preemptive", "Aging", "Round Robin", "Multilevel Queue", "MLFQ"];
    const quantum = Number($("quantum").value);
    if (!Number.isInteger(quantum) || quantum < 1 || quantum > 10000) {
        $("simulationResult").innerHTML = "<p class='table-message'>Enter a time quantum between 1 and 10,000 ms.</p>";
        $("quantum").focus();
        return;
    }
    let jobs;
    try {
        jobs = readWorkload();
    } catch (error) {
        $("simulationResult").innerHTML = `<p class="table-message">${escapeHTML(error.message)}</p>`;
        return;
    }
    const buttons = [$("runSimulation"), $("compareSimulation")];
    buttons.forEach(button => { button.disabled = true; });
    appendLog(`Comparing all ${algorithms.length} scheduling algorithms.`, "info");
    $("simulationResult").innerHTML = `<p class='table-message'>Comparing ${algorithms.length} scheduling strategies…</p>`;
    try {
        const comparisons = await Promise.all(algorithms.map(async algorithm => ({
            algorithm,
            data: await requestSimulation(algorithm, jobs, quantum)
        })));
        const best = Math.min(...comparisons.map(item => item.data.average_waiting));
        const rows = comparisons.map(item => {
            const isBest = item.data.average_waiting === best;
            const label = item.algorithm === "Aging" ? "Priority with aging" : item.algorithm;
            return `<tr class="${isBest ? "best-row" : ""}"><td>${escapeHTML(label)}${isBest ? " · Best wait" : ""}</td><td>${formatNumber(item.data.average_waiting)}</td><td>${formatNumber(item.data.average_turnaround)}</td><td>${formatNumber(item.data.average_response)}</td><td>${formatNumber(item.data.cpu_utilization)}%</td></tr>`;
        }).join("");
        lastSimulationResults = null;
        appendLog("Scheduling comparison completed.", "success");
    $("simulationResult").innerHTML = `<div class="result-header"><div><h3>Algorithm comparison</h3><p>Same ${jobs.length}-process workload. Lower wait is better.</p></div><span class="result-badge">${algorithms.length} algorithms</span></div>
            <div class="table-wrap"><table class="comparison-table"><thead><tr><th>ALGORITHM</th><th>AVG. WAITING</th><th>AVG. TURNAROUND</th><th>AVG. RESPONSE</th><th>CPU UTILIZATION</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    } catch (error) {
        console.error("Algorithm comparison failed:", error);
        $("simulationResult").innerHTML = `<p class="table-message">Comparison failed: ${escapeHTML(error.message)}</p>`;
    } finally {
        buttons.forEach(button => { button.disabled = false; });
    }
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
document.querySelector(".aging-link").addEventListener("click", event => { event.preventDefault(); switchView("cpu", true); syncAlgorithmTabs("Aging"); });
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
const algorithmHints = {
    "FCFS": "First Come, First Served runs each ready process in arrival order without preemption.",
    "SJF": "Shortest Job First runs the available process with the smallest burst to completion.",
    "SRTF": "Shortest Remaining Time First preempts when a newly arrived process has less work left.",
    "LJF": "Longest Job First runs the available process with the largest burst to completion.",
    "LRTF": "Longest Remaining Time First preempts when a new arrival has more work remaining.",
    "HRRN": "Highest Response Ratio Next balances waiting time and burst length; the ratio is (wait + burst) ÷ burst.",
    "Priority": "Non-preemptive Priority runs the highest-priority ready process to completion. Lower numbers mean higher priority.",
    "Priority Preemptive": "Preemptive Priority can interrupt a running process when a higher-priority process arrives.",
    "Aging": "Aging gradually raises waiting processes’ effective priority to reduce starvation.",
    "Round Robin": "Round Robin gives each ready process a time slice, then moves it to the end of the queue.",
    "Multilevel Queue": "Fixed priority bands: priorities 1–3, 4–7, and 8–10. Higher bands preempt lower bands; each band uses Round Robin.",
    "MLFQ": "MLFQ starts processes in a high-priority queue, demotes CPU-heavy jobs, and periodically boosts all queues."
};
const algorithmModes = {
    "FCFS": "NON-PREEMPTIVE", "SJF": "NON-PREEMPTIVE", "SRTF": "PREEMPTIVE",
    "LJF": "NON-PREEMPTIVE", "LRTF": "PREEMPTIVE", "HRRN": "NON-PREEMPTIVE",
    "Priority": "NON-PREEMPTIVE", "Priority Preemptive": "PREEMPTIVE",
    "Aging": "STARVATION AWARE", "Round Robin": "TIME-SLICED",
    "Multilevel Queue": "FIXED QUEUES", "MLFQ": "FEEDBACK QUEUES"
};

function syncAlgorithmTabs(algorithm, focus = false) {
    const tabs = [...document.querySelectorAll(".algorithm-tab")];
    const selected = tabs.find(tab => tab.dataset.algorithm === algorithm) || tabs[0];
    const changed = $("algorithm").value !== selected.dataset.algorithm;
    $("algorithm").value = selected.dataset.algorithm;
    tabs.forEach(tab => {
        const active = tab === selected;
        tab.classList.toggle("active", active);
        tab.setAttribute("aria-selected", String(active));
        tab.tabIndex = active ? 0 : -1;
    });
    $("algorithmMode").textContent = algorithmModes[selected.dataset.algorithm];
    $("algorithmHint").textContent = algorithmHints[selected.dataset.algorithm];
    $("simulationResult").setAttribute("aria-labelledby", selected.id);
    if (changed && lastSimulationResults && lastSimulationResults.algorithm !== selected.dataset.algorithm) {
        lastSimulationResults = null;
        $("simulationResult").innerHTML = `<div class="empty-state"><span class="empty-icon">⌁</span><strong>${escapeHTML(selected.dataset.algorithm)} selected</strong><span>Run this policy to see its timeline and performance metrics.</span></div>`;
    }
    if (focus) {
        selected.focus();
        selected.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
}

$("algorithm").addEventListener("change", () => syncAlgorithmTabs($("algorithm").value));
$("algorithmTabs").addEventListener("click", event => {
    const tab = event.target.closest(".algorithm-tab");
    if (tab) syncAlgorithmTabs(tab.dataset.algorithm);
});
$("algorithmTabs").addEventListener("keydown", event => {
    if (!event.target.matches(".algorithm-tab")) return;
    const tabs = [...document.querySelectorAll(".algorithm-tab")];
    const current = tabs.indexOf(event.target);
    let next = current;
    if (event.key === "ArrowRight") next = (current + 1) % tabs.length;
    else if (event.key === "ArrowLeft") next = (current - 1 + tabs.length) % tabs.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabs.length - 1;
    else return;
    event.preventDefault();
    syncAlgorithmTabs(tabs[next].dataset.algorithm, true);
});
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
    appendLog(monitorPaused ? "Live monitor paused." : "Live monitor resumed.", monitorPaused ? "warning" : "success");
    scheduleMonitor();
});
$("clearLog").addEventListener("click", () => { $("systemLog").replaceChildren(); appendLog("Activity log cleared.", "info"); });
$("runSimulation").addEventListener("click", runSimulation);
$("compareSimulation").addEventListener("click", compareSimulations);
$("addProcess").addEventListener("click", addProcess);
$("workloadPreset").addEventListener("change", event => {
    loadWorkloadPreset(event.target.value);
    event.target.value = "";
});
$("saveWorkload").addEventListener("click", saveWorkload);
$("restoreWorkload").addEventListener("click", () => {
    renderWorkload(SAMPLE_WORKLOAD.map(job => ({ ...job })));
});
$("workloadTable").addEventListener("input", () => {
    $("workloadStatus").textContent = "Unsaved workload changes";
});
$("workloadTable").addEventListener("click", event => {
    const button = event.target.closest(".remove-process");
    if (!button) return;
    const row = button.closest("tr");
    row.remove();
    $("workloadBadge").textContent = `${$("workloadTable").rows.length} PROCESSES`;
    $("addProcess").disabled = $("workloadTable").rows.length >= MAX_PROCESSES;
    $("workloadStatus").textContent = "Unsaved workload changes";
});
window.addEventListener("resize", drawResourceChart);

let initialWorkload = SAMPLE_WORKLOAD.map(job => ({ ...job }));
let restoredWorkload = false;
let workloadRestoreFailed = false;
try {
    const savedWorkload = localStorage.getItem("orbit-saved-workload");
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
renderWorkload(initialWorkload);
loadAccentTheme();
loadAlertThresholds();
if (restoredWorkload) {
    $("workloadStatus").textContent = "Saved workload restored from this browser";
} else if (workloadRestoreFailed) {
    $("workloadStatus").textContent = "Saved workload was invalid; loaded the sample instead";
}
loadStats();
loadProcesses();
scheduleMonitor();
const requestedView = window.location.hash.slice(1);
switchView(viewLabels[requestedView] ? requestedView : "dashboard");
