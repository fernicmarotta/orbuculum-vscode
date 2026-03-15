# Orbuculum — VS Code Extension

SWO/ITM trace viewer and RTOS thread profiling for ARM Cortex-M microcontrollers.
Frontend for [Orbuculum](https://github.com/orbcode/orbuculum) tools, integrated with
[Cortex-Debug](https://marketplace.visualstudio.com/items?itemName=marus25.cortex-debug).

## Features

| Panel | Description |
|-------|-------------|
| **Orbcat** | ITM channel viewer with configurable channels, timestamps, and format strings |
| **ORBTOP RTOS: CPU** | Per-thread CPU usage, max CPU, context switches, and priority — for RTX5, FreeRTOS, and Zephyr |
| **ORBTOP RTOS: Ftrace** | Function-trace timeline with thread context visualization |
| **ORBTOP: PC Sampling** | DWT PC-sampling profiler — per-function CPU percentage with sortable columns |
| **Settings** | Sidebar panel to configure all tools, view active ports, and toggle auto-start |

All panels have a play/stop toggle button to start and stop their respective tool
independently. Data panels show live connection info (SWO, Telnet, UDP ports) in the
toolbar.

## Requirements

- **[Cortex-Debug](https://marketplace.visualstudio.com/items?itemName=marus25.cortex-debug)** extension (installed automatically as a dependency)
- **[Orbuculum](https://github.com/orbcode/orbuculum) tools** — `orbcat`, `orbtop-rtos`, and `orbtop` must be available in your `PATH` or configured via `orbuculum.toolsPath`
- **OpenOCD** configured with SWO/TPIU trace output (see below)

## OpenOCD Configuration

The extension automatically allocates a free TCP port for SWO trace data and writes
it to `.vscode/orbuculum_preconfig.cfg` before each debug session. This file is
prepended to cortex-debug's `configFiles` so the variable is available when your
board `.cfg` is sourced.

**Your board `.cfg` must reference `$SWO_TRACE_PORT`** for automatic port allocation
to work:

```tcl
# Default fallback if IDE doesn't set the variable
if {![info exists SWO_TRACE_PORT]} { set SWO_TRACE_PORT 46000 }

# Configure TPIU/SWO with the dynamic port
$_CHIPNAME.swo configure -protocol uart \
    -traceclk $_CPU_FREQ \
    -pin-freq $_SWO_PIN_FREQ \
    -formatter on \
    -output :$SWO_TRACE_PORT

$_CHIPNAME.swo enable
```

If your `.cfg` does not use `$SWO_TRACE_PORT`, you can set a fixed port via
`orbuculum.swoPort` in settings.

### Telnet Access (required for ORBTOP RTOS)

`orbtop-rtos` connects to OpenOCD's telnet port to read RTOS thread state from
target memory. Cortex-debug enables the telnet server automatically — no extra
configuration is needed for that.

However, your `.cfg` **must** include the OpenOCD procs that configure the target's
debug/trace infrastructure. Typically this means having your board `.cfg` call
the appropriate TPIU/SWO setup and ITM channel initialization. For example:

```tcl
# ITM channels
itm port 0 on
itm port 31 on
```

Without a properly configured target (TPIU enabled, ITM channels active, and
the telnet server reachable), `orbtop-rtos` will fail to connect or report
empty/zero data.

## Settings

All settings are available in the Orbuculum sidebar panel and in VS Code's standard
settings under the `orbuculum` namespace.

### Auto-Start

| Setting | Default | Description |
|---------|---------|-------------|
| `orbuculum.autoStart.orbcat` | `true` | Start orbcat when a debug session begins |
| `orbuculum.autoStart.cpuStats` | `true` | Start ORBTOP RTOS: CPU when a debug session begins |
| `orbuculum.autoStart.ftrace` | `true` | Start ORBTOP RTOS: Ftrace when a debug session begins |
| `orbuculum.autoStart.pcSampling` | `false` | Start ORBTOP (PC sampling) when a debug session begins |

### Orbcat

| Setting | Default | Description |
|---------|---------|-------------|
| `orbuculum.orbcatPath` | `orbcat` | Path to orbcat binary |
| `orbuculum.orbcat.channels` | `0,%c` | ITM channel format (semicolon-separated). Example: `0,%c;1,%02x` |
| `orbuculum.orbcat.timestamp` | `a` | Timestamp format (`-T` flag) |
| `orbuculum.orbcat.extraArgs` | | Extra arguments passed to orbcat |

### ORBTOP RTOS

| Setting | Default | Description |
|---------|---------|-------------|
| `orbuculum.orbtopPath` | `orbtop-rtos` | Path to orbtop-rtos binary |
| `orbuculum.orbtop.rtosType` | `rtx5` | RTOS type: `rtx5`, `freertos`, or `zephyr` |
| `orbuculum.orbtop.frequency` | `480000000` | CPU frequency in Hz |
| `orbuculum.orbtop.interval` | `1000` | Sampling interval in milliseconds |
| `orbuculum.orbtop.includeExceptions` | `false` | Include exception/interrupt statistics |

### ORBTOP (PC Sampling)

| Setting | Default | Description |
|---------|---------|-------------|
| `orbuculum.orbtopPcPath` | `orbtop` | Path to orbtop binary |
| `orbuculum.pcSampling.rate` | `6` | Sampling frequency: `0`=off, `1`=1.5 Hz, `6`=6 Hz, `24`=24 Hz |

### General

| Setting | Default | Description |
|---------|---------|-------------|
| `orbuculum.toolsPath` | | Directory containing Orbuculum binaries. Leave empty for system `PATH`. |
| `orbuculum.swoPort` | `0` | Override SWO TCP port. `0` = auto-allocate. |

## How It Works

1. When a cortex-debug session starts, the extension allocates free TCP and UDP ports
2. A preconfig file (`.vscode/orbuculum_preconfig.cfg`) is written with `set SWO_TRACE_PORT <port>`
3. The extension monitors DAP messages to discover SWO, telnet, and GDB ports
4. Once all ports are known, auto-start tools connect to OpenOCD's SWO trace output
5. Each tool runs as a child process — `orbcat` for ITM, `orbtop-rtos` for CPU/Ftrace, `orbtop` for PC sampling
6. Data flows to webview panels via stdout parsing (orbcat, ftrace, PC sampling) or UDP JSON (CPU stats)

## License

BSD-3-Clause. See [LICENSE](LICENSE).
