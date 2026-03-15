import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { DiscoveredPorts } from './configurationProvider';

export class SettingsPanelProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = 'orbuculum.settingsPanel';

    private _view?: vscode.WebviewView;
    private _webviewReady = false;
    private _discoveredPorts: DiscoveredPorts | null = null;

    constructor(private readonly _extensionUri: vscode.Uri) {}

    public setDiscoveredPorts(ports: DiscoveredPorts): void {
        this._discoveredPorts = ports;
        this._post({ command: 'portsUpdate', ports: this._portsSummary() });
        this._post({ command: 'sessionState', active: true });
    }

    public clearDiscoveredPorts(): void {
        this._discoveredPorts = null;
        this._post({ command: 'portsUpdate', ports: null });
        this._post({ command: 'sessionState', active: false });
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
                    settings: this._readAllSettings(),
                    ports: this._portsSummary(),
                    sessionActive: this._discoveredPorts !== null,
                });
                this._validateToolsPath();
            },
            updateSetting: (msg) => {
                if (!msg.key || msg.value === undefined) return;
                const cfg = vscode.workspace.getConfiguration('orbuculum');
                const val = msg.type === 'number' ? Number(msg.value) : msg.type === 'boolean' ? Boolean(msg.value) : msg.value;
                cfg.update(msg.key, val, vscode.ConfigurationTarget.Workspace);
                if (['toolsPath', 'orbcatPath', 'orbtopPath', 'orbtopPcPath'].includes(msg.key)) {
                    setTimeout(() => this._validateToolsPath(), 100);
                }
            },
            validateToolsPath: () => {
                this._validateToolsPath();
            },
        };

        webviewView.webview.onDidReceiveMessage(msg => handlers[msg.command]?.(msg));
        webviewView.onDidDispose(() => { this._view = undefined; this._webviewReady = false; });
    }

    public refresh(): void {
        if (!this._webviewReady) return;
        this._post({
            command: 'settingsUpdate',
            settings: this._readAllSettings(),
        });
    }

    public dispose(): void {}

    private _post(msg: any): void {
        if (this._webviewReady && this._view) {
            this._view.webview.postMessage(msg);
        }
    }

    private _readAllSettings(): any {
        const cfg = vscode.workspace.getConfiguration('orbuculum');
        return {
            'autoStart.orbcat': cfg.get<boolean>('autoStart.orbcat', true),
            'autoStart.cpuStats': cfg.get<boolean>('autoStart.cpuStats', true),
            'autoStart.ftrace': cfg.get<boolean>('autoStart.ftrace', true),
            'autoStart.pcSampling': cfg.get<boolean>('autoStart.pcSampling', false),
            'toolsPath': cfg.get<string>('toolsPath', ''),
            'orbcatPath': cfg.get<string>('orbcatPath', 'orbcat'),
            'orbtopPath': cfg.get<string>('orbtopPath', 'orbtop-rtos'),
            'orbcat.channels': cfg.get<string>('orbcat.channels', '0,%c'),
            'orbcat.timestamp': cfg.get<string>('orbcat.timestamp', 'a'),
            'orbcat.extraArgs': cfg.get<string>('orbcat.extraArgs', ''),
            'orbtop.rtosType': cfg.get<string>('orbtop.rtosType', 'rtx5'),
            'orbtop.frequency': cfg.get<number>('orbtop.frequency', 480000000),
            'orbtop.interval': cfg.get<number>('orbtop.interval', 1000),
            'orbtop.includeExceptions': cfg.get<boolean>('orbtop.includeExceptions', false),
            'pcSampling.rate': cfg.get<number>('pcSampling.rate', 1),
            'orbtopPcPath': cfg.get<string>('orbtopPcPath', 'orbtop'),
            'swoPort': cfg.get<number>('swoPort', 0),
        };
    }

    private _portsSummary(): any {
        if (!this._discoveredPorts) return null;
        const p = this._discoveredPorts;
        return {
            swo: p.swo ?? null,
            udp: p.udp,
            telnet: p.telnet ?? null,
            executable: p.executable ?? null,
        };
    }

    private _validateToolsPath(): void {
        const cfg = vscode.workspace.getConfiguration('orbuculum');
        const toolsPath = cfg.get<string>('toolsPath', '');

        if (!toolsPath) {
            this._post({ command: 'toolsPathValidation', status: 'empty' });
            return;
        }

        if (!fs.existsSync(toolsPath) || !fs.statSync(toolsPath).isDirectory()) {
            this._post({ command: 'toolsPathValidation', status: 'error', message: 'Directory not found' });
            return;
        }

        const bins = [
            cfg.get<string>('orbcatPath', 'orbcat')!,
            cfg.get<string>('orbtopPath', 'orbtop-rtos')!,
            cfg.get<string>('orbtopPcPath', 'orbtop')!,
        ];

        const found: string[] = [];
        const missing: string[] = [];
        for (const bin of bins) {
            if (fs.existsSync(path.join(toolsPath, bin))) {
                found.push(bin);
            } else {
                missing.push(bin);
            }
        }

        if (missing.length === 0) {
            this._post({ command: 'toolsPathValidation', status: 'valid', found });
        } else {
            this._post({ command: 'toolsPathValidation', status: 'warning', found, missing });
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
  color:var(--vscode-foreground);background:var(--vscode-sideBar-background,var(--vscode-editor-background));
  padding:12px;overflow-y:auto;
}
h3{font-size:11px;text-transform:uppercase;letter-spacing:0.05em;opacity:0.7;margin:12px 0 6px 0;font-weight:600}
h3:first-child{margin-top:0}
hr{border:none;border-top:1px solid var(--vscode-panel-border,rgba(128,128,128,0.25));margin:10px 0}
.field{display:flex;align-items:center;gap:6px;margin-bottom:5px}
.field label{min-width:90px;font-size:11px;white-space:nowrap}
.field input[type=text],.field input[type=number],.field select{
  flex:1;padding:3px 6px;font-size:11px;
  background:var(--vscode-input-background);color:var(--vscode-input-foreground);
  border:1px solid var(--vscode-input-border);border-radius:3px;
}
.field input:focus,.field select:focus{border-color:var(--vscode-focusBorder);outline:none}
.field input[type=checkbox]{width:auto;margin:0}
.field input:disabled,.field select:disabled{opacity:0.4;cursor:not-allowed}
#session-lock{display:none;font-size:10px;opacity:0.5;font-style:italic;margin-bottom:8px}
#ports-section{
  margin-top:12px;padding:8px;border-radius:4px;
  background:var(--vscode-editor-background);
  border:1px solid var(--vscode-panel-border);
  font-size:11px;font-family:var(--vscode-editor-fontFamily,monospace);
}
.port-row{display:flex;gap:8px;margin-bottom:2px}
.port-label{min-width:60px;opacity:0.5}
.port-value{opacity:0.8}
.port-auto{opacity:0.4;font-style:italic}
#no-session{opacity:0.4;font-style:italic}
#swo-manual-input{display:none}
#s-toolsPath.tp-valid{border-color:var(--vscode-testing-iconPassed,#4caf50)}
#s-toolsPath.tp-warning{border-color:var(--vscode-editorWarning-foreground,#ff9800)}
#s-toolsPath.tp-error{border-color:var(--vscode-errorForeground,#f44336)}
#tools-path-status{font-size:10px;margin:2px 0 4px 96px;min-height:13px}
</style>
</head>
<body>

<h3>Connection</h3>
<div id="ports-section">
  <div id="no-session">No active debug session</div>
  <div id="ports-list" style="display:none"></div>
</div>

<div id="session-lock">Settings locked during active debug session</div>

<hr>

<h3>General</h3>
<div class="field">
  <label>Tools path</label>
  <input type="text" id="s-toolsPath" data-key="toolsPath" placeholder="Leave empty to use PATH">
</div>
<div id="tools-path-status"></div>

<hr>

<h3>Orbcat</h3>
<div class="field">
  <label>Auto-start</label>
  <input type="checkbox" id="s-autoStart.orbcat" data-key="autoStart.orbcat" data-type="boolean">
</div>
<div class="field">
  <label>Binary</label>
  <input type="text" id="s-orbcatPath" data-key="orbcatPath">
</div>
<div class="field">
  <label>Channels</label>
  <input type="text" id="s-orbcat.channels" data-key="orbcat.channels">
</div>
<div class="field">
  <label>Timestamp</label>
  <input type="text" id="s-orbcat.timestamp" data-key="orbcat.timestamp">
</div>
<div class="field">
  <label>Extra args</label>
  <input type="text" id="s-orbcat.extraArgs" data-key="orbcat.extraArgs">
</div>

<hr>

<h3>ORBTOP RTOS</h3>
<div class="field">
  <label>Auto-start CPU</label>
  <input type="checkbox" id="s-autoStart.cpuStats" data-key="autoStart.cpuStats" data-type="boolean">
</div>
<div class="field">
  <label>Auto-start Ftrace</label>
  <input type="checkbox" id="s-autoStart.ftrace" data-key="autoStart.ftrace" data-type="boolean">
</div>
<div class="field">
  <label>Binary</label>
  <input type="text" id="s-orbtopPath" data-key="orbtopPath">
</div>
<div class="field">
  <label>RTOS</label>
  <select id="s-orbtop.rtosType" data-key="orbtop.rtosType">
    <option value="rtx5">RTX5</option>
    <option value="freertos">FreeRTOS</option>
    <option value="zephyr">Zephyr</option>
  </select>
</div>
<div class="field">
  <label>CPU Freq (Hz)</label>
  <input type="number" id="s-orbtop.frequency" data-key="orbtop.frequency" data-type="number">
</div>
<div class="field">
  <label>Interval (ms)</label>
  <input type="number" id="s-orbtop.interval" data-key="orbtop.interval" data-type="number">
</div>
<div class="field">
  <label>Exceptions</label>
  <input type="checkbox" id="s-orbtop.includeExceptions" data-key="orbtop.includeExceptions" data-type="boolean">
</div>

<hr>

<h3>ORBTOP: PC Sampling</h3>
<div class="field">
  <label>Auto-start</label>
  <input type="checkbox" id="s-autoStart.pcSampling" data-key="autoStart.pcSampling" data-type="boolean">
</div>
<div class="field">
  <label>Frequency</label>
  <select id="s-pcSampling.rate" data-key="pcSampling.rate" data-type="number">
    <option value="0">Off</option>
    <option value="1">1.5 Hz</option>
    <option value="6">6 Hz</option>
    <option value="24">24 Hz</option>
  </select>
</div>
<div class="field">
  <label>Binary</label>
  <input type="text" id="s-orbtopPcPath" data-key="orbtopPcPath">
</div>

<hr>

<h3>SWO Port</h3>
<div class="field">
  <label>Mode</label>
  <select id="swo-mode">
    <option value="auto">Auto</option>
    <option value="manual">Manual</option>
  </select>
  <input type="number" id="swo-manual-input" min="1" max="65535" placeholder="port">
</div>

<script>
(function(){
  var vscodeApi = acquireVsCodeApi();
  var noSession = document.getElementById('no-session');
  var portsList = document.getElementById('ports-list');
  var sessionLock = document.getElementById('session-lock');
  var swoMode = document.getElementById('swo-mode');
  var swoManual = document.getElementById('swo-manual-input');

  var fields = document.querySelectorAll('[data-key]');
  for (var i = 0; i < fields.length; i++) {
    (function(el) {
      el.addEventListener('change', function() {
        var val = (el.type === 'checkbox') ? el.checked : el.value;
        var t = el.getAttribute('data-type') || 'string';
        vscodeApi.postMessage({command:'updateSetting', key:el.getAttribute('data-key'), value:val, type:t});
      });
    })(fields[i]);
  }

  swoMode.addEventListener('change', function() {
    if (swoMode.value === 'auto') {
      swoManual.style.display = 'none';
      vscodeApi.postMessage({command:'updateSetting', key:'swoPort', value:0, type:'number'});
    } else {
      swoManual.style.display = '';
      var v = parseInt(swoManual.value, 10);
      if (v > 0) vscodeApi.postMessage({command:'updateSetting', key:'swoPort', value:v, type:'number'});
    }
  });

  swoManual.addEventListener('change', function() {
    var v = parseInt(swoManual.value, 10);
    if (v > 0) vscodeApi.postMessage({command:'updateSetting', key:'swoPort', value:v, type:'number'});
  });

  function applySwoPort(val) {
    if (val > 0) {
      swoMode.value = 'manual';
      swoManual.value = String(val);
      swoManual.style.display = '';
    } else {
      swoMode.value = 'auto';
      swoManual.value = '';
      swoManual.style.display = 'none';
    }
  }

  function applySettings(s) {
    if (!s) return;
    for (var key in s) {
      if (key === 'swoPort') { applySwoPort(s[key]); continue; }
      var el = document.querySelector('[data-key="' + key + '"]');
      if (!el) continue;
      if (el.type === 'checkbox') el.checked = !!s[key];
      else el.value = s[key] !== null && s[key] !== undefined ? String(s[key]) : '';
    }
  }

  function setFieldsLocked(locked) {
    for (var i = 0; i < fields.length; i++) {
      fields[i].disabled = locked;
    }
    swoMode.disabled = locked;
    swoManual.disabled = locked;
    sessionLock.style.display = locked ? 'block' : 'none';
  }

  function renderPorts(p) {
    if (!p) {
      noSession.style.display = 'block';
      portsList.style.display = 'none';
      return;
    }
    noSession.style.display = 'none';
    portsList.style.display = 'block';
    var rows = [];
    rows.push(portRow('SWO', p.swo, true));
    rows.push(portRow('Telnet', p.telnet, true));
    rows.push(portRow('UDP', p.udp, true));
    if (p.executable) rows.push(portRow('ELF', p.executable.split('/').pop(), false));
    portsList.innerHTML = rows.join('');
  }

  function portRow(label, value, isAuto) {
    if (value === null || value === undefined) {
      return '<div class="port-row"><span class="port-label">' + label + '</span><span class="port-auto">pending</span></div>';
    }
    var cls = isAuto ? 'port-value port-auto' : 'port-value';
    return '<div class="port-row"><span class="port-label">' + label + '</span><span class="' + cls + '">' + value + '</span></div>';
  }

  var messageHandlers = {
    init: function(msg) {
      applySettings(msg.settings);
      renderPorts(msg.ports);
      setFieldsLocked(!!msg.sessionActive);
    },
    settingsUpdate: function(msg) {
      applySettings(msg.settings);
    },
    portsUpdate: function(msg) {
      renderPorts(msg.ports);
    },
    sessionState: function(msg) {
      setFieldsLocked(!!msg.active);
    },
    toolsPathValidation: function(msg) {
      var input = document.getElementById('s-toolsPath');
      var status = document.getElementById('tools-path-status');
      input.className = '';
      if (msg.status === 'empty') {
        status.textContent = '';
        status.style.color = '';
      } else if (msg.status === 'error') {
        input.className = 'tp-error';
        status.textContent = msg.message;
        status.style.color = 'var(--vscode-errorForeground, #f44336)';
      } else if (msg.status === 'valid') {
        input.className = 'tp-valid';
        status.textContent = msg.found.join(', ');
        status.style.color = 'var(--vscode-testing-iconPassed, #4caf50)';
      } else if (msg.status === 'warning') {
        input.className = 'tp-warning';
        status.textContent = 'Missing: ' + msg.missing.join(', ');
        status.style.color = 'var(--vscode-editorWarning-foreground, #ff9800)';
      }
    }
  };

  window.addEventListener('message', function(e) {
    var h = messageHandlers[e.data.command];
    if (h) h(e.data);
  });

  vscodeApi.postMessage({command:'ready'});
})();
</script>
</body>
</html>`;
    }
}
