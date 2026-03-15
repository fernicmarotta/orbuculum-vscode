import * as vscode from 'vscode';
import * as path from 'path';
import { ChildProcess, spawn } from 'child_process';
import { createInterface, Interface as ReadlineInterface } from 'readline';

export interface FtraceStartOptions {
    swoPort: number;
    telnetPort: number;
    elfPath: string;
}

export class FtraceService implements vscode.Disposable {
    private _process: ChildProcess | null = null;
    private _readline: ReadlineInterface | null = null;
    private _outputChannel: vscode.OutputChannel;
    private _lineCallbacks: ((line: string) => void)[] = [];
    private _stateCallbacks: ((running: boolean) => void)[] = [];
    private _errorCallbacks: ((error: string) => void)[] = [];

    constructor() {
        this._outputChannel = vscode.window.createOutputChannel('Orbuculum Timeline');
    }

    public async start(opts: FtraceStartOptions): Promise<boolean> {
        if (this._process) return true;

        const config = vscode.workspace.getConfiguration('orbuculum');
        const rtosType = config.get<string>('orbtop.rtosType', 'rtx5');
        const frequency = String(config.get<number>('orbtop.frequency', 480000000));

        const args = [
            '-s', `localhost:${opts.swoPort}`,
            '-p', 'ITM',
            '-e', opts.elfPath,
            '-T', rtosType,
            '-W', String(opts.telnetPort),
            '-F', frequency,
            '-K', '-',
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

    public onLine(callback: (line: string) => void): vscode.Disposable {
        this._lineCallbacks.push(callback);
        return {
            dispose: () => {
                const idx = this._lineCallbacks.indexOf(callback);
                if (idx >= 0) this._lineCallbacks.splice(idx, 1);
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
        this._lineCallbacks = [];
        this._stateCallbacks = [];
        this._errorCallbacks = [];
    }

    private _spawn(args: string[]): Promise<void> {
        return new Promise<void>((resolve, reject) => {
            const config = vscode.workspace.getConfiguration('orbuculum');
            const toolsPath = config.get<string>('toolsPath', '');
            let executable = config.get<string>('orbtopPath', 'orbtop-rtos')!;
            if (toolsPath && !path.isAbsolute(executable)) {
                executable = path.join(toolsPath, executable);
            }

            console.log(`FtraceService: spawning ${executable} ${args.join(' ')}`);
            this._outputChannel.appendLine(`[ftrace] Starting: ${executable} ${args.join(' ')}`);

            let proc: ChildProcess;
            try {
                proc = spawn(executable, args, {
                    stdio: ['ignore', 'pipe', 'pipe']
                });
            } catch (err) {
                return reject(new Error(
                    `Failed to spawn orbtop-rtos for ftrace. Is it installed? (${err})`
                ));
            }

            this._process = proc;

            if (proc.stdout) {
                this._readline = createInterface({ input: proc.stdout });
                this._readline.on('line', (line) => {
                    for (const cb of this._lineCallbacks) {
                        try { cb(line); } catch {}
                    }
                });
            }

            proc.stderr?.on('data', (chunk: Buffer) => {
                this._outputChannel.appendLine(chunk.toString().trimEnd());
            });

            proc.on('error', (err) => {
                this._process = null;
                this._readline = null;
                const msg = err.message.includes('ENOENT')
                    ? 'orbtop-rtos not found in PATH.'
                    : `ftrace error: ${err.message}`;
                this._notifyError(msg);
                this._notifyStateChange(false);
                reject(new Error(msg));
            });

            proc.on('exit', (code, signal) => {
                const reason = signal ? `signal ${signal}` : `code ${code}`;
                this._outputChannel.appendLine(`[ftrace] Exited (${reason})`);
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
