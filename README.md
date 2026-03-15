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
toolbar. If a tool binary is not found, the panel shows a warning banner.

## Requirements

- **[Cortex-Debug](https://marketplace.visualstudio.com/items?itemName=marus25.cortex-debug)** extension (installed automatically as a dependency)
- **[Orbuculum](https://github.com/orbcode/orbuculum) tools** — `orbcat`, `orbtop-rtos`, and `orbtop` must be available in your `PATH` or configured via `orbuculum.toolsPath`
- **OpenOCD** configured with SWO/TPIU trace output (see below)

## OpenOCD Configuration

The extension automatically allocates a free TCP port for SWO trace data and writes
it to `.vscode/orbuculum_preconfig.cfg` before each debug session. This file is
prepended to cortex-debug's `configFiles` so the variable is available when your
board `.cfg` is sourced.

### Complete board `.cfg` example

Below is a complete set of OpenOCD procs you can add to your board `.cfg` to get
all Orbuculum features working. Adapt `$_CPU_FREQ` and `$_SWO_PIN_FREQ` to your
target.

```tcl
# --- Orbuculum SWO/ITM configuration ---

# Fallback if the IDE doesn't inject the variable
if {![info exists SWO_TRACE_PORT]} { set SWO_TRACE_PORT 46000 }

proc orbuculum_configure_swo {} {
    global SWO_TRACE_PORT

    # TPIU/SWO output on the dynamic port
    $_CHIPNAME.swo configure -protocol uart \
        -traceclk $_CPU_FREQ \
        -pin-freq $_SWO_PIN_FREQ \
        -formatter on \
        -output :$SWO_TRACE_PORT

    $_CHIPNAME.swo enable

    # Enable ITM channels used by the firmware
    itm port 0 on
    itm port 31 on
}

$_CHIPNAME.cpu configure -event reset-init {
    orbuculum_configure_swo
}
```

If your `.cfg` does not use `$SWO_TRACE_PORT`, you can set a fixed port via
`orbuculum.swoPort` in settings.

### Telnet Access (required for ORBTOP RTOS)

`orbtop-rtos` connects to OpenOCD's telnet port to read RTOS thread state from
target memory. Cortex-debug enables the telnet server automatically — no extra
configuration is needed for that.

Without a properly configured target (TPIU enabled, ITM channels active, and
the telnet server reachable), `orbtop-rtos` will fail to connect or report
empty/zero data.

### OpenOCD Monitor Commands

These custom OpenOCD TCL procs must be defined in your board `.cfg` for the
monitor commands to work. The extension sends `pc_sampling_config` automatically;
add the others if your setup requires them.

| Command | Description |
|---------|-------------|
| `monitor pc_sampling_config <freq>` | Configure DWT PC sampling (`0`=off, `1`=1.5 Hz, `6`=6 Hz, `24`=24 Hz). Injected automatically by the extension. |
| `monitor rtos_dwt_config <addr>` | Configure DWT for RTOS thread tracing. Required by `orbtop-rtos -T`. |
| `monitor sync_enable` / `sync_disable` | Enable or disable SYNC packet generation. |
| `monitor exception_trace_enable` | Enable exception/interrupt tracing. |

#### TCL proc implementations

Add these to your board `.cfg`:

```tcl
# --- DWT PC Sampling ---
# Configures the DWT POSTCNT tap to generate periodic PC samples.
# freq: 0=off, 1=1.5Hz, 6=6Hz, 24=24Hz (approx. at 480 MHz CPU)
proc pc_sampling_config {freq} {
    set DWT_CTRL 0xE0001000
    set val [mrw $DWT_CTRL]

    if {$freq == 0} {
        set val [expr {$val & ~(1 << 12)}]
    } else {
        set val [expr {$val | (1 << 0) | (1 << 12)}]
        set val [expr {$val & ~(0xF << 1)}]
        switch $freq {
            1  { set val [expr {$val | (0xF << 1)}] }
            6  { set val [expr {$val | (0x3 << 1)}] }
            24 { set val [expr {$val | (0x1 << 1)}] }
        }
    }
    mww $DWT_CTRL $val
}

# --- RTOS DWT Config ---
# Sets up a DWT comparator to watch the RTOS current-thread pointer.
# addr: address of the OS thread-id variable (e.g. os_tsk for RTX5)
proc rtos_dwt_config {addr} {
    mww 0xE0001020 $addr        ;# DWT_COMP0 = watch address
    mww 0xE0001024 0x00000000   ;# DWT_MASK0 = exact match
    mww 0xE0001028 0x000D0720   ;# DWT_FUNCTION0 = data trace, linked
}

# --- SYNC Packets ---
proc sync_enable {} {
    set DWT_CTRL 0xE0001000
    set val [mrw $DWT_CTRL]
    set val [expr {$val | (1 << 26)}]   ;# SYNCTAP = bit 26
    mww $DWT_CTRL $val
}
proc sync_disable {} {
    set DWT_CTRL 0xE0001000
    set val [mrw $DWT_CTRL]
    set val [expr {$val & ~(3 << 26)}]
    mww $DWT_CTRL $val
}

# --- Exception Tracing ---
proc exception_trace_enable {} {
    set DWT_CTRL 0xE0001000
    set val [mrw $DWT_CTRL]
    set val [expr {$val | (1 << 16)}]   ;# EXCTRCENA
    mww $DWT_CTRL $val
}
```

### PC Sampling

When `orbuculum.autoStart.pcSampling` is enabled, the extension automatically
injects `monitor pc_sampling_config <rate>` as a postLaunchCommand. When
disabled, it sends `pc_sampling_config 0` to make sure the DWT PC sampler
stays off.

## Example `launch.json`

Minimal cortex-debug configuration that works with this extension:

```json
{
    "version": "0.2.0",
    "configurations": [
        {
            "name": "Debug with Orbuculum",
            "type": "cortex-debug",
            "request": "launch",
            "servertype": "openocd",
            "executable": "${workspaceFolder}/build/firmware.elf",
            "configFiles": [
                "board/my_board.cfg"
            ],
            "runToEntryPoint": "main",
            "showDevDebugOutput": "raw"
        }
    ]
}
```

The extension automatically prepends `.vscode/orbuculum_preconfig.cfg` to
`configFiles` and injects `monitor pc_sampling_config` into
`postLaunchCommands` — you do not need to add either of these manually.

## Settings

All settings are available in the Orbuculum sidebar panel and in VS Code's standard
settings under the `orbuculum` namespace. Settings are locked during an active debug
session. The Settings panel validates `toolsPath` inline — the field border turns
green when all binaries are found, yellow for partial matches, and red if the
directory does not exist.

### Auto-Start

| Setting | Default | Description |
|---------|---------|-------------|
| `orbuculum.autoStart.orbcat` | `true` | Start orbcat when a debug session begins |
| `orbuculum.autoStart.cpuStats` | `true` | Start ORBTOP RTOS: CPU when a debug session begins |
| `orbuculum.autoStart.ftrace` | `true` | Start ORBTOP RTOS: Ftrace when a debug session begins |
| `orbuculum.autoStart.pcSampling` | `false` | Start ORBTOP: PC Sampling when a debug session begins |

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

### ORBTOP: PC Sampling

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
