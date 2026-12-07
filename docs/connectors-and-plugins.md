# Connectors and plugins

Jasper can use tools you add yourself.

- A **connector** links Jasper to another app. It is any [MCP](https://modelcontextprotocol.io) server: a web address, or a command that runs on your Mac.
- A **plugin** adds small skills from one `plugin.json` file. Plugins can't run code inside Jasper.

Once one is added, just ask Jasper, for example "check my GitHub issues". Jasper looks up the right tool and uses it.

## Add a connector

1. Open **Settings › Connections**, find **Connectors & plugins** at the top, and press **Add connector**.
2. Pick a starting point (GitHub, Files) or **Custom**.
3. Choose **Web address** or **Command on this Mac**:
   - **Web address:** paste the server's URL. It must be `https://`. Plain `http://` only works for a server on this Mac.
   - **Command on this Mac:** enter the program (like `npx` or `uvx`, or a full path) and its arguments. Jasper runs it directly, without a shell.
4. If the app needs a token, paste it. Jasper saves it in your Keychain, never in a settings file.
   - For a web address, it's sent as `Authorization: Bearer <token>` (you can change the header name).
   - For a command, give the variable name the server expects, like `GITHUB_TOKEN`.
5. Press **Connect** and check what Jasper will contact or run, then confirm.

Jasper then lists the connector's tools. Open the connector to choose, for each tool:

- **On:** Jasper can use it whenever it helps.
- **Ask first:** Jasper asks you out loud and waits for a yes.
- **Off:** Jasper can't see it.

Tools the server marks as read-only start **On**. Everything else starts at **Ask first**.

## Add a plugin

Press **Add plugin**, then paste the JSON or choose a file. **Show an example** fills in a working one. You can also drop a folder into `~/.jasper/plugins/<id>/plugin.json`.

```json
{
  "id": "daily-helpers",
  "name": "Daily helpers",
  "version": "1.0.0",
  "description": "A few small skills.",
  "instructions": "Optional guidance Jasper reads when it lists these tools.",
  "auth": { "header": "X-Api-Key", "scheme": "raw", "hint": "Where to get the key" },
  "tools": [
    {
      "name": "weather_now",
      "description": "Current weather for a city.",
      "kind": "http",
      "method": "GET",
      "url": "https://wttr.in/{{city}}?format=3",
      "parameters": { "city": { "type": "string", "description": "City name", "required": true } }
    },
    {
      "name": "explain_simply",
      "description": "Explain a topic in plain words.",
      "kind": "prompt",
      "prompt": "Explain {{topic}} in three short sentences.",
      "parameters": { "topic": { "type": "string", "required": true } }
    },
    {
      "name": "movie_night",
      "description": "Dim the lights for a movie.",
      "kind": "shortcut",
      "shortcut": "JASPER Movie Night"
    }
  ]
}
```

Rules:

- `id`: lowercase letters, numbers and dashes, up to 40 characters.
- Tool `name`: lowercase letters, numbers and underscores.
- `kind` is one of:
  - `prompt`: a saved instruction, filled in with the inputs. Always read-only.
  - `http`: one `GET` or `POST` to a fixed site. Inputs can fill the path or query, never the site name, and they're URL-encoded. `POST` sends the inputs as JSON.
  - `shortcut`: runs a macOS Shortcut whose name starts with `JASPER`.
- Every `{{name}}` must be a declared input. Inputs are `string`, `number` or `boolean`.
- `auth` is optional. When it's there, Settings shows a token box. `scheme` is `bearer` (the default) or `raw`.

## How it's kept safe

- Only the Settings screen can add, change or remove connectors and plugins. It uses the `POST /extensions/manage` endpoint, which needs a loopback origin, this launch's dashboard key and the `X-Jasper-Extensions: dashboard` header. The voice model can only list tools and call them.
- Calling a tool from a local (command) connector or a plugin Shortcut needs native Mac approval (Touch ID or your password), like `terminal_command` and `run_shortcut`. Browser, `npm run dev` and unsigned builds refuse these calls with `host_approval_unavailable`. Remote connectors and `prompt`/`http` plugin tools don't need it.
- Tokens are stored through the same Keychain store as Jasper's other provider keys. Removing a connector or plugin deletes its token.
- Local connector commands run without a shell, with a minimal environment. A token variable can't replace system variables like `PATH`, `NODE_OPTIONS` or `DYLD_*`.
- Connector and plugin results are marked untrusted and scanned for prompt injection, like web pages and email.
- The kill switch, rate limits and audit log apply. Tool calls count as medium risk.
- Replies are capped at 1 MiB, and every request times out.

## For developers

- Registry: `server/extensions/extensionRegistry.mjs`
- MCP client: `server/extensions/mcpClient.mjs`
- Settings screen: `components/ConnectorsPanel.tsx`, with `utils/extensions.ts`
- Voice tool: `useConnector` in `services/jarvisService.ts`
- Tests: `npm run test:extensions`
