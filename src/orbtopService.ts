import * as vscode from 'vscode';
import * as path from 'path';
import { ChildProcess, spawn } from 'child_process';
import { createInterface, Interface as ReadlineInterface } from 'readline';

const ORBTOP_ERROR_PATTERNS = [
    { pattern: /RTOS initialization failed/i, msg: 'RTOS init failed — ELF mismatch' },
    { pattern: /osRtxInfo symbol not found/i, msg: 'osRtxInfo not found in ELF' },
    { pattern: /Failed to initialize ([\w]+)/i, msg: (m: RegExpMatchArray) => `Failed to init ${m[1]} RTOS` },
    { pattern: /Target Connected Mismatch/i, msg: 'Target/ELF mismatch — wrong firmware?' },
    { pattern: /Elf file or symbols.*not found/i, msg: 'ELF file or symbols not found' },
    { pattern: /Unknown RTOS type/i, msg: 'Unknown RTOS type' },
    { pattern: /RTOS reinitialization failed/i, msg: 'RTOS reconnection failed after 10 attempts' },
    { pattern: /No connection/i, msg: 'No connection to target' },
];

export interface OrbtopStartOptions {
    swoPort: number;
    telnetPort: number;
    elfPath: string;
    udpPort: number;
}

export class OrbtopService implements vscode.Disposable {
    private _process: ChildProcess | null = null;
    private _readline: ReadlineInterface | null = null;
    private _outputChannel: vscode.OutputChannel;
    private _stateCallbacks: ((running: boolean) => void)[] = [];
    private _errorCallbacks: ((error: string) => void)[] = [];
    private _stderrLines: string[] = [];

    constructor() {
        this._outputChannel = vscode.window.createOutputChannel('Orbuculum CPU Stats');
    }

    public async start(opts: OrbtopStartOptions): Promise<boolean> {
        if (this._process) return true;

        const config = vscode.workspace.getConfiguration('orbuculum');
        const rtosType = config.get<string>('orbtop.rtosType', 'rtx5');
        const frequency = String(config.get<number>('orbtop.frequency', 480000000));
        const interval = String(config.get<number>('orbtop.interval', 1000));
        const includeExceptions = config.get<boolean>('orbtop.includeExceptions', false);

        const args = [
            '-s', `localhost:${opts.swoPort}`,
            '-p', 'ITM',
            '-e', opts.elfPath,
            '-T', rtosType,
            '-W', String(opts.telnetPort),
            '-F', frequency,
            '-I', interval,
            '-j', `udp:${opts.udpPort}`,
        ];

        if (includeExceptions) {
            args.push('-E');
        }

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

            console.log(`OrbtopService: spawning ${executable} ${args.join(' ')}`);
            this._outputChannel.appendLine(`[orbtop-rtos] Starting: ${executable} ${args.join(' ')}`);
            this._stderrLines = [];

            let proc: ChildProcess;
            try {
                proc = spawn(executable, args, {
                    stdio: ['ignore', 'pipe', 'pipe']
                });
            } catch (err) {
                return reject(new Error(
                    `Failed to spawn orbtop-rtos. Is it installed and in PATH? (${err})`
                ));
            }

            this._process = proc;

            if (proc.stdout) {
                this._readline = createInterface({ input: proc.stdout });
                this._readline.on('line', (line) => {
                    this._outputChannel.appendLine(line);
                });
            }

            proc.stderr?.on('data', (chunk: Buffer) => {
                const lines = chunk.toString().split('\n').filter(Boolean);
                this._stderrLines.push(...lines);
            });

            proc.on('error', (err) => {
                this._process = null;
                this._readline = null;
                const msg = err.message.includes('ENOENT')
                    ? 'orbtop-rtos not found in PATH. Please install Orbuculum tools.'
                    : `orbtop-rtos error: ${err.message}`;
                this._outputChannel.appendLine(`[orbtop-rtos] ERROR: ${msg}`);
                this._notifyError(msg);
                this._notifyStateChange(false);
                reject(new Error(msg));
            });

            proc.on('exit', (code, signal) => {
                const reason = signal ? `signal ${signal}` : `code ${code}`;
                this._outputChannel.appendLine(`[orbtop-rtos] Exited (${reason})`);

                if (code !== 0 && code !== null) {
                    const errorMsg = this._extractError() || `Process exited with ${reason}`;
                    this._notifyError(errorMsg);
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

    private _extractError(): string | null {
        for (let i = this._stderrLines.length - 1; i >= 0; i--) {
            for (const { pattern, msg } of ORBTOP_ERROR_PATTERNS) {
                const m = this._stderrLines[i].match(pattern);
                if (m) return typeof msg === 'function' ? msg(m) : msg;
            }
        }
        return null;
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
