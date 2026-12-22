[English](README.md) | [简体中文](README.zh-CN.md) | **한국어**

# Rokid × Agora Seoul Guide

![Seoul Guide 표지: 남산타워](docs/images/cover/cover.jpg)

Rokid Glasses에서 실행되는 서울 음성 가이드를 만듭니다. 착용자는 가이드와 영어로 대화하고, 언제든지 가이드의 말을 끊을 수 있습니다. 렌즈에는 실시간 자막이 표시됩니다. 착용자는 표지판이나 메뉴판을 사진으로 찍고 그 사진에 대해 질문할 수 있습니다.

| 준비 화면                                                              | 사진 수신                                                                                               | 가이드의 답변                                                                         |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| ![Let’s talk이 선택된 준비 화면](docs/images/seoul-guide/01-ready.png) | ![Photo received. Ask your question.이 표시된 통화 화면](docs/images/seoul-guide/03-photo-received.png) | ![가이드 자막: Tteokbokki is 4,000 won.](docs/images/seoul-guide/05-snack-answer.png) |

스크린샷은 Rokid Ink 시뮬레이터에서 캡처했습니다.

## 무엇을 만드나요

- **끼어들 수 있는 음성 대화.** 안경은 마이크 오디오를 Agora Conversational AI로 보내고 답변을 재생합니다. 가이드가 말하는 중에도 착용자가 말할 수 있습니다.
- **실시간 자막.** 렌즈는 착용자와 가이드의 말을 말하는 즉시 표시합니다. 착용자는 이전 대화를 페이지 단위로 다시 볼 수 있습니다.
- **사진 질문.** 착용자가 **Take photo**를 선택한 다음 사진에 대해 질문합니다.
- **Live view(선택 사항).** Gemini Live 프로필에서는 착용자가 카메라를 한 번만 켭니다. 질문에 화면이 필요할 때마다 가이드가 현재 시야를 확인합니다.
- **도보 길 안내(선택 사항, 데모).** “How do I walk to Deoksugung Palace?”라고 말하면 렌즈에 지도, 다음 회전, 남은 거리가 표시됩니다.

## 동작 방식

프로젝트는 세 부분으로 구성됩니다. 안경 앱은 Rokid Ink 런타임에서 실행되는 AIUI Agent입니다. 세션 백엔드는 직접 실행하는 Node.js 서비스입니다. Agora는 오디오를 전달하고 클라우드 음성 에이전트를 실행합니다.

```mermaid
flowchart LR
    G[Rokid Glasses 앱]
    B[세션 백엔드]
    subgraph Agora
        R[RTC 채널<br/>실시간 오디오]
        C[Conversational AI 에이전트<br/>음성 인식 → 언어 모델 → 음성 합성]
        S[Signaling<br/>실시간 메시지]
    end
    G <-->|WHIP으로 오디오 송수신| R
    R <-->|에이전트가 채널에 참여| C
    G <-->|자막과 사진| S
    S <--> C
    G -->|세션 시작, 토큰 발급| B
    B -->|에이전트 시작 및 중지| C
```

- **인증 정보.** 백엔드가 App Certificate를 보관합니다. 백엔드는 오디오와 Signaling에 쓰는 단기 토큰을 발급하고 클라우드 에이전트를 시작하고 중지합니다. 앱 패키지에는 백엔드 토큰만 들어 있습니다.
- **자막.** 안경 앱의 Agent Worker가 Agora Signaling에 로그인합니다. 클라우드 에이전트가 말하는 동안 각 턴의 텍스트를 Signaling에 게시하면 Worker가 텍스트를 페이지로 전달합니다.
- **사진.** 안경은 각 사진을 약 23 KB의 JPEG로 줄여 같은 Signaling 연결로 보냅니다. 에이전트는 사진을 받았음을 확인합니다. 모델은 착용자가 다음에 하는 말과 함께 사진을 받습니다. 백엔드는 사진을 처리하지 않습니다.
- **모델.** 기본 `seoul-guide` 프로필은 Agora 프리셋을 사용합니다. 음성 인식은 Deepgram Nova-3, 언어 모델은 OpenAI GPT-4o mini, 음성 합성은 MiniMax Speech 2.6 Turbo입니다. 이 프로필에는 모델 공급사의 API 키와 Agent Studio 파이프라인이 필요하지 않습니다.

### 왜 Agora인가요

음성 가이드가 자연스러우려면 답변이 빨리 시작되어야 하고, 착용자가 언제든지 말을 끊을 수 있어야 합니다. 이 부분을 Agora가 맡으므로 안경 앱은 작게 유지됩니다.

- **RTC(Real-Time Communication)** 는 실시간 오디오와 비디오를 전달하는 Agora의 네트워크입니다. 참여자들은 하나의 채널에 참여해 대화가 가능할 만큼 짧은 지연으로 서로의 소리를 듣습니다. 안경과 가이드는 같은 채널의 두 참여자입니다. [RTC 문서](https://docs.agora.io/en/realtime-media/rtc?utm_source=github&utm_medium=referral&utm_campaign=rokid_hackathon_korea_20261206&utm_content=readme_rtc_docs_v1)
- **Conversational AI**는 두 번째 참여자로 채널에 참여하는 클라우드 에이전트입니다. 착용자의 말을 듣고 음성 인식, 언어 모델, 음성 합성을 차례로 실행한 다음 답변을 채널에 말합니다. 착용자가 말을 시작하면 하던 답변을 멈춥니다. 안경에서는 모델을 실행하지 않습니다. [Conversational AI 문서](https://docs.agora.io/en/ai?utm_source=github&utm_medium=referral&utm_campaign=rokid_hackathon_korea_20261206&utm_content=readme_convoai_docs_v1)
- **WHIP(WebRTC-HTTP Ingestion Protocol)** 은 HTTP 요청 한 번으로 WebRTC 연결을 시작하는 표준 프로토콜입니다. Rokid Ink 런타임에는 WHIP 클라이언트가 내장되어 있고, Agora는 양방향 오디오 WHIP을 지원합니다. 그래서 안경 앱에 Agora SDK가 없어도 채널에 참여할 수 있습니다.

## 시작하기 전에

| 준비물                                                        | 설명                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rokid Glasses와 Android 휴대폰                                | Google Play의 Hi Rokid 앱에서 안경을 페어링합니다. Rokid Global 계정으로 로그인합니다.                                                                                                                                                                                                                                                                          |
| [Rokid AIUI Studio Global](https://aiui-global.rokid.com/)    | Hi Rokid와 같은 Rokid Global 계정을 사용합니다.                                                                                                                                                                                                                                                                                                                 |
| Agora Global 프로젝트                                         | 프로젝트에서 Conversational AI, Signaling, 양방향 WHIP을 활성화합니다.                                                                                                                                                                                                                                                                                          |
| 백엔드를 실행할 컴퓨터                                        | Node.js 22.12 이상이 필요합니다. 이 구성은 개발용입니다. 안경은 같은 Wi-Fi 등을 통해 이 컴퓨터의 `8787` 포트에 접속합니다. 실제 사용자에게 제공할 때는 HTTPS를 사용하는 서버에서 백엔드를 실행하세요. [Deployment](docs/backend.md#deployment)(영어)를 참고하세요.                                                                                              |
| [Agora Skills](https://github.com/AgoraIO/skills)와 Agora CLI | 코딩 어시스턴트와 함께 쓰는 Agora의 실시간 대화형 AI 개발 도구 모음입니다. CLI로 로그인하고 Agora 프로젝트를 선택합니다. 문서: [Agora AI Developer Toolkit](https://docs.agora.io/en/introduction/start-with-ai?utm_source=github&utm_medium=referral&utm_campaign=rokid_hackathon_korea_20261206&utm_content=readme_ai_toolkit_v1#agora-ai-developer-toolkit). |

직접 만들지 않고 코딩 에이전트에게 맡기려면, 에이전트에게 [개발자 초기 프롬프트](docs/init-prompt.md)를 전달하세요.

## 1. 백엔드 시작하기

1. 이 저장소를 클론합니다. 의존성을 설치하고 로컬 설정 파일 두 개를 만듭니다.

   ```sh
   npm ci
   cp examples/server/.env.example examples/server/.env
   cp examples/agent/configuration.js examples/agent/configuration.local.js
   ```

2. Agora에 로그인하고 프로젝트를 선택합니다.

   ```sh
   agora login --region global
   agora project list
   agora project use <project-name>
   agora project doctor
   ```

3. `examples/server/.env`를 수정합니다.
   - `AGORA_APP_ID`와 `AGORA_APP_CERTIFICATE`를 프로젝트의 값으로 설정합니다.
   - `openssl rand -hex 24`를 실행하고, 출력값을 `BACKEND_API_TOKEN`으로 설정합니다.
   - `AGORA_AGENT_PROFILE=seoul-guide`는 그대로 둡니다.

4. `examples/agent/configuration.local.js`를 수정합니다.
   - `backendURL`을 백엔드 컴퓨터의 주소로 설정합니다. 포트 `8787`을 포함합니다. 예: `http://192.168.1.20:8787`.
   - `authorization()`에서 `Bearer ` 뒤에 같은 `BACKEND_API_TOKEN`을 넣습니다.

5. 백엔드를 시작하고 계속 실행해 둡니다.

   ```sh
   npm run example:server
   ```

> App Certificate는 백엔드에만 보관하세요. 설정이 끝난 AIX 패키지에는 백엔드 토큰이 들어 있으므로, 패키지를 공개하지 마세요.

## 2. 안경 앱을 빌드하고 동기화하기

1. AIX 패키지를 빌드합니다. 스크립트가 안경 SDK를 앱에 복사하고 Rokid의 AIX CLI를 실행합니다.

   ```sh
   npm run example:pack
   ```

   출력 파일의 이름은 `seoul-guide-20261215-100925.aix`와 같은 형식입니다. 빌드할 때마다 파일 이름이 달라집니다. 경로를 직접 지정하려면 `npm run example:pack -- /path/to/package.aix`를 실행합니다.

2. [Rokid AIUI Studio Global](https://aiui-global.rokid.com/)을 열고 **Seoul Guide**라는 이름의 에이전트를 만듭니다.
3. 에이전트의 **Device Debug** 탭을 엽니다. **Upload AIX package**를 선택하고 1단계에서 만든 파일을 고릅니다. 업로드하면 빌드가 저장되고 Studio가 **Version** 번호를 올립니다.

   > **Repackage and Save**는 선택하지 마세요. 이 버튼은 Studio에 있는 프로젝트 소스로 패키지를 다시 만들어 업로드한 패키지를 대체합니다.

4. 안경을 착용합니다. Hi Rokid 앱에서 **Home**을 열고 안경 이름 옆의 **Setting**을 탭한 다음 **Developer → AIUI**로 이동합니다. **Update glasses resources**를 탭합니다. Hi Rokid에 **Update command sent to glasses**가 표시됩니다. 다운로드가 끝나도록 약 20초 동안 기다립니다.
5. “Hi Rokid, open Seoul Guide.”라고 말합니다. 준비 화면에 **Seoul Guide**가 표시됩니다.

> 첫 번째 빌드는 앱의 식별자를 `examples/agent/.aix/agent-id`에 기록합니다. 이후의 빌드는 이 파일을 읽으므로 같은 앱을 업데이트합니다.

> 업로드할 때마다 새 파일 이름을 사용하세요. Studio는 어떤 파일 이름으로 처음 받은 파일의 체크섬을 유지합니다. 같은 이름으로 다른 패키지를 업로드하면 안경은 패키지를 내려받은 뒤 거부하고 이전 빌드를 계속 사용합니다.

> 안경이 ADB로 컴퓨터에 연결되어 있으면 Studio 없이 설치할 수 있습니다. `npx aix install <file>.aix`를 실행하세요. Rokid의 [명령줄 실기기 디버깅 가이드](https://open.rokid.com/aiui/guide/debug/cli_device_debug?lang=en-US)를 참고하세요.

## 3. 가이드와 대화하기

안경 다리에 터치패드가 있습니다. 스와이프하면 `>` 커서가 이동합니다. 한 번 탭하면 선택합니다. 두 번 탭하면 앱을 종료합니다.

1. **Let’s talk**을 탭합니다. 마이크 사용을 허용합니다. 인사말을 기다립니다. “Hi, I’m Seoul Guide. What are you curious about?”
2. 영어로 질문합니다. 남산타워 아이콘 옆의 라벨이 **Listening**, **Thinking**, **Speaking** 중 하나를 표시합니다. 가이드가 말하는 중에도 말할 수 있습니다.
3. 렌즈에서 자막을 읽습니다. 이전 대화를 보려면 커서를 **Captions**로 옮기고 탭합니다. 스와이프하면 페이지가 넘어갑니다. **Back to live**를 탭하면 최신 자막으로 돌아갑니다.
4. 표지판이나 메뉴판을 바라봅니다. 커서를 **Take photo**로 옮기고 탭합니다. 렌즈에 **Taking photo…**가 표시되는 동안 대상을 계속 바라보세요. 안경이 요청하면 카메라 사용을 허용합니다.
5. **Photo received. Ask your question.**이 표시되면 대상에 대해 질문합니다. **Photo is too dark. Try again.**이 표시되면 밝은 곳의 대상을 바라보고 다시 탭합니다.
6. 통화를 끝내고 자막을 계속 읽으려면 커서를 **End**로 옮기고 탭합니다. Seoul Guide를 종료하려면 두 번 탭합니다.

다음 세 가지를 시도해 보세요.

- 포스터를 바라보고 사진을 찍습니다. “Which words on this poster tell me who made it?”라고 묻습니다. 답변을 실제로 읽을 수 있는 내용과 비교합니다.
- “I like handmade ceramics. How do I ask the maker in Korean whether I can try the pottery wheel?”이라고 말합니다. 가이드가 한국어 문장과 영어 뜻을 알려 줍니다.
- “Help me tell my friend in Korean that we’ll meet at the entrance at three.”라고 말합니다. 가이드가 말하는 중에 “Actually, four. Same place.”라고 말합니다. 새 문장은 네 시와 같은 입구를 사용합니다.

## 4. 선택 사항: Gemini Live로 Live view 사용하기

`gemini-live` 프로필은 기본 모델 세 개를 Gemini Live로 바꿔 실시간 음성을 제공합니다. **Take photo**가 **Live view**로 바뀝니다. 착용자는 카메라를 한 번만 켜고, 바뀌는 장면에 대해 질문할 수 있습니다.

이 프로필은 아직 안경에서 테스트하지 않았습니다. Rokid Ink 시뮬레이터와 클라우드 에이전트에서 테스트했습니다.

사용해 보려면 `examples/server/.env`에 세 가지 값을 설정합니다. `AGORA_AGENT_PROFILE=gemini-live`, [Google AI Studio 키](https://aistudio.google.com/apikey)를 넣은 `GEMINI_API_KEY`, 백엔드의 공개 HTTPS 주소를 넣은 `VOICE_TOOLS_PUBLIC_URL`입니다. 그런 다음 [Gemini Live 가이드](docs/gemini-live.md)(영어)의 단계를 따르세요.

## 5. 선택 사항: 도보 길 안내

“How do I walk to Deoksugung Palace?”라고 물으면 렌즈에 지도, 다음 회전, 남은 거리가 표시됩니다. 자막은 계속 표시되며, 다른 질문도 할 수 있습니다.

![지도, 회전 화살표, 다음 회전까지 80 m가 표시된 길 안내 화면](docs/images/seoul-guide/08-walk.png)

이 부분은 데모입니다. 모든 경로는 광화문광장에서 출발하고, 앱이 경로를 따라 스스로 이동합니다. 착용자의 실제 위치를 따라가지 않으며, 도보 경로만 제공합니다.

사용해 보려면 `examples/server/.env`에서 `VOICE_TOOLS_PUBLIC_URL`을 설정하고, `examples/agent/configuration.local.js`에서 `directions: true`로 설정합니다. 백엔드를 다시 시작한 다음 안경 앱을 다시 빌드하고 동기화합니다. 전체 단계와 제한 사항은 [Walking directions](docs/backend.md#walking-directions)(영어)를 참고하세요.

### 다른 지도 서비스

데모는 무료 OpenStreetMap 계열 서비스를 사용합니다. 장소 검색은 Nominatim, 경로는 Valhalla, 렌즈의 지도는 OpenFreeMap입니다. 세 가지 호출은 모두 [directions.js](examples/server/directions.js)에 있으므로 바꿀 수 있습니다. 아래 서비스는 이 프로젝트에서 테스트하지 않았습니다.

| 원하는 것                             | 살펴볼 서비스                                                                  |
| ------------------------------------- | ------------------------------------------------------------------------------ |
| 한국의 지하철과 버스 경로             | TMAP 또는 ODsay. 둘 다 API 키가 필요합니다.                                    |
| 한국의 장소 이름과 주소 검색          | Kakao Local 또는 Naver Maps. 둘 다 API 키가 필요합니다.                        |
| 여러 나라를 지원하는 하나의 서비스    | Google Maps Platform 또는 Mapbox. 선택하기 전에 한국 지원 범위를 확인하세요.   |
| 같은 데이터를 공개 서비스의 제한 없이 | Nominatim과 Valhalla를 직접 운영하고, 렌즈 지도용 벡터 타일도 직접 제공합니다. |

렌즈의 지도는 벡터 타일을 그립니다. 이미지 타일만 제공하는 서비스는 경로 계산에는 쓸 수 있지만 지도 표시에는 쓸 수 없습니다.

## 나만의 가이드로 바꾸기

- **인사말과 역할.** [seoul-guide-prompt.js](examples/server/seoul-guide-prompt.js)를 수정합니다. 백엔드를 다시 시작하고 새 통화를 시작하면 변경된 내용을 들을 수 있습니다.
- **모델과 음성.** `seoul-guide`, `gemini-live`, `shengwang` 프로필은 [agora.js](examples/server/agora.js)에 정의되어 있습니다. [백엔드 설정](docs/backend.md)(영어)을 참고하세요.
- **안경 화면.** 통화 페이지는 [index.ink](examples/agent/pages/call/index.ink)입니다. 수정한 뒤에는 앱을 다시 빌드하고 동기화하세요.
- **업링크 비트레이트.** `configuration.local.js`의 `audioProfile`이 마이크 비트레이트를 제한합니다. 기본값 `low-bandwidth`는 24 kb/s를 사용합니다. [API 레퍼런스](docs/api.md)(영어)를 참고하세요.

## 문제가 생겼을 때

| 보이는 현상                                       | 확인할 내용                                                                                                                                                                              |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 안경이 Seoul Guide를 찾지 못함                    | Hi Rokid와 Studio가 같은 Rokid Global 계정을 사용하는지 확인합니다. **Device Debug** 탭에 저장된 빌드가 표시되는지 확인합니다. 안경을 착용한 상태에서 안경 리소스를 다시 업데이트합니다. |
| **Unable to reach the service. Try again later.** | 백엔드가 실행 중인지 확인합니다. 안경에서 `backendURL`에 접속할 수 있는지, 두 곳의 토큰이 같은지 확인합니다.                                                                             |
| 화면이 **Connecting**에서 멈춤                    | 백엔드 로그를 확인합니다. App ID와 App Certificate를 확인하고, 프로젝트에서 Conversational AI와 양방향 WHIP이 활성화되어 있는지 확인합니다.                                              |
| **Live text unavailable. You can still talk**     | Agora 프로젝트에서 Signaling이 활성화되어 있는지 확인합니다. 통화를 종료하고 새 통화를 시작합니다.                                                                                       |
| Gemini 프로필에서 **Live view**가 보이지 않음     | `VOICE_TOOLS_PUBLIC_URL`을 설정하고 백엔드를 다시 시작합니다. 새 통화를 시작합니다.                                                                                                      |
| **Photos unavailable right now. Try again.**      | Signaling 연결이 아직 준비되지 않았습니다. 몇 초 기다린 다음 사진을 다시 찍습니다. 다시 실패하면 통화를 종료하고 새로 시작합니다.                                                        |
| 안경이 여전히 이전 빌드를 실행함                  | 새 파일 이름으로 패키지를 다시 업로드합니다. **Device Debug**를 열고 패키지 정보의 **File MD5**를 파일의 MD5와 비교합니다. **Repackage and Save**는 선택하지 마세요.                     |
| 통화가 종료됨                                     | 백엔드는 30분 후에 통화를 종료합니다. 새 통화를 시작하세요.                                                                                                                              |

더 많은 사례는 [Troubleshooting](docs/troubleshooting.md)(영어)에 있습니다.

## 소스 검사하기

```sh
npm run check
```

이 명령은 단위 테스트, 타입 검사, 포맷 검사를 실행합니다. SDK 문서는 [docs](docs/README.md)(영어)에 있습니다.

## 크레딧

안경 앱은 [Agora AIUI SDK](https://github.com/yodaos-project/agora-aiui-sdk)를 기반으로 합니다. 패키지는 [Rokid AIUI skill](https://github.com/yodaos-project/AIUI/tree/main/skills/aiui-dev)과 AIX CLI로 빌드합니다. 코드는 [MIT 라이선스](LICENSE)를 따릅니다.
