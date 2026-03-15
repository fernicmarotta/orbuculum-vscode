import * as vscode from 'vscode';
import { OrbtopPcService, OrbtopPcStartOptions } from './orbtopPcService';
import { checkBinary } from './binaryCheck';

export class PcSamplingPanelProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = 'orbuculum.pcSamplingPanel';

    private _view?: vscode.WebviewView;
    private _webviewReady = false;
    private _disposables: vscode.Disposable[] = [];
    private _startOptions: OrbtopPcStartOptions | null = null;

    constructor(
        private readonly _extensionUri: vscode.Uri,
        private readonly _pcService: OrbtopPcService,
    ) {
        this._disposables.push(
            this._pcService.onData((data) => {
                this._post({ command: 'pcData', data });
            }),
            this._pcService.onStateChange((running) => {
                this._post({ command: 'stateUpdate', running });
            }),
            this._pcService.onError((error) => {
                this._post({ command: 'error', message: error });
            }),
        );
    }

    public setStartOptions(opts: OrbtopPcStartOptions): void {
        this._startOptions = opts;
        this._post({
            command: 'connectionUpdate',
            connection: { swoPort: opts.swoPort, elfPath: opts.elfPath },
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
                    running: this._pcService.isRunning(),
                    connection: this._startOptions
                        ? { swoPort: this._startOptions.swoPort, elfPath: this._startOptions.elfPath }
                        : null,
                });
                this.validateBinary();
            },
            togglePc: () => {
                if (this._pcService.isRunning()) {
                    this._pcService.stop();
                } else if (this._startOptions) {
                    this._pcService.start(this._startOptions);
                }
                this.refresh();
            },
            clearData: () => {},
        };

        webviewView.webview.onDidReceiveMessage(msg => handlers[msg.command]?.(msg));
        webviewView.onDidDispose(() => { this._view = undefined; this._webviewReady = false; });
    }

    public validateBinary(): void {
        const r = checkBinary('orbtopPcPath', 'orbtop');
        this._post({ command: 'binaryCheck', exists: r.exists, resolved: r.resolved });
    }

    public clearSession(): void {
        this._startOptions = null;
        this._post({ command: 'sessionStopped' });
    }

    public refresh(): void {
        this._post({ command: 'stateUpdate', running: this._pcService.isRunning() });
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
th{text-align:left;padding:3px 6px;border-bottom:1px solid var(--vscode-panel-border);font-weight:600;white-space:nowrap;position:sticky;top:0;background:var(--vscode-panel-background,var(--vscode-editor-background));cursor:pointer;user-select:none}
th:hover{opacity:0.8}
th .sort-arrow{font-size:9px;margin-left:2px;opacity:0.5}
td{padding:2px 6px;border-bottom:1px solid var(--vscode-panel-border,rgba(128,128,128,0.15))}
tr:hover td{background:var(--vscode-list-hoverBackground)}
.mono{font-family:var(--vscode-editor-fontFamily,'Consolas','Courier New',monospace);font-size:11px}
.num{text-align:right;font-variant-numeric:tabular-nums}
.pct-cell{display:block;position:relative;padding:1px 4px;border-radius:2px;text-align:right;overflow:hidden}
.pct-cell .pct-fill{position:absolute;left:0;top:0;bottom:0;background:var(--vscode-progressBar-background,#0078d4);opacity:0.25;border-radius:2px}
.pct-cell .pct-text{position:relative}
#error-bar{display:none;padding:4px 8px;background:#f14c4c22;color:#f14c4c;font-size:11px;border-bottom:1px solid #f14c4c44}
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
  <div id="placeholder">Enable PC Sampling in settings and start a debug session</div>
  <div id="summary"><div id="summary-row"></div></div>
  <table id="pc-table" style="display:none">
    <thead><tr>
      <th data-sort="function">Function <span class="sort-arrow"></span></th>
      <th data-sort="cpu" class="num">CPU % <span class="sort-arrow"></span></th>
      <th data-sort="samples" class="num">Samples <span class="sort-arrow"></span></th>
      <th data-sort="file">File <span class="sort-arrow"></span></th>
    </tr></thead>
    <tbody></tbody>
  </table>
</div>
<div id="toolbar">
  <button class="tool-btn" id="btn-toggle" title="Toggle orbtop">&#x25B6;</button>
  <span class="status-dot stopped" id="status-dot"></span>
  <span class="status-text" id="status-text">Stopped</span>
  <span id="conn-info" style="font-size:10px;opacity:0.5;font-family:var(--vscode-editor-fontFamily,monospace);white-space:nowrap"></span>
  <span class="spacer"></span>
  <button class="tool-btn" id="btn-clear">Clear</button>
</div>

<script>
(function(){
  var vscodeApi = acquireVsCodeApi();
  var placeholder = document.getElementById('placeholder');
  var summary = document.getElementById('summary');
  var summaryRow = document.getElementById('summary-row');
  var pcTable = document.getElementById('pc-table');
  var pcBody = pcTable.querySelector('tbody');
  var errorBar = document.getElementById('error-bar');
  var btnToggle = document.getElementById('btn-toggle');
  var statusDot = document.getElementById('status-dot');
  var statusText = document.getElementById('status-text');
  var btnClear = document.getElementById('btn-clear');
  var connInfo = document.getElementById('conn-info');

  var running = false;
  var lastData = null;
  var sortKey = 'cpu';
  var sortAsc = false;
  var inactivityTimer = null;

  var headers = pcTable.querySelectorAll('th[data-sort]');
  for (var i = 0; i < headers.length; i++) {
    (function(th) {
      th.addEventListener('click', function() {
        var key = th.getAttribute('data-sort');
        if (sortKey === key) sortAsc = !sortAsc;
        else { sortKey = key; sortAsc = key === 'function' || key === 'file'; }
        updateSortArrows();
        if (lastData) renderData(lastData);
      });
    })(headers[i]);
  }

  function updateSortArrows() {
    for (var i = 0; i < headers.length; i++) {
      var arrow = headers[i].querySelector('.sort-arrow');
      if (headers[i].getAttribute('data-sort') === sortKey) {
        arrow.textContent = sortAsc ? '\\u25B2' : '\\u25BC';
        arrow.style.opacity = '1';
      } else {
        arrow.textContent = '';
        arrow.style.opacity = '0.5';
      }
    }
  }

  function updateConnInfo(c) {
    if (!c) { connInfo.textContent = ''; return; }
    connInfo.textContent = 'SWO:' + c.swoPort;
  }

  function setStatus(state, text) {
    statusDot.className = 'status-dot ' + state;
    statusText.textContent = text;
  }

  function updateToggleBtn() {
    btnToggle.innerHTML = running ? '\\u25A0' : '\\u25B6';
    btnToggle.title = running ? 'Stop orbtop' : 'Start orbtop';
  }

  function resetInactivityTimer() {
    setStatus('running', 'Receiving data...');
    clearTimeout(inactivityTimer);
    inactivityTimer = setTimeout(function() {
      if (running) setStatus('running', 'No data (waiting...)');
    }, 3000);
  }

  function sortTable(entries, key, asc) {
    var copy = entries.slice();
    var dir = asc ? 1 : -1;
    switch(key) {
      case 'cpu':
      case 'samples':
        return copy.sort(function(a,b){ return dir * ((b.count||0) - (a.count||0)); });
      case 'function':
        return copy.sort(function(a,b){ return dir * (a['function']||'').localeCompare(b['function']||''); });
      case 'file':
        return copy.sort(function(a,b){ return dir * (a.filename||'').localeCompare(b.filename||''); });
      default: return copy;
    }
  }

  function renderData(data) {
    placeholder.style.display = 'none';
    summary.style.display = 'block';
    pcTable.style.display = 'table';

    var totalSamples = data.elements || 0;
    var overflow = (data.stats && data.stats.overflow > 0)
      ? '<span class="overflow-warning">OVERFLOW (' + data.stats.overflow + ')</span>'
      : '<span class="overflow-normal">OK</span>';
    var intervalMs = data.interval ? (data.interval / 1000).toFixed(0) : 'N/A';
    summaryRow.innerHTML = '<span>Samples: ' + totalSamples + '</span>'
      + '<span>Interval: ' + intervalMs + ' ms</span>'
      + '<span>Status: ' + overflow + '</span>';

    var entries = data.toptable || [];
    var sorted = sortTable(entries, sortKey, sortAsc);
    var total = 0;
    for (var i = 0; i < entries.length; i++) total += entries[i].count || 0;

    pcBody.innerHTML = '';
    for (var j = 0; j < sorted.length; j++) {
      var e = sorted[j];
      var pct = total > 0 ? ((e.count / total) * 100) : 0;
      var tr = document.createElement('tr');
      tr.innerHTML = '<td class="mono">' + esc(e['function'] || '??') + '</td>'
        + '<td><span class="pct-cell"><span class="pct-fill" style="width:' + pct + '%"></span><span class="pct-text">' + pct.toFixed(1) + '</span></span></td>'
        + '<td class="num mono">' + (e.count || 0) + '</td>'
        + '<td>' + esc(e.filename || '') + '</td>';
      pcBody.appendChild(tr);
    }
  }

  function esc(s) {
    var d = document.createElement('span');
    d.textContent = s;
    return d.innerHTML;
  }

  function clearAll() {
    lastData = null;
    pcBody.innerHTML = '';
    summaryRow.innerHTML = '';
    summary.style.display = 'none';
    pcTable.style.display = 'none';
    errorBar.style.display = 'none';
    placeholder.style.display = 'flex';
    placeholder.textContent = running ? 'Waiting for data...' : 'Enable PC Sampling in settings and start a debug session';
    vscodeApi.postMessage({command:'clearData'});
  }

  updateSortArrows();
  btnToggle.addEventListener('click', function() { vscodeApi.postMessage({command:'togglePc'}); });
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
      lastData = null;
      pcBody.innerHTML = '';
      summaryRow.innerHTML = '';
      summary.style.display = 'none';
      pcTable.style.display = 'none';
      errorBar.style.display = 'none';
      placeholder.style.display = 'flex';
      placeholder.textContent = 'Enable PC Sampling in settings and start a debug session';
      updateConnInfo(null);
    },
    connectionUpdate: function(msg) {
      updateConnInfo(msg.connection);
    },
    pcData: function(msg) {
      lastData = msg.data;
      resetInactivityTimer();
      renderData(msg.data);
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
