# NapCat：packet 自检误判（需要本地补丁）

> 这份文档记录一个**上游问题**和对应的临时补丁。
> 它不属于本插件（本插件不依赖 NapCat），但如果你用 QQ 入口跑「发文件/发视频给机器人看」，
> 没这个补丁就拿不到文件本体和视频的 CDN 链接。
>
> 我们不对上游提 PR，只在这里记录——上游修不修不由我们决定。

## 症状

- QQ 发的「文件」消息：机器人只看到 `[文件 ]`，拿不到下载地址
- QQ 发的「视频」消息：只有封面缩略图，拿不到 mp4
- 日志里出现：

```
[Core] [Packet] NativePacketClient Hook 初始化成功 platform=linux.arm64
测试Packet状态异常 Error: [PacketClient] sendPacket 超时 cmd=OidbSvcTrpcTcp.0x9067_202 timeout=3000ms
get_private_file_url 返回：packetBackend不可用
```

## 原因

NapCat 启动时在 `InitSendPacket()` 里用一次 `FetchRkey`（OIDB `0x9067_202`）做自检，
超时 3 秒就把 `packetStatus` 置为 false。这次自检跑在 QQ 登录完成前几秒，**是误判**：

- `Hook 初始化成功` 与 `sendPacket 超时` 相隔 3 秒，而 QQ 此时还在登录
- 同一进程里 `send_poke` 一直能正常回包，说明发包能力本身是好的
- 之后所有走 OIDB 的接口（`get_private_file_url`、`getVideoUrlPacket`、`get_ptt_url`…）
  在入口的 `check()` 阶段就被拦掉，请求根本不会发出去

## 临时补丁

针对**打包产物**（安装目录里的 `napcat.mjs`），把自检那行的 `&&` 改成 `||`：

```bash
cp -p napcat.mjs napcat.mjs.bak-$(date +%Y%m%d)

# 只影响这一行：自检失败但 client 可用时，仍然认为 packet 可用
sed -i 's/) && this\.pkt?\.available;/) || this.pkt?.available;/' napcat.mjs

# 确认只有一行被改
diff napcat.mjs.bak-* napcat.mjs
```

然后重启 NapCat。验证：调用 `nc_get_packet_status` 应返回 `retcode: 0`
（之前返回的是 `packetBackend不可用`）。

## 风险与限制

- **升级 NapCat 会覆盖**，补丁丢失；升级后要重打
- 不改变成功路径，只在“自检失败但 client 仍可用”时放行
- 如果 packet 真的坏了，表现会从“入口直接拦”变成“真发包然后超时”——错误信息更晚更模糊
- 这是**打包产物的补丁**，不是源码级修复；上游若改逻辑，行号与文本可能变，`sed` 会静默不匹配（先用 `diff` 确认）

## 已验证环境

| 项 | 值 |
|---|---|
| NapCat | 4.18.42 |
| 平台 | Android / Termux / proot Ubuntu / linux.arm64 |
| QQ | 3.2.34-53644 |
| 结果 | 改后 `nc_get_packet_status` 返回 0；QQ 文件与视频均能取到本体 |

## 上游建议（没提 PR，仅供参考）

如果哪天要向上游反馈，建议的方向是：自检失败时不要永久置 false，
改为按 `pkt.available` 判定，或在登录完成事件后重试一次自检。
