# FlatNas

[![GitHub](https://img.shields.io/badge/GitHub-FlatNas-181717?style=flat&logo=github&logoColor=white)](https://github.com/Garry-QD/FlatNas)
[![最新版本](https://img.shields.io/github/v/release/Garry-QD/FlatNas?label=Release)](https://github.com/Garry-QD/FlatNas/releases/latest)
[![Gitee](https://img.shields.io/badge/Gitee-FlatNas-C71D23?style=flat&logo=gitee&logoColor=white)](https://gitee.com/gjx0808/FlatNas)
[![Docker Image](https://img.shields.io/badge/Docker-qdnas%2Fflatnas-2496ED?style=flat&logo=docker&logoColor=white)](https://hub.docker.com/r/qdnas/flatnas)
[![License](https://img.shields.io/badge/License-AGPLv3-blue?style=flat)](LICENSE)

FlatNas 是一个轻量级、高度可定制的**个人导航页与仪表盘系统**。前端基于 Vue 3 + Vite + Tailwind CSS，后端基于 Go + Gin 单二进制，配置与数据全部落在本地目录。

面向 NAS 用户、极客与开发者：把常用网站、内网服务、容器与系统状态聚合到同一个浏览器起始页。

> 交流 QQ 群：613835409

![FlatNas 主界面](public/hero.png)

---

## 目录

- [功能概览](#-功能概览)
- [界面预览](#-界面预览)
- [仪表盘与布局](#-仪表盘与布局)
- [小组件](#-小组件)
- [个性化定制](#-个性化定制)
- [Docker 管理](#-docker-管理)
- [内外网智能判定](#-内外网智能判定)
- [端口扫描与开放中心](#-端口扫描与开放中心)
- [账户与多用户](#-账户与多用户)
- [文件传输助手](#-文件传输助手)
- [自定义 CSS / JS](#-自定义-css--js)
- [配置版本与备份](#-配置版本与备份)
- [代理配置](#-代理配置)
- [安装与部署](#-安装与部署)
- [环境变量](#-环境变量)
- [目录结构](#-目录结构)
- [常见问题](#-常见问题)
- [开源协议](#-开源协议)

---

## ✨ 功能概览

| 能力 | 说明 |
| --- | --- |
| **多端统一入口** | 常用网站、内网服务、工具聚合在同一仪表盘 |
| **自由网格布局** | 组件区与书签区均支持拖拽、缩放、独立布局 |
| **内外网智能切换** | 结合客户端 IP、访问域名、网络延迟自动选择内网/外网地址 |
| **20 种内置小组件** | 时钟、天气、日历、待办、热榜、RSS、Docker、系统状态、文件互传等 |
| **Docker 管理** | 容器查看/启停/重启、日志、镜像升级与清理 |
| **深度个性化** | 壁纸库、卡片背景图、图标形状、模糊/遮罩、悬停动效、日夜间模式 |
| **自定义 CSS / JS** | 全局样式与沙箱脚本注入，支持响应式与主题标签 |
| **本地数据可控** | 所有配置与数据存放在本地目录，可随时备份迁移 |
| **多用户与访客模式** | 单用户/多用户切换，支持公开分组与访客只读视图 |
| **极低资源占用** | 后端单二进制，NAS 端约 100MB 内存，浏览器端真实占用不到 80MB |

---

## 🖼️ 界面预览

完整仪表盘（组件区 + 四个书签分组）：

![完整仪表盘](public/dashboard.jpg)

| 组件区 | 书签分组 |
| --- | --- |
| ![组件区](public/widgets.png) | ![书签分组](public/groups.png) |

| 移动端 | 访客（未登录）视图 |
| --- | --- |
| ![移动端](public/mobile.png) | ![访客视图](public/guest.png) |

---

## 🧱 仪表盘与布局

- **双区结构**：上方「组件区」放置小组件，下方「书签区」放置分组卡片。
- **自由画布**：组件区支持 `x / y / w / h` 自由网格坐标，可拖拽移动、拖拽缩放。
- **组件区尺寸可调**：设置 → 外观布局 → 组件区大小，支持自定义 **列数 × 行数**（默认 4×4，最大 16）。
- **分组管理**：支持创建多个分组，按分类管理应用与书签；支持「按分组分页」与「单列模式」。
- **卡片布局**：每组可选 **垂直 / 水平** 卡片布局；水平模式支持三行描述文字。
- **独立布局覆盖**：每个分组可单独覆盖间距、卡片大小、图标大小，不影响全局。
- **响应式**：桌面、平板、手机三套布局自动适配，移动端单列显示。
- **编辑模式**：所见即所得，点击右上角「编辑」进入；支持「添加组件/卡片」「新建分组」。

![编辑模式](public/edit-mode.png)

### 分组级样式

在分组标题右侧点击 ⚙ 打开分组设置：

- 分组标题、标题颜色、**自动隐藏标题**（悬停时才显示组名与操作按钮）
- **卡片背景图**：为整组卡片统一设置背景图片，配合 **模糊半径** 与 **遮罩浓度** 实现毛玻璃效果
- 图标形状：圆角矩形 / 方形 / 圆形 / 叶形 / 菱形 / 五边形 / 六边形 / 八边形 / 无形状 / 不使用图标
- 卡片背景色、标题颜色、标题字号
- 布局覆盖：卡片间距、卡片大小、图标大小

![分组设置](public/group-settings.png)

---

## 🧩 小组件

在编辑模式下点击「➕ 添加组件/卡片」即可打开组件管理面板，分为 **单开组件**（全局唯一）与 **多开组件**（可添加多个实例）。

![组件管理](public/add-widget.png)

### 单开组件

| 组件 | 说明 |
| --- | --- |
| 🕒 **时钟** | 数字时钟与日期显示 |
| 🌤️ **天气** | 实时天气与预报 |
| ⛅ **时钟天气** | 时钟与天气二合一 |
| 📅 **日历** | 公历 / 农历与月历 |
| 📝 **备忘录** | 富文本 / Markdown 两种模式，内容存服务端、多端同步 |
| ✅ **待办清单** | 轻量任务打卡列表 |
| 🔖 **书签夹** | 分类书签导入与整理 |
| 🔥 **今日热榜** | 微博 / 中新网 / B站 等平台热搜聚合 |
| 📰 **RSS 订阅** | 多订阅源聚合阅读，支持分类与标签 |
| 🌐 **IP 探针** | 内外网 IP、归属地与延迟测试 |
| 🧮 **计算器** | 桌面快捷计算器 |
| 🐳 **Docker 管理** | 容器状态与快捷操作（最小 1×2） |
| 📊 **系统状态** | CPU / 内存 / 磁盘 / 网络 / 运行时长 |
| 📤 **文件互传** | 局域网剪贴板与文件快传 |

### 多开组件

| 组件 | 说明 |
| --- | --- |
| 🖼️ **内嵌网页** | 嵌入任意监控 / WebUI 页面（iframe） |
| ⏳ **倒计时** | 纪念日或截止日倒数 |
| ⏱️ **正计时** | 累计天数记录卡片 |
| 🗺️ **高德天气** | 指定城市的高德天气卡片 |
| 🎵 **音乐播放器** | 播放服务器端本地音乐文件 |
| 🧩 **自定义 HTML/CSS** | 自定义 HTML 组件 |

此外还有顶栏 **搜索框**（多搜索引擎切换）、**MiniPlayer 播放器**、**侧边栏书签**、**每日一句**、**状态监控** 等。

![高德天气](public/高德天气.png)

---

## 🎨 个性化定制

![外观布局设置](public/settings-style.png)

- **壁纸**：支持 PC 与移动端**独立壁纸**；可上传本地图片，也可配置壁纸 API；支持**壁纸库**管理与定时轮播（随机 / 顺序，可设间隔）。
- **背景效果**：模糊半径、遮罩浓度、不透明度、纯色背景。
- **卡片样式**：背景色、边框色、标题色、卡片大小、网格间距、分组间距。
- **图标形状**：全局默认形状 + 分组级覆盖。
- **悬停动效**：缩放 / 上浮 / 发光 / 无。
- **日夜间模式**：按时间自动切换，可设夜间遮罩浓度。
- **天气动效**：根据实时天气叠加背景效果。
- **页脚**：访客统计、自定义 HTML、页脚高度 / 宽度 / 字号 / 下边距。
- **标题**：站点标题、标题颜色、字号、对齐方式。
- **图标管理**：内置聚合图标库（聚合 nasicon / icon-manager 等多个图标源，合并后数千个图标），支持关键词搜索、上传自定义图片、**Hex 颜色代码**自定义图标背景色、缩放比例。

![图标设置](public/icon.png)

---

## 🐳 Docker 管理

![Docker 管理](public/settings-docker.png)

- **容器操作**：查看列表、启动、停止、重启、查看日志、查看详情。
- **镜像管理**：列出镜像、删除镜像、批量清理（prune）。
- **网络**：查看 Docker 网络列表。
- **日志导出**：一键导出 Docker 相关日志用于排障。
- **连接方式**：自动探测 / Linux Socket（`unix:///var/run/docker.sock`）/ Windows Pipe（`npipe:////./pipe/docker_engine`），也可通过 `DOCKER_HOST` 指定。
- **总开关**：「Docker 服务」是系统级开关，关闭后不再访问 Docker Engine。
- **自动升级镜像**（设置 → Docker 管理）：
  - 关闭时后台不进行任何镜像拉取或版本对比。
  - 开启时每 2 小时对运行中的容器执行「拉取并对比镜像 ID」，发现新版本自动重建容器。
  - 升级后自动清理旧镜像，默认每个镜像名保留 2 个版本（可配置 1–20）。
  - 当 Docker 所在磁盘可用空间低于阈值时跳过本轮升级，默认 5GB（可配置）。
  - 监控指标：镜像数量、磁盘使用率、自动升级日志中的 `pulls / updates / pruned / error` 计数。

> 容器需要映射 `/var/run/docker.sock` 才能使用 Docker 管理能力。

---

## 🌐 内外网智能判定

![网络判定设置](public/settings-network.png)

后端结合 **客户端 IP**、**访问域名**、**网络延迟** 三个维度判断当前网络环境，自动在书签的「内网地址 (LanUrl)」与「外网地址」之间切换。

- **自动路由**：局域网环境优先使用内网地址，实现高速直连；公网环境自动切到外网地址。
- **无感切换**：在家（内网）与外出（外网）点击同一个图标，自动跳到最佳地址。
- **白名单 + 延迟判定**：输入域名白名单（每行一个）。访问白名单域名时按延迟判定——延迟低 = 内网，延迟高 = 外网；不在白名单中的域名直接判定为外网。
- **延迟阈值**：可调范围 20–30000 ms，默认 200 ms。
- **预设规则**：内置 Cloudflare Tunnel、FRP、ngrok、Tailscale、ZeroTier 等常见内网穿透场景的规则预设。
- **强制网络模式**：可手动强制指定内网 / 外网。

> **复杂网络环境**（DDNS、Nginx / 宝塔反代、Cloudflare 代理或 Tunnel、FRP 内网穿透、子路径部署、前后端分离）下，判定失效最常见的原因是**真实客户端 IP 没有透传到后端**。请优先确认这一点，再参考本文 [安装与部署](#-安装与部署) 中的「反向代理 / 子路径部署」一节。

---

## 🔍 端口扫描与开放中心

- **端口扫描**：设置 → 端口扫描，支持对指定主机扫描开放端口，便于排查内网服务。
- **开放中心（Lucky 导入）**：对接 Lucky 的 WebService 列表，一键把 Lucky 上已配置的服务导入为书签卡片。

![端口扫描](public/settings-portscan.png)

---

## 👤 账户与多用户

![账户管理](public/settings-account.png)

- **单用户模式**：登录界面只需输入密码，默认账户 `admin`，默认密码 `admin`。
- **多用户模式**：允许注册多个用户，各自数据相互隔离；默认用户名与密码均为 `admin`。
- **模式切换**：仅管理员可切换，切换后数据按用户拆分存储到 `server/data/users/`。
- **公开与访客**：分组与卡片可单独标记「公开」，未登录访客只能看到公开内容。
- **修改密码**：账户管理内修改。
- **浏览器助手**：可生成 `flatnas-helper` 插件的握手链接，插件点击后自动保存站点与令牌。

![登录](public/login.png)

---

## 📤 文件传输助手

局域网内的跨设备传输工具：

- 发送**文本、文件、图片**；支持拖拽上传与多选。
- **断点续传**：分块上传（init / chunk / complete / status / cancel），大文件友好。
- **图片视图**：自动归类并预览所有图片文件，支持缩略图生成与重新生成。
- **下载令牌**：文件下载走一次性令牌，避免直链泄露。
- **多选删除**：右键项目进入多选模式。

---

## ⚡ 自定义 CSS / JS

![自定义脚本](public/自定义脚本.png)

### 全局自定义 CSS

设置 → 自定义 CSS 中编写全局生效样式。FlatNas 支持以下自定义标签，会自动转换为媒体查询：

| 标签 | 生效范围 |
| --- | --- |
| `<mobile>...</mobile>` | 仅移动端（`max-width: 768px`） |
| `<desktop>...</desktop>` | 仅桌面端（`min-width: 769px`） |
| `<dark>...</dark>` | 仅深色模式 |
| `<light>...</light>` | 仅浅色模式 |

```css
/* 全局修改滚动条样式 */
::-webkit-scrollbar {
  width: 6px;
}

/* 仅在移动端隐藏侧边栏 */
<mobile>
.sidebar { display: none; }
</mobile>
```

### 全局自定义 JS

设置 → 自定义 JS 中注入脚本。代码运行在沙箱环境中，提供 `ctx` 上下文对象；支持直接编写代码或导出生命周期钩子。

> 启用此功能需要先同意安全免责声明。

```javascript
// @module
export default {
  /** 初始化时调用 */
  init(ctx) {
    console.log("Custom JS Initialized");
    ctx.on("widget-click", (e) => {
      console.log("Widget clicked:", e.detail);
    });
  },

  /** 配置变更时调用 */
  update(ctx) {
    console.log("Custom JS Updated");
  },

  /** 销毁时调用，用于清理定时器与事件监听 */
  destroy(ctx) {
    console.log("Custom JS Destroyed");
  },
};
```

---

## 🗂️ 配置版本与备份

- **配置版本**：在账户管理中把当前配置「保存为版本」，可随时回滚或删除；版本文件存放在 `server/data/config_versions/`（多用户模式下仅当前用户可见）。
- **导出 / 导入配置**：一键导出 JSON 备份，导入即可恢复。
- **保存为模板 / 设为默认**：把当前配置存为默认模板，用于初始化新用户。
- **恢复初始化**：一键重置为初始状态。

---

## 🌐 代理配置

FlatNas 支持通过后端代理转发请求，解决内网服务无法直接访问外网资源的问题。

### 启用方法

1. **设置环境变量**：在 `docker-compose.yml` 或启动命令中添加 `PROXY_URL`。

   ```yaml
   environment:
     - PROXY_URL=http://127.0.0.1:7890
     # 支持协议：http, https, socks5, socks5h
     # 格式：protocol://[user:pass@]host:port
   ```

   也兼容 `HTTP_PROXY` / `HTTPS_PROXY` / `http_proxy` / `https_proxy`。

2. **前端开启**：环境变量生效后，卡片编辑或万能窗口配置中会显示「代理」开关。开启后该组件的所有请求由 FlatNas 后端代为转发。

### 调试与排查

- **开关不显示**：检查后端日志，确认 `PROXY_URL` 格式正确且已生效；访问 `/api/config/proxy-status` 查看代理可用状态。
- **请求失败**：
  - 检查 `PROXY_URL` 指向的代理服务器是否可达。
  - 检查目标 URL 是否触发 SSRF 防护规则（如禁止访问 localhost）。
  - 查看后端日志 `[Proxy Error]` 获取详细错误信息。

---

## 📦 安装与部署

FlatNas 后端是**单个二进制文件**，同时提供 API 与前端静态文件，默认监听 `3000` 端口。

| 方式 | 适用场景 | 难度 |
| --- | --- | --- |
| [Docker Compose](#1-docker-compose推荐) | NAS / 家庭服务器，推荐 | ⭐ |
| [Docker CLI](#2-docker-cli) | 快速试用 | ⭐ |
| [Debian / Ubuntu 一键脚本](#3-debian--ubuntu-一键部署) | 裸机，需要 Nginx + HTTPS | ⭐⭐ |
| [Release 压缩包](#4-release-压缩包本地运行) | 任意 Linux 发行版 | ⭐⭐ |
| [Windows](#5-windows) | 本地调试 | ⭐ |

> 默认密码为 `admin`，登录后请第一时间在「账户管理」中修改。

---

### 1. Docker Compose（推荐）

新建 `docker-compose.yml`：

```yaml
services:
  flatnas:
    image: qdnas/flatnas:latest
    container_name: flatnas
    restart: unless-stopped
    # NAS 内外网精准识别建议：
    # 1. Linux 宿主机推荐改用 network_mode: host（保留真实客户端来源 IP/IPv6，
    #    避免 Docker bridge SNAT 洗白成 172.17.0.1）
    # 2. 若必须使用默认 bridge 端口映射并搭配反向代理，
    #    请在反代配置透传 X-Real-IP / X-Forwarded-For 真实客户端 IP
    ports:
      - "23000:3000"
    environment:
      - HOST=0.0.0.0
      - PORT=3000
      - TZ=Asia/Shanghai
      # 如需让后端自己识别子路径，可启用：
      # - BASE_PATH=/flatnas
      # 如需后端代理转发外网资源：
      # - PROXY_URL=http://127.0.0.1:7890
    volumes:
      - ./data:/app/server/data       # 配置与数据
      - ./music:/app/server/music     # 音乐播放器目录
      - ./PC:/app/server/PC           # PC 端壁纸
      - ./APP:/app/server/APP         # 移动端壁纸
      - ./doc:/app/server/doc         # 文件传输助手
      - /var/run/docker.sock:/var/run/docker.sock  # Docker 管理组件
```

启动：

```bash
docker compose up -d
```

访问 `http://<服务器IP>:23000`，默认密码 `admin`。

常用命令：

```bash
docker compose logs -f        # 查看日志
docker compose restart        # 重启
docker compose pull && docker compose up -d   # 升级
docker compose down           # 停止（数据保留在 ./data 等目录）
```

> **不想用 Docker 管理组件**可以删掉 `docker.sock` 那一行，FlatNas 会正常启动，只是 Docker 相关功能不可用。

---

### 2. Docker CLI

```bash
docker run -d \
  --name flatnas \
  --restart unless-stopped \
  -p 23000:3000 \
  -e TZ=Asia/Shanghai \
  -v $(pwd)/data:/app/server/data \
  -v $(pwd)/doc:/app/server/doc \
  -v $(pwd)/music:/app/server/music \
  -v $(pwd)/PC:/app/server/PC \
  -v $(pwd)/APP:/app/server/APP \
  -v /var/run/docker.sock:/var/run/docker.sock \
  qdnas/flatnas:latest
```

---

### 3. Debian / Ubuntu 一键部署

适用于 Debian / Ubuntu，无需 Docker。脚本会自动检测架构（amd64 / arm64）、从 GitHub Releases 拉取最新版本、创建系统用户、配置 systemd + Nginx，并可配置 HTTPS。

```bash
wget -O deploy_debian.sh https://raw.githubusercontent.com/Garry-QD/FlatNas/main/deploy_debian.sh
chmod +x deploy_debian.sh
sudo ./deploy_debian.sh
```

安装过程中会提示输入：

| 提示项 | 默认值 | 说明 |
| --- | --- | --- |
| 前端访问端口 | `23000` | Nginx 对外监听端口 |
| 后端服务端口（内部） | `3000` | FlatNas 进程监听端口 |

脚本会自动安装依赖：`nginx`、`curl`、`iproute2`、`lsof`、`apparmor-utils`、`ufw`。

部署完成后：

```
前端访问地址: http://<服务器IP>:23000
后端监听端口: 3000
服务状态查看: systemctl status flatnas
```

#### 管理面板

```bash
wget -O manage.sh https://raw.githubusercontent.com/Garry-QD/FlatNas/main/manage.sh
chmod +x manage.sh
sudo ./manage.sh
```

菜单功能：

| 选项 | 说明 |
| --- | --- |
| 1. 查看服务状态 | 查看前后端端口、HTTPS 状态与服务运行情况 |
| 2. 修改端口配置 | 修改前端 / 后端端口并自动重启服务 |
| 3. 配置 HTTPS | 写入证书并更新 Nginx 配置 |
| 4. 查看实时日志 | 跟随服务日志 |
| 5. 重启所有服务 | 重启 Nginx 与 FlatNas 服务 |
| 6. 卸载服务 | 彻底卸载 FlatNas、配置与日志 |

#### 卸载与回滚

```bash
sudo ./deploy_debian.sh uninstall   # 卸载（需二次确认）
sudo ./deploy_debian.sh rollback    # 回滚到上一版本
```

> ⚠️ 卸载会删除服务、配置文件、日志**及数据**，请先备份 `server/data`。

#### 安装路径

| 路径 | 用途 |
| --- | --- |
| `/opt/flatnas/bin/flatnas` | 二进制 |
| `/opt/flatnas/server/public` | 前端静态文件 |
| `/opt/flatnas/server/data` | 配置与数据 |
| `/etc/flatnas/flatnas.env` | 环境变量配置 |
| `/etc/systemd/system/flatnas.service` | systemd 服务 |
| `/etc/nginx/sites-available/flatnas` | Nginx 配置 |
| `/var/log/flatnas/` | 日志 |

---

### 4. Release 压缩包（本地运行）

适用于任意 Linux 发行版，或已能访问服务器的场景。

1. 从 [GitHub Releases](https://github.com/Garry-QD/FlatNas/releases) 下载对应架构的 `flatnas-amd64.zip` 或 `flatnas-arm64.zip`
2. 上传到服务器并解压到任意目录（例如 `/opt/flatnas`）
3. 进入解压目录并启动

```bash
cd /opt/flatnas
chmod +x flatnas-server
./flatnas-server
```

访问 `http://<服务器IP>:3000`。

常用环境变量：

```bash
HOST=0.0.0.0 PORT=3000 TZ=Asia/Shanghai ./flatnas-server
```

---

### 5. Windows

项目提供 Windows 可执行文件（`win/flatnas-server.exe`）：

```powershell
cd win
.\flatnas-server.exe
```

访问 `http://127.0.0.1:3000`。

> Windows 下 Docker 管理组件默认使用 `npipe:////./pipe/docker_engine`，需要本机已启动 Docker Desktop。

---

### 反向代理 / 子路径部署

**Nginx 反向代理**（务必透传真实客户端 IP，否则内外网判定会失效）：

```nginx
server {
    listen 80;
    server_name flatnas.example.com;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        client_max_body_size 20m;
    }
}
```

**子路径部署**（例如 `/flatnas/`）：设置环境变量 `BASE_PATH=/flatnas` 后重启，后端会自动挂载在该前缀下。

---

## ⚙️ 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | 后端监听端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `BASE_DIR` | 自动探测 | 数据根目录（容器内为 `/app`） |
| `FLATNAS_PC_DIR` | `$BASE_DIR/server/PC` | PC 壁纸的容器内绝对路径 |
| `FLATNAS_APP_DIR` | `$BASE_DIR/server/APP` | 手机壁纸的容器内绝对路径 |
| `FLATNAS_MUSIC_DIR` | `$BASE_DIR/server/music` | 本地音乐的容器内绝对路径 |
| `BASE_PATH` | 空 | 子路径部署前缀，如 `/flatnas` |
| `TZ` | `Asia/Shanghai` | 时区 |
| `GIN_MODE` | `release` | Gin 运行模式 |
| `CORS_ALLOW_ORIGINS` | 自动 | 允许跨域的来源列表 |
| `PROXY_URL` | 空 | 后端代理地址，支持 `http/https/socks5/socks5h` |
| `DOCKER_HOST` | 自动探测 | Docker Engine 地址 |
| `WALLPAPER_WHITELIST` | 空 | 壁纸代理允许的域名白名单 |
| `ICON_CACHE_FORCE_WEBP` | `true` | 图标缓存强制转 WebP |
| `ICON_CACHE_WEBP_QUALITY` | `82` | WebP 压缩质量 |

---

## 📁 目录结构

```
flatnas/
├── flatnas-server          # 后端二进制
└── server/
    ├── public/             # 前端静态文件（构建产物）
    ├── data/
    │   ├── data.json       # 主配置：布局、组件、书签、设置
    │   ├── default.json    # 默认模板
    │   ├── system.json     # 系统配置（认证模式等）
    │   ├── secret.key      # JWT 密钥
    │   ├── users/          # 多用户模式下的用户数据
    │   ├── config_versions/# 配置版本快照
    │   └── icon-cache/     # 图标缓存
    ├── music/              # 音乐文件（MP3）
    ├── PC/                 # PC 端壁纸
    ├── APP/                # 移动端壁纸
    └── doc/                # 文件传输助手存储
```

**数据文件**：`server/data/data.json` 保存所有配置（布局、组件、书签、样式）。**音乐**：把 MP3 放入 `server/music`，刷新页面即可在播放器中看到。

---

## ❓ 常见问题

**Q：忘记密码怎么办？**
A：停止服务后编辑 `server/data/data.json`，把 `password` 字段整段替换为明文 `admin`（注意是明文，不要保留 `$2a$...` 开头的旧哈希），保存后重启服务即可用 `admin` 登录。登录成功后后端会自动把明文重新加密为 bcrypt 哈希。**多用户模式**请改 `server/data/users/<用户名>.json` 中的同名字段。若配置已损坏，直接删除 `data.json` 让系统按默认模板重新生成（书签与布局会丢失，请先备份）。

**Q：内外网切换不生效？**
A：① 确认书签同时填写了「外网链接」与「内网链接」；② Docker 部署时确认客户端真实 IP 能透传到后端（推荐 `network_mode: host` 或在反代透传 `X-Real-IP` / `X-Forwarded-For`）；③ 在「网络判定」中检查白名单与延迟阈值。

**Q：Docker 管理组件显示连接失败？**
A：确认容器已挂载 `/var/run/docker.sock`，且「设置 → Docker 管理 → Docker 服务」开关已启用；可在同一页面点击「测试连接」。

**Q：壁纸上传后不显示？**
旧版 Docker Compose 的挂载可以直接沿用，无需迁移。Linux 区分大小写，请保留容器内的 `/app/server/PC`、`/app/server/APP`、`/app/server/music` 和 `/app/server/data`。前三个目录保存媒体，最后一个目录保存账号和文件归属信息。容器需要对这些目录有读写权限。

只更换宿主机目录时，修改卷映射冒号左边即可。若容器内路径也曾改动，例如将电脑壁纸挂载到 `/media/desktop`，请设置 `FLATNAS_PC_DIR=/media/desktop` 并重新创建容器。浏览器仍使用 `/backgrounds/`、`/mobile_backgrounds/` 和 `/music/`。用上传时的账号重新打开媒体库即可查看自己的文件。

**Q：升级后配置会丢失吗？**
A：不会。配置全部在挂载的数据目录中，升级镜像不会影响；建议升级前在「账户管理 → 配置版本」中保存一个版本快照。

**Q：如何在公网安全访问？**
A：建议通过 Nginx 反向代理 + HTTPS 暴露，并务必修改默认密码；不要直接暴露 `3000` 端口。

---

## 📜 开源协议

本项目采用 [GNU AGPLv3](LICENSE) 协议开源。

---

Enjoy your FlatNas! 🚀
