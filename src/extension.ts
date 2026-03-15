import * as vscode from 'vscode';
import {
    OrbculumConfigurationProvider,
    OrbculumDebugAdapterTrackerFactory,
    DiscoveredPorts,
} from './configurationProvider';
import { OrbcatService } from './orbcatService';
import { OrbcatPanelProvider } from './orbcatPanelProvider';
import { OrbtopService } from './orbtopService';
import { FtraceService } from './ftraceService';
import { UdpListener } from './udpListener';
import { CpuStatsPanelProvider } from './cpuStatsPanelProvider';
import { FtracePanelProvider } from './ftracePanelProvider';
import { SettingsPanelProvider } from './settingsPanelProvider';
import { OrbtopPcService } from './orbtopPcService';
import { PcSamplingPanelProvider } from './pcSamplingPanelProvider';

export function activate(context: vscode.ExtensionContext): void {
    const orbcatService = new OrbcatService();
    const orbtopService = new OrbtopService();
    const ftraceService = new FtraceService();
    const orbtopPcService = new OrbtopPcService();
    const udpListener = new UdpListener();

    const orbcatPanel = new OrbcatPanelProvider(context.extensionUri, orbcatService);
    const cpuStatsPanel = new CpuStatsPanelProvider(context.extensionUri, orbtopService, udpListener);
    const ftracePanel = new FtracePanelProvider(context.extensionUri, ftraceService);
    const pcSamplingPanel = new PcSamplingPanelProvider(context.extensionUri, orbtopPcService);
    const settingsPanel = new SettingsPanelProvider(context.extensionUri);

    const outputChannel = vscode.window.createOutputChannel('Orbuculum');

    let lastPorts: DiscoveredPorts | null = null;

    function startAll(ports: DiscoveredPorts): void {
        if (!ports.swo) {
            outputChannel.appendLine('[Orbuculum] No SWO trace port — check your .cfg configures TPIU, or set orbuculum.swoPort');
            return;
        }

        const cfg = vscode.workspace.getConfiguration('orbuculum');

        if (cfg.get<boolean>('autoStart.orbcat', true)) {
            outputChannel.appendLine(`[Orbuculum] Starting orbcat → localhost:${ports.swo}`);
            orbcatService.start(ports.swo);
        }

        if (ports.telnet && ports.executable) {
            if (cfg.get<boolean>('autoStart.cpuStats', true)) {
                outputChannel.appendLine(`[Orbuculum] Starting orbtop-rtos (CPU) → SWO=${ports.swo} telnet=${ports.telnet} UDP=${ports.udp} ELF=${ports.executable}`);
                udpListener.start(ports.udp);
                orbtopService.start({
                    swoPort: ports.swo,
                    telnetPort: ports.telnet,
                    elfPath: ports.executable,
                    udpPort: ports.udp,
                });
            }
            if (cfg.get<boolean>('autoStart.ftrace', true)) {
                outputChannel.appendLine(`[Orbuculum] Starting orbtop-rtos (Ftrace) → SWO=${ports.swo} telnet=${ports.telnet} ELF=${ports.executable}`);
                ftraceService.start({
                    swoPort: ports.swo,
                    telnetPort: ports.telnet,
                    elfPath: ports.executable,
                });
            }
        } else {
            outputChannel.appendLine(`[Orbuculum] Missing telnet=${ports.telnet ?? 'N/A'} or ELF=${ports.executable ?? 'N/A'} — orbtop-rtos will not start`);
        }

        if (cfg.get<boolean>('autoStart.pcSampling', false) && ports.executable) {
            outputChannel.appendLine(`[Orbuculum] Starting orbtop (PC sampling) → SWO=${ports.swo} ELF=${ports.executable}`);
            orbtopPcService.start({ swoPort: ports.swo, elfPath: ports.executable });
        }
    }

    function stopAll(): void {
        outputChannel.appendLine('[Orbuculum] Stopping all tools');
        orbcatService.stop();
        orbtopService.stop();
        ftraceService.stop();
        orbtopPcService.stop();
        udpListener.stop();
        orbcatPanel.refresh();
        cpuStatsPanel.clearSession();
        ftracePanel.clearSession();
        pcSamplingPanel.clearSession();
        settingsPanel.clearDiscoveredPorts();
        lastPorts = null;
    }

    const onInitialized = (_session: vscode.DebugSession, ports: DiscoveredPorts): void => {
        lastPorts = ports;
        settingsPanel.setDiscoveredPorts(ports);

        if (ports.swo) {
            orbcatPanel.setSwoPort(ports.swo);

            if (ports.executable) {
                pcSamplingPanel.setStartOptions({ swoPort: ports.swo, elfPath: ports.executable });
            }

            if (ports.telnet && ports.executable) {
                cpuStatsPanel.setStartOptions({
                    swoPort: ports.swo,
                    telnetPort: ports.telnet,
                    elfPath: ports.executable,
                    udpPort: ports.udp,
                });
                ftracePanel.setStartOptions({
                    swoPort: ports.swo,
                    telnetPort: ports.telnet,
                    elfPath: ports.executable,
                });
            }
        }

        startAll(ports);
    };

    const configProvider = new OrbculumConfigurationProvider(outputChannel);
    const trackerFactory = new OrbculumDebugAdapterTrackerFactory(outputChannel, onInitialized);

    context.subscriptions.push(
        vscode.debug.registerDebugConfigurationProvider('cortex-debug', configProvider),
        vscode.debug.registerDebugAdapterTrackerFactory('cortex-debug', trackerFactory),
        vscode.window.registerWebviewViewProvider(OrbcatPanelProvider.viewType, orbcatPanel),
        vscode.window.registerWebviewViewProvider(CpuStatsPanelProvider.viewType, cpuStatsPanel),
        vscode.window.registerWebviewViewProvider(FtracePanelProvider.viewType, ftracePanel),
        vscode.window.registerWebviewViewProvider(PcSamplingPanelProvider.viewType, pcSamplingPanel),
        vscode.window.registerWebviewViewProvider(SettingsPanelProvider.viewType, settingsPanel),
        vscode.commands.registerCommand('orbuculum.startAll', () => {
            if (lastPorts) startAll(lastPorts);
        }),
        vscode.commands.registerCommand('orbuculum.stopAll', stopAll),
        vscode.debug.onDidTerminateDebugSession(() => stopAll()),
        vscode.workspace.onDidChangeConfiguration((e) => {
            if (!e.affectsConfiguration('orbuculum')) return;

            settingsPanel.refresh();

            if (e.affectsConfiguration('orbuculum.toolsPath') || e.affectsConfiguration('orbuculum.orbcatPath')
                || e.affectsConfiguration('orbuculum.orbtopPath') || e.affectsConfiguration('orbuculum.orbtopPcPath')) {
                orbcatPanel.validateBinary();
                cpuStatsPanel.validateBinary();
                ftracePanel.validateBinary();
                pcSamplingPanel.validateBinary();
            }

            if (!lastPorts) return;

            if (e.affectsConfiguration('orbuculum.orbcat') || e.affectsConfiguration('orbuculum.orbcatPath')) {
                if (orbcatService.isRunning() && lastPorts.swo) {
                    orbcatService.stop();
                    setTimeout(() => orbcatService.start(lastPorts!.swo!), 300);
                }
            }

            if (e.affectsConfiguration('orbuculum.orbtop') || e.affectsConfiguration('orbuculum.orbtopPath')) {
                if (orbtopService.isRunning() && lastPorts.telnet && lastPorts.executable && lastPorts.swo) {
                    orbtopService.stop();
                    const opts = {
                        swoPort: lastPorts.swo,
                        telnetPort: lastPorts.telnet,
                        elfPath: lastPorts.executable,
                        udpPort: lastPorts.udp,
                    };
                    setTimeout(() => orbtopService.start(opts), 300);
                }
                if (ftraceService.isRunning() && lastPorts.telnet && lastPorts.executable && lastPorts.swo) {
                    ftraceService.stop();
                    const opts = {
                        swoPort: lastPorts.swo,
                        telnetPort: lastPorts.telnet,
                        elfPath: lastPorts.executable,
                    };
                    setTimeout(() => ftraceService.start(opts), 300);
                }
            }

            if (e.affectsConfiguration('orbuculum.pcSampling') || e.affectsConfiguration('orbuculum.orbtopPcPath')) {
                if (orbtopPcService.isRunning() && lastPorts.swo && lastPorts.executable) {
                    orbtopPcService.stop();
                    setTimeout(() => orbtopPcService.start({ swoPort: lastPorts!.swo!, elfPath: lastPorts!.executable! }), 300);
                }
            }
        }),
        trackerFactory,
        orbcatService,
        orbtopService,
        ftraceService,
        udpListener,
        orbcatPanel,
        cpuStatsPanel,
        orbtopPcService,
        ftracePanel,
        pcSamplingPanel,
        settingsPanel,
    );
}

export function deactivate(): void {}
