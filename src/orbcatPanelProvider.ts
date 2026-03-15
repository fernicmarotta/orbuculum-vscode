import * as vscode from 'vscode';
import { OrbcatService } from './orbcatService';
import { checkBinary } from './binaryCheck';

const MAX_LOG_LINES = 200_000;
const INIT_LINES = 5000;
const LOAD_MORE_SIZE = 2000;
const FILTER_LIMIT = 5000;
const RESTART_DELAY_MS = 300;

// eslint-disable-next-line no-control-regex
const ANSI_REGEX = /\x1B\[[0-9;]*[A-Za-z]/g;

export class OrbcatPanelProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = 'orbuculum.orbcatPanel';

    private _view?: vscode.WebviewView;
    private _webviewReady = false;
    private _logBuffer: string[] = [];
    private _bufferOffset = 0;
    private _disposables: vscode.Disposable[] = [];
    private _swoPort = 0;

    constructor(
        private readonly _extensionUri: vscode.Uri,
        private readonly _orbcatService: OrbcatService,
    ) {
        this._disposables.push(
            this._orbcatService.onLine((line) => {
                this._logBuffer.push(line);
                if (this._logBuffer.length > MAX_LOG_LINES) {
                    this._logBuffer.shift();
                    this._bufferOffset++;
                }
                this._post({ command: 'logLine', text: line });
            }),
        );
    }

    public setSwoPort(port: number): void {
        this._swoPort = port;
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
                    orbcatRunning: this._orbcatService.isRunning(),
                    connection: this._getConnectionInfo(),
                });
                this._sendInitLines();
                this.validateBinary();
            },
            toggleOrbcat: () => {
                if (this._orbcatService.isRunning()) {
                    this._orbcatService.stop();
                } else if (this._swoPort > 0) {
                    this._orbcatService.start(this._swoPort);
                }
                this.refresh();
            },
            clearLogs: () => {
                this._logBuffer = [];
                this._bufferOffset = 0;
            },
            downloadLogs: () => {
                if (this._logBuffer.length === 0) return;
                const content = this._logBuffer.map(l => l.replace(ANSI_REGEX, '')).join('\n');
                vscode.workspace.openTextDocument({ content, language: 'log' })
                    .then(d => vscode.window.showTextDocument(d));
            },
            filter: (msg) => {
                const raw = (msg.text || '').trim();
                if (!raw) return;
                const predicate = OrbcatPanelProvider._compileFilter(raw);
                let totalMatches = 0;
                const recent: string[] = [];
                for (let i = this._logBuffer.length - 1; i >= 0; i--) {
                    const plain = this._logBuffer[i].replace(ANSI_REGEX, '').toLowerCase();
                    if (predicate(plain)) {
                        totalMatches++;
                        if (recent.length < FILTER_LIMIT) {
                            recent.push(this._logBuffer[i]);
                        }
                    }
                }
                recent.reverse();
                this._post({ command: 'filterResults', lines: recent, totalMatches });
            },
            resetView: () => { this._sendInitLines(); },
            loadMore: (msg) => {
                const globalBefore = msg.beforeIndex ?? 0;
                const localBefore = globalBefore - this._bufferOffset;
                if (localBefore <= 0) return;
                const localStart = Math.max(0, localBefore - LOAD_MORE_SIZE);
                this._post({
                    command: 'moreLines',
                    lines: this._logBuffer.slice(localStart, localBefore),
                    startIndex: localStart + this._bufferOffset,
                });
            },
            restartOrbcat: () => {
                if (this._orbcatService.isRunning()) {
                    this._orbcatService.stop();
                    const port = this._swoPort;
                    setTimeout(() => {
                        if (port > 0) {
                            this._orbcatService.start(port);
                        }
                        this.refresh();
                    }, RESTART_DELAY_MS);
                }
            },
        };

        webviewView.webview.onDidReceiveMessage(msg => handlers[msg.command]?.(msg));

        webviewView.onDidDispose(() => {
            this._view = undefined;
            this._webviewReady = false;
        });
    }

    public validateBinary(): void {
        const r = checkBinary('orbcatPath', 'orbcat');
        this._post({ command: 'binaryCheck', exists: r.exists, resolved: r.resolved });
    }

    public refresh(): void {
        this._post({
            command: 'stateUpdate',
            orbcatRunning: this._orbcatService.isRunning(),
        });
    }

    public dispose(): void {
        for (const d of this._disposables) { d.dispose(); }
        this._disposables = [];
    }

    private _sendInitLines(): void {
        const startLocal = Math.max(0, this._logBuffer.length - INIT_LINES);
        this._post({
            command: 'initLines',
            lines: this._logBuffer.slice(startLocal),
            startIndex: startLocal + this._bufferOffset,
            totalLines: this._bufferOffset + this._logBuffer.length,
        });
    }

    private _post(msg: any): void {
        if (this._webviewReady && this._view) {
            this._view.webview.postMessage(msg);
        }
    }

    private static _compileFilter(raw: string): (line: string) => boolean {
        const toks: any[] = [];
        let i = 0;
        while (i < raw.length) {
            while (i < raw.length && raw[i] === ' ') i++;
            if (i >= raw.length) break;
            const ch = raw[i];
            if (ch === '(' || ch === ')') { toks.push(ch); i++; continue; }
            if (ch === '&' && raw[i + 1] === '&') { toks.push('AND'); i += 2; continue; }
            if (ch === '|' && raw[i + 1] === '|') { toks.push('OR'); i += 2; continue; }
            if (ch === '!') { toks.push('NOT'); i++; continue; }
            if (ch === '"') {
                let j = i + 1;
                while (j < raw.length && raw[j] !== '"') j++;
                toks.push({ t: raw.substring(i + 1, j).toLowerCase() });
                i = j + 1; continue;
            }
            let w = '';
            while (i < raw.length && ' ()!'.indexOf(raw[i]) === -1
                && !(raw[i] === '&' && raw[i + 1] === '&')
                && !(raw[i] === '|' && raw[i + 1] === '|')) {
                if (raw[i] === '\\' && i + 1 < raw.length) { w += raw[i + 1]; i += 2; }
                else { w += raw[i]; i++; }
            }
            const wl = w.toLowerCase();
            if (wl === 'and') toks.push('AND');
            else if (wl === 'or') toks.push('OR');
            else if (wl === 'not') toks.push('NOT');
            else if (wl) toks.push({ t: wl });
        }

        let pos = 0;
        const peek = () => toks[pos];
        const next = () => toks[pos++];
        const isTermStart = (tok: any) => tok && (typeof tok === 'object' || tok === 'NOT' || tok === '(');

        function parseOr(): (s: string) => boolean {
            let left = parseAnd();
            while (peek() === 'OR') {
                next();
                left = ((a, b) => (s: string) => a(s) || b(s))(left, parseAnd());
            }
            return left;
        }
        function parseAnd(): (s: string) => boolean {
            let left = parseNot();
            while (peek() === 'AND' || isTermStart(peek())) {
                if (peek() === 'AND') next();
                left = ((a, b) => (s: string) => a(s) && b(s))(left, parseNot());
            }
            return left;
        }
        function parseNot(): (s: string) => boolean {
            if (peek() === 'NOT') {
                next();
                return ((c) => (s: string) => !c(s))(parseNot());
            }
            return parsePrimary();
        }
        function parsePrimary(): (s: string) => boolean {
            if (peek() === '(') {
                next();
                const expr = parseOr();
                if (peek() === ')') next();
                return expr;
            }
            const tok = next();
            if (tok && typeof tok === 'object') {
                const term = tok.t;
                return (s: string) => s.indexOf(term) !== -1;
            }
            return () => true;
        }

        if (toks.length === 0) return () => true;
        return parseOr();
    }

    private _getConnectionInfo(): any {
        if (!this._swoPort) return null;
        return { swoPort: this._swoPort };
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
#log-output{
  flex:1;overflow-y:auto;padding:4px 8px;
  font-family:var(--vscode-editor-fontFamily,'Consolas','Courier New',monospace);
  font-size:12px;line-height:1.5;
}
#log-placeholder{
  display:flex;align-items:center;justify-content:center;height:100%;
  color:var(--vscode-descriptionForeground);font-size:12px;
}
.log-line{white-space:pre-wrap;word-break:break-all}
#log-toolbar{
  display:flex;align-items:center;gap:6px;padding:4px 8px;
  border-top:1px solid var(--vscode-panel-border);
  background:var(--vscode-sideBar-background,var(--vscode-editor-background));
  flex-shrink:0;
}
#log-toolbar input[type=text]{
  flex:1;min-width:60px;padding:4px 8px;font-size:12px;
  background:var(--vscode-input-background);color:var(--vscode-input-foreground);
  border:1px solid var(--vscode-input-border);border-radius:4px;
  outline:none;font-family:var(--vscode-font-family);
}
#log-toolbar input[type=text]:focus{
  border-color:var(--vscode-focusBorder);
}
#log-toolbar input[type=text]::placeholder{
  color:var(--vscode-input-placeholderForeground);
}
.chk-label{display:flex;align-items:center;gap:3px;font-size:11px;white-space:nowrap}
.tool-btn{
  background:transparent;border:1px solid var(--vscode-input-border);color:var(--vscode-foreground);
  padding:2px 8px;border-radius:3px;cursor:pointer;font-size:11px;white-space:nowrap;
}
.tool-btn:hover{background:var(--vscode-toolbar-hoverBackground)}
#btn-orbcat{font-size:13px;padding:2px 6px}
.ansi-bold{font-weight:bold}.ansi-dim{opacity:.7}
.ansi-italic{font-style:italic}.ansi-underline{text-decoration:underline}
.ansi-fg-black{color:#1e1e1e}.ansi-fg-red{color:#cd3131}.ansi-fg-green{color:#0dbc79}
.ansi-fg-yellow{color:#e5e510}.ansi-fg-blue{color:#2472c8}.ansi-fg-magenta{color:#bc3fbc}
.ansi-fg-cyan{color:#11a8cd}.ansi-fg-white{color:#e5e5e5}
.ansi-fg-br-black{color:#666}.ansi-fg-br-red{color:#f14c4c}.ansi-fg-br-green{color:#23d18b}
.ansi-fg-br-yellow{color:#f5f543}.ansi-fg-br-blue{color:#3b8eea}.ansi-fg-br-magenta{color:#d670d6}
.ansi-fg-br-cyan{color:#29b8db}.ansi-fg-br-white{color:#fff}
#binary-warning{display:none;padding:6px 8px;font-size:11px;background:var(--vscode-inputValidation-warningBackground,#ff980022);color:var(--vscode-editorWarning-foreground,#ff9800);border-bottom:1px solid var(--vscode-inputValidation-warningBorder,#ff980044)}
</style>
</head>
<body>
<div id="binary-warning"></div>

<div id="log-output">
  <div id="log-placeholder">Start a debug session to see SWO logs</div>
</div>
<div id="log-toolbar">
  <button class="tool-btn" id="btn-orbcat" title="Toggle orbcat">&#x25B6;</button>
  <button class="tool-btn" id="btn-restart" title="Restart orbcat">&#x21BB;</button>
  <span id="conn-info" style="font-size:10px;opacity:0.5;font-family:var(--vscode-editor-fontFamily,monospace);white-space:nowrap"></span>
  <input type="text" id="log-filter" placeholder="Filter: error and !timeout, warn or fatal, (a or b) and !c" />
  <span id="filter-match" style="font-size:10px;opacity:0.7;white-space:nowrap"></span>
  <label class="chk-label">
    <input type="checkbox" id="chk-autoscroll" checked />
    Auto-scroll
  </label>
  <button class="tool-btn" id="btn-clear">Clear</button>
  <button class="tool-btn" id="btn-download" title="Export logs">&#x2B07;</button>
</div>

<script>
(function(){
  var vscodeApi = acquireVsCodeApi();
  var MAX_DOM_LINES = 10000;
  var ANSI_MAP = {
    1:'ansi-bold', 2:'ansi-dim', 3:'ansi-italic', 4:'ansi-underline',
    30:'ansi-fg-black',31:'ansi-fg-red',32:'ansi-fg-green',33:'ansi-fg-yellow',
    34:'ansi-fg-blue',35:'ansi-fg-magenta',36:'ansi-fg-cyan',37:'ansi-fg-white',
    90:'ansi-fg-br-black',91:'ansi-fg-br-red',92:'ansi-fg-br-green',93:'ansi-fg-br-yellow',
    94:'ansi-fg-br-blue',95:'ansi-fg-br-magenta',96:'ansi-fg-br-cyan',97:'ansi-fg-br-white'
  };
  var ANSI_REGEX = /\\x1b\\[([0-9;]*)m/g;

  var logOutput     = document.getElementById('log-output');
  var logPlaceholder= document.getElementById('log-placeholder');
  var logFilter     = document.getElementById('log-filter');
  var filterMatch   = document.getElementById('filter-match');
  var chkAutoScroll = document.getElementById('chk-autoscroll');
  var btnClear      = document.getElementById('btn-clear');
  var btnDownload   = document.getElementById('btn-download');
  var btnOrbcat     = document.getElementById('btn-orbcat');
  var btnRestart    = document.getElementById('btn-restart');
  var connInfo      = document.getElementById('conn-info');

  var autoScroll = true;
  var orbcatRunning = false;
  var isFilterMode = false;
  var filterPredicate = null;
  var loadedStartIndex = 0;
  var pendingLoadMore = false;
  var filterTotalMatches = 0;

  function compileFilter(raw) {
    var toks = [], i = 0;
    while (i < raw.length) {
      while (i < raw.length && raw[i] === ' ') i++;
      if (i >= raw.length) break;
      var ch = raw[i];
      if (ch === '(' || ch === ')') { toks.push(ch); i++; continue; }
      if (ch === '&' && raw[i+1] === '&') { toks.push('AND'); i += 2; continue; }
      if (ch === '|' && raw[i+1] === '|') { toks.push('OR'); i += 2; continue; }
      if (ch === '!') { toks.push('NOT'); i++; continue; }
      if (ch === '"') { var j = i+1; while (j < raw.length && raw[j] !== '"') j++; toks.push({t:raw.substring(i+1,j).toLowerCase()}); i = j+1; continue; }
      var w = '';
      while (i < raw.length && ' ()!'.indexOf(raw[i]) === -1 && !(raw[i]==='&'&&raw[i+1]==='&') && !(raw[i]==='|'&&raw[i+1]==='|')) {
        if (raw[i] === '\\\\' && i+1 < raw.length) { w += raw[i+1]; i += 2; } else { w += raw[i]; i++; }
      }
      var wl = w.toLowerCase();
      if (wl === 'and') toks.push('AND'); else if (wl === 'or') toks.push('OR'); else if (wl === 'not') toks.push('NOT'); else if (wl) toks.push({t:wl});
    }
    var pos = 0;
    function peek() { return toks[pos]; }
    function next() { return toks[pos++]; }
    function isTS(tok) { return tok && (typeof tok === 'object' || tok === 'NOT' || tok === '('); }
    function pOr() {
      var left = pAnd();
      while (peek() === 'OR') { next(); left = (function(a,b){return function(s){return a(s)||b(s)};})(left, pAnd()); }
      return left;
    }
    function pAnd() {
      var left = pNot();
      while (peek() === 'AND' || isTS(peek())) { if (peek() === 'AND') next(); left = (function(a,b){return function(s){return a(s)&&b(s)};})(left, pNot()); }
      return left;
    }
    function pNot() {
      if (peek() === 'NOT') { next(); return (function(c){return function(s){return !c(s)};})(pNot()); }
      return pPri();
    }
    function pPri() {
      if (peek() === '(') { next(); var e = pOr(); if (peek() === ')') next(); return e; }
      var tok = next();
      if (tok && typeof tok === 'object') return (function(t){return function(s){return s.indexOf(t)!==-1};})(tok.t);
      return function(){return true;};
    }
    if (toks.length === 0) return function(){return true;};
    return pOr();
  }

  function esc(t){
    return t.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
  }

  function ansiToHtml(text){
    var result='', open=false;
    var re = new RegExp(ANSI_REGEX.source, 'g');
    var last=0, m;
    while((m=re.exec(text))!==null){
      result+=esc(text.substring(last,m.index));
      last=re.lastIndex;
      var codes=m[1]?m[1].split(';').map(Number):[0];
      for(var i=0;i<codes.length;i++){
        var c=codes[i];
        if(c===0){ if(open){result+='</span>';open=false;} }
        else if(ANSI_MAP[c]){ if(open) result+='</span>'; result+='<span class="'+ANSI_MAP[c]+'">'; open=true; }
      }
    }
    result+=esc(text.substring(last));
    if(open) result+='</span>';
    return result;
  }

  function stripAnsi(text){ return text.replace(new RegExp(ANSI_REGEX.source, 'g'), ''); }

  function createLineEl(rawText){
    var el=document.createElement('div');
    el.className='log-line';
    el.innerHTML=ansiToHtml(rawText);
    return el;
  }

  function appendLogLine(rawText){
    logPlaceholder.style.display='none';
    logOutput.appendChild(createLineEl(rawText));
    trimDom();
    if(autoScroll) logOutput.scrollTop=logOutput.scrollHeight;
  }

  function renderLines(lines){
    logPlaceholder.style.display='none';
    var frag=document.createDocumentFragment();
    for(var i=0;i<lines.length;i++) frag.appendChild(createLineEl(lines[i]));
    logOutput.appendChild(frag);
    trimDom();
    if(autoScroll) logOutput.scrollTop=logOutput.scrollHeight;
  }

  function prependLines(lines){
    if(!lines.length) return;
    var scrollH=logOutput.scrollHeight;
    var frag=document.createDocumentFragment();
    for(var i=0;i<lines.length;i++) frag.appendChild(createLineEl(lines[i]));
    var first=logOutput.querySelector('.log-line');
    if(first) logOutput.insertBefore(frag,first);
    else logOutput.appendChild(frag);
    logOutput.scrollTop+=logOutput.scrollHeight-scrollH;
  }

  function clearDisplay(){
    logOutput.querySelectorAll('.log-line').forEach(function(el){el.remove();});
    updatePlaceholder();
  }

  function trimDom(){
    var all=logOutput.querySelectorAll('.log-line');
    var excess=all.length-MAX_DOM_LINES;
    for(var i=0;i<excess;i++) all[i].remove();
  }

  function clearLogs(){
    clearDisplay();
    loadedStartIndex=0;
    isFilterMode=false;
    filterText='';
    logFilter.value='';
    filterMatch.textContent='';
    vscodeApi.postMessage({command:'clearLogs'});
  }

  function updatePlaceholder(){
    var hasLines=logOutput.querySelector('.log-line')!==null;
    if(hasLines){ logPlaceholder.style.display='none'; return; }
    logPlaceholder.style.display='flex';
    logPlaceholder.textContent=orbcatRunning?'Waiting for log data\\u2026':'Click \\u25B6 to start SWO log streaming';
  }

  function updateOrbcatBtn(){
    btnOrbcat.innerHTML=orbcatRunning?'\\u25A0':'\\u25B6';
    btnOrbcat.title=orbcatRunning?'Stop orbcat':'Start orbcat';
  }

  var filterTimer=null;
  logFilter.addEventListener('input',function(){
    clearTimeout(filterTimer);
    var raw=logFilter.value.trim();
    filterTimer=setTimeout(function(){
      if(raw){
        filterPredicate=compileFilter(raw);
        isFilterMode=true;
        vscodeApi.postMessage({command:'filter',text:raw});
      } else {
        isFilterMode=false;
        filterPredicate=null;
        filterTotalMatches=0;
        filterMatch.textContent='';
        vscodeApi.postMessage({command:'resetView'});
      }
    },300);
  });

  logOutput.addEventListener('scroll',function(){
    if(!isFilterMode && !pendingLoadMore && loadedStartIndex>0 && logOutput.scrollTop<50){
      pendingLoadMore=true;
      vscodeApi.postMessage({command:'loadMore',beforeIndex:loadedStartIndex});
    }
  });

  chkAutoScroll.addEventListener('change',function(){
    autoScroll=chkAutoScroll.checked;
    if(autoScroll) logOutput.scrollTop=logOutput.scrollHeight;
  });

  btnOrbcat.addEventListener('click',function(){ vscodeApi.postMessage({command:'toggleOrbcat'}); });
  btnRestart.addEventListener('click',function(){ vscodeApi.postMessage({command:'restartOrbcat'}); });
  btnClear.addEventListener('click', clearLogs);
  btnDownload.addEventListener('click', function(){ vscodeApi.postMessage({command:'downloadLogs'}); });

  var messageHandlers = {
    init: function(msg) {
      orbcatRunning=!!msg.orbcatRunning;
      updateOrbcatBtn();
      updatePlaceholder();
      if (msg.connection && msg.connection.swoPort) {
        connInfo.textContent = 'localhost:' + msg.connection.swoPort;
      }
    },
    initLines: function(msg) {
      clearDisplay();
      isFilterMode=false;
      filterMatch.textContent='';
      loadedStartIndex=msg.startIndex||0;
      if(msg.lines && msg.lines.length>0) renderLines(msg.lines);
      updatePlaceholder();
    },
    filterResults: function(msg) {
      clearDisplay();
      filterTotalMatches=msg.totalMatches||0;
      if(msg.lines && msg.lines.length>0) renderLines(msg.lines);
      filterMatch.textContent=filterTotalMatches+' matches';
      updatePlaceholder();
    },
    moreLines: function(msg) {
      pendingLoadMore=false;
      loadedStartIndex=msg.startIndex||0;
      if(msg.lines && msg.lines.length>0) prependLines(msg.lines);
    },
    stateUpdate: function(msg) {
      orbcatRunning=!!msg.orbcatRunning;
      updateOrbcatBtn();
      updatePlaceholder();
    },
    connectionUpdate: function(msg) {
      if (msg.connection && msg.connection.swoPort) {
        connInfo.textContent = 'localhost:' + msg.connection.swoPort;
      } else {
        connInfo.textContent = '';
      }
    },
    binaryCheck: function(msg) {
      var w = document.getElementById('binary-warning');
      if (msg.exists) { w.style.display = 'none'; }
      else { w.textContent = msg.resolved + ' not found'; w.style.display = 'block'; }
    },
    logLine: function(msg) {
      if(isFilterMode && filterPredicate){
        var plain=stripAnsi(msg.text).toLowerCase();
        if(filterPredicate(plain)){
          appendLogLine(msg.text);
          filterTotalMatches++;
          filterMatch.textContent=filterTotalMatches+' matches';
        }
      } else {
        appendLogLine(msg.text);
      }
    }
  };

  window.addEventListener('message',function(event){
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
