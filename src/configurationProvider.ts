import * as vscode from 'vscode';
import { getFreePorts } from './portAllocator';

export interface DiscoveredPorts {
    swo?: number;
    udp: number;
    telnet?: number;
    executable?: string;
}

export type OnDebugAdapterInitializedCallback = (
    session: vscode.DebugSession,
    ports: DiscoveredPorts,
) => void;

const LOG_PREFIX = '[Orbuculum]';

export class OrbculumConfigurationProvider implements vscode.DebugConfigurationProvider {
    private _outputChannel: vscode.OutputChannel;

    constructor(outputChannel: vscode.OutputChannel) {
        this._outputChannel = outputChannel;
    }

    async resolveDebugConfigurationWithSubstitutedVariables(
        folder: vscode.WorkspaceFolder | undefined,
        config: vscode.DebugConfiguration,
        _token?: vscode.CancellationToken,
    ): Promise<vscode.DebugConfiguration | undefined> {
        if (config.type?.toLowerCase() !== 'cortex-debug') {
            return config;
        }

        const manualSwo = vscode.workspace.getConfiguration('orbuculum').get<number>('swoPort', 0);

        let swoPort: number;
        if (manualSwo > 0) {
            swoPort = manualSwo;
            this._log(`Using manual SWO port: ${swoPort}`);
        } else {
            const [allocated] = await getFreePorts(1);
            swoPort = allocated;
            this._log(`Allocated SWO port: ${swoPort}`);

            if (folder) {
                const preconfigPath = vscode.Uri.joinPath(folder.uri, '.vscode', 'orbuculum_preconfig.cfg');
                await vscode.workspace.fs.writeFile(preconfigPath, Buffer.from(`set SWO_TRACE_PORT ${swoPort}\n`));
                this._log(`Wrote preconfig: ${preconfigPath.fsPath}`);

                if (!config.configFiles) {
                    config.configFiles = [];
                }
                config.configFiles.unshift(preconfigPath.fsPath);
            }
        }

        const cfg = vscode.workspace.getConfiguration('orbuculum');
        if (cfg.get<boolean>('autoStart.pcSampling', false)) {
            const rate = cfg.get<number>('pcSampling.rate', 1);
            if (!config.postLaunchCommands) {
                config.postLaunchCommands = [];
            }
            config.postLaunchCommands.push(`monitor pc_sampling_config ${rate}`);
            this._log(`Injected postLaunchCommand: monitor pc_sampling_config ${rate}`);
        }

        config._orbuculum = { swoPort };
        return config;
    }

    private _log(message: string): void {
        const line = `${LOG_PREFIX} ${message}`;
        console.log(line);
        this._outputChannel.appendLine(line);
    }
}

export class OrbculumDebugAdapterTracker implements vscode.DebugAdapterTracker {
    private _discoveredPorts: DiscoveredPorts;
    private _onInitialized?: OnDebugAdapterInitializedCallback;
    private _session: vscode.DebugSession;
    private _outputChannel: vscode.OutputChannel;
    private _initialized = false;
    private _callbackFired = false;

    constructor(
        session: vscode.DebugSession,
        udpPort: number,
        outputChannel: vscode.OutputChannel,
        onInitialized?: OnDebugAdapterInitializedCallback,
    ) {
        this._session = session;
        this._discoveredPorts = { udp: udpPort };
        this._outputChannel = outputChannel;
        this._onInitialized = onInitialized;

        const configSwo = (session.configuration as any)?._orbuculum?.swoPort;
        if (configSwo > 0) {
            this._discoveredPorts.swo = configSwo;
            this._log(`SWO port from config provider: ${configSwo}`);
        } else {
            const manualSwo = vscode.workspace.getConfiguration('orbuculum').get<number>('swoPort', 0);
            if (manualSwo > 0) {
                this._discoveredPorts.swo = manualSwo;
                this._log(`Using manual SWO port: ${manualSwo}`);
            }
        }
    }

    onWillReceiveMessage(message: any): void {
        if (message.type === 'request' && message.command === 'launch') {
            const args = message.arguments;
            if (args?.executable) {
                this._discoveredPorts.executable = args.executable;
            }
        }
    }

    onDidSendMessage(message: any): void {
        if (message.type === 'event' && message.event === 'output') {
            const text: string = message.body?.output ?? '';

            if (!this._discoveredPorts.swo) {
                const traceMatch = text.match(/Listening on port\s+(\d+)\s+for\s+tpiu/i)
                    || text.match(/accepting\s+'tpiu_swo_trace'\s+connection.*?tcp\/(\d+)/i)
                    || text.match(/starting trace server.*?on\s+(\d+)/i);
                if (traceMatch) {
                    this._discoveredPorts.swo = parseInt(traceMatch[1], 10);
                    this._log(`Discovered SWO trace port: ${this._discoveredPorts.swo}`);
                    this._tryFireCallback();
                }
            }

            if (text.toLowerCase().includes('launching gdb')) {
                const telnetMatch = text.match(/telnet_port\s+(\d+)/);
                if (telnetMatch) {
                    this._discoveredPorts.telnet = parseInt(telnetMatch[1], 10);
                    this._log(`Discovered telnet port: ${this._discoveredPorts.telnet}`);
                }
            }
        }

        if (message.type === 'event' && message.event === 'initialized') {
            this._initialized = true;
            this._log(`Session initialized — SWO=${this._discoveredPorts.swo ?? 'pending'} UDP=${this._discoveredPorts.udp} telnet=${this._discoveredPorts.telnet ?? 'N/A'} exe=${this._discoveredPorts.executable ?? 'N/A'}`);
            this._tryFireCallback();
        }
    }

    private _tryFireCallback(): void {
        if (this._callbackFired || !this._initialized || !this._discoveredPorts.swo) {
            return;
        }
        this._callbackFired = true;
        const p = this._discoveredPorts;
        this._log(`Ready — SWO=${p.swo} UDP=${p.udp} telnet=${p.telnet ?? 'N/A'} exe=${p.executable ?? 'N/A'}`);
        this._onInitialized?.(this._session, this._discoveredPorts);
    }

    private _log(message: string): void {
        const line = `${LOG_PREFIX} ${message}`;
        console.log(line);
        this._outputChannel.appendLine(line);
    }
}

export class OrbculumDebugAdapterTrackerFactory implements vscode.DebugAdapterTrackerFactory {
    private _outputChannel: vscode.OutputChannel;
    private _onInitialized?: OnDebugAdapterInitializedCallback;

    constructor(outputChannel: vscode.OutputChannel, onInitialized?: OnDebugAdapterInitializedCallback) {
        this._outputChannel = outputChannel;
        this._onInitialized = onInitialized;
    }

    async createDebugAdapterTracker(session: vscode.DebugSession): Promise<vscode.DebugAdapterTracker | undefined> {
        if (session.type.toLowerCase() !== 'cortex-debug') {
            return undefined;
        }

        try {
            const [udpPort] = await getFreePorts(1);
            this._log(`Allocated UDP port: ${udpPort}`);
            return new OrbculumDebugAdapterTracker(
                session,
                udpPort,
                this._outputChannel,
                this._onInitialized,
            );
        } catch (err) {
            this._log(`Failed to allocate UDP port: ${err}`);
            return undefined;
        }
    }

    public getOutputChannel(): vscode.OutputChannel {
        return this._outputChannel;
    }

    public dispose(): void {
        this._outputChannel.dispose();
    }

    private _log(message: string): void {
        const line = `${LOG_PREFIX} ${message}`;
        console.log(line);
        this._outputChannel.appendLine(line);
    }
}
