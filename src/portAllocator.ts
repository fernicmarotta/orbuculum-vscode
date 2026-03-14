import * as net from 'net';

/**
 * Allocate N free TCP ports from the OS.
 *
 * Opens N servers bound to port 0 simultaneously (so the OS assigns
 * distinct ports), collects the assigned port numbers, then closes
 * all servers.  The brief window between close and the consumer
 * binding the port is negligible in practice.
 */
export async function getFreePorts(count: number): Promise<number[]> {
    const servers = await Promise.all(
        Array.from({ length: count }, () =>
            new Promise<net.Server>((resolve, reject) => {
                const srv = net.createServer();
                srv.listen(0, () => resolve(srv));
                srv.on('error', reject);
            })
        )
    );
    const ports = servers.map(s => (s.address() as net.AddressInfo).port);
    await Promise.all(servers.map(s => new Promise<void>(r => s.close(() => r()))));
    return ports;
}
