import * as vscode from 'vscode';
import * as dgram from 'dgram';

export interface OrbtopThreadsData {
    threads: Array<{
        tcb: string;
        name: string;
        func: string;
        prio: number;
        time_ms: number;
        cpu: number;
        max: number;
        switches: number;
    }>;
    interval_ms: number;
    cpu_usage: number;
    cpu_max: number;
    cpu_freq: number;
    overflow: boolean;
}

export interface OrbtopExceptionsData {
    exceptions: Array<{
        num: number;
        name: string;
        count: number;
        maxd: number;
        total: number;
        pct: number;
        ave: number;
        min: number;
        max: number;
        maxwall: number;
    }>;
}

export class UdpListener implements vscode.Disposable {
    private _socket: dgram.Socket | null = null;
    private _threadCallbacks: ((data: OrbtopThreadsData) => void)[] = [];
    private _exceptionCallbacks: ((data: OrbtopExceptionsData) => void)[] = [];

    public start(port: number): void {
        this.stop();

        this._socket = dgram.createSocket('udp4');

        this._socket.on('message', (msg) => {
            try {
                const json = JSON.parse(msg.toString());
                if ('threads' in json) {
                    for (const cb of this._threadCallbacks) {
                        try { cb(json as OrbtopThreadsData); } catch {}
                    }
                } else if ('exceptions' in json) {
                    for (const cb of this._exceptionCallbacks) {
                        try { cb(json as OrbtopExceptionsData); } catch {}
                    }
                }
            } catch {}
        });

        this._socket.on('error', (err) => {
            console.error('[Orbuculum] UDP listener error:', err);
        });

        this._socket.bind(port, 'localhost');
        console.log(`[Orbuculum] UDP listener started on port ${port}`);
    }

    public stop(): void {
        if (this._socket) {
            try { this._socket.close(); } catch {}
            this._socket = null;
        }
    }

    public onThreads(callback: (data: OrbtopThreadsData) => void): vscode.Disposable {
        this._threadCallbacks.push(callback);
        return {
            dispose: () => {
                const idx = this._threadCallbacks.indexOf(callback);
                if (idx >= 0) this._threadCallbacks.splice(idx, 1);
            }
        };
    }

    public onExceptions(callback: (data: OrbtopExceptionsData) => void): vscode.Disposable {
        this._exceptionCallbacks.push(callback);
        return {
            dispose: () => {
                const idx = this._exceptionCallbacks.indexOf(callback);
                if (idx >= 0) this._exceptionCallbacks.splice(idx, 1);
            }
        };
    }

    public dispose(): void {
        this.stop();
        this._threadCallbacks = [];
        this._exceptionCallbacks = [];
    }
}
