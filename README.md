# 行迹 WalkEarth

行迹 WalkEarth 是一个面向中文徒步用户的地图与轨迹工具。你可以在地图上按空间范围与关键词检索路线、对比多条轨迹海拔、在本地管理大容量个人轨迹，也可以浏览按目的地整理的行程故事。

[在线体验](https://yueyaogu.top/walkearth#/search) · [香港步道示例｜大潭郊遊徑](https://yueyaogu.top/walkearth/index.html#/route/hk-cty_1) · [行程故事](https://yueyaogu.top/walkearth/index.html#/share)

## 核心功能

- **发现路线（PostGIS 空间引擎 + 离线自动降级）** — 接入 PostgreSQL/PostGIS（`pg_trgm` 繁简模糊检索、`GiST` 地图视野 `bbox` 检索与 `ST_DWithin` 附近路线），无后端时自动无感降级为静态快照目录。
- **路线详情** — 查看轨迹地图、路线遥测参数、30m DEM 海拔剖面与实景图库灯箱；支持高德/腾讯导航唤起、一键复制 GCJ-02 坐标及完整 WGS-84 GPX / KML / GeoJSON 下载。
- **地图工作台** — 支持全库路线与个人轨迹同屏叠加（最多 12 条）、图层搜索与分组折叠、多轨海拔剖面叠图对比，以及合并导出 GeoJSON。
- **我的轨迹（IndexedDB + 浏览器直解 KMZ）** — 个人轨迹升级至 `IndexedDB` 本地持久化存储（自动无损迁移旧版 `localStorage`），支持直接拖入 `.gpx`、`.kml` 和 `.kmz` 压缩包，无需手动解压。
- **行程故事 & 明信片工坊** — 按目的地浏览实景故事与图库灯箱；个人轨迹支持编辑手记与纯浏览器本地生成 3:4（1080×1440 PNG）行迹明信片。

## 真实轨迹数据与合规标注

- **157 条香港官方步道（AFCD / CSDI）**：收录香港渔农自然护理署公开远足径，并已通过 AWS Terrarium 30m DEM 补充地形高程剖面与爬升估算（界面显式标注来源）。
- **7 条内地经典实测路线（OpenStreetMap / ODbL 1.0）**：包含武功山、杭州西湖标毅线、北京西山三峰、四姑娘山长坪沟、莫干山古道、黄山登山线与深圳梧桐山，保留原生多段几何（`MultiLineString`）并补充 30m DEM 高程。
- **示例路线**：保留「兰州黄河风情线」作为程序模拟对照样本，界面显式标注「非实测 · 模拟轨迹」。

## 开发、构建与测试

前端已收敛为 **Vite + TypeScript** 工程：

```sh
# 1. 安装前端依赖（Node 20+）
npm install

# 2. 启动 Vite 开发服务（自动代理 /api -> 127.0.0.1:8011）
npm run dev

# 3. 类型检查 + 构建生产静态产物到 dist/
npm run build

# 4. 运行前端单元测试（Vitest：坐标转换、多段轨迹、Deflate KMZ 直解）
npm test

# 5. 运行后端空间 API 集成测试（Pytest + PostGIS）
backend/.venv/Scripts/python -m pytest tests/test_api.py -v
```

后端部署与数据库初始化说明见 [路线服务运行手册](backend/README.md)，数据导入脚本见 [tools/README.md](tools/README.md)。

## 发布与部署

```sh
# 校验并生成无 Key 的 dist/ 静态快照
python tools/publish-static.py

# 生成 Netcatty / SFTP 可直接上传的含生产 Key 发布包（输出至已 gitignore 的 backend/.data/deploy-bundle/）
# PowerShell: $env:TMAP_KEY="你的生产Key"; python tools/build-deploy.py
```

[部署脚本](deploy-to-aliyun.sh) 支持通过 `ALIYUN_HOST`、`ALIYUN_USER`、`ALIYUN_PATH` 与 `TMAP_KEY` 自动构建并发布 `dist/`。静态资源缓存与 API 反代规则见 [Nginx 示例配置](nginx-walkearth.conf)。
