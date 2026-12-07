# Jasper Controller Thermostat Setup

Jasper can call the local agent action `set_thermostat_temperature` when you say things like "set the thermostat to 72" or "turn the heat to 69".

The action does three things:

1. Validates the requested setpoint against the safe Fahrenheit range.
2. Opens Controller for HomeKit on the Mac.
3. Finds the thermostat accessory in Controller for HomeKit, opens its details sheet automatically, and sets the target temperature directly. If that UI path is not available, Jasper can fall back to a configured Controller workflow URL or a macOS Shortcut named `JASPER Set Thermostat`.

## Direct Controller control

Jasper now prefers the live `ControllerForHomeKit.app` window over workflows and Shortcuts.

Jasper looks for a thermostat accessory row in the Accessories view, opens its details sheet, then targets the `Target Temperature` control through macOS Accessibility.

If you have more than one thermostat, set a default accessory name in `.env.local`:

```bash
JASPER_HOMEKIT_THERMOSTAT_ACCESSORY_NAME="My ecobee"
```

Jasper can also accept an explicit `thermostatName` tool argument when a workflow wants to target a specific thermostat.

## Recommended: direct Controller workflow

If you can create a Controller workflow that already knows which thermostat to change, Jasper can trigger that workflow directly without needing Shortcuts.

Set one of these in `.env.local`:

```bash
JASPER_THERMOSTAT_CONTROLLER_URL_TEMPLATE="controllerforhomekit://v1/workflows/Set%20Thermostat%20{temp_f}?home=Your%20Home&action=execute"
```

or, if you already maintain temperature-specific Controller workflows by name:

```bash
JASPER_THERMOSTAT_CONTROLLER_HOME_NAME="Your Home"
JASPER_THERMOSTAT_CONTROLLER_WORKFLOW_TEMPLATE="Set Thermostat {temp_f}"
```

Supported placeholders:

- `{temp}`: the requested numeric temperature in the unit the user asked for
- `{temp_f}`: Fahrenheit
- `{temp_c}`: Celsius

Use the URL template form when you already know the exact Controller URL you want Jasper to open. The workflow template form is only a convenience for setups where the workflow name itself already encodes the target temperature.

## Fallback: Shortcut

Create a macOS Shortcut with this exact name:

```text
JASPER Set Thermostat
```

The Shortcut should:

1. Receive Shortcut Input from the command line.
2. Read the input file text. The file contains only the Fahrenheit target, such as `72`.
3. Use Controller for HomeKit or a Controller workflow to set the thermostat target temperature to that value.

## Optional Environment Variables

These can go in `.env.local` if you need different defaults:

```bash
JASPER_THERMOSTAT_SHORTCUT_NAME="JASPER Set Thermostat"
JASPER_THERMOSTAT_MIN_F=55
JASPER_THERMOSTAT_MAX_F=80
JASPER_THERMOSTAT_TIMEOUT_MS=30000
JASPER_HOMEKIT_CONTROLLER_APP_PATH="/Applications/ControllerForHomeKit.app"
JASPER_HOMEKIT_CONTROLLER_APP_NAME="ControllerForHomeKit"
JASPER_HOMEKIT_THERMOSTAT_ACCESSORY_NAME="My ecobee"
JASPER_THERMOSTAT_CONTROLLER_HOME_NAME="Your Home"
JASPER_THERMOSTAT_CONTROLLER_WORKFLOW_TEMPLATE="Set Thermostat {temp_f}"
JASPER_THERMOSTAT_CONTROLLER_URL_TEMPLATE="controllerforhomekit://v1/workflows/Set%20Thermostat%20{temp_f}?home=Your%20Home&action=execute"
```

Keep the Shortcut name starting with `JASPER`; the local agent blocks non-JASPER Shortcuts for safety.

## Why two options

Direct Controller workflows are cleaner because they remove the Shortcut dependency entirely. The Shortcut path still exists as a fallback when you prefer to keep the Controller logic inside a Shortcut.

This setup does not use Apple's Home app. Jasper opens Controller for HomeKit and then either triggers the configured Controller workflow URL or uses the Controller-backed Shortcut fallback.
