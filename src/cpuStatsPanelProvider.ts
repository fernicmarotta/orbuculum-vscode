import * as vscode from 'vscode';
import { OrbtopService, OrbtopStartOptions } from './orbtopService';
import { UdpListener, OrbtopThreadsData, OrbtopExceptionsData } from './udpListener';
import { checkBinary } from './binaryCheck';

export class CpuStatsPanelProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = 'orbuculum.cpuStatsPanel';

    private _view?: vscode.WebviewView;
    private _webviewReady = false;
    private _disposables: vscode.Disposable[] = [];
    private _lastThreadsData: OrbtopThreadsData | null = null;
    private _lastExceptionsData: OrbtopExceptionsData | null = null;
    private _startOptions: OrbtopStartOptions | null = null;

    constructor(
        private readonly _extensionUri: vscode.Uri,
        private readonly _orbtopService: OrbtopService,
        private readonly _udpListener: UdpListener,
    ) {
        this._disposables.push(
            this._udpListener.onThreads((data) => {
                this._lastThreadsData = data;
                this._post({ command: 'threadsData', data });
            }),
            this._udpListener.onExceptions((data) => {
                this._lastExceptionsData = data;
                this._post({ command: 'exceptionsData', data });
            }),
            this._orbtopService.onStateChange((running) => {
                this._post({ command: 'stateUpdate', running });
            }),
            this._orbtopService.onError((error) => {
                this._post({ command: 'error', message: error });
            }),
        );
    }

    public setStartOptions(opts: OrbtopStartOptions): void {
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
        webviewView.webview.options = { enableScripts: true };
        webviewView.webview.html = this._getHtml();

        const handlers: Record<string, (msg: any) => void> = {
            ready: () => {
                this._webviewReady = true;
                this._post({
                    command: 'init',
                    running: this._orbtopService.isRunning(),
                    connection: this._getConnectionInfo(),
                });
                if (this._lastThreadsData) {
                    this._post({ command: 'threadsData', data: this._lastThreadsData });
                }
                if (this._lastExceptionsData) {
                    this._post({ command: 'exceptionsData', data: this._lastExceptionsData });
                }
                this.validateBinary();
            },
            toggleOrbtop: () => {
                if (this._orbtopService.isRunning()) {
                    this._orbtopService.stop();
                } else if (this._startOptions) {
                    this._orbtopService.start(this._startOptions);
                }
                this.refresh();
            },
            clearData: () => {
                this._lastThreadsData = null;
                this._lastExceptionsData = null;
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
        this._lastThreadsData = null;
        this._lastExceptionsData = null;
        this._startOptions = null;
        this._post({ command: 'sessionStopped' });
    }

    public refresh(): void {
        this._post({ command: 'stateUpdate', running: this._orbtopService.isRunning() });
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
            udpPort: this._startOptions.udpPort,
            elfPath: this._startOptions.elfPath,
        };
    }

    private _getHtml(): string {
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
#content{flex:1;overflow-y:auto;padding:4px 8px}
#placeholder{display:flex;align-items:center;justify-content:center;height:100%;color:var(--vscode-descriptionForeground);font-size:12px}
#summary{display:none;padding:6px 0;font-size:11px}
#summary-row{display:flex;gap:12px;flex-wrap:wrap}
#summary-row span{white-space:nowrap}
.overflow-warning{color:#f14c4c;font-weight:bold}
.overflow-normal{color:#0dbc79}
table{width:100%;border-collapse:collapse;font-size:11px;margin-top:6px}
th{text-align:left;padding:3px 6px;border-bottom:1px solid var(--vscode-panel-border);font-weight:600;white-space:nowrap;position:sticky;top:0;background:var(--vscode-panel-background,var(--vscode-editor-background))}
td{padding:2px 6px;border-bottom:1px solid var(--vscode-panel-border,rgba(128,128,128,0.15))}
tr:hover td{background:var(--vscode-list-hoverBackground)}
.mono{font-family:var(--vscode-editor-fontFamily,'Consolas','Courier New',monospace);font-size:11px}
.num{text-align:right;font-variant-numeric:tabular-nums}
.pct-cell{display:block;position:relative;padding:1px 4px;border-radius:2px;text-align:right;overflow:hidden}
.pct-cell .pct-fill{position:absolute;left:0;top:0;bottom:0;background:var(--vscode-progressBar-background,#0078d4);opacity:0.25;border-radius:2px}
.pct-cell .pct-text{position:relative}
#error-bar{display:none;padding:4px 8px;background:#f14c4c22;color:#f14c4c;font-size:11px;border-bottom:1px solid #f14c4c44}
#exceptions-section{display:none;margin-top:12px}
#exceptions-section h3{font-size:12px;font-weight:600;margin-bottom:4px}
#toolbar{
  display:flex;align-items:center;gap:6px;padding:4px 8px;
  border-top:1px solid var(--vscode-panel-border);
  background:var(--vscode-sideBar-background,var(--vscode-editor-background));flex-shrink:0;
}
.tool-btn{
  background:transparent;border:1px solid var(--vscode-input-border);color:var(--vscode-foreground);
  padding:2px 8px;border-radius:3px;cursor:pointer;font-size:11px;white-space:nowrap;
}
.tool-btn:hover{background:var(--vscode-toolbar-hoverBackground)}
select{
  background:var(--vscode-input-background);color:var(--vscode-input-foreground);
  border:1px solid var(--vscode-input-border);border-radius:3px;font-size:11px;padding:2px 4px;
}
.status-dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:4px}
.status-dot.running{background:#0dbc79}
.status-dot.stopped{background:#666}
.status-dot.error{background:#f14c4c}
.status-text{font-size:10px;opacity:0.7}
.spacer{flex:1}
#binary-warning{display:none;padding:6px 8px;font-size:11px;background:var(--vscode-inputValidation-warningBackground,#ff980022);color:var(--vscode-editorWarning-foreground,#ff9800);border-bottom:1px solid var(--vscode-inputValidation-warningBorder,#ff980044)}
</style></head>
<body>
<div id="binary-warning"></div>
<div id="error-bar"></div>
<div id="content">
  <div id="placeholder">Start a debug session to see CPU statistics</div>
  <div id="summary"><div id="summary-row"></div></div>
  <table id="threads-table" style="display:none">
    <thead><tr>
      <th>TCB</th><th>Name</th><th>Function</th><th class="num">Prio</th>
      <th class="num">Time (ms)</th><th class="num">CPU %</th><th class="num">Max %</th><th class="num">Switches</th>
    </tr></thead>
    <tbody></tbody>
  </table>
  <div id="exceptions-section">
    <h3>Exceptions / Interrupts</h3>
    <table id="exceptions-table">
      <thead><tr>
        <th class="num">#</th><th>Name</th><th class="num">Count</th><th class="num">MaxD</th>
        <th class="num">Total</th><th class="num">Pct</th><th class="num">Ave</th>
        <th class="num">Min</th><th class="num">Max</th><th class="num">MaxWall</th>
      </tr></thead>
      <tbody></tbody>
    </table>
  </div>
</div>
<div id="toolbar">
  <button class="tool-btn" id="btn-toggle" title="Toggle orbtop-rtos">&#x25B6;</button>
  <span class="status-dot stopped" id="status-dot"></span>
  <span class="status-text" id="status-text">Stopped</span>
  <span id="conn-info" style="font-size:10px;opacity:0.5;font-family:var(--vscode-editor-fontFamily,monospace);white-space:nowrap"></span>
  <span class="spacer"></span>
  <label style="font-size:11px;white-space:nowrap">Sort:
    <select id="sort-mode">
      <option value="cpu" selected>CPU %</option>
      <option value="maxcpu">Max %</option>
      <option value="name">Name</option>
      <option value="func">Function</option>
      <option value="priority">Priority</option>
      <option value="tcb">TCB</option>
      <option value="switches">Switches</option>
    </select>
  </label>
  <button class="tool-btn" id="btn-clear">Clear</button>
</div>

<script>
(function(){
  var vscodeApi = acquireVsCodeApi();
  var placeholder = document.getElementById('placeholder');
  var summary = document.getElementById('summary');
  var summaryRow = document.getElementById('summary-row');
  var threadsTable = document.getElementById('threads-table');
  var threadsBody = threadsTable.querySelector('tbody');
  var exceptionsSection = document.getElementById('exceptions-section');
  var exceptionsBody = document.getElementById('exceptions-table').querySelector('tbody');
  var errorBar = document.getElementById('error-bar');
  var btnToggle = document.getElementById('btn-toggle');
  var statusDot = document.getElementById('status-dot');
  var statusText = document.getElementById('status-text');
  var sortMode = document.getElementById('sort-mode');
  var btnClear = document.getElementById('btn-clear');
  var connInfo = document.getElementById('conn-info');

  var running = false;
  var lastThreadsData = null;
  var inactivityTimer = null;

  function updateConnInfo(c) {
    if (!c) { connInfo.textContent = ''; return; }
    var parts = [];
    if (c.swoPort) parts.push('SWO:' + c.swoPort);
    if (c.telnetPort) parts.push('Telnet:' + c.telnetPort);
    if (c.udpPort) parts.push('UDP:' + c.udpPort);
    connInfo.textContent = parts.join(' \\u00b7 ');
  }

  function setStatus(state, text) {
    statusDot.className = 'status-dot ' + state;
    statusText.textContent = text;
  }

  function updateToggleBtn() {
    btnToggle.innerHTML = running ? '\\u25A0' : '\\u25B6';
    btnToggle.title = running ? 'Stop orbtop-rtos' : 'Start orbtop-rtos';
  }

  function resetInactivityTimer() {
    setStatus('running', 'Receiving data...');
    clearTimeout(inactivityTimer);
    inactivityTimer = setTimeout(function() {
      if (running) setStatus('running', 'No data (waiting...)');
    }, 3000);
  }

  function sortThreads(threads, by) {
    var copy = threads.slice();
    switch(by) {
      case 'cpu': return copy.sort(function(a,b){return (b.cpu||0)-(a.cpu||0)});
      case 'maxcpu': return copy.sort(function(a,b){return (b.max||0)-(a.max||0)});
      case 'name': return copy.sort(function(a,b){return (a.name||'').localeCompare(b.name||'')});
      case 'func': return copy.sort(function(a,b){return (a.func||'').localeCompare(b.func||'')});
      case 'priority': return copy.sort(function(a,b){return (b.prio||0)-(a.prio||0)});
      case 'tcb': return copy.sort(function(a,b){return (parseInt(a.tcb,16)||0)-(parseInt(b.tcb,16)||0)});
      case 'switches': return copy.sort(function(a,b){return (b.switches||0)-(a.switches||0)});
      default: return copy;
    }
  }

  function renderThreads(data) {
    placeholder.style.display = 'none';
    summary.style.display = 'block';
    threadsTable.style.display = 'table';

    var freq = data.cpu_freq ? (data.cpu_freq / 1000000).toFixed(0) + ' MHz' : 'N/A';
    var overflow = data.overflow
      ? '<span class="overflow-warning">OVERFLOW</span>'
      : '<span class="overflow-normal">NORMAL</span>';
    summaryRow.innerHTML = '<span>Interval: ' + (data.interval_ms || 'N/A') + ' ms</span>'
      + '<span>CPU: ' + (data.cpu_usage || 0) + '%</span>'
      + '<span>Max: ' + (data.cpu_max || 0) + '%</span>'
      + '<span>Freq: ' + freq + '</span>'
      + '<span>ITM: ' + overflow + '</span>';

    var sorted = sortThreads(data.threads || [], sortMode.value);
    threadsBody.innerHTML = '';
    for (var i = 0; i < sorted.length; i++) {
      var t = sorted[i];
      var tr = document.createElement('tr');
      var cpuPct = parseFloat(t.cpu) || 0;
      var maxPct = parseFloat(t.max) || 0;
      tr.innerHTML = '<td class="mono">' + (t.tcb || 'N/A') + '</td>'
        + '<td>' + (t.name || 'UNNAMED') + '</td>'
        + '<td>' + (t.func || 'N/A') + '</td>'
        + '<td class="num">' + (t.prio || 0) + '</td>'
        + '<td class="num">' + (t.time_ms || 0) + '</td>'
        + '<td><span class="pct-cell"><span class="pct-fill" style="width:' + cpuPct + '%"></span><span class="pct-text">' + (t.cpu || 0) + '</span></span></td>'
        + '<td><span class="pct-cell"><span class="pct-fill" style="width:' + maxPct + '%"></span><span class="pct-text">' + (t.max || 0) + '</span></span></td>'
        + '<td class="num">' + (t.switches || 0) + '</td>';
      threadsBody.appendChild(tr);
    }
  }

  function renderExceptions(data) {
    if (!data.exceptions || data.exceptions.length === 0) {
      exceptionsSection.style.display = 'none';
      return;
    }
    exceptionsSection.style.display = 'block';
    exceptionsBody.innerHTML = '';
    for (var i = 0; i < data.exceptions.length; i++) {
      var e = data.exceptions[i];
      var tr = document.createElement('tr');
      tr.innerHTML = '<td class="num">' + (e.num || 0) + '</td>'
        + '<td>' + (e.name || 'N/A') + '</td>'
        + '<td class="num">' + (e.count || 0) + '</td>'
        + '<td class="num">' + (e.maxd || 0) + '</td>'
        + '<td class="num">' + (e.total || 0) + '</td>'
        + '<td class="num">' + (e.pct || 0) + '</td>'
        + '<td class="num">' + (e.ave || 0) + '</td>'
        + '<td class="num">' + (e.min || 0) + '</td>'
        + '<td class="num">' + (e.max || 0) + '</td>'
        + '<td class="num">' + (e.maxwall || 0) + '</td>';
      exceptionsBody.appendChild(tr);
    }
  }

  function clearAll() {
    lastThreadsData = null;
    threadsBody.innerHTML = '';
    exceptionsBody.innerHTML = '';
    summaryRow.innerHTML = '';
    summary.style.display = 'none';
    threadsTable.style.display = 'none';
    exceptionsSection.style.display = 'none';
    errorBar.style.display = 'none';
    placeholder.style.display = 'flex';
    placeholder.textContent = running ? 'Waiting for data...' : 'Start a debug session to see CPU statistics';
    vscodeApi.postMessage({command:'clearData'});
  }

  sortMode.addEventListener('change', function() {
    if (lastThreadsData) renderThreads(lastThreadsData);
  });
  btnToggle.addEventListener('click', function() { vscodeApi.postMessage({command:'toggleOrbtop'}); });
  btnClear.addEventListener('click', clearAll);

  var messageHandlers = {
    init: function(msg) {
      running = !!msg.running;
      updateToggleBtn();
      if (running) setStatus('running', 'Running');
      else setStatus('stopped', 'Stopped');
      updateConnInfo(msg.connection);
    },
    stateUpdate: function(msg) {
      running = !!msg.running;
      updateToggleBtn();
      if (running) setStatus('running', 'Running');
      else { setStatus('stopped', 'Stopped'); clearTimeout(inactivityTimer); }
    },
    sessionStopped: function() {
      running = false;
      updateToggleBtn();
      setStatus('stopped', 'Stopped');
      clearTimeout(inactivityTimer);
      lastThreadsData = null;
      threadsBody.innerHTML = '';
      exceptionsBody.innerHTML = '';
      summaryRow.innerHTML = '';
      summary.style.display = 'none';
      threadsTable.style.display = 'none';
      exceptionsSection.style.display = 'none';
      errorBar.style.display = 'none';
      placeholder.style.display = 'flex';
      placeholder.textContent = 'Start a debug session to see CPU statistics';
      updateConnInfo(null);
    },
    connectionUpdate: function(msg) {
      updateConnInfo(msg.connection);
    },
    threadsData: function(msg) {
      lastThreadsData = msg.data;
      resetInactivityTimer();
      renderThreads(msg.data);
    },
    exceptionsData: function(msg) {
      renderExceptions(msg.data);
    },
    error: function(msg) {
      errorBar.textContent = msg.message;
      errorBar.style.display = 'block';
      setStatus('error', msg.message);
    },
    binaryCheck: function(msg) {
      var w = document.getElementById('binary-warning');
      if (msg.exists) { w.style.display = 'none'; }
      else { w.textContent = msg.resolved + ' not found'; w.style.display = 'block'; }
    }
  };

  window.addEventListener('message', function(event) {
    var handler = messageHandlers[event.data.command];
    if (handler) handler(event.data);
  });

  vscodeApi.postMessage({command:'ready'});
})();
</script>
</body>
</html>`;
    }
}
