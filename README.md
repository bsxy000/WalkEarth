# 行迹 WalkEarth

行迹 WalkEarth 是一个面向中文徒步用户的地图与轨迹工具。你可以在地图上按空间范围与关键词检索路线、对比多条轨迹海拔、在本地管理大容量个人轨迹，也可以浏览按目的地整理的行程故事。

[在线体验](https://yueyaogu.top/walkearth#/search) · [香港步道示例｜大潭郊遊徑](https://yueyaogu.top/walkearth/index.html#/route/hk-cty_1) · [行程故事](https://yueyaogu.top/walkearth/index.html#/share)

## 核心功能

- **发现路线（全球国家/地区图谱 + PostGIS 空间引擎 + 离线降级）** — 支持按 **国家 → 省级/同级地区（4 大直辖市、港澳台与各省同级）→ 二级城市/片区** 分层筛选与均衡推荐；接入 PostgreSQL/PostGIS（`pg_trgm` 繁简检索、`GiST bbox` 与 `ST_DWithin` 附近检索），无后端时自动降级为静态快照目录。
- **双引擎自适应底图（国内腾讯 + 全球地形/等高线）** — 国内路线默认采用腾讯地图 GL（GCJ-02）；海外路线自动无缝切换至 Leaflet 全球地形底图（Esri World Topo / OpenTopoMap 等高线，纯 WGS-84 无偏移），并支持任意路线一键切换等高线地形图。
- **路线详情** — 查看轨迹地图、路线遥测参数、30m DEM 海拔剖面与实景图库灯箱；支持高德/腾讯导航唤起、一键复制 GCJ-02 坐标及完整 WGS-84 GPX / KML / GeoJSON 下载。
- **地图工作台** — 支持全库路线与个人轨迹同屏叠加（最多 12 条）、图层搜索与分组折叠、多轨海拔剖面叠图对比，以及合并导出 GeoJSON。
- **我的轨迹（IndexedDB + 浏览器直解 KMZ）** — 个人轨迹升级至 `IndexedDB` 本地持久化存储（自动无损迁移旧版 `localStorage`），支持直接拖入 `.gpx`、`.kml` 和 `.kmz` 压缩包，无需手动解压。
- **行程故事 & 明信片工坊** — 按目的地浏览实景故事与图库灯箱；个人轨迹支持编辑手记与纯浏览器本地生成 3:4（1080×1440 PNG）行迹明信片。

## 真实轨迹数据与合规标注

- **157 条香港官方步道（AFCD / CSDI）**：收录香港渔农自然护理署公开远足径（按港岛/西贡/大屿山/新界北/中/西精细归属），统一通过 AWS Terrarium 30m DEM 补充地形高程剖面与爬升估算。
- **中国 34 / 34 省级同级地区全覆盖（每地区 ≥ 3 条）**：结合 OpenStreetMap 徒步关系（`route=hiking`）、实测山径路网与 [OpenStreetMap 公开 GPS 轨迹库](https://www.openstreetmap.org/traces)（ODbL 1.0），全面覆盖全部 23 省、5 自治区、4 直辖市及港澳台。
- **7 个海外热门国家世界级徒步线**：收录日本（富士山、熊野古道、京都东山、中山道）、尼泊尔（ABC、Mardi Himal、萨加玛塔岛峰）、瑞士（马特洪峰冰川、少女峰）、法国（霞慕尼南针峰/勃朗峰阳台）、新西兰（米尔福德步道、汤加里罗越山）、美国（优胜美地迷雾步道、大峡谷光明天使）与挪威（恶魔之舌、布道石），均配 30m DEM 海拔剖面。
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
