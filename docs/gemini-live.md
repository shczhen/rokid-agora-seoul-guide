# See a changing sign with Seoul Guide

This profile has not been tested on the glasses. It was tested in the Rokid Ink simulator and with the cloud agent.

Start a call, turn on **Live view** once, and ask a question while looking at a sign. Turn to another sign and ask “What about this one?” The guide can read the new sign in the same conversation.

## Run it

1. Complete [Start the backend](../README.md#1-start-the-backend). Use the glasses package built from the same checkout as the backend.
2. In `examples/server/.env`, set the following values. Keep the Google key in the backend environment.

   ```dotenv
   AGORA_AGENT_PROFILE=gemini-live
   GEMINI_API_KEY=<your Google AI Studio key>
   VOICE_TOOLS_PUBLIC_URL=https://<your backend's public hostname>
   ```

   Forward HTTPS requests for `POST /voice/sessions/<session-id>/tools/invoke` to the running backend. Preserve the path, JSON body, and Authorization header. Agora uses this URL for tool calls. The `backendURL` in the glasses package is the address the glasses use. An organizer can provide both addresses. When the public callback is absent, the guide starts in voice-only mode.

3. Start or restart the backend with `npm run example:server`. Build and [sync the glasses app](../README.md#2-build-and-sync-the-glasses-app) if the installed version predates Live view.
4. Open Seoul Guide and tap **Let’s talk**. Ask “How do I ask for directions in Korean?” You can interrupt the guide with a follow-up.
5. Select **Live view**. Show [the first card](images/gemini-live/card-a.png) and wait for **Live view on**. Ask “What does this sign say?” and compare the spoken answer with the sign.
6. Switch to [the second card](images/gemini-live/card-b.png). Hold it steady for a few seconds. Ask “What does this one say now?” Check that the guide reads the new text. You can also write your own gate numbers on paper.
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

The default pair is `models/gemini-3.8-live` for voice and `gemini-3.5-flash-lite` for reading a frame. Set `GEMINI_LIVE_MODEL` to select a supported Agora voice model and `GEMINI_VISION_MODEL` to select a Google model that accepts images with `generateContent`. Check both models’ access and quota for your Google project. [Agora Gemini Live adapter](https://docs.agora.io/en/ai/models/mllm/gemini) · [Google image understanding](https://aistudio.google.com/docs/image-understanding)

## Two signs in one live call

A desktop RTC participant played two English questions into one Agora ConvoAI session. The test client uploaded two different number cards through the glasses frame endpoint. Each question triggered a separate tool callback. The participant received Gemini’s reply as remote audio and through the caption service. The numbers appeared only in the images.

| First sign                                                                  | Second sign                                                                  |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| ![First card showing 0793](images/gemini-live/card-a.png)                   | ![Second card showing 5264](images/gemini-live/card-b.png)                   |
| ![Guide caption reading 0, 7, 9, 3](images/gemini-live/05-first-answer.png) | ![Guide caption reading 5, 2, 6, 4](images/gemini-live/06-second-answer.png) |

The two lens images above replay the [recorded captions](images/gemini-live/rtc-turns.json) in the Ink simulator. To check the physical camera and lens, repeat steps 5 and 6 with the glasses.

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
