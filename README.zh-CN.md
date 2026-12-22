[English](README.md) | **简体中文** | [한국어](README.ko.md)

# Rokid × Agora Seoul Guide

![Seoul Guide 封面：南山塔](docs/images/cover/cover.jpg)

> 使用声网和 Rokid 国内账号？请直接看[国内版：使用声网和 Rokid 国内账号](#国内版使用声网和-rokid-国内账号)。国内版用普通话对话。

在 Rokid Glasses 上构建一个首尔语音向导。佩戴者用英语和向导对话，并且可以随时打断它。镜片上显示实时字幕。佩戴者可以拍下路牌或菜单，然后针对照片提问。

| 准备就绪                                                            | 收到照片                                                                                             | 向导回答                                                                           |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| ![选中 Let’s talk 的准备界面](docs/images/seoul-guide/01-ready.png) | ![显示 Photo received. Ask your question. 的通话界面](docs/images/seoul-guide/03-photo-received.png) | ![向导字幕：Tteokbokki is 4,000 won.](docs/images/seoul-guide/05-snack-answer.png) |

截图来自 Rokid Ink 模拟器。

## 你会做出什么

- **可打断的语音对话。** 眼镜把麦克风音频发给 Agora 对话式 AI（Conversational AI），并播放回答。向导说话时，佩戴者可以直接开口。
- **实时字幕。** 镜片随说话进度显示佩戴者和向导的文字。佩戴者可以翻页查看之前的对话。
- **拍照提问。** 佩戴者选择 **Take photo**，然后针对照片提问。
- **Live view（可选）。** 使用 Gemini Live 配置时，佩戴者只需打开一次摄像头。每当问题需要画面时，向导会查看当前视野。
- **步行导航（可选，演示用）。** 说 “How do I walk to Deoksugung Palace?”，镜片上会显示地图、下一个转弯和剩余距离。

## 工作原理

项目有三个部分。眼镜应用是运行在 Rokid Ink 运行时上的 AIUI Agent。会话后端是你自己运行的 Node.js 服务。Agora 负责传输音频，并运行云端语音智能体。

```mermaid
flowchart LR
    G[Rokid Glasses 应用]
    B[会话后端]
    subgraph Agora
        R[RTC 频道<br/>实时音频]
        C[对话式 AI 智能体<br/>语音识别 → 大模型 → 语音合成]
        S[Signaling<br/>实时消息]
    end
    G <-->|通过 WHIP 收发音频| R
    R <-->|智能体加入频道| C
    G <-->|字幕和照片| S
    S <--> C
    G -->|创建会话、获取 token| B
    B -->|启动和停止智能体| C
```

- **凭证。** 后端保存 App Certificate。后端签发音频和 Signaling 使用的短期 token，并启动和停止云端智能体。应用安装包里只有后端 token。
- **字幕。** 眼镜应用里的 Agent Worker 登录 Agora Signaling。云端智能体边说边把每一轮的文字发布到 Signaling，Worker 再把文字交给页面。
- **照片。** 眼镜把每张照片压缩成约 23 KB 的 JPEG，通过同一个 Signaling 连接发送。智能体会确认收到照片。模型会在佩戴者说下一句话时一起收到这张照片。后端不处理照片。
- **模型。** 默认的 `seoul-guide` 配置使用 Agora 预设：语音识别用 Deepgram Nova-3，大模型用 OpenAI GPT-4o mini，语音合成用 MiniMax Speech 2.6 Turbo。这个配置不需要模型厂商的 API key，也不需要 Agent Studio pipeline。

### 为什么用 Agora

语音向导要自然，回答必须来得快，佩戴者还要能随时打断。这些由 Agora 完成，所以眼镜应用可以很小。

- **RTC（实时音视频）** 是 Agora 传输实时音频和视频的网络。参与者加入同一个频道，互相听到对方，延迟短到可以正常对话。眼镜和向导就是同一个频道里的两个参与者。[RTC 文档](https://docs.agora.io/en/realtime-media/rtc?utm_source=github&utm_medium=referral&utm_campaign=rokid_hackathon_korea_20261206&utm_content=readme_rtc_docs_v1)
- **对话式 AI（Conversational AI）** 是一个云端智能体，它作为第二个参与者加入频道。它听佩戴者说话，依次运行语音识别、大模型和语音合成，再把回答说进频道。佩戴者一开口，它就停止正在说的回答。眼镜上不运行任何模型。[对话式 AI 文档](https://docs.agora.io/en/ai?utm_source=github&utm_medium=referral&utm_campaign=rokid_hackathon_korea_20261206&utm_content=readme_convoai_docs_v1)
- **WHIP（WebRTC-HTTP Ingestion Protocol）** 是一个标准协议，用一次 HTTP 请求建立 WebRTC 连接。Rokid Ink 运行时内置了 WHIP 客户端，Agora 支持双向音频的 WHIP。所以眼镜应用里不需要 Agora SDK，就能加入频道。

## 开始之前

| 需要准备                                                       | 说明                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Rokid Glasses 和一台 Android 手机                              | 在 Google Play 安装 Hi Rokid 应用并配对眼镜。使用 Rokid 国际站账号登录。                                                                                                                                                                                                                                                 |
| [Rokid AIUI Studio 国际站](https://aiui-global.rokid.com/)     | 使用和 Hi Rokid 相同的 Rokid 国际站账号。                                                                                                                                                                                                                                                                                |
| Agora 国际站项目                                               | 为项目开通 Conversational AI、Signaling 和双向 WHIP。                                                                                                                                                                                                                                                                    |
| 一台运行后端的电脑                                             | 需要 Node.js 22.12 或更高版本。这是开发调试用的做法：眼镜通过 `8787` 端口访问你的电脑，例如连接同一个 Wi-Fi。面向真实用户时，请把后端部署到带 HTTPS 的服务器上，见[部署](docs/backend.md#deployment)（英文）。                                                                                                           |
| [Agora Skills](https://github.com/AgoraIO/skills) 和 Agora CLI | Agora 的实时互动 AI 开发工具包，配合编程助手使用。CLI 用来登录并选择 Agora 项目。文档：[Agora AI Developer Toolkit](https://docs.agora.io/en/introduction/start-with-ai?utm_source=github&utm_medium=referral&utm_campaign=rokid_hackathon_korea_20261206&utm_content=readme_ai_toolkit_v1#agora-ai-developer-toolkit)。 |

如果你想让编程智能体来完成构建，请把[开发者初始提示词](docs/init-prompt.md)交给它。

## 1. 启动后端

1. 克隆本仓库。安装依赖，并创建两个本地配置文件。

   ```sh
   npm ci
   cp examples/server/.env.example examples/server/.env
   cp examples/agent/configuration.js examples/agent/configuration.local.js
   ```

2. 登录 Agora 并选择你的项目。

   ```sh
   agora login --region global
   agora project list
   agora project use <project-name>
   agora project doctor
   ```

3. 编辑 `examples/server/.env`。
   - 把 `AGORA_APP_ID` 和 `AGORA_APP_CERTIFICATE` 设为你项目的值。
   - 运行 `openssl rand -hex 24`，把输出设为 `BACKEND_API_TOKEN`。
   - 保持 `AGORA_AGENT_PROFILE=seoul-guide`。

4. 编辑 `examples/agent/configuration.local.js`。
   - 把 `backendURL` 设为后端电脑的地址，包含端口 `8787`。例如：`http://192.168.1.20:8787`。
   - 在 `authorization()` 里，把同一个 `BACKEND_API_TOKEN` 写在 `Bearer ` 后面。

5. 启动后端，并保持它运行。

   ```sh
   npm run example:server
   ```

> App Certificate 只能放在后端。配置好的 AIX 包里含有后端 token，所以请不要公开这个包。

## 2. 打包并同步眼镜应用

1. 构建 AIX 包。脚本会把眼镜 SDK 复制到应用里，并运行 Rokid 的 AIX CLI。

   ```sh
   npm run example:pack
   ```

   输出文件的名称类似 `seoul-guide-20261215-100925.aix`。每次构建的文件名都不同。要自己指定路径，运行 `npm run example:pack -- /path/to/package.aix`。

2. 打开 [Rokid AIUI Studio 国际站](https://aiui-global.rokid.com/)，创建一个名为 **Seoul Guide** 的智能体。
3. 打开这个智能体的 **Device Debug** 标签页。选择 **Upload AIX package**，然后选择第 1 步生成的文件。上传会保存这个构建，Studio 会增加 **Version** 的数字。

   > 不要选择 **Repackage and Save**。它会用 Studio 里的项目源码重新打包，并替换你上传的包。

4. 戴上眼镜。在 Hi Rokid 应用里打开 **Home**，点击眼镜名称旁边的 **Setting**，进入 **Developer → AIUI**。点击 **Update glasses resources**。Hi Rokid 会显示 **Update command sent to glasses**。等待约 20 秒完成下载。
5. 说 “Hi Rokid, open Seoul Guide.” 准备界面会显示 **Seoul Guide**。

> 第一次构建会把应用的身份写入 `examples/agent/.aix/agent-id`。之后的构建读取这个文件，所以更新的是同一个应用。

> 每次上传都要使用新的文件名。Studio 会保留某个文件名第一次上传时的校验值。如果你用同一个文件名上传另一个包，眼镜下载后会拒绝它，并继续使用旧的构建。

> 如果眼镜已通过 ADB 连接到电脑，可以不经过 Studio 直接安装：运行 `npx aix install <file>.aix`。详见 Rokid 的[命令行真机调试指南](https://open.rokid.com/aiui/guide/debug/cli_device_debug?lang=zh-CN)。

## 3. 和向导对话

眼镜的镜腿上有触控板。滑动可以移动 `>` 光标。单击表示选择。双击退出应用。

1. 单击 **Let’s talk**。允许使用麦克风。等待问候语：“Hi, I’m Seoul Guide. What are you curious about?”
2. 用英语提问。南山塔图标旁的标签会显示 **Listening**、**Thinking** 或 **Speaking**。向导说话时，你可以直接开口。
3. 在镜片上阅读字幕。要查看之前的对话，把光标移到 **Captions** 并单击。滑动可以翻页。单击 **Back to live** 可以回到最新的字幕。
4. 面向路牌或菜单。把光标移到 **Take photo** 并单击。镜片显示 **Taking photo…** 时，请保持对准目标。如果眼镜询问，请允许使用摄像头。
5. 出现 **Photo received. Ask your question.** 后，针对目标提问。如果出现 **Photo is too dark. Try again.**，请面向光线充足的目标，再单击一次。
6. 要结束通话并继续阅读字幕，把光标移到 **End** 并单击。要退出 Seoul Guide，双击触控板。

可以试试这三件事：

- 面向一张海报并拍照。问 “Which words on this poster tell me who made it?” 把回答和你实际能读到的内容对比。
- 说 “I like handmade ceramics. How do I ask the maker in Korean whether I can try the pottery wheel?” 向导会给出一句韩语和它的英文意思。
- 说 “Help me tell my friend in Korean that we’ll meet at the entrance at three.” 向导说话时，说 “Actually, four. Same place.” 新的句子会使用四点和同一个入口。

## 4. 可选：用 Gemini Live 开启 Live view

`gemini-live` 配置用 Gemini Live 替换三个默认模型，提供实时语音。**Take photo** 会变成 **Live view**。佩戴者只需打开一次摄像头，就可以针对变化的场景提问。

这个配置还没有在眼镜上测试过。它在 Rokid Ink 模拟器里和云端智能体上测试过。

想试的话，在 `examples/server/.env` 里设置三个值：`AGORA_AGENT_PROFILE=gemini-live`，`GEMINI_API_KEY`（填 [Google AI Studio key](https://aistudio.google.com/apikey)），以及 `VOICE_TOOLS_PUBLIC_URL`（填后端的公网 HTTPS 地址）。然后按照 [Gemini Live 指南](docs/gemini-live.md)（英文）里的步骤操作。

## 5. 可选：步行导航

问 “How do I walk to Deoksugung Palace?”，镜片上会显示地图、下一个转弯和剩余距离。字幕继续显示，你可以接着问别的问题。

![导航界面：地图、转向箭头，距离下一个转弯 80 米](docs/images/seoul-guide/08-walk.png)

这一部分是演示。每条路线都从光化门广场出发，应用会自己沿着路线前进。它不跟随佩戴者的实际位置，并且只提供步行路线。

想试的话，在 `examples/server/.env` 里设置 `VOICE_TOOLS_PUBLIC_URL`，在 `examples/agent/configuration.local.js` 里设置 `directions: true`。重启后端，然后重新打包并同步眼镜应用。完整步骤和限制见[步行导航](docs/backend.md#walking-directions)（英文）。

### 其他地图服务

演示使用免费的 OpenStreetMap 系服务：Nominatim 搜索地点，Valhalla 计算路线，OpenFreeMap 提供镜片上的地图。这三处调用都在 [directions.js](examples/server/directions.js) 里，可以替换。下面的服务都没有在本项目里测试过。

| 你想要                           | 可以考虑的服务                                                   |
| -------------------------------- | ---------------------------------------------------------------- |
| 韩国的地铁和公交路线             | TMAP 或 ODsay。两者都需要 API key。                              |
| 韩国的地名和地址搜索             | Kakao Local 或 Naver Maps。两者都需要 API key。                  |
| 一家服务覆盖多个国家             | Google Maps Platform 或 Mapbox。选用前请确认它们对韩国的覆盖。   |
| 同样的数据，但不受公共服务的限流 | 自己部署 Nominatim 和 Valhalla，并为镜片地图提供自己的矢量瓦片。 |

镜片上的地图绘制的是矢量瓦片。只提供图片瓦片的服务可以用来算路线，但不能用来显示地图。

## 国内版：使用声网和 Rokid 国内账号

用声网中国区项目和 Rokid 国内账号，在眼镜上用普通话提问、看实时字幕、拍照读韩文菜单，也可以请导游替你说一句韩语。国内版和上面的国际版共用眼镜应用和后端的代码，各自保存配置和应用 ID。区别如下。

|                          | 国际版                                   | 国内版                                   |
| ------------------------ | ---------------------------------------- | ---------------------------------------- |
| 对话语言和镜片文字       | 英语                                     | 普通话，简体中文                         |
| 实时互动项目             | Agora 国际站                             | 声网中国区                               |
| 语音识别                 | Deepgram                                 | 声网凤鸣                                 |
| 问答和看图               | OpenAI GPT-4o mini                       | MiniMax M3                               |
| 语音合成                 | MiniMax Speech 2.6 Turbo                 | MiniMax Speech 2.8 Turbo                 |
| Rokid 账号和 AIUI Studio | [国际站](https://aiui-global.rokid.com/) | [国内站](https://aiui.rokid.com/)        |
| 手机应用                 | Hi Rokid                                 | Rokid AI                                 |
| 后端配置文件             | `examples/server/.env`                   | `shengwang/server/.env`                  |
| 眼镜应用配置文件         | `examples/agent/configuration.local.js`  | `shengwang/agent/configuration.local.js` |
| 打包命令                 | `npm run example:pack`                   | `npm run example:pack:cn`                |

通话、实时字幕和拍照提问于 2026 年 12 月 22 日在 Rokid Glasses 上用声网项目和 Rokid 国内账号验证，记录见 [PR #1](https://github.com/shczhen/rokid-agora-seoul-guide/pull/1)。步行导航没有在国内版的眼镜上验证。

### 准备账号与配置

准备 Node.js 22.12 或更高版本、[Agora CLI](https://github.com/AgoraIO/cli)、支持对话式 AI 和实时消息的声网项目，以及具备模型和语音调用权限的 [MiniMax 国内平台](https://platform.minimax.cn/) API Key。声网项目还需要开通双向 WHIP。眼镜和后端电脑需要能互相访问，例如连接同一个 Wi-Fi。

以下命令都在仓库根目录执行。首次使用时创建两份本地配置。

```sh
npm ci
cp shengwang/server/.env.example shengwang/server/.env
cp examples/agent/configuration.js shengwang/agent/configuration.local.js
agora login --region cn
agora project list
agora project use <项目名称>
agora project doctor
```

把 `<项目名称>` 换成 `agora project list` 列出的项目名称。然后编辑 `shengwang/server/.env`。

- 将所选声网项目的 App ID 和证书分别填入 `AGORA_APP_ID` 和 `AGORA_APP_CERTIFICATE`。保留模板中的 `AGORA_AGENT_PROFILE=shengwang`、CN 区域和 API 域名。核对 `AGORA_WHIP_BASE_URL` 和项目开通的双向 WHIP 地址是否一致。
- 填写 `MINIMAX_LLM_API_KEY` 和 `MINIMAX_TTS_API_KEY`。如果同一个密钥有两项权限，可以复用。只在账号需要时填写 `MINIMAX_GROUP_ID`。
- 运行 `openssl rand -hex 24`，将结果设为 `BACKEND_API_TOKEN`。

编辑 `shengwang/agent/configuration.local.js`。将 `backendURL` 设为眼镜可访问的地址，例如 `http://192.168.1.20:8787`。在 `authorization()` 中保留 `Bearer ` 前缀，后面填同一个后端令牌。

> 项目证书和模型密钥只保存在后端。打包出的 AIX 里有后端令牌，局域网 HTTP 和共享令牌只用于自己调试，不要公开已配置的 AIX。

### 启动并同步

在一个终端启动后端并保持运行。

```sh
node --env-file=shengwang/server/.env examples/server/main.js
```

另开一个终端打包，得到 `seoul-cn-<时间>.aix`。

```sh
npm run example:pack:cn
```

用国内账号登录 [Rokid AIUI Studio](https://aiui.rokid.com/)，创建「首尔导游」，上传 AIX 并构建测试版。手机上的 Rokid AI 用同一个账号配对眼镜并同步应用。

> 保留 `shengwang/agent/.aix/agent-id`。有了它，之后每次打包更新的都是同一个应用。

每次上传都要用新的文件名，原因见[第 2 步](#2-打包并同步眼镜应用)里的提示。国内版用 Rokid AI 同步，不用 Hi Rokid。

### 试用

1. 打开首尔导游，选择「开始聊天」，允许麦克风权限。听到中文问候后问「景福宫有什么值得看的？」。导游说话时插话「只讲一个景点」，它会停下来，改为只讲一个景点。
2. 选择「字幕」，滑动查看历史对话，单击返回实时字幕。
3. 对准韩文菜单，选择「拍照」并允许相机权限。看到「照片已收到，请提问」后，问「第一道菜是什么，多少钱？」，对照菜单核对菜名和价格。
4. 选择「结束」挂断，双击退出。

如需体验[步行导航演示](#5-可选步行导航)，在 `shengwang/server/.env` 中填写 `VOICE_TOOLS_PUBLIC_URL`（后端的公网 HTTPS 地址），在 `shengwang/agent/configuration.local.js` 中设置 `directions: true`，然后重启后端并重新打包同步。问「怎么走到德寿宫？」。演示从光化门广场出发模拟行走，不跟踪实际位置。

## 改成你自己的

- **问候语和角色。** 编辑 [seoul-guide-prompt.js](examples/server/seoul-guide-prompt.js)。重启后端并开始新通话，就能听到变化。
- **模型和声音。** `seoul-guide`、`gemini-live` 和 `shengwang` 的配置定义在 [agora.js](examples/server/agora.js)。详见[后端配置](docs/backend.md)（英文）。
- **眼镜界面。** 通话页面是 [index.ink](examples/agent/pages/call/index.ink)。修改后需要重新打包并同步应用。
- **上行码率。** `configuration.local.js` 里的 `audioProfile` 限制麦克风码率。默认的 `low-bandwidth` 使用 24 kb/s。详见 [API 参考](docs/api.md)（英文）。

## 遇到问题时

| 你看到的现象                                      | 需要检查什么                                                                                                                    |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 眼镜找不到 Seoul Guide                            | 确认 Hi Rokid 和 Studio 使用同一个 Rokid 国际站账号。确认 **Device Debug** 标签页显示已保存的构建。戴着眼镜再更新一次眼镜资源。 |
| **Unable to reach the service. Try again later.** | 确认后端正在运行。确认眼镜能访问 `backendURL`，并且两处的 token 一致。                                                          |
| 界面一直停在 **Connecting**                       | 查看后端日志。检查 App ID 和 App Certificate，并确认项目已开通 Conversational AI 和双向 WHIP。                                  |
| **Live text unavailable. You can still talk**     | 确认 Agora 项目已开通 Signaling。结束通话，再开始一次新通话。                                                                   |
| Gemini 配置下没有 **Live view**                   | 设置 `VOICE_TOOLS_PUBLIC_URL` 并重启后端。开始一次新通话。                                                                      |
| **Photos unavailable right now. Try again.**      | Signaling 连接还没有就绪。等几秒再拍一次。如果还是失败，结束通话后重新开始。                                                    |
| 眼镜仍在运行旧的构建                              | 用新的文件名重新上传。打开 **Device Debug**，把包信息里的 **File MD5** 和你的文件的 MD5 对比。不要选择 **Repackage and Save**。 |
| 通话结束了                                        | 后端会在 30 分钟后结束通话。请开始一次新通话。                                                                                  |

更多情况见[常见问题](docs/troubleshooting.md)（英文）。

## 检查源码

```sh
npm run check
```

这个命令运行单元测试、类型检查和格式检查。SDK 文档在 [docs](docs/README.md)（英文）。

## 致谢

眼镜应用基于 [Agora AIUI SDK](https://github.com/yodaos-project/agora-aiui-sdk)。应用包使用 [Rokid AIUI skill](https://github.com/yodaos-project/AIUI/tree/main/skills/aiui-dev) 和 AIX CLI 构建。代码使用 [MIT 许可证](LICENSE)。
