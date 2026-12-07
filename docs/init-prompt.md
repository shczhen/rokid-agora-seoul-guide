Use [Agora Skills](https://github.com/AgoraIO/skills) and the Agora CLI to connect Agora ConvoAI to Rokid Glasses. Name the agent **Seoul Guide**. I want to say “Hi Rokid, open Seoul Guide” and see the app open in English.

Start from the Seoul Guide recipe supplied by the organizers. It uses the glasses call flow from [Lily’s Rokid example](https://github.com/qiuyanli1990/rokid-agora). Follow the ConvoAI example in Agora Skills to configure the agent in code. Set speech recognition to US English. Use English for the interface and the conversation with the wearer. Caption each utterance in the language spoken. When I ask how to say something, give me a polite Korean phrase and its brief English meaning. When I ask you to speak to someone for me, say just the Korean message and pause.

Customize the guide’s runtime system prompt and greeting in `examples/server/seoul-guide-prompt.js`. Use a short greeting that lets me choose the topic. Make the guide curious about what catches my attention in Seoul. If I am interested in ceramics, for example, help me look more closely or ask the maker a question. Speak in one or two short sentences at a time. Follow a change of subject immediately. When I correct a plan, use the new detail and keep the parts that still apply. [Recipe role definition](../examples/server/seoul-guide-prompt.js)

Let me start with voice alone. During a call, I can choose “Take photo” to share what I am looking at. Enable text and image input for the agent. Acknowledge the photo on the glasses after it reaches the agent. Use the photo my question refers to. If I move to a new place or object, use a previous photo only when I refer back to it. If the answer depends on a detail you cannot read, ask what it says or invite a closer photo.

Use the session service provided by the organizers if one is available. The service holds the App Certificate, issues temporary credentials, and starts and stops calls. When setting up the service, use the Agora CLI to sign in to the global region and bind the test project. Start one real agent, verify that its status is RUNNING, then end the session. Use the inline ConvoAI configuration without a Studio pipeline ID.

From the Ready screen, one tap on the glasses temple should start exactly one call. Verify the simulator’s temple Tap control and the on-screen button separately. On the glasses, confirm that you hear the greeting.

Show live captions on the lens during the call. Identify which words I said and which words the guide said. Have the session service subscribe to Agora Signaling and relay partial and final text for each turn. The glasses should keep one caption request open and request the next update as soon as the service replies. If live text is unavailable, keep the audio running and show completed turns from the session history. Say “I like live music” slowly. Check that the first words appear before I finish, then check the guide’s reply.

Package the project with the [Rokid AIUI Skill](https://github.com/yodaos-project/AIUI/tree/main/skills/aiui-dev). Check that the package downloaded from Rokid Studio still contains the glasses SDK.

Use any of these checks, in any order. Replace the object, person, or plans with something from the room. For the correction, keep both turns in the same call.

- Face a poster and tap “Take photo”. Wait for “Photo received. Ask your question.” Then ask, “Which words on this poster tell me who made it?” Check the answer against what you can actually read.
- Say, “I like handmade ceramics. How do I ask the maker in Korean whether I can try the pottery wheel?” Listen for a phrase you could say aloud and its English meaning.
- Say, “Help me tell my friend in Korean that we’ll meet at the entrance at three.” While the guide is speaking, say “Actually, four. Same place.” Listen for four o’clock and the same entrance in the revised message.

After the single-photo guide works, try the [Gemini Live recipe](gemini-live.md) for realtime voice with a changing camera view. Enable the `gemini-live` profile and configure the public HTTPS tool callback on the backend. Give the wearer an explicit Live view control. Start a call, share the view, read two different signs without another shutter press, then turn off the camera and keep talking.
