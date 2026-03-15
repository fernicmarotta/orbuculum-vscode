import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';

export interface BinaryCheckResult {
    resolved: string;
    exists: boolean;
}

export function checkBinary(configKey: string, defaultBin: string): BinaryCheckResult {
    const cfg = vscode.workspace.getConfiguration('orbuculum');
    const toolsPath = cfg.get<string>('toolsPath', '');
    let binary = cfg.get<string>(configKey, defaultBin)!;
    if (toolsPath && !path.isAbsolute(binary)) {
        binary = path.join(toolsPath, binary);
    }
    if (path.isAbsolute(binary)) {
        return { resolved: binary, exists: fs.existsSync(binary) };
    }
    const r = spawnSync('which', [binary], { stdio: 'pipe', timeout: 1000 });
    return { resolved: binary, exists: r.status === 0 };
}
