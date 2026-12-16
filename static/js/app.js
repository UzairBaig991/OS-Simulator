// ---------- Helpers ----------
const $ = id => document.getElementById(id);
const COLORS = ["#7ddfc0", "#8fb4ff", "#d0a6ff", "#ffc27c", "#ff9eb1", "#7fd8ec", "#c8e27a", "#f5a3e6"];

function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

async function getJSON(url, body) {
    const options = body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
    const response = await fetch(url, options);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Something went wrong.");
    return data;
}

// An empty box becomes null, so the server can ask for a number.
function readNumber(input) {
    return input.value.trim() === "" ? null : Number(input.value);
}

// "1, 2 3" -> [1, 2, 3]
function readList(input) {
    return input.value.split(/[\s,]+/).filter(Boolean).map(Number);
}

// ---------- Algorithm explanations ----------
const CPU_GUIDES = {
    "FCFS": ["First Come, First Served", "The process that arrives first runs first, like a queue in a shop.", "Simple and fair.", "One long process makes everyone wait."],
    "SJF": ["Shortest Job First", "When the CPU is free, the process with the shortest burst time runs next.", "Low waiting time.", "Long processes may wait a long time."],
    "SRTF": ["Shortest Remaining Time First", "Like SJF, but a new process can interrupt the running one if it needs less time.", "Lowest average waiting time.", "Long processes keep getting interrupted."],
    "Priority": ["Priority Scheduling", "When the CPU is free, the most important process runs next. Priority 1 is the most important.", "Important work goes first.", "Unimportant processes may wait a long time."],
    "Round Robin": ["Round Robin", "Every process gets a short turn (the time quantum), then goes to the back of the queue.", "Everyone gets a turn quickly.", "Switching too often wastes time."]
};
const MEMORY_GUIDES = {
    "FIFO": ["First In, First Out", "Remove the page that has been in memory the longest.", "Very simple.", "May remove a page that is still needed."],
    "LRU": ["Least Recently Used", "Remove the page that has not been used for the longest time.", "Works well in practice.", "Must remember when each page was used."],
    "Optimal": ["Optimal", "Remove the page that will not be needed for the longest time.", "Fewest page faults possible.", "Needs to know the future, so it is only used for comparison."]
};
const DISK_GUIDES = {
    "FCFS": ["First Come, First Served", "Visit the requests in the order they came.", "Simple and fair.", "The head moves back and forth a lot."],
    "SSTF": ["Shortest Seek Time First", "Always go to the closest request.", "Little movement.", "Far requests may wait a long time."],
    "SCAN": ["SCAN (elevator)", "Move up to the end, then turn around and serve the rest on the way down.", "No request waits forever.", "May travel to the end for nothing."],
    "C-SCAN": ["Circular SCAN", "Move up to the end, jump back to 0, then move up again.", "Waiting time is more even.", "The jump back adds movement."]
};

// ---------- One set-up shared by the CPU, Memory and Disk pages ----------
function createSimulator({ page, guides, url, readInput, render, scoreName, score }) {
    const names = Object.keys(guides);
    const tabs = $(`${page}Tabs`);
    const result = $(`${page}Result`);
    let selected = names[0];
    let latest = 0;
    let timer;

    function showGuide() {
        const [title, how, good, bad] = guides[selected];
        tabs.innerHTML = names.map(name => `<button type="button" aria-pressed="${name === selected}" data-name="${name}">${name}</button>`).join("");
        $(`${page}Guide`).innerHTML = `<h2>${title}</h2><p>${how}</p><p class="good">${good}</p><p class="bad">${bad}</p>`;
    }

    async function run() {
        const request = ++latest;
        try {
            const input = readInput();
            const all = await Promise.all(names.map(algorithm => getJSON(url, { ...input, algorithm })));
            if (request !== latest) return; // a newer run has started
            const best = Math.min(...all.map(score));
            const most = Math.max(...all.map(score)) || 1;
            const rows = all.map(data => `<div class="compare-row${data.algorithm === selected ? " selected" : ""}">
                <span>${data.algorithm}</span><span class="meter"><i style="width:${score(data) / most * 100}%"></i></span>
                <b>${score(data)}${score(data) === best ? " ★" : ""}</b></div>`).join("");
            result.innerHTML = `${render(all[names.indexOf(selected)], input)}
                <div class="card"><h2>Compare: ${scoreName}</h2>${rows}<p class="hint">★ = best for this example. Lower is better.</p></div>`;
            result.dispatchEvent(new Event("rendered"));
        } catch (error) {
            if (request === latest) result.innerHTML = `<p class="card error">${escapeHTML(error.message)}</p>`;
        }
    }

    tabs.addEventListener("click", event => {
        const name = event.target.dataset.name;
        if (!name) return;
        selected = name;
        showGuide();
        tabs.querySelector('[aria-pressed="true"]').focus();
        if (page === "cpu") $("quantumField").hidden = name !== "Round Robin";
        run();
    });
    $(`page-${page}`).addEventListener("input", () => {
        clearTimeout(timer);
        timer = setTimeout(run, 300);
    });
    showGuide();
    run();
    return run;
}

// ---------- CPU scheduling ----------
const SAMPLE_JOBS = [["P1", 0, 8, 3], ["P2", 1, 4, 1], ["P3", 2, 9, 4], ["P4", 3, 5, 2]];
let cpuData = null;
let stepIndex = 0;
let playTimer = null;

function jobRow([name, arrival, burst, priority]) {
    return `<tr><td><input aria-label="Name" maxlength="12" value="${escapeHTML(name)}"></td>
        <td><input aria-label="Arrival time" type="number" min="0" max="100" value="${arrival}"></td>
        <td><input aria-label="Burst time" type="number" min="1" max="50" value="${burst}"></td>
        <td><input aria-label="Priority" type="number" min="1" max="10" value="${priority}"></td>
        <td><button type="button" class="remove" aria-label="Remove process">×</button></td></tr>`;
}

function updateJobButtons() {
    const count = $("jobTable").rows.length;
    $("addJob").disabled = count >= 8;
    document.querySelectorAll(".remove").forEach(button => { button.disabled = count === 1; });
}

function resetJobs() {
    $("jobTable").innerHTML = SAMPLE_JOBS.map(jobRow).join("");
    $("quantum").value = 2;
    updateJobButtons();
}

function readJobs() {
    const jobs = [...$("jobTable").rows].map(row => {
        const [name, arrival, burst, priority] = row.querySelectorAll("input");
        return { name: name.value, arrival: readNumber(arrival), burst: readNumber(burst), priority: readNumber(priority) };
    });
    return { jobs, quantum: $("quantumField").hidden ? 2 : readNumber($("quantum")) };
}

function jobColor(name) {
    return COLORS[cpuData.results.findIndex(job => job.name === name)];
}

function renderCPU(data) {
    stopPlaying();
    cpuData = data;
    stepIndex = 0;
    const blocks = data.steps.map((step, index) => `<button type="button" data-step="${index}" title="Time ${step.start} to ${step.end}"
        style="flex-grow:${step.end - step.start};background:${step.process ? jobColor(step.process) : "#33415c"}">${escapeHTML(step.process || "Idle")}<small>${step.start}–${step.end}</small></button>`).join("");
    const rows = data.results.map(job => `<tr><td><i class="dot" style="background:${jobColor(job.name)}"></i>${escapeHTML(job.name)}</td>
        <td>${job.completion}</td><td>${job.completion} − ${job.arrival} = <b>${job.turnaround}</b></td>
        <td>${job.turnaround} − ${job.burst} = <b>${job.waiting}</b></td></tr>`).join("");
    return `<div class="card">
            <h2>2. What happens, step by step</h2>
            <div class="gantt" id="gantt">${blocks}</div>
            <div class="step" id="stepText"></div>
            <div class="actions">
                <button type="button" id="prevStep">‹ Back</button>
                <button type="button" id="playSteps" class="primary">▶ Play</button>
                <button type="button" id="nextStep">Next ›</button>
            </div>
        </div>
        <div class="card">
            <h2>3. Results</h2>
            <div class="table-wrap"><table>
                <thead><tr><th>Process</th><th>Finished at</th><th>Turnaround (finished − arrival)</th><th>Waiting (turnaround − burst)</th></tr></thead>
                <tbody>${rows}</tbody>
                <tfoot><tr><td>Average</td><td></td><td>${data.average_turnaround}</td><td>${data.average_waiting}</td></tr></tfoot>
            </table></div>
        </div>`;
}

function showStep(index) {
    stepIndex = Math.max(0, Math.min(cpuData.steps.length - 1, index));
    const step = cpuData.steps[stepIndex];
    const last = stepIndex === cpuData.steps.length - 1;
    [...$("gantt").children].forEach((block, i) => {
        block.classList.toggle("current", i === stepIndex);
        block.classList.toggle("later", i > stepIndex);
    });
    const ready = step.ready.map(job => `<span class="chip${job.name === step.process ? " chosen" : ""}">${escapeHTML(job.name)} <small>${escapeHTML(job.note)}</small></span>`).join("");
    $("stepText").innerHTML = `<p class="hint">Step ${stepIndex + 1} of ${cpuData.steps.length} · time ${step.start} to ${step.end}</p>
        <h3>${step.process ? `${escapeHTML(step.process)} runs` : "The CPU is idle"}</h3>
        ${ready ? `<p>Waiting for the CPU: ${ready}</p>` : ""}
        <p><b>Why?</b> ${escapeHTML(step.why)}</p>
        ${step.then ? `<p><b>Then:</b> ${escapeHTML(step.then)}</p>` : ""}`;
    $("prevStep").disabled = stepIndex === 0;
    $("nextStep").disabled = last;
    if (last) stopPlaying();
}

function stopPlaying() {
    clearInterval(playTimer);
    playTimer = null;
    if ($("playSteps")) $("playSteps").textContent = "▶ Play";
}

function togglePlaying() {
    if (playTimer) return stopPlaying();
    if (stepIndex === cpuData.steps.length - 1) showStep(0);
    if (cpuData.steps.length === 1) return;
    $("playSteps").textContent = "❚❚ Pause";
    playTimer = setInterval(() => showStep(stepIndex + 1), 1800);
}

// ---------- Memory ----------
function renderMemory(data, input) {
    const frames = Array.from({ length: input.frames }, (_, frame) => `<tr><th>Frame ${frame + 1}</th>${data.steps.map(step =>
        `<td class="${step.fault && step.frames[frame] === step.page ? "loaded" : ""}">${step.frames[frame] ?? ""}</td>`).join("")}</tr>`).join("");
    return `<div class="card"><h2>What happens</h2>
        <p><b>${data.faults} page faults</b> (the page was not in memory) and <b>${data.hits} hits</b> (it was already there).</p>
        <div class="table-wrap"><table class="grid">
            <thead><tr><th>Page</th>${data.steps.map(step => `<th>${step.page}</th>`).join("")}</tr></thead>
            <tbody>${frames}<tr><th>Result</th>${data.steps.map(step => `<td class="${step.fault ? "bad" : "good"}">${step.fault ? "Fault" : "Hit"}</td>`).join("")}</tr></tbody>
        </table></div><p class="hint">Highlighted = the page that was just loaded.</p></div>`;
}

// ---------- Disk ----------
function renderDisk(data, input) {
    const gap = 30;
    const height = (data.path.length - 1) * gap + 50;
    const x = cylinder => 30 + cylinder / input.last_cylinder * 740;
    const points = data.path.map((cylinder, i) => [x(cylinder), 30 + i * gap, cylinder]);
    return `<div class="card"><h2>How the head moves</h2>
        <p>Total movement: <b>${data.total_seek} cylinders</b></p>
        <svg viewBox="0 0 800 ${height}" role="img" aria-label="Path of the disk head: ${data.path.join(", ")}">
            <polyline points="${points.map(([px, py]) => `${px},${py}`).join(" ")}"></polyline>
            ${points.map(([px, py, cylinder]) => `<circle cx="${px}" cy="${py}" r="5"></circle><text x="${px}" y="${py - 10}">${cylinder}</text>`).join("")}
        </svg>
        <p class="hint">Read from top to bottom: ${data.path.join(" → ")}</p></div>`;
}

// ---------- Deadlock ----------
const SAMPLE_BANKER = [["0 1 0", "7 5 3"], ["2 0 0", "3 2 2"], ["3 0 2", "9 0 2"], ["2 1 1", "2 2 2"], ["0 0 2", "4 3 3"]];
let bankerRequest = 0;

function resetBanker() {
    $("bankerTable").innerHTML = SAMPLE_BANKER.map(([has, max], i) => `<tr><td>P${i}</td>
        <td><input aria-label="P${i} has now" value="${has}"></td><td><input aria-label="P${i} may need" value="${max}"></td></tr>`).join("");
    $("available").value = "3 3 2";
    runBanker();
}

async function runBanker() {
    const request = ++bankerRequest;
    const rows = [...$("bankerTable").rows].map(row => [...row.querySelectorAll("input")].map(readList));
    try {
        const data = await getJSON("/api/deadlock", {
            allocation: rows.map(row => row[0]), maximum: rows.map(row => row[1]), available: readList($("available"))
        });
        if (request !== bankerRequest) return;
        const steps = data.steps.map(step => `<li><b>${step.process}</b> still needs ${step.need.join(" ")} and ${step.before.join(" ")} is free, so it can finish.
            It gives back what it has. Free now: <b>${step.after.join(" ")}</b></li>`).join("");
        const stuck = data.stuck.map(name => `${name} (needs ${data.need[Number(name.slice(1))].join(" ")})`).join(", ");
        $("deadlockResult").innerHTML = `<div class="card"><h2 class="${data.safe ? "good" : "bad"}">${data.safe ? "Safe" : "Not safe"}</h2>
            <p>${data.safe ? `Everyone can finish in this order: <b>${data.steps.map(step => step.process).join(" → ")}</b>` : `Not enough is free for: <b>${stuck}</b>. A deadlock could happen.`}</p>
            <ol>${steps}</ol></div>`;
    } catch (error) {
        if (request === bankerRequest) $("deadlockResult").innerHTML = `<p class="card error">${escapeHTML(error.message)}</p>`;
    }
}

// ---------- Dashboard ----------
async function loadSystem() {
    if ($("page-dashboard").hidden || document.hidden) return;
    try {
        const data = await getJSON("/api/system");
        ["cpu", "memory", "disk"].forEach(name => {
            $(`${name}Value`).textContent = `${Math.round(data[name])}%`;
            $(`${name}Bar`).style.width = `${data[name]}%`;
        });
        $("memoryDetail").textContent = `${data.memory_used} of ${data.memory_total} GB`;
        $("diskDetail").textContent = `${data.disk_used} of ${data.disk_total} GB`;
        $("processCount").textContent = data.process_count;
        $("uptime").textContent = `On for ${Math.floor(data.uptime / 3600)}h ${Math.floor(data.uptime % 3600 / 60)}m`;
        $("systemInfo").textContent = `${data.os} · updates every 3 seconds`;
        $("processTable").innerHTML = data.top_processes.map(process =>
            `<tr><td>${escapeHTML(process.name)}</td><td>${process.pid}</td><td>${process.cpu}%</td><td>${process.memory}%</td></tr>`).join("");
    } catch {
        $("systemInfo").textContent = "Cannot reach the server. Trying again…";
    }
}

// ---------- Pages ----------
function showPage() {
    const wanted = location.hash.slice(1);
    const page = $(`page-${wanted}`) ? wanted : "dashboard";
    document.querySelectorAll(".page").forEach(section => { section.hidden = section.id !== `page-${page}`; });
    document.querySelectorAll("nav a").forEach(link => {
        if (link.hash === `#${page}`) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
    });
    if (page !== "cpu") stopPlaying();
    window.scrollTo(0, 0);
    loadSystem();
}

// ---------- Start ----------
$("quantumField").hidden = true;
resetJobs();
$("cpuResult").addEventListener("rendered", () => showStep(0));
const runCPU = createSimulator({ page: "cpu", guides: CPU_GUIDES, url: "/api/cpu", readInput: readJobs, render: renderCPU, scoreName: "average waiting time", score: data => data.average_waiting });
createSimulator({ page: "memory", guides: MEMORY_GUIDES, url: "/api/memory", readInput: () => ({ pages: readList($("pages")), frames: readNumber($("frames")) }), render: renderMemory, scoreName: "page faults", score: data => data.faults });
createSimulator({ page: "disk", guides: DISK_GUIDES, url: "/api/disk", readInput: () => ({ requests: readList($("requests")), head: readNumber($("head")), last_cylinder: readNumber($("lastCylinder")) }), render: renderDisk, scoreName: "total head movement", score: data => data.total_seek });
resetBanker();

$("addJob").addEventListener("click", () => {
    const used = [...$("jobTable").rows].map(row => row.querySelector("input").value.trim().toLowerCase());
    let number = 1;
    while (used.includes(`p${number}`)) number += 1;
    $("jobTable").insertAdjacentHTML("beforeend", jobRow([`P${number}`, 0, 5, 5]));
    updateJobButtons();
    runCPU();
});
$("resetJobs").addEventListener("click", () => { resetJobs(); runCPU(); });
$("jobTable").addEventListener("click", event => {
    if (!event.target.matches(".remove")) return;
    event.target.closest("tr").remove();
    updateJobButtons();
    runCPU();
});
$("cpuResult").addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.id === "playSteps") return togglePlaying();
    stopPlaying();
    if (button.id === "prevStep") showStep(stepIndex - 1);
    else if (button.id === "nextStep") showStep(stepIndex + 1);
    else showStep(Number(button.dataset.step));
});
let bankerTimer;
$("page-deadlock").addEventListener("input", () => { clearTimeout(bankerTimer); bankerTimer = setTimeout(runBanker, 300); });
$("resetBanker").addEventListener("click", resetBanker);
window.addEventListener("hashchange", showPage);
showPage();
setInterval(loadSystem, 3000);
