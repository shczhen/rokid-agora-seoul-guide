**English** | [简体中文](README.zh-CN.md) | [한국어](README.ko.md)

# Rokid × Agora Seoul Guide

![Seoul Guide cover with Namsan Tower](docs/images/cover/cover.jpg)

Build a voice travel guide for Seoul that runs on Rokid Glasses. The wearer talks to the guide in English and can interrupt it at any time. Live captions appear on the lens. The wearer can share a photo of a sign or a menu and ask about it.

| Ready                                                                          | Photo received                                                                                              | The guide answers                                                                                |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| ![Ready screen with Let’s talk selected](docs/images/seoul-guide/01-ready.png) | ![Call screen that shows Photo received. Ask your question.](docs/images/seoul-guide/03-photo-received.png) | ![Guide caption that says Tteokbokki is 4,000 won.](docs/images/seoul-guide/05-snack-answer.png) |

Screenshots: Rokid Ink simulator.

## What you build

- **Voice with interruption.** The glasses send microphone audio to Agora Conversational AI and play the reply. The wearer can speak while the guide is speaking.
- **Live captions.** The lens shows the words of the wearer and the guide as they are spoken. The wearer can page back through earlier turns.
- **Photo questions.** The wearer selects **Take photo**, then asks a question about the photo.
- **Live view (optional).** With the Gemini Live profile, the wearer turns the camera on once. The guide looks at the current view each time a question needs it.
- **Walking directions (optional demonstration).** “How do I walk to Deoksugung Palace?” puts a map, the next turn, and the remaining distance on the lens.

## How it works

The project has three parts. The glasses app is an AIUI Agent that runs on the Rokid Ink runtime. The session backend is a Node.js service that you run. Agora carries the audio and runs the cloud voice agent.

```mermaid
flowchart LR
    G[Rokid Glasses app]
    B[Session backend]
    subgraph Agora
        R[RTC channel<br/>realtime audio]
        C[Conversational AI agent<br/>speech recognition → language model → voice]
        S[Signaling<br/>realtime messages]
    end
    G <-->|Audio over WHIP| R
    R <-->|The agent joins the channel| C
    G <-->|Captions and photos| S
    S <--> C
    G -->|Start session, get tokens| B
    B -->|Start and stop the agent| C
```

- **Credentials.** The backend holds the App Certificate. It issues short-lived tokens for audio and Signaling, and starts and stops the cloud agent. The app package contains only the backend token.
- **Captions.** An Agent Worker in the glasses app signs in to Agora Signaling. The cloud agent publishes the text of each turn there while it is spoken, and the Worker passes the text to the page.
- **Photos.** The glasses shrink each photo to a JPEG of about 23 KB and send it over the same Signaling connection. The agent confirms that it received the photo. The model gets the photo together with the next thing that the wearer says. The backend does not handle photos.
- **Models.** The default `seoul-guide` profile uses Agora presets: Deepgram Nova-3 for speech recognition, OpenAI GPT-4o mini for the language model, and MiniMax Speech 2.6 Turbo for the voice. You do not need vendor API keys or an Agent Studio pipeline for this profile.

### Why Agora

A voice guide feels natural only when the reply starts quickly and the wearer can interrupt it. Agora supplies the parts that do this, so the glasses app stays small.

- **RTC (Real-Time Communication)** is Agora’s network for live audio and video. Participants join a channel and hear each other with a delay short enough for conversation. The glasses and the guide are two participants in one channel. [RTC documentation](https://docs.agora.io/en/realtime-media/rtc?utm_source=github&utm_medium=referral&utm_campaign=rokid_hackathon_korea_20261206&utm_content=readme_rtc_docs_v1)
- **Conversational AI** is a cloud agent that joins the channel as the second participant. It listens, runs speech recognition, the language model, and speech synthesis, and speaks the reply into the channel. When the wearer starts to speak, it stops its reply. The glasses run no models. [Conversational AI documentation](https://docs.agora.io/en/ai?utm_source=github&utm_medium=referral&utm_campaign=rokid_hackathon_korea_20261206&utm_content=readme_convoai_docs_v1)
- **WHIP (WebRTC-HTTP Ingestion Protocol)** is a standard way to start a WebRTC connection with one HTTP request. The Rokid Ink runtime has a WHIP client built in, and Agora accepts WHIP with audio in both directions. The glasses join the channel without an Agora SDK in the app.

## Before you start

| You need                                                            | Notes                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rokid Glasses and an Android phone                                  | Pair the glasses in the Hi Rokid app from Google Play. Sign in with a Rokid Global account.                                                                                                                                                                                                                                                                             |
| [Rokid AIUI Studio Global](https://aiui-global.rokid.com/)          | Use the same Rokid Global account as in Hi Rokid.                                                                                                                                                                                                                                                                                                                       |
| An Agora Global project                                             | Enable Conversational AI, Signaling, and duplex WHIP for the project.                                                                                                                                                                                                                                                                                                   |
| A computer for the backend                                          | Node.js 22.12 or later. This setup is for development: the glasses reach your computer on port `8787`, for example on the same Wi-Fi. For real users, run the backend on a server with HTTPS. See [Deployment](docs/backend.md#deployment).                                                                                                                             |
| [Agora Skills](https://github.com/AgoraIO/skills) and the Agora CLI | Agora’s toolkit for building realtime conversational AI with a coding assistant. The CLI signs in and selects the Agora project. Docs: [Agora AI Developer Toolkit](https://docs.agora.io/en/introduction/start-with-ai?utm_source=github&utm_medium=referral&utm_campaign=rokid_hackathon_korea_20261206&utm_content=readme_ai_toolkit_v1#agora-ai-developer-toolkit). |

To build the guide with a coding agent instead of by hand, give the agent the [developer init prompt](docs/init-prompt.md).

## 1. Start the backend

1. Clone this repository. Install dependencies and create the two local configuration files.

   ```sh
   npm ci
   cp examples/server/.env.example examples/server/.env
   cp examples/agent/configuration.js examples/agent/configuration.local.js
   ```

2. Sign in to Agora and select your project.

   ```sh
   agora login --region global
   agora project list
   agora project use <project-name>
   agora project doctor
   ```

3. Edit `examples/server/.env`.
   - Set `AGORA_APP_ID` and `AGORA_APP_CERTIFICATE` to the values of your project.
   - Run `openssl rand -hex 24` and set `BACKEND_API_TOKEN` to the output.
   - Keep `AGORA_AGENT_PROFILE=seoul-guide`.

4. Edit `examples/agent/configuration.local.js`.
   - Set `backendURL` to the address of the backend computer, including port `8787`. Example: `http://192.168.1.20:8787`.
   - In `authorization()`, put the same `BACKEND_API_TOKEN` after `Bearer `.

5. Start the backend and leave it running.

   ```sh
   npm run example:server
   ```

> Keep the App Certificate on the backend. A configured AIX package contains the backend token, so treat the package as private.

## 2. Build and sync the glasses app

1. Build the AIX package. The script copies the glasses SDK into the app and runs Rokid’s AIX CLI.

   ```sh
   npm run example:pack
   ```

   The output is a file such as `seoul-guide-20261215-100925.aix`. Each build gets a new file name. To choose the path yourself, run `npm run example:pack -- /path/to/package.aix`.

2. Open [Rokid AIUI Studio Global](https://aiui-global.rokid.com/) and create an agent named **Seoul Guide**.
3. Open the **Device Debug** tab of the agent. Select **Upload AIX package** and choose the file from step 1. The upload saves the build, and Studio increases the **Version** number.

   > Do not select **Repackage and Save**. It builds a package from the project source in Studio and replaces your upload.

4. Wear the glasses. In the Hi Rokid app, open **Home**, tap **Setting** beside the name of the glasses, and go to **Developer → AIUI**. Tap **Update glasses resources**. Hi Rokid shows **Update command sent to glasses**. Wait about 20 seconds for the download.
5. Say “Hi Rokid, open Seoul Guide.” The Ready screen shows **Seoul Guide**.

> The first build writes the identity of the app to `examples/agent/.aix/agent-id`. Later builds read this file, so they update the same app.

> Upload each build under a new file name. Studio keeps the checksum of the first file that it received under a name. If you upload a different package with the same name, the glasses download it, reject it, and keep the old build.

> If your glasses are connected to the computer over ADB, you can install without Studio: run `npx aix install <file>.aix`. See Rokid’s [command-line device guide](https://open.rokid.com/aiui/guide/debug/cli_device_debug?lang=en-US).

## 3. Talk to the guide

The glasses have a touchpad on the temple. Swipe to move the `>` cursor. Tap once to select. Double-tap to exit the app.

1. Tap **Let’s talk**. Allow microphone access. Wait for the greeting: “Hi, I’m Seoul Guide. What are you curious about?”
2. Ask a question in English. The label beside Namsan Tower shows **Listening**, **Thinking**, or **Speaking**. You can speak while the guide is speaking.
3. Read the captions on the lens. To read earlier turns, move the cursor to **Captions** and tap. Swipe to turn pages. Tap **Back to live** to follow new words again.
4. Face a sign or a menu. Move the cursor to **Take photo** and tap. Keep the subject in view while the lens shows **Taking photo…**. Allow camera access if the glasses ask.
5. When **Photo received. Ask your question.** appears, ask about the subject. If **Photo is too dark. Try again.** appears, face a well-lit subject and tap again.
6. To end the call and keep reading its captions, move the cursor to **End** and tap. To leave Seoul Guide, double-tap.

Three things to try:

- Face a poster and take a photo. Ask “Which words on this poster tell me who made it?” Compare the answer with what you can read.
- Say “I like handmade ceramics. How do I ask the maker in Korean whether I can try the pottery wheel?” The guide gives a Korean phrase and its English meaning.
- Say “Help me tell my friend in Korean that we’ll meet at the entrance at three.” While the guide is speaking, say “Actually, four. Same place.” The new message uses four o’clock and the same entrance.

## 4. Optional: Live view with Gemini Live

The `gemini-live` profile replaces the three default models with Gemini Live for realtime voice. **Take photo** becomes **Live view**. The wearer turns the camera on once and can ask about a scene that changes.

This profile has not been tested on the glasses. It was tested in the Rokid Ink simulator and with the cloud agent.

To try it, set three values in `examples/server/.env`: `AGORA_AGENT_PROFILE=gemini-live`, `GEMINI_API_KEY` with a [Google AI Studio key](https://aistudio.google.com/apikey), and `VOICE_TOOLS_PUBLIC_URL` with a public HTTPS address of the backend. Then follow the steps in the [Gemini Live guide](docs/gemini-live.md).

## 5. Optional: Walking directions

Ask “How do I walk to Deoksugung Palace?” and the lens shows a map, the next turn, and the remaining distance. Captions continue, and you can ask other questions.

![Navigation view with a map, a turn arrow, and 80 m to the next turn](docs/images/seoul-guide/08-walk.png)

This part is a demonstration. Every route starts at Gwanghwamun Square, and the app moves along the route by itself. It does not follow the position of the wearer, and it gives walking routes only.

To try it, set `VOICE_TOOLS_PUBLIC_URL` in `examples/server/.env` and set `directions: true` in `examples/agent/configuration.local.js`. Restart the backend, then build and sync the glasses app again. [Walking directions](docs/backend.md#walking-directions) has the full steps and the limits.

### Other map services

The demonstration uses free OpenStreetMap services: Nominatim for place search, Valhalla for routes, and OpenFreeMap for the map on the lens. All three calls are in [directions.js](examples/server/directions.js), so you can replace them. None of the services below is tested with this project.

| You want                                    | Services to look at                                                               |
| ------------------------------------------- | --------------------------------------------------------------------------------- |
| Subway and bus routes in Korea              | TMAP or ODsay. Both need an API key.                                              |
| Korean place names and addresses            | Kakao Local or Naver Maps. Both need an API key.                                  |
| One provider for many countries             | Google Maps Platform or Mapbox. Check their coverage of Korea before you choose.  |
| The same data without public request limits | Your own Nominatim and Valhalla servers, with your own vector tiles for the lens. |

The lens map draws vector tiles. A provider that gives only image tiles can supply routes, but not the map.

## Make it yours

- **Greeting and role.** Edit [seoul-guide-prompt.js](examples/server/seoul-guide-prompt.js). Restart the backend and start a new call to hear the change.
- **Models and voice.** The `seoul-guide`, `gemini-live` and `shengwang` profiles are in [agora.js](examples/server/agora.js). See [Backend setup](docs/backend.md).
- **Glasses interface.** The call page is [index.ink](examples/agent/pages/call/index.ink). Rebuild and sync the app after a change.
- **Uplink bitrate.** `audioProfile` in `configuration.local.js` limits the microphone bitrate. The default `low-bandwidth` uses 24 kb/s. See the [API reference](docs/api.md).

## If something does not work

| What you see                                        | What to check                                                                                                                                                                                  |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The glasses cannot find Seoul Guide                 | Confirm that Hi Rokid and Studio use the same Rokid Global account. Confirm that the **Device Debug** tab shows the saved build. Update the glasses resource again while you wear the glasses. |
| **Unable to reach the service. Try again later.**   | Confirm that the backend is running. Confirm that `backendURL` is reachable from the glasses and that both tokens match.                                                                       |
| The screen stays on **Connecting**                  | Read the backend log. Check the App ID, the App Certificate, and that Conversational AI and duplex WHIP are enabled for the project.                                                           |
| **Live text unavailable. You can still talk**       | Confirm that Signaling is enabled for the Agora project. End the call and start a new one.                                                                                                     |
| **Live view** does not appear in the Gemini profile | Set `VOICE_TOOLS_PUBLIC_URL` and restart the backend. Start a new call.                                                                                                                        |
| **Photos unavailable right now. Try again.**        | The Signaling connection is not ready. Wait a few seconds and take the photo again. If it fails again, end the call and start a new one.                                                       |
| The glasses still run the old build                 | Upload the package again under a new file name. Open **Device Debug** and compare **File MD5** in the package information with the MD5 of your file. Do not select **Repackage and Save**.     |
| The call ends                                       | The backend stops a call after 30 minutes. Start a new call.                                                                                                                                   |

More cases are in [Troubleshooting](docs/troubleshooting.md).

## Check the source

```sh
npm run check
```

The command runs the unit tests, the type check, and the format check. The SDK documentation is in [docs](docs/README.md).

## Credits

The glasses app is based on the [Agora AIUI SDK](https://github.com/yodaos-project/agora-aiui-sdk). The package is built with the [Rokid AIUI skill](https://github.com/yodaos-project/AIUI/tree/main/skills/aiui-dev) and the AIX CLI. The code is under the [MIT License](LICENSE).
