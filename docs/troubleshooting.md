# Troubleshooting Seoul Guide

## The app is missing or still shows an older build

Check that Hi Rokid and Studio use the same Rokid Global account. In **Device Debug**, check the
uploaded package and version. Give each build a new filename. Wear the glasses and select
**Update glasses resources** in Hi Rokid. See the [installation steps](../README.md).

## Let’s talk fails or stays on Connecting

Start `npm run example:server` and watch for `http.request` when you tap **Let’s talk**.

- **No request.** Check `backendURL` in `examples/agent/configuration.local.js`. Use the
  computer's LAN address and port. On the glasses, `localhost` refers to the glasses.
  Check Wi-Fi and the firewall. Rebuild and sync after changing app settings.
- **401 on `/voice/sessions`.** Make sure `authorization()` returns `Bearer ` followed by
  the server's `BACKEND_API_TOKEN`. Restart the backend after editing `.env`.
- **201 but no `/start`.** Allow microphone access. Check that the Agora project has duplex
  WHIP enabled and that `AGORA_WHIP_BASE_URL` matches the project.
- **502 on `/start`.** Find `agent.start_failed` for the session. Check the upstream status,
  App ID, App Certificate, area and Conversational AI access.

## Captions lag or photos are unavailable

Choose **Back to live** if you are reading earlier turns. If only completed turns appear, the
app may be reading history while it waits for RTM. Confirm that the project has Signaling enabled.
End the call and try again. **Take photo** needs an active RTM connection even if history is visible.

Allow camera access and face a well-lit subject. Keep it in view while **Taking photo…** appears.
Wait for **Photo received. Ask your question.** before speaking. If the glasses report that
photos need a newer system, update the glasses software.

## The guide cannot show a route

If reservation fails with `LOCAL_TOOLS_UNAVAILABLE`, set the [public tool URL](backend.md#public-tool-url)
or disable `directions` in the app. If the call starts but the map never opens, check for
`/tools/invoke` and then `/route` in the backend log. For `PLACE_NOT_FOUND`, try a nearby landmark
and include the district. The demo advances automatically from a fixed start.

## Live view is missing

Gemini Live was not tested on the glasses. The `gemini-live` profile needs `GEMINI_API_KEY`.
Without `VOICE_TOOLS_PUBLIC_URL` the server offers voice and captions only.
Restart the backend and start a new call after changing the [configuration](backend.md#setup).

## A call ends unexpectedly

Check the last `/renew` response. The server expires a lease after 90 seconds without renewal.
Sessions end after 30 minutes at most. The cloud agent also has a 60-second idle timeout.

For a support report, include the time and time zone, the steps, `sessionId` and, if available,
`agentId` from `agent.started`. Leave out tokens, certificates, model keys and images.
