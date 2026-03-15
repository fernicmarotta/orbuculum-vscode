import * as vscode from 'vscode';
import { FtraceService, FtraceStartOptions } from './ftraceService';
import { checkBinary } from './binaryCheck';

export class FtracePanelProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = 'orbuculum.ftracePanel';

    private _view?: vscode.WebviewView;
    private _webviewReady = false;
    private _disposables: vscode.Disposable[] = [];
    private _startOptions: FtraceStartOptions | null = null;

    constructor(
        private readonly _extensionUri: vscode.Uri,
        private readonly _ftraceService: FtraceService,
    ) {
        this._disposables.push(
            this._ftraceService.onLine((line) => {
                this._post({ command: 'ftraceLine', line });
            }),
            this._ftraceService.onStateChange((running) => {
                this._post({ command: 'stateUpdate', running });
            }),
            this._ftraceService.onError((error) => {
                this._post({ command: 'error', message: error });
            }),
        );
    }

    public setStartOptions(opts: FtraceStartOptions): void {
        this._startOptions = opts;
        this._post({
            command: 'connectionUpdate',
            connection: this._getConnectionInfo(),
        });
    }

    resolveWebviewView(
        webviewView: vscode.WebviewView,
        _context: vscode.WebviewViewResolveContext,
        _token: vscode.CancellationToken,
    ): void {
        this._view = webviewView;
        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [vscode.Uri.joinPath(this._extensionUri, 'resources')],
        };
        webviewView.webview.html = this._getHtml(webviewView.webview);

        const handlers: Record<string, (msg: any) => void> = {
            ready: () => {
                this._webviewReady = true;
                this._post({
                    command: 'init',
                    running: this._ftraceService.isRunning(),
                    connection: this._getConnectionInfo(),
                });
                this.validateBinary();
            },
            toggleFtrace: () => {
                if (this._ftraceService.isRunning()) {
                    this._ftraceService.stop();
                } else if (this._startOptions) {
                    this._ftraceService.start(this._startOptions);
                }
            },
            clearData: () => {},
            exportPng: (msg) => { this._savePng(msg.dataUrl); },
            downloadTxt: (msg) => {
                if (!msg.content) return;
                vscode.workspace.openTextDocument({ content: msg.content, language: 'log' })
                    .then(d => vscode.window.showTextDocument(d));
            },
        };

        webviewView.webview.onDidReceiveMessage(msg => handlers[msg.command]?.(msg));
        webviewView.onDidDispose(() => { this._view = undefined; this._webviewReady = false; });
    }

    public validateBinary(): void {
        const r = checkBinary('orbtopPath', 'orbtop-rtos');
        this._post({ command: 'binaryCheck', exists: r.exists, resolved: r.resolved });
    }

    public clearSession(): void {
        this._startOptions = null;
        this._post({ command: 'sessionStopped' });
    }

    public refresh(): void {
        this._post({ command: 'stateUpdate', running: this._ftraceService.isRunning() });
    }

    public dispose(): void {
        for (const d of this._disposables) { d.dispose(); }
        this._disposables = [];
    }

    private _post(msg: any): void {
        if (this._webviewReady && this._view) {
            this._view.webview.postMessage(msg);
        }
    }

    private _getConnectionInfo(): any {
        if (!this._startOptions) return null;
        return {
            swoPort: this._startOptions.swoPort,
            telnetPort: this._startOptions.telnetPort,
            elfPath: this._startOptions.elfPath,
        };
    }

    private async _savePng(dataUrl: string): Promise<void> {
        const uri = await vscode.window.showSaveDialog({
            filters: { 'PNG Images': ['png'] },
        });
        if (!uri) return;
        const base64 = dataUrl.split(',')[1];
        await vscode.workspace.fs.writeFile(uri, Buffer.from(base64, 'base64'));
    }

    private _getHtml(webview: vscode.Webview): string {
        const chartJsUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this._extensionUri, 'resources', 'lib', 'chart.min.js')
        );

        return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0">
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{
  font-family:var(--vscode-font-family);font-size:var(--vscode-font-size);
  color:var(--vscode-foreground);background:var(--vscode-panel-background,var(--vscode-editor-background));
  height:100vh;display:flex;flex-direction:column;overflow:hidden;
}
#controls{
  display:flex;align-items:center;gap:6px;padding:4px 8px;
  border-bottom:1px solid var(--vscode-panel-border);flex-shrink:0;
}
#chart-wrapper{flex:1;position:relative;min-height:150px;overflow:hidden}
#scrollbar{width:100%;margin:0;flex-shrink:0}
#toolbar{
  display:flex;align-items:center;gap:6px;padding:4px 8px;
  border-top:1px solid var(--vscode-panel-border);
  background:var(--vscode-sideBar-background,var(--vscode-editor-background));flex-shrink:0;
}
select,.tool-btn{
  background:var(--vscode-input-background);color:var(--vscode-input-foreground);
  border:1px solid var(--vscode-input-border);border-radius:3px;font-size:11px;padding:2px 6px;cursor:pointer;
}
.tool-btn{background:transparent;color:var(--vscode-foreground);white-space:nowrap}
.tool-btn:hover{background:var(--vscode-toolbar-hoverBackground)}
.tool-btn:disabled{opacity:0.5;cursor:default}
.chk-label{display:flex;align-items:center;gap:3px;font-size:11px;white-space:nowrap}
.status-dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:4px}
.status-dot.running{background:#0dbc79}
.status-dot.stopped{background:#666}
.status-dot.error{background:#f14c4c}
.status-dot.file{background:#3cbeff}
.status-text{font-size:10px;opacity:0.7}
.spacer{flex:1}
#event-count{font-size:10px;opacity:0.7}
#binary-warning{display:none;padding:6px 8px;font-size:11px;background:var(--vscode-inputValidation-warningBackground,#ff980022);color:var(--vscode-editorWarning-foreground,#ff9800);border-bottom:1px solid var(--vscode-inputValidation-warningBorder,#ff980044)}
#placeholder{
  display:flex;align-items:center;justify-content:center;height:100%;
  color:var(--vscode-descriptionForeground);font-size:12px;position:absolute;top:0;left:0;right:0;bottom:0;
}
</style></head>
<body>
<div id="binary-warning"></div>

<div id="controls">
  <select id="timespan">
    <option value="0.01">10ms</option>
    <option value="0.1">100ms</option>
    <option value="0.5">500ms</option>
    <option value="1">1s</option>
    <option value="5" selected>5s</option>
    <option value="10">10s</option>
    <option value="30">30s</option>
    <option value="60">60s</option>
  </select>
  <button class="tool-btn" id="zoom-in" title="Zoom in">+</button>
  <button class="tool-btn" id="zoom-out" title="Zoom out">&minus;</button>
  <label class="chk-label"><input type="checkbox" id="auto-scroll" checked> Auto-scroll</label>
  <span class="spacer"></span>
  <span id="event-count">Events: 0</span>
</div>

<div id="chart-wrapper">
  <div id="placeholder">Start a debug session to see ftrace timeline</div>
  <canvas id="ftrace-chart"></canvas>
</div>

<input type="range" id="scrollbar" min="0" max="100" value="100" step="0.1">

<div id="toolbar">
  <button class="tool-btn" id="btn-toggle" title="Toggle ftrace">&#x25B6;</button>
  <span class="status-dot stopped" id="status-dot"></span>
  <span class="status-text" id="status-text">Stopped</span>
  <span id="conn-info" style="font-size:10px;opacity:0.5;font-family:var(--vscode-editor-fontFamily,monospace);white-space:nowrap"></span>
  <span class="spacer"></span>
  <button class="tool-btn" id="btn-load-file">Load File</button>
  <button class="tool-btn" id="btn-close-file" style="display:none">Close File</button>
  <button class="tool-btn" id="btn-export-png">PNG</button>
  <button class="tool-btn" id="btn-download">TXT</button>
  <button class="tool-btn" id="btn-clear">Clear</button>
  <input type="file" id="file-input" accept=".txt,.log" style="display:none">
</div>

<script src="${chartJsUri}"></script>
<script>
(function(){
  var vscodeApi = acquireVsCodeApi();

  var canvas = document.getElementById('ftrace-chart');
  var chartWrapper = document.getElementById('chart-wrapper');
  var placeholderEl = document.getElementById('placeholder');
  var timespanSelect = document.getElementById('timespan');
  var scrollbar = document.getElementById('scrollbar');
  var autoScrollChk = document.getElementById('auto-scroll');
  var eventCountEl = document.getElementById('event-count');
  var btnToggle = document.getElementById('btn-toggle');
  var statusDot = document.getElementById('status-dot');
  var statusTextEl = document.getElementById('status-text');
  var btnZoomIn = document.getElementById('zoom-in');
  var btnZoomOut = document.getElementById('zoom-out');
  var btnExportPng = document.getElementById('btn-export-png');
  var btnDownload = document.getElementById('btn-download');
  var btnClear = document.getElementById('btn-clear');
  var btnLoadFile = document.getElementById('btn-load-file');
  var btnCloseFile = document.getElementById('btn-close-file');
  var fileInput = document.getElementById('file-input');
  var connInfo = document.getElementById('conn-info');

  var chart = null;
  var events = [];
  var rawLines = [];
  var threads = {};
  var allThreads = [];
  var colorIdx = 0;
  var viewEnd = null;
  var autoScroll = true;
  var fileMode = false;
  var running = false;
  var elfName = null;
  var selecting = false;
  var selStart = 0;
  var selEnd = 0;
  var selOverlay = null;
  var hoverTooltip = null;
  var inactivityTimer = null;

  var COLORS = ['#3cbeff','#7af0d6','#ffe066','#ff5e5e','#1fff93',
    '#ff9f43','#a55eea','#26de81','#fd79a8','#74b9ff',
    '#00cec9','#fdcb6e','#e17055','#81ecec','#fab1a0'];

  var FTRACE_RE = /^\\s*(.+?)-(\\d+)\\s+\\[(\\d+)\\]\\s+[\\.d]+\\s+([\\d.]+):\\s+sched_switch:\\s+prev_comm=(.+?)\\s+prev_pid=(\\d+)\\s+prev_prio=(\\d+)\\s+prev_state=(\\S+)\\s+==>\\s+next_comm=(.+?)\\s+next_pid=(\\d+)\\s+next_prio=(\\d+)/;

  function updateConnInfo(c) {
    if (!c) { connInfo.textContent = ''; return; }
    var parts = [];
    if (c.swoPort) parts.push('SWO:' + c.swoPort);
    if (c.telnetPort) parts.push('Telnet:' + c.telnetPort);
    connInfo.textContent = parts.join(' \\u00b7 ');
  }

  function getThemeColor(prop) {
    return getComputedStyle(document.body).getPropertyValue(prop).trim();
  }

  function registerThread(name, priority) {
    if (!threads[name]) {
      threads[name] = { color: COLORS[colorIdx % COLORS.length], priority: priority };
      colorIdx++;
      allThreads.push(name);
      sortAllThreads();
    } else if (priority > 0 && threads[name].priority === 0) {
      threads[name].priority = priority;
      sortAllThreads();
    }
  }

  function sortAllThreads() {
    allThreads.sort(function(a, b) {
      return (threads[b] ? threads[b].priority : 0) - (threads[a] ? threads[a].priority : 0);
    });
  }

  function parseThreadName(raw) {
    if (!raw || raw === 'unknown') return raw;
    var parts = raw.split('|');
    if (parts.length === 2) {
      return (parts[0] === 'UNNAMED' || parts[0] === 'unnamed') ? parts[1] : parts[0];
    }
    return raw;
  }

  function getThreadColor(name) {
    return threads[name] ? threads[name].color : '#888';
  }

  function getThreadLabel(name) {
    var info = threads[name];
    return (info ? info.priority : 0) + ': ' + name;
  }

  function getThreadLabels() { return allThreads.map(getThreadLabel); }

  function setStatus(state, text) {
    statusDot.className = 'status-dot ' + state;
    statusTextEl.textContent = text;
  }

  function updateToggleBtn() {
    btnToggle.innerHTML = running ? '\\u25A0' : '\\u25B6';
    btnToggle.title = running ? 'Stop ftrace' : 'Start ftrace';
  }

  function updateEventCount() {
    eventCountEl.textContent = 'Events: ' + events.length;
  }

  function resetInactivityTimer() {
    setStatus('running', 'Receiving traces...');
    clearTimeout(inactivityTimer);
    inactivityTimer = setTimeout(function() {
      if (running) setStatus('running', 'No traces (target paused?)');
    }, 2000);
  }

  function initChart() {
    events = [];
    rawLines = [];
    threads = {};
    allThreads = [];
    colorIdx = 0;
    viewEnd = null;
    autoScroll = true;
    elfName = null;
    updateEventCount();

    if (chart) { chart.destroy(); chart = null; }
    if (!canvas) return;

    placeholderEl.style.display = 'none';
    var textColor = getThemeColor('--vscode-foreground') || '#ccc';
    var gridColor = 'rgba(128,128,128,0.15)';
    var ctx = canvas.getContext('2d');

    chart = new Chart(ctx, {
      type: 'bar',
      data: { datasets: [] },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        indexAxis: 'y',
        scales: {
          x: {
            type: 'linear', position: 'bottom',
            title: { display: true, text: 'Time (s)', color: textColor },
            ticks: { color: textColor },
            grid: { color: gridColor }
          },
          y: {
            type: 'category', labels: [],
            title: { display: true, text: 'Thread', color: textColor },
            ticks: { color: textColor, font: { size: 11 } },
            grid: { color: gridColor }
          }
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: function(c) {
                var d = c.raw;
                if (d) return d.thread + ': ' + d.x[0].toFixed(4) + 's - ' + d.x[1].toFixed(4) + 's (' + ((d.x[1]-d.x[0])*1000).toFixed(2) + 'ms)';
                return '';
              }
            }
          }
        },
        animation: false
      }
    });

    scrollbar.value = 100;
    autoScrollChk.checked = true;
    setupOverlays();
  }

  function setupOverlays() {
    if (selOverlay) selOverlay.remove();
    if (hoverTooltip) hoverTooltip.remove();

    selOverlay = document.createElement('div');
    selOverlay.style.cssText = 'position:absolute;top:0;height:100%;background:rgba(60,190,255,0.3);border-left:2px solid #3cbeff;border-right:2px solid #3cbeff;pointer-events:none;display:none;';
    chartWrapper.appendChild(selOverlay);

    hoverTooltip = document.createElement('div');
    hoverTooltip.style.cssText = 'position:absolute;background:rgba(0,0,0,0.85);color:#fff;padding:6px 10px;border-radius:4px;font-size:12px;pointer-events:none;display:none;white-space:nowrap;z-index:100;';
    chartWrapper.appendChild(hoverTooltip);

    canvas.addEventListener('mousedown', onMouseDown);
    canvas.addEventListener('mousemove', onMouseMove);
    canvas.addEventListener('mouseup', onMouseUp);
    canvas.addEventListener('mouseleave', onMouseLeave);
  }

  function findActiveThreadAtTime(time) {
    for (var i = events.length - 1; i >= 0; i--) {
      if (events[i].timestamp <= time) return events[i].next_comm;
    }
    return null;
  }

  function onMouseDown(e) {
    if (!chart || events.length < 2) return;
    var rect = canvas.getBoundingClientRect();
    var x = e.clientX - rect.left;
    var area = chart.chartArea;
    if (x < area.left || x > area.right) return;
    selecting = true;
    selStart = x;
    selEnd = x;
    selOverlay.style.display = 'block';
    selOverlay.style.left = x + 'px';
    selOverlay.style.width = '0px';
  }

  function onMouseMove(e) {
    if (selecting) {
      var rect = canvas.getBoundingClientRect();
      var x = e.clientX - rect.left;
      var area = chart.chartArea;
      selEnd = Math.max(area.left, Math.min(area.right, x));
      var left = Math.min(selStart, selEnd);
      selOverlay.style.left = left + 'px';
      selOverlay.style.width = Math.abs(selEnd - selStart) + 'px';
      if (hoverTooltip) hoverTooltip.style.display = 'none';
      return;
    }
    if (!chart || events.length < 2) return;
    var rect = canvas.getBoundingClientRect();
    var x = e.clientX - rect.left;
    var y = e.clientY - rect.top;
    var area = chart.chartArea;
    if (x < area.left || x > area.right || y < area.top || y > area.bottom) {
      if (hoverTooltip) hoverTooltip.style.display = 'none';
      return;
    }
    var time = chart.scales.x.getValueForPixel(x);
    var active = findActiveThreadAtTime(time);
    var info = active ? threads[active] : null;
    var prio = info ? info.priority : '?';
    var timeStr;
    if (time < 0.001) timeStr = (time * 1000000).toFixed(1) + ' \\u00b5s';
    else if (time < 1) timeStr = (time * 1000).toFixed(3) + ' ms';
    else timeStr = time.toFixed(4) + ' s';
    hoverTooltip.innerHTML = '<b>Time:</b> ' + timeStr + '<br><b>Active:</b> ' + (active || 'unknown') + ' (prio ' + prio + ')';
    hoverTooltip.style.display = 'block';
    var tx = Math.min(x + 15, rect.width - hoverTooltip.offsetWidth - 10);
    var ty = Math.max(10, y - 40);
    hoverTooltip.style.left = tx + 'px';
    hoverTooltip.style.top = ty + 'px';
  }

  function onMouseUp() {
    if (!selecting) return;
    selecting = false;
    selOverlay.style.display = 'none';
    var w = Math.abs(selEnd - selStart);
    if (w < 5) return;
    var xScale = chart.scales.x;
    var startPx = Math.min(selStart, selEnd);
    var endPx = Math.max(selStart, selEnd);
    var startTime = xScale.getValueForPixel(startPx);
    var endTime = xScale.getValueForPixel(endPx);
    var newWindow = endTime - startTime;
    var options = [];
    for (var i = 0; i < timespanSelect.options.length; i++) {
      options.push(parseFloat(timespanSelect.options[i].value));
    }
    var best = options[0];
    for (var j = 0; j < options.length; j++) {
      if (options[j] >= newWindow * 0.8) { best = options[j]; break; }
      best = options[j];
    }
    for (var k = 0; k < timespanSelect.options.length; k++) {
      if (parseFloat(timespanSelect.options[k].value) === best) {
        timespanSelect.selectedIndex = k;
        break;
      }
    }
    viewEnd = endTime;
    autoScroll = false;
    autoScrollChk.checked = false;
    updateFtraceChart();
  }

  function onMouseLeave() {
    if (selecting) { selecting = false; selOverlay.style.display = 'none'; }
    if (hoverTooltip) hoverTooltip.style.display = 'none';
  }

  function handleLine(line) {
    rawLines.push(line);
    if (line.indexOf('Loaded ') === 0 && line.lastIndexOf('.elf') === line.length - 4) {
      elfName = line.substring(7).split('/').pop().replace('.elf', '');
      return;
    }
    if (line.charAt(0) === '#') return;
    var m = FTRACE_RE.exec(line);
    if (!m) return;
    resetInactivityTimer();
    var prevPrio = parseInt(m[7]);
    var nextPrio = parseInt(m[11]);
    var prevComm = parseThreadName(m[5]);
    var nextComm = parseThreadName(m[9]);
    registerThread(prevComm, prevPrio);
    registerThread(nextComm, nextPrio);
    events.push({
      timestamp: parseFloat(m[4]),
      prev_comm: prevComm,
      next_comm: nextComm,
      prev_prio: prevPrio,
      next_prio: nextPrio
    });
    updateEventCount();
    scheduleChartUpdate();
  }

  var updatePending = false;
  function scheduleChartUpdate() {
    if (updatePending) return;
    updatePending = true;
    requestAnimationFrame(function() {
      updateFtraceChart();
      updatePending = false;
    });
  }

  function updateFtraceChart() {
    if (!chart || events.length < 2) return;
    placeholderEl.style.display = 'none';
    var timeWindow = parseFloat(timespanSelect.value || '5');
    var latestTime = events[events.length - 1].timestamp;
    var firstTime = events[0].timestamp;
    var endTime, startTime;
    if (autoScroll || viewEnd === null) { endTime = latestTime; }
    else { endTime = viewEnd; }
    startTime = Math.max(firstTime, endTime - timeWindow);

    var threadBars = {};
    var activeMap = {};
    var initialThread = null;
    for (var i = events.length - 1; i >= 0; i--) {
      if (events[i].timestamp < startTime) { initialThread = events[i].next_comm; break; }
    }
    if (initialThread) activeMap[initialThread] = startTime;

    for (var j = 0; j < events.length; j++) {
      var ev = events[j];
      if (ev.timestamp < startTime) continue;
      if (ev.timestamp > endTime) break;
      if (ev.prev_comm && activeMap[ev.prev_comm] !== undefined) {
        if (!threadBars[ev.prev_comm]) threadBars[ev.prev_comm] = [];
        threadBars[ev.prev_comm].push({ start: activeMap[ev.prev_comm], end: ev.timestamp });
        delete activeMap[ev.prev_comm];
      }
      activeMap[ev.next_comm] = ev.timestamp;
    }
    for (var th in activeMap) {
      if (!threadBars[th]) threadBars[th] = [];
      threadBars[th].push({ start: activeMap[th], end: endTime });
    }

    var datasets = [];
    var yLabels = getThreadLabels();
    for (var k = 0; k < allThreads.length; k++) {
      var thread = allThreads[k];
      var bars = threadBars[thread] || [];
      var color = getThreadColor(thread);
      var label = getThreadLabel(thread);
      var data = [];
      for (var b = 0; b < bars.length; b++) {
        var x0 = Math.max(bars[b].start, startTime);
        var x1 = Math.min(bars[b].end, endTime);
        if (x1 > x0) data.push({ x: [x0, x1], y: label, thread: thread });
      }
      if (data.length > 0) {
        datasets.push({
          label: thread, data: data,
          backgroundColor: color, borderColor: color,
          borderWidth: 0, borderSkipped: false,
          barPercentage: 0.9, categoryPercentage: 1.0
        });
      }
    }

    chart.data.datasets = datasets;
    chart.options.scales.y.labels = yLabels;
    chart.options.scales.x.min = startTime;
    chart.options.scales.x.max = endTime;
    chart.update('none');
    updateScrollbar();
    updateChartHeight();
  }

  function updateScrollbar() {
    if (events.length < 2) return;
    var timeWindow = parseFloat(timespanSelect.value || '5');
    var latestTime = events[events.length - 1].timestamp;
    var firstTime = events[0].timestamp;
    var totalRange = latestTime - firstTime;
    if (totalRange <= timeWindow) { scrollbar.value = 100; return; }
    if (autoScroll || viewEnd === null) { scrollbar.value = 100; return; }
    var scrollableRange = totalRange - timeWindow;
    var viewStart = viewEnd - timeWindow;
    scrollbar.value = Math.max(0, Math.min(100, ((viewStart - firstTime) / scrollableRange) * 100));
  }

  function updateChartHeight() {
    var count = allThreads.length;
    var h = Math.max(150, Math.min(600, count * 30 + 50));
    chartWrapper.style.height = h + 'px';
    if (chart) chart.resize();
  }

  function onScrollbarInput() {
    if (events.length < 2) return;
    var timeWindow = parseFloat(timespanSelect.value || '5');
    var latestTime = events[events.length - 1].timestamp;
    var firstTime = events[0].timestamp;
    var totalRange = latestTime - firstTime;
    if (totalRange <= timeWindow) return;
    var scrollPos = parseFloat(scrollbar.value);
    if (scrollPos >= 99.9) {
      viewEnd = null; autoScroll = true; autoScrollChk.checked = true;
    } else {
      var scrollableRange = totalRange - timeWindow;
      viewEnd = firstTime + timeWindow + (scrollPos / 100) * scrollableRange;
      autoScroll = false; autoScrollChk.checked = false;
    }
    updateFtraceChart();
  }

  function clearAll() {
    events = [];
    rawLines = [];
    threads = {};
    allThreads = [];
    colorIdx = 0;
    elfName = null;
    updateEventCount();
    if (chart) {
      chart.data.datasets = [];
      chart.options.scales.y.labels = [];
      chart.update('none');
    }
    if (!running && !fileMode) setStatus('stopped', 'Cleared');
    vscodeApi.postMessage({command: 'clearData'});
  }

  function loadFile(e) {
    var file = e.target.files[0];
    if (!file) return;
    if (running) vscodeApi.postMessage({command: 'toggleFtrace'});
    clearAll();
    fileMode = true;
    setStatus('file', 'Loading ' + file.name + '...');
    updateFileUI();
    var reader = new FileReader();
    reader.onload = function(ev) {
      var content = ev.target.result;
      var lines = content.split('\\n');
      var headerSeen = false;
      var parsed = 0;
      if (!chart) initChart();
      for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        if (!line.trim()) continue;
        rawLines.push(line);
        if (line.indexOf('Loaded ') === 0 && line.lastIndexOf('.elf') === line.length - 4) {
          elfName = line.substring(7).split('/').pop().replace('.elf', '');
          continue;
        }
        if (line.charAt(0) === '#') { headerSeen = true; continue; }
        if (!headerSeen) continue;
        var m = FTRACE_RE.exec(line);
        if (!m) continue;
        var prevPrio = parseInt(m[7]);
        var nextPrio = parseInt(m[11]);
        var prevComm = parseThreadName(m[5]);
        var nextComm = parseThreadName(m[9]);
        registerThread(prevComm, prevPrio);
        registerThread(nextComm, nextPrio);
        events.push({
          timestamp: parseFloat(m[4]),
          prev_comm: prevComm, next_comm: nextComm,
          prev_prio: prevPrio, next_prio: nextPrio
        });
        parsed++;
      }
      updateEventCount();
      if (events.length >= 2) updateFtraceChart();
      setStatus('file', 'File: ' + file.name + ' (' + parsed + ' events)');
      e.target.value = '';
    };
    reader.readAsText(file);
  }

  function closeFile() {
    fileMode = false;
    clearAll();
    updateFileUI();
    setStatus('stopped', 'File closed');
  }

  function updateFileUI() {
    btnLoadFile.style.display = fileMode ? 'none' : 'inline-block';
    btnCloseFile.style.display = fileMode ? 'inline-block' : 'none';
    btnToggle.disabled = fileMode;
  }

  btnToggle.addEventListener('click', function() { vscodeApi.postMessage({command: 'toggleFtrace'}); });
  btnZoomIn.addEventListener('click', function() {
    if (timespanSelect.selectedIndex > 0) {
      timespanSelect.selectedIndex--;
      viewEnd = null;
      updateFtraceChart();
    }
  });
  btnZoomOut.addEventListener('click', function() {
    if (timespanSelect.selectedIndex < timespanSelect.options.length - 1) {
      timespanSelect.selectedIndex++;
      viewEnd = null;
      updateFtraceChart();
    }
  });
  btnClear.addEventListener('click', clearAll);
  btnExportPng.addEventListener('click', function() {
    if (!chart || !canvas) return;
    vscodeApi.postMessage({command: 'exportPng', dataUrl: canvas.toDataURL('image/png')});
  });
  btnDownload.addEventListener('click', function() {
    if (rawLines.length === 0) return;
    vscodeApi.postMessage({command: 'downloadTxt', content: rawLines.join('\\n')});
  });
  btnLoadFile.addEventListener('click', function() { fileInput.click(); });
  btnCloseFile.addEventListener('click', closeFile);
  fileInput.addEventListener('change', loadFile);
  scrollbar.addEventListener('input', onScrollbarInput);
  timespanSelect.addEventListener('change', function() { viewEnd = null; updateFtraceChart(); });
  autoScrollChk.addEventListener('change', function() {
    autoScroll = autoScrollChk.checked;
    if (autoScroll) { viewEnd = null; updateFtraceChart(); }
  });

  var messageHandlers = {
    init: function(msg) {
      running = !!msg.running;
      updateToggleBtn();
      if (running) { setStatus('running', 'Running'); initChart(); }
      else setStatus('stopped', 'Stopped');
      updateConnInfo(msg.connection);
    },
    stateUpdate: function(msg) {
      running = !!msg.running;
      updateToggleBtn();
      if (running) {
        setStatus('running', 'Running');
        if (!chart) initChart();
      } else {
        setStatus('stopped', 'Stopped');
        clearTimeout(inactivityTimer);
      }
    },
    sessionStopped: function() {
      running = false;
      updateToggleBtn();
      setStatus('stopped', 'Stopped');
      clearTimeout(inactivityTimer);
      events = []; rawLines = []; threads = {}; allThreads = []; colorIdx = 0; elfName = null;
      updateEventCount();
      if (chart) { chart.data.datasets = []; chart.options.scales.y.labels = []; chart.update('none'); }
      placeholderEl.style.display = 'flex';
      updateConnInfo(null);
    },
    connectionUpdate: function(msg) {
      updateConnInfo(msg.connection);
    },
    ftraceLine: function(msg) {
      if (!chart) initChart();
      handleLine(msg.line);
    },
    error: function(msg) {
      setStatus('error', msg.message);
    },
    binaryCheck: function(msg) {
      var w = document.getElementById('binary-warning');
      if (msg.exists) { w.style.display = 'none'; }
      else { w.textContent = msg.resolved + ' not found'; w.style.display = 'block'; }
    }
  };

  window.addEventListener('message', function(e) {
    var h = messageHandlers[e.data.command];
    if (h) h(e.data);
  });

  vscodeApi.postMessage({command: 'ready'});
})();
</script>
</body>
</html>`;
    }
}
