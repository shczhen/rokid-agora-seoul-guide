# Rokid × Agora Seoul Guide

Talk to an English-speaking Seoul guide through Rokid glasses. Follow a detail that catches your eye, ask a practical question, or have the guide speak to someone in Korean. Share a photo when you want to ask about something in front of you. With the Gemini Live profile, turn on the camera once and ask about a changing scene. The glasses use Rokid’s native WHIP session for audio. Agora Signaling delivers live captions.

To build the guide with a coding agent, give it the [developer init prompt](docs/init-prompt.md).

To customize what the wearer hears, edit the greeting and role in [seoul-guide-prompt.js](examples/server/seoul-guide-prompt.js). Restart the backend and start a new call to hear the change.

## Start the backend

You need Node.js 22+, Google Chrome on the backend computer, and an Agora Global project with Conversational AI, Signaling and duplex WHIP enabled. The glasses must be able to reach the backend.

1. Install dependencies and create local configuration files.

   ```sh
   npm ci
   cp examples/server/.env.example examples/server/.env
   cp examples/agent/configuration.js examples/agent/configuration.local.js
   ```

2. Select the project with the [Agora Skills and CLI](https://github.com/AgoraIO/skills).

   ```sh
   agora login --region global
   agora project list
   agora project use <project-name>
   agora project doctor
   ```

3. Set `AGORA_APP_ID` and `AGORA_APP_CERTIFICATE` in `examples/server/.env`. Generate a demo token with `openssl rand -hex 24` and set `BACKEND_API_TOKEN` to it. The `seoul-guide` profile selects the speech and vision-capable models in [agora.js](examples/server/agora.js). It works without an AI Studio pipeline ID. Set `CAPTION_CHROME_PATH` if Chrome is installed in a custom location.
4. In `examples/agent/configuration.local.js`, set `backendURL` to the backend’s reachable address, including port `8787`. Put the same demo token after `Bearer ` in `authorization()`. Keep the App Certificate on the backend. Treat a configured AIX as private because it contains the demo token.
5. Run `npm run example:server` and leave it running.

### Use Gemini Live for the guide

Use Gemini Live for realtime voice with interruption and captions. With **Live view** enabled, point the glasses at a sign and ask about it. Turn toward a different sign and ask again in the same call.

1. In `examples/server/.env`, set `AGORA_AGENT_PROFILE=gemini-live` and `GEMINI_API_KEY`. Use a server-side [Google AI Studio key](https://aistudio.google.com/apikey) with access to the Live and image models.
2. Set `VOICE_TOOLS_PUBLIC_URL` to the public HTTPS base URL of this backend. Agora must be able to POST to `/voice/sessions/<session-id>/tools/invoke` at that address. The backend issues a separate callback credential for each session. The glasses can keep using their LAN address. With the callback URL unset, the app offers voice and captions.
3. Restart the backend. Install this branch’s glasses build and start a new call. Select **Live view** and wait for **Live view on**. Select **Camera off** to stop sharing while you keep talking.

The [Gemini Live recipe](docs/gemini-live.md) includes sample questions, screenshots, and instructions for testing two changing signs. To use the original single-photo guide, set `AGORA_AGENT_PROFILE=seoul-guide` and restart the backend.

## Sync and try it

1. Run `npm run example:pack`. The script prepares the glasses SDK and builds `seoul-guide.aix` with Rokid’s AIX CLI. To choose an output path, run `npm run example:pack -- /path/to/seoul-guide.aix`.
   Keep `examples/agent/.aix/agent-id` for updates to the same app. When updating a previously installed build from a fresh checkout, copy its `agent_id` from `META-INF/aix/manifest.json` in the previous AIX into that file before packing.
2. Open [Rokid AIUI Studio Global](https://aiui-global.rokid.com/). Upload the AIX to your agent and build the test version. Sign in to the Android Hi Rokid app with the same Global account and sync the agent to your paired glasses.
3. Open Seoul Guide and activate **Let’s talk**. Allow microphone access and wait for the greeting. The label beside Namsan Tower shows when the guide is listening or speaking.
   Ask a question in English. Captions follow the conversation automatically. To review them, swipe until the `>` cursor points to **Captions**, then tap. Swipe to turn pages. Tap once anywhere in the reader to return to the latest words and follow new replies.
4. In the default `seoul-guide` profile, face a sign or menu during the call. With the cursor on **Take photo**, tap the temple touchpad once. Keep the subject in view while the glasses show **Taking photo…**. Allow camera access if prompted.
5. When **Photo received. Ask your question.** appears, ask about the subject. If **Photo is too dark. Try again.** appears, face a well-lit subject and tap again.
6. Double-tap the temple touchpad to exit Seoul Guide. To finish the call and keep reading its captions, swipe to **End** and tap once.

The glasses template uses Rokid's native camera context. To run the earlier Web ImageCapture flow, select `cameraCapture: 'image-capture'` in the local glasses configuration and rebuild. To compare that flow before and during audio, also set `photoFirstTrial: true` before rebuilding.

Run `npm run check` to validate the source. The glasses app is based on [Lily’s Rokid integration](https://github.com/qiuyanli1990/rokid-agora) and uses the [Rokid AIUI skill](https://github.com/yodaos-project/AIUI/tree/main/skills/aiui-dev).
