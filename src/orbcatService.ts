import * as vscode from 'vscode';
import * as path from 'path';
import { ChildProcess, spawn } from 'child_process';
import { createInterface, Interface as ReadlineInterface } from 'readline';

export class OrbcatService implements vscode.Disposable {
    private _process: ChildProcess | null = null;
    private _readline: ReadlineInterface | null = null;
    private _outputChannel: vscode.OutputChannel;
    private _lineCallbacks: ((line: string) => void)[] = [];
    private _errorCallbacks: ((error: string) => void)[] = [];
    private _stateCallbacks: ((running: boolean) => void)[] = [];
    private _disposed = false;

    constructor() {
        this._outputChannel = vscode.window.createOutputChannel('Orbuculum Logs');
    }

    public async start(swoPort: number): Promise<boolean> {
        if (this._process) {
            return true;
        }

        const config = vscode.workspace.getConfiguration('orbuculum');
        const channels = config.get<string>('orbcat.channels', '0,%c');
        const timestamp = config.get<string>('orbcat.timestamp', 'a');
        const extraArgs = config.get<string>('orbcat.extraArgs', '');

        const args = this._buildArgs(swoPort, channels, timestamp, extraArgs);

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
                if (idx >= 0) { this._lineCallbacks.splice(idx, 1); }
            }
        };
    }

    public onError(callback: (error: string) => void): vscode.Disposable {
        this._errorCallbacks.push(callback);
        return {
            dispose: () => {
                const idx = this._errorCallbacks.indexOf(callback);
                if (idx >= 0) { this._errorCallbacks.splice(idx, 1); }
            }
        };
    }

    public onStateChange(callback: (running: boolean) => void): vscode.Disposable {
        this._stateCallbacks.push(callback);
        return {
            dispose: () => {
                const idx = this._stateCallbacks.indexOf(callback);
                if (idx >= 0) { this._stateCallbacks.splice(idx, 1); }
            }
        };
    }

    public dispose(): void {
        this._disposed = true;
        this._killProcess();
        this._outputChannel.dispose();
        this._lineCallbacks = [];
        this._errorCallbacks = [];
        this._stateCallbacks = [];
    }

    private _buildArgs(port: number, channels: string, timestamp: string, extraArgs = ''): string[] {
        const args: string[] = [
            '-s', `localhost:${port}`,
            '-E'
        ];

        const channelList = channels.split(';').map(c => c.trim()).filter(Boolean);
        for (const ch of channelList) {
            args.push('-c', ch);
        }

        if (timestamp) {
            args.push('-T', timestamp);
        }

        const extra = extraArgs.trim().split(/\s+/).filter(Boolean);
        for (const a of extra) {
            args.push(a);
        }

        return args;
    }

    private _spawn(args: string[]): Promise<void> {
        return new Promise<void>((resolve, reject) => {
            const config = vscode.workspace.getConfiguration('orbuculum');
            const toolsPath = config.get<string>('toolsPath', '');
            let executable = config.get<string>('orbcatPath', 'orbcat')!;
            if (toolsPath && !path.isAbsolute(executable)) {
                executable = path.join(toolsPath, executable);
            }

            console.log(`OrbcatService: spawning ${executable} ${args.join(' ')}`);
            this._outputChannel.appendLine(`[orbcat] Starting: ${executable} ${args.join(' ')}`);

            let proc: ChildProcess;
            try {
                proc = spawn(executable, args, {
                    stdio: ['ignore', 'pipe', 'pipe']
                });
            } catch (err) {
                return reject(new Error(
                    `Failed to spawn orbcat. Is it installed and in PATH? (${err})`
                ));
            }

            this._process = proc;

            if (proc.stdout) {
                this._readline = createInterface({ input: proc.stdout });
                this._readline.on('line', (line) => {
                    this._onLine(line);
                });
            }

            let stderrBuf = '';
            proc.stderr?.on('data', (chunk: Buffer) => {
                stderrBuf += chunk.toString();
            });

            proc.on('error', (err) => {
                this._process = null;
                this._readline = null;
                const msg = err.message.includes('ENOENT')
                    ? 'orbcat not found in PATH. Please install Orbuculum tools.'
                    : `orbcat error: ${err.message}`;
                this._outputChannel.appendLine(`[orbcat] ERROR: ${msg}`);
                this._notifyError(msg);
                this._notifyStateChange(false);
                reject(new Error(msg));
            });

            proc.on('exit', (code, signal) => {
                const reason = signal ? `signal ${signal}` : `code ${code}`;
                console.log(`OrbcatService: orbcat exited (${reason})`);
                this._outputChannel.appendLine(`[orbcat] Exited (${reason})`);

                if (code !== 0 && code !== null && stderrBuf.trim()) {
                    this._notifyError(`orbcat exited with ${reason}: ${stderrBuf.trim()}`);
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

    private _onLine(rawLine: string): void {
        const cleanLine = rawLine.replace(/\uFFFD/g, '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1A\x7F-\x9F]/g, '');
        this._outputChannel.appendLine(cleanLine.replace(/\x1B\[[0-9;]*[A-Za-z]/g, ''));

        for (const cb of this._lineCallbacks) {
            try {
                cb(cleanLine);
            } catch (err) {
                console.error('OrbcatService: error in line callback', err);
            }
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
