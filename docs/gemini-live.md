# See a changing sign with Seoul Guide

Start a call, turn on **Live view** once, and ask a question while looking at a sign. Turn to another sign and ask “What about this one?” The guide can read the new sign in the same conversation.

## Run it

1. Complete [Start the backend](../README.md#start-the-backend). Use the glasses package built from the same checkout as the backend.
2. In `examples/server/.env`, set the following values. Keep the Google key in the backend environment.

   ```dotenv
   AGORA_AGENT_PROFILE=gemini-live
   GEMINI_API_KEY=<your Google AI Studio key>
   VOICE_TOOLS_PUBLIC_URL=https://<your backend's public hostname>
   ```

   Forward HTTPS requests for `POST /voice/sessions/<session-id>/tools/invoke` to the running backend. Preserve the path, JSON body, and Authorization header. Agora uses this URL for tool calls. The `backendURL` in the glasses package is the address the glasses use. An organizer can provide both addresses. When the public callback is absent, the guide starts in voice-only mode.

3. Start or restart the backend with `npm run example:server`. Build and [sync the glasses app](../README.md#sync-and-try-it) if the installed version predates Live view.
4. Open Seoul Guide and tap **Let’s talk**. Ask “How do I ask for directions in Korean?” You can interrupt the guide with a follow-up.
5. Select **Live view**. Face the first sign and wait for **Live view on**. Ask “What does this sign say?” and compare the spoken answer with the sign.
6. Face a second sign with different text. Hold it steady for a few seconds. Ask “What does this one say now?” Check that the guide reads the new text. For a tabletop demo, write two different gate numbers on two cards.
7. Select **Camera off**. The microphone stays on. Show a third card and ask about the new number. The guide should ask you to share the view. You can still ask it to translate something you already discussed.
8. Select **Captions** to read an earlier turn. Tap **Back to live** to follow new words. Double-tap the temple to end the call and exit.

## What runs where

The glasses send voice through Rokid’s native WHIP session. Agora ConvoAI runs Gemini Live for both sides of the spoken conversation. Agora Signaling relays live captions to the glasses.

```mermaid
flowchart LR
    G[Rokid glasses] <-->|Talk over WHIP| A[Agora ConvoAI + Gemini Live]
    G -->|Upload current frame| B[Session backend]
    A -->|Ask about the view| B
    B -->|Send frame and question| V[Gemini image model]
    V -->|Describe visible details| B
    B -->|Return tool result| A
```

While the wearer shares the camera, the glasses upload one compressed image at a time. They wait two seconds after each successful upload before capturing again. The backend keeps the newest frame in session memory. When Gemini Live needs to see something, it calls `inspectLiveView` with the wearer’s question. The backend sends the latest frame and question to the Google image model, then returns its findings to the ongoing voice turn. The frame expires after 12 seconds. Closing the view or the session discards it.

Set `GEMINI_LIVE_MODEL` to select a supported Agora voice model and `GEMINI_VISION_MODEL` to select a Google model that accepts images with `generateContent`. Check both models’ access and quota for your Google project. [Agora Gemini Live adapter](https://docs.agora.io/en/ai/models/mllm/gemini) · [Google image understanding](https://ai.google.dev/gemini-api/docs/image-understanding)

## Screenshots

The Ink simulator renders the glasses UI at 448 × 170. These captures use a local camera fixture and a scripted wearer question. The call controls and caption reader run the same page as the glasses.

| Start the call                                                            | Turn on Live view                                                           |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| ![Ready screen with Let’s talk selected](images/gemini-live/01-ready.png) | ![Active call with Live view selected](images/gemini-live/02-live-view.png) |

| Read a caption while the camera is on                                                              | Return from the caption reader                                                   |
| -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| ![Live view on and Camera off control under a wearer caption](images/gemini-live/03-camera-on.png) | ![Caption reader with Back to live selected](images/gemini-live/04-captions.png) |

To regenerate the images with Chrome and the Rokid Ink Web runtime:

```sh
npm run example:prepare
ink_dir=$(mktemp -d)
npm pack @yodaos-pkg/ink@0.21.1 --pack-destination "$ink_dir"
tar -xzf "$ink_dir"/*.tgz -C "$ink_dir"
INK_WEB_DIST="$ink_dir/package" INK_RECIPE_DIR=docs/images/gemini-live npm run test:ink
```
