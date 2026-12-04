# 行迹 WalkEarth

行迹 WalkEarth 是一个基于浏览器的步道与轨迹探索项目，支持发现路线、查看地图与路线详情、管理个人路线，以及导入和导出轨迹文件。

## 技术结构

- 页面：原生 HTML、CSS 和 JavaScript，无需前端构建工具。
- 地图与轨迹逻辑：`assets/js/`，包括数据层、地图层、路线详情、发现、我的路线、分享和工作台模块。
- 路线数据：`assets/tracks/`；香港渔农自然护理署步道数据及其来源说明见 [`tools/README.md`](tools/README.md)。首屏只加载路线目录元数据和预览点，完整航点在详情页或地图需要时再按需读取 GPX，也可走路线 API。
- 发布源：仓库根目录的 `index.html` 与 `assets/`。`dist/` 是由 `python tools/publish-static.py` 生成的静态快照，不要把第二份源码或地图 Key 写进 `dist/index.html`。
- 数据工具：`tools/`，用于导入香港官方 GeoJSON 步道数据以及将本地 KML/KMZ 转换为路线目录。

## 本地预览

带 PostgreSQL 路线 API 和真实风景轮播的预览，见 [路线服务运行手册](backend/README.md)。静态预览仍可使用下列方式。

项目是静态网站。可以在仓库根目录运行任意本地静态文件服务器，然后打开 `index.html`。例如：

```sh
python -m http.server 8000
```

之后访问 `http://localhost:8000/`。

WorkBuddy 预览通过 `_TMapSecurityConfig` 使用本地代理。普通本地预览直接绘制轨迹示意图。自行部署时，`deploy-to-aliyun.sh` 只在临时构建目录中注入 `TMAP_KEY`，供页面加载腾讯地图底图。腾讯地图 GL JS 当前使用 `v=1.exp`，升级前请核对腾讯位置服务文档并验证地图功能。

旧版 `dist/index.html` 曾将地图 Key 写入 Git 历史。请在腾讯位置服务控制台吊销旧 Key。如需配置新 Key，仅允许实际生产域名作为 Referer，并通过部署环境提供。发布脚本会拒绝含 `key` 参数的腾讯地图 SDK 标签。

## 轨迹数据

项目目录中的香港步道 GPX/KML 来源与授权信息记录在 `tools/README.md`。KML/KMZ 转换工具只处理本地输入文件；请仅添加自己拥有或获得明确再发布授权的路线。`tools/kml-input/` 中的导入文件默认由 `.gitignore` 排除，避免把个人轨迹意外推送到远程仓库。

## 部署

部署脚本与 Nginx 示例配置位于仓库根目录。公开访问地址以 `https://yueyaogu.top/walkearth/index.html` 为准。`nginx-walkearth.conf` 为示例，需在服务器上另行启用；其中已建议对 JS/CSS/图片/JSON 等静态资源开启 gzip 与短期缓存，但不要长期缓存 HTML。

密钥、证书和本地环境文件不会纳入版本控制；部署凭据应通过环境变量或服务器上的安全配置提供。`deploy-to-aliyun.sh` 需要你自行提供 `ALIYUN_USER`。示例里常见 `root`，但更推荐使用权限受限的部署账号。
