// Copy this template to configuration.local.js and fill in the two marked values.
// Never put AGORA_APP_CERTIFICATE or cloud vendor API keys in the glasses app.
export default {
  // The address of the backend, as the glasses reach it.
  backendURL: 'http://YOUR_LAN_SERVER_IP:8787',
  async authorization() {
    // The same token as BACKEND_API_TOKEN in examples/server/.env.
    return 'Bearer REPLACE_WITH_BACKEND_API_TOKEN';
  },
  // Microphone uplink. 'low-bandwidth' is 24 kb/s. Also: 'ultralow-bandwidth', 'default'.
  audioProfile: 'low-bandwidth',
  // Optional. Walking directions with a map on the lens. A demonstration: every route starts at
  // directionsStart (Gwanghwamun Square) and the app walks it for you, directionsWalkSpeed metres
  // a second. Enable after the backend sets VOICE_TOOLS_PUBLIC_URL.
  directions: false,
  directionsStart: { latitude: 37.5759, longitude: 126.9769 },
  directionsWalkSpeed: 6,
};
