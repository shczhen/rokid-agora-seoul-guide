# Seoul Guide backend

Run one [Node.js backend](../examples/server/main.js) to issue short-lived tokens and start and
stop the cloud agent. The glasses exchange audio directly with Agora over duplex WHIP.
They use Agora Signaling (RTM) for live captions and single photos.

## Setup

Use the default `seoul-guide` profile for voice, captions and photo questions.
You can keep the backend on your local network for all three.

1. Follow [Start the backend](../README.md#1-start-the-backend) to create the two local files.
2. Fill in the [credentials](#credentials) in `examples/server/.env`.
3. Set the [backend address and token](#glasses-app-settings) in `examples/agent/configuration.local.js`.
4. Run `npm run example:server` from the repository root.
5. [Build and sync the glasses app](../README.md#2-build-and-sync-the-glasses-app).

After editing `.env`, restart the backend. Start a new call to use the changes.

### Credentials

Use the App ID and App Certificate from the same Agora project.
Keep the certificate and model keys on the backend.

| Name                    | Default  | What it does                                                              |
| ----------------------- | -------- | ------------------------------------------------------------------------- |
| `AGORA_APP_ID`          | Required | Identifies the project. Use 32 hexadecimal characters.                    |
| `AGORA_APP_CERTIFICATE` | Required | Signs tokens for the project. Use 32 hexadecimal characters.              |
| `BACKEND_API_TOKEN`     | Required | Authenticates the glasses. Use at least 24 characters with no whitespace. |

Generate a token with `openssl rand -hex 24`. Set `BACKEND_API_TOKEN` to the output.
Use that same token after `Bearer ` in the app's `authorization()` function.

### Backend network settings

Use the values in [`.env.example`](../examples/server/.env.example) for a local network test.
The **Default** column shows what happens when you omit a variable.

| Name                     | Default     | What it does                                                                                          |
| ------------------------ | ----------- | ----------------------------------------------------------------------------------------------------- |
| `HOST`                   | `127.0.0.1` | Binds the backend to an address. The template uses `0.0.0.0` so the glasses can connect over the LAN. |
| `PORT`                   | `8787`      | Sets the backend's listening port.                                                                    |
| `ALLOWED_ORIGINS`        | None        | Lists allowed browser origins separated by commas. The template allows `http://localhost:5173`.       |
| `VOICE_TOOLS_PUBLIC_URL` | Unset       | Gives Agora a [public tool URL](#public-tool-url) for walking directions or Live view.                |

### Agora endpoints

Check the area and audio endpoint against your Agora project.

| Name                        | Default                                | What it does                                                                              |
| --------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------- |
| `AGORA_AREA`                | `AP`                                   | Choose `AP`, `CN`, `US` or `EU`. The `shengwang` profile defaults to and requires `CN`.   |
| `AGORA_WHIP_BASE_URL`       | `https://ap-webrtc-whip.ap.sd-rtn.com` | Sets the audio origin. In `CN`, an explicit URL is required.                              |
| `AGORA_AGENTS_API_BASE_URL` | Selected by area                       | The Global template uses `https://api.agora.io`. Shengwang uses `https://api.sd-rtn.com`. |

### Agent profile

Keep `seoul-guide` for the [profile tested on the glasses](validation.md).
It uses Deepgram Nova-3 for English speech recognition, GPT-4o mini for text and images,
and MiniMax Speech 2.6 Turbo for speech output.

| Name                  | Default                  | What it does                                                                                                                            |
| --------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `AGORA_AGENT_PROFILE` | `seoul-guide`            | Selects `seoul-guide`, `gemini-live` or [`shengwang`](../README.zh-CN.md#国内版使用声网和-rokid-国内账号) (Mandarin with Fengming ASR). |
| `GEMINI_API_KEY`      | Unset                    | Authenticates Google requests. Required only for `gemini-live`.                                                                         |
| `GEMINI_LIVE_MODEL`   | `models/gemini-3.8-live` | Selects the Gemini Live voice model.                                                                                                    |
| `GEMINI_VISION_MODEL` | `gemini-3.5-flash-lite`  | Selects the image model for Live view.                                                                                                  |
| `MINIMAX_LLM_API_KEY` | Unset                    | Required for `shengwang`. Authenticates MiniMax M3 requests.                                                                            |
| `MINIMAX_TTS_API_KEY` | Unset                    | Required for `shengwang`. Authenticates MiniMax Speech 2.8 Turbo requests.                                                              |
| `MINIMAX_GROUP_ID`    | Unset                    | Set only if your MiniMax TTS account requires a group ID.                                                                               |

See the [Gemini Live guide](gemini-live.md) for setup. This profile has not been tested on the glasses.

To change the greeting or the guide's instructions, edit
[seoul-guide-prompt.js](../examples/server/seoul-guide-prompt.js).
The model presets are in [agora.js](../examples/server/agora.js).

### Glasses app settings

Edit your local copy of [configuration.js](../examples/agent/configuration.js) at
`examples/agent/configuration.local.js`. The [build script](../scripts/pack-agent.js)
copies it into the package as `configuration.js`.

| Name              | Default                                 | What it does                                                                                                                                |
| ----------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `backendURL`      | `http://YOUR_LAN_SERVER_IP:8787`        | Gives the glasses a reachable backend address. Replace the placeholder with your computer's LAN IP.                                         |
| `authorization()` | `Bearer REPLACE_WITH_BACKEND_API_TOKEN` | Returns the full `Authorization` header value. Keep the space after `Bearer`.                                                               |
| `audioProfile`    | `low-bandwidth`                         | Caps microphone audio at 24 kb/s. `ultralow-bandwidth` requests 16 kHz capture and a 16 kb/s cap. `default` leaves the bitrate to the host. |

The [walking directions settings](#walking-directions) are in the same file.
Build and sync the app again after changing any setting.

Keep the configured AIX package private because it includes the backend token.

## Public tool URL

Set `VOICE_TOOLS_PUBLIC_URL` to the public HTTPS base URL of this backend, such as
`https://guide.example.org`. The glasses can keep their LAN address in `backendURL`.

Forward `POST /voice/sessions/{id}/tools/invoke` to the backend that created the session.
Preserve the path, JSON body and `Authorization` header. The backend gives Agora a separate
Bearer token for each session.

If the app registers local tools without a public URL, the backend rejects the session with
`503 LOCAL_TOOLS_UNAVAILABLE`. Set the URL or turn off directions in the app.

## Walking directions

Try a simulated walk from Gwanghwamun Square. Walking directions are off by default.

The [glasses test](validation.md) covered only the simulated walk.
Navigation from the wearer's real position is not implemented.

### Enable the demo

1. Give the backend a [public tool URL](#public-tool-url). For a quick test on port `8787`,
   run this command in a separate terminal. Leave the tunnel running.

   ```sh
   npx cloudflared tunnel --protocol http2 --url http://localhost:8787
   ```

2. Set `VOICE_TOOLS_PUBLIC_URL` in `examples/server/.env` to your public HTTPS base URL.
   If you started a tunnel, use the URL it printed.
3. Set `directions: true` in `examples/agent/configuration.local.js`.
4. Restart the backend with `npm run example:server`.
5. [Build and sync the glasses app again](../README.md#2-build-and-sync-the-glasses-app).

### Adjust the simulated walk

Change these settings in `examples/agent/configuration.local.js` before building the app.

| Name                  | Default                                      | What it does                                                                |
| --------------------- | -------------------------------------------- | --------------------------------------------------------------------------- |
| `directions`          | `false`                                      | Registers the `showRoute` and `stopRoute` tools when enabled.               |
| `directionsStart`     | `{ latitude: 37.5759, longitude: 126.9769 }` | Sets the starting point for every route. The default is Gwanghwamun Square. |
| `directionsWalkSpeed` | `6`                                          | Sets the simulated walking speed in metres per second.                      |

### Follow a route

Start a call. Ask “How do I get to Deoksugung Palace?”

![Simulated walk with a right turn in 80 m and captions below the instructions](images/seoul-guide/08-walk.png)

- The **left side of the lens** shows a map with the route.
- The **right side** shows the turn arrow, distance to the next turn and next instruction.
  The remaining distance and time appear below the instruction.
- **Captions** continue below the directions. You can ask other questions while the map is open.

Street names stay in Korean so you can match them to street signs.

To stop, select **Stop route** or say “Stop the directions.”

### Limits

- The route service has no public transport data for Seoul. The demo supports walking only.
- The map keeps north at the top. It cannot turn with the wearer. It shows an area at least
  about 570 m wide.
- [directions.js](../examples/server/directions.js) uses Nominatim for place search, Valhalla
  for walking routes and OpenFreeMap for map tiles. These public services have request limits.
  Use your own endpoints before serving real users.

## HTTP contract

Use these routes to trace a call in the backend log or implement a compatible backend.
The [HTTP handler](../examples/server/http.js) accepts `POST` for every operation.

- The glasses send `Authorization: Bearer <BACKEND_API_TOKEN>`.
- Agora sends the session's callback token to `/tools/invoke`.
- Send `Content-Type: application/json` with a JSON body.
- HTTP errors return `{ "error": "CODE" }`.

### Session lifecycle

The glasses reserve a session, connect audio and ask the backend to start the cloud agent.

For a default call, send `POST /voice/sessions` without a body. An empty JSON object is invalid.

```http
POST /voice/sessions HTTP/1.1
Host: guide.example.org
Authorization: Bearer <BACKEND_API_TOKEN>
Content-Length: 0
```

The backend returns HTTP 201 with a reservation. This example uses placeholder credentials.

```json
{
  "id": "<session-id>",
  "whip": {
    "baseURL": "https://whip.example.org",
    "channel": "aiui-<session-id>",
    "uid": "aiui-<session-id>",
    "token": "<whip-token>",
    "tokenExpiresAt": 1893456600000
  },
  "rtm": {
    "appId": "<app-id>",
    "channel": "aiui-<session-id>",
    "userId": "aiui-<session-id>",
    "agentUserId": "agent-<session-id>",
    "token": "<signaling-token>",
    "tokenExpiresAt": 1893456600000
  },
  "lease": { "expiresAt": 1893456090000, "renewAfterMs": 30000 }
}
```

The glasses use the same channel and string account for WHIP and Signaling.
The cloud agent uses `rtm.agentUserId`.

`tokenExpiresAt` and `expiresAt` are Unix timestamps in milliseconds.
`renewAfterMs` tells the SDK how long to wait before renewing the lease.

To register local tools, send `{ "tools": [...] }` with their definitions.
The backend confirms registration with `tools: true`.

Only `gemini-live` adds `visionMode`, either `live` or `voice-only`.

For all remaining routes, append the path to `/voice/sessions/{id}` using the reservation ID.
Success returns HTTP 200. The following six routes take no request body.

| Path           | When to call                                             | Response                    |
| -------------- | -------------------------------------------------------- | --------------------------- |
| `/start`       | Start the cloud agent after audio connects.              | `{ agent: "running" }`      |
| `/renew`       | Extend the lease after `renewAfterMs`.                   | `{ lease }`                 |
| `/token`       | Refresh the WHIP token.                                  | `{ token, tokenExpiresAt }` |
| `/rtm-token`   | Refresh the Signaling token.                             | `{ token, tokenExpiresAt }` |
| `/transcripts` | Read up to 20 recent messages.                           | `{ transcripts }`           |
| `/stop`        | Stop the session. Safe to retry while the record exists. | `{ stopped: true }`         |

### Walking directions and Live view

The glasses call these routes during a running session.

| Path     | JSON body                    | Response                                  |
| -------- | ---------------------------- | ----------------------------------------- |
| `/route` | `{ origin, destination }`    | A [walking route](api.md#walking-routes). |
| `/view`  | `{ epoch, sequence, image }` | `{ accepted: true, epoch, sequence }`     |

To turn off [Live view](api.md#live-view), send the current `epoch` and `sequence: 0`.
Omit `image`.

### Tool relay

Agora calls `/tools/invoke`. The glasses call `/tools/next` and `/tools/result` for local tools.

| Path            | Request body                                             | Response                                                        |
| --------------- | -------------------------------------------------------- | --------------------------------------------------------------- |
| `/tools/invoke` | `{ id, name, arguments }`                                | `{ ok: true, result }` or `{ ok: false, error }`                |
| `/tools/next`   | None                                                     | `{ call }` or `{ call: null }` after a wait of up to 10 seconds |
| `/tools/result` | `{ id, ok: true, result }` or `{ id, ok: false, error }` | `{ accepted: true }`                                            |

Each local call includes `id`, `name`, `arguments` and `expiresAt`. Return the same `id` with the result.

The backend handles `inspectLiveView` itself.

## Deployment

The demo uses one shared token. For deployment, serve the backend over HTTPS.
Authenticate each user.
Return a stable user ID from the authorizer so the backend can check session ownership.

The [session service](../examples/server/sessions.js) keeps its records in one process.

| Limit                             | Default                        |
| --------------------------------- | ------------------------------ |
| Active sessions                   | 20                             |
| Session lease                     | 90 seconds, renewed by the SDK |
| Maximum session duration          | 30 minutes from reservation    |
| WHIP and Signaling token lifetime | 10 minutes                     |
| Cleanup interval                  | 10 seconds                     |

The backend checks for expired sessions and retries unconfirmed stops at each cleanup interval.
A restart loses the records. Persist session and agent IDs so cleanup can resume after a restart.
Route callbacks to the process that owns the session or share the records across processes.
