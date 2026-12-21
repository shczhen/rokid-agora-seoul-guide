# 首尔中文导游

用声网中国区项目和 Rokid 国内账号，在眼镜上用普通话提问、看实时字幕、拍照读韩文菜单，也可以请导游替你说一句韩语。语音识别使用声网凤鸣，图文问答使用 MiniMax M3，语音合成使用 MiniMax Speech 2.8 Turbo。

本示例沿用原项目的 SDK、双向 WHIP 地址、字幕和拍照传输方式，单独保存国内版配置和应用身份。使用 Agora Global 的开发者请看[原版教程](../README.zh-CN.md)。

## 1. 准备账号与配置

准备 Node.js 22.12 或更高版本、[Agora CLI](https://github.com/AgoraIO/cli)、支持对话式 AI 和实时消息的声网项目，以及具备模型和语音调用权限的 [MiniMax 国内平台](https://platform.minimax.cn/) API Key。眼镜和后端电脑需要能互相访问。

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

编辑 `shengwang/server/.env`。

- 将所选声网项目的 App ID 和证书分别填入 `AGORA_APP_ID` 和 `AGORA_APP_CERTIFICATE`。保留模板中的 CN 区域、API 域名和 WHIP 地址。
- 填写 `MINIMAX_LLM_API_KEY` 和 `MINIMAX_TTS_API_KEY`。如同一密钥有两项权限，可以复用。仅在账号需要时填写 `MINIMAX_GROUP_ID`。
- 运行 `openssl rand -hex 24`，将结果设为 `BACKEND_API_TOKEN`。

编辑 `shengwang/agent/configuration.local.js`。将 `backendURL` 设为眼镜可访问的地址，例如 `http://192.168.1.20:8787`。在 `authorization()` 中保留 `Bearer ` 前缀，后面填同一个后端令牌。项目证书和模型密钥仅保存在服务端。局域网 HTTP 和共享令牌仅用于私下调试，请勿公开已配置的 AIX。

## 2. 启动并同步

在一个终端启动后端并保持运行。

```sh
node --env-file=shengwang/server/.env shengwang/server/main.js
```

另开终端打包。每次生成唯一的 `seoul-cn-*.aix` 文件。保留 `shengwang/agent/.aix/agent-id` 以更新同一个应用。

```sh
node shengwang/pack.js
```

用国内账号登录 [Rokid AIUI Studio](https://aiui.rokid.com/)，创建「首尔导游」，上传 AIX 并构建测试版。手机上的 Rokid AI 用同一个账号配对眼镜并同步应用。

## 3. 试用和验证

1. 打开首尔导游，选择「开始聊天」，允许麦克风权限。听到中文问候后问「景福宫有什么值得看的？」。导游说话时插话「只讲一个景点」，检查是否切换回答。
2. 选择「字幕」，滑动查看历史对话，单击返回实时字幕。
3. 对准韩文菜单，选择「拍照」并允许相机权限。看到「照片已收到，请提问」后，问「第一道菜是什么，多少钱？」并核对照片。
4. 选择「结束」挂断，双击退出。

如需体验[步行导航演示](../docs/backend.md#walking-directions)，在国内版后端配置中填写 `VOICE_TOOLS_PUBLIC_URL`（该后端的公网 HTTPS 地址），在国内版眼镜配置中设置 `directions: true`，重启后端并重新打包同步。问「怎么走到德寿宫？」。演示从光化门广场模拟行走，不跟踪实际位置。

运行本地检查无需真实项目密钥。

```sh
npm run check
node --test shengwang/tests/*.test.js
```
