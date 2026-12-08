# 抖音视频下载

一个可自托管的抖音视频下载页。在手机或电脑上粘贴整段分享文案或视频链接，点击「下载 MP4」即可保存文件。

服务通过公开分享短链取得作品 ID，再用临时 Chrome 会话打开抖音官方嵌入播放器。按播放器提供的分辨率和文件大小选择播放版本，从抖音 CDN 流式返回，不转码，不在服务器保留视频。作品须能在嵌入播放器中公开播放。图集、直播和需要登录的作品不在此应用支持范围内。

## 部署与维护

在 Linux 主机上安装 Google Chrome、Python 3.12 和 uv。要让自己的 Tailscale 设备访问下载页，先将主机接入同一 tailnet。以下命令使用 systemd 用户服务的默认安装目录：

```sh
mkdir -p ~/dev/personal/projects
cd ~/dev/personal/projects
git clone https://github.com/yuesh1/douyin-share-download.git
cd douyin-share-download
uv sync --locked
systemctl --user enable --now "$PWD/douyin-share-download.service"
tailscale serve --bg --https=10443 http://127.0.0.1:3876
```

在已连接同一 tailnet 的设备上打开 `tailscale serve` 输出的 HTTPS 地址。本机也可通过 `http://127.0.0.1:3876` 访问。

若安装在其他目录，请先调整服务文件中的 `WorkingDirectory` 和 `ExecStart`。如需在退出登录后继续运行或开机自动启动，可运行 `loginctl enable-linger "$USER"`。更新后用 `systemctl --user restart douyin-share-download` 重启。日志可通过 `journalctl --user -u douyin-share-download` 查看。

停用本应用：

```sh
tailscale serve --https=10443 off
systemctl --user disable --now douyin-share-download
```
