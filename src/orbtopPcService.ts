import * as vscode from 'vscode';
import * as path from 'path';
import { ChildProcess, spawn } from 'child_process';
import { createInterface, Interface as ReadlineInterface } from 'readline';

export interface OrbtopPcStartOptions {
    swoPort: number;
    elfPath: string;
}

export interface OrbtopPcData {
    timestamp: number;
    elements: number;
    interval: number;
    stats: { overflow: number; itmsync: number; error: number };
    toptable: { count: number; filename: string; function: string }[];
}

export class OrbtopPcService implements vscode.Disposable {
    private _process: ChildProcess | null = null;
    private _readline: ReadlineInterface | null = null;
    private _outputChannel: vscode.OutputChannel;
    private _dataCallbacks: ((data: OrbtopPcData) => void)[] = [];
    private _stateCallbacks: ((running: boolean) => void)[] = [];
    private _errorCallbacks: ((error: string) => void)[] = [];
    private _jsonBuf = '';
    private _braceDepth = 0;

    constructor() {
        this._outputChannel = vscode.window.createOutputChannel('Orbuculum PC Sampling');
    }

    public async start(opts: OrbtopPcStartOptions): Promise<boolean> {
        if (this._process) return true;

        const config = vscode.workspace.getConfiguration('orbuculum');
        const interval = String(config.get<number>('orbtop.interval', 1000));

        const args = [
            '-j', '-',
            '-s', `localhost:${opts.swoPort}`,
            '-p', 'ITM',
            '-e', opts.elfPath,
            '-M',
            '-I', interval,
        ];

        try {
            await this._spawn(args);
            return true;
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this._notifyError(msg);
            return false;
        }
    }

    public stop(): void {
        this._killProcess();
    }

    public isRunning(): boolean {
        return this._process !== null && !this._process.killed;
    }

    public onData(callback: (data: OrbtopPcData) => void): vscode.Disposable {
        this._dataCallbacks.push(callback);
        return {
            dispose: () => {
                const idx = this._dataCallbacks.indexOf(callback);
                if (idx >= 0) this._dataCallbacks.splice(idx, 1);
            }
        };
    }

    public onStateChange(callback: (running: boolean) => void): vscode.Disposable {
        this._stateCallbacks.push(callback);
        return {
            dispose: () => {
                const idx = this._stateCallbacks.indexOf(callback);
                if (idx >= 0) this._stateCallbacks.splice(idx, 1);
            }
        };
    }

    public onError(callback: (error: string) => void): vscode.Disposable {
        this._errorCallbacks.push(callback);
        return {
            dispose: () => {
                const idx = this._errorCallbacks.indexOf(callback);
                if (idx >= 0) this._errorCallbacks.splice(idx, 1);
            }
        };
    }

    public dispose(): void {
        this._killProcess();
        this._outputChannel.dispose();
        this._dataCallbacks = [];
        this._stateCallbacks = [];
        this._errorCallbacks = [];
    }

    private _spawn(args: string[]): Promise<void> {
        return new Promise<void>((resolve, reject) => {
            const config = vscode.workspace.getConfiguration('orbuculum');
            const toolsPath = config.get<string>('toolsPath', '');
            let executable = config.get<string>('orbtopPcPath', 'orbtop')!;
            if (toolsPath && !path.isAbsolute(executable)) {
                executable = path.join(toolsPath, executable);
            }

            this._outputChannel.appendLine(`[orbtop] Starting: ${executable} ${args.join(' ')}`);
            this._jsonBuf = '';
            this._braceDepth = 0;

            let proc: ChildProcess;
            try {
                proc = spawn(executable, args, {
                    stdio: ['ignore', 'pipe', 'pipe']
                });
            } catch (err) {
                return reject(new Error(
                    `Failed to spawn orbtop. Is it installed and in PATH? (${err})`
                ));
            }

            this._process = proc;

            if (proc.stdout) {
                this._readline = createInterface({ input: proc.stdout });
                this._readline.on('line', (line) => this._onLine(line));
            }

            proc.stderr?.on('data', (chunk: Buffer) => {
                const text = chunk.toString().trim();
                if (text) this._outputChannel.appendLine(`[orbtop stderr] ${text}`);
            });

            proc.on('error', (err) => {
                this._process = null;
                this._readline = null;
                const msg = err.message.includes('ENOENT')
                    ? 'orbtop not found in PATH. Please install Orbuculum tools.'
                    : `orbtop error: ${err.message}`;
                this._outputChannel.appendLine(`[orbtop] ERROR: ${msg}`);
                this._notifyError(msg);
                this._notifyStateChange(false);
                reject(new Error(msg));
            });

            proc.on('exit', (code, signal) => {
                const reason = signal ? `signal ${signal}` : `code ${code}`;
                this._outputChannel.appendLine(`[orbtop] Exited (${reason})`);

                if (code !== 0 && code !== null) {
                    this._notifyError(`orbtop exited with ${reason}`);
                }

                this._process = null;
                this._readline = null;
                this._notifyStateChange(false);
            });

            const earlyExitTimer = setTimeout(() => {
                if (this._process && !this._process.killed) {
                    this._notifyStateChange(true);
                    resolve();
                }
            }, 300);

            proc.on('exit', () => clearTimeout(earlyExitTimer));
            proc.on('error', () => clearTimeout(earlyExitTimer));
        });
    }

    private _onLine(line: string): void {
        for (let i = 0; i < line.length; i++) {
            const ch = line[i];
            if (ch === '{') {
                this._braceDepth++;
            }
            if (this._braceDepth > 0) {
                this._jsonBuf += ch;
            }
            if (ch === '}') {
                this._braceDepth--;
                if (this._braceDepth === 0 && this._jsonBuf) {
                    this._tryParse(this._jsonBuf);
                    this._jsonBuf = '';
                }
            }
        }
    }

    private _tryParse(raw: string): void {
        try {
            const obj = JSON.parse(raw) as OrbtopPcData;
            for (const cb of this._dataCallbacks) {
                try { cb(obj); } catch {}
            }
        } catch {
            this._outputChannel.appendLine(`[orbtop] Failed to parse JSON: ${raw.substring(0, 200)}`);
        }
    }

    private _killProcess(): void {
        try { this._readline?.close(); } catch {}
        this._readline = null;

        if (this._process) {
            const proc = this._process;
            this._process = null;
            try { proc.kill('SIGKILL'); } catch {}
            this._notifyStateChange(false);
        }
    }

    private _notifyError(message: string): void {
        for (const cb of this._errorCallbacks) {
            try { cb(message); } catch {}
        }
    }

    private _notifyStateChange(running: boolean): void {
        for (const cb of this._stateCallbacks) {
            try { cb(running); } catch {}
        }
    }
}
